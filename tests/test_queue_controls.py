from pathlib import Path
import os
import time
import pytest

from pianji.library import Library
from pianji.services import edit_tasks as tasks, queue_controls as controls
from test_edit_queue import library_with_photos, start_queue, opened, final_file


def create(tmp_path):
    lib, ids, out = library_with_photos(tmp_path)
    task = start_queue(lib, ids[:2], out)
    opened(lib)
    return lib, ids, out, task['id']


def collect(lib):
    sizes = {}
    tasks.collect_edit_task(lib, sizes)
    return tasks.collect_edit_task(lib, sizes)


def test_pause_persists_and_collects_on_resume_without_reopening(tmp_path):
    lib, ids, out, key = create(tmp_path)
    try:
        controls.pause(lib, key, True)
        final_file(out / 'p0.jpg')
        assert collect(lib)['paused']
        lib.close()
        lib = Library(tmp_path / 'library')
        assert tasks.current_edit_task(lib)['paused']
        assert tasks.claim_pending_open(lib) is None
        with pytest.raises(ValueError):
            tasks.prepare_retry(lib)
        assert collect(lib)['photo_id'] == ids[0]
        controls.pause(lib, key, False)
        assert tasks.claim_pending_open(lib) is None
        assert collect(lib)['state'] == 'completed'
        assert tasks.current_edit_task(lib)['photo_id'] == ids[1]
        with pytest.raises(ValueError):
            controls.skip(lib, key)
    finally:
        lib.close()


def test_queue_dedupe_reorder_remove_and_skip_protects_late_outputs(tmp_path):
    lib, ids, out, key = create(tmp_path)
    a,b,c = ids
    try:
        view = controls.enqueue(lib, key, [a,c,c,b], 'next', {})
        assert view['queue']['remaining_ids'] == [c,b]
        with pytest.raises(ValueError):
            controls.arrange(lib, key, [b,b])
        assert controls.arrange(lib, key, [b,c])['queue']['remaining_ids'] == [b,c]
        assert controls.remove(lib, key, c)['queue']['remaining_ids'] == [b]
        with pytest.raises(ValueError):
            controls.remove(lib, key, a)
        view = controls.skip(lib, key)
        assert view['queue']['skipped_ids'] == [a]
        assert view['queue']['completed'] == 0 and view['queue']['total'] == 2
        assert [lib.catalog.photo(i)['edited'] for i in ids] == [0,1,0]
        opened(lib)
        final_file(out / 'p0_v2.jpg')
        assert collect(lib)['state'] == 'watching'
        assert not lib.catalog.photo(b)['primary_export_id']
        assert controls.skip(lib, view['id'])['state'] == 'skipped'
        assert tasks.current_edit_task(lib) is None
    finally:
        lib.close()


def test_manual_project_receipt_checked_and_skip_retains_project(tmp_path):
    lib, ids, out, key = create(tmp_path)
    try:
        file = out / '改名.psd'
        file.write_bytes(b'draft')
        stamp = time.time()+2
        os.utime(file,(stamp,stamp))
        assert collect(lib)['state'] == 'needs_work_confirmation'
        with pytest.raises(ValueError):
            controls.project(lib, key, str(out / 'other.psd'))
        file.write_bytes(b'new draft')
        with pytest.raises(ValueError):
            controls.project(lib, key, str(file))
        os.utime(file,(stamp+3,stamp+3))
        assert collect(lib)['state'] == 'needs_work_confirmation'
        controls.project(lib, key, str(file))
        status = tasks.current_edit_task(lib)['tracked']
        assert status[0]['status'] == 'new'
        assert file.read_bytes() == b'new draft'
        controls.skip(lib, key)
        assert lib.catalog.photo(ids[0])['edited']
        assert any(x['kind']=='work' for x in lib.catalog.assets(ids[0]))
    finally:
        lib.close()


def test_reedit_skip_and_single_queue_add(tmp_path):
    lib, ids, out, key = create(tmp_path)
    try:
        tasks.finish_edit_task(lib)
        key = start_queue(lib,ids[:1],out)['id']
        opened(lib)
        assert controls.enqueue(lib,key,[ids[1]],'tail',{})['queue']['remaining_ids']==ids[1:2]
        controls.skip(lib,key)
        assert lib.catalog.photo(ids[0])['edited']
    finally:
        lib.close()


