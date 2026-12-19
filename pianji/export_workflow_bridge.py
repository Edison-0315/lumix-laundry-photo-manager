"""Export bridge helpers reuse the current Library and existing job queue."""
from pathlib import Path
from .api import api
from .services import exports


def list_trash(library):
    photos = library.catalog.photos(trashed=True)
    for photo in photos:
        activity = library.catalog.rows('SELECT name FROM activities WHERE id=?', (photo['activity_id'],))
        photo.update(entry_kind='photo', activity_name=activity[0]['name'] if activity else '活动',
                     missing=any(not Path(a['path']).is_file() for a in photo['assets']),
                     purge_pending=bool(library.catalog.rows('SELECT photo_id FROM purges WHERE photo_id=?', (photo['id'],))),
                     file_count=len(photo['assets']) + library.catalog.rows('SELECT count(*) AS n FROM detached_exports WHERE photo_id=?', (photo['id'],))[0]['n'])
    return photos + exports.list_detached_trash(library)


def _mixed(library, ids, photo_action, asset_action, cancel, progress):
    # Restore whole originals before independent assets if both were selected.
    # Each item still runs its existing journal; cancellation stops at a boundary.
    unique = list(dict.fromkeys(ids))
    ordered = [ident for ident in unique if not str(ident).startswith('export:')] + [ident for ident in unique if str(ident).startswith('export:')]
    result = {'operations': [], 'photo_ids': [], 'deleted': [], 'skipped': 0, 'errors': [], 'cancelled': False}
    for index, ident in enumerate(ordered, 1):
        if cancel():
            result['cancelled'] = True
            break
        action = asset_action if str(ident).startswith('export:') else photo_action
        item = action(library, [ident], cancel, lambda *args: None)
        for key in ('operations', 'photo_ids', 'deleted', 'errors'):
            result[key].extend(item.get(key, []))
        result['skipped'] += item.get('skipped', 0)
        result['cancelled'] |= item.get('cancelled', False)
        progress(index, len(ordered), '整理回收站项目')
    return result


def restore_entries(library, ids, cancel=lambda: False, progress=lambda n, t, m: None):
    from .services.trash import restore_photos
    return _mixed(library, ids, restore_photos, exports.restore_detached_exports, cancel, progress)


def purge_entries(library, ids, cancel=lambda: False, progress=lambda n, t, m: None):
    from .services.trash import purge_trash
    return _mixed(library, ids, purge_trash, exports.purge_detached_exports, cancel, progress)


class ExportWorkflowBridge:
    @api
    def list_trash(self):
        return list_trash(self._library())

    @api
    def relink_export(self, photo_id, asset_id):
        library = self._library()
        return self._submit('重新关联成片', lambda c, p: exports.relink_export(library, photo_id, asset_id))

    @api
    def trash_detached_export(self, photo_id, asset_id):
        library = self._library()
        return self._submit('保留版本移到回收站', lambda c, p: exports.trash_detached_export(library, photo_id, asset_id))

    @api
    def set_export_note(self, photo_id, asset_id, note=''):
        library = self._library()
        from . import catalog_export_versions
        with library.lock:
            library._ready()
            return catalog_export_versions.set_note(library.catalog, photo_id, asset_id, note)

    @api
    def get_export_preview(self, photo_id, asset_id, kind='thumb'):
        library = self._library()
        from .services import photo_reads
        return self._previews.submit(photo_reads.get_export_preview, library, self._cache, photo_id, asset_id, kind).result()
