"""Isolated native smoke fixture; Photoshop launch is intentionally simulated."""
from pathlib import Path
import sys

PROJECT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT))

from PIL import Image
import webview
import pianji.bridge as bridge_module
from pianji.bridge import Bridge
from pianji.discovery import scan_source
from pianji.window_motion import bind_window_motion


def main():
    root = Path(sys.argv[1]).resolve()
    root.mkdir(exist_ok=False, parents=True)
    source, output = root / 'source', root / 'output'
    source.mkdir(); output.mkdir()
    for index in range(12):
        Image.new('RGB', (640,480), (35 + index * 10, 90, 120)).save(source / f'portrait-{index:02d}.jpg')
    executable = root / 'Photoshop.exe'
    executable.write_bytes(b'native smoke fixture - never executed')
    bridge_module.open_in_photoshop = lambda *args, **kwargs: {'requested': True, 'format': 'jpeg'}
    picker = (lambda kind: str(output) if kind == 'export_folder' else None) if '--simulate-picker' in sys.argv else None
    bridge = Bridge(root / 'config', dialog=picker)
    bridge._switch_library(root / 'library')
    bridge._lib.import_groups(scan_source(source), '示例活动')
    bridge._settings['photoshop'] = str(executable)
    bridge._persist()
    window = webview.create_window('修图流程验证 - LUMIX', str(PROJECT / 'pianji/ui/index.html'), js_api=bridge, width=1440, height=960, min_size=(1040,720), background_color='#151619')
    bridge._window = window
    cleanup = bind_window_motion(window, bridge._close)
    print(f'Smoke fixture: {root}', flush=True)
    try:
        webview.start(gui='edgechromium', private_mode=True, storage_path=str(root/'webview'))
    finally:
        cleanup()


if __name__ == '__main__':
    main()
