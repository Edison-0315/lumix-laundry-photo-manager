from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import threading
import logging
from .domain import TaskSnapshot,uid

class JobManager:
    def __init__(self):
        self._executor=ThreadPoolExecutor(max_workers=1,thread_name_prefix='pianji-work')
        self._background_executor=ThreadPoolExecutor(max_workers=1,thread_name_prefix='pianji-watch')
        self._tasks={}; self._events={}; self._futures={}; self._lock=threading.RLock()

    def submit(self,kind,fn):
        return self._submit(self._executor,kind,fn)

    def submit_background(self,kind,fn):
        return self._submit(self._background_executor,kind,fn)

    def submit_transfer(self,kind,fn):
        return self._submit(self._executor,kind,fn,staged=True)

    def _submit(self,executor,kind,fn,staged=False):
        ident=uid(); event=threading.Event()
        with self._lock: self._tasks[ident]=TaskSnapshot(ident,message=kind); self._events[ident]=event
        def progress(done,total,message):
            with self._lock:
                s=self._tasks[ident]; s.done=done; s.total=total; s.message=message
        def publish():
            # Serialize the final rename decision with cancel_task and close.
            with self._lock:
                if event.is_set():
                    raise InterruptedError('已取消')
                task = self._tasks[ident]
                task.status = 'publishing'
                task.message = '正在完成写入，请勿关闭程序'

        def run():
            if event.is_set():
                with self._lock:self._tasks[ident].status='cancelled';self._tasks[ident].result={'cancelled':True}
                return
            with self._lock: self._tasks[ident].status='cancelling' if event.is_set() else 'running'
            try:
                result=fn(event.is_set,progress,publish) if staged else fn(event.is_set,progress)
                with self._lock:
                    s=self._tasks[ident]; s.result=result
                    s.errors=result.get('errors',[]) if isinstance(result,dict) else []
                    cancelled=event.is_set() or (isinstance(result,dict) and result.get('cancelled'))
                    s.status='cancelled' if cancelled else ('partial' if s.errors else 'succeeded')
            except Exception as e:
                if staged and isinstance(e, InterruptedError) and event.is_set():
                    with self._lock:
                        s=self._tasks[ident]; s.status='cancelled'; s.message='已取消'
                        s.result={'cancelled':True}
                    return
                logging.exception('Background task failed: %s',kind)
                with self._lock:
                    s=self._tasks[ident]; s.status='failed'; s.errors=[{'message':str(e)}]; s.message=str(e)
        self._futures[ident]=executor.submit(run)
        return ident

    def get_task(self,ident):
        with self._lock:
            if ident not in self._tasks: raise ValueError('任务不存在')
            return asdict(self._tasks[ident])

    def cancel_task(self,ident):
        with self._lock:
            if ident not in self._tasks: raise ValueError('任务不存在')
            if self._tasks[ident].status in ('running','queued'):
                self._events[ident].set()
                self._tasks[ident].status='cancelling'
        return self.get_task(ident)

    def close(self):
        with self._lock:
            for ident,event in self._events.items():
                if self._tasks[ident].status != 'publishing':
                    event.set()
        self._executor.shutdown(wait=True,cancel_futures=False)
        self._background_executor.shutdown(wait=True,cancel_futures=False)

    def wait_task(self, ident):
        self._futures[ident].result()
