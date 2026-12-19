"""Manual checks, journaled recovery and portable library snapshots."""
from contextlib import closing
from datetime import datetime
from pathlib import Path
import json
import os
import shutil
import sqlite3
import tempfile

from ..cleanup import checked_path
from ..fileops import digest

TABLES = ('assets', 'detached_exports', 'detached_export_trash')


def _inventory(db):
    return [(table, *row) for table in TABLES
            for row in db.execute(f'SELECT id,path,sha256 FROM {table} ORDER BY id')]


def _managed(root, value):
    path = checked_path(root, value)
    parts = path.relative_to(root).parts
    if not parts or any(':' in part for part in parts):
        raise ValueError('无效文件路径')
    if parts[0].casefold() == '.片集' and parts[1:2] not in (('回收站',), ('取消关联保留',)):
        raise ValueError('不能读写管理文件')
    return path


def check(lib, deep):
    issues = []
    with lib.lock, lib.journal.access.read(), lib.catalog.connect() as db:
        lib._ready()
        rows = _inventory(db)
        for _, _, value, sha in rows:
            try:
                path = _managed(lib.root, value)
                if not path.is_file():
                    reason = '文件缺失'
                elif deep and digest(path) != sha:
                    reason = '内容有变化'
                else:
                    continue
            except (OSError, ValueError) as exc:
                reason = str(exc)
            issues.append(f'{reason} · {value}')
        if deep:
            issues.extend(r[0] for r in db.execute('PRAGMA quick_check') if r[0] != 'ok')
    return dict(count=len(rows), issues=issues)


def locate(lib, folder):
    folder = Path(folder).resolve(strict=True)
    with lib.lock, lib.catalog.connect() as db:
        lib._ready()
        missing = [(path, sha) for _, _, path, sha in _inventory(db)
                   if not _managed(lib.root, path).exists()]
    needed = {sha for _, sha in missing}
    found, errors = {}, []
    if needed:
        for parent, dirs, names in os.walk(folder, onerror=lambda e: errors.append(str(e))):
            dirs[:] = [d for d in dirs if d != '.片集' and not (Path(parent)/d).is_junction()
                       and not (Path(parent)/d).is_symlink()]
            for name in names:
                path = Path(parent)/name
                try:
                    if path.is_symlink() or not path.is_file():
                        continue
                    sha = digest(path)
                    if sha in needed:
                        found[sha] = str(path)
                        needed.remove(sha)
                except OSError as exc:
                    errors.append(str(exc))
                if not needed:
                    break
            if not needed:
                break
    return dict(folder=str(folder), errors=errors, missing=len(missing),
                matches=[dict(src=found[s], dst=p, sha256=s, move=False)
                         for p, s in missing if s in found])


def _idle(db):
    for table in ('edit_task','edit_queue','purges'):
        if db.execute(f'SELECT 1 FROM {table} LIMIT 1').fetchone():
            raise ValueError('请先完成修图队列或回收站操作')


def recover(lib, plan):
    with lib.lock:
        lib._ready()
        with lib.catalog.connect() as db:
            _idle(db)
            known = {(p,s) for _,_,p,s in _inventory(db)}
        for item in plan['matches']:
            checked_path(plan['folder'], item['src'])
            if ((item['dst'], item['sha256']) not in known or
                    _managed(lib.root, item['dst']).exists()):
                raise ValueError('照片库已变化，请重新查找')
        if plan['matches']:
            lib.journal.execute('recover_missing', plan['matches'], [])
        return len(plan['matches'])


def _parent(lib, parent, blocked):
    root = Path(parent).resolve(strict=True)
    if (not root.is_dir() or any(root.is_relative_to(Path(p).resolve()) for p in [lib.root,*blocked])
            or any((p/'.片集'/'catalog.sqlite3').is_file() for p in [root,*root.parents])):
        raise ValueError('请选择照片库和选片来源之外的目录')
    return root


def _target(parent, label):
    stem = label + datetime.now().strftime('-%Y%m%d-%H%M%S')
    for index in range(10000):
        path = parent/(stem if not index else f'{stem}-{index}')
        if not path.exists() and not path.is_symlink():
            return path
    raise ValueError('请选择其他目录')


def _copy(source, target, sha):
    target.parent.mkdir(parents=True, exist_ok=True)
    with source.open('rb') as src, target.open('xb') as dst:
        shutil.copyfileobj(src, dst, 1024*1024)
    if digest(target) != sha:
        raise ValueError(f'内容校验失败 · {source}')
    shutil.copystat(source, target)


