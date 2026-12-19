from pathlib import Path
import os
import time
from types import SimpleNamespace

import pytest
from PIL import Image

from pianji.discovery import scan_source
from pianji.library import Library
from pianji.services import edit_tasks


def library_with_photos(tmp_path, count=3):
    source = tmp_path / 'source'
    source.mkdir()
    for index in range(count):
        Image.new('RGB', (30, 40), (index * 50, 10, 20)).save(source / f'p{index}.jpg')
    library = Library(tmp_path / 'library')
    library.import_groups(scan_source(source), '活动')
    output = tmp_path / 'output'
    output.mkdir()
    return library, [p['id'] for p in library.catalog.photos()], output


def start_queue(library, ids, output):
    directories = {library.catalog.photo(ident)['activity_id']: str(output) for ident in ids}
    return edit_tasks.start_edit_queue(library, ids, directories, {'scroll_top': 41})


def final_file(path, color='red'):
    Image.new('RGB', (20, 20), color).save(path)
    future = time.time() + 2
    os.utime(path, (future, future))


def opened(library):
    task = edit_tasks.claim_pending_open(library)
    assert task
    edit_tasks.record_opened(library, task['id'])


def test_queue_moves_only_current_and_completion_persists_remaining(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    try:
        task = start_queue(library, ids, output)
        assert task['photo_id'] == ids[0]
        assert task['queue']['remaining_ids'] == ids[1:]
        assert [library.catalog.photo(i)['edited'] for i in ids] == [1, 0, 0]
        opened(library)
        final_file(output / (library.catalog.photo(ids[0])['stem'] + '.jpg'))
        stable = {}
        edit_tasks.collect_edit_task(library, stable)
        result = edit_tasks.collect_edit_task(library, stable)
        assert result['state'] == 'completed'
        current = edit_tasks.current_edit_task(library)
        assert current['photo_id'] == ids[1]
        assert current['queue']['completed'] == 1
        assert current['queue']['total'] == 3
        assert current['queue']['remaining_ids'] == ids[2:]
        assert [library.catalog.photo(i)['edited'] for i in ids] == [1, 1, 0]
        opened(library)
        for _ in range(3):
            assert edit_tasks.collect_edit_task(library, stable)['state'] == 'watching'
        assert not library.catalog.photo(ids[1])['primary_export_id']
    finally:
        library.close()


def test_previous_export_does_not_finish_next_photo_even_after_restart(tmp_path):
    lib, ids, output = library_with_photos(tmp_path, 2)
    try:
        a, b = [lib.catalog.photo(i)['stem'] for i in ids]
        start_queue(lib, ids, output)
        opened(lib)
        stable = {}
        final_file(output / f'{a}.jpg')
        edit_tasks.collect_edit_task(lib, stable)
        assert edit_tasks.collect_edit_task(lib, stable)['state'] == 'completed'
        edit_tasks.current_edit_task(lib)
        opened(lib)
        root = lib.root
        lib.close()
        lib = Library(root)
        stable.clear()
        late = output / f'{a.upper()}_V2.jpg'
        final_file(late, 'blue')
        edit_tasks.collect_edit_task(lib, stable)
        result = edit_tasks.collect_edit_task(lib, stable)
        assert result['state'] == 'watching'
        assert late.name in result['error']
        assert not lib.catalog.photo(ids[1])['primary_export_id']
        assert late.is_file()
        final_file(output / f'{b}_v1.jpg', 'green')
        edit_tasks.collect_edit_task(lib, stable)
        result = edit_tasks.collect_edit_task(lib, stable)
        assert result['state'] == 'completed' and result['photo_id'] == ids[1]
        assert Path(result['collected_path']).stem == f'{b}_v1'
    finally:
        lib.close()


@pytest.mark.parametrize('duplicate', [True, False])
def test_ambiguous_name_requires_confirmation_and_can_be_ignored(tmp_path, duplicate):
    lib, ids, output = library_with_photos(tmp_path, 2)
    try:
        first = lib.catalog.photo(ids[0])['stem']
        if duplicate:
            with lib.catalog.connect() as db:
                db.execute('UPDATE photos SET stem=? WHERE id=?', (first, ids[1]))
        task = start_queue(lib, ids, output)
        opened(lib)
        stable = {}
        path = output / ((first if duplicate else 'renamed') + '.jpg')
        final_file(path)
        edit_tasks.collect_edit_task(lib, stable)
        assert edit_tasks.collect_edit_task(lib, stable)['state'] == 'needs_confirmation'
        with pytest.raises(ValueError, match='选择成片'):
            edit_tasks.prepare_retry(lib)
        with pytest.raises(ValueError):
            edit_tasks.ignore_edit_candidates(lib, 'stale')
        edit_tasks.ignore_edit_candidates(lib, task['id'])
        assert edit_tasks.collect_edit_task(lib, stable)['state'] == 'watching'
        assert path.is_file() and not lib.catalog.photo(ids[0])['primary_export_id']
        final_file(path, 'green')
        edit_tasks.collect_edit_task(lib, stable)
        assert edit_tasks.collect_edit_task(lib, stable)['state'] == 'needs_confirmation'
        final_file(path, 'blue')
        with pytest.raises(ValueError, match='变化'):
            edit_tasks.confirm_edit_candidate(lib, path)
        edit_tasks.collect_edit_task(lib, stable)
        assert edit_tasks.collect_edit_task(lib, stable)['state'] == 'needs_confirmation'
        assert edit_tasks.confirm_edit_candidate(lib, path)['photo_id'] == ids[0]
    finally:
        lib.close()


def test_matching_is_not_prefix_based_and_ignores_foreign_work(tmp_path):
    lib, ids, output = library_with_photos(tmp_path, 2)
    try:
        with lib.catalog.connect() as db:
            for ident, name in zip(ids, ('p1', 'p10')):
                db.execute('UPDATE photos SET stem=? WHERE id=?', (name, ident))
        start_queue(lib, ids, output)
        opened(lib)
        stable = {}
        final_file(output / 'p10.jpg')
        (output / 'p10.psd').write_bytes(b'foreign')
        edit_tasks.collect_edit_task(lib, stable)
        assert edit_tasks.collect_edit_task(lib, stable)['state'] == 'watching'
        assert not any(a['kind'] == 'work' for a in lib.catalog.assets(ids[0]))
        final_file(output / 'p1_v2.jpg')
        edit_tasks.collect_edit_task(lib, stable)
        assert edit_tasks.collect_edit_task(lib, stable)['state'] == 'completed'
    finally:
        lib.close()


def test_manual_confirmation_advances_queue_and_stop_keeps_unstarted_unedited(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    try:
        start_queue(library, ids, output)
        opened(library)
        final_file(output / 'a.jpg')
        final_file(output / 'b.jpg', 'green')
        stable = {}
        edit_tasks.collect_edit_task(library, stable)
        assert edit_tasks.collect_edit_task(library, stable)['state'] == 'needs_confirmation'
        result = edit_tasks.confirm_edit_candidate(library, output / 'a.jpg')
        assert result['state'] == 'completed'
        stopped = edit_tasks.finish_edit_task(library)
        assert stopped['stopped_photo_ids'] == ids[1:]
        assert edit_tasks.current_edit_task(library) is None
        assert library.catalog.photo(ids[-1])['edited'] == 0
    finally:
        library.close()


def test_restart_does_not_reopen_claimed_photo_and_preserves_failure(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    start_queue(library, ids, output)
    claimed = edit_tasks.claim_pending_open(library)
    root = library.root
    library.close()
    library = Library(root)
    try:
        assert edit_tasks.claim_pending_open(library) is None
        assert edit_tasks.current_edit_task(library)['open_state'] == 'opening'
        edit_tasks.record_open_failed(library, claimed['id'], 'PS 启动失败')
        assert edit_tasks.collect_edit_task(library, {})['state'] == 'error'
        assert edit_tasks.current_edit_task(library)['queue']['remaining_ids'] == ids[1:]
        edit_tasks.prepare_retry(library)
        assert edit_tasks.claim_pending_open(library)['photo_id'] == ids[0]
    finally:
        library.close()


def test_all_queued_photos_are_protected_from_trash(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    try:
        start_queue(library, ids, output)
        result = library.trash_photos(ids)
        assert len(result['errors']) == 3
        assert not library.catalog.photos(trashed=True)
    finally:
        library.close()


def test_unavailable_directory_pauses_next_without_skipping_photo(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    try:
        start_queue(library, ids, output)
        opened(library)
        final_file(output / (library.catalog.photo(ids[0])['stem'] + '.jpg'))
        stable = {}
        edit_tasks.collect_edit_task(library, stable)
        edit_tasks.collect_edit_task(library, stable)
        (output / (library.catalog.photo(ids[0])['stem'] + '.jpg')).unlink()
        output.rmdir()
        task = edit_tasks.current_edit_task(library)
        assert task['photo_id'] == ids[1]
        assert edit_tasks.collect_edit_task(library, {})['state'] == 'error'
        assert edit_tasks.claim_pending_open(library) is None
        assert edit_tasks.current_edit_task(library)['queue']['remaining_ids'] == ids[2:]
    finally:
        library.close()


def test_directory_selection_cancel_does_not_create_task_or_move_photo(tmp_path):
    from pianji import edit_workflow_bridge
    library, ids, output = library_with_photos(tmp_path)
    bridge = SimpleNamespace(_library=lambda: library, _pick=lambda kind: None,
                             _settings={'photoshop': ''})
    try:
        assert edit_workflow_bridge.start_queue(bridge, ids, {}, validate=lambda _: None) is None
        assert edit_tasks.current_edit_task(library) is None
        assert [library.catalog.photo(i)['edited'] for i in ids] == [0, 0, 0]
    finally:
        library.close()


def test_activity_directories_remembered_and_change_cancel_retains_old(tmp_path):
    from pianji import edit_workflow_bridge
    library, ids, output = library_with_photos(tmp_path)
    activity = library.catalog.photo(ids[0])['activity_id']
    try:
        edit_tasks.set_export_directory(library, activity, output)
        root = library.root
        library.close()
        library = Library(root)
        bridge = SimpleNamespace(_library=lambda: library, _pick=lambda kind: None)
        assert edit_workflow_bridge.choose_export_directory(bridge, activity) is None
        assert edit_tasks.get_export_directory(library, activity)['path'] == str(output)
        with pytest.raises(ValueError):
            edit_tasks.set_export_directory(library, 'foreign', output)
        output.rmdir()
        assert edit_tasks.get_export_directory(library, activity)['valid'] is False
    finally:
        library.close()


def test_completed_photo_is_not_recollected_across_crash_before_next_activation(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    start_queue(library, ids, output)
    opened(library)
    final_file(output / (library.catalog.photo(ids[0])['stem'] + '.jpg'))
    stable = {}
    edit_tasks.collect_edit_task(library, stable)
    assert edit_tasks.collect_edit_task(library, stable)['state'] == 'completed'
    root = library.root
    library.close()
    library = Library(root)
    try:
        current = edit_tasks.current_edit_task(library)
        assert current['photo_id'] == ids[1]
        assert current['queue']['completed_ids'] == [ids[0]]
        opened(library)
        stable = {}
        for _ in range(3):
            assert edit_tasks.collect_edit_task(library, stable)['state'] == 'watching'
        assert len([a for a in library.catalog.assets(ids[0]) if a['kind'] == 'export']) == 1
        assert not library.catalog.photo(ids[1])['primary_export_id']
    finally:
        library.close()


def test_failed_collection_does_not_advance_queue(tmp_path, monkeypatch):
    library, ids, output = library_with_photos(tmp_path)
    try:
        start_queue(library, ids, output)
        opened(library)
        final_file(output / (library.catalog.photo(ids[0])['stem'] + '.jpg'))
        def fail_copy(*args, **kwargs):
            raise OSError('target disk unavailable')
        monkeypatch.setattr(library, 'link_export', fail_copy)
        stable = {}
        edit_tasks.collect_edit_task(library, stable)
        assert edit_tasks.collect_edit_task(library, stable)['state'] == 'error'
        task = edit_tasks.current_edit_task(library)
        assert task['photo_id'] == ids[0]
        assert task['queue']['completed_ids'] == []
        assert task['queue']['remaining_ids'] == ids[1:]
        assert not library.catalog.photo(ids[1])['edited']
    finally:
        library.close()


def test_changing_active_directory_ignores_existing_files_and_preserves_queue(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    try:
        start_queue(library, ids, output)
        opened(library)
        new_output = tmp_path / 'new-output'
        new_output.mkdir()
        final_file(new_output / 'preexisting.jpg')
        activity = library.catalog.photo(ids[0])['activity_id']
        edit_tasks.set_export_directory(library, activity, new_output)
        stable = {}
        for _ in range(3):
            assert edit_tasks.collect_edit_task(library, stable)['state'] == 'watching'
        assert edit_tasks.current_edit_task(library)['export_dir'] == str(new_output)
        final_file(new_output / (library.catalog.photo(ids[0])['stem'] + '.jpg'))
        edit_tasks.collect_edit_task(library, stable)
        edit_tasks.collect_edit_task(library, stable)
        assert edit_tasks.current_edit_task(library)['export_dir'] == str(new_output)
    finally:
        library.close()


def test_bridge_queue_failure_waits_for_explicit_retry_then_opens_each_photo_once(tmp_path):
    from pianji import edit_workflow_bridge
    library, ids, output = library_with_photos(tmp_path, 2)
    opened_ids = []
    def opener(lib, photo_id, format, executable, **kwargs):
        opened_ids.append(photo_id)
        if len(opened_ids) == 1:
            raise OSError('Photoshop unavailable')
        return {'requested': True}
    bridge = SimpleNamespace(_lib=library, _library=lambda: library,
                             _pick=lambda kind: str(output), _settings={'photoshop': ''},
                             _start_edit_task_polling=lambda: None,
                             _stop_edit_task_polling=lambda: None)
    try:
        task = edit_workflow_bridge.start_queue(bridge, ids, {}, opener=opener, validate=lambda _: None)
        assert task['state'] == 'error'
        assert task['open_state'] == 'failed'
        for _ in range(3):
            result = edit_tasks.collect_edit_task(library, {})
            edit_workflow_bridge.advance_result(bridge, library, result, opener=opener)
        assert opened_ids == [ids[0]]
        retry = edit_workflow_bridge.continue_task(bridge, opener=opener)
        assert retry['task']['state'] == 'watching'
        assert retry['task']['open_state'] == 'opened'
        final_file(output / (library.catalog.photo(ids[0])['stem'] + '.jpg'))
        stable = {}
        edit_tasks.collect_edit_task(library, stable)
        result = edit_tasks.collect_edit_task(library, stable)
        current = edit_workflow_bridge.advance_result(bridge, library, result, opener=opener)
        assert current['photo_id'] == ids[1]
        for _ in range(3):
            result = edit_tasks.collect_edit_task(library, stable)
            edit_workflow_bridge.advance_result(bridge, library, result, opener=opener)
        assert opened_ids == [ids[0], ids[0], ids[1]]
        final_file(output / (library.catalog.photo(ids[1])['stem'] + '.jpg'), 'green')
        edit_tasks.collect_edit_task(library, stable)
        result = edit_tasks.collect_edit_task(library, stable)
        assert edit_workflow_bridge.advance_result(bridge, library, result, opener=opener)['state'] == 'completed'
        assert edit_tasks.current_edit_task(library) is None
    finally:
        library.close()


def test_queue_opens_saved_work_when_reediting_and_preserves_old_final(tmp_path):
    from pianji import edit_workflow_bridge
    from pianji.photoshop import open_in_photoshop

    library, ids, output = library_with_photos(tmp_path, 2)
    executable = tmp_path / 'Photoshop.exe'
    executable.touch()
    opened = []

    def opener(*args, **kwargs):
        return open_in_photoshop(*args, **kwargs, launcher=lambda command, **_: opened.append(Path(command[1])))

    bridge = SimpleNamespace(_lib=library, _library=lambda: library,
                             _pick=lambda kind: str(output), _settings={'photoshop': str(executable)},
                             _start_edit_task_polling=lambda: None)
    try:
        library.set_edited([ids[1]], True)
        saved = output / 'existing.psd'
        saved.write_bytes(b'test project')
        library.collect_work_file(ids[1], saved)
        previous = output / 'previous.jpg'
        final_file(previous, 'green')
        library.link_export(ids[1], previous, move_originals=False)
        old_export = library.catalog.photo(ids[1])['primary_export_id']
        edit_workflow_bridge.start_queue(bridge, ids, {}, opener=opener)
        assert opened[-1].suffix == '.jpg'
        final_file(output / (library.catalog.photo(ids[0])['stem'] + '.jpg'))
        stable = {}
        edit_tasks.collect_edit_task(library, stable)
        result = edit_tasks.collect_edit_task(library, stable)
        task = edit_workflow_bridge.advance_result(bridge, library, result, opener=opener)
        assert task['photo_id'] == ids[1] and task['open_state'] == 'opened'
        assert opened[-1].suffix == '.psd' and opened[-1].is_relative_to(library.root)
        final_file(output / (library.catalog.photo(ids[1])['stem'] + '.jpg'), 'blue')
        edit_tasks.collect_edit_task(library, stable)
        assert edit_tasks.collect_edit_task(library, stable)['state'] == 'completed'
        photo = library.catalog.photo(ids[1])
        assert old_export in {a['id'] for a in photo['assets'] if a['kind'] == 'export'}
        assert photo['primary_export_id'] != old_export
    finally:
        library.close()
