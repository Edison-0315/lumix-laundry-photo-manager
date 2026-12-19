"""Rating and conservative stack operations using the existing Library context."""
from datetime import datetime
from io import BytesIO
from PIL import Image, ImageChops, ImageStat, ImageOps
from ..domain import uid
from .. import catalog_review


def validate_rating(value):
    if type(value) is not int or not 0 <= value <= 5:
        raise ValueError('评分须为 0 到 5 的整数')
    return value


def state(library):
    with library.lock:
        library._ready()
        return catalog_review.read(library.catalog)


def rate(library, photo_ids, rating):
    validate_rating(rating)
    with library.lock:
        library._ready()
        ids = list(dict.fromkeys(photo_ids))
        valid = set(catalog_review.read(library.catalog)['ratings'])
        if any(i not in valid for i in ids):
            raise ValueError('照片不存在或已移入回收站')
        with library.catalog.connect() as db:
            db.executemany('INSERT OR REPLACE INTO photo_reviews VALUES(?,?)', [(i, rating) for i in ids])
        return catalog_review.read(library.catalog)


def edit(stacks, protected, valid, action, photo_ids, stack_id=None, cover_id=None):
    """Pure relation edit shared by library and source; protected includes deliberate removals."""
    ids = list(dict.fromkeys(photo_ids))
    if any(i not in valid for i in ids):
        raise ValueError('照片不存在或已移入回收站')
    stacks = [{**s, 'member_ids': list(s['member_ids'])} for s in stacks]
    target = next((s for s in stacks if s['id'] == stack_id), None)
    if action == 'merge':
        if len(ids) < 2:
            raise ValueError('候选组至少需要两张照片')
        if cover_id is not None and cover_id not in ids:
            raise ValueError('封面须属于候选组')
        for stack in stacks:
            if set(ids) & set(stack['member_ids']):
                protected.update(stack['member_ids'])
                stack['manual'] = True
                stack['member_ids'] = [i for i in stack['member_ids'] if i not in ids]
        stacks.append({'id': uid(), 'member_ids': ids, 'cover_id': cover_id or ids[0], 'manual': True})
        protected.update(ids)
    elif action in ('remove', 'dissolve', 'cover'):
        if target is None:
            raise ValueError('候选组不存在')
        protected.update(target['member_ids'])
        target['manual'] = True
        if action == 'cover':
            if cover_id not in target['member_ids']:
                raise ValueError('封面须属于候选组')
            target['cover_id'] = cover_id
        elif action == 'dissolve':
            target['member_ids'] = []
        else:
            if any(i not in target['member_ids'] for i in ids):
                raise ValueError('移出的照片须属于候选组')
            target['member_ids'] = [i for i in target['member_ids'] if i not in ids]
    else:
        raise ValueError('未知候选组操作')
    result = []
    for stack in stacks:
        if len(stack['member_ids']) >= 2:
            if stack['cover_id'] not in stack['member_ids']:
                stack['cover_id'] = stack['member_ids'][0]
            result.append(stack)
    return result, protected


def edit_library(library, action, photo_ids, stack_id=None, cover_id=None):
    with library.lock:
        library._ready()
        current = catalog_review.read(library.catalog)
        protected = {r['photo_id'] for r in library.catalog.rows('SELECT * FROM review_protected')}
        stacks, protected = edit(current['stacks'], protected, set(current['ratings']), action,
                                 photo_ids, stack_id, cover_id)
        with library.catalog.connect() as db:
            for stack in current['stacks']:
                if stack['id'] == stack_id or (action == 'merge' and set(photo_ids).intersection(stack['member_ids'])):
                    db.execute('DELETE FROM review_stack_imports WHERE stack_id=?', (stack['id'],))
            catalog_review.write_stacks(db, stacks, protected)
        return catalog_review.read(library.catalog)


def _thumbnail(row):
    files = row.get('files', row.get('assets', []))
    asset = next((a for a in files if a['kind'] == 'jpeg'), None)
    def small(im):
        im.draft('RGB', (64, 64))
        return ImageOps.exif_transpose(im).convert('RGB').resize((32, 32))
    if asset:
        with Image.open(asset['path']) as im:
            return small(im)
    asset = next((a for a in files if a['kind'] == 'raw'), None)
    if asset:
        import rawpy
        with open(asset['path'], 'rb') as stream, rawpy.imread(stream) as raw:
            try:
                thumb = raw.extract_thumb()
            except (rawpy.LibRawNoThumbnailError, rawpy.LibRawUnsupportedThumbnailError):
                return None
            # Suggesting groups must never trigger full RAW postprocess/demosaic.
            if thumb.format == rawpy.ThumbFormat.JPEG:
                with Image.open(BytesIO(thumb.data)) as im:
                    return small(im)
            with Image.fromarray(thumb.data) as im:
                return small(im)
    return None


def suggestions(rows, protected, cancel=lambda: False, progress=lambda n,t,m: None):
    """No unknown capture times, no cross-camera groups, no transitive burst chains."""
    candidates = []
    errors = []
    for n, row in enumerate(rows):
        if cancel():
            return [], errors, True
        if row['id'] in protected or not row.get('captured_at'):
            continue
        try:
            time = datetime.fromisoformat(row['captured_at']).timestamp()
            thumb = _thumbnail(row)
            if thumb is not None:
                candidates.append((time, row, thumb))
        except Exception as error:
            errors.append({'id': row['id'], 'path': next((a['path'] for a in row.get('files', row.get('assets', [])) if a['kind'] in ('jpeg','raw')), ''),
                           'message': str(error), 'errno': getattr(error, 'errno', None), 'winerror': getattr(error, 'winerror', None)})
        progress(n + 1, len(rows), '比较连拍候选')
    candidates.sort(key=lambda item: item[0])
    groups, current = [], []
    for item in candidates:
        if cancel():
            return [], errors, True
        if current:
            first, previous = current[0], current[-1]
            same_scope = (item[1].get('activity_id'), item[1].get('source_dir'), item[1].get('camera_id')) == (first[1].get('activity_id'), first[1].get('source_dir'), first[1].get('camera_id'))
            similar = max(ImageStat.Stat(ImageChops.difference(first[2], item[2])).mean) <= 12
            if not (same_scope and item[0] - first[0] <= 2.0 and item[0] - previous[0] <= 1.25 and similar):
                if len(current) >= 2:
                    groups.append(current)
                current = []
        current.append(item)
    if len(current) >= 2:
        groups.append(current)
    return [{'id': uid(), 'member_ids': [i[1]['id'] for i in g], 'cover_id': g[0][1]['id'], 'manual': False} for g in groups], errors, False


def suggest_library(library, activity_id=None, cancel=lambda: False, progress=lambda n,t,m: None):
    with library.lock:
        library._ready()
        rows = library.catalog.photos(activity_id)
        cameras = {r['photo_id']: r['camera_id'] for r in library.catalog.rows('SELECT * FROM photo_capture')}
        for row in rows:
            row['camera_id'] = cameras.get(row['id'])
        protected = {r['photo_id'] for r in library.catalog.rows('SELECT * FROM review_protected')}
        proposed, errors, cancelled = suggestions(rows, protected, cancel, progress)
        current = catalog_review.read(library.catalog)
        if not cancelled and not cancel():
            scope = {p['id'] for p in rows}
            keep = [s for s in current['stacks'] if s['manual'] or not set(s['member_ids']) & scope]
            with library.catalog.connect() as db:
                catalog_review.write_stacks(db, keep + proposed, protected)
        result = catalog_review.read(library.catalog)
        result.update(errors=errors, cancelled=cancelled or cancel())
        return result
