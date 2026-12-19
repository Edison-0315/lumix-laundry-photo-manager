"""Persistent sequential edit workflow on the existing Library context."""

from __future__ import annotations

import json
from pathlib import Path
import re
import stat as stat_module
import time

from PIL import Image

from ..domain import uid
from . import edit_tracking


FINAL_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}
WORK_SUFFIXES = {".psd", ".psb", ".tif", ".tiff"}
IGNORED_SUFFIXES = {".partial", ".part", ".tmp", ".temp"}
_UNCHANGED = object()


def _encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _decode(value, fallback):
    try:
        result = json.loads(value)
    except (TypeError, ValueError):
        return fallback
    return result if isinstance(result, type(fallback)) else fallback


def _task_row(library):
    rows = library.catalog.rows("SELECT * FROM edit_task WHERE singleton=1")
    return rows[0] if rows else None


def _queue_row(library):
    rows = library.catalog.rows("SELECT * FROM edit_queue WHERE singleton=1")
    return rows[0] if rows else None


def _public_queue(row, library=None):
    if not row:
        return None
    remaining = _decode(row["remaining_ids"], [])
    completed = _decode(row["completed_ids"], [])
    skipped = [r["photo_id"] for r in library.catalog.rows(
        "SELECT photo_id FROM edit_skips WHERE queue_id=? ORDER BY rowid", (row["id"],))] if library else []
    return {"id": row["id"], "remaining_ids": remaining[1:], "completed_ids": completed, "skipped_ids": skipped,
            "remaining": len(remaining), "completed": len(completed),
            "total": len(remaining) + len(completed) + len(skipped)}


def _public_task(row, completed=False, library=None):
    if not row:
        return None
    return {
        **{k: v for k,v in row.items() if k != "edit_baseline"},
        "paused": bool(row["paused"]),
        "tracked": edit_tracking.tracked(library, library.catalog.photo(row["photo_id"]),
                                         _decode(row["edit_baseline"], {})) if library else [],
        "work_candidates": [r["path"] for r in _decode(row["work_candidates"], [])],
        "return_context": _decode(row["return_context"], {}),
        "seen_files": _decode(row["seen_files"], []),
        "candidates": _decode(row["candidates"], []),
        "completed": completed,
        "queue": _public_queue(_queue_row(library), library) if library else None,
    }


def _inside(root, path):
    root = Path(root).resolve()
    path = Path(path)
    if path.is_symlink() or path.is_junction():
        raise ValueError('不能收取链接文件')
    path = path.resolve()
    if path.parent != root:
        raise ValueError("导出文件不在本次指定的导出文件夹内")
    return path


def _validate_export_dir(library, export_dir):
    root = Path(export_dir).expanduser().resolve()
    if not root.is_dir():
        raise ValueError("导出文件夹不存在或无法读取")
    if root.is_relative_to(library.root) or library.root.is_relative_to(root):
        raise ValueError("导出文件夹不能位于照片库内，也不能包含照片库")
    return root


def _update_task(library, *, state=None, seen_files=None, candidates=None, error=_UNCHANGED):
    current = _task_row(library)
    if not current:
        return None
    values = {
        "state": current["state"] if state is None else state,
        "seen_files": current["seen_files"]
        if seen_files is None
        else _encode(seen_files),
        "candidates": current["candidates"]
        if candidates is None
        else _encode(sorted(dict.fromkeys(candidates))),
        "error": current["error"] if error is _UNCHANGED else error,
    }
    with library.catalog.connect() as db:
        db.execute(
            "UPDATE edit_task SET state=?,seen_files=?,candidates=?,error=? WHERE singleton=1",
            (
                values["state"],
                values["seen_files"],
                values["candidates"],
                values["error"],
            ),
        )
    return _public_task(_task_row(library), library=library)


def _set_error(library, message):
    return _update_task(library, state="error", error=message)


def record_error(library, message):
    """Persist a bridge-side failure while keeping the task recoverable."""
    with library.lock:
        library._ready()
        if not _task_row(library):
            return None
        return _set_error(library, str(message))


def assert_photo_not_active(library, photo_id):
    task = _task_row(library)
    if task and task["photo_id"] == photo_id:
        raise ValueError("请先结束当前修图任务，再移入回收站")
    queue = _queue_row(library)
    if queue and photo_id in _decode(queue["remaining_ids"], []):
        raise ValueError("照片位于修图队列中，请先结束当前及剩余修图任务")


