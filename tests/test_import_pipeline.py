from pathlib import Path

import numpy as np
from PIL import Image

from pianji.discovery import scan_source
from pianji.faces import Face, FaceResult
from pianji.library import Library


def sources(root, names, offset=0):
    root.mkdir()
    for n, name in enumerate(names):
        Image.new('RGB', (100, 100), (offset + n * 53, 20, 30)).save(root / (name + '.jpg'))
    return scan_source(root)


def test_retry_keeps_only_failed_and_unprocessed_source_ids(tmp_path):
    lib = Library(tmp_path / 'library')
    try:
        a, b, c = groups = sources(tmp_path / 'card', ['a', 'b', 'c'])
        path = Path(b.files[0].path)
        data = path.read_bytes()
        path.unlink()
        steps = []
        report = lib.import_groups(groups, 'event', 'jpeg', lambda: len(steps) == 2,
                                   lambda *args: steps.append(args))
        assert report['cancelled']
        assert report['source_outcomes'] == {a.id: 'imported', b.id: 'failed', c.id: 'pending'}
        assert len(lib.catalog.photos()) == 1
        path.write_bytes(data)
        retry = [g for g in groups if report['source_outcomes'][g.id] in ('failed', 'pending')]
        assert len(lib.import_groups(retry, 'event')['imported']) == 2
        assert len(lib.catalog.photos()) == 3
        assert set(lib.import_groups(groups, 'event')['source_outcomes'].values()) == {'existing'}
        assert set(lib.import_groups(groups, 'event', 'raw')['source_outcomes'].values()) == {'unavailable'}
    finally:
        lib.close()


def test_import_classifies_only_new_photos_in_current_activity(tmp_path):
    from pianji.services.import_pipeline import import_and_classify

    lib = Library(tmp_path / 'library')
    try:
        old = lib.import_groups(sources(tmp_path / 'old', ['old'], 200), 'event')['imported'][0]
        activity = lib.catalog.photo(old)['activity_id']
        known = lib.catalog.add_person(activity, '已有人物', embedding=[1., 0., 0.])
        lib.set_person([old], known['id'])
        calls = []

        class Engine:
            def detect_and_embed(self, group):
                calls.append(group.stem)
                face = Face([0, 0, 100, 100], .99, np.array([1., 0., 0.]))
                return FaceResult([] if group.stem == 'none' else [face, face] if group.stem == 'group' else [face], [100, 100])

        report = import_and_classify(lib, sources(tmp_path / 'new', ['single', 'group', 'none']), 'event', 'jpeg', lambda: Engine())
        assert set(calls) == {'single', 'group', 'none'}
        assert report['classification']['classified'] == 3
        photos = {p['stem']: p for p in lib.catalog.photos(activity)}
        roles = {p['id']: p['role'] for p in lib.catalog.people(activity)}
        assert photos['single']['person_id'] == known['id']
        assert roles[photos['group']['person_id']] == 'group'
        assert roles[photos['none']['person_id']] == 'unclassified'
        assert lib.catalog.photo(old)['manual_person'] == 1
        assert not report['errors']
    finally:
        lib.close()


def test_model_failure_keeps_imported_files_and_reports_partial_result(tmp_path):
    from pianji.services.import_pipeline import import_and_classify

    lib = Library(tmp_path / 'library')
    try:
        def unavailable():
            raise ValueError('模型无法加载')

        report = import_and_classify(lib, sources(tmp_path / 'new', ['new']), 'event', 'jpeg', unavailable)
        assert len(report['imported']) == 1
        assert '模型无法加载' in report['errors'][0]['message']
        assert report['errors'][0]['operation'] == '自动人物分类'
        photo = lib.catalog.photo(report['imported'][0])
        assert all(Path(a['path']).is_file() for a in photo['assets'])
        assert lib.catalog.person(photo['person_id'])['role'] == 'unclassified'
    finally:
        lib.close()


def test_cancel_after_copy_does_not_load_model_or_lose_import(tmp_path):
    from pianji.services.import_pipeline import import_and_classify

    lib = Library(tmp_path / 'library')
    cancelled = [False]
    try:
        def progress(done, total, message):
            if message == '复制并校验照片':
                cancelled[0] = True

        def forbidden():
            raise AssertionError('cancelled import must not start recognition')

        report = import_and_classify(lib, sources(tmp_path / 'new', ['new']), 'event', 'jpeg', forbidden, lambda: cancelled[0], progress)
        assert report['cancelled']
        assert len(report['imported']) == 1
        assert len(lib.catalog.photos()) == 1
    finally:
        lib.close()
