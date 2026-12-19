"""Exports operations on the existing Library context; no owned resources."""

from pathlib import Path
from ..domain import uid
from ..paths import inside
from ..fileops import digest
from ..cleanup import checked_path
from .. import catalog_export_versions


def link_export(library, photo_id, file, move_originals=True, extra_sql=None):
    with library.lock:
        library._ready()
        catalog_export_versions.migrate(library.catalog)
        p = library.catalog.photo(photo_id)
        source = Path(file).resolve()
        if not source.is_file():
            raise ValueError("导出的图片文件不存在")
        if source.suffix.lower() not in (
            ".jpg",
            ".jpeg",
            ".png",
            ".tif",
            ".tiff",
            ".webp",
        ):
            raise ValueError("请选择导出的图片文件")
        from PIL import Image

        with Image.open(source) as im:
            im.verify()
        ident = uid()
        sha = digest(source)
        asset = {
            "id": ident,
            "photo_id": photo_id,
            "kind": "export",
            "path": str(source),
            "sha256": sha,
        }
        version = library.catalog.rows(
            "SELECT COALESCE(MAX(version),0)+1 AS next FROM export_versions WHERE photo_id=?", (photo_id,)
        )[0]["next"]
        folder = library._folder(p["activity_id"], p["person_id"], True, "export")
        while True:
            destination = checked_path(library.root, folder / f"{p['stem']}_v{version}{source.suffix}")
            if not destination.exists() and not library.catalog.rows("SELECT id FROM assets WHERE path=?", (str(destination),)):
                break
            version += 1
        dst = str(destination)
        changes = []
        sql = []
        if move_originals:
            originals = library._fresh_assets(p)
            destinations = library._destinations(
                originals, p["activity_id"], p["person_id"], True, p["stem"]
            )
            for a, d in zip(originals, destinations):
                if str(Path(a["path"]).resolve()) != d:
                    changes.append(
                        {
                            "src": a["path"],
                            "dst": d,
                            "sha256": a["sha256"],
                            "move": True,
                        }
                    )
                sql.append(library._asset_sql(a, d))
        elif not p["edited"]:
            raise ValueError("请先开始修图，再收取成片")
        # A directly marked JPEG may be one of the originals being moved.
        # Copy it before relocating the originals, in the same journal.
        changes.insert(
            0, {"src": str(source), "dst": dst, "sha256": sha, "move": False}
        )
        sql += [
            ("INSERT INTO export_versions(id,photo_id,version,managed_name) VALUES(?,?,?,1)", (ident, photo_id, version)),
            (
                "INSERT INTO assets VALUES(?,?,?,?,?)",
                (ident, photo_id, "export", dst, sha),
            ),
            (
                "UPDATE photos SET edited=1,primary_export_id=? WHERE id=?",
                (ident, photo_id),
            ),
        ]
        sql += extra_sql or []
        return library.journal.execute(
            "export", changes, sql, {"photo_id": photo_id, "export_id": ident}
        )


def collect_work_file(library, photo_id, file):
    with library.lock:
        library._ready()
        photo = library.catalog.photo(photo_id)
        if not photo["edited"]:
            raise ValueError("请先开始修图，再收取工程文件")
        source = Path(file).resolve()
        if not source.is_file():
            raise ValueError("工程文件不存在")
        if source.suffix.lower() not in (".psd", ".psb", ".tif", ".tiff"):
            raise ValueError("请选择 PSD、PSB、TIF 或 TIFF 工程文件")
        sha = digest(source)
        if any(a['kind'] == 'work' and a['sha256'] == sha for a in photo['assets']):
            return None
        asset = {
            "id": uid(),
            "photo_id": photo_id,
            "kind": "work",
            "path": str(source),
            "sha256": sha,
        }
        destination = library._destinations(
            [asset], photo["activity_id"], photo["person_id"], True, photo["stem"]
        )[0]
        return library.journal.execute(
            "work",
            [{"src": str(source), "dst": destination, "sha256": sha, "move": False}],
            [
                (
                    "INSERT INTO assets VALUES(?,?,?,?,?)",
                    (asset["id"], photo_id, "work", destination, sha),
                )
            ],
            {"photo_id": photo_id, "work_id": asset["id"]},
        )


def set_finished(
    library, ids, value, cancel=lambda: False, progress=lambda n, t, m: None
):
    def apply(photo):
        from .edit_tasks import assert_photo_not_active
        assert_photo_not_active(library, photo['id'])
        if value:
            if photo["primary_export_id"]:
                return None
            jpeg = next((a for a in photo["assets"] if a["kind"] == "jpeg"), None)
            if not jpeg:
                raise ValueError("RAW不能直接作为成片，请先导出JPEG后关联")
            return library.link_export(photo["id"], jpeg["path"])
        return library.unlink_export(photo["id"])

    return library._batch(ids, apply, cancel, progress)


