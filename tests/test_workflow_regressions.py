import os
import time

import pytest
from PIL import Image

from pianji.bridge import Bridge
from pianji.services import edit_tasks
from test_edit_queue import library_with_photos, start_queue


def test_undo_cannot_move_a_current_or_waiting_queue_photo(tmp_path):
    library, ids, output = library_with_photos(tmp_path)
    try:
        operation = library.set_edited([ids[0]], True)['operations'][0]
        before = library.catalog.photo(ids[0])
        start_queue(library, ids, output)
        with pytest.raises(ValueError, match='修图任务|修图队列'):
            library.undo_operation(operation)
        after = library.catalog.photo(ids[0])
        assert after['edited'] == 1
        assert after['assets'] == before['assets']
        assert edit_tasks.current_edit_task(library)['photo_id'] == ids[0]
    finally:
        library.close()


def test_failed_candidate_confirmation_resumes_the_existing_watcher(tmp_path, monkeypatch):
    library, ids, output = library_with_photos(tmp_path)
    bridge = Bridge(tmp_path / 'config')
    bridge._lib = library
    started = []
    monkeypatch.setattr(bridge, '_stop_edit_task_polling', lambda: None)
    monkeypatch.setattr(bridge, '_start_edit_task_polling', lambda: started.append(True))
    try:
        edit_tasks.start_edit_task(library, ids[0], output, {})
        for name in ['one.jpg', 'two.jpg']:
            path = output / name
            Image.new('RGB', (20, 20), 'red').save(path)
            os.utime(path, (time.time() + 2, time.time() + 2))
        sizes = {}
        edit_tasks.collect_edit_task(library, sizes)
        assert edit_tasks.collect_edit_task(library, sizes)['state'] == 'needs_confirmation'
        (output / 'one.jpg').unlink()
        result = bridge.confirm_edit_candidate(str(output / 'one.jpg'))
        assert not result['ok']
        assert edit_tasks.current_edit_task(library)['state'] == 'error'
        assert started == [True], 'failed confirmation must resume monitoring the preserved task'
    finally:
        bridge._close()
