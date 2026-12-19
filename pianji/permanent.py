"""Explicit, resumable permanent deletion of owned recycle-bin files only."""
from pathlib import Path
import json
from .fileops import digest, identity
from .cleanup import checked_path


def pending(catalog, photo_id):
    return catalog.rows('SELECT * FROM purges WHERE photo_id=?', (photo_id,))


def _receipt(catalog, kind, key, ident):
    for row in catalog.rows("SELECT payload FROM operations WHERE kind IN (?,?) AND phase='committed' AND error IS NULL ORDER BY rowid DESC", (kind,'snapshot_'+kind)):
        data = json.loads(row['payload'])
        if data.get(key) == ident:
            return {str(Path(c['dst']).resolve()).casefold(): c for c in data['changes'] if c['move']}
    return {}


def trash_receipt(catalog, photo_id):
    # File identity survives an NTFS rename and distinguishes replacements.
    return _receipt(catalog, 'trash', 'photo_id', photo_id)


def _prepare_files(library, ident, assets, trash_root, receipts, require_contained=False):
    catalog = library.catalog
    records = pending(catalog, ident)
    if records:
        return json.loads(records[0]['payload'])
    files = []
    for asset in assets:
        path = checked_path(library.root, asset['path'])
        if not path.is_relative_to(trash_root):
            if require_contained:
                raise ValueError('保留版本不在托管回收站范围内')
            # Missing originals retain old paths; never authorize deleting
            # something appearing at these normal-photo paths later.
            continue
        if path.is_file():
            receipt = receipts.get(str(path).casefold())
            sha = digest(path)
            owned = identity(path)
            if not receipt or owned != receipt.get('identity') or sha != receipt['sha256'] or sha != asset['sha256']:
                raise ValueError('回收站文件与移入时的记录不一致，已保留该文件，请核对：' + str(path))
            files.append({'path': str(path), 'identity': owned, 'sha256': sha})
        elif path.exists():
            raise ValueError('回收站目标不是托管文件，已保留：' + str(path))
    # Persist before the first irreversible action; restore remains blocked
    # after a partial deletion or crash. Shared by photo and single-asset trash.
    with catalog.connect() as db:
        db.execute('INSERT INTO purges VALUES(?,?,NULL)', (ident, json.dumps(files, ensure_ascii=False)))
    return files


def _erase_files(library_root, trash_root, files):
    for file in files:
        path = checked_path(library_root, file['path'])
        if not path.is_relative_to(trash_root):
            raise ValueError('永久删除记录超出了托管回收站范围')
        if not path.exists():
            continue
        if identity(path) != file['identity'] or digest(path) != file['sha256']:
            raise ValueError('回收站文件已被替换或修改，已保留该文件，请核对后处理：' + str(path))
        path.unlink()


def _cleanup(library, trash_root, assets, files):
    from .cleanup import prune_empty
    directories = [Path(a['path']).parent for a in assets if Path(a['path']).is_relative_to(trash_root)]
    prune_empty(library.root, directories + [Path(f['path']).parent for f in files] + [trash_root])


def purge(library, photo_ids, cancel=lambda: False, progress=lambda n, t, m: None):
    result = {'deleted': [], 'errors': [], 'cancelled': False}
    with library.lock, library.journal.access:
        library._ready()
        catalog = library.catalog
        ids = list(dict.fromkeys(photo_ids))
        for index, ident in enumerate(ids, 1):
            if cancel():
                result['cancelled'] = True
                break
            try:
                if not catalog.rows('SELECT photo_id FROM trashed_photos WHERE photo_id=?', (ident,)):
                    raise ValueError('只能永久删除当前照片库回收站中的照片')
                trash_root = checked_path(library.root, catalog.meta / '回收站' / ident)
                assets = catalog.assets(ident) + catalog.rows('SELECT * FROM detached_exports WHERE photo_id=?', (ident,))
                files = _prepare_files(library, ident, assets, trash_root, trash_receipt(catalog, ident))
                _erase_files(library.root, trash_root, files)
                with catalog.connect() as db:
                    from .services.purge_metadata import remove_photo_metadata
                    remove_photo_metadata(db, ident)
                    for table in ('assets', 'detached_exports', 'import_members', 'trashed_photos', 'purges'):
                        db.execute(f'DELETE FROM {table} WHERE photo_id=?', (ident,))
                    db.execute('DELETE FROM photos WHERE id=?', (ident,))
                result['deleted'].append(ident)
                _cleanup(library, trash_root, assets, files)
            except Exception as exc:
                message = str(exc)
                with catalog.connect() as db:
                    db.execute('UPDATE purges SET error=? WHERE photo_id=?', (message, ident))
                result['errors'].append({'id': ident, 'message': message})
            finally:
                progress(index, len(ids), '永久删除回收站照片')
    return result


def purge_detached(library, ids, cancel=lambda: False, progress=lambda n, t, m: None):
    result = {'deleted': [], 'errors': [], 'cancelled': False}
    with library.lock, library.journal.access:
        library._ready()
        catalog = library.catalog
        unique = list(dict.fromkeys(ids))
        for index, ident in enumerate(unique, 1):
            if cancel():
                result['cancelled'] = True
                break
            try:
                if not isinstance(ident, str) or not ident.startswith('export:'):
                    raise ValueError('只能永久删除当前照片库回收站中的保留版本')
                asset_id = ident[7:]
                rows = catalog.rows('SELECT * FROM detached_export_trash WHERE id=?', (asset_id,))
                if not rows:
                    raise ValueError('回收站中的保留版本已不存在')
                trash_root = checked_path(library.root, catalog.meta / '回收站' / ('export-' + asset_id))
                files = _prepare_files(library, ident, rows, trash_root, _receipt(catalog, 'trash_export', 'trash_id', ident), require_contained=True)
                _erase_files(library.root, trash_root, files)
                with catalog.connect() as db:
                    db.execute('DELETE FROM detached_export_trash WHERE id=?', (asset_id,))
                    db.execute('DELETE FROM export_versions WHERE id=? AND NOT EXISTS (SELECT 1 FROM photos WHERE id=export_versions.photo_id)', (asset_id,))
                    db.execute('DELETE FROM purges WHERE photo_id=?', (ident,))
                result['deleted'].append(ident)
                _cleanup(library, trash_root, rows, files)
            except Exception as exc:
                message = str(exc)
                with catalog.connect() as db:
                    db.execute('UPDATE purges SET error=? WHERE photo_id=?', (message, ident))
                result['errors'].append({'id': ident, 'message': message})
            finally:
                progress(index, len(unique), '永久删除回收站保留版本')
    return result
