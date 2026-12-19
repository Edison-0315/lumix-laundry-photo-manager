"""Library identity metadata never takes ownership of photo files."""
from pathlib import Path
import json
import sqlite3
import time
import numpy as np
import pytest
from PIL import Image
from pianji.library import Library
from pianji.discovery import scan_source


@pytest.fixture
def scene(tmp_path):
    lib = Library(tmp_path / '库')
    for index, name in enumerate(('春日', '秋日')):
        source = tmp_path / name
        source.mkdir()
        Image.new('RGB', (800, 600), ('red', 'blue')[index]).save(source / 'a.jpg')
        lib.import_groups(scan_source(source), name)
    yield lib
    lib.close()


def test_new_people_have_distinct_identities_even_with_same_name(scene):
    from pianji.services import identities as ids
    people = [scene.catalog.add_person(a['id'], '小雨') for a in scene.catalog.activities()]
    rows = ids.list_identities(scene)
    assert len(rows) == 2 and len({r['id'] for r in rows}) == 2
    assert {tuple(r['person_ids']) for r in rows} == {(p['id'],) for p in people}


def test_explicit_cross_activity_link_and_unlink_survive_reopen(scene):
    from pianji.services import identities as ids
    photos = scene.catalog.photos()
    people = [scene.catalog.add_person(p['activity_id'], '同人') for p in photos]
    for p, person in zip(photos, people):
        scene.set_person([p['id']], person['id'])
    identity = ids.list_identities(scene)[0]['id']
    for person in people:
        ids.link_person_identity(scene, person['id'], identity)
    assert ids.list_identities(scene)[0]['count'] == 2
    assert all(identity in p['identity_ids'] for p in scene.catalog.photos())
    ids.unlink_person_identity(scene, people[0]['id'])
    root = scene.root
    scene.close()
    reopened = Library(root)
    try:
        assert identity not in reopened.catalog.photo(photos[0]['id'])['identity_ids']
        assert sum(identity in p['identity_ids'] for p in reopened.catalog.photos()) == 1
    finally:
        reopened.close()


def test_group_faces_are_multi_identity_without_moving_and_survive_lifecycle(scene):
    from pianji.services import identities as ids
    p = scene.catalog.photos()[0]
    group = next(x for x in scene.catalog.people(p['activity_id']) if x['role'] == 'group')
    scene.set_person([p['id']], group['id'])
    paths = [a['path'] for a in scene.catalog.photo(p['id'])['assets']]
    one, two = [ids.create_identity(scene, name)['id'] for name in ('甲', '乙')]
    ids.add_photo_identity(scene, p['id'], one, [0.1, 0.2, 0.2, 0.3])
    ids.add_photo_identity(scene, p['id'], two)
    assert set(scene.catalog.photo(p['id'])['identity_ids']) == {one, two}
    assert [a['path'] for a in scene.catalog.photo(p['id'])['assets']] == paths
    scene.delete_activity(p['activity_id'])
    assert all(r['count'] == 0 for r in ids.list_identities(scene))
    scene.restore_photos([p['id']])
    assert set(scene.catalog.photo(p['id'])['identity_ids']) == {one, two}
    ids.merge_identities(scene, [two], one)
    ids.update_identity(scene, one, name='全局名字', cover_photo_id=p['id'])
    assert scene.catalog.person(group['id'])['name'] == '合照'
    ids.delete_identity(scene, one)
    assert scene.catalog.photo(p['id'])['identity_ids'] == []
    assert all(Path(a['path']).is_file() for a in scene.catalog.photo(p['id'])['assets'])


def test_face_correction_survives_rerun_and_local_person_deletion(scene):
    from pianji.services import identities as ids
    from pianji.faces import Face, FaceResult, classify_activity
    p = scene.catalog.photos()[0]
    person = scene.catalog.add_person(p['activity_id'], '手动归档')
    scene.set_person([p['id']], person['id'])
    identity = ids.create_identity(scene, '纠正后')['id']
    class Engine:
        def detect_and_embed(self, group):
            return FaceResult([Face([80,60,160,180], .99, np.array([1.,0.,0.]))], [800,600])
    classify_activity(scene, p['activity_id'], Engine())
    face = ids.get_photo_faces(scene, p['id'])[0]
    assert face['box'] == pytest.approx([.1,.1,.2,.3])
    ids.assign_face_identity(scene, face['id'], identity)
    classify_activity(scene, p['activity_id'], Engine())
    faces = ids.get_photo_faces(scene, p['id'])
    assert len(faces) == 1 and faces[0]['identity_id'] == identity and faces[0]['manual']
    assert 'embedding' not in faces[0]
    assert scene.catalog.photo(p['id'])['person_id'] == person['id']
    scene.delete_people([person['id']])
    assert identity in scene.catalog.photo(p['id'])['identity_ids']


