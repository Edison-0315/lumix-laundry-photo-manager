"""Mutations on the existing edit queue, always bound to the displayed task."""
from pathlib import Path
from . import edit_tasks as tasks, edit_tracking
from .edit_tasks import _encode, _decode


def _active(lib, task_id):
    lib._ready()
    task = tasks._task_row(lib)
    if not task or task['id'] != task_id:
        raise ValueError('当前照片已变化，请重新查看队列')
    return task


def _queue(lib, key):
    task = _active(lib, key)
    row = tasks._queue_row(lib)
    ids = _decode(row['remaining_ids'], []) if row else []
    if not ids or ids[0] != task['photo_id']:
        raise ValueError('当前修图队列已变化')
    return task, row, ids


def pause(lib, key, value):
    with lib.lock:
        _active(lib, key)
        if not isinstance(value, bool):
            raise ValueError('暂停参数无效')
        with lib.catalog.connect() as db:
            db.execute('UPDATE edit_task SET paused=? WHERE id=?', (int(value),key))
        return tasks.current_edit_task(lib)


def pending_additions(lib, key, ids):
    with lib.lock:
        _, row, remaining = _queue(lib, key)
        if not isinstance(ids, list) or not ids or not all(isinstance(i,str) for i in ids):
            raise ValueError('请选择照片')
        known = set(remaining + _decode(row['completed_ids'], []))
        additions = [i for i in dict.fromkeys(ids) if i not in known]
        activities = {}
        existing = _decode(row['export_dirs'], {})
        for ident in additions:
            photo = lib.catalog.photo(ident)
            aid = photo['activity_id']
            if aid not in activities:
                activities[aid] = existing.get(aid) or tasks.get_export_directory(lib,aid)['path']
        return additions, activities


def enqueue(lib, key, ids, position, directories):
    with lib.lock:
        _, row, remaining = _queue(lib,key)
        if position not in ('next','tail'):
            raise ValueError('加入位置无效')
        additions, activities = pending_additions(lib,key,ids)
        if not additions:
            raise ValueError('所选照片都在队列中或已完成')
        lookup = _decode(row['export_dirs'], {})
        for aid, previous in activities.items():
            directory = previous or directories.get(aid)
            if not directory:
                raise ValueError('请选择导出目录')
            lookup[aid] = str(tasks._validate_export_dir(lib,directory))
        index = 1 if position == 'next' else len(remaining)
        remaining[index:index] = additions
        with lib.catalog.connect() as db:
            db.execute('UPDATE edit_queue SET remaining_ids=?,export_dirs=? WHERE id=?',
                       (_encode(remaining),_encode(lookup),row['id']))
            db.executemany('DELETE FROM edit_skips WHERE queue_id=? AND photo_id=?',
                           [(row['id'],i) for i in additions])
            db.executemany('INSERT INTO activity_edit_directories VALUES(?,?) ON CONFLICT(activity_id) DO UPDATE SET path=excluded.path',
                           [(aid,lookup[aid]) for aid in activities])
        return tasks.current_edit_task(lib)


def _replace(lib, row, ids):
    with lib.catalog.connect() as db:
        db.execute('UPDATE edit_queue SET remaining_ids=? WHERE id=?', (_encode(ids),row['id']))
    return tasks.current_edit_task(lib)


def arrange(lib, key, waiting):
    with lib.lock:
        _, row, ids = _queue(lib,key)
        if not isinstance(waiting,list) or sorted(waiting) != sorted(ids[1:]):
            raise ValueError('等待队列已变化，请重试')
        return _replace(lib,row,[ids[0],*waiting])


def remove(lib, key, ident):
    with lib.lock:
        _, row, ids = _queue(lib,key)
        if ident not in ids[1:]:
            raise ValueError('只能移出等待中的照片')
        ids.remove(ident)
        return _replace(lib,row,ids)


def skip(lib, key):
    with lib.lock:
        task, row, ids = _queue(lib,key)
        if task['paused'] or task['state'].startswith('needs_'):
            raise ValueError('请先恢复队列或处理待确认文件')
        lib.sync_sidecars(ids[0])
        photo = lib.catalog.photo(ids[0])
        # Never race a PSD still being written between watcher ticks.
        seen = _decode(task['seen_files'], [])
        if task['open_state']=='opened' and Path(task['export_dir']).is_dir():
            for path, _ in tasks._stable_files(task, {}):
                if path.suffix.lower() not in tasks.WORK_SUFFIXES or tasks._receipt(path) in seen:
                    continue
                owners = tasks._matching_owners(tasks._queue_names(lib),path)
                if not owners or ids[0] in owners:
                    raise ValueError('工程正在保存，请等收取或确认后再跳过')
        retain = edit_tracking.retain_edited(lib,photo,_decode(task['edit_baseline'],{}))
        sql = [('DELETE FROM edit_task WHERE id=?',(key,))]
        if ids[1:]:
            sql += [('INSERT INTO edit_skips VALUES(?,?,?)',(row['id'],ids[0],photo['stem'])),
                    ('UPDATE edit_queue SET remaining_ids=? WHERE id=?',(_encode(ids[1:]),row['id']))]
        else:
            sql.append(('DELETE FROM edit_queue WHERE id=?',(row['id'],)))
        if retain:
            lib.journal.execute('edit_skip', [], sql, {'photo_id': ids[0]})
        else:
            lib._move(photo,edited=False,extra_sql=sql)
        return tasks.current_edit_task(lib) or {
            'state':'skipped','photo_id':ids[0],'return_context':_decode(task['return_context'],{})}


def project(lib, key, selected):
    with lib.lock:
        task = _active(lib,key)
        if task['paused'] or task['state'] != 'needs_work_confirmation':
            raise ValueError('请重新核对当前工程')
        candidates = _decode(task['work_candidates'],[])
        if selected is not None:
            path = tasks._inside(task['export_dir'],selected)
            receipt = next((item for item in candidates if item['path']==str(path)),None)
            if not receipt or path.suffix.lower() not in tasks.WORK_SUFFIXES:
                raise ValueError('请选择本次显示的工程')
            if not path.is_file() or tasks._receipt(path) != receipt:
                _clear_candidates(lib,key,[])
                raise ValueError('工程文件已变化，请等待重新核对')
            owners = tasks._matching_owners(tasks._queue_names(lib),path)
            if owners and task['photo_id'] not in owners:
                raise ValueError('该工程对应其他照片，请忽略')
            lib.collect_work_file(task['photo_id'],path)
            candidates = [receipt]
        return _clear_candidates(lib,key,candidates)


def _clear_candidates(lib,key,receipts):
    task = _active(lib,key)
    seen = _decode(task['seen_files'],[]) + receipts
    with lib.catalog.connect() as db:
        db.execute("UPDATE edit_task SET work_candidates='[]',state='watching',seen_files=?,error=NULL WHERE id=?",
                   (_encode(seen),key))
    return tasks.current_edit_task(lib)
