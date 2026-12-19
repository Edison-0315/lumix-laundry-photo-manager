"""Small, read-only snapshots of managed edit files. Never rewrite a sidecar."""
from pathlib import Path
from ..fileops import digest
from ..paths import inside


def tracked(library, photo, baseline=None):
    result = []
    for asset in photo['assets']:
        kind = asset['kind']
        if kind not in ('work', 'xmp'):
            continue
        path = Path(asset['path'])
        item = dict(id=asset['id'], name=path.name, kind=kind, status='saved')
        try:
            inside(library.root, path)
            if path.is_symlink() or not path.is_file():
                raise FileNotFoundError()
            info = path.stat()
            item.update(modified=info.st_mtime, size=info.st_size)
            previous = baseline and baseline['files'].get(asset['id'])
            if baseline and not previous:
                item['status'] = 'new'
            elif previous and previous != [info.st_size, info.st_mtime_ns]:
                item['status'] = 'updated'
        except (OSError, ValueError):
            item['status'] = 'missing'
        result.append(item)
    return result


def snapshot(library, photo):
    files = {}
    for asset in library._discover_sidecars(photo):
        if asset['kind'] not in ('work','xmp','raw','jpeg'):
            continue
        path = inside(library.root, asset['path'])
        try:
            stat = path.stat()
            files[asset['id']] = [stat.st_size, stat.st_mtime_ns]
        except FileNotFoundError:
            files[asset['id']] = None
    return {'edited': bool(photo['edited']), 'files': files}


def retain_edited(library, photo, baseline):
    # A pre-upgrade task lacks the original stage. Do not guess it was pending.
    if not baseline or baseline['edited']:
        return True
    current = snapshot(library, photo)
    if current['files'] != baseline['files']:
        return True
    # Detect in-place changes even when an editor preserves timestamps.
    return any(digest(inside(library.root, a['path'])) != a['sha256']
               for a in photo['assets'] if a['kind'] in ('work', 'xmp'))
