"""Single-photo edit-task workflow on the existing Library context."""

from __future__ import annotations

import json
from pathlib import Path
import stat as stat_module
import time

from PIL import Image

from ..domain import uid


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


def _public_task(row, completed=False):
    if not row:
        return None
    return {
        **row,
        "return_context": _decode(row["return_context"], {}),
        "seen_files": _decode(row["seen_files"], []),
        "candidates": _decode(row["candidates"], []),
        "completed": completed,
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
    return _public_task(_task_row(library))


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


def start_edit_task(library, photo_id, export_dir, return_context):
    with library.lock:
        library._ready()
        if _task_row(library):
            raise ValueError("已有进行中的修图任务，请先继续或结束当前任务")
        if not isinstance(return_context, dict):
            raise ValueError("返回位置无效")
        # Validate before touching the photo. This keeps directory-cancel and
        # invalid-path failures from changing the selected-stage files.
        output = _validate_export_dir(library, export_dir)
        photo = library.catalog.photo(photo_id)
        task = {
            "singleton": 1,
            "id": uid(),
            "photo_id": photo_id,
            "export_dir": str(output),
            "started_at": time.time(),
            "state": "watching",
            "return_context": _encode(return_context),
            "seen_files": _encode([]),
            "candidates": _encode([]),
            "error": None,
        }
        insert = (
            "INSERT INTO edit_task VALUES(?,?,?,?,?,?,?,?,?,?)",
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
            ),
        )
        if photo["edited"]:
            library.journal.execute("edit_task_start", [], [insert], {"photo_id": photo_id})
        else:
            library._move(photo, edited=True, extra_sql=[insert])
        return _public_task(_task_row(library))


def current_edit_task(library):
    with library.lock:
        library._ready()
        return _public_task(_task_row(library))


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
    library.link_export(
        task["photo_id"],
        path,
        move_originals=False,
        extra_sql=[("DELETE FROM edit_task WHERE singleton=1", ())],
    )
    return {
        "state": "completed",
        "photo_id": task["photo_id"],
        "return_context": _decode(task["return_context"], {}),
        "collected_path": str(path),
    }


def collect_edit_task(library, stable_sizes):
    """Collect stable external work files and final candidates for one task."""
    with library.lock:
        library._ready()
        task = _task_row(library)
        if not task:
            return None
        if task["state"] == "needs_confirmation":
            return _public_task(task)
        try:
            library.sync_sidecars(task["photo_id"])
            seen = _decode(task["seen_files"], [])
            work_files = []
            finals = []
            unstable_final = False
            for path, stable in _stable_files(task, stable_sizes):
                canonical = str(path)
                stat = path.stat()
                receipt = {'path': canonical, 'size': stat.st_size, 'mtime_ns': stat.st_mtime_ns}
                if canonical in seen or receipt in seen:
                    continue
                suffix = path.suffix.lower()
                if not stable:
                    unstable_final = unstable_final or suffix in FINAL_SUFFIXES | WORK_SUFFIXES
                    continue
                if suffix in WORK_SUFFIXES:
                    work_files.append((path, receipt))
                elif suffix in FINAL_SUFFIXES:
                    _verify_final(path)
                    finals.append(path)
            for path, receipt in work_files:
                library.collect_work_file(task["photo_id"], path)
                seen.append(receipt)
                after = path.stat()
                if (after.st_size, after.st_mtime_ns) != (receipt['size'], receipt['mtime_ns']):
                    unstable_final = True
            if len(finals) > 1:
                return _update_task(
                    library,
                    state="needs_confirmation",
                    seen_files=seen,
                    candidates=[str(path) for path in finals],
                    error=None,
                )
            if len(finals) == 1 and not unstable_final:
                return _complete_task(library, task, finals[0])
            return _update_task(
                library,
                state="watching",
                seen_files=seen,
                candidates=[],
                error=None,
            )
        except Exception as error:
            return _set_error(library, str(error))


def confirm_edit_candidate(library, path):
    with library.lock:
        library._ready()
        task = _task_row(library)
        if not task:
            raise ValueError("当前没有待确认的修图任务")
        if task["state"] != "needs_confirmation":
            raise ValueError("当前任务没有待确认的多个成片")
        selected = _inside(task["export_dir"], path)
        candidates = _decode(task["candidates"], [])
        if str(selected) not in candidates:
            raise ValueError("请选择当前任务显示的成片候选")
        try:
            return _complete_task(library, task, selected)
        except Exception as error:
            _set_error(library, str(error))
            raise


def finish_edit_task(library):
    with library.lock:
        library._ready()
        task = _task_row(library)
        if not task:
            return None
        with library.catalog.connect() as db:
            db.execute("DELETE FROM edit_task WHERE singleton=1")
        return {
            "state": "finished",
            "photo_id": task["photo_id"],
            "return_context": _decode(task["return_context"], {}),
        }
