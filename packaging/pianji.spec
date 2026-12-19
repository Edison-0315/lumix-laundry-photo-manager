from pathlib import Path
import os
from PyInstaller.utils.hooks import collect_data_files

project = Path(SPECPATH).parent
datas=[(str(project/'pianji'/'ui'),'pianji/ui'),(str(project/'models'),'models'),(str(project/'licenses'),'licenses'),(str(project/'THIRD-PARTY-NOTICES.md'),'.')]
datas += collect_data_files('webview')
a=Analysis([str(project/'run.py')],pathex=[str(project)],binaries=[],datas=datas,hiddenimports=['webview.platforms.edgechromium','pianji.selftest'],hookspath=[],hooksconfig={},runtime_hooks=[],excludes=['tkinter','pytest','PyInstaller'],noarchive=False)
pyz=PYZ(a.pure)
exe=EXE(pyz,a.scripts,[],exclude_binaries=True,name='洗衣机管理器',icon=str(project/'pianji/ui/lumix.ico'),version=str(project/'packaging/version_info.txt'),debug=False,bootloader_ignore_signals=False,strip=False,upx=False,console=False,disable_windowed_traceback=False)
import re
_ver_match = re.search(r"__version__\s*=\s*'([^']+)'", (project/'pianji'/'__init__.py').read_text(encoding='utf-8'))
if not _ver_match:
    raise ValueError('无法读取应用版本，已停止打包')
_default_bundle = '洗衣机管理器-Windows-' + _ver_match.group(1)
coll=COLLECT(exe,a.binaries,a.datas,strip=False,upx=False,name=os.environ.get('PIANJI_BUNDLE_NAME',_default_bundle))
