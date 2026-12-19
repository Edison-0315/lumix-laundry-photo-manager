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
