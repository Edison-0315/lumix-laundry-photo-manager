"""Metadata-only identities using the existing Library lock and Catalog connection."""
import json
import math
from ..domain import uid


def _identity(db, ident):
    row = db.execute('SELECT * FROM identities WHERE id=?', (ident,)).fetchone()
    if not row:
        raise ValueError('人物身份不存在')
    return dict(row)


def _name(name):
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 200:
        raise ValueError('请输入 1–200 字的人物名称')
    return name.strip()


def _box(box):
    if box is None:
        return None
    if not isinstance(box, (tuple, list)) or len(box) != 4 or any(
        isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n) for n in box
    ):
        raise ValueError('脸框必须为归一化图像坐标')
    x, y, w, h = box
    if min(x, y) < 0 or min(w, h) <= 0 or x+w > 1.000001 or y+h > 1.000001:
        raise ValueError('脸框必须在图像范围内')
    return list(box)


def list_identities(library):
    with library.lock:
        library._ready()
        photos = library.catalog.photos()
        rows = library.catalog.rows('SELECT * FROM identities ORDER BY rowid')
        people = {}
        for link in library.catalog.rows('''SELECT l.person_id,l.identity_id FROM person_identities l
                                            JOIN people p ON p.id=l.person_id'''):
            people.setdefault(link['identity_id'], []).append(link['person_id'])
        for row in rows:
            matching = [p['id'] for p in photos if row['id'] in p['identity_ids']]
            row['count'] = len(matching)
            row['person_ids'] = people.get(row['id'], [])
            if row['cover_photo_id'] not in matching:
                row['cover_photo_id'] = matching[0] if matching else None
        return rows


def create_identity(library, name):
    with library.lock:
        library._ready()
        row = {'id': uid(), 'name': _name(name), 'cover_photo_id': None}
        with library.catalog.connect() as db:
            db.execute('INSERT INTO identities VALUES(:id,:name,:cover_photo_id)', row)
        return row


def update_identity(library, ident, name=None, cover_photo_id=None):
    with library.lock:
        library._ready()
        with library.catalog.connect() as db:
            row = _identity(db, ident)
            if name is not None:
                row['name'] = _name(name)
            if cover_photo_id is not None:
                photo = library.catalog.photo(cover_photo_id)
                if ident not in photo['identity_ids']:
                    raise ValueError('封面须为该人物的照片')
                row['cover_photo_id'] = cover_photo_id
            db.execute('UPDATE identities SET name=:name,cover_photo_id=:cover_photo_id WHERE id=:id', row)
        return row


def merge_identities(library, source_ids, target_id):
    with library.lock:
        library._ready()
        if not isinstance(source_ids, list) or not source_ids or target_id in source_ids:
            raise ValueError('请选择不同的人物身份')
        with library.catalog.connect() as db:
            _identity(db, target_id)
            for ident in set(source_ids):
                _identity(db, ident)
            for ident in set(source_ids):
                db.execute('UPDATE person_identities SET identity_id=? WHERE identity_id=?', (target_id, ident))
                db.execute('UPDATE photo_faces SET identity_id=? WHERE identity_id=?', (target_id, ident))
                db.execute('DELETE FROM identities WHERE id=?', (ident,))
        return list_identities(library)


def link_person_identity(library, person_id, identity_id):
    with library.lock:
        library._ready()
        if library.catalog.person(person_id)['role']:
            raise ValueError('合照与待分类不能关联为单一人物，请在照片中添加身份')
        with library.catalog.connect() as db:
            _identity(db, identity_id)
            db.execute('INSERT OR REPLACE INTO person_identities VALUES(?,?)', (person_id, identity_id))
        return True


def unlink_person_identity(library, person_id):
    with library.lock:
        library._ready()
        library.catalog.person(person_id)
        with library.catalog.connect() as db:
            # Explicit NULL tombstone is never backfilled by a read or reopen.
            db.execute('INSERT OR REPLACE INTO person_identities VALUES(?,NULL)', (person_id,))
        return True


def delete_identity(library, identity_id):
    with library.lock:
        library._ready()
        with library.catalog.connect() as db:
            _identity(db, identity_id)
            db.execute('UPDATE person_identities SET identity_id=NULL WHERE identity_id=?', (identity_id,))
            # Deletion is also a manual correction; future detection cannot resurrect it.
            db.execute('UPDATE photo_faces SET identity_id=NULL,manual=1 WHERE identity_id=?', (identity_id,))
            db.execute('DELETE FROM identities WHERE id=?', (identity_id,))
        return True


def get_photo_faces(library, photo_id):
    with library.lock:
        library._ready()
        library.catalog.photo(photo_id)
        return [{'id': r['id'], 'box': json.loads(r['box']) if r['box'] else None,
                 'identity_id': r['identity_id'], 'manual': bool(r['manual'])}
                for r in library.catalog.rows('SELECT * FROM photo_faces WHERE photo_id=? ORDER BY rowid', (photo_id,))]


