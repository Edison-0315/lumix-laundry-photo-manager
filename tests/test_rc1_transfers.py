from contextlib import closing
from pathlib import Path
from threading import Event
import pytest
from pianji.bridge import Bridge
from pianji.services import maintenance, delivery
from test_edit_queue import library_with_photos


def test_restore_cancel_at_last_progress(tmp_path):
    lib, _, out = library_with_photos(tmp_path)
    with closing(lib):
        folder = maintenance.backup(lib,out,True)
        stop = Event()
        with pytest.raises(InterruptedError):
            maintenance.restore(lib,folder,out,cancel=stop.is_set,
                                progress=lambda n,t,msg: stop.set() if n==t else None)
        assert list(out.iterdir()) == [Path(folder)]


@pytest.mark.parametrize('mode',['metadata','full','restore','folder','zip'])
def test_bridge_safe_cancel(tmp_path,monkeypatch,mode):
    lib,ids,out = library_with_photos(tmp_path)
    bridge = Bridge(tmp_path/'config')
    bridge._lib = lib
    reached, resume = Event(), Event()
    try:
        backup = maintenance.backup(lib,out,True)
        choices = iter([backup,out] if mode=='restore' else [out])
        bridge._dialog = lambda _:str(next(choices))
        submit = bridge._jobs.submit_transfer
        def paused(name,worker):
            def work(cancel,progress,publish):
                def block():
                    reached.set()
                    assert resume.wait(8)
                    publish()
                return worker(cancel,progress,block)
            return submit(name,work)
        monkeypatch.setattr(bridge._jobs,'submit_transfer',paused)
        if mode in ('folder','zip'):
            token = bridge.delivery_preview(ids,True)['data']['token']
            response = bridge.export_delivery(ids,True,mode=='zip',token,True)
        else:
            response = bridge.library_maintenance(mode,None,True)
        key = response['data']['task_id']
        assert reached.wait(8)
        assert bridge.get_task(key)['data']['done']==3
        assert bridge.cancel_task(key)['data']['status']=='cancelling'
        resume.set()
        bridge._jobs.wait_task(key)
        assert bridge.get_task(key)['data']['status']=='cancelled'
        assert list(out.iterdir())==[Path(backup)]
    finally:
        resume.set()
        bridge._close()


def test_late_cancel_is_not_false_success(tmp_path,monkeypatch):
    lib,ids,out = library_with_photos(tmp_path)
    bridge = Bridge(tmp_path/'config',dialog=lambda _:str(out))
    bridge._lib = lib
    reached, resume = Event(), Event()
    rename = Path.rename
    def block(src,dest):
        if src.name=='snapshot':
            reached.set()
            assert resume.wait(8)
        return rename(src,dest)
    monkeypatch.setattr(Path,'rename',block)
    try:
        Path(lib.catalog.assets(ids[0])[0]['path']).write_bytes(b'new')
        key = bridge.library_maintenance('full',None,True)['data']['task_id']
        assert reached.wait(8)
        assert bridge.cancel_task(key)['data']['status']=='publishing'
        resume.set()
        bridge._jobs.wait_task(key)
        task = bridge.get_task(key)['data']
        assert task['status']=='succeeded' and task['result']['changed']==1
        assert Path(task['result']['path']).is_dir()
    finally:
        resume.set()
        bridge._close()
