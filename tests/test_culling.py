"""Review metadata must survive restart, reimport and manual corrections."""
from PIL import Image
from pianji.bridge import Bridge
from pianji.discovery import scan_source


def setup_bridge(tmp_path, count=4):
    source = tmp_path / 'source'
    source.mkdir()
    for i in range(count):
        exif = Image.Exif()
        exif[270] = f'frame-{i}'
        Image.new('RGB', (30, 20), (100, 80, 50)).save(source / f'{i}.jpg', exif=exif)
    bridge = Bridge(tmp_path / 'config')
    bridge._switch_library(tmp_path / 'library')
    bridge._scans['scan'] = {g.id: g for g in scan_source(source)}
    return bridge, source


def data(result):
    assert result['ok'], result
    return result['data']


def imported(bridge, ids):
    task = data(bridge.import_selected('scan', ids, 'event', 'both'))['task_id']
    bridge._jobs.wait_task(task)
    return bridge._jobs.get_task(task)['result']


def restored(bridge, scan='scan'):
    state = data(bridge.review_state(scan))
    if state['restore_task_id']:
        bridge._jobs.wait_task(state['restore_task_id'])
    return data(bridge.review_state(scan))


def test_rating_restart_and_explicit_clear_survive_reimport(tmp_path):
    # Missing explicit-zero metadata would reapply the old source rating.
    bridge, source = setup_bridge(tmp_path, 1)
    try:
        ids = list(bridge._scans['scan'])
        assert data(bridge.rate_photos(ids, 5, 'scan'))['ratings'][ids[0]] == 5
        ident = imported(bridge, ids)['imported'][0]
        assert bridge._lib.catalog.photo(ident)['rating'] == 5
    finally:
        bridge._close()
    bridge = Bridge(tmp_path / 'config')
    try:
        assert data(bridge.review_state())['ratings'][ident] == 5
        assert data(bridge.rate_photos([ident], 0))['ratings'][ident] == 0
        bridge._scans['scan'] = {g.id: g for g in scan_source(source)}
        imported(bridge, list(bridge._scans['scan']))
        assert bridge._lib.catalog.photo(ident)['rating'] == 0
        for invalid in (True, -1, 6, 2.5, '3'):
            assert not bridge.rate_photos([ident], invalid)['ok']
    finally:
        bridge._close()


def test_manual_stack_survives_suggestions_and_partial_import(tmp_path):
    # Replacing all groups after suggestions or mapping attempted imports loses manual work.
    bridge, source = setup_bridge(tmp_path)
    try:
        ids = list(bridge._scans['scan'])
        state = data(bridge.edit_stack('merge', ids[:3], scan_id='scan'))
        stack = state['stacks'][0]
        data(bridge.edit_stack('cover', [], stack['id'], ids[1], 'scan'))
        task = data(bridge.suggest_stacks('scan'))['task_id']
        bridge._jobs.wait_task(task)
        state = data(bridge.review_state('scan'))
        assert state['stacks'][0]['manual'] is True
        assert state['stacks'][0]['cover_id'] == ids[1]
        missing_bytes = (source / '2.jpg').read_bytes()
        (source / '2.jpg').unlink()
        result = imported(bridge, ids[:3])
        assert len(result['imported']) == 2 and len(result['errors']) == 1
        state = data(bridge.review_state())
        assert len(state['stacks']) == 1
        assert set(state['stacks'][0]['member_ids']) == set(result['imported'])
        assert state['stacks'][0]['manual'] is True
        # A later retry must complete the already imported source group.
        (source / '2.jpg').write_bytes(missing_bytes)
        retry = imported(bridge, ids[:3])
        assert len(retry['imported']) == 1
        assert len(data(bridge.review_state())['stacks'][0]['member_ids']) == 3
        local = data(bridge.review_state())['stacks'][0]
        local_cover = next(i for i in local['member_ids'] if i != local['cover_id'])
        data(bridge.edit_stack('cover', [], local['id'], local_cover))
        imported(bridge, ids[:3])
        assert data(bridge.review_state())['stacks'][0]['cover_id'] == local_cover
    finally:
        bridge._close()


def test_burst_window_does_not_chain_unrelated_frames(tmp_path):
    # A pairwise-only time comparison would chain a whole shoot into one group.
    bridge, _ = setup_bridge(tmp_path)
    try:
        groups = list(bridge._scans['scan'].values())
        for i, group in enumerate(groups):
            group.captured_at = f'2026-11-01T12:00:0{i}'
            group.camera_id = 'camera-1'
        task = data(bridge.suggest_stacks('scan'))['task_id']
        bridge._jobs.wait_task(task)
        stacks = data(bridge.review_state('scan'))['stacks']
        assert stacks and max(len(s['member_ids']) for s in stacks) < 4
        assert sum(len(s['member_ids']) for s in stacks) <= 4
    finally:
        bridge._close()


