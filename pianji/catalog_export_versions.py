"""Additive export history metadata; all file ownership stays in Library/FileJournal."""
from pathlib import Path


def migrate(catalog):
    with catalog.connect() as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS export_versions(
                id TEXT PRIMARY KEY, photo_id TEXT NOT NULL, version INTEGER NOT NULL,
                managed_name INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(photo_id,version));
            CREATE TABLE IF NOT EXISTS detached_export_trash(
                id TEXT PRIMARY KEY, photo_id TEXT NOT NULL, path TEXT UNIQUE NOT NULL,
                original_path TEXT NOT NULL, sha256 TEXT NOT NULL, stem TEXT NOT NULL,
                activity_name TEXT, deleted_at TEXT DEFAULT CURRENT_TIMESTAMP);
        ''')
        cols = {row['name'] for row in db.execute('PRAGMA table_info(export_versions)').fetchall()}
        if 'note' not in cols:
            db.execute("ALTER TABLE export_versions ADD COLUMN note TEXT NOT NULL DEFAULT ''")
        # Register legacy entries without renaming any existing or unknown files.
        for row in db.execute("SELECT id,photo_id FROM assets WHERE kind='export' UNION ALL SELECT id,photo_id FROM detached_exports").fetchall():
            if db.execute('SELECT 1 FROM export_versions WHERE id=?', (row['id'],)).fetchone():
                continue
            version = db.execute('SELECT COALESCE(MAX(version),0)+1 FROM export_versions WHERE photo_id=?', (row['photo_id'],)).fetchone()[0]
            db.execute('INSERT INTO export_versions(id,photo_id,version) VALUES(?,?,?)', (row['id'], row['photo_id'], version))


def filename(catalog, asset, stem):
    if asset['kind'] != 'export':
        return None
    row = catalog.rows('SELECT version,managed_name FROM export_versions WHERE id=?', (asset['id'],))
    if row and row[0]['managed_name']:
        return f"{stem}_v{row[0]['version']}{Path(asset['path']).suffix}"
    if row:
        return Path(asset['path']).name
    return None



def set_note(catalog, photo_id, asset_id, note=''):
    text = ' '.join(str(note or '').split())[:120]
    with catalog.connect() as db:
        row = db.execute('SELECT id FROM export_versions WHERE id=? AND photo_id=?', (asset_id, photo_id)).fetchone()
        if not row:
            raise ValueError('成片版本不存在或不属于当前照片')
        db.execute('UPDATE export_versions SET note=? WHERE id=? AND photo_id=?', (text, asset_id, photo_id))
    return {'id': asset_id, 'photo_id': photo_id, 'note': text}


def attach_photos(catalog, photos):
    indexed = {photo['id']: photo for photo in photos}
    for photo in photos:
        photo['detached_exports'] = []
    ids = list(indexed)
    versions = {}
    meta = {}
    for offset in range(0, len(ids), 400):
        batch = ids[offset:offset + 400]
        placeholders = ','.join('?' for _ in batch)
        for row in catalog.rows(f'SELECT id,version,note,created_at FROM export_versions WHERE photo_id IN ({placeholders})', batch):
            versions[row['id']] = row['version']
            meta[row['id']] = (row.get('note') or '', row.get('created_at') or '')
        for row in catalog.rows(f'SELECT d.*,v.version,v.note,v.created_at FROM detached_exports d LEFT JOIN export_versions v ON v.id=d.id WHERE d.photo_id IN ({placeholders}) ORDER BY v.version DESC,d.rowid DESC', batch):
            row['note'] = row.get('note') or ''
            indexed[row['photo_id']]['detached_exports'].append(row)
    for photo in photos:
        linked = [asset for asset in photo.get('assets', []) if asset['kind'] == 'export']
        for asset in linked:
            asset['version'] = versions.get(asset['id'])
            note, created_at = meta.get(asset['id'], ('', ''))
            asset['note'] = note
            asset['created_at'] = created_at
        photo['latest_export_id'] = max(linked, key=lambda a: versions.get(a['id'], 0))['id'] if linked else None
    return photos


def attach_photo(catalog, photo):
    attach_photos(catalog, [photo])
    return photo