def _validate(db):
    if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
        raise ValueError('数据库校验失败')
    _idle(db)
    if db.execute("SELECT 1 FROM operations WHERE phase!='committed'").fetchone():
        raise ValueError('库内存在未完成的文件操作')


def backup(lib, parent, full, blocked=()):
    parent = _parent(lib, parent, blocked)
    target = _target(parent, '完整备份' if full else '管理数据备份')
    with lib.lock, lib.journal.access.read(), tempfile.TemporaryDirectory(dir=parent) as tmp:
        lib._ready()
        stage = Path(tmp)/'snapshot'
        stage.mkdir()
        data = stage/'catalog.sqlite3'
        with closing(sqlite3.connect(data)) as db:
            with lib.catalog.connect() as source:
                _idle(source)
                source.backup(db)
            db.execute('PRAGMA journal_mode=DELETE')
            _validate(db)
            rows = _inventory(db)
        hashes = []
        if full:
            (stage/'files').mkdir()
        for index, (_, _, value, stored) in enumerate(rows):
            path = _managed(lib.root, value)
            sha = digest(path) if full or path.exists() else stored
            if full:
                _copy(path, stage/'files'/str(index), sha)
            hashes.append(sha)
        manifest = dict(format='lumix-1', root=str(lib.root), full=full,
                        database=digest(data), hashes=hashes)
        (stage/'backup.json').write_text(json.dumps(manifest,ensure_ascii=False),encoding='utf8')
        stage.rename(target)
    return str(target)


def _rebase(db, old, target):
    def convert(value):
        relative = Path(value).relative_to(old)
        if '..' in relative.parts or relative.is_absolute():
            raise ValueError('无效的备份路径')
        return str(_managed(target, target/relative))

    for table, ident, value, _ in _inventory(db):
        db.execute(f'UPDATE {table} SET path=? WHERE id=?', (convert(value),ident))
    for ident,value in db.execute('SELECT id,original_path FROM detached_export_trash').fetchall():
        db.execute('UPDATE detached_export_trash SET original_path=? WHERE id=?',(convert(value),ident))
    for ident,payload in db.execute('SELECT photo_id,payload FROM trashed_photos').fetchall():
        entries = json.loads(payload)
        for item in entries:
            item['original'] = convert(item['original'])
        db.execute('UPDATE trashed_photos SET payload=? WHERE photo_id=?',(json.dumps(entries),ident))
    # A restored library must never replay file actions or watch exports in its predecessor.
    for table in ('operations','activity_edit_directories'):
        db.execute(f'DELETE FROM {table}')


def restore(lib, folder, parent, blocked=()):
    folder = Path(folder).resolve(strict=True)
    parent = _parent(lib, parent, [*blocked,folder])
    target = _target(parent, '恢复的照片库')
    manifest = json.loads(checked_path(folder,folder/'backup.json').read_text(encoding='utf8'))
    if not isinstance(manifest,dict) or manifest.get('format') != 'lumix-1':
        raise ValueError('请选择有效的洗衣机管理器备份')
    old = Path(manifest['root'])
    if not old.is_absolute() or not isinstance(manifest.get('full'), bool):
        raise ValueError('备份信息不完整')
    with lib.lock, lib.journal.access.read(), tempfile.TemporaryDirectory(dir=parent) as tmp:
        lib._ready()
        stage = Path(tmp)/'library'
        data = stage/'.片集'/'catalog.sqlite3'
        _copy(checked_path(folder,folder/'catalog.sqlite3'), data, manifest['database'])
        existing = {}
        if not manifest['full']:
            with lib.catalog.connect() as current:
                for _,_,value,_ in _inventory(current):
                    path = _managed(lib.root, value)
                    if path.is_file():
                        existing[digest(path)] = path
        with closing(sqlite3.connect(data)) as db:
            db.execute('PRAGMA trusted_schema=OFF')
            _validate(db)
            rows = _inventory(db)
            if len(rows) != len(manifest['hashes']):
                raise ValueError('备份文件清单不完整')
            _rebase(db, old, target)
            for index, (_,_,value,_) in enumerate(rows):
                sha = manifest['hashes'][index]
                source = (checked_path(folder,folder/'files'/str(index)) if manifest['full']
                          else existing.get(sha))
                if not source or not source.is_file():
                    raise ValueError(f'缺少匹配的照片或工程 · {value}')
                _copy(source, _managed(stage,stage/Path(value).relative_to(old)), sha)
            db.commit()
            _validate(db)
        stage.rename(target)
    return str(target)
