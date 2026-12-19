"""Additive edit-workflow metadata on the existing catalog connection."""


def migrate(catalog):
    with catalog.connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS activity_edit_directories(
                activity_id TEXT PRIMARY KEY, path TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS edit_queue(
                singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                id TEXT NOT NULL, remaining_ids TEXT NOT NULL,
                completed_ids TEXT NOT NULL, export_dirs TEXT NOT NULL,
                return_context TEXT NOT NULL
            );
        """)
        columns = {row["name"] for row in db.execute("PRAGMA table_info(edit_task)")}
        if "open_state" not in columns:
            db.execute("ALTER TABLE edit_task ADD COLUMN open_state TEXT NOT NULL DEFAULT 'opened'")
        for name, spec in (("paused", "INTEGER NOT NULL DEFAULT 0"),
                           ("edit_baseline", "TEXT"),
                           ("work_candidates", "TEXT NOT NULL DEFAULT '[]'")):
            if name not in columns:
                db.execute(f"ALTER TABLE edit_task ADD COLUMN {name} {spec}")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS edit_skips(
                queue_id TEXT NOT NULL, photo_id TEXT NOT NULL, stem TEXT NOT NULL,
                PRIMARY KEY(queue_id, photo_id)
            );
            CREATE TRIGGER IF NOT EXISTS clear_edit_skips AFTER DELETE ON edit_queue
            BEGIN DELETE FROM edit_skips WHERE queue_id=OLD.id; END;
        """)
