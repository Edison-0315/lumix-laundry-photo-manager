import shutil
from PIL import Image
from pianji.bridge import Bridge
from pianji.discovery import scan_source
from test_culling import setup_bridge, data, restored


def test_source_identity_survives_root_change_but_not_replacement(tmp_path):
    # Name/path-only matching would apply a rating to different bytes at the same path.
    bridge, source = setup_bridge(tmp_path, 1)
    original = (source / '0.jpg').read_bytes()
    try:
        ident = next(iter(bridge._scans['scan']))
        data(bridge.rate_photos([ident], 4, 'scan'))
        moved = tmp_path / 'other-card'
        shutil.copytree(source, moved)
        bridge._scans['moved'] = {g.id: g for g in scan_source(moved)}
        other = next(iter(bridge._scans['moved']))
        assert restored(bridge, 'moved')['ratings'][other] == 4
        Image.new('RGB', (30, 20), 'blue').save(moved / '0.jpg')
        bridge._scans['replacement'] = {g.id: g for g in scan_source(moved)}
        assert restored(bridge, 'replacement')['ratings'][other] == 0
        assert (source / '0.jpg').read_bytes() == original
    finally:
        bridge._close()


def test_cancelled_restore_and_bad_file_preserve_saved_records(tmp_path):
    bridge, source = setup_bridge(tmp_path, 2)
    try:
        ids = list(bridge._scans['scan'])
        data(bridge.rate_photos(ids, 3, 'scan'))
        before = bridge._settings['source_reviews'].copy()
        (source / '1.jpg').unlink()
        # One failed record must neither remove history nor hide the good rating.
        bridge._scans['partial'] = dict(bridge._scans['scan'])
        state = restored(bridge, 'partial')
        assert state['ratings'][ids[0]] == 3 and state['errors']
        assert bridge._settings['source_reviews'] == before
        bridge._scans['cancelled'] = dict(bridge._scans['scan'])
        # Real queued job cancellation; keep the previous scan and saved history.
        import threading
        entered, release = threading.Event(), threading.Event()
        blocker = bridge._jobs.submit('block', lambda c, p: (entered.set(), release.wait(5)))
        assert entered.wait(5)
        task = data(bridge.review_state('cancelled'))['restore_task_id']
        bridge._jobs.cancel_task(task)
        release.set()
        bridge._jobs.wait_task(blocker)
        bridge._jobs.wait_task(task)
        assert bridge._jobs.get_task(task)['status'] == 'cancelled'
        assert bridge._settings['source_reviews'] == before
        assert data(bridge.review_state('scan'))['ratings'][ids[0]] == 3
        # A repaired entry clears its old read error on a later verification pass.
        exif = Image.Exif()
        exif[270] = 'frame-1'
        Image.new('RGB', (30, 20), (100, 80, 50)).save(source / '1.jpg', exif=exif)
        from pianji import source_reviews
        assert source_reviews.restore(bridge, 'partial')['errors'] == []
    finally:
        bridge._close()


def test_duplicate_content_does_not_spread_manual_stack_to_all_copies(tmp_path):
    bridge, source = setup_bridge(tmp_path, 2)
    try:
        ids = list(bridge._scans['scan'])
        data(bridge.rate_photos([ids[0]], 5, 'scan'))
        data(bridge.edit_stack('merge', ids, scan_id='scan'))
        copy = source / 'copy'
        copy.mkdir()
        shutil.copyfile(source / '0.jpg', copy / '0.jpg')
        bridge._scans['copies'] = {g.id:g for g in scan_source(source)}
        state = restored(bridge, 'copies')
        assert state['stacks'] == []
        duplicates = [g.id for g in bridge._scans['copies'].values() if g.stem == '0']
        assert len(duplicates) == 2
        assert [state['ratings'][i] for i in duplicates] == [0, 0]
        # Explicit batch edits remain allowed even when automatic matching is ambiguous.
        state = data(bridge.rate_photos(duplicates, 4, 'copies'))
        assert [state['ratings'][i] for i in duplicates] == [4, 4]
        state = data(bridge.rate_photos([duplicates[0]], 2, 'copies'))
        assert [state['ratings'][i] for i in duplicates] == [2, 4]
    finally:
        bridge._close()


