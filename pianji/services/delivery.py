"""Read-only delivery snapshots and catalog-local album rules."""
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import zipfile
from contextlib import nullcontext
from ..catalog_export_versions import attach_photos
from ..domain import uid
from ..paths import inside, safe_name


def note(lib, ident, role, memo):
    with lib.lock, lib.catalog.connect() as db:
        if not db.execute("SELECT 1 FROM people WHERE id=?", (ident,)).fetchone():
            raise ValueError("人物已变化")
        if len(role)>80 or len(memo)>500:
            raise ValueError("角色限 80 字，备注限 500 字")
        db.execute("INSERT OR REPLACE INTO person_notes VALUES(?,?,?)",(ident,role.strip(),memo.strip()))


def albums(lib):
    return [dict(row,rules=json.loads(row['rules'])) for row in
            lib.catalog.rows('SELECT * FROM smart_albums ORDER BY rowid')]


def album(lib, action, name, rules=None, key=None):
    with lib.lock, lib.catalog.connect() as db:
        name=name.strip()
        if action!='delete' and not 0<len(name)<=80:
            raise ValueError('相册名称需为 1 至 80 字')
        if action=='save':
            fields={'libraryScope','activity','person','identityId','stage','date','format','ratingFilter','stackMode'}
            if not isinstance(rules,dict) or set(rules)-fields or any(
                    v is not None and (not isinstance(v,str) or len(v)>200) for v in rules.values()):
                raise ValueError('筛选条件无效')
            db.execute('INSERT INTO smart_albums VALUES(?,?,?)',(uid(),name,json.dumps(rules)))
        elif action=='rename':
            db.execute('UPDATE smart_albums SET name=? WHERE id=?',(name,key))
        elif action=='delete':
            db.execute('DELETE FROM smart_albums WHERE id=?',(key,))
        else:
            raise ValueError('相册操作无效')


def _photos(catalog, ids):
    """Read only requested live groups, batching SQLite parameters."""
    photos = {}
    for offset in range(0,len(ids),400):
        batch=ids[offset:offset+400]
        marks=','.join('?' for _ in batch)
        for row in catalog.rows(f"""SELECT id,stem,primary_export_id FROM photos
                WHERE id IN ({marks}) AND id NOT IN (SELECT photo_id FROM trashed_photos)""",batch):
            photos[row['id']]=dict(row,assets=[])
        for asset in catalog.rows(f"""SELECT photo_id,id,kind,path FROM assets
                WHERE photo_id IN ({marks}) AND kind IN ('jpeg','export') ORDER BY rowid""",batch):
            if asset['photo_id'] in photos:
                photos[asset['photo_id']]['assets'].append(asset)
    if len(photos)!=len(ids):
        raise ValueError('部分照片已移除，请重新选择')
    return attach_photos(catalog,[photos[key] for key in ids])


def plan(lib, ids, originals):
    if not isinstance(ids,list) or not ids:
        raise ValueError('没有可以导出的照片')
    files, missing, used = [], [], set()
    with lib.lock:
        lib._ready()
        for p in _photos(lib.catalog,list(dict.fromkeys(ids))):
            stem=p['stem']
            safe_name(stem)
            # Reserve the same base across both directories, even if one asset is absent.
            base=stem
            index=1
            while base.casefold() in used:
                index+=1
                base=f'{stem} ({index})'
            used.add(base.casefold())
            final=p['primary_export_id'] or p['latest_export_id']
            kinds=['export','jpeg'] if originals else ['export']
            for kind in kinds:
                group='成片' if kind=='export' else '原片 JPEG'
                asset=next((a for a in p['assets'] if a['kind']==kind and
                            (kind!='export' or a['id']==final)),None)
                path=Path(asset['path']) if asset else None
                allowed=('.jpg','.jpeg','.png','.webp','.tif','.tiff') if kind=='export' else ('.jpg','.jpeg')
                if not path or path.is_symlink() or path.suffix.lower() not in allowed or not inside(lib.root,path).is_file():
                    missing.append(stem+' · 缺少'+group)
                    continue
                stat=path.stat()
                target=f'{group}/{base}{path.suffix.lower()}'
                files.append((path,target,stat.st_size,stat.st_mtime_ns))
    token=hashlib.sha256(repr((files,missing)).encode()).hexdigest()
    return dict(files=files,missing=missing,token=token)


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
        raise ValueError(f'目标磁盘可用空间不足（约需 {need_mb:.1f} MB，当前可用 {free_mb:.1f} MB），请更换文件夹或清理空间')


def write(lib, snapshot, destination, archive, sources, cancel=lambda: False, progress=lambda n, t, m: None, publish=lambda: None):
    root=Path(destination).resolve(strict=True)
    if any(root.is_relative_to(Path(p).resolve()) for p in [lib.root,*sources]):
        raise ValueError('请选择照片库和选片来源以外的文件夹')
    if not snapshot['files']:
        raise ValueError('没有可导出的文件')
    needed=sum(size for _,_,size,_ in snapshot['files'])
    _check_space(root, needed)
    with lib.journal.access.read(), tempfile.TemporaryDirectory(dir=root,prefix='.lumix-') as tmp:
        lib._ready()
        output=Path(tmp)/'返图'
        if not archive:
            output.mkdir()
        total=max(1,len(snapshot['files']))
        with zipfile.ZipFile(output,'x') if archive else nullcontext() as z:
            for idx,(path,name,size,modified) in enumerate(snapshot['files'],1):
                if cancel():
                    raise InterruptedError('已取消返图导出')
                inside(lib.root,path)
                if path.is_symlink():
                    raise ValueError('不能导出链接文件')
                if archive:
                    z.write(path,name)
                else:
                    dst=inside(output,output/name)
                    dst.parent.mkdir(exist_ok=True)
                    with path.open('rb') as src, dst.open('xb') as dest:
                        shutil.copyfileobj(src,dest,1024*1024)
                stat=path.stat()
                if (stat.st_size,stat.st_mtime_ns)!=(size,modified):
                    raise ValueError('文件已更新，请重新预览')
                progress(idx,total,'正在导出返图')
        if cancel():
            raise InterruptedError('已取消返图导出')
        for n in range(1,100001):
            target=root/('返图'+('' if n==1 else f' ({n})')+('.zip' if archive else ''))
            if not target.exists() and not target.is_symlink():
                if cancel():
                    raise InterruptedError('已取消返图导出')
                publish()
                output.rename(target)
                return str(target)
        raise ValueError('请更换输出文件夹')
