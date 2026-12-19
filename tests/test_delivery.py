import zipfile
from pathlib import Path
import pytest
from test_edit_queue import library_with_photos, final_file
from pianji.services import delivery


def test_delivery_scope_versions_names_and_safety(tmp_path):
    lib, ids, out = library_with_photos(tmp_path)
    try:
        for i in ids[:2]:
            lib.set_edited([i],True)
            for color in ('red','blue'):
                path=out/(color+'.jpg')
                final_file(path,color)
                lib.link_export(i,path,move_originals=False)
        a=lib.catalog.photo(ids[0])
        first=next(x for x in a['assets'] if x['kind']=='export' and x['id']!=a['latest_export_id'])
        with lib.catalog.connect() as db:
            db.execute('UPDATE photos SET primary_export_id=? WHERE id=?',(first['id'],ids[0]))
            db.execute('UPDATE photos SET stem=? WHERE id=?',(a['stem'],ids[1]))
        plan=delivery.plan(lib,ids+[ids[0]],True)
        assert len(plan['files'])==5 and len(plan['missing'])==1
        folder=Path(delivery.write(lib,plan,out,False,[tmp_path/'source']))
        assert (folder/'成片'/f"{a['stem']}.jpg").read_bytes()==Path(first['path']).read_bytes()
        assert len(list((folder/'成片').iterdir()))==2
        assert len(list((folder/'原片 JPEG').iterdir()))==3
        assert delivery.write(lib,plan,out,False,[])!=str(folder)
        with zipfile.ZipFile(delivery.write(lib,delivery.plan(lib,ids,False),out,True,[])) as z:
            assert len(z.namelist())==2 and z.testzip() is None
        for root in (lib.root,tmp_path/'source'):
            with pytest.raises(ValueError):
                delivery.write(lib,plan,root,False,[tmp_path/'source'])
        with pytest.raises(ValueError):
            delivery.plan(lib,['unknown'],True)
    finally:
        lib.close()


def test_notes_and_album_rules_scoped_to_catalog(tmp_path):
    lib, ids, out=library_with_photos(tmp_path)
    try:
        p=lib.catalog.photo(ids[0])
        delivery.note(lib,p['person_id'],'角色','本场')
        assert next(x for x in lib.catalog.people(p['activity_id']) if x['id']==p['person_id'])['cos_role']=='角色'
        delivery.album(lib,'save','五星',{'ratingFilter':'exact:5'})
        assert delivery.albums(lib)[0]['rules']['ratingFilter']=='exact:5'
        key=delivery.albums(lib)[0]['id']
        delivery.album(lib,'rename','新名字',None,key)
        assert delivery.albums(lib)[0]['name']=='新名字'
        delivery.album(lib,'delete','',None,key)
        assert delivery.albums(lib)==[] and len(lib.catalog.photos())==3
    finally:
        lib.close()


def test_bridge_refuses_changed_preview_and_trashed_photos(tmp_path):
    from pianji.bridge import Bridge
    lib, ids, out=library_with_photos(tmp_path)
    bridge=Bridge(tmp_path/'config',dialog=lambda kind:str(out))
    bridge._lib=lib
    try:
        lib.set_finished(ids[:1],True)
        snap=bridge.delivery_preview(ids,False)['data']
        assert snap['finals']==1 and len(snap['missing'])==2
        lib.set_finished(ids[1:2],True)
        assert not bridge.export_delivery(ids,False,True,snap['token'])['ok']
        assert not list(out.iterdir())
        snap=bridge.delivery_preview(ids,False)['data']
        result=bridge.export_delivery(ids,False,True,snap['token'])
        assert result['ok'] and zipfile.is_zipfile(result['data'])
        with lib.catalog.connect() as db:
            db.execute("INSERT INTO trashed_photos(photo_id,payload) VALUES(?,?)",(ids[0],'{}'))
        assert not bridge.delivery_preview(ids,True)['ok']
    finally:
        bridge._close()
