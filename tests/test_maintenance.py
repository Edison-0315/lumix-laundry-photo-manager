from pathlib import Path
import pytest
from test_edit_queue import library_with_photos
from pianji.library import Library
from pianji.services import maintenance as m
from pianji.previews import PreviewCache


def test_check_search_copy_and_conflict(tmp_path):
    lib, ids, out = library_with_photos(tmp_path)
    try:
        path = Path(lib.catalog.photo(ids[0])['assets'][0]['path'])
        moved = out/'renamed.jpg'
        path.rename(moved)
        assert len(m.check(lib, False)['issues']) == 1
        plan = m.locate(lib, out)
        assert not path.exists() and len(plan['matches']) == 1
        path.write_bytes(b'new')
        with pytest.raises(ValueError):
            m.recover(lib, plan)
        assert path.read_bytes() == b'new'
        assert not m.check(lib, False)['issues']
        assert len(m.check(lib, True)['issues']) == 1
        path.unlink()
        m.recover(lib, plan)
        assert path.read_bytes() == moved.read_bytes()
        assert not m.check(lib, True)['issues']
    finally:
        lib.close()


@pytest.mark.parametrize('full', [False, True])
def test_restore_new_root_including_trash(tmp_path, full):
    lib, ids, out = library_with_photos(tmp_path)
    try:
        lib.set_finished(ids[:1], True)
        lib.trash_photos(ids[1:2])
        folder = Path(m.backup(lib, out, full))
        assert (folder/'files').exists() == full
        target = Path(m.restore(lib, folder, out))
        copy = Library(target)
        try:
            assert not m.check(copy, True)['issues']
            copy.restore_photos(ids[1:2])
            assert len(copy.catalog.photos()) == 3
            assert all(Path(a['path']).is_relative_to(target) for p in copy.catalog.photos() for a in p['assets'])
            assert len(lib.catalog.photos()) == 2
        finally:
            copy.close()
        (folder/'catalog.sqlite3').write_bytes(b'bad')
        before = set(out.iterdir())
        with pytest.raises(ValueError):
            m.restore(lib, folder, out)
        assert set(out.iterdir()) == before
    finally:
        lib.close()


def test_cache_ownership(tmp_path):
    cache = PreviewCache(tmp_path)
    kept = tmp_path/'private.jpg'
    kept.write_bytes(b'keep')
    generated = tmp_path/('a'*64+'.jpg')
    generated.write_bytes(b'cache')
    assert cache.maintenance()['bytes'] == 5
    assert cache.maintenance(True)['count'] == 0
    assert kept.read_bytes() == b'keep'


def test_full_restore_without_originals_and_damaged_media(tmp_path):
    from pianji.services import exports
    lib, ids, out = library_with_photos(tmp_path)
    try:
        lib.set_finished(ids[:1], True)
        ident = lib.catalog.photo(ids[0])['primary_export_id']
        lib.unlink_export(ids[0], ident)
        exports.trash_detached_export(lib, ids[0], ident)
        folder = Path(m.backup(lib, out, True))
        meta = Path(m.backup(lib, out, False))
        file = Path(lib.catalog.photo(ids[1])['assets'][0]['path'])
        file.rename(out/'removed.jpg')
        with pytest.raises(ValueError):
            m.restore(lib, meta, out)
        copy = Library(m.restore(lib, folder, out))
        try:
            assert not exports.restore_detached_exports(copy, ['export:'+ident])['errors']
            restored = copy.catalog.rows('SELECT path FROM detached_exports')[0]
            assert Path(restored['path']).is_relative_to(copy.root)
            assert Path(restored['path']).is_file()
            assert len(exports.list_detached_trash(lib)) == 1
        finally:
            copy.close()
        (folder/'files'/'0').write_bytes(b'corrupt')
        before = set(out.iterdir())
        with pytest.raises(ValueError):
            m.restore(lib, folder, out)
        assert set(out.iterdir()) == before
    finally:
        lib.close()


def test_bridge_search_is_single_use_and_never_writes_to_source(tmp_path):
    from pianji.bridge import Bridge
    lib, ids, out = library_with_photos(tmp_path)
    source = tmp_path/'source'
    bridge = Bridge(tmp_path/'config', dialog=lambda kind: str(source))
    bridge._lib = lib
    bridge._grants['source'] = source
    try:
        call = bridge.library_maintenance
        path = Path(lib.catalog.photo(ids[0])['assets'][0]['path'])
        path.rename(out/'gone.jpg')
        original = {file:file.read_bytes() for file in source.iterdir()}
        assert not call('full')['ok']
        assert call('quick')['data']['issues']
        token = call('locate')['data']['token']
        assert not path.exists()
        assert call('recover',token)['data'] == 1
        assert not call('recover',token)['ok']
        assert not call('deep')['data']['issues']
        assert original == {file:file.read_bytes() for file in source.iterdir()}
    finally:
        bridge._close()
