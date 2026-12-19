"""Read-only content checks against the active catalog's original import hashes."""
from .. import source_reviews


def import_index(library, activity_id=None):
    with library.lock:
        library._ready()
        sql = """SELECT DISTINCT m.kind,m.sha256 FROM import_members m
                 JOIN photos p ON p.id=m.photo_id
                 WHERE NOT EXISTS (SELECT 1 FROM trashed_photos t WHERE t.photo_id=p.id)
                   AND NOT EXISTS (SELECT 1 FROM deleted_activities d WHERE d.activity_id=p.activity_id)"""
        args = ()
        if activity_id:
            sql += " AND p.activity_id=?"
            args = (activity_id,)
        return {(row["kind"], row["sha256"]) for row in library.catalog.rows(sql, args)}


def match(library, groups, activity_id=None, *, errors=None, cancel=lambda: False, index=None,
          fingerprint=source_reviews.fingerprint):
    if index is None:
        index = import_index(library, activity_id)
    result = {}
    if not index:
        return result
    for group in groups:
        if cancel():
            break
        try:
            _, info = fingerprint(group, cancel)
            originals = info["assets"]
            hits = [a["kind"] for a in originals if (a["kind"], a["sha256"]) in index]
            if hits:
                result[group.id] = "complete" if len(hits) == len(originals) else hits[0]
        except source_reviews.Cancelled:
            break
        except (OSError, ValueError) as exc:
            if errors is not None:
                errors.append(source_reviews._read_error(group, exc))
    return result