def test_cross_activity_set_person_validates_whole_batch_before_any_move(scene):
    photos = scene.catalog.photos()
    person = scene.catalog.add_person(photos[0]['activity_id'], '目标')
    before = {p['id']: p for p in scene.catalog.photos()}
    with pytest.raises(ValueError, match='同一活动'):
        scene.set_person([p['id'] for p in photos], person['id'])
    assert {p['id']: p for p in scene.catalog.photos()} == before


def test_legacy_migration_snapshot_is_repeatable_and_unlink_is_not_backfilled(tmp_path):
    from pianji.catalog import Catalog
    from pianji.services import identities as ids
    root = tmp_path / 'legacy'
    cat = Catalog(root)
    a = cat.activity('旧活动')
    person = cat.add_person(a['id'], '旧人物')
    with cat.connect() as db:
        for table in ('photo_faces', 'person_identities', 'identities', 'identity_schema'):
            db.execute('DROP TABLE ' + table)
    snapshot = cat.meta / 'catalog.before-identities-v1.sqlite3'
    snapshot.unlink()
    lib = Library(root)
    try:
        rows = ids.list_identities(lib)
        assert len(rows) == 1 and rows[0]['person_ids'] == [person['id']]
        with sqlite3.connect(snapshot) as backup:
            assert backup.execute('PRAGMA quick_check').fetchone() == ('ok',)
            assert not backup.execute("SELECT name FROM sqlite_master WHERE name='identities'").fetchall()
        ids.unlink_person_identity(lib, person['id'])
    finally:
        lib.close()
    lib = Library(root)
    try:
        assert len(ids.list_identities(lib)) == 1
        assert ids.list_identities(lib)[0]['person_ids'] == []
    finally:
        lib.close()


def test_identity_bridge_authorization_and_payloads_do_not_expose_embeddings(scene, tmp_path):
    from pianji.bridge import Bridge
    bridge = Bridge(tmp_path / 'config')
    assert not bridge.list_identities()['ok']
    bridge._lib = scene
    p = scene.catalog.add_person(scene.catalog.activities()[0]['id'], '有样本', embedding=[1,0,0])
    assert bridge.list_identities()['ok']
    payload = bridge.list_people(p['activity_id'])
    assert payload['ok'] and 'embedding' not in json.dumps(payload)
    bridge._jobs.close()
    payload = bridge.create_person(p['activity_id'], '新人物')
    assert payload['ok'] and 'embedding' not in json.dumps(payload)


def test_identity_index_reads_are_batched_for_800_photos(scene, monkeypatch):
    from pianji.services import identities as ids
    photo = scene.catalog.photos()[0]
    person = scene.catalog.add_person(photo['activity_id'], '批量')
    with scene.catalog.connect() as db:
        db.executemany('INSERT INTO photos(id,activity_id,person_id,stem,signature) VALUES(?,?,?,?,?)',
            [(f'scale-{n}', photo['activity_id'], person['id'], str(n), f'scale-{n}') for n in range(800)])
    original = scene.catalog.rows
    reads = []
    def rows(sql, args=()):
        if any(name in sql for name in ('person_identities', 'photo_faces', 'identities')):
            reads.append(sql)
        return original(sql, args)
    monkeypatch.setattr(scene.catalog, 'rows', rows)
    started = time.perf_counter()
    photos = scene.catalog.photos()
    assert len(photos) == 802 and photos[-1]['identity_ids']
    assert len(reads) <= 2
    reads.clear()
    assert ids.list_identities(scene)[0]['count'] == 800
    assert len(reads) <= 4
    print(f'800 identity profile: {time.perf_counter()-started:.3f}s for photos + identity listing; 2 / 4 index reads')