def start_edit_task(library, photo_id, export_dir, return_context, *, _queued=False):
    with library.lock:
        library._ready()
        if _task_row(library) or (_queue_row(library) and not _queued):
            raise ValueError("已有进行中的修图任务，请先继续或结束当前任务")
        if not isinstance(return_context, dict):
            raise ValueError("返回位置无效")
        # Validate before touching the photo. This keeps directory-cancel and
        # invalid-path failures from changing the selected-stage files.
        output = _validate_export_dir(library, export_dir)
        library.sync_sidecars(photo_id)
        photo = library.catalog.photo(photo_id)
        baseline = edit_tracking.snapshot(library, photo)
        task = {
            "singleton": 1,
            "id": uid(),
            "photo_id": photo_id,
            "export_dir": str(output),
            "started_at": time.time(),
            "state": "watching",
            "return_context": _encode(return_context),
            "seen_files": _encode(_directory_receipts(output) if _queued else []),
            "candidates": _encode([]),
            "error": None,
        }
        insert = (
            "INSERT INTO edit_task(singleton,id,photo_id,export_dir,started_at,state,return_context,seen_files,candidates,error,open_state,edit_baseline) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                task["singleton"],
                task["id"],
                task["photo_id"],
                task["export_dir"],
                task["started_at"],
                task["state"],
                task["return_context"],
                task["seen_files"],
                task["candidates"],
                task["error"],
                "pending" if _queued else "opened",
                _encode(baseline),
            ),
        )
        if photo["edited"]:
            library.journal.execute("edit_task_start", [], [insert], {"photo_id": photo_id})
        else:
            library._move(photo, edited=True, extra_sql=[insert])
        return _public_task(_task_row(library), library=library)


def current_edit_task(library):
    with library.lock:
        library._ready()
        task = _task_row(library)
        if not task and _queue_row(library):
            return _activate_next(library)
        return _public_task(task, library=library)


def _directory_receipts(output):
    receipts = []
    for path in Path(output).iterdir():
        if path.is_symlink() or path.is_junction() or not path.is_file():
            continue
        info = path.stat()
        receipts.append({"path": str(path.resolve()), "size": info.st_size,
                         "mtime_ns": info.st_mtime_ns})
    return receipts


def _activity(library, activity_id):
    if not library.catalog.rows("SELECT id FROM activities WHERE id=? AND NOT EXISTS "
                                "(SELECT 1 FROM deleted_activities WHERE activity_id=activities.id)",
                                (activity_id,)):
        raise ValueError("活动不存在")


def get_export_directory(library, activity_id):
    with library.lock:
        library._ready()
        _activity(library, activity_id)
        rows = library.catalog.rows("SELECT path FROM activity_edit_directories WHERE activity_id=?", (activity_id,))
        path = rows[0]["path"] if rows else None
        error = None
        if path:
            try:
                _validate_export_dir(library, path)
            except (ValueError, OSError) as failure:
                error = str(failure)
        return {"activity_id": activity_id, "path": path, "valid": bool(path and not error), "error": error}


def set_export_directory(library, activity_id, export_dir):
    with library.lock:
        library._ready()
        _activity(library, activity_id)
        output = _validate_export_dir(library, export_dir)
        task = _task_row(library)
        is_current = bool(task and library.catalog.photo(task["photo_id"])["activity_id"] == activity_id)
        receipts = _directory_receipts(output) if is_current else []
        queue = _queue_row(library)
        with library.catalog.connect() as db:
            db.execute("INSERT INTO activity_edit_directories VALUES(?,?) ON CONFLICT(activity_id) DO UPDATE SET path=excluded.path", (activity_id, str(output)))
            if queue:
                directories = _decode(queue["export_dirs"], {})
                directories[activity_id] = str(output)
                db.execute("UPDATE edit_queue SET export_dirs=? WHERE singleton=1", (_encode(directories),))
            if is_current:
                db.execute("UPDATE edit_task SET export_dir=?,started_at=?,seen_files=?,candidates='[]',work_candidates='[]',state='watching',error=NULL WHERE singleton=1",
                           (str(output), time.time(), _encode(receipts)))
        return get_export_directory(library, activity_id)


