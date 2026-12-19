from pathlib import Path
import pytest
from PIL import Image
from pianji.library import Library
from pianji.discovery import scan_source
from pianji.services import exports

@pytest.fixture
def library(tmp_path):
    source = tmp_path / 'source'; source.mkdir()
    Image.new('RGB', (40, 30), 'red').save(source / 'camera.jpg')
    (source / 'camera.rw2').write_bytes(b'raw original')
    lib = Library(tmp_path / 'library'); lib.import_groups(scan_source(source), '活动')
    yield lib
    lib.close()

def export_file(tmp_path, color='blue'):
    target = tmp_path / 'external.jpg'
    Image.new('RGB', (20, 20), color).save(target)
    return target

def detach(library, tmp_path):
    photo = library.catalog.photos()[0]
    library.link_export(photo['id'], export_file(tmp_path))
    asset = next(a for a in library.catalog.photo(photo['id'])['assets'] if a['kind'] == 'export')
    library.unlink_export(photo['id'], asset['id'])
    return photo, library.catalog.rows('SELECT * FROM detached_exports WHERE id=?', (asset['id'],))[0]

def test_versions_keep_history_and_never_reuse_after_detach_and_restart(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    library.link_export(photo['id'], export_file(tmp_path, 'green'))
    second = next(a for a in library.catalog.photo(photo['id'])['assets'] if a['kind'] == 'export')
    assert Path(second['path']).name == 'camera_v2.jpg'
    assert Path(detached['path']).name == 'camera_v1.jpg'
    root = library.root; library.close()
    reopened = Library(root)
    try:
        reopened.link_export(photo['id'], export_file(tmp_path, 'yellow'))
        assert {Path(a['path']).name for a in reopened.catalog.photo(photo['id'])['assets'] if a['kind'] == 'export'} == {'camera_v2.jpg', 'camera_v3.jpg'}
    finally: reopened.close()

def test_latest_does_not_follow_cover(library, tmp_path):
    from pianji.catalog_export_versions import attach_photo
    photo = library.catalog.photos()[0]
    library.link_export(photo['id'], export_file(tmp_path))
    first = library.catalog.photo(photo['id'])['primary_export_id']
    library.link_export(photo['id'], export_file(tmp_path, 'green'))
    latest = library.catalog.photo(photo['id'])['primary_export_id']
    with library.catalog.connect() as db:
        db.execute('UPDATE photos SET primary_export_id=? WHERE id=?', (first, photo['id']))
    result = library.catalog.photo(photo['id']); attach_photo(library.catalog, result)
    assert result['primary_export_id'] == first
    assert result['latest_export_id'] == latest
    assert [a['version'] for a in result['assets'] if a['kind'] == 'export'] == [1, 2]

def test_reassociate_detached_preserves_asset_and_version(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    original_bytes = {a['id']: Path(a['path']).read_bytes() for a in library.catalog.photo(photo['id'])['assets']}
    exports.relink_export(library, photo['id'], detached['id'])
    after = library.catalog.photo(photo['id'])
    assert next(a for a in after['assets'] if a['id'] == detached['id'])['path'].endswith('camera_v1.jpg')
    assert not library.catalog.rows('SELECT * FROM detached_exports')
    assert all(Path(a['path']).read_bytes() == original_bytes[a['id']] for a in after['assets'] if a['id'] in original_bytes)

def test_detached_trash_restore_and_purge_are_single_asset(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    originals = {a['path']: Path(a['path']).read_bytes() for a in library.catalog.photo(photo['id'])['assets']}
    exports.trash_detached_export(library, photo['id'], detached['id'])
    rows = exports.list_detached_trash(library)
    assert len(rows) == 1 and rows[0]['id'] == 'export:' + detached['id']
    assert not library.catalog.photos(trashed=True)
    assert all(Path(p).read_bytes() == data for p, data in originals.items())
    result = exports.restore_detached_exports(library, [rows[0]['id']]); assert not result['errors']
    assert Path(detached['path']).is_file() and not exports.list_detached_trash(library)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    result = exports.purge_detached_exports(library, [rows[0]['id']]); assert not result['errors']
    assert all(Path(p).read_bytes() == data for p, data in originals.items())
    assert not library.catalog.rows('SELECT * FROM detached_exports')

def test_purge_rejects_replacement_and_preserves_unknown_files(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    row = exports.list_detached_trash(library)[0]
    path = Path(row['assets'][0]['path']); path.write_bytes(b'foreign replacement')
    unknown = path.parent / 'untracked.txt'; unknown.write_text('keep')
    result = exports.purge_detached_exports(library, [row['id']])
    assert result['errors'] and path.read_bytes() == b'foreign replacement'
    assert unknown.read_text() == 'keep'

def test_single_asset_trash_is_not_absorbed_by_original_photo_trash(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    asset_path = Path(exports.list_detached_trash(library)[0]['assets'][0]['path'])
    result = library.trash_photos([photo['id']]); assert not result['errors']
    assert asset_path.is_file()
    assert len(exports.list_detached_trash(library)) == 1
    result = exports.restore_detached_exports(library, ['export:' + detached['id']])
    assert result['errors'] and asset_path.is_file()
    assert not library.restore_photos([photo['id']])['errors']
    assert not exports.restore_detached_exports(library, ['export:' + detached['id']])['errors']

def test_purge_unknown_asset_path_never_deletes_normal_photo(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    original = library.catalog.photo(photo['id'])['assets'][0]['path']
    with library.catalog.connect() as db:
        db.execute('UPDATE detached_export_trash SET path=? WHERE id=?', (original, detached['id']))
    result = exports.purge_detached_exports(library, ['export:' + detached['id']])
    assert result['errors'] and Path(original).is_file()

def test_export_number_survives_single_asset_permanent_deletion(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    assert not exports.purge_detached_exports(library, ['export:' + detached['id']])['errors']
    library.link_export(photo['id'], export_file(tmp_path, 'green'))
    assert next(a for a in library.catalog.photo(photo['id'])['assets'] if a['kind'] == 'export')['path'].endswith('camera_v2.jpg')

def test_whole_photo_purge_leaves_independent_asset_available_to_delete(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    trash_id = 'export:' + detached['id']
    assert not library.trash_photos([photo['id']])['errors']
    assert not library.purge_trash([photo['id']])['errors']
    row = exports.list_detached_trash(library)[0]
    assert Path(row['assets'][0]['path']).is_file()
    assert exports.restore_detached_exports(library, [trash_id])['errors']
    assert not exports.purge_detached_exports(library, [trash_id])['errors']
    assert not exports.list_detached_trash(library)

def test_single_asset_trash_failure_rolls_back(library, tmp_path, monkeypatch):
    from pianji import fileops
    photo, detached = detach(library, tmp_path)
    def denied(*args): raise PermissionError('occupied')
    monkeypatch.setattr(fileops, 'transfer', denied)
    with pytest.raises(PermissionError): exports.trash_detached_export(library, photo['id'], detached['id'])
    assert Path(detached['path']).is_file()
    assert library.catalog.rows('SELECT * FROM detached_exports WHERE id=?', (detached['id'],))
    assert not exports.list_detached_trash(library)

def test_single_asset_purge_failure_restart_and_retry_keeps_restore_blocked(library, tmp_path, monkeypatch):
    photo, detached = detach(library, tmp_path)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    trash_id = 'export:' + detached['id']
    target = Path(exports.list_detached_trash(library)[0]['assets'][0]['path'])
    unknown = target.parent / 'unknown.txt'; unknown.write_text('untouched')
    real = Path.unlink
    def occupied(path, *args, **kwargs):
        if path == target: raise PermissionError('occupied')
        return real(path, *args, **kwargs)
    with monkeypatch.context() as m:
        m.setattr(Path, 'unlink', occupied)
        assert exports.purge_detached_exports(library, [trash_id])['errors']
    root = library.root; library.close(); reopened = Library(root)
    try:
        assert exports.list_detached_trash(reopened)[0]['purge_pending']
        assert exports.restore_detached_exports(reopened, [trash_id])['errors']
        assert not exports.purge_detached_exports(reopened, [trash_id])['errors']
        assert unknown.read_text() == 'untouched'
    finally: reopened.close()

def test_detached_purge_does_not_traverse_junction(library, tmp_path):
    import subprocess
    photo, detached = detach(library, tmp_path)
    exports.trash_detached_export(library, photo['id'], detached['id'])
    row = exports.list_detached_trash(library)[0]
    target = Path(row['assets'][0]['path'])
    outside = tmp_path / 'outside'; outside.mkdir()
    moved = outside / target.name; target.rename(moved)
    target.parent.rmdir()
    subprocess.run(['cmd', '/c', 'mklink', '/J', str(target.parent), str(outside)], check=True, capture_output=True)
    try:
        result = exports.purge_detached_exports(library, [row['id']])
        assert result['errors'] and moved.is_file()
    finally: target.parent.rmdir()

def test_mark_and_unlink_reject_queued_photo(library, tmp_path):
    from pianji.services import edit_tasks
    photo = library.catalog.photos()[0]
    library.link_export(photo['id'], export_file(tmp_path))
    # Use the durable queue representation; no Photoshop process is required.
    with library.catalog.connect() as db:
        db.execute("INSERT INTO edit_queue(singleton,id,remaining_ids,completed_ids,export_dirs,return_context) VALUES(1,?,?,?,?,?)",
                   ('queue', '["' + photo['id'] + '"]', '[]', '{}', '{}'))
    result = library.set_finished([photo['id']], False)
    assert result['errors']
    with pytest.raises(ValueError): library.unlink_export(photo['id'])
    assert any(a['kind'] == 'export' for a in library.catalog.photo(photo['id'])['assets'])

def test_batch_history_matches_current_photo_and_retains_original_names(library, tmp_path):
    from pianji.catalog_export_versions import attach_photos
    photo, detached = detach(library, tmp_path)
    library.link_export(photo['id'], export_file(tmp_path, 'green'))
    rows = library.catalog.photos()
    attach_photos(library.catalog, rows)
    current = library.catalog.photo(photo['id'])
    assert rows[0]['latest_export_id'] == current['latest_export_id']
    assert rows[0]['detached_exports'] == current['detached_exports']
    person = library.catalog.add_person(photo['activity_id'], 'Other')
    assert not library.set_person([photo['id']], person['id'])['errors']
    assert next(a for a in library.catalog.photo(photo['id'])['assets'] if a['kind'] == 'export')['path'].endswith('camera_v2.jpg')

def test_bridge_mixed_trash_restore_and_clear(library, tmp_path):
    from pianji.bridge import Bridge
    from test_jobs import wait
    photo, detached = detach(library, tmp_path)
    bridge = Bridge(tmp_path / 'config'); bridge._lib = library
    try:
        task = bridge.trash_detached_export(photo['id'], detached['id'])
        assert task['ok'] and wait(bridge._jobs, task['data']['task_id'])['status'] == 'succeeded'
        assert not library.trash_photos([photo['id']])['errors']
        rows = bridge.list_trash()['data']
        assert {row['id'] for row in rows} == {photo['id'], 'export:' + detached['id']}
        # Asset-first selection is reordered so its original is available.
        task = bridge.restore_photos(['export:' + detached['id'], photo['id']])
        assert wait(bridge._jobs, task['data']['task_id'])['status'] == 'succeeded'
        assert bridge.list_trash()['data'] == []
        assert Path(library.catalog.rows('SELECT path FROM detached_exports')[0]['path']).is_file()
        task = bridge.trash_detached_export(photo['id'], detached['id'])
        assert wait(bridge._jobs, task['data']['task_id'])['status'] == 'succeeded'
        task = bridge.purge_trash(['export:' + detached['id']])
        assert wait(bridge._jobs, task['data']['task_id'])['status'] == 'succeeded'
        assert library.catalog.photo(photo['id'])['assets']
    finally:
        bridge._lib = None; bridge._close()

def test_existing_legacy_export_is_registered_without_renaming(library, tmp_path):
    from pianji.catalog_export_versions import migrate
    photo = library.catalog.photos()[0]
    source = export_file(tmp_path)
    target = library._folder(photo['activity_id'], photo['person_id'], True, 'export') / 'legacy-final-image.jpg'
    target.parent.mkdir(parents=True, exist_ok=True); target.write_bytes(source.read_bytes())
    from pianji.fileops import digest
    with library.catalog.connect() as db:
        db.execute('INSERT INTO assets VALUES(?,?,?,?,?)', ('legacy', photo['id'], 'export', str(target), digest(target)))
    migrate(library.catalog)
    assert target.is_file()
    assert next(a for a in library.catalog.photo(photo['id'])['assets'] if a['id'] == 'legacy')['path'] == str(target)
    library.link_export(photo['id'], source)
    assert next(a for a in library.catalog.photo(photo['id'])['assets'] if a['id'] == 'legacy')['path'] == str(target)
    assert next(a for a in library.catalog.photo(photo['id'])['assets'] if a['id'] != 'legacy' and a['kind'] == 'export')['path'].endswith('camera_v2.jpg')

def test_reassociate_unedited_photo_moves_originals_in_same_operation(library, tmp_path):
    photo, detached = detach(library, tmp_path)
    assert not library.set_edited([photo['id']], False)['errors']
    before = library.catalog.photo(photo['id'])
    original_bytes = {a['id']: Path(a['path']).read_bytes() for a in before['assets']}
    assert all('选出原片' in Path(a['path']).parts for a in before['assets'])
    operation_id = exports.relink_export(library, photo['id'], detached['id'])
    after = library.catalog.photo(photo['id'])
    assert after['edited'] == 1
    assert all('已修原片' in Path(a['path']).parts for a in after['assets'] if a['id'] in original_bytes)
    assert all(Path(a['path']).read_bytes() == original_bytes[a['id']] for a in after['assets'] if a['id'] in original_bytes)
    assert not any(Path(a['path']).exists() for a in before['assets'])
    operation = library.catalog.operation(operation_id)
    assert {c['src'] for c in operation['payload']['changes']} == {a['path'] for a in before['assets']} | {detached['path']}
    assert next(a for a in after['assets'] if a['id'] == detached['id'])['path'].endswith('camera_v1.jpg')

def test_reassociate_rejects_waiting_queue_photo_without_changes(library, tmp_path):
    import json
    photo, detached = detach(library, tmp_path)
    assert not library.set_edited([photo['id']], False)['errors']
    before = library.catalog.photo(photo['id'])
    with library.catalog.connect() as db:
        db.execute('INSERT INTO edit_queue(singleton,id,remaining_ids,completed_ids,export_dirs,return_context) VALUES(1,?,?,?,?,?)',
                   ('queue', json.dumps(['other-current-photo', photo['id']]), '[]', '{}', '{}'))
    with pytest.raises(ValueError, match='队列'):
        exports.relink_export(library, photo['id'], detached['id'])
    assert library.catalog.photo(photo['id']) == before
    assert Path(detached['path']).is_file()
    assert library.catalog.rows('SELECT * FROM detached_exports WHERE id=?', (detached['id'],))

def test_reassociate_move_failure_restores_originals_and_detached_file(library, tmp_path, monkeypatch):
    from pianji import fileops
    photo, detached = detach(library, tmp_path)
    assert not library.set_edited([photo['id']], False)['errors']
    before = library.catalog.photo(photo['id'])
    bytes_before = {a['path']: Path(a['path']).read_bytes() for a in before['assets']} | {detached['path']: Path(detached['path']).read_bytes()}
    real_transfer = fileops.transfer
    count = 0
    def fail_second(src, dst, move):
        nonlocal count
        count += 1
        if count == 2:
            raise PermissionError('second file occupied')
        return real_transfer(src, dst, move)
    with monkeypatch.context() as patch:
        patch.setattr(fileops, 'transfer', fail_second)
        with pytest.raises(PermissionError, match='occupied'):
            exports.relink_export(library, photo['id'], detached['id'])
    assert library.catalog.photo(photo['id']) == before
    assert all(Path(path).read_bytes() == data for path, data in bytes_before.items())
    assert not library.catalog.rows("SELECT id FROM operations WHERE phase!='committed'")
    exports.relink_export(library, photo['id'], detached['id'])
    assert all('已修原片' in Path(a['path']).parts for a in library.catalog.photo(photo['id'])['assets'] if a['kind'] in ('jpeg', 'raw'))
