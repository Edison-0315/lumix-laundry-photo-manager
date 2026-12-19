// Real library manager and navigation, with a native library switch ahead of delayed get_settings.
const {chromium}=require('playwright'),http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'../pianji/ui'),artifact=require('./helpers/artifact.cjs');
const server=http.createServer((req,res)=>{const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();try{res.setHeader('Content-Type',{'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'text/plain');res.end(fs.readFileSync(file))}catch{res.writeHead(404).end()}});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true});let failures=[];
 async function check(name,run){
  const p=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{
   const ok=data=>({ok:true,data});
   window.fixture={library:'C:/old',ratings:{'C:/old':{a:0,b:0,c:0,d:0},'C:/new':{a:0,b:0,c:0,d:0}},pending:[],settingsPending:[],changes:[],writes:[],delayRatings:false,delaySettings:false,delayPeople:false,peoplePending:[],cancelChoice:false,failRatings:false};
   const photos=()=>['a','b','c','d'].map(id=>({id,stem:id,activity_id:'act',person_id:'u',rating:fixture.ratings[fixture.library]?.[id]||0,edited:0,assets:[{kind:'jpeg',path:fixture.library+'/'+id+'.jpg'}]}));
   const settings=()=>({library_available:Boolean(fixture.library),library:fixture.library,review_filters:[{id:'saved-a',name:'活动 A 的人物',activity:'act',person:'u',stage:'pending',stackMode:'flat'}]});
   const people=id=>id==='other'?[{id:'b-person',name:'B人物'}]:[{id:'u',name:'A人物'},{id:'u2',name:'A另一个人物'}];
   const change=(kind,target)=>{fixture.changes.push({kind,writes:fixture.writes.length});fixture.library=target;return ok({path:target})};
   window.pywebview={api:{
    get_settings:async()=>{const result=ok(settings());if(fixture.delaySettings&&fixture.library!=='C:/old')return new Promise(resolve=>fixture.settingsPending.push(()=>resolve(result)));return result},
    list_activities:async()=>ok([{id:'act',name:'活动A'},{id:'other',name:'活动B'}]),
    list_people:async id=>{const result=ok(people(id));if(fixture.delayPeople&&id==='act'){fixture.delayPeople=false;return new Promise(resolve=>fixture.peoplePending.push(()=>resolve(result)))}return result},
    list_photos:async()=>ok(photos()),get_preview:async()=>ok({url:null}),get_photo_details:async()=>ok({}),
    review_state:async()=>ok({ratings:{...fixture.ratings[fixture.library]},stacks:[],errors:[],restore_task_id:null}),
    rate_photos:async(ids,value)=>{const target=fixture.library;fixture.writes.push({target,ids,value});const result=()=>{if(!target)return {ok:false,error:{message:'当前未打开照片库'}};if(fixture.failRatings)return {ok:false,error:{message:'测试写入失败'}};ids.forEach(id=>fixture.ratings[target][id]=value);return ok({ratings:{...fixture.ratings[target]},stacks:[],errors:[],restore_task_id:null})};if(fixture.delayRatings)return new Promise(resolve=>fixture.pending.push(()=>resolve(result())));return result()},
    edit_stack:async()=>ok({ratings:{},stacks:[],errors:[]}),suggest_stacks:async()=>ok({task_id:'job'}),save_review_filters:async f=>ok(f),
    list_libraries:async()=>ok([{path:'C:/old',name:'old',current:fixture.library==='C:/old',available:true},{path:'C:/new',name:'new',current:fixture.library==='C:/new',available:true}]),
    open_library:async target=>change('recent',target),choose_library:async()=>fixture.cancelChoice?ok(null):change('existing','C:/new'),choose_library_parent:async()=>ok({path:'C:/',token:'parent'}),create_library:async()=>change('create','C:/new'),
    inspect_library_delete:async target=>ok({path:target,name:'old',token:'delete-token',photo_count:4,file_count:4,bytes:1}),delete_library:async()=>change('delete',null)
   }};
  });
  try{await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);await p.locator('#activities [data-activity=act]').waitFor();await p.evaluate(async()=>window.state=(await import('/store.js')).state);await p.locator('[data-view=library]').click();await run(p);assert.deepEqual(errors,[]);console.log('PASS culling sessions '+name)}catch(e){console.error('FAIL culling sessions '+name+': '+e.message);failures.push(name+': '+e.message);await p.screenshot({path:artifact('culling-session-'+name.replace(/\W/g,'-')+'.png')})}finally{await p.close()}
 }
 async function startBatch(p){await p.locator('[data-stage=pending]').click();await p.locator('#select-all').click();await p.evaluate(()=>{fixture.delayRatings=true;fixture.delaySettings=true});await p.locator('#batch-rating').selectOption('5');await p.waitForFunction(()=>fixture.pending.length===2)}
 async function chooseChange(p,kind){await p.locator('#choose-library').click();const modal=p.locator('#modal');if(kind==='recent')await modal.locator('.library-row').filter({hasText:'C:/new'}).getByRole('button',{name:'打开',exact:true}).click();if(kind==='existing')await modal.getByRole('button',{name:'打开已有照片库',exact:true}).click();if(kind==='create'){await modal.getByRole('button',{name:'新建照片库',exact:true}).click();await modal.getByRole('button',{name:'选择保存位置',exact:true}).click();await modal.getByRole('button',{name:'创建并打开',exact:true}).click()}if(kind==='delete'){await modal.locator('.library-row').filter({hasText:'C:/old'}).getByRole('button',{name:'删除照片库…',exact:true}).click();await p.getByLabel('输入照片库名称确认删除').fill('old');await modal.getByRole('button',{name:'移到系统回收站',exact:true}).click()}}
 for(const kind of ['recent','existing','create','delete'])await check(kind+' drains the old queue before native mutation',async p=>{
  await startBatch(p);await chooseChange(p,kind);
  for(let i=0;i<3;i++){await p.evaluate(()=>fixture.pending.splice(0).forEach(resolve=>resolve()));await p.waitForTimeout(40)}
  await p.waitForFunction(()=>fixture.changes.length===1&&fixture.settingsPending.length===1);
  assert.equal(await p.evaluate(()=>state.settings.library),'C:/old','get_settings is still delayed; frontend path must not be advanced by the test');
  assert.deepEqual(await p.evaluate(()=>fixture.writes.map(w=>w.target)),['C:/old','C:/old','C:/old','C:/old'],'every queued rating must reach its original library');
  assert.deepEqual(await p.evaluate(()=>fixture.ratings['C:/new']),{a:0,b:0,c:0,d:0});
  assert.equal(await p.evaluate(()=>fixture.changes[0].writes),4,'native library mutation must start after all old writes');
  await p.evaluate(()=>fixture.settingsPending.shift()());await p.waitForTimeout(40);
 });
 await check('failed old writes prevent native switch and keep retry visible',async p=>{await startBatch(p);await p.evaluate(()=>fixture.failRatings=true);await chooseChange(p,'recent');for(let i=0;i<3;i++){await p.evaluate(()=>fixture.pending.splice(0).forEach(resolve=>resolve()));await p.waitForTimeout(40)}assert.equal(await p.evaluate(()=>fixture.changes.length),0);assert.match(await p.locator('#modal .field-error').textContent(),/4.*未保存/);await p.locator('#modal').getByRole('button',{name:'关闭',exact:true}).click();await p.locator('#review-retry').waitFor();await p.evaluate(()=>{fixture.failRatings=false;fixture.delayRatings=false});await p.locator('#review-retry').click();await p.waitForFunction(()=>document.querySelector('#review-status').textContent.includes('已保存'))});
 await check('native close hook counts queued pending errors and saved edits',async p=>{
  await startBatch(p);
  assert.equal(await p.evaluate(()=>window.__pianjiUnsavedRatings()),4,'two native requests plus two queued must count as four');
  await p.evaluate(()=>fixture.failRatings=true);
  for(let i=0;i<3;i++){await p.evaluate(()=>fixture.pending.splice(0).forEach(resolve=>resolve()));await p.waitForTimeout(40)}
  assert.equal(await p.evaluate(()=>window.__pianjiUnsavedRatings()),4,'failed edits must remain unsaved');
  await p.evaluate(()=>{fixture.failRatings=false;fixture.delayRatings=false});await p.locator('#review-retry').click();
  await p.waitForFunction(()=>window.__pianjiUnsavedRatings()===0);
 });
 await check('cancelled native picker releases the rating gate',async p=>{await p.evaluate(()=>fixture.cancelChoice=true);await chooseChange(p,'existing');await p.waitForTimeout(30);await p.locator('#modal').getByRole('button',{name:'关闭',exact:true}).click();await p.locator('[data-stage=pending]').click();await p.locator('.photo[data-id=a] [data-rating="3"]').click();await p.waitForFunction(()=>fixture.ratings['C:/old'].a===3)});
 for(const destination of ['activity','person','stage'])await check('late saved filter yields to newer '+destination+' navigation',async p=>{
  await p.evaluate(()=>fixture.delayPeople=true);await p.locator('#saved-review-filters').selectOption('saved-a');await p.waitForFunction(()=>fixture.peoplePending.length===1);
  if(destination==='activity'){await p.locator('#activities [data-activity=other]').click();await p.waitForFunction(()=>state.activity==='other'&&state.people[0]?.id==='b-person')}
  if(destination==='person')await p.locator('#people [data-person=u2]').click();
  if(destination==='stage')await p.locator('[data-stage=edited]').click();
  const expected=await p.evaluate(()=>({activity:state.activity,person:state.person,stage:state.stage,browse:state.browse,people:state.people.map(p=>p.id)}));
  await p.evaluate(()=>fixture.peoplePending.shift()());await p.waitForTimeout(50);
  assert.deepEqual(await p.evaluate(()=>({activity:state.activity,person:state.person,stage:state.stage,browse:state.browse,people:state.people.map(p=>p.id)})),expected,'late saved filter must not overwrite the later destination');
 });
 await browser.close();server.close();if(failures.length)throw Error(failures.join('\n'));console.log('PASS all culling session checks');
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