def start_edit_queue(library, photo_ids, export_dirs, return_context):
    with library.lock:
        library._ready()
        if _task_row(library) or _queue_row(library):
            raise ValueError("已有进行中的修图任务，请先继续或结束当前任务")
        if not isinstance(photo_ids, (list, tuple)) or not photo_ids:
            raise ValueError("请选择要修图的照片")
        if not isinstance(return_context, dict) or not isinstance(export_dirs, dict):
            raise ValueError("修图队列参数无效")
        ids = list(dict.fromkeys(photo_ids))
        directories = {}
        for ident in ids:
            photo = library.catalog.photo(ident)
            activity = photo["activity_id"]
            if activity not in export_dirs:
                raise ValueError("请先为活动选择导出文件夹")
            directories[activity] = str(_validate_export_dir(library, export_dirs[activity]))
        with library.catalog.connect() as db:
            db.execute("INSERT INTO edit_queue VALUES(1,?,?,?,?,?)",
                       (uid(), _encode(ids), "[]", _encode(directories), _encode(return_context)))
            for activity, path in directories.items():
                db.execute("INSERT INTO activity_edit_directories VALUES(?,?) ON CONFLICT(activity_id) DO UPDATE SET path=excluded.path", (activity, path))
        return _activate_next(library)


def _activate_next(library):
    queue = _queue_row(library)
    if not queue:
        return None
    remaining = _decode(queue["remaining_ids"], [])
    if not remaining:
        return None
    ident = remaining[0]
    try:
        photo = library.catalog.photo(ident)
        directory = _decode(queue["export_dirs"], {})[photo["activity_id"]]
        return start_edit_task(library, ident, directory,
                               _decode(queue["return_context"], {}), _queued=True)
    except Exception as error:
        # Never skip a failed or missing item. Persisted queue remains the source
        # of truth even if no task can yet be materialized after a crash.
        return {"id": queue["id"], "photo_id": ident, "state": "error",
                "error": str(error), "open_state": "pending", "export_dir": "",
                "return_context": _decode(queue["return_context"], {}),
                "queue": _public_queue(queue,library), "candidates": [], "seen_files": []}


def claim_pending_open(library):
    with library.lock:
        library._ready()
        current_edit_task(library)
        task = _task_row(library)
        if not task or task["paused"] or task["open_state"] != "pending":
            return None
        try:
            _validate_export_dir(library, task["export_dir"])
        except (OSError, ValueError) as error:
            _set_error(library, str(error))
            return None
        with library.catalog.connect() as db:
            db.execute("UPDATE edit_task SET open_state='opening',state='watching',error=NULL WHERE singleton=1 AND id=?", (task["id"],))
        return _public_task(_task_row(library), library=library)


def record_opened(library, task_id):
    with library.lock:
        library._ready()
        with library.catalog.connect() as db:
            db.execute("UPDATE edit_task SET open_state='opened',state='watching',error=NULL WHERE singleton=1 AND id=?", (task_id,))
        return current_edit_task(library)


def record_open_failed(library, task_id, message):
    with library.lock:
        library._ready()
        with library.catalog.connect() as db:
            db.execute("UPDATE edit_task SET open_state='failed',state='error',error=? WHERE singleton=1 AND id=?", (str(message), task_id))
        return current_edit_task(library)


def prepare_retry(library):
    with library.lock:
        library._ready()
        current = current_edit_task(library)
        if current and (current.get("paused") or current["state"]=="needs_work_confirmation"):
            raise ValueError("请先恢复队列或核对工程归属")
        if current and current["state"] == "needs_confirmation":
            raise ValueError("请先选择成片，或在选择窗口中点“都不收取，继续等待”")
        with library.catalog.connect() as db:
            db.execute("UPDATE edit_task SET open_state='pending',state='watching',error=NULL WHERE singleton=1")
        return current_edit_task(library)


def _is_temporary(path):
    name = path.name
    return (
        name.startswith(".")
        or name.startswith("~$")
        or path.suffix.lower() in IGNORED_SUFFIXES
        or name.lower().endswith(".crdownload")
    )


def _candidate_files(task):
    root = Path(task["export_dir"]).resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"导出文件夹不可用：{root}")
    for item in root.iterdir():
        if item.is_symlink() or item.is_junction() or not item.is_file() or _is_temporary(item):
            continue
        resolved = _inside(root, item)
        yield resolved