def unlink_export(library, photo_id, asset_id=None):
    with library.lock:
        library._ready()
        from .edit_tasks import assert_photo_not_active
        assert_photo_not_active(library, photo_id)
        catalog_export_versions.migrate(library.catalog)
        photo = library.catalog.photo(photo_id)
        removed = [
            a
            for a in photo["assets"]
            if a["kind"] == "export" and (asset_id is None or a["id"] == asset_id)
        ]
        if not removed:
            if asset_id:
                raise ValueError("成片关联已不存在，请刷新后重试")
            return None
        changes = []
        sql = []
        for a in removed:
            source = checked_path(library.root, a["path"])
            if source.exists():
                sha = digest(source)
                destination = inside(
                    library.root,
                    library.catalog.meta
                    / "取消关联保留"
                    / photo_id
                    / a["id"]
                    / source.name,
                )
                changes.append(
                    {
                        "src": str(source),
                        "dst": str(destination),
                        "sha256": sha,
                        "move": True,
                    }
                )
            else:
                sha = a["sha256"]
                destination = source
            sql += [
                (
                    "INSERT INTO detached_exports VALUES(?,?,?,?)",
                    (a["id"], photo_id, str(destination), sha),
                ),
                ("DELETE FROM assets WHERE id=?", (a["id"],)),
            ]
        remaining = [
            a for a in photo["assets"] if a["kind"] == "export" and a not in removed
        ]
        primary = (
            photo["primary_export_id"]
            if any(a["id"] == photo["primary_export_id"] for a in remaining)
            else (remaining[-1]["id"] if remaining else None)
        )
        sql.append(
            ("UPDATE photos SET primary_export_id=? WHERE id=?", (primary, photo_id))
        )
        return library.journal.execute(
            "unlink_export",
            changes,
            sql,
            {"photo_id": photo_id, "detached": [a["id"] for a in removed]},
        )


def relink_export(library, photo_id, asset_id):
    with library.lock:
        library._ready()
        from .edit_tasks import assert_photo_not_active
        assert_photo_not_active(library, photo_id)
        catalog_export_versions.migrate(library.catalog)
        photo = library.catalog.photo(photo_id)
        rows = library.catalog.rows('SELECT * FROM detached_exports WHERE id=? AND photo_id=?', (asset_id, photo_id))
        if not rows:
            raise ValueError('保留版本已不存在，请刷新后重试')
        asset = {**rows[0], 'kind': 'export'}
        source = checked_path(library.root, asset['path'])
        if not source.is_file():
            raise ValueError('保留版本文件缺失，无法重新关联')
        asset['sha256'] = digest(source)
        # Reuse the existing group planner so originals, sidecars, work files,
        # linked versions and this returning version share one destination set.
        # A single journal commits the edited flag only after every move succeeds.
        originals = library._fresh_assets(photo)
        grouped = originals + [asset]
        destinations = library._destinations(
            grouped, photo['activity_id'], photo['person_id'], True, photo['stem']
        )
        changes = []
        sql = []
        for item, destination in zip(grouped, destinations):
            src = checked_path(library.root, item['path'])
            dst = checked_path(library.root, destination)
            if src != dst:
                changes.append({'src': str(src), 'dst': str(dst), 'sha256': item['sha256'], 'move': True})
            if item['id'] == asset_id:
                sql.append(('INSERT INTO assets VALUES(?,?,?,?,?)', (asset_id, photo_id, 'export', str(dst), item['sha256'])))
            else:
                sql.append(library._asset_sql(item, str(dst)))
        sql.extend([
            ('DELETE FROM detached_exports WHERE id=?', (asset_id,)),
            ('UPDATE photos SET edited=1,primary_export_id=COALESCE(primary_export_id,?) WHERE id=?', (asset_id, photo_id))
        ])
        return library.journal.execute('relink_export', changes, sql, {'photo_id': photo_id, 'export_id': asset_id})