def test_restore_uses_work_queue_when_edit_watcher_is_busy(tmp_path):
    import threading
    bridge, _ = setup_bridge(tmp_path, 1)
    stop = threading.Event()
    try:
        ids = list(bridge._scans['scan'])
        data(bridge.rate_photos(ids, 5, 'scan'))
        bridge._scans['again'] = dict(bridge._scans['scan'])
        watcher = bridge._jobs.submit_background('watcher', lambda c,p: stop.wait(5))
        state = restored(bridge, 'again')
        assert state['ratings'][ids[0]] == 5
        assert bridge._jobs.get_task(watcher)['status'] in ('running','queued')
    finally:
        stop.set()
        bridge._close()


def test_source_batch_error_and_cancelled_suggestions_keep_existing_work(tmp_path, monkeypatch):
    import threading
    from pianji.services import culling
    bridge, source = setup_bridge(tmp_path, 4)
    entered, release = threading.Event(), threading.Event()
    try:
        ids = list(bridge._scans['scan'])
        data(bridge.rate_photos([ids[0]], 3, 'scan'))
        data(bridge.edit_stack('merge', ids[:2], scan_id='scan'))
        before = bridge._settings['source_reviews'].copy()
        (source / '3.jpg').unlink()
        assert not bridge.rate_photos(ids[2:], 5, 'scan')['ok']
        assert bridge._settings['source_reviews'] == before
        for n,group in enumerate(bridge._scans['scan'].values()):
            group.captured_at = f'2026-11-01T12:00:0{n}'
        thumbnail = culling._thumbnail
        def pause(row):
            entered.set()
            assert release.wait(5)
            return thumbnail(row)
        monkeypatch.setattr(culling, '_thumbnail', pause)
        task = data(bridge.suggest_stacks('scan'))['task_id']
        assert entered.wait(5)
        bridge._jobs.cancel_task(task)
        release.set()
        bridge._jobs.wait_task(task)
        assert bridge._jobs.get_task(task)['status'] == 'cancelled'
        assert bridge._settings['source_reviews'] == before
        assert len(data(bridge.review_state('scan'))['stacks']) == 1
    finally:
        release.set()
        bridge._close()


def test_changed_scan_format_conservatively_preserves_unmatched_history(tmp_path):
    bridge, source = setup_bridge(tmp_path, 1)
    try:
        (source / '0.rw2').write_bytes(b'paired raw original')
        bridge._scans['pair'] = {g.id:g for g in scan_source(source)}
        ids = list(bridge._scans['pair'])
        data(bridge.rate_photos(ids, 4, 'pair'))
        before = bridge._settings['source_reviews'].copy()
        bridge._scans['raw-only'] = {g.id:g for g in scan_source(source, formats='raw')}
        raw = next(iter(bridge._scans['raw-only']))
        assert restored(bridge, 'raw-only')['ratings'][raw] == 0
        assert bridge._settings['source_reviews'] == before
        assert data(bridge.review_state('pair'))['ratings'][ids[0]] == 4
    finally:
        bridge._close()


def test_no_history_does_not_read_source_and_save_failure_is_not_saved(tmp_path, monkeypatch):
    bridge, source = setup_bridge(tmp_path, 1)
    try:
        ids = list(bridge._scans['scan'])
        assert data(bridge.review_state('scan'))['restore_task_id'] is None
        from pathlib import Path
        original = Path.replace
        def fail_settings(path, target):
            if target == bridge._settings_file:
                raise PermissionError(13, 'settings locked', str(target))
            return original(path, target)
        monkeypatch.setattr(Path, 'replace', fail_settings)
        assert not bridge.rate_photos(ids, 5, 'scan')['ok']
        assert data(bridge.review_state('scan'))['ratings'][ids[0]] == 0
        assert not bridge._settings_file.read_text(encoding='utf-8').count('source_reviews')
    finally:
        bridge._close()


