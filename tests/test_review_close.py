import threading
from concurrent.futures import ThreadPoolExecutor
from pianji.bridge import Bridge

class Window:
    def __init__(self, count, approve=True):
        self.count=count; self.approve=approve; self.messages=[]; self.threads=[]
    def evaluate_js(self, script):
        self.threads.append(threading.get_ident()); return self.count
    def create_confirmation_dialog(self, title, message):
        self.messages.append(message); return self.approve

def test_native_close_counts_all_queued_and_errors_off_ui_thread(tmp_path):
    bridge=Bridge(tmp_path/'config');window=Window(7,False);bridge._window=window
    ui=threading.get_ident()
    try:
        with ThreadPoolExecutor(1) as pool:
            assert pool.submit(bridge._confirm_review_close).result(3) is False
        assert window.threads != [ui]
        assert '7' in window.messages[0] and '未保存' in window.messages[0]
        window.approve=True
        assert bridge._confirm_review_close() is True
        assert not bridge.rate_photos(['x'],3)['ok']
    finally: bridge._close()

def test_native_close_legacy_missing_hook_and_saved_state(tmp_path):
    bridge=Bridge(tmp_path/'config');window=Window(None);bridge._window=window
    try:
        assert bridge._confirm_review_close() is True
        assert window.messages==[]
    finally: bridge._close()

def test_close_waits_for_running_rate_before_releasing_library(tmp_path,monkeypatch):
    bridge=Bridge(tmp_path/'config');started=threading.Event();release=threading.Event();closed=threading.Event()
    monkeypatch.setattr('pianji.review_bridge.source_reviews.rate',lambda *a:(started.set(),release.wait(3),{})[-1])
    with ThreadPoolExecutor(2) as pool:
        running=pool.submit(bridge.rate_photos,['x'],3,'scan');assert started.wait(2)
        closing=pool.submit(lambda:(bridge._close(),closed.set()))
        try: assert not closed.wait(.15)
        finally: release.set()
        assert running.result(3)['ok'];closing.result(3);assert closed.is_set()
from types import SimpleNamespace
from pianji.window_motion import bind_window_motion

class Event:
    def __init__(self): self.handlers=[]
    def __iadd__(self,handler):self.handlers.append(handler);return self
    def fire(self):return [handler() for handler in self.handlers]

class MotionWindow:
    def __init__(self):
        self.events=SimpleNamespace(**{name:Event() for name in ('before_show','loaded','closing','closed')})
        self.destroyed=threading.Event();self.cleanup=[]
    def destroy(self):
        if False not in self.events.closing.fire():
            self.events.closed.fire();self.destroyed.set()

def test_motion_close_worker_cancel_retry_and_cleanup_once():
    window=MotionWindow();started=threading.Event();release=threading.Event();calls=[];approve=[False]
    def confirm():calls.append(threading.get_ident());started.set();release.wait(2);return approve[0]
    cleanup=bind_window_motion(window,lambda:window.cleanup.append(1),confirm)
    caller=threading.get_ident()
    assert window.events.closing.fire()==[False];assert started.wait(1)
    assert window.events.closing.fire()==[False];assert len(calls)==1
    release.set()
    import time
    time.sleep(.05)
    assert not window.destroyed.is_set() and not window.cleanup
    approve[0]=True;window.events.closing.fire();assert window.destroyed.wait(1)
    cleanup();window.events.closed.fire()
    assert window.cleanup==[1] and all(t!=caller for t in calls)

def test_motion_old_hook_absent_uses_original_lifecycle():
    window=MotionWindow();cleanup=bind_window_motion(window,lambda:window.cleanup.append(1))
    window.destroy();cleanup();assert window.cleanup==[1]

def test_unresponsive_webview_has_bounded_confirmation_fallback(tmp_path):
    bridge=Bridge(tmp_path/'config');window=Window(0,False);bridge._window=window
    release=threading.Event()
    window.evaluate_js=lambda script:(release.wait(8),0)[1]
    import time
    started=time.monotonic()
    try:
        assert bridge._confirm_review_close() is False
        assert time.monotonic()-started<5
        assert '无法核实' in window.messages[0]
        assert not bridge._review_closing
    finally:release.set();bridge._close()