def trash_detached_export(library, photo_id, asset_id):
    with library.lock:
        library._ready()
        catalog_export_versions.migrate(library.catalog)
        photo = library.catalog.photo(photo_id)
        rows = library.catalog.rows('SELECT * FROM detached_exports WHERE id=? AND photo_id=?', (asset_id, photo_id))
        if not rows:
            raise ValueError('保留版本已不存在，请刷新后重试')
        asset = rows[0]
        source = checked_path(library.root, asset['path'])
        # This namespace is separate from whole-photo trash. Original-photo
        # trash/restore/purge must not silently absorb an independently deleted asset.
        destination = checked_path(library.root, library.catalog.meta / '回收站' / ('export:' + asset_id).replace(':', '-') / source.name)
        changes = []
        sha = asset['sha256']
        if source.is_file():
            sha = digest(source)
            changes.append({'src': str(source), 'dst': str(destination), 'sha256': sha, 'move': True})
        activity = library.catalog.rows('SELECT name FROM activities WHERE id=?', (photo['activity_id'],))[0]['name']
        return library.journal.execute('trash_export', changes, [
            ('INSERT INTO detached_export_trash(id,photo_id,path,original_path,sha256,stem,activity_name) VALUES(?,?,?,?,?,?,?)', (asset_id, photo_id, str(destination), str(source), sha, photo['stem'], activity)),
            ('DELETE FROM detached_exports WHERE id=?', (asset_id,))
        ], {'photo_id': photo_id, 'trash_id': 'export:' + asset_id, 'export_id': asset_id})


def list_detached_trash(library):
    with library.lock:
        catalog_export_versions.migrate(library.catalog)
        rows = library.catalog.rows('SELECT d.*,v.version FROM detached_export_trash d LEFT JOIN export_versions v ON v.id=d.id ORDER BY d.deleted_at DESC,d.rowid DESC')
        for row in rows:
            asset_id = row['id']
            row.update(id='export:' + asset_id, entry_kind='detached_export', file_count=1,
                       assets=[{'id': asset_id, 'kind': 'export', 'path': row['path'], 'sha256': row['sha256']}],
                       missing=not Path(row['path']).is_file(),
                       purge_pending=bool(library.catalog.rows('SELECT photo_id FROM purges WHERE photo_id=?', ('export:' + asset_id,))))
        return rows


def _export_trash_batch(library, ids, apply, cancel, progress):
    result = {'operations': [], 'photo_ids': [], 'skipped': 0, 'errors': [], 'cancelled': False}
    unique = list(dict.fromkeys(ids))
    with library.lock:
        library._ready()
        catalog_export_versions.migrate(library.catalog)
        for n, ident in enumerate(unique, 1):
            if cancel():
                result['cancelled'] = True
                break
            try:
                if not isinstance(ident, str) or not ident.startswith('export:'):
                    raise ValueError('只能操作当前照片库回收站中的保留版本')
                operation = apply(ident[7:])
                result['operations'].append(operation)
                result['photo_ids'].append(ident)
            except Exception as exc:
                result['errors'].append({'id': ident, 'message': str(exc)})
            finally:
                progress(n, len(unique), '恢复回收站保留版本')
    return result


def restore_detached_exports(library, ids, cancel=lambda: False, progress=lambda n, t, m: None):
    def apply(asset_id):
        from ..permanent import pending
        ident = 'export:' + asset_id
        if pending(library.catalog, ident):
            raise ValueError('此保留版本的永久删除尚未完成，不能恢复；请重试永久删除')
        rows = library.catalog.rows('SELECT * FROM detached_export_trash WHERE id=?', (asset_id,))
        if not rows:
            raise ValueError('回收站中的保留版本已不存在')
        row = rows[0]
        # Require a live original. If it is also in trash, restore it first;
        # restoring this single asset must never restore the original implicitly.
        library.catalog.photo(row['photo_id'])
        source = checked_path(library.root, row['path'])
        destination = checked_path(library.root, row['original_path'])
        trash_root = checked_path(library.root, library.catalog.meta / '回收站' / ('export-' + asset_id))
        if not source.is_relative_to(trash_root):
            raise ValueError('保留版本不在托管回收站范围内')
        if destination.exists():
            raise FileExistsError('保留版本原位置已有文件，请先移开同名文件后恢复')
        changes = []
        sha = row['sha256']
        if source.is_file():
            sha = digest(source)
            changes.append({'src': str(source), 'dst': str(destination), 'sha256': sha, 'move': True})
        return library.journal.execute('restore_export', changes, [
            ('INSERT INTO detached_exports VALUES(?,?,?,?)', (asset_id, row['photo_id'], str(destination), sha)),
            ('DELETE FROM detached_export_trash WHERE id=?', (asset_id,))
        ], {'photo_id': row['photo_id'], 'trash_id': ident})
    return _export_trash_batch(library, ids, apply, cancel, progress)


def purge_detached_exports(library, ids, cancel=lambda: False, progress=lambda n, t, m: None):
    from ..permanent import purge_detached
    catalog_export_versions.migrate(library.catalog)
    return purge_detached(library, ids, cancel, progress)