def test_same_scan_revalidation_revokes_changed_and_failed_content(tmp_path):
    from pianji import source_reviews
    bridge, source = setup_bridge(tmp_path, 2)
    try:
        ids = list(bridge._scans['scan'])
        original = (source / '0.jpg').read_bytes()
        data(bridge.rate_photos(ids, 5, 'scan'))
        data(bridge.edit_stack('merge', ids, scan_id='scan'))
        saved = bridge._settings['source_reviews'].copy()
        Image.new('RGB', (30, 20), 'blue').save(source / '0.jpg')
        state = source_reviews.restore(bridge, 'scan')
        assert state['ratings'][ids[0]] == 0 and state['stacks'] == []
        assert bridge._settings['source_reviews'] == saved
        (source / '0.jpg').write_bytes(original)
        assert source_reviews.restore(bridge, 'scan')['ratings'][ids[0]] == 5
        (source / '0.jpg').unlink()
        assert not bridge.rate_photos([ids[0]], 2, 'scan')['ok']
        state = data(bridge.review_state('scan'))
        assert state['ratings'][ids[0]] == 0 and state['stacks'] == []
        assert source_reviews.restore(bridge, 'scan')['ratings'][ids[0]] == 0
        assert bridge._settings['source_reviews'] == saved
    finally:
        bridge._close()


def test_group_edit_binds_old_explicit_rating_to_verified_content(tmp_path):
    bridge, source = setup_bridge(tmp_path, 2)
    try:
        ids = list(bridge._scans['scan'])
        data(bridge.rate_photos([ids[0]], 5, 'scan'))
        Image.new('RGB', (30, 20), 'blue').save(source / '0.jpg')
        state = data(bridge.edit_stack('merge', ids, scan_id='scan'))
        assert state['ratings'][ids[0]] == 0
        assert set(state['stacks'][0]['member_ids']) == set(ids)
    finally:
        bridge._close()


def test_late_source_verification_cannot_overwrite_newer_explicit_rating(tmp_path, monkeypatch):
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from pianji import source_reviews
    bridge, source = setup_bridge(tmp_path, 1)
    entered, release = threading.Event(), threading.Event()
    try:
        ident = next(iter(bridge._scans['scan']))
        data(bridge.rate_photos([ident], 1, 'scan'))
        fingerprint = source_reviews.fingerprint
        def pause(group, cancel=lambda: False):
            result = fingerprint(group, cancel)
            if threading.current_thread().name.startswith('old-rating'):
                entered.set()
                assert release.wait(5)
            return result
        monkeypatch.setattr(source_reviews, 'fingerprint', pause)
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix='old-rating') as pool:
            older = pool.submit(bridge.rate_photos, [ident], 5, 'scan')
            assert entered.wait(5)
            Image.new('RGB', (30, 20), 'blue').save(source / '0.jpg')
            assert data(bridge.rate_photos([ident], 3, 'scan'))['ratings'][ident] == 3
            release.set()
            assert not older.result()['ok']
        assert data(bridge.review_state('scan'))['ratings'][ident] == 3
    finally:
        release.set()
        bridge._close()


def test_late_restore_success_or_failure_cannot_revoke_newer_edit(tmp_path, monkeypatch):
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from pianji import source_reviews
    bridge, source = setup_bridge(tmp_path, 1)
    entered, release = threading.Event(), threading.Event()
    try:
        ident = next(iter(bridge._scans['scan']))
        data(bridge.rate_photos([ident], 1, 'scan'))
        fingerprint = source_reviews.fingerprint
        fail = [False]
        def pause(group, cancel=lambda: False):
            result = fingerprint(group, cancel)
            if threading.current_thread().name.startswith('old-restore'):
                entered.set()
                assert release.wait(5)
                if fail[0]:
                    raise PermissionError(13, 'old failed read', group.files[0].path)
            return result
        monkeypatch.setattr(source_reviews, 'fingerprint', pause)
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix='old-restore') as pool:
            for failure in (False, True):
                fail[0] = failure
                entered.clear()
                release.clear()
                older = pool.submit(source_reviews.restore, bridge, 'scan')
                assert entered.wait(5)
                Image.new('RGB', (30, 20), 'blue' if not failure else 'green').save(source / '0.jpg')
                data(bridge.rate_photos([ident], 3, 'scan'))
                release.set()
                state = older.result()
                assert state['ratings'][ident] == 3 and state['errors'] == []
    finally:
        release.set()
        bridge._close()