def _stable_files(task, stable_sizes):
    active = {}
    eligible = []
    for path in _candidate_files(task):
        stat = path.stat()
        if getattr(stat, 'st_file_attributes', 0) & stat_module.FILE_ATTRIBUTE_HIDDEN:
            continue
        canonical = str(path)
        fingerprint = (stat.st_size, stat.st_mtime_ns, stat.st_ino)
        active[canonical] = fingerprint
        if stat.st_mtime <= task["started_at"]:
            continue
        eligible.append((path, stable_sizes.get(canonical) == fingerprint))
    for path in list(stable_sizes):
        if path not in active:
            stable_sizes.pop(path, None)
    stable_sizes.update(active)
    return eligible


def _verify_final(path):
    try:
        with Image.open(path) as image:
            image.verify()
    except Exception as error:
        raise ValueError(f"无法读取导出图片：{path}（{error}）") from error


def _complete_task(library, task, path):
    path = _inside(task["export_dir"], path)
    _verify_final(path)
    queue = _queue_row(library)
    extra_sql = [("DELETE FROM edit_task WHERE singleton=1", ())]
    if queue:
        remaining = _decode(queue["remaining_ids"], [])
        if not remaining or remaining[0] != task["photo_id"]:
            raise ValueError("修图队列与当前照片不一致，请结束队列后重试")
        completed = [*_decode(queue["completed_ids"], []), task["photo_id"]]
        if len(remaining) > 1:
            extra_sql.append(("UPDATE edit_queue SET remaining_ids=?,completed_ids=? WHERE singleton=1",
                              (_encode(remaining[1:]), _encode(completed))))
        else:
            extra_sql.append(("DELETE FROM edit_queue WHERE singleton=1", ()))
    library.link_export(
        task["photo_id"],
        path,
        move_originals=False,
        extra_sql=extra_sql,
    )
    return {
        "state": "completed",
        "photo_id": task["photo_id"],
        "return_context": _decode(task["return_context"], {}),
        "collected_path": str(path),
        "queue": _public_queue(_queue_row(library),library),
    }


def _queue_names(library):
    """Index queue members only when there is new, stable output to inspect."""
    queue = _queue_row(library)
    if not queue:
        return {}
    ids = _decode(queue["completed_ids"], []) + _decode(queue["remaining_ids"], [])
    names = {}
    for item in library.catalog.rows("SELECT * FROM edit_skips WHERE queue_id=?", (queue["id"],)):
        names.setdefault(item["stem"].casefold(), set()).add(item["photo_id"])
    for start in range(0, len(ids), 500):
        chunk = ids[start:start + 500]
        marks = ",".join("?" for _ in chunk)
        for row in library.catalog.rows(f"SELECT id,stem FROM photos WHERE id IN ({marks})", chunk):
            names.setdefault(row["stem"].casefold(), set()).add(row["id"])
    return names


def _matching_owners(names, path):
    stem = path.stem.casefold()
    base = re.sub(r"_v[0-9]+$", "", stem)
    return names.get(stem, set()) | names.get(base, set())


def _receipt(path):
    info = path.stat()
    return {"path": str(path), "size": info.st_size, "mtime_ns": info.st_mtime_ns}


