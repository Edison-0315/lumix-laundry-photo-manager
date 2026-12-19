"""Read-only source identity verification; Bridge owns runtime and settings state."""
from copy import deepcopy
from dataclasses import asdict
from pathlib import Path
import hashlib
import json
from .services import culling


class Cancelled(Exception):
    pass


def identity(assets):
    values = sorted((a['kind'], a['sha256']) for a in assets if a['kind'] in ('jpeg', 'raw'))
    return hashlib.sha256(json.dumps(values, separators=(',', ':')).encode()).hexdigest()


def fingerprint(group, cancel=lambda: False):
    assets = []
    for asset in group.files:
        if asset.kind not in ('jpeg', 'raw'):
            continue
        path = Path(asset.path)
        before = path.stat()
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            while True:
                if cancel():
                    raise Cancelled()
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        after = path.stat()
        if (before.st_size, before.st_mtime_ns, before.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino):
            raise OSError('来源文件在读取期间发生变化', str(path))
        assets.append({'kind': asset.kind, 'sha256': digest.hexdigest(), 'name': path.name.casefold(), 'size': after.st_size})
    if not assets:
        raise ValueError('来源没有可用原片')
    return identity(assets), {'assets': assets}


def groups(bridge, scan_id):
    if scan_id not in bridge._scans:
        raise ValueError('来源照片已失效，请重新扫描')
    return bridge._scans[scan_id]


def runtime(bridge, scan_id):
    groups(bridge, scan_id)
    return bridge._review_scans.setdefault(scan_id, {'keys': {}, 'edited': {}, 'versions': {}, 'errors': [], 'restore_task_id': None, 'started': False})


def _begin_verification(bridge, scan_id, ids):
    with bridge._settings_lock:
        scanned = groups(bridge, scan_id)
        ids = list(dict.fromkeys(ids))
        if any(ident not in scanned for ident in ids):
            raise ValueError('来源照片已失效，请重新扫描')
        versions = runtime(bridge, scan_id)['versions']
        for ident in ids:
            versions[ident] = versions.get(ident, 0) + 1
        return {ident: versions[ident] for ident in ids}


def _is_current(current, ident, tickets):
    return current['versions'].get(ident) == tickets.get(ident)


def _require_current(current, tickets):
    if any(not _is_current(current, ident, tickets) for ident in tickets):
        raise ValueError('来源验证已被更新操作替代，请重试')


def _publish_observations(bridge, scan_id, observed, tickets, errors=()):
    """Caller holds settings lock. None revokes eligibility, never saved history.

    A newer verification/edit owns its member, including when an old read fails.
    Manual values belong to a content fingerprint rather than a reusable path ID.
    """
    current = runtime(bridge, scan_id)
    accepted = {ident for ident in observed if _is_current(current, ident, tickets)}
    for ident in accepted:
        key = observed[ident]
        if key is None:
            current['keys'].pop(ident, None)
        else:
            current['keys'][ident] = key
        if current['edited'].get(ident, {}).get('key') != key or key is None:
            current['edited'].pop(ident, None)
    current['errors'] = [error for error in current['errors'] if error.get('id') not in accepted]
    current['errors'].extend(error for error in errors if error.get('id') in accepted)
    return accepted


def _read_error(group, error):
    return {'id': group.id,
            'path': str(getattr(error, 'filename', None) or next(a.path for a in group.files if a.kind in ('jpeg','raw'))),
            'message': str(error), 'errno': getattr(error, 'errno', None), 'winerror': getattr(error, 'winerror', None)}


def history(bridge):
    return bridge._settings.get('source_reviews', {'records': {}, 'stacks': [], 'protected': []})


def _persist(bridge, value):
    previous = bridge._settings.get('source_reviews')
    bridge._settings['source_reviews'] = value
    try:
        bridge._persist()
    except BaseException:
        if previous is None:
            bridge._settings.pop('source_reviews', None)
        else:
            bridge._settings['source_reviews'] = previous
        raise


