const {chromium}=require('playwright'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../pianji/ui');
const server=http.createServer((req,res)=>{
  const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
  try{res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file))}
  catch{res.writeHead(404).end()}
});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const p=await browser.newPage({viewport:{width:1440,height:960}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4800);
  try{
    await p.addInitScript(()=>{
      const ok=data=>({ok:true,data});
      const rows=['P1004821','P1004856','P2004821'].map((stem,i)=>({id:'p'+i,stem,activity_id:i===2?'b':'a',person_id:'m'+i,assets:[{kind:'jpeg',path:stem+'.jpg'}],rating:i}));
      const source=rows.map((r,i)=>({...r,id:'s'+i,files:r.assets,relative_dir:i===2?'B':'A'}));
      const img='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="120"><rect width="180" height="120" fill="#567"/></svg>');
      window.log={queue:[],saves:[],scans:0,sorts:{}};
      window.pywebview={api:{
        delivery_preview:async(ids,orig)=>ok({token:'k',finals:1,originals:orig?ids.length:0,missing:['缺少成片']}),
        export_delivery:async(...args)=>{log.delivery=args;return ok('out')},
        set_person_note:async(...args)=>{log.note=args;return ok(true)},
        smart_albums:async(action,name,rules,id)=>{
          if(action==='save')log.album={name,rules,id:'album'};
          if(action==='rename')log.album.name=name;
          if(action==='delete')log.album=null;
          return ok(log.album?[log.album]:[]);
        },
        get_settings:async()=>ok({library:'C:/lib',library_available:true,photo_sorts:log.sorts}),
        save_settings:async v=>{if(v.photo_sorts)log.sorts=v.photo_sorts;return ok(v)},
        list_activities:async()=>ok([{id:'a',name:'春季展'},{id:'b',name:'秋季展'}]),
        list_people:async id=>ok(rows.filter(p=>p.activity_id===id).map(p=>({id:p.person_id,name:'模特'+p.id,activity_id:id}))),
        list_photos:async()=>ok(rows.map((r,i)=>({...r,identity_ids:i===1?[]:['who']}))),
        list_identities:async()=>ok([{id:'who',name:'两场人物',person_ids:['m0','m2'],photo_count:2}]),
        get_photo_details:async()=>ok({files:[]}),get_preview:async()=>ok({url:img}),
        choose_source:async()=>ok({path:'F:/DCIM',token:'token'}),
        scan:async()=>ok({task_id:'scan'+(++log.scans)}),
        get_task:async id=>ok({status:'succeeded',result:{scan_id:id,photos:source,resume:log.scans>1?{ids:['s2'],folder:'B',scroll:0}:null}}),
        save_pick_session:async(...args)=>{log.saves.push(args);return ok(true)},
        source_import_status:async()=>ok({marks:{s0:'complete',s1:'jpeg'},errors:[]}),
        get_edit_task:async()=>ok(null),start_edit_queue:async ids=>{log.queue.push(ids);return ok({id:'t',photo_id:ids[0],state:'watching',export_dir:'C:/output'})}
      }};
    });
    await p.goto('http://127.0.0.1:'+server.address().port+'/index.html');

    const menu=name=>p.getByRole('menuitem',{name}).click(),right=s=>p.locator(s).click({button:'right'});
    const modal=p.locator('#modal'),save=()=>modal.locator('.primary').click();
    await p.locator('[data-view=library]').click();
    await p.locator('#people-all').click();
    await p.locator('.folder-progress').first().waitFor();
    await right('.person-folder[data-person=m0]');await menu('导出返图');
    await modal.getByText('模特p0 · 1 张').waitFor();
    await modal.getByText('取消',{exact:true}).click();
    await right('#identities [data-identity=who]');await menu('导出返图');
    await modal.getByText('两场人物 · 2 张').waitFor();
    await modal.getByText('取消',{exact:true}).click();
    await right('#people [data-person=m0]');
    await menu('编辑角色与备注');
    await modal.locator('input').first().fill('角色 A');await save();
    await p.waitForFunction(()=>log.note);
    assert.deepEqual(await p.evaluate(()=>log.note),['m0','角色 A','']);
    await p.locator('#people [data-person=m0]').click();
    await p.locator('#smart-albums .section-head button').click();
    await modal.locator('input').fill('我的人物');await save();
    await p.locator('#people-all').click();
    const album='#smart-albums .side-item';
    await p.locator(album).click();
    await p.locator('.photo[data-id=p0]').waitFor();
    assert.equal(await p.locator('.photo').count(),1);
    await right(album);await menu('重命名');await modal.locator('input').fill('测试');await save();
    await p.locator(album,{hasText:'测试'}).waitFor();
    await right(album);await menu('删除智能相册');await save();
    await p.locator(album).waitFor({state:'detached'});
    await p.locator('#all-photos').click();
    for(const id of ['p0','p1'])await p.locator('.photo[data-id='+id+']').click();
    await right('.photo[data-id=p0]');await menu('导出返图');
    await modal.getByText('缺少成片').waitFor();
    for(const c of await modal.locator('input').all())await c.check();
    await save();await p.waitForFunction(()=>log.delivery);
    const [ids,...opts]=await p.evaluate(()=>log.delivery);
    assert.deepEqual(ids.sort(),['p0','p1']);assert.deepEqual(opts,[true,true,'k',true]);
    assert.deepEqual(errors,[]);console.log('PASS 0.20 album, person progress, notes, selected JPEG/ZIP scope');
  }catch(e){console.log(errors,await p.locator('body').innerText().then(s=>s.slice(-360)));throw e}
  finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
