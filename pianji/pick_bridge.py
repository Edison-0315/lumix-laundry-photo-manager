"""Read-only card verification and per-source checkpoints in Bridge settings."""
import hashlib
from pathlib import Path

from .api import api
from . import source_reviews
from .services import source_status


def _groups(bridge, scan_id, ids):
    groups = source_reviews.groups(bridge, scan_id)
    if not isinstance(ids, list) or any(i not in groups for i in ids):
        raise ValueError("来源照片已变化，请重新扫描")
    return [groups[i] for i in dict.fromkeys(ids)]


def _fingerprint(runtime, group, cancel):
    # Only reuse hashes during one granted scan, and only for unchanged files.
    stamp = []
    for a in group.files:
        if a.kind in ("jpeg", "raw"):
            s = Path(a.path).stat()
            stamp.append((s.st_ino, s.st_mtime_ns, s.st_size))
    cache = runtime.setdefault("verified_files", {})
    cached = cache.get(group.id)
    if cached and stamp == cached[0]:
        return cached[1]
    result = source_reviews.fingerprint(group, cancel)
    cache[group.id] = (stamp, result)
    return result


class PickBridge:
    def _prepare_picks(self, result, root, formats, cancel):
        scan = result.get("scan_id")
        if not scan:
            return result
        key = hashlib.sha256((str(root).casefold() + "|" + formats).encode()).hexdigest()
        with self._settings_lock:
            runtime = source_reviews.runtime(self, scan)
            runtime.update(source_key=key, pick_revision=-1)
            saved = self._settings.get("pick_sessions", {}).get(key)
        if saved:
            verified = []
            for ident, expected in saved["members"].items():
                if cancel():
                    return {"cancelled": True}
                group = self._scans[scan].get(ident)
                if not group:
                    continue
                try:
                    if _fingerprint(runtime, group, cancel)[0] == expected:
                        verified.append(ident)
                except source_reviews.Cancelled:
                    return {"cancelled": True}
                except (OSError, ValueError) as exc:
                    result["errors"].append(source_reviews._read_error(group, exc))
            if verified or (not saved["members"] and saved["scroll"]):
                result["resume"] = {"ids": verified, "folder": saved["folder"], "scroll": saved["scroll"]}
        with self._settings_lock:
            if not cancel():
                self._pick_scan = scan
        return result

    @api
    def save_pick_session(self, scan_id, ids, folder, scroll, revision):
        groups = _groups(self, scan_id, ids)
        with self._settings_lock:
            runtime = source_reviews.runtime(self, scan_id)
            if scan_id != getattr(self, "_pick_scan", None) or revision <= runtime["pick_revision"]:
                return False
            runtime["pick_revision"] = revision
        def stale():
            return scan_id != self._pick_scan or revision != runtime["pick_revision"]
        members = {}
        # A pick refers to the version first verified in this scan. Do not
        # silently retarget it if the card was swapped before the next scroll.
        known = runtime.setdefault("picked_keys", {})
        for group in groups:
            if stale():
                return False
            try:
                if group.id not in known:
                    known[group.id] = _fingerprint(runtime, group, stale)[0]
                members[group.id] = known[group.id]
            except source_reviews.Cancelled:
                return False
        with self._settings_lock:
            if stale():
                return False
            sessions = dict(self._settings.get("pick_sessions", {}))
            key = runtime["source_key"]
            sessions.pop(key, None)
            if members or scroll or folder:
                sessions[key] = {"members": members, "folder": str(folder), "scroll": max(0,int(scroll))}
            previous = self._settings.get("pick_sessions", {})
            self._settings["pick_sessions"] = sessions
            try:
                self._persist()
            except Exception:
                self._settings["pick_sessions"] = previous
                raise
        return True

    @api
    def source_import_status(self, scan_id, ids, reset=False):
        groups = _groups(self, scan_id, ids)
        library = self._library()
        runtime = source_reviews.runtime(self, scan_id)
        cached = runtime.get("import_index")
        if reset or not cached or cached[0] != id(library):
            cached = (id(library), source_status.import_index(library))
            runtime["import_index"] = cached
        def cancelled():
            return self._review_closing or self._lib is not library or self._pick_scan != scan_id
        errors = []
        marks = source_status.match(library, groups, index=cached[1], errors=errors,
                                    cancel=cancelled, fingerprint=lambda g, c: _fingerprint(runtime, g, c))
        return {"marks": marks, "errors": errors, "empty": not cached[1]}