def snapshot(bridge, scan_id, internal=False):
    with bridge._settings_lock:
        current = runtime(bridge, scan_id)
        saved = history(bridge)
        records = saved['records']
        keys = current['keys']
        valid = set(groups(bridge, scan_id))
        reverse = {}
        for ident, key in keys.items():
            if ident in valid:
                reverse.setdefault(key, []).append(ident)
        edited = {i:value['rating'] for i,value in current['edited'].items() if value['key'] == keys.get(i)}
        eligible = {i for i in keys if i in edited or len(reverse.get(keys[i], [])) == 1}
        ratings = {ident: records.get(keys.get(ident), {}).get('rating', 0) if ident in eligible else 0 for ident in valid}
        ratings.update({ident: value for ident,value in edited.items() if ident in valid})
        stacks = []
        occupied = set()
        for stack in saved['stacks']:
            # Ratings are content facts; relations need an unambiguous member in this scan.
            if any(len(reverse.get(key, [])) > 1 for key in stack['member_ids']):
                continue
            ids = list(dict.fromkeys(i for key in stack['member_ids'] for i in reverse.get(key, [])))
            ids = [i for i in ids if i not in occupied]
            if len(ids) < 2:
                continue
            covers = reverse.get(stack['cover_id'], [])
            stacks.append({**stack, 'member_ids': ids, 'cover_id': next((i for i in covers if i in ids), ids[0])})
            occupied.update(ids)
        result = {'ratings': ratings, 'stacks': stacks, 'restore_task_id': current['restore_task_id'], 'errors': list(current['errors'])}
        if internal:
            result['explicit'] = [i for i, key in keys.items() if i in eligible and 'rating' in records.get(key, {})]
            result['keys'] = dict(keys)
        return result


def restore(bridge, scan_id, cancel=lambda: False, progress=lambda n,t,m: None):
    scanned = groups(bridge, scan_id)
    with bridge._settings_lock:
        saved = deepcopy(history(bridge))
    # Filenames only locate possible history. Every candidate is verified by full content.
    candidates = _candidates(scanned, saved)
    tickets = _begin_verification(bridge, scan_id, [group.id for group in candidates])
    discovered = {}
    errors = []
    for n, group in enumerate(candidates):
        if cancel():
            break
        try:
            key, _ = fingerprint(group, cancel)
        except Cancelled:
            break
        except (OSError, ValueError) as error:
            discovered[group.id] = None
            errors.append(_read_error(group, error))
        else:
            discovered[group.id] = key
        progress(n + 1, len(candidates), '恢复来源评分与候选组')
    with bridge._settings_lock:
        # Publish a complete set for uniqueness. A cancelled pass may revoke failed
        # reads but never grants partial successful restoration eligibility.
        observed = discovered if not cancel() else {i:None for i,key in discovered.items() if key is None}
        _publish_observations(bridge, scan_id, observed, tickets, errors)
    result = snapshot(bridge, scan_id)
    result['cancelled'] = cancel()
    return result


def ensure_restore(bridge, scan_id):
    with bridge._settings_lock:
        current = runtime(bridge, scan_id)
        if not current['started']:
            current['started'] = True
            saved = history(bridge)
            if saved['records']:
                current['restore_task_id'] = bridge._jobs.submit('恢复来源选片', lambda c,p: restore(bridge, scan_id, c,p))
        return snapshot(bridge, scan_id)


def _candidates(scanned, saved):
    if not saved['records']:
        return []
    names = {a['name'] for r in saved['records'].values() for a in r['assets']}
    sizes = {(a['kind'], a['size']) for r in saved['records'].values() for a in r['assets']}
    result = []
    for group in scanned.values():
        for asset in group.files:
            if asset.kind not in ('jpeg','raw'):
                continue
            path = Path(asset.path)
            if path.name.casefold() in names:
                result.append(group)
                break
            try:
                candidate = (asset.kind, path.stat().st_size) in sizes
            except OSError:
                candidate = False
            if candidate:
                result.append(group)
                break
    return result


def _verify(bridge, scan_id, ids):
    scanned = groups(bridge, scan_id)
    tickets = _begin_verification(bridge, scan_id, ids)
    verified = {}
    try:
        for ident in tickets:
            verified[ident] = fingerprint(scanned[ident])
    except (OSError, ValueError) as error:
        with bridge._settings_lock:
            _publish_observations(bridge, scan_id, {**{i:v[0] for i,v in verified.items()}, ident:None},
                                  tickets, [_read_error(scanned[ident], error)])
        raise
    with bridge._settings_lock:
        _publish_observations(bridge, scan_id, {i:v[0] for i,v in verified.items()}, tickets)
    return verified, tickets


