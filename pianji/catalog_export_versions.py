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



def attach_photos(catalog, photos):
    indexed = {photo['id']: photo for photo in photos}
    for photo in photos:
        photo['detached_exports'] = []
    ids = list(indexed)
    versions = {}
    for offset in range(0, len(ids), 400):
        batch = ids[offset:offset + 400]
        placeholders = ','.join('?' for _ in batch)
        for row in catalog.rows(f'SELECT id,version FROM export_versions WHERE photo_id IN ({placeholders})', batch):
            versions[row['id']] = row['version']
        for row in catalog.rows(f'SELECT d.*,v.version FROM detached_exports d LEFT JOIN export_versions v ON v.id=d.id WHERE d.photo_id IN ({placeholders}) ORDER BY v.version DESC,d.rowid DESC', batch):
            indexed[row['photo_id']]['detached_exports'].append(row)
    for photo in photos:
        linked = [asset for asset in photo.get('assets', []) if asset['kind'] == 'export']
        for asset in linked:
            asset['version'] = versions.get(asset['id'])
        photo['latest_export_id'] = max(linked, key=lambda a: versions.get(a['id'], 0))['id'] if linked else None
    return photos


def attach_photo(catalog, photo):
    attach_photos(catalog, [photo])
    return photo
