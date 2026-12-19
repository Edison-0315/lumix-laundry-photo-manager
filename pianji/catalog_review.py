"""Additive review metadata; the existing Catalog owns connections and locks."""
import sqlite3
from pathlib import Path
from .domain import uid


def _validate_backup(path, required_tables):
    """Read-only validation never turns an empty/missing file into a new database."""
    try:
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError('备份文件为空或不存在')
        backup = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
        try:
            if backup.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                raise ValueError('备份数据库校验失败')
            tables = {row[0] for row in backup.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not set(required_tables) <= tables:
                raise ValueError('备份数据库缺少必要的数据表')
        finally:
            backup.close()
    except (OSError, sqlite3.Error, ValueError) as error:
        raise ValueError(f'迁移备份无效：{path}：{error}') from error


def ensure_backup(connection, target, required_tables=()):
    """Ensure a validated SQLite snapshot before migration, returning its Path.

    Caller owns the source connection, calls before migration writes, and serializes migration. Existing
    snapshots are validated and retained; new ones publish only after close and
    validation. Failure removes only this call's uniquely named temporary file.
    """
    target = Path(target)
    required_tables = tuple(required_tables)
    if target.exists():
        _validate_backup(target, required_tables)
        return target
    temporary = target.with_name(f'{target.name}.{uid()}.tmp')
    try:
        backup = sqlite3.connect(temporary)
        try:
            connection.backup(backup)
        finally:
            backup.close()
        _validate_backup(temporary, required_tables)
        # Windows rename atomically publishes without replacing a snapshot that
        # appeared meanwhile. Preserve and validate that other recovery file.
        try:
            temporary.rename(target)
        except FileExistsError:
            _validate_backup(target, required_tables)
        return target
    finally:
        temporary.unlink(missing_ok=True)


def migrate(catalog):
    with catalog.connect() as db:
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='photo_reviews'").fetchone():
            return
        # SQLite backup includes committed WAL pages and leaves the old base schema intact.
        ensure_backup(db, catalog.meta / 'catalog.before-review.sqlite3',
                      ('activities', 'people', 'photos', 'assets', 'operations'))
        db.executescript('''
            BEGIN;
            CREATE TABLE photo_reviews(photo_id TEXT PRIMARY KEY,rating INTEGER NOT NULL CHECK(rating BETWEEN 0 AND 5));
            CREATE TABLE review_stacks(id TEXT PRIMARY KEY,cover_id TEXT NOT NULL,manual INTEGER NOT NULL);
            CREATE TABLE review_stack_members(stack_id TEXT NOT NULL,photo_id TEXT UNIQUE NOT NULL,PRIMARY KEY(stack_id,photo_id));
            CREATE TABLE review_protected(photo_id TEXT PRIMARY KEY);
            CREATE TABLE photo_capture(photo_id TEXT PRIMARY KEY,camera_id TEXT);
            CREATE TABLE review_source_members(activity_id TEXT NOT NULL,source_key TEXT NOT NULL,photo_id TEXT NOT NULL,PRIMARY KEY(activity_id,source_key));
            CREATE TABLE review_stack_imports(source_id TEXT NOT NULL,activity_id TEXT NOT NULL,stack_id TEXT NOT NULL,PRIMARY KEY(source_id,activity_id));
            COMMIT;
        ''')


def read(catalog):
    ratings = {p['id']: p['rating'] for p in catalog.rows('''
        SELECT p.id,COALESCE(r.rating,0) AS rating FROM photos p
        LEFT JOIN photo_reviews r ON r.photo_id=p.id
        WHERE NOT EXISTS(SELECT 1 FROM trashed_photos t WHERE t.photo_id=p.id)
    ''')}
    members = {}
    for row in catalog.rows('SELECT * FROM review_stack_members ORDER BY rowid'):
        if row['photo_id'] in ratings:
            members.setdefault(row['stack_id'], []).append(row['photo_id'])
    stacks = []
    for row in catalog.rows('SELECT * FROM review_stacks ORDER BY rowid'):
        ids = members.get(row['id'], [])
        if len(ids) >= 2:
            stacks.append({**row, 'manual': bool(row['manual']), 'member_ids': ids,
                           'cover_id': row['cover_id'] if row['cover_id'] in ids else ids[0]})
    return {'ratings': ratings, 'stacks': stacks, 'restore_task_id': None, 'errors': []}


def write_stacks(db, stacks, protected):
    db.execute('DELETE FROM review_stack_members')
    db.execute('DELETE FROM review_stacks')
    for stack in stacks:
        db.execute('INSERT INTO review_stacks VALUES(?,?,?)',
                   (stack['id'], stack['cover_id'], int(stack['manual'])))
        db.executemany('INSERT INTO review_stack_members VALUES(?,?)',
                       [(stack['id'], ident) for ident in stack['member_ids']])
    db.executemany('INSERT OR IGNORE INTO review_protected VALUES(?)', [(i,) for i in protected])


def import_metadata(library, groups, mapping, source_state):
    """Only completed imports participate; an explicit local zero wins over source history."""
    if not mapping:
        return
    with library.lock:
        # Internal batch finalization: import_groups checked _ready before starting and
        # still holds this Library lock. A later failed file operation may need recovery;
        # that must not discard review metadata for earlier, committed members.
        if library._closed:
            raise ValueError('照片库已关闭')
        current = read(library.catalog)
        protected = {r['photo_id'] for r in library.catalog.rows('SELECT * FROM review_protected')}
        valid = set(current['ratings'])
        with library.catalog.connect() as db:
            for group in groups:
                ident = mapping.get(group.id)
                if not ident:
                    continue
                db.execute('INSERT OR REPLACE INTO photo_capture VALUES(?,?)', (ident, group.camera_id))
                if group.id in source_state.get('explicit', []) and group.id in source_state.get('verified', []):
                    db.execute('INSERT OR IGNORE INTO photo_reviews VALUES(?,?)',
                               (ident, source_state['ratings'][group.id]))
                if group.id in source_state.get('verified', []):
                    db.execute('INSERT OR REPLACE INTO review_source_members VALUES(?,?,?)',
                               (library.catalog.photo(ident)['activity_id'], source_state['keys'][group.id], ident))
            activities = {library.catalog.photo(i)['activity_id'] for i in mapping.values()}
            for stack in source_state.get('stacks', []):
                if not stack['manual']:
                    continue
                for activity in activities:
                    source_map = {r['source_key']: r['photo_id'] for r in db.execute(
                        'SELECT source_key,photo_id FROM review_source_members WHERE activity_id=?', (activity,))}
                    ids = list(dict.fromkeys(source_map[source_state['keys'][i]] for i in stack['member_ids']
                        if i in source_state.get('keys', {}) and source_state['keys'][i] in source_map
                        and source_map[source_state['keys'][i]] in valid))
                    link = db.execute('SELECT stack_id FROM review_stack_imports WHERE source_id=? AND activity_id=?',
                                      (stack['id'], activity)).fetchone()
                    target = next((s for s in current['stacks'] if link and s['id'] == link['stack_id']), None)
                    prior = set(target['member_ids']) if target else set()
                    occupied = {i for s in current['stacks'] if s is not target for i in s['member_ids']}
                    # Library edits detach provenance, so subsequent imports cannot undo corrections.
                    if len(ids) < 2 or any(i in occupied or (i in protected and i not in prior) for i in ids):
                        continue
                    cover_key = source_state.get('keys', {}).get(stack['cover_id'])
                    cover = source_map.get(cover_key)
                    replacement = {'id': target['id'] if target else uid(), 'member_ids': ids,
                                   'cover_id': cover if cover in ids else ids[0], 'manual': True}
                    if target:
                        current['stacks'].remove(target)
                    current['stacks'].append(replacement)
                    db.execute('INSERT OR REPLACE INTO review_stack_imports VALUES(?,?,?)', (stack['id'], activity, replacement['id']))
                    protected.update(ids)
            write_stacks(db, current['stacks'], protected)