def assign_face_identity(library, face_id, identity_id):
    with library.lock:
        library._ready()
        with library.catalog.connect() as db:
            face = db.execute('SELECT photo_id FROM photo_faces WHERE id=?', (face_id,)).fetchone()
            if not face:
                raise ValueError('脸实例不存在')
            library.catalog.photo(face['photo_id'])
            if identity_id is not None:
                _identity(db, identity_id)
            db.execute('UPDATE photo_faces SET identity_id=?,manual=1 WHERE id=?', (identity_id, face_id))
        return True


def add_photo_identity(library, photo_id, identity_id, box=None):
    with library.lock:
        library._ready()
        library.catalog.photo(photo_id)
        box = _box(box)
        ident = uid()
        with library.catalog.connect() as db:
            _identity(db, identity_id)
            db.execute('INSERT INTO photo_faces(id,photo_id,box,identity_id,manual,embedding,confidence,ignored) VALUES(?,?,?,?,1,NULL,NULL,0)',
                       (ident, photo_id, json.dumps(box) if box else None, identity_id))
        return next(r for r in get_photo_faces(library, photo_id) if r['id'] == ident)


def _overlap(a, b):
    left, top = max(a[0], b[0]), max(a[1], b[1])
    right, bottom = min(a[0]+a[2], b[0]+b[2]), min(a[1]+a[3], b[1]+b[3])
    intersect = max(0, right-left)*max(0, bottom-top)
    return intersect/(a[2]*a[3]+b[2]*b[3]-intersect) if intersect else 0


def _detected_box(box, size):
    """Accept finite positive detector boxes, clipped to the actual image."""
    try:
        if len(box) != 4 or not all(math.isfinite(n) for n in box):
            return None
        x, y, w, h = box
        if min(w, h) <= 0:
            return None
        left, top = max(0, x / size[0]), max(0, y / size[1])
        width, height = min(1, (x+w) / size[0])-left, min(1, (y+h) / size[1])-top
        return [left, top, width, height] if min(width, height) > 0 else None
    except (TypeError, ValueError):
        return None


def record_detection(library, photo_id, result):
    """Reconcile boxes, retaining manual identities (including explicit unknown).

    Only clear, manually confirmed face samples suggest an identity. Multiple
    samples per identity are retained. Physical directory classifications are separate.
    """
    from ..faces import normalized
    size = result.image_size
    if len(size) != 2 or not all(math.isfinite(n) and n > 0 for n in size):
        return  # Older external engines without detector dimensions cannot supply safe boxes.
    with library.lock, library.catalog.connect() as db:
        old = [dict(r) for r in db.execute('SELECT * FROM photo_faces WHERE photo_id=?', (photo_id,))]
        samples = db.execute('''SELECT f.identity_id,f.embedding FROM photo_faces f
            JOIN identities i ON i.id=f.identity_id WHERE f.manual=1 AND f.embedding IS NOT NULL
            AND f.confidence>=.9 AND f.photo_id!=?''', (photo_id,)).fetchall()
        used = set()
        for face in result.faces:
            box = _detected_box(face.box, size)
            if box is None or not math.isfinite(face.confidence):
                continue
            # Existence is separate from recognition quality. Keep a small or
            # uncertain face as unknown, without a reusable training embedding.
            vector = None
            if face.confidence >= .9 and min(box[2]*size[0], box[3]*size[1]) >= 48:
                try:
                    vector = normalized(face.embedding)
                except (TypeError, ValueError):
                    pass
            matches = [(r, _overlap(json.loads(r['box']),box)) for r in old if r['box'] and r['id'] not in used]
            match = max(matches, key=lambda item:item[1], default=(None,0))
            row = match[0] if match[1] >= .35 else None
            identity, manual = (row['identity_id'], row['manual']) if row and row['manual'] else (None,0)
            if not manual and vector is not None:
                scores = {}
                for sample in samples:
                    score = float(vector @ normalized(json.loads(sample['embedding'])))
                    scores[sample['identity_id']] = max(score, scores.get(sample['identity_id'], -1))
                ranked = sorted(scores.items(), key=lambda item:item[1], reverse=True)
                if ranked and ranked[0][1] >= .65 and (len(ranked)==1 or ranked[0][1]-ranked[1][1] >= .08):
                    identity = ranked[0][0]
            ident = row['id'] if row else uid()
            ignored = int(row.get('ignored', 0)) if row else 0
            used.add(ident)
            db.execute('INSERT OR REPLACE INTO photo_faces(id,photo_id,box,identity_id,manual,embedding,confidence,ignored) VALUES(?,?,?,?,?,?,?,?)',
                       (ident, photo_id, json.dumps(box), identity, manual,
                        json.dumps(vector.tolist()) if vector is not None else None, face.confidence, ignored))
        # Unmatched manual instances remain even if the detector stops finding them.
        for row in old:
            if row['id'] not in used and not row['manual']:
                db.execute('DELETE FROM photo_faces WHERE id=?', (row['id'],))
