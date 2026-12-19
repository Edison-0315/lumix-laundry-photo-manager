"""Cleanup is part of the existing purge transaction. Audits are read-only."""

OWNED = ('photo_faces','photo_reviews','review_protected','photo_capture',
         'review_source_members','review_stack_members')


def remove_photo_metadata(db, ident):
    stacks = db.execute('SELECT stack_id FROM review_stack_members WHERE photo_id=?', (ident,)).fetchall()
    for table in OWNED:
        db.execute(f'DELETE FROM {table} WHERE photo_id=?', (ident,))
    db.execute('UPDATE identities SET cover_photo_id=NULL WHERE cover_photo_id=?', (ident,))
    db.execute('''DELETE FROM export_versions WHERE photo_id=? AND NOT EXISTS
                  (SELECT 1 FROM detached_export_trash d WHERE d.id=export_versions.id)''', (ident,))
    for (stack,) in stacks:
        members = db.execute('SELECT photo_id FROM review_stack_members WHERE stack_id=? ORDER BY rowid',
                             (stack,)).fetchall()
        if len(members) < 2:
            db.execute('DELETE FROM review_stack_imports WHERE stack_id=?', (stack,))
            db.execute('DELETE FROM review_stack_members WHERE stack_id=?', (stack,))
            db.execute('DELETE FROM review_stacks WHERE id=?', (stack,))
        else:
            db.execute('UPDATE review_stacks SET cover_id=? WHERE id=? AND cover_id=?',
                       (members[0][0], stack, ident))


def audit(db):
    issues = []
    for table in (*OWNED, 'identities', 'export_versions'):
        key = 'cover_photo_id' if table == 'identities' else 'photo_id'
        exclude = ('AND NOT EXISTS (SELECT 1 FROM detached_export_trash d WHERE d.id=t.id)'
                   if table == 'export_versions' else '')
        count = db.execute(f'''SELECT COUNT(*) FROM {table} t WHERE t.{key} IS NOT NULL
                          AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.id=t.{key}) {exclude}''').fetchone()[0]
        if count:
            issues.append(f'历史孤立记录 · {table} · {count} 条（仅报告）')
    return issues
