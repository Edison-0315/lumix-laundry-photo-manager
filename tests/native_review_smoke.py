"""Opt-in real WebView2 regression; all files stay under the given workspace build directory."""
from pathlib import Path
import ctypes, json, os, sys, threading, time, traceback
from ctypes import wintypes
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from PIL import Image
from pianji.bridge import Bridge
from pianji.discovery import scan_source
from pianji.window_motion import bind_window_motion
from pianji.services import culling
import webview

root=Path(sys.argv[1]).resolve();root.mkdir(parents=True,exist_ok=True)
os.environ['LOCALAPPDATA']=str(root)
bridge=Bridge(root/'Pianji');source=root/'synthetic-source';source.mkdir(exist_ok=True)
for i in range(4):Image.new('RGB',(120,80),(i*50,20,10)).save(source/f'native-{i}.jpg')
bridge._switch_library(root/'library');bridge._lib.import_groups(scan_source(source),'native-smoke')
release=threading.Event();entered=[];original=culling.rate

def held(*args,**kwargs):
    entered.append(1)
    if not release.wait(30):raise TimeoutError('smoke rating release')
    return original(*args,**kwargs)
culling.rate=held
window=webview.create_window('Native review smoke v0.14.6',str(Path('pianji/ui/index.html').resolve()),js_api=bridge,width=1440,height=960)
bridge._window=window;cleanup_calls=[]
def cleanup():cleanup_calls.append(1);bridge._close()
cleanup_once=bind_window_motion(window,cleanup,bridge._confirm_review_close)
user=ctypes.windll.user32
user.PostMessageW.argtypes=[wintypes.HWND,wintypes.UINT,wintypes.WPARAM,wintypes.LPARAM]
user.GetWindowTextW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]
user.IsWindowVisible.argtypes=[wintypes.HWND]
EnumProc=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)

def windows():
    result=[]
    @EnumProc
    def each(hwnd,_):
        pid=wintypes.DWORD();user.GetWindowThreadProcessId(hwnd,ctypes.byref(pid))
        if pid.value==os.getpid():
            title=ctypes.create_unicode_buffer(2048);user.GetWindowTextW(hwnd,title,len(title));result.append((hwnd,title.value,bool(user.IsWindowVisible(hwnd))))
        return True
    user.EnumWindows(each,0);return result

def wait(fn,timeout=20):
    until=time.monotonic()+timeout
    while time.monotonic()<until:
        value=fn()
        if value:return value
        time.sleep(.05)
    raise TimeoutError('condition timed out')

def text(hwnd):
    values=[]
    @EnumProc
    def child(h,_):
        value=ctypes.create_unicode_buffer(2048);user.GetWindowTextW(h,value,len(value));values.append(value.value);return True
    user.EnumChildWindows(hwnd,child,0);return '\n'.join(values)
result={}
def run():
    try:
        wait(lambda:window.evaluate_js("Boolean(document.querySelector('#activities [data-activity]'))"))
        window.evaluate_js("document.querySelector('[data-view=library]').click();document.querySelector('[data-stage=pending]').click()")
        wait(lambda:window.evaluate_js("document.querySelectorAll('.photo').length===4"))
        window.evaluate_js("document.querySelector('#select-all').click();const b=document.querySelector('#batch-rating');b.value='5';b.dispatchEvent(new Event('change',{bubbles:true}))")
        wait(lambda:len(entered)==2)
        assert window.evaluate_js('window.__pianjiUnsavedRatings()')==4
        main=wait(lambda:next((w for w in windows() if w[1]=='Native review smoke v0.14.6' and w[2]),None))
        result['visible_window']=main[1];result['native_inflight']=len(entered);result['controller_unsaved']=4
        user.PostMessageW(main[0],0x10,0,0)
        dialog=wait(lambda:next((w for w in windows() if w[1]=='评分尚未保存'),None))
        message=text(dialog[0]);assert '4' in message and '未保存' in message
        result['confirmation']=message
        user.PostMessageW(dialog[0],0x111,2,0) # IDCANCEL
        wait(lambda:not any(w[1]=='评分尚未保存' for w in windows()))
        assert not cleanup_calls and not bridge._review_closing
        result['cancel_kept_visible']=bool(user.IsWindowVisible(main[0]))
        user.PostMessageW(main[0],0x10,0,0)
        dialog=wait(lambda:next((w for w in windows() if w[1]=='评分尚未保存'),None))
        user.PostMessageW(dialog[0],0x111,1,0) # IDOK
        wait(lambda:bridge._review_closing)
        assert bridge._review_active==2
        result['accepted_waited_for_active']=True
        release.set()
    except BaseException:
        result['error']=traceback.format_exc();release.set();window.destroy()
    finally:
        (root/'native-review-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')

try:webview.start(run,gui='edgechromium',storage_path=str(root/'webview'),private_mode=True)
finally:
    release.set();cleanup_once();result['cleanup_calls']=len(cleanup_calls)
    from pianji.library import Library
    with_reopened=Library(root/'library');result['library_lock_reopened']=True;with_reopened.close()
    (root/'native-review-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(result,ensure_ascii=False));sys.exit(1 if result.get('error') or len(cleanup_calls)!=1 else 0)
