"""Additive v1 identity index. Physical people and their directories stay intact."""
from .catalog_review import ensure_backup
from .domain import uid


def add_person(db, person_id, name):
    identity = uid()
    db.execute('INSERT INTO identities VALUES(?,?,NULL)', (identity, name))
    db.execute('INSERT INTO person_identities VALUES(?,?)', (person_id, identity))


def migrate(catalog):
    with catalog.connect() as db:
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='identity_schema'").fetchone():
            version = db.execute('SELECT version FROM identity_schema').fetchone()
            if not version or version[0] != 1:
                raise ValueError('不支持的人物索引版本，请使用兼容版本打开照片库')
            cols = {row['name'] for row in db.execute('PRAGMA table_info(photo_faces)').fetchall()}
            if 'ignored' not in cols:
                db.execute('ALTER TABLE photo_faces ADD COLUMN ignored INTEGER NOT NULL DEFAULT 0')
            return
        ensure_backup(db, catalog.meta / 'catalog.before-identities-v1.sqlite3',
                      ('activities', 'people', 'photos', 'photo_reviews'))
        # No executescript implicit commit: schema and backfill are one transaction.
        db.execute('BEGIN')
        db.execute('CREATE TABLE identity_schema(version INTEGER NOT NULL)')
        db.execute('CREATE TABLE identities(id TEXT PRIMARY KEY,name TEXT NOT NULL,cover_photo_id TEXT)')
        db.execute('CREATE TABLE person_identities(person_id TEXT PRIMARY KEY,identity_id TEXT)')
        db.execute('''CREATE TABLE photo_faces(id TEXT PRIMARY KEY,photo_id TEXT NOT NULL,
                   box TEXT,identity_id TEXT,manual INTEGER NOT NULL,embedding TEXT,confidence REAL,
                   ignored INTEGER NOT NULL DEFAULT 0)''')
        db.execute('CREATE INDEX photo_faces_photo ON photo_faces(photo_id)')
        for person in db.execute('SELECT id,name FROM people WHERE role IS NULL').fetchall():
            add_person(db, person['id'], person['name'])
        db.execute('INSERT INTO identity_schema VALUES(1)')


def photo_ids(catalog, photo):
    return [r['identity_id'] for r in catalog.rows('''
        SELECT l.identity_id FROM person_identities l JOIN identities i ON i.id=l.identity_id
        WHERE l.person_id=? UNION
        SELECT f.identity_id FROM photo_faces f JOIN identities i ON i.id=f.identity_id
        WHERE f.photo_id=? AND COALESCE(f.ignored,0)=0
    ''', (photo['person_id'], photo['id']))]


def attach_photo_ids(catalog, photos):
    """Two bounded reads per photo listing, rather than a connection per image."""
    people = {r['person_id']: r['identity_id'] for r in catalog.rows('''
        SELECT l.person_id,l.identity_id FROM person_identities l JOIN identities i ON i.id=l.identity_id
    ''')}
    faces = {}
    for row in catalog.rows('''SELECT f.photo_id,f.identity_id FROM photo_faces f
                              JOIN identities i ON i.id=f.identity_id
                              WHERE COALESCE(f.ignored,0)=0'''):
        faces.setdefault(row['photo_id'], set()).add(row['identity_id'])
    for photo in photos:
        ids = set(faces.get(photo['id'], ()))
        if photo['person_id'] in people:
            ids.add(people[photo['person_id']])
        photo['identity_ids'] = sorted(ids)
