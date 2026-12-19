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
        get_settings:async()=>ok({library:'C:/lib',library_available:!!log.connected,library_error:log.connected?null:"照片库已占用",photo_sorts:log.sorts}),
        save_settings:async v=>{if(v.photo_sorts)log.sorts=v.photo_sorts;return ok(v)},
        list_libraries:async()=>ok([{name:'lib',path:'C:/lib',current:false,available:true}]),
        open_library:async path=>{log.connected=path;return ok({path})},
        list_activities:async()=>ok([{id:'a',name:'春季展'},{id:'b',name:'秋季展'}]),
        list_people:async id=>ok(rows.filter(p=>p.activity_id===id).map(p=>({id:p.person_id,name:'模特'+p.id,activity_id:id}))),
        list_photos:async()=>ok(rows),list_identities:async()=>ok([]),
        get_photo_details:async()=>ok({files:[]}),get_preview:async()=>ok({url:img}),
        choose_source:async()=>ok({path:'F:/DCIM',token:'token'}),
        scan:async()=>ok({task_id:'scan'+(++log.scans)}),
        get_task:async id=>ok({status:'succeeded',result:{scan_id:id,photos:source,resume:log.scans>1?{ids:['s2'],folder:'B',scroll:0}:null}}),
        save_pick_session:async(...args)=>{log.saves.push(args);return ok(true)},
        source_import_status:async()=>ok({marks:{s0:'complete',s1:'missing'},errors:[]}),
        get_edit_task:async()=>ok(null),start_edit_queue:async ids=>{log.queue.push(ids);return ok({id:'t',photo_id:ids[0],state:'watching',export_dir:'C:/output'})}
      }};
    });
    await p.goto('http://127.0.0.1:'+server.address().port+'/index.html');

    const modal=p.locator('#modal');
    await modal.getByText(/照片库已占用/).waitFor();
    await modal.getByRole('button',{name:'重试打开'}).click();
    await modal.waitFor({state:'hidden'});
    assert.equal(await p.evaluate(()=>log.connected),'C:/lib');
    await p.locator('#choose-source').click();
    await p.getByRole('button',{name:'文件夹 A',exact:true}).click();
    const badge=p.locator('[data-id=s1] .import-state');
    await badge.waitFor();
    assert.equal(await badge.innerText(),'库内缺失');
    assert.match(await badge.getAttribute('title'),/照片库维护/);
    await p.locator('#hide-imported').check();
    assert.equal(await p.locator('.photo').count(),1);
    assert(await badge.isVisible());
    assert.deepEqual(errors,[]);
    console.log('PASS startup error, retry, missing original retained under hide-imported');
  }catch(e){console.log(errors,await p.locator('#modal').textContent());throw e}
  finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
