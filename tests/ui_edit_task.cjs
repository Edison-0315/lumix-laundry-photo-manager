const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const artifact = require('./helpers/artifact.cjs');
const root = path.resolve(__dirname, '../pianji/ui');
const server = http.createServer((req, res) => {
  const file = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
  try { res.setHeader('Content-Type', {'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)] || 'text/plain'); res.end(fs.readFileSync(file)); }
  catch { res.writeHead(404).end(); }
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({channel:'msedge', headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:960}});
  page.setDefaultTimeout(6000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const ok = data => ({ok:true,data});
    window.fixture = {task:null, starts:[], confirmed:[], photos:Array.from({length:40}, (_,i) => ({id:'p'+i,rating:4,stem:'照片 '+i,activity_id:'a',person_id:'u',edited:0,captured_at:'2026-11-06',assets:[{id:'f'+i,kind:'jpeg',path:'C:/library/'+i+'.jpg'}]}))};
    window.pywebview = {api:{
      get_settings:async()=>ok({library_available:true,library:'C:/library'}),
      list_activities:async()=>ok([{id:'a',name:'漫展'}]), list_people:async()=>ok([{id:'u',name:'待分类',role:'unclassified'}]),list_photos:async()=>ok(fixture.photos),
      get_preview:async()=>ok({url:null}),get_photo_details:async()=>ok({}),
      get_compare_preview:async()=>ok({url:null}),review_state:async()=>ok({ratings:Object.fromEntries(fixture.photos.map(p=>[p.id,p.rating])),stacks:[],errors:[]}),rate_photos:async()=>ok({}),edit_stack:async()=>ok({}),suggest_stacks:async()=>ok({task_id:'unused'}),save_review_filters:async()=>ok([]),
      get_edit_task:async()=>ok(fixture.task),
      start_edit_task:async(id,context)=>{fixture.starts.push({id,context});fixture.photos.find(p=>p.id===id).edited=1;fixture.task={id:'task-'+id,photo_id:id,state:'watching',export_dir:'C:/导出',return_context:context,candidates:[]};return ok(fixture.task)},
      continue_edit_task:async()=>ok({}),finish_edit_task:async()=>{fixture.task=null;return ok({state:'finished'})},
      ignore_edit_candidates:async id=>{fixture.ignored=id;fixture.task.state='watching';fixture.task.candidates=[];return ok(fixture.task)},
      confirm_edit_candidate:async file=>{fixture.confirmed.push(file);const result={state:'completed',return_context:fixture.task.return_context};fixture.task=null;return ok(result)},open_edit_export_folder:async()=>ok(true),open_photo_location:async()=>ok(true)
    }};
  });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.locator('#activities [data-activity=a]').waitFor();
    await page.locator('[data-view=library]').click();
    await page.locator('[data-stage=pending]').click();
    await page.evaluate(async()=>{const {state}=await import('/store.js');state.ratingFilter='min:3'});
    await page.locator('.photo[data-id=p4]').click();
    await page.locator('#gallery').evaluate(el=>el.scrollTop=240);
    const scroll = await page.locator('#gallery').evaluate(el=>el.scrollTop);
    await page.getByRole('button',{name:'开始修图',exact:true}).first().click();
    await page.locator('#edit-task-status').waitFor({state:'visible'});
    await page.getByRole('button',{name:/展开修图详情/}).click();
    assert.equal(await page.locator('#edit-task-status [data-edit-task-heading]').textContent(), '修图流程 · 照片 4');
    assert.deepEqual(await page.locator('#edit-task-status [data-edit-step]').evaluateAll(nodes => nodes.map(node => ({
      step: node.dataset.editStep,
      current: node.classList.contains('current'),
      done: node.classList.contains('done'),
      text: node.textContent.replace(/\s+/g, ' ').trim(),
    }))), [
      {step:'prepare', current:false, done:true, text:'1原片已整理已移到已修原片，并已在 Photoshop 中打开。'},
      {step:'edit', current:true, done:false, text:'2保存工程同名 PSD、PSB 或 TIFF 自动收取。仅跟踪 RAW 旁的 XMP。'},
      {step:'export', current:false, done:false, text:'3导出一张成片导出 JPEG、PNG 或 WebP 到指定目录，应用会自动收取。'},
    ]);
    assert.ok(await page.locator('#edit-task-status [data-edit-step]').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().width >= 240)));
    await page.screenshot({path:artifact('edit-task-guidance.png')});
    assert.equal(await page.locator('.photo[data-id=p4]').count(),0);
    assert.equal(await page.evaluate(()=>fixture.starts[0].context.scroll_top),scroll);
    assert.equal(await page.evaluate(()=>fixture.starts[0].context.ratingFilter),'min:3');
    assert.equal(await page.evaluate(()=>fixture.starts[0].context.stackMode),'flat');
    await page.locator('[data-stage=edited]').click();
    await page.evaluate(()=>{fixture.photos.find(p=>p.id==='p4').primary_export_id='finished';fixture.task=null});
    await page.waitForFunction(()=>document.querySelector('[data-stage=pending]').classList.contains('active'));
    assert.equal(await page.locator('#gallery').evaluate(el=>el.scrollTop),scroll);
    assert.equal(await page.evaluate(async()=>(await import('/store.js')).state.ratingFilter),'min:3');
    assert.equal(await page.locator('#viewer').evaluate(el=>el.open),false);
    assert.equal(await page.locator('.photo.checked').count(),0);
    await page.locator('.photo[data-id=p5]').click();
    await page.getByRole('button',{name:'开始修图',exact:true}).first().click();
    await page.evaluate(()=>{fixture.task.state='needs_confirmation';fixture.task.candidates=['C:/导出/a.jpg','C:/导出/b.jpg']});
    await page.getByRole('button',{name:/展开修图详情/}).click();
    await page.getByRole('button',{name:'选择成片',exact:true}).click();
    assert.match(await page.locator('#edit-task-status [data-edit-step=export]').textContent(), /发现多张成片，请选择要收取的一张/);
    assert.equal(await page.locator('#edit-task-status [data-edit-step=export]').evaluate(node => node.classList.contains('current')), true);
    assert.deepEqual(await page.evaluate(()=>fixture.confirmed),[]);
    await page.getByRole('button',{name:'都不收取，继续等待',exact:true}).click();
    await page.waitForFunction(()=>fixture.ignored===fixture.task.id && !document.querySelector('#modal').open);
    await page.evaluate(()=>{fixture.task.state='needs_confirmation';fixture.task.candidates=['C:/导出/a.jpg']});
    await page.getByRole('button',{name:'选择成片',exact:true}).click();
    assert.match(await page.locator('#modal-content').innerText(),/照片 5/);
    assert.equal(await page.locator('#modal [data-edit-candidate]').count(),1);
    await page.locator('#modal [data-edit-candidate]').first().click();
    await page.waitForFunction(()=>fixture.confirmed.length===1);
    assert.deepEqual(await page.evaluate(()=>fixture.confirmed),['C:/导出/a.jpg']);
    await page.locator('.photo[data-id=p6]').click();
    await page.getByRole('button',{name:'开始修图',exact:true}).first().click();
    await page.evaluate(async()=>{
      const {state}=await import('/store.js');
      state.view='sd'; state.scanId='test-scan';state.ratingFilter='all';
      state.sourcePhotos=[{id:'sd-1',stem:'sd-1',relative_dir:'',files:[{kind:'jpeg',path:'F:/a.jpg'}]}];
      state.sourceFolder='';state.onlySelected=false;
      const {openViewer}=await import('/viewer.js');openViewer('sd-1');
      fixture.task=null;
    });
    await page.waitForFunction(()=>document.querySelector('[data-stage=pending]').classList.contains('active')&&!document.querySelector('#viewer').open);
    const stateAfter=await page.evaluate(async()=>{const {state}=await import('/store.js');return {view:state.view,selected:[...state.selected.library]}});
    assert.equal(stateAfter.view,'library');assert.ok(!stateAfter.selected.includes('sd-1'));
    await page.locator('.photo[data-id=p7]').click();
    await page.getByRole('button',{name:'开始修图',exact:true}).first().click();
    await page.waitForFunction(()=>fixture.task?.photo_id==='p7');
    await page.evaluate(async()=>{const {state}=await import('/store.js');window.state=state;state.scanId='compare-scan';state.sourcePhotos=['source-a','source-b'].map(id=>({id,stem:id,rating:0,relative_dir:'',files:[{kind:'jpeg',path:'F:/'+id+'.jpg'}]}));state.source={path:'F:/'};state.sourceFolder='*';state.ratingFilter='all'});
    await page.locator('[data-view=sd]').click();await page.locator('.photo[data-id=source-a]').click();await page.locator('.photo[data-id=source-b]').click();await page.locator('#compare-selected').click();
    await page.evaluate(()=>{fixture.restoreTransitions=[];let view=state.view;Object.defineProperty(state,'view',{configurable:true,get:()=>view,set:value=>{fixture.restoreTransitions.push({value,compareOpen:document.querySelector('#compare').open,panels:document.querySelectorAll('#compare .compare-panel').length});view=value}});fixture.task=null});
    await page.waitForFunction(()=>state.view==='library'&&!state.editTask);
    const transitions=await page.evaluate(()=>fixture.restoreTransitions.filter(x=>x.value==='library'));
    assert(transitions.length>0,'task completion must restore the library');
    for(const transition of transitions)assert.deepEqual(transition,{value:'library',compareOpen:false,panels:0},'edit completion must close and clean the controller before changing shared scope');
    assert.equal(await page.locator('#compare img[src]').count(),0);assert.equal(await page.locator('#compare').evaluate(d=>d.open),false);
    assert.deepEqual(errors,[]);
    await page.screenshot({path:artifact('edit-task-ui.png')});
    console.log('PASS edit task: start, status, exact return context, explicit candidate collection');
  } catch(e) { await page.screenshot({path:artifact('edit-task-failure.png')}); throw e; }
  finally { await browser.close(); server.close(); }
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
