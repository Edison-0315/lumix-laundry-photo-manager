"""Opt-in WebView2 motion smoke with an isolated synthetic library, no user files."""
from pathlib import Path
import json
import os
import sys
import time
import traceback

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PIL import Image, ImageDraw
from pianji.bridge import Bridge
from pianji.discovery import scan_source
from pianji.window_motion import bind_window_motion
import webview

root = Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=True)
os.environ['LOCALAPPDATA'] = str(root)
source = root / 'synthetic-source'
source.mkdir(exist_ok=True)
photo_count = int(sys.argv[2]) if len(sys.argv) > 2 else 4
for i in range(photo_count):
    image = Image.new('RGB', (480, 320), ((30 + i * 35) % 256, (80 + i // 256) % 256, 110))
    ImageDraw.Draw(image).text((20, 20), f'LUMIX {i}', fill='white')
    exif = Image.Exif(); exif[270] = f'Native motion fixture {i}'
    image.save(source / f'motion-{i}.jpg', exif=exif)
bridge = Bridge(root / 'Pianji')
bridge._switch_library(root / 'library')
bridge._lib.import_groups(scan_source(source), 'motion-smoke')
window = webview.create_window('Motion smoke 0.14.6', str(Path('pianji/ui/index.html').resolve()), js_api=bridge, width=1440, height=960)
bridge._window = window
cleanup = bind_window_motion(window, bridge._close, bridge._confirm_review_close)
result = {'photoCount': photo_count}


def wait(script, timeout=20):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        value = window.evaluate_js(script)
        if value:
            return value
        time.sleep(.025)
    raise TimeoutError(script)


def run():
    try:
        wait("Boolean(document.querySelector('#activities [data-activity]'))")
        time.sleep(.7)  # Let initial model/optical setup finish before interaction sampling.
        result['reducedMotion'] = window.evaluate_js("matchMedia('(prefers-reduced-motion: reduce)').matches")
        result['sharedTopNavigation'] = window.evaluate_js("document.querySelectorAll('.sidebar nav #all-photos').length===1")
        result['nativePickerSupported'] = window.evaluate_js("CSS.supports('appearance','base-select')")
        window.evaluate_js("""
            window.motionTrace=[];window.traceDone=false;const started=performance.now();
            function tick(t){const lens=document.querySelector('.sidebar nav>.sidebar-selection');motionTrace.push({t:t-started,y:lens.getBoundingClientRect().y,opacity:+getComputedStyle(document.querySelector('main')).opacity});if(t-started<900)requestAnimationFrame(tick);else traceDone=true}requestAnimationFrame(tick);
            document.querySelector('#all-photos').click();
        """)
        wait('window.traceDone')
        result['navigationFrames'] = window.evaluate_js('motionTrace')
        assert any(f['opacity'] < .98 for f in result['navigationFrames'])
        if not result['reducedMotion']:
            assert len({round(f['y'], 1) for f in result['navigationFrames']}) >= 5
        wait(f"document.querySelectorAll('.photo').length==={photo_count} && !document.querySelector('#gallery').hasAttribute('aria-busy')")
        wait("['.toolbar','#culling-actions'].every(s=>document.querySelector(s+' > .lens-backdrop')?.style.backdropFilter.includes('url('))")
        result['toolGlass'] = window.evaluate_js("['.toolbar','#culling-actions'].map(s=>{const n=document.querySelector(s+' > .lens-backdrop');return Boolean(n&&getComputedStyle(n).backdropFilter.includes('url('))})")
        assert all(result['toolGlass'])
        window.evaluate_js("""
            window.selectionTrace=[];window.selectionDone=false;const card=document.querySelector('.photo'),started=performance.now();
            function tick(t){selectionTrace.push({t:t-started,transform:getComputedStyle(card.querySelector('.picture')).transform,checked:card.classList.contains('checked')});if(t-started<320)requestAnimationFrame(tick);else selectionDone=true}requestAnimationFrame(tick);card.click();
        """)
        wait('window.selectionDone')
        result['selectionFrames'] = window.evaluate_js('selectionTrace')
        assert all(f['checked'] for f in result['selectionFrames'])
        if not result['reducedMotion']:
            assert len({f['transform'] for f in result['selectionFrames']}) >= 3
        result['repeatedNavigation'] = []
        for selector in ['[data-view=sd]','[data-view=library]','#all-photos','[data-view=library]'] * 2:
            window.evaluate_js("""(()=>{
                window.routeFrames=[];window.routeDone=false;const started=performance.now();
                function tick(t){const nav=document.querySelector('.sidebar nav'),lens=nav.querySelector('.sidebar-selection');routeFrames.push({t:t-started,y:lens.getBoundingClientRect().y,width:nav.clientWidth});if(t-started<800)requestAnimationFrame(tick);else routeDone=true}requestAnimationFrame(tick);
            })()""")
            window.evaluate_js("(()=>{const node=document.querySelector("+json.dumps(selector)+");node.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));node.click()})()")
            wait('window.routeDone')
            frames=window.evaluate_js('routeFrames')
            if not result['reducedMotion']:
                assert len({round(f['y'],1) for f in frames}) >= 8, selector
            result['repeatedNavigation'].append({'selector':selector,'maxGap':max(b['t']-a['t'] for a,b in zip(frames,frames[1:])), 'frames':frames})
        assert len({f['width'] for route in result['repeatedNavigation'] for f in route['frames']}) == 1
        result['pass'] = bool(result['sharedTopNavigation'])
        assert result['pass']
    except BaseException:
        result['error'] = traceback.format_exc()
    finally:
        (root / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        window.destroy()


try:
    webview.start(run, gui='edgechromium', storage_path=str(root / 'webview'), private_mode=True)
finally:
    cleanup()
print(json.dumps({k: v for k, v in result.items() if not k.endswith('Frames') and k != 'repeatedNavigation'}, ensure_ascii=False))
sys.exit(0 if result.get('pass') and not result.get('error') else 1)