def test_filters_merge_with_settings_and_reject_invalid_input(tmp_path):
    bridge = Bridge(tmp_path / 'config')
    try:
        data(bridge.save_settings({'thumbnail_size': 200}))
        filters = [{'id': 'keepers', 'name': '候选', 'ratingFilter': 'min:4', 'stackMode': 'groups'}]
        assert data(bridge.save_review_filters(filters)) == filters
        assert data(bridge.get_settings())['thumbnail_size'] == 200
        assert not bridge.save_review_filters([{'id': 'bad', 'name': 'bad', 'ratingFilter': True}])['ok']
        aggregate = [{'id': 'all-library', 'name': '所有照片', 'libraryScope': 'all', 'activity': None}]
        assert data(bridge.save_review_filters(aggregate)) == aggregate
        identities = [{'id': 'people-index', 'name': '跨活动人物', 'libraryScope': 'identities', 'activity': None}]
        assert data(bridge.save_review_filters(identities)) == identities
        assert not bridge.save_review_filters([{'id': 'bad-scope', 'name': 'bad', 'libraryScope': 'sd'}])['ok']
    finally:
        bridge._close()


def test_library_rating_batch_is_atomic_and_manual_dissolve_stays_dissolved(tmp_path):
    bridge, _ = setup_bridge(tmp_path, 2)
    try:
        for n, group in enumerate(bridge._scans['scan'].values()):
            group.captured_at = f'2026-11-01T12:00:0{n}'
        imported(bridge, list(bridge._scans['scan']))
        ids = [p['id'] for p in bridge._lib.catalog.photos()]
        assert not bridge.rate_photos([ids[0], 'missing'], 5)['ok']
        assert data(bridge.review_state())['ratings'] == dict.fromkeys(ids, 0)
        stack = data(bridge.edit_stack('merge', ids))['stacks'][0]
        data(bridge.edit_stack('dissolve', [], stack['id']))
        task = data(bridge.suggest_stacks())['task_id']
        bridge._jobs.wait_task(task)
        assert data(bridge.review_state())['stacks'] == []
        assert not bridge.edit_stack('merge', ids, cover_id='missing')['ok']
    finally:
        bridge._close()


def test_capture_metadata_preserves_subseconds_and_camera_identity(tmp_path):
    source = tmp_path / 'source'
    source.mkdir()
    exif = Image.Exif()
    exif[271] = 'Panasonic'
    exif[272] = 'DC-S5M2'
    exif[36867] = '2026:11:01 12:00:00'
    exif[37521] = '125'
    exif[42033] = 'body-42'
    Image.new('RGB', (30, 20), 'red').save(source / 'a.jpg', exif=exif)
    group = scan_source(source)[0]
    assert group.captured_at == '2026-11-01T12:00:00.125000'
    assert 'body-42' in group.camera_id and 'DC-S5M2' in group.camera_id


def test_review_migration_backup_is_reusable_and_closed(tmp_path):
    import sqlite3
    from pianji.catalog import Catalog
    catalog = Catalog(tmp_path / 'library')
    backup = catalog.meta / 'catalog.before-review.sqlite3'
    before = backup.read_bytes()
    catalog.activity('event')
    Catalog(catalog.root)
    assert backup.read_bytes() == before
    # Open-handle leaks prevent Windows whole-library recycle and rename.
    probe = backup.with_suffix('.probe')
    backup.rename(probe)
    connection = sqlite3.connect(probe)
    try:
        assert connection.execute("SELECT name FROM sqlite_master WHERE name='activities'").fetchone()
        assert not connection.execute("SELECT name FROM sqlite_master WHERE name='photo_reviews'").fetchone()
    finally:
        connection.close()


def test_successful_review_members_survive_later_journal_failure(tmp_path, monkeypatch):
    from pianji import fileops, catalog_review
    from pathlib import Path
    bridge, source = setup_bridge(tmp_path, 3)
    try:
        ids = list(bridge._scans['scan'])
        data(bridge.rate_photos(ids, 4, 'scan'))
        data(bridge.edit_stack('merge', ids, scan_id='scan'))
        transfer, unlink = fileops.transfer, Path.unlink
        def fail_transfer(src, dst, move):
            transfer(src, dst, move)
            if Path(src).name == '2.jpg':
                raise PermissionError(13, 'staged file is occupied', str(dst))
        def occupied(path, *args, **kwargs):
            if path.name.startswith('2.jpg.') and path.suffix == '.partial':
                raise PermissionError(13, 'still occupied', str(path))
            return unlink(path, *args, **kwargs)
        monkeypatch.setattr(fileops, 'transfer', fail_transfer)
        monkeypatch.setattr(Path, 'unlink', occupied)
        result = imported(bridge, ids)
        assert len(result['imported']) == 2 and result['errors']
        assert bridge._lib.catalog.rows("SELECT id FROM operations WHERE phase='needs_attention'")
        state = catalog_review.read(bridge._lib.catalog)
        assert set(state['ratings'].values()) == {4}
        assert set(state['stacks'][0]['member_ids']) == set(result['imported'])
    finally:
        bridge._close()


