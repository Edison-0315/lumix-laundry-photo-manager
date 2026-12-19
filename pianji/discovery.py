from pathlib import Path
from datetime import datetime
import hashlib
import os
import logging
from PIL import Image
from .domain import FileAsset,PhotoGroup

KINDS={'.jpg':'jpeg','.jpeg':'jpeg','.rw2':'raw','.dng':'raw','.cr2':'raw','.cr3':'raw','.nef':'raw','.arw':'raw','.raf':'raw','.orf':'raw','.xmp':'xmp'}

def scan_source(root,cancel=lambda:False,progress=lambda n,t,m:None,errors=None,formats='both'):
    if formats not in ('both','jpeg','raw'):raise ValueError('未知读取格式')
    errors=errors if errors is not None else []
    def report(path,operation,error):
        item={'path':str(path),'name':Path(path).name,'operation':operation,'message':str(error),'winerror':getattr(error,'winerror',None),'errno':error.errno}
        errors.append(item);logging.warning('Source read skipped [%s]: %s: %s',operation,path,error)
    root=Path(root).resolve()
    if not root.is_dir(): raise ValueError('来源文件夹不存在')
    paired={}
    progress(0,0,'正在查找照片')
    for parent,dirs,files in os.walk(root,followlinks=False,onerror=lambda e:report(e.filename or root,'枚举文件夹',e)):
        if cancel(): return []
        kept=[]
        for d in dirs:
            if cancel():return []
            p=Path(parent)/d
            try:
                if not p.is_symlink() and not p.is_junction():kept.append(d)
            except OSError as e:report(p,'检查文件夹',e)
        dirs[:]=kept
        for name in sorted(files):
            if cancel(): return []
            p=Path(parent)/name
            kind=KINDS.get(p.suffix.lower())
            if not kind: continue
            if formats!='both' and kind not in (('raw','xmp') if formats=='raw' else ('jpeg',)):continue
            try:
                if p.is_symlink() or not p.resolve().is_relative_to(root): continue
            except OSError as e:
                report(p,'检查照片文件',e);continue
            # Camera sidecars can be A.xmp or A.RW2.xmp.
            stem=p.stem
            if kind=='xmp' and Path(stem).suffix.lower() in KINDS: stem=Path(stem).stem
            key=(str(p.parent).casefold(),stem.casefold())
            ident=hashlib.sha256(('\0'.join(key)).encode()).hexdigest()[:32]
            row=paired.setdefault(key,PhotoGroup(ident,str(p.parent),stem,None,[]))
            row.files.append(FileAsset(hashlib.sha256(str(p).encode()).hexdigest()[:32],ident,kind,str(p)))
    # Only pair explicit sibling format folders. A basename alone is unsafe
    # across separate shoots; multiple candidates stay separate for review.
    siblings={}
    for g in paired.values():
        parent=Path(g.source_dir)
        kinds={a.kind for a in g.files if a.kind!='xmp'}
        expected='jpeg' if parent.name.casefold() in ('jpeg','jpg') else 'raw' if parent.name.casefold() in ('raw','rw2') else None
        if expected and kinds=={expected}:
            siblings.setdefault((str(parent.parent).casefold(),g.stem.casefold()),[]).append(g)
    for candidates in siblings.values():
        if len(candidates)!=2:continue
        if {a.kind for g in candidates for a in g.files if a.kind!='xmp'}!={'jpeg','raw'}:continue
        if any(sum(a.kind!='xmp' for a in g.files)!=1 for g in candidates):continue
        first,second=candidates
        first.files.extend(second.files)
        for a in first.files:a.photo_id=first.id
        paired={key:g for key,g in paired.items() if g is not second}
    return _groups(paired,progress,cancel,report)

def _groups(paired,progress,cancel=lambda:False,report=lambda p,o,e:None):
    groups=[g for g in paired.values() if any(a.kind!='xmp' for a in g.files)]
    for n,g in enumerate(groups,1):
        if cancel(): return groups[:n-1]
        jpg=next((a for a in g.files if a.kind=='jpeg'),None)
        if jpg:
            try:
                with Image.open(jpg.path) as im:
                    exif=im.getexif(); details=exif.get_ifd(34665) if 34665 in exif else exif
                    original=details.get(36867)
                    if original:
                        try: g.captured_at=_capture_time(original,details.get(37521))
                        except ValueError: pass
                    g.camera_id=_camera(exif.get(271),exif.get(272),details.get(42033))
                    im.verify()
            except Exception as e:
                g.error='JPEG无法预览，仍可导入原文件'
                if isinstance(e,OSError) and (e.errno is not None or getattr(e,'winerror',None)):
                    report(jpg.path,'读取JPEG信息',e);g.files.remove(jpg)
        else:
            try:
                import exifread
                with open(g.files[0].path,'rb') as f: tags=exifread.process_file(f,details=False)
                original=tags.get('EXIF DateTimeOriginal')
                if original: g.captured_at=_capture_time(original,tags.get('EXIF SubSecTimeOriginal'))
                g.camera_id=_camera(tags.get('Image Make'),tags.get('Image Model'),tags.get('EXIF BodySerialNumber'))
            except OSError as e:
                report(g.files[0].path,'读取RAW信息',e);g.files.pop(0)
            except Exception: pass
        progress(n,len(groups),'读取照片信息')
    return [g for g in groups if any(a.kind in ('jpeg','raw') for a in g.files)]


def _capture_time(original,subsecond=None):
    value=datetime.strptime(str(original),'%Y:%m:%d %H:%M:%S')
    fraction=str(subsecond or '').strip()
    if fraction.isdigit():value=value.replace(microsecond=int((fraction+'000000')[:6]))
    return value.isoformat()


def _camera(make,model,serial):
    values=[str(value).strip() for value in (make,model,serial) if value and str(value).strip()]
    return ' / '.join(values) if values else None
