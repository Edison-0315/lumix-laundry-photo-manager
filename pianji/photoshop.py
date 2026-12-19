from pathlib import Path
from datetime import datetime
import subprocess

def validate_executable(path):
    exe=Path(path).expanduser()
    if not exe.is_absolute() or not exe.is_file() or exe.suffix.lower()!='.exe': raise ValueError('请选择有效的Photoshop.exe程序路径')
    return exe.resolve()

def open_in_photoshop(
    lib, photo_id, format, executable, launcher=subprocess.Popen, prefer_work=False
):
    exe=validate_executable(executable)
    if format not in ('jpeg','raw','auto'): raise ValueError('请选择JPEG、RAW或自动')
    with lib.lock:
        p=lib.catalog.photo(photo_id)
        asset=None
        if prefer_work:
            asset=next(
                (
                    a for a in reversed(p['assets'])
                    if a['kind']=='work' and Path(a['path']).is_file()
                ),
                None,
            )
        if not asset:
            formats=('raw','jpeg') if format=='auto' else (format,)
            asset=next((a for kind in formats for a in p['assets'] if a['kind']==kind),None)
        if not asset:
            label='RAW或JPEG' if format=='auto' else ('RAW' if format=='raw' else 'JPEG')
            raise ValueError('此照片未导入'+label)
        file=Path(asset['path'])
        if not file.is_file(): raise ValueError('照片文件缺失，请重新定位文件')
        launcher([str(exe),str(file)],shell=False)
        with lib.catalog.connect() as db: db.execute('UPDATE photos SET opened_at=? WHERE id=?',(datetime.now().isoformat(),photo_id))
    return {'requested':True,'format':asset['kind']}