def test_raw_only_suggestions_use_embedded_thumbnail_without_postprocess(tmp_path, monkeypatch):
    # RAW-only bursts are candidates, but suggesting them must never demosaic full RAWs.
    from io import BytesIO
    from types import SimpleNamespace
    import sys
    source = tmp_path / 'raw-card'
    source.mkdir()
    for n in range(3):
        (source / f'{n}.rw2').write_bytes(f'raw-{n}'.encode())
    content = BytesIO()
    Image.new('RGB', (100, 80), 'red').save(content, 'JPEG')
    class NoThumbnail(Exception):
        pass
    class Raw:
        def __init__(self, missing=False):
            self.missing = missing
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def extract_thumb(self):
            if self.missing:
                raise NoThumbnail()
            return SimpleNamespace(format=1, data=content.getvalue())
        def postprocess(self, **kwargs):
            raise AssertionError('stack suggestions must never decode full RAW')
    monkeypatch.setitem(sys.modules, 'rawpy', SimpleNamespace(
        imread=lambda stream: Raw(stream.name.endswith('2.rw2')),
        ThumbFormat=SimpleNamespace(JPEG=1),
        LibRawNoThumbnailError=NoThumbnail, LibRawUnsupportedThumbnailError=NoThumbnail))
    bridge = Bridge(tmp_path / 'config')
    try:
        groups = scan_source(source)
        for n,group in enumerate(groups):
            group.captured_at = f'2026-11-01T12:00:0{n}'
        bridge._scans['raw'] = {g.id:g for g in groups}
        task = data(bridge.suggest_stacks('raw'))['task_id']
        bridge._jobs.wait_task(task)
        assert bridge._jobs.get_task(task)['status'] == 'succeeded'
        stacks = data(bridge.review_state('raw'))['stacks']
        assert len(stacks) == 1 and set(stacks[0]['member_ids']) == {groups[0].id,groups[1].id}
    finally:
        bridge._close()


def legacy_catalog(tmp_path):
    from pianji.catalog import Catalog
    catalog = Catalog(tmp_path / 'library')
    with catalog.connect() as db:
        for table in ('photo_reviews','review_stacks','review_stack_members','review_protected',
                      'photo_capture','review_source_members','review_stack_imports'):
            db.execute('DROP TABLE ' + table)
    (catalog.meta / 'catalog.before-review.sqlite3').unlink()
    return catalog


def test_failed_backup_is_not_published_or_used_by_retry(tmp_path, monkeypatch):
    import sqlite3
    from pianji import catalog_review
    catalog = legacy_catalog(tmp_path)
    connect = sqlite3.connect
    class FailedBackup(sqlite3.Connection):
        def backup(self, target, *args, **kwargs):
            raise OSError(28, 'disk full during backup')
    def failing_connect(database, *args, **kwargs):
        if str(database).endswith('catalog.sqlite3'):
            kwargs['factory'] = FailedBackup
        return connect(database, *args, **kwargs)
    import pytest
    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, 'connect', failing_connect)
        with pytest.raises(OSError):
            catalog_review.migrate(catalog)
    assert not (catalog.meta / 'catalog.before-review.sqlite3').exists()
    assert not list(catalog.meta.glob('*.tmp'))
    catalog_review.migrate(catalog)
    backup = connect(catalog.meta / 'catalog.before-review.sqlite3')
    try:
        assert backup.execute('SELECT count(*) FROM photos').fetchone() == (0,)
        assert not backup.execute("SELECT name FROM sqlite_master WHERE name='photo_reviews'").fetchone()
    finally:
        backup.close()


def test_invalid_existing_backup_cannot_authorize_migration(tmp_path):
    import pytest
    from pianji import catalog_review
    catalog = legacy_catalog(tmp_path)
    target = catalog.meta / 'catalog.before-review.sqlite3'
    target.write_bytes(b'')
    with pytest.raises(ValueError):
        catalog_review.migrate(catalog)
    assert target.read_bytes() == b''
    assert not catalog.rows("SELECT name FROM sqlite_master WHERE name='photo_reviews'")