def test_confirmed_samples_suggest_group_faces_without_merging_named_identities(scene):
    from pianji.services import identities as ids
    from pianji.faces import Face, FaceResult, classify_activity
    photos = scene.catalog.photos()
    one, two = [ids.create_identity(scene, name)['id'] for name in ('确认甲', '确认乙')]
    result = FaceResult([Face([0,0,100,100],.99,np.array([1.,0.,0.]))], [800,600])
    ids.record_detection(scene, photos[0]['id'], result)
    face = ids.get_photo_faces(scene, photos[0]['id'])[0]
    ids.assign_face_identity(scene, face['id'], one)
    group = FaceResult([Face([0,0,100,100],.99,np.array([1.,0.,0.])),
                        Face([300,100,100,100],.99,np.array([0.,1.,0.]))], [800,600])
    class Engine:
        def detect_and_embed(self, _):
            return group
    classify_activity(scene, photos[1]['activity_id'], Engine())
    rows = ids.get_photo_faces(scene, photos[1]['id'])
    assert [row['identity_id'] for row in rows] == [one, None]
    assert scene.catalog.person(scene.catalog.photo(photos[1]['id'])['person_id'])['role'] == 'group'
    assert {r['id'] for r in ids.list_identities(scene)} == {one, two}
    ids.assign_face_identity(scene, rows[0]['id'], None)
    classify_activity(scene, photos[1]['activity_id'], Engine())
    assert ids.get_photo_faces(scene, photos[1]['id'])[0]['identity_id'] is None
    ids.delete_identity(scene, one)
    scene.close()
    reopened = Library(scene.root)
    try:
        assert one not in {r['id'] for r in ids.list_identities(reopened)}
        assert not reopened.catalog.photo(photos[0]['id'])['identity_ids']
    finally:
        reopened.close()


def test_identity_commands_validate_before_changes_and_refuse_unknown_schema(scene):
    from pianji.services import identities as ids
    p = scene.catalog.photos()[0]
    one, two = [ids.create_identity(scene, name)['id'] for name in ('甲', '乙')]
    with pytest.raises(ValueError):
        ids.merge_identities(scene, [one, 'missing'], two)
    assert {r['id'] for r in ids.list_identities(scene)} == {one,two}
    for box in ([0,0,10,10], [-.1,0,.2,.2], [0,0,float('nan'),.1]):
        with pytest.raises(ValueError):
            ids.add_photo_identity(scene, p['id'], one, box)
    assert ids.get_photo_faces(scene, p['id']) == []
    with pytest.raises(ValueError):
        ids.update_identity(scene, one, cover_photo_id=p['id'])
    with pytest.raises(ValueError):
        ids.link_person_identity(scene, p['person_id'], one)
    with scene.catalog.connect() as db:
        db.execute('UPDATE identity_schema SET version=99')
    scene.close()
    from pianji.catalog import Catalog
    with pytest.raises(ValueError, match='版本'):
        Catalog(scene.root)


def test_all_valid_detected_faces_persist_but_only_clear_faces_receive_suggestions(scene):
    from pianji.services import identities as ids
    from pianji.faces import Face, FaceResult
    photos = scene.catalog.photos()
    identity = ids.create_identity(scene, '清晰样本')['id']
    ids.record_detection(scene, photos[0]['id'], FaceResult([
        Face([0,0,80,80], .99, np.array([1.,0.,0.]))], [800,600]))
    ids.assign_face_identity(scene, ids.get_photo_faces(scene, photos[0]['id'])[0]['id'], identity)
    ids.record_detection(scene, photos[1]['id'], FaceResult([
        Face([80,60,40,40], .99, np.array([1.,0.,0.])),
        Face([200,60,80,80], .6, np.array([1.,0.,0.])),
        Face([400,60,60,60], .99, np.array([1.,0.,0.])),
        Face([600,60,80,80], .99, np.array([0.,0.,0.])),
        Face([float('nan'),0,100,100], .99, np.array([1.,0.,0.])),
        Face([0,0,-10,100], .99, np.array([1.,0.,0.])),
        Face([900,0,40,40], .99, np.array([1.,0.,0.])),
    ], [800,600]))
    faces = ids.get_photo_faces(scene, photos[1]['id'])
    assert len(faces) == 4
    assert faces[0]['box'] == pytest.approx([.1,.1,.05,40/600])
    assert [face['identity_id'] for face in faces] == [None,None,identity,None]
    assert all('embedding' not in face for face in faces)


def test_manually_confirmed_small_face_is_not_a_reliable_training_sample(scene):
    from pianji.services import identities as ids
    from pianji.faces import Face, FaceResult
    photos = scene.catalog.photos()
    identity = ids.create_identity(scene, '小脸确认')['id']
    small = FaceResult([Face([0,0,40,40], .99, np.array([1.,0.,0.]))], [800,600])
    ids.record_detection(scene, photos[0]['id'], small)
    faces = ids.get_photo_faces(scene, photos[0]['id'])
    assert len(faces) == 1
    ids.assign_face_identity(scene, faces[0]['id'], identity)
    ids.record_detection(scene, photos[0]['id'], small)
    ids.record_detection(scene, photos[1]['id'], FaceResult([
        Face([0,0,100,100], .99, np.array([1.,0.,0.]))], [800,600]))
    assert ids.get_photo_faces(scene, photos[0]['id'])[0]['identity_id'] == identity
    assert ids.get_photo_faces(scene, photos[1]['id'])[0]['identity_id'] is None
