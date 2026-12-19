const {chromium}=require('playwright'),http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'../pianji/ui');
const server=http.createServer((req,res)=>{const file=path.resolve(root,'.'+new URL(req.url,'http://local').pathname);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();try{res.setHeader('Content-Type',{'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'text/plain');res.end(fs.readFileSync(file))}catch{res.writeHead(404).end()}});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true}),p=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(()=>{const ok=data=>({ok:true,data});window.fixture={task:null,starts:[],marks:[],photos:Array.from({length:12},(_,i)=>({id:'p'+i,stem:'LUMIX_'+i,activity_id:'a',person_id:'u',edited:0,assets:[{id:'f'+i,kind:i===2?'raw':'jpeg',path:'C:/library/'+i+(i===2?'.rw2':'.jpg')}]}))};window.pywebview={api:{get_settings:async()=>ok({library_available:true,library:'C:/library'}),list_activities:async()=>ok([{id:'a',name:'活动'}]),list_people:async()=>ok([{id:'u',name:'人物'}]),list_photos:async()=>ok(fixture.photos),get_preview:async()=>ok({url:null}),get_photo_details:async()=>ok({}),get_edit_task:async()=>ok(fixture.task),start_edit_queue:async(ids,context)=>{fixture.starts.push(ids);fixture.photos.find(p=>p.id===ids[0]).edited=1;fixture.task={id:'task',photo_id:ids[0],state:'watching',export_dir:'C:/输出',return_context:context,queue:{total:ids.length,completed_ids:[],remaining_ids:ids.slice(1)}};return ok(fixture.task)},set_finished:async(ids,value)=>{fixture.marks.push({ids,value});return ok({task_id:'mark'})},get_task:async()=>ok({status:'succeeded',result:{}}),continue_edit_task:async()=>ok({}),open_edit_export_folder:async()=>ok(true),finish_edit_task:async()=>{fixture.task=null;return ok({})}}}});
 try{
  await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);await p.locator('#activities [data-activity=a]').waitFor();await p.locator('[data-view=library]').click();await p.locator('[data-stage=pending]').click();
  await p.locator('.photo[data-id=p0]').click();await p.locator('.photo[data-id=p1]').click();
  await p.getByRole('button',{name:'标记为成片',exact:true}).click();await p.waitForFunction(()=>fixture.marks.length===1);
  assert.deepEqual(await p.evaluate(()=>fixture.marks),[{ids:['p1'],value:true}],'inspector marks just the inspected photo despite multiselection');
  await p.getByRole('button',{name:/按队列修图/}).click();await p.waitForFunction(()=>fixture.task);
  assert.deepEqual(await p.evaluate(()=>fixture.starts),[['p0','p1']]);
  const bar=p.locator('#edit-task-status');await bar.waitFor({state:'visible'});await bar.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{}))));assert((await bar.boundingBox()).height<=62,'collapsed workflow must stay compact');
  const gallery=p.locator('#gallery'),before=await gallery.boundingBox();const barBox=await bar.boundingBox();assert(barBox.y>=before.y+before.height-1,'progress belongs below the gallery');
  await bar.getByRole('button',{name:/展开修图详情/}).click();await p.waitForTimeout(60);
  assert(await p.locator('#edit-task-detail').evaluate(el=>el.getAnimations().some(a=>a.playState==='running')),'expansion has real intermediate animation');
  const beforeReverse=await p.locator('#edit-task-detail').evaluate(el=>+getComputedStyle(el).opacity);
  await bar.getByRole('button',{name:/收起修图详情/}).evaluate(el=>el.click());
  const afterReverse=await p.locator('#edit-task-detail').evaluate(el=>+getComputedStyle(el).opacity);
  assert(Math.abs(beforeReverse-afterReverse)<.12,'rapid collapse must start at its displayed opacity rather than jump to fully open');
  await bar.getByRole('button',{name:/展开修图详情/}).evaluate(el=>el.click());
  await p.waitForTimeout(300);
  const after=await gallery.boundingBox();assert(Math.abs(before.height-after.height)<1,'expanded detail overlays rather than squeezes the grid');
  assert.match(await bar.textContent(),/LUMIX_1/,'expanded queue identifies the next photo');
  await p.evaluate(()=>{fixture.card=document.querySelector('.photo');fixture.task.error='导出目录暂不可用';fixture.task.state='error'});await p.waitForFunction(()=>document.querySelector('#edit-task-status').textContent.includes('导出目录暂不可用'));
  assert(await p.evaluate(()=>fixture.card===document.querySelector('.photo')),'task polling must not rebuild the gallery for status-only changes');
  await bar.getByRole('button',{name:/收起修图详情/}).click();await p.waitForTimeout(220);assert(await p.locator('#edit-task-detail').isHidden());
  assert.deepEqual(errors,[]);console.log('PASS edit progress single mark scope, sequential queue launch, bottom overlay motion and stable gallery');
 }finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
