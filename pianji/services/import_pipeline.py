"""Copy first, then classify just the committed photos in the same local task."""

from .imports import import_groups
from ..faces import classify_activity


def import_and_classify(library, groups, activity, formats, engine_factory,
                        cancel=lambda: False, progress=lambda n, t, m: None,
                        review_state=None):
    report = import_groups(library, groups, activity, formats, cancel, progress, review_state)
    ids = list(dict.fromkeys(report['imported'] + report['updated']))
    if cancel() or report['cancelled']:
        report['cancelled'] = True
        return report
    if not ids:
        return report
    progress(0, len(ids), '准备自动识别人脸')
    try:
        result = classify_activity(library, report['activity_id'], engine_factory(), cancel, progress, photo_ids=ids)
        report['classification'] = result
        report['cancelled'] = result['cancelled']
        report['errors'].extend({**entry, 'operation': '自动人物分类'} for entry in result['errors'])
    except Exception as error:
        # Import journal entries have committed. Recognition failure must never
        # turn a successful copy into a lost result or roll external files back.
        report['errors'].append({'operation': '自动人物分类', 'message': str(error)})
    return report
