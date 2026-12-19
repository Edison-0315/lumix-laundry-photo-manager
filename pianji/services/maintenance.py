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
from ..fileops import digest, identity
from ..domain import uid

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
            from .purge_metadata import audit
            issues.extend(audit(db))
            issues.extend(_receipt_issues(lib, db, rows))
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


def _check_space(dest, needed_bytes):
    try:
        free = shutil.disk_usage(dest).free
    except OSError:
        return
    margin = min(needed_bytes // 20, 64 * 1024 * 1024) + 8 * 1024 * 1024
    required = needed_bytes + margin
    if free < required:
        need_mb = required / (1024 * 1024)
        free_mb = free / (1024 * 1024)
        raise ValueError(f'目标磁盘可用空间不足（约需 {need_mb:.1f} MB，当前可用 {free_mb:.1f} MB），请更换目录或清理空间')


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


def backup(lib, parent, full, blocked=(), cancel=lambda: False, progress=lambda n, t, m: None, meta_out=None, publish=lambda: None):
    parent = _parent(lib, parent, blocked)
    target = _target(parent, '完整备份' if full else '管理数据备份')
    with lib.lock, lib.journal.access.read(), tempfile.TemporaryDirectory(dir=parent) as tmp:
        lib._ready()
        stage = Path(tmp)/'snapshot'
        stage.mkdir()
        data = stage/'catalog.sqlite3'
        _check_space(parent, (lib.catalog.meta/'catalog.sqlite3').stat().st_size)
        with closing(sqlite3.connect(data)) as db:
            with lib.catalog.connect() as source:
                _idle(source)
                source.backup(db)
            db.execute('PRAGMA journal_mode=DELETE')
            _validate(db)
            rows = _inventory(db)
        needed = data.stat().st_size if data.is_file() else 0
        if full:
            for _, _, value, _ in rows:
                if cancel():
                    raise InterruptedError('已取消备份')
                p = _managed(lib.root, value)
                if p.is_file():
                    needed += p.stat().st_size
        _check_space(parent, needed)
        hashes = []
        changed = 0
        total = max(1, len(rows))
        if full:
            (stage/'files').mkdir()
        for index, (_, _, value, stored) in enumerate(rows):
            if cancel():
                raise InterruptedError('已取消备份')
            path = _managed(lib.root, value)
            exists = path.exists()
            sha = digest(path) if full or exists else stored
            if exists and sha != stored:
                changed += 1
            if full:
                _copy(path, stage/'files'/str(index), sha)
            hashes.append(sha)
            progress(index + 1, total, '正在备份照片库')
        if cancel():
            raise InterruptedError('已取消备份')
        manifest = dict(format='lumix-1', root=str(lib.root), full=full,
                        database=digest(data), hashes=hashes, changed=changed)
        (stage/'backup.json').write_text(json.dumps(manifest,ensure_ascii=False),encoding='utf8')
        if cancel():
            raise InterruptedError('已取消备份')
        publish()
        stage.rename(target)
        if isinstance(meta_out, dict):
            meta_out.update(path=str(target), count=len(rows), changed=changed, bytes=needed)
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


def _trash_keys(db):
    keys = {}
    for table in ('assets','detached_exports'):
        for asset, photo in db.execute(f'''SELECT a.id,a.photo_id FROM {table} a
                  JOIN trashed_photos t ON t.photo_id=a.photo_id'''):
            keys[table,asset] = ('trash','photo_id',photo,photo)
    for (asset,) in db.execute('SELECT id FROM detached_export_trash'):
        keys['detached_export_trash',asset] = ('trash_export','trash_id','export:'+asset,'export-'+asset)
    return keys


def _receipt_issues(lib, db, rows):
    keys = _trash_keys(db)
    receipts = {}
    for kind, payload in db.execute("""SELECT kind,payload FROM operations
            WHERE kind IN ('trash','trash_export','snapshot_trash','snapshot_trash_export')
            AND phase='committed' AND error IS NULL ORDER BY rowid DESC"""):
        entry = json.loads(payload)
        field = 'trash_id' if kind.endswith('export') else 'photo_id'
        receipts.setdefault((field,entry.get(field)), {
            str(Path(c['dst'])).casefold() for c in entry['changes'] if c['move']
        })
    for table, asset, path, _ in rows:
        key = keys.get((table,asset))
        if not key:
            continue
        kind, field, ident, folder = key
        if not Path(path).is_relative_to(lib.catalog.meta/'回收站'/folder):
            continue
        if str(Path(path)).casefold() not in receipts.get((field,ident),set()):
            yield f'缺少回收站归属凭证，保留文件 · {path}'


def restore(lib, folder, parent, blocked=(), cancel=lambda: False, progress=lambda n, t, m: None, publish=lambda: None):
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
        database = checked_path(folder,folder/'catalog.sqlite3')
        _check_space(parent, database.stat().st_size)
        _copy(database, data, manifest['database'])
        existing = {}
        if not manifest['full']:
            with lib.catalog.connect() as current:
                inventory = _inventory(current)
                for n,(_,_,value,_) in enumerate(inventory,1):
                    if cancel():
                        raise InterruptedError('已取消恢复')
                    path = _managed(lib.root, value)
                    if path.is_file():
                        existing[digest(path)] = path
                    progress(n,len(inventory),'正在核对当前库文件')
        with closing(sqlite3.connect(data)) as db:
            db.execute('PRAGMA trusted_schema=OFF')
            _validate(db)
            rows = _inventory(db)
            if len(rows) != len(manifest['hashes']):
                raise ValueError('备份文件清单不完整')
            needed = data.stat().st_size if data.is_file() else 0
            sources = []
            for index, (_, _, value, _) in enumerate(rows):
                if cancel():
                    raise InterruptedError('已取消恢复')
                sha = manifest['hashes'][index]
                source = (checked_path(folder, folder/'files'/str(index)) if manifest['full']
                          else existing.get(sha))
                if not source or not source.is_file():
                    raise ValueError(f'缺少匹配的照片或工程 · {value}')
                needed += source.stat().st_size
                sources.append(source)
            _check_space(parent, needed)
            _rebase(db, old, target)
            keys = _trash_keys(db)
            receipts = {}
            total = max(1, len(rows))
            for index, (table,asset,value,stored) in enumerate(rows):
                if cancel():
                    raise InterruptedError('已取消恢复')
                sha = manifest['hashes'][index]
                source = sources[index]
                relative = Path(value).relative_to(old)
                copied = _managed(stage,stage/relative)
                _copy(source, copied, sha)
                progress(index + 1, total, '正在恢复照片库')
                key = keys.get((table,asset))
                if key and relative.is_relative_to(Path('.片集')/'回收站'/key[3]) and sha == stored:
                    # Only this verified copy has a new ownership proof. Its identity
                    # survives publishing by rename on the same volume.
                    receipts.setdefault(key,[]).append(dict(dst=str(target/relative), move=True,
                                                           identity=identity(copied), sha256=sha))
            for (kind,field,ident,_), changes in receipts.items():
                payload = json.dumps({field:ident, 'changes':changes})
                db.execute("INSERT INTO operations VALUES(?,?,'committed',?,NULL)",
                           (uid(),'snapshot_'+kind,payload))
            db.commit()
            _validate(db)
        if cancel():
            raise InterruptedError('已取消恢复')
        publish()
        stage.rename(target)
    return str(target)