def rate(bridge, photo_ids, rating, scan_id):
    culling.validate_rating(rating)
    verified, tickets = _verify(bridge, scan_id, photo_ids)
    with bridge._settings_lock:
        current = runtime(bridge, scan_id)
        _require_current(current, tickets)
        saved = deepcopy(history(bridge))
        for ident, (key, record) in verified.items():
            saved['records'][key] = {**saved['records'].get(key, {}), **record, 'rating': rating}
        _persist(bridge, saved)
        current['edited'].update({ident:{'key':item[0], 'rating':rating} for ident,item in verified.items()})
        return snapshot(bridge, scan_id)


def edit(bridge, action, photo_ids, stack_id, cover_id, scan_id):
    # Existing target members are verified too; a same-name replacement cannot edit old relations.
    current = snapshot(bridge, scan_id)
    target = next((s for s in current['stacks'] if s['id'] == stack_id), None)
    ids = list(photo_ids) + (target['member_ids'] if target else [])
    verified, tickets = _verify(bridge, scan_id, ids)
    if action == 'merge' and cover_id is not None and cover_id not in photo_ids:
        raise ValueError('封面须属于候选组')
    with bridge._settings_lock:
        _require_current(runtime(bridge, scan_id), tickets)
        saved = deepcopy(history(bridge))
        keys = dict(runtime(bridge, scan_id)['keys'])
        keys.update({i: item[0] for i,item in verified.items()})
        for key, record in verified.values():
            saved['records'][key] = {**saved['records'].get(key, {}), **record}
        stacks, protected = culling.edit(saved['stacks'], set(saved['protected']), set(saved['records']),
            action, [keys[i] for i in photo_ids], stack_id, keys.get(cover_id))
        saved.update(stacks=stacks, protected=sorted(protected))
        _persist(bridge, saved)
        return snapshot(bridge, scan_id)


def suggest(bridge, scan_id, cancel, progress):
    restore(bridge, scan_id, cancel, progress)
    with bridge._settings_lock:
        current = snapshot(bridge, scan_id)
        saved = history(bridge)
        protected_keys = set(saved['protected'])
        protected = {i for i,k in runtime(bridge, scan_id)['keys'].items() if k in protected_keys}
    proposed, errors, cancelled = culling.suggestions([asdict(g) for g in groups(bridge, scan_id).values()], protected, cancel, progress)
    if cancelled or cancel():
        return {**snapshot(bridge, scan_id), 'cancelled': True}
    # Hash only actual proposed members, never a whole card just to show an empty review state.
    verified = {}
    accepted = []
    tickets = _begin_verification(bridge, scan_id, [ident for stack in proposed for ident in stack['member_ids']])
    for stack in proposed:
        try:
            for ident in stack['member_ids']:
                if cancel():
                    return {**snapshot(bridge, scan_id), 'cancelled': True}
                verified[ident] = fingerprint(groups(bridge, scan_id)[ident], cancel)
        except Cancelled:
            return {**snapshot(bridge, scan_id), 'cancelled': True}
        except (OSError, ValueError) as error:
            failure = _read_error(groups(bridge, scan_id)[ident], error)
            errors.append(failure)
            with bridge._settings_lock:
                _publish_observations(bridge, scan_id, {ident:None}, tickets, [failure])
            continue
        accepted.append(stack)
    with bridge._settings_lock:
        current = runtime(bridge, scan_id)
        verified = {i:value for i,value in verified.items() if _is_current(current, i, tickets)}
        accepted = [stack for stack in accepted if all(i in verified for i in stack['member_ids'])]
        saved = deepcopy(history(bridge))
        # Re-read protections after work: manual corrections made meanwhile always win.
        protected_keys = set(saved['protected'])
        keys = {i:v[0] for i,v in verified.items()}
        for key, record in verified.values():
            saved['records'][key] = {**saved['records'].get(key, {}), **record}
        scope = set(runtime(bridge, scan_id)['keys'].values()) | set(keys.values())
        keep = [s for s in saved['stacks'] if s['manual'] or not scope.intersection(s['member_ids'])]
        occupied = {key for s in keep for key in s['member_ids']}
        for stack in accepted:
            members = list(dict.fromkeys(keys[i] for i in stack['member_ids']))
            if len(members) >= 2 and not set(members) & (protected_keys | occupied):
                keep.append({**stack, 'member_ids': members, 'cover_id': keys[stack['cover_id']]})
                occupied.update(members)
        saved['stacks'] = keep
        if not cancel():
            _persist(bridge, saved)
            _publish_observations(bridge, scan_id, keys, tickets)
            current['errors'].extend(error for error in errors if error.get('id') not in tickets)
    return {**snapshot(bridge, scan_id), 'cancelled': cancel()}
