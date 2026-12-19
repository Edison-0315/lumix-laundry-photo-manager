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
        get_settings:async()=>ok({library:'C:/lib',library_available:true,photo_sorts:log.sorts}),
        save_settings:async v=>{if(v.photo_sorts)log.sorts=v.photo_sorts;return ok(v)},
        list_activities:async()=>ok([{id:'a',name:'春季展'},{id:'b',name:'秋季展'}]),
        list_people:async id=>ok(rows.filter(p=>p.activity_id===id).map(p=>({id:p.person_id,name:'模特'+p.id,activity_id:id}))),
        list_photos:async()=>ok(rows),list_identities:async()=>ok([]),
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
    await p.locator('#choose-source').click();
    const folder=name=>p.getByRole('button',{name:'文件夹 '+name,exact:true});
    await folder('A').click();
    await p.locator('[data-id=s0] .import-state').waitFor();
    assert(await p.locator('.photo[data-id=s0]').evaluate(c=>c.querySelector('.badge').getBoundingClientRect().bottom<c.querySelector('.import-state').getBoundingClientRect().top));
    await p.locator('#hide-imported').check();
    assert.equal(await p.locator('.photo').count(),1);
    assert.match(await p.locator('.photo .import-state').innerText(),/JPEG/);
    await p.locator('.photo').click();
    await folder('B').click();
    await p.locator('.photo').click({button:'right'});
    await p.getByRole('menuitem',{name:'加入选片篮'}).click();
    await p.locator('#selection-count').click();
    assert.equal(await p.locator('#modal .pick-result').count(),2);
    await p.locator('#modal .pick-result').first().dblclick();
    await p.locator('#viewer-close').click();
    await p.locator('#modal .pick-result').first().click();
    await p.getByRole('button',{name:'完成',exact:true}).click();
    await p.waitForFunction(()=>log.saves.at(-1)?.[1].join(',')==='s2');
    await p.locator('#photo-sort').selectOption('rating-desc');
    await p.locator('#choose-source').click();
    await p.getByRole('button',{name:'继续选片',exact:true}).click();
    await p.locator('.photo.checked[data-id=s2]').waitFor();
    await p.locator('.photo').click({button:'right'});
    await p.getByRole('menuitem',{name:'查看选片篮'}).waitFor();
    await p.getByRole('menuitem',{name:'移出选片篮'}).click();
    assert.equal(await p.locator('.photo.checked').count(),0);
    await p.locator('[data-view=library]').click();
    await p.locator('#photo-sort').selectOption('date-asc');
    await p.locator('#number-lookup').click();
    await p.locator('#lookup-text').fill('老师 4856、4821 还有 4902');
    assert.equal(await p.locator('.pick-result[aria-pressed=true]').count(),2);
    await p.locator('#lookup-scope').selectOption('');
    assert.equal(await p.locator('.pick-result[aria-pressed=true]').count(),1);
    assert.match(await p.locator('#modal').innerText(),/4902/);
    await p.locator('.pick-result[data-id=p2]').click();
    await p.getByRole('button',{name:/确认送修/}).click();
    await p.waitForFunction(()=>log.queue.length===1);
    assert.deepEqual(await p.evaluate(()=>log.queue),[['p1','p2']]);
    await p.locator('#all-photos').click();
    await p.locator('#photo-sort').selectOption('name-desc');
    await p.waitForFunction(()=>log.sorts.all==='name-desc');
    assert.deepEqual(await p.evaluate(()=>log.sorts),{sd:'rating-desc',library:'date-asc',all:'name-desc'});
    assert.deepEqual(errors,[]);
    console.log('PASS 0.17 basket, resume, import marks, independent sorting, duplicate lookup and ordered queue');
  }catch(e){console.error(errors);throw e}
  finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
