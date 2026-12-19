import json
from pathlib import Path
from contextlib import closing

import pytest
from PIL import Image

from pianji.bridge import Bridge
from pianji.discovery import scan_source
from pianji.library import Library
from pianji.services import delivery, edit_tasks, exports, maintenance, source_status
from test_edit_queue import library_with_photos, opened, start_queue, final_file


def test_failed_startup_does_not_create_library_and_can_retry(tmp_path):
    cfg = tmp_path/'cfg'
    cfg.mkdir()
    root = tmp_path/'lib'
    root.mkdir()
    (cfg/'settings.json').write_text(json.dumps({'library':str(root)}))
    for reason in ('missing', 'locked', 'future', 'broken'):
        if reason == 'locked':
            owner = Library(root)
        if reason == 'future':
            with owner.catalog.connect() as db:
                db.execute('UPDATE identity_schema SET version=99')
        if reason == 'broken':
            (root/'.片集'/'catalog.sqlite3').write_bytes(b'invalid')
        bridge = Bridge(cfg)
        try:
            settings = bridge.get_settings()['data']
            assert settings['library_error'] and not settings['library_available']
            assert bridge.list_libraries()['data'][0]['path'] == str(root)
            if reason == 'missing':
                assert not (root/'.片集').exists()
            if reason == 'locked':
                owner.close()
                assert bridge.open_library(str(root))['ok']
                assert not bridge.get_settings()['data'].get('library_error')
        finally:
            bridge._close()


@pytest.mark.parametrize('full', [False, True])
@pytest.mark.parametrize('detached', [False, True])
def test_restore_new_receipt_refuses_replacement(tmp_path, full, detached):
    lib, ids, out = library_with_photos(tmp_path)
    with closing(lib):
        i = ids[0]
        if detached:
            lib.set_finished([i], True)
            asset = lib.catalog.photo(i)['primary_export_id']
            lib.unlink_export(i, asset)
            exports.trash_detached_export(lib,i,asset)
            purge = lambda obj: exports.purge_detached_exports(obj,['export:'+asset])
        else:
            lib.trash_photos([i])
            purge = lambda obj: obj.purge_trash([i])
        snapshot = Path(maintenance.backup(lib,out,full))
        with closing(Library(maintenance.restore(lib,snapshot,out))) as new:
            assert not purge(new)['errors']
        with closing(Library(maintenance.restore(lib,snapshot,out))) as new:
            file = next(f for f in (new.catalog.meta/'回收站').rglob('*') if f.is_file())
            other = file.with_suffix('.old')
            file.rename(other)
            file.write_bytes(other.read_bytes())
            assert purge(new)['errors'] and file.exists()
        assert any(f.is_file() for f in (lib.catalog.meta/'回收站').rglob('*'))


def test_purge_cleans_related_data_and_repairs_stack(tmp_path):
    lib, ids, _ = library_with_photos(tmp_path)
    with closing(lib):
        i,j,k = ids
        lib.set_finished([i], True)
        with lib.catalog.connect() as db:
            db.execute("INSERT INTO identities VALUES('who','name',?)",(i,))
            db.execute("INSERT INTO photo_reviews VALUES(?,5)",(i,))
            db.execute("INSERT INTO review_stacks VALUES('s',?,1)",(i,))
            db.executemany("INSERT INTO review_stack_members VALUES('s',?)",[(v,) for v in ids])
            db.execute("INSERT INTO photo_faces(id,photo_id,box,manual) VALUES('face',?,'[]',0)",(i,))
        lib.trash_photos([i,j])
        assert not lib.purge_trash([i])['errors']
        for t in ('photo_faces','photo_reviews','photo_capture','export_versions','review_stack_members'):
            assert not lib.catalog.rows(f'SELECT * FROM {t} WHERE photo_id=?',(i,))
        assert lib.catalog.rows("SELECT cover_photo_id FROM identities WHERE id='who'")[0]['cover_photo_id'] is None
        assert lib.catalog.rows('SELECT cover_id FROM review_stacks')[0]['cover_id'] in (j,k)
        assert not lib.purge_trash([j])['errors']
        assert not lib.catalog.rows('SELECT * FROM review_stacks')
        assert lib.catalog.photo(k)


def test_single_unknown_requires_confirmation(tmp_path):
    lib, ids, out = library_with_photos(tmp_path)
    with closing(lib):
        start_queue(lib,ids[:1],out)
        opened(lib)
        final_file(out/'other.jpg')
        sizes = {}
        edit_tasks.collect_edit_task(lib,sizes)
        assert edit_tasks.collect_edit_task(lib,sizes)['state']=='needs_confirmation'
        assert not lib.catalog.photo(ids[0])['primary_export_id']


def test_missing_visible_and_colliding_names_share_number(tmp_path):
    lib, ids, out = library_with_photos(tmp_path)
    with closing(lib):
        Image.new('RGB',(30,40),'green').save(out/'p0.jpg')
        second = lib.import_groups(scan_source(out),'second')['imported'][0]
        lib.set_finished([second],True)
        plan = delivery.plan(lib,[ids[0],second],True)
        assert [Path(name).stem for _,name,*_ in plan['files']] == ['p0','p0 (2)','p0 (2)']
        groups = scan_source(tmp_path/'source')
        group = next(g for g in groups if g.stem=='p0')
        path = Path(lib.catalog.photo(ids[0])['assets'][0]['path'])
        path.rename(out/'renamed.jpg')
        assert source_status.match(lib,[group])[group.id]=='missing'