def collect_edit_task(library, stable_sizes):
    """Collect stable external work files and final candidates for one task."""
    with library.lock:
        library._ready()
        current = current_edit_task(library)
        task = _task_row(library)
        if not task:
            return current
        if task["paused"] or task["state"] == "needs_work_confirmation":
            return current
        if task["open_state"] != "opened":
            try:
                _validate_export_dir(library, task["export_dir"])
            except (ValueError, OSError) as error:
                return _set_error(library, str(error))
            return _public_task(task, library=library)
        if task["state"] == "needs_confirmation":
            return _public_task(task, library=library)
        try:
            library.sync_sidecars(task["photo_id"])
            seen = _decode(task["seen_files"], [])
            work_files = []
            work_candidates = []
            finals = []
            names = None
            conflict = None
            ambiguous = False
            unstable_final = False
            for path, stable in _stable_files(task, stable_sizes):
                canonical = str(path)
                receipt = _receipt(path)
                if canonical in seen or receipt in seen:
                    continue
                suffix = path.suffix.lower()
                if not stable:
                    unstable_final = unstable_final or suffix in FINAL_SUFFIXES | WORK_SUFFIXES
                    continue
                if suffix not in WORK_SUFFIXES | FINAL_SUFFIXES:
                    continue
                if names is None:
                    names = _queue_names(library)
                    single = (current.get("queue") or {}).get("total", 1) == 1
                    if single:
                        # The single item alone cannot reveal same-name photos outside the queue.
                        for row in library.catalog.rows(
                            "SELECT id,stem FROM photos WHERE id NOT IN (SELECT photo_id FROM trashed_photos)"
                        ):
                            names.setdefault(row["stem"].casefold(), set()).add(row["id"])
                owners = _matching_owners(names, path)
                if single and task["photo_id"] not in owners:
                    owners = set()  # Unknown or renamed single output needs confirmation.
                if owners and task["photo_id"] not in owners:
                    conflict = f"{path.name} 对应队列中的其他照片，已留在导出目录。请导出当前照片。"
                    continue
                if suffix in WORK_SUFFIXES:
                    if len(owners) != 1:
                        work_candidates.append(receipt)
                        continue
                    work_files.append((path, receipt))
                elif suffix in FINAL_SUFFIXES:
                    _verify_final(path)
                    ambiguous |= len(owners) != 1
                    finals.append((path, receipt))
            for path, receipt in work_files:
                library.collect_work_file(task["photo_id"], path)
                seen.append(receipt)
                after = path.stat()
                if (after.st_size, after.st_mtime_ns) != (receipt['size'], receipt['mtime_ns']):
                    unstable_final = True
            if work_candidates:
                with library.catalog.connect() as db:
                    db.execute("UPDATE edit_task SET state='needs_work_confirmation', work_candidates=?,seen_files=?,error=NULL WHERE id=?",
                               (_encode(work_candidates), _encode(seen), task["id"]))
                return current_edit_task(library)
            if not unstable_final and (len(finals) > 1 or ambiguous):
                return _update_task(
                    library,
                    state="needs_confirmation",
                    seen_files=seen + [receipt for _, receipt in finals],
                    candidates=[str(path) for path, _ in finals],
                    error="文件名无法唯一对应当前原片，请核对成片。" if ambiguous else conflict,
                )
            if len(finals) == 1 and not unstable_final:
                path, receipt = finals[0]
                if receipt == _receipt(path):
                    return _complete_task(library, task, path)
            return _update_task(
                library,
                state="watching",
                seen_files=seen,
                candidates=[],
                error=conflict,
            )
        except Exception as error:
            return _set_error(library, str(error))


def ignore_edit_candidates(library, task_id):
    """Keep the displayed revisions outside the library and resume watching."""
    with library.lock:
        library._ready()
        task = _task_row(library)
        if not task or task["paused"] or task["id"] != task_id or task["state"] != "needs_confirmation":
            raise ValueError("修图任务已变化，请重新核对成片")
        return _update_task(library, state="watching", candidates=[], error=None)


def confirm_edit_candidate(library, path, task_id=None):
    with library.lock:
        library._ready()
        task = _task_row(library)
        if not task:
            raise ValueError("当前没有待确认的修图任务")
        if task["paused"] or task["state"] != "needs_confirmation" or (task_id and task["id"] != task_id):
            raise ValueError("当前任务没有待确认的成片")
        selected = _inside(task["export_dir"], path)
        candidates = _decode(task["candidates"], [])
        if str(selected) not in candidates:
            raise ValueError("请选择当前任务显示的成片候选")
        seen = _decode(task["seen_files"], [])
        # Prior revisions at the same path may already have been ignored.
        receipts = {r["path"]: r for r in seen if isinstance(r, dict) and r.get("path") in candidates}
        try:
            if str(selected) in receipts and _receipt(selected) != receipts[str(selected)]:
                raise ValueError("候选文件已变化，请等待重新检查后再确认")
            return _complete_task(library, task, selected)
        except Exception as error:
            _update_task(library, state="error", error=str(error), candidates=[],
                         seen_files=[r for r in seen if r not in receipts.values()])
            raise


def finish_edit_task(library):
    with library.lock:
        library._ready()
        task = _task_row(library)
        queue = _queue_row(library)
        if not task and not queue:
            return None
        remaining = _decode(queue["remaining_ids"], []) if queue else [task["photo_id"]]
        with library.catalog.connect() as db:
            db.execute("DELETE FROM edit_task WHERE singleton=1")
            db.execute("DELETE FROM edit_queue WHERE singleton=1")
        return {
            "state": "finished",
            "photo_id": task["photo_id"] if task else remaining[0],
            "return_context": _decode((task or queue)["return_context"], {}),
            "stopped_photo_ids": remaining,
        }