def test_legacy_active_task_and_matching_project_before_watcher(tmp_path):
    lib, ids, out, key = create(tmp_path)
    try:
        with lib.catalog.connect() as db:
            db.execute("UPDATE edit_task SET edit_baseline=NULL")
        task = controls.skip(lib,key)
        assert lib.catalog.photo(ids[0])['edited']
        opened(lib)
        project = out / 'p1.tif'
        project.write_bytes(b'project')
        stamp = time.time()+2
        os.utime(project,(stamp,stamp))
        with pytest.raises(ValueError,match='工程正在保存'):
            controls.skip(lib,task['id'])
        assert collect(lib)['tracked'][0]['status']=='new'
        assert controls.skip(lib,task['id'])['state']=='skipped'
        assert lib.catalog.photo(ids[1])['edited'] and project.is_file()
        assert not lib.catalog.rows('SELECT * FROM edit_skips')
    finally:
        lib.close()


def test_saved_in_place_does_not_move_back_to_pending(tmp_path):
    lib,ids,out,key = create(tmp_path)
    try:
        from PIL import Image
        photo=lib.catalog.photo(ids[0])
        path=Path(next(a for a in photo['assets'] if a['kind']=='jpeg')['path'])
        Image.new('RGB',(320,220),'blue').save(path)
        controls.skip(lib,key)
        assert path.exists() and lib.catalog.photo(ids[0])['edited']
    finally:
        lib.close()


def test_paused_queue_edit_survives_restart_and_rejects_old_order(tmp_path):
    lib, ids, out, key = create(tmp_path)
    try:
        controls.pause(lib,key,True)
        controls.enqueue(lib,key,ids,'tail',{})
        controls.arrange(lib,key,[ids[2],ids[1]])
        lib.close()
        lib=Library(tmp_path/'library')
        task=tasks.current_edit_task(lib)
        assert task['paused'] and task['queue']['remaining_ids']==[ids[2],ids[1]]
        controls.remove(lib,key,ids[2])
        with pytest.raises(ValueError):
            controls.arrange(lib,key,ids[1:])
        assert not lib.catalog.photo(ids[2])['edited']
    finally:
        lib.close()


def test_xmp_modified_missing_and_unchanged(tmp_path):
    from test_edit_tasks import make_library
    lib = make_library(tmp_path)
    out = tmp_path / 'output'
    out.mkdir()
    try:
        photo = lib.catalog.photos()[0]
        raw = next(a for a in photo['assets'] if a['kind']=='raw')
        Path(raw['path']).with_suffix('.xmp').write_bytes(b'old')
        key = start_queue(lib,[photo['id']],out)['id']
        controls.skip(lib,key)
        assert not lib.catalog.photo(photo['id'])['edited']
        key = start_queue(lib,[photo['id']],out)['id']
        xmp = Path(next(a for a in lib.catalog.assets(photo['id']) if a['kind']=='xmp')['path'])
        xmp.write_bytes(b'edited')
        assert tasks.current_edit_task(lib)['tracked'][0]['status']=='updated'
        xmp.unlink()
        assert tasks.current_edit_task(lib)['tracked'][0]['status']=='missing'
        xmp.write_bytes(b'new edit')
        controls.skip(lib,key)
        assert lib.catalog.photo(photo['id'])['edited'] and xmp.read_bytes()==b'new edit'
    finally:
        lib.close()


def test_bridge_add_from_other_activity_and_skip_launch_once(tmp_path, monkeypatch):
    from pianji.bridge import Bridge
    from pianji.discovery import scan_source
    from PIL import Image
    lib, ids, out, key = create(tmp_path)
    other = tmp_path/'other'
    other.mkdir()
    Image.new('RGB',(25,32),'purple').save(other/'another.jpg')
    lib.import_groups(scan_source(other),'第二场')
    ident = next(p['id'] for p in lib.catalog.photos() if p['stem']=='another')
    bridge = Bridge(tmp_path/'config',dialog=lambda _: None)
    bridge._lib = lib
    launches = []
    monkeypatch.setattr('pianji.bridge.open_in_photoshop',lambda lib,i,*a,**k: launches.append(i))
    try:
        assert bridge.add_edit_photos(key,[ident],'next')['data'] is None
        assert tasks.current_edit_task(lib)['queue']['remaining_ids']==ids[1:2]
        bridge._dialog=lambda _:str(out)
        assert bridge.add_edit_photos(key,[ident],'next')['data']['queue']['remaining_ids']==[ident,ids[1]]
        assert bridge.pause_edit_queue(key,True)['data']['paused']
        assert not bridge.skip_edit_photo(key)['ok']
        assert not bridge.pause_edit_queue(key,False)['data']['paused']
        assert bridge.skip_edit_photo(key)['data']['photo_id']==ident
        assert not bridge.skip_edit_photo(key)['ok']
        assert launches==[ident]
    finally:
        bridge._close()