def test_legacy_audit_read_only_and_no_deletion_authority(tmp_path):
    lib, ids, _ = library_with_photos(tmp_path)
    with closing(lib):
        lib.trash_photos(ids[:1])
        file = Path(lib.catalog.assets(ids[0])[0]['path'])
        with lib.catalog.connect() as db:
            db.execute("DELETE FROM operations WHERE kind='trash'")
            db.execute("INSERT INTO photo_reviews VALUES('orphan',4)")
        before = file.read_bytes()
        issues = maintenance.check(lib, True)['issues']
        assert any('photo_reviews' in issue for issue in issues)
        assert any('凭证' in issue for issue in issues)
        assert lib.purge_trash(ids[:1])['errors']
        assert file.read_bytes() == before
        assert lib.catalog.rows("SELECT * FROM photo_reviews WHERE photo_id='orphan'")


def test_dual_format_missing_and_recovered(tmp_path):
    from test_edit_tasks import make_library
    with closing(make_library(tmp_path)) as lib:
        photo = lib.catalog.photos()[0]
        group, = scan_source(tmp_path/'SD')
        for asset in photo['assets']:
            path = Path(asset['path'])
            moved = tmp_path/path.name
            path.rename(moved)
            assert source_status.match(lib,[group])[group.id]=='missing'
            moved.rename(path)
            assert source_status.match(lib,[group])[group.id]=='complete'


def test_duplicate_single_across_activities_and_zip(tmp_path):
    import zipfile
    lib, ids, out = library_with_photos(tmp_path)
    with closing(lib):
        Image.new('RGB',(30,40),'green').save(out/'p0.jpg')
        second = lib.import_groups(scan_source(out),'second')['imported'][0]
        lib.set_finished([second],True)
        plan = delivery.plan(lib,[ids[0],second],True)
        with zipfile.ZipFile(delivery.write(lib,plan,out,True,[])) as archive:
            assert archive.read('成片/p0 (2).jpg') == archive.read('原片 JPEG/p0 (2).jpg')
            assert archive.read('原片 JPEG/p0.jpg') != archive.read('成片/p0 (2).jpg')
        target = out/'results'
        target.mkdir()
        edit_tasks.start_edit_task(lib,ids[0],target,{})
        final_file(target/'p0.jpg')
        sizes = {}
        edit_tasks.collect_edit_task(lib,sizes)
        assert edit_tasks.collect_edit_task(lib,sizes)['state']=='needs_confirmation'


def test_group_purge_preserves_independent_version_then_cleans_it(tmp_path):
    lib, ids, _ = library_with_photos(tmp_path)
    with closing(lib):
        i = ids[0]
        lib.set_finished([i],True)
        asset = lib.catalog.photo(i)['primary_export_id']
        lib.unlink_export(i,asset)
        exports.trash_detached_export(lib,i,asset)
        lib.trash_photos([i])
        assert not lib.purge_trash([i])['errors']
        records = lambda: lib.catalog.rows('SELECT * FROM export_versions WHERE id=?',(asset,))
        assert records()
        assert not maintenance.check(lib,True)['issues']
        assert not exports.purge_detached_exports(lib,['export:'+asset])['errors']
        assert not records()


def test_offline_and_readonly_startup(tmp_path):
    import stat
    cfg = tmp_path/'config'
    cfg.mkdir()
    root = tmp_path/'detached'
    (cfg/'settings.json').write_text(json.dumps({'library':str(root)}))
    bridge = Bridge(cfg)
    try:
        assert bridge.get_settings()['data']['library_error']
        assert not root.exists()
    finally:
        bridge._close()
    Library(root).close()
    db = root/'.片集'/'catalog.sqlite3'
    db.chmod(stat.S_IREAD)
    try:
        bridge = Bridge(cfg)
        try:
            assert '只读' in bridge.get_settings()['data']['library_error']
        finally:
            bridge._close()
    finally:
        db.chmod(stat.S_IWRITE)


@pytest.mark.parametrize('full',[False,True])
def test_restored_mixed_trash_batch(tmp_path, full):
    lib, ids, out = library_with_photos(tmp_path)
    with closing(lib):
        lib.set_finished(ids,True)
        detached=[]
        for i in ids[:2]:
            asset = lib.catalog.photo(i)['primary_export_id']
            lib.unlink_export(i,asset)
            exports.trash_detached_export(lib,i,asset)
            detached.append('export:'+asset)
        lib.trash_photos(ids)
        snapshot = Path(maintenance.backup(lib,out,full))
        with closing(Library(maintenance.restore(lib,snapshot,out))) as new:
            assert not maintenance.check(new,True)['issues']
            assert new.purge_trash(ids)['deleted']==ids
            assert exports.purge_detached_exports(new,detached)['deleted']==detached
            assert not maintenance.check(new,True)['issues']
        assert len(lib.catalog.rows('SELECT * FROM trashed_photos'))==3
        assert len(exports.list_detached_trash(lib))==2
