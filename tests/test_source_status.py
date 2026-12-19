from pathlib import Path
from PIL import Image

from pianji.discovery import scan_source
from pianji.library import Library
from pianji.services import source_status
from pianji.bridge import Bridge
from test_jobs import wait


def scan(bridge):
    token = bridge.choose_source()['data']['token']
    return wait(bridge._jobs, bridge.scan(token)['data']['task_id'])['result']


def test_resume_scan_and_independent_sorts_across_restart(tmp_path):
    src = tmp_path / 'SD'
    src.mkdir()
    for name in ('A', 'B'):
        Image.new('RGB', (20, 20), 'red').save(src / (name + '.jpg'))
    def make_bridge():
        return Bridge(tmp_path / 'settings', dialog=lambda _: str(src))
    bridge = make_bridge()
    try:
        first = scan(bridge)
        ids = [p['id'] for p in first['photos']]
        sorts = {'sd': 'rating-desc', 'library': 'date-asc', 'all': 'name-asc'}
        assert bridge.save_settings({'photo_sorts': sorts})['ok']
        assert not bridge.save_settings({'photo_sorts': {'sd': 'INVALID'}})['ok']
        save = bridge.save_pick_session
        assert save(first['scan_id'], ids, '*', 460, 2)['ok']
        assert not save(first['scan_id'], ['unknown'], '*', 0, 3)['ok']
        save(first['scan_id'], [], '', 0, 1)
    finally:
        bridge._close()
    Image.new('RGB', (20, 20), 'blue').save(src / (first['photos'][1]['stem'] + '.jpg'))
    bridge = make_bridge()
    try:
        assert bridge.get_settings()['data']['photo_sorts'] == sorts
        second = scan(bridge)
        resume = second['resume']
        assert resume['ids'] == [ids[0]] and resume['folder'] == '*' and resume['scroll'] == 460
        assert bridge.save_pick_session(second['scan_id'], [], '', 0, 1)['ok']
        assert not scan(bridge).get('resume')
    finally:
        bridge._close()


def test_status_bridge_only_reads_authorized_scan_and_refreshes_after_import(tmp_path):
    src = tmp_path / 'SD'
    src.mkdir()
    Image.new('RGB', (20, 20), 'orange').save(src / 'test.jpg')
    bridge = Bridge(tmp_path / 'settings', dialog=lambda _: str(src))
    try:
        bridge._switch_library(tmp_path / 'library')
        first = scan(bridge)
        ident = first['photos'][0]['id']
        status = bridge.source_import_status
        assert not status('unknown', [ident], True)['ok']
        assert not status(first['scan_id'], ['not-granted'], True)['ok']
        assert status(first['scan_id'], [ident], True)['data']['marks'] == {}
        bridge._lib.import_groups([bridge._scans[first['scan_id']][ident]], 'event')
        assert status(first['scan_id'], [ident], True)['data']['marks'] == {ident:'complete'}
        bridge._switch_library(tmp_path / 'another')
        assert status(first['scan_id'], [ident], False)['data']['marks'] == {}
    finally:
        bridge._close()


def test_close_persists_last_click_before_ui_timer(tmp_path):
    from test_review_close import Window
    src = tmp_path / 'SD'
    src.mkdir()
    Image.new('RGB', (20, 20), 'green').save(src / 'last.jpg')
    bridge = Bridge(tmp_path / 'config', dialog=lambda _: str(src))
    first = scan(bridge)
    ident = first['photos'][0]['id']
    try:
        bridge._window = Window({'ratings': 0, 'picks': [first['scan_id'], [ident], '*', 66, 2]})
        assert bridge._confirm_review_close()
    finally:
        bridge._close()
    bridge = Bridge(tmp_path / 'config', dialog=lambda _: str(src))
    try:
        assert scan(bridge)['resume']['ids'] == [ident]
    finally:
        bridge._close()


def test_check_imported_by_content_not_name_or_deleted_records(tmp_path):
    src = tmp_path / 'SD'
    src.mkdir()
    Image.new('RGB', (20, 20), 'red').save(src / 'A.jpg')
    (src / 'A.rw2').write_bytes(b'fixture raw')
    group, = scan_source(src)
    lib = Library(tmp_path / 'library')
    try:
        first = lib.import_groups([group], 'first', 'jpeg')
        assert source_status.match(lib, [group]) == {group.id: 'jpeg'}
        assert source_status.match(lib, [group], 'different') == {}
        lib.import_groups([group], 'first', 'both')
        assert source_status.match(lib, [group]) == {group.id: 'complete'}
        Image.new('RGB', (20, 20), 'blue').save(src / 'A.jpg')
        assert source_status.match(lib, [group]) == {group.id: 'raw'}
        lib.trash_photos(first['imported'])
        assert source_status.match(lib, [group]) == {}
    finally:
        lib.close()


def test_missing_file_does_not_hide_other_entries(tmp_path):
    src = tmp_path / 'SD'
    src.mkdir()
    for name in ('A', 'B'):
        Image.new('RGB', (14, 24), 'red').save(src / (name + '.jpg'))
    a, b = scan_source(src)
    lib = Library(tmp_path / 'library')
    try:
        lib.import_groups([a], 'event')
        Path(a.files[0].path).unlink()
        errors = []
        assert source_status.match(lib, [a, b], errors=errors) == {b.id: 'complete'}
        assert errors and errors[0]['id'] == a.id
        assert errors[0]['path'] == a.files[0].path
    finally:
        lib.close()
