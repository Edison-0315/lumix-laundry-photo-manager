// Actual UI modules; isolate only the native bridge and the demonstration data.
const {chromium}=require('playwright'),http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'../pianji/ui');
const server=http.createServer((req,res)=>{const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();try{res.setHeader('Content-Type',{'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file))}catch{res.writeHead(404).end()}});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true}),failures=[];
 async function check(name,fn){
  const p=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{
   const ok=data=>({ok:true,data}),url='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#345566"/></svg>');
   window.fixture={calls:[],photos:Array.from({length:25},(_,i)=>({id:'p'+i,stem:'LUMIX_'+i,activity_id:'a',person_id:'person',rating:0,identity_ids:['identity'],assets:[{id:'jpeg'+i,kind:'jpeg',path:'C:/demo/'+i+'.jpg'},...Array.from({length:i===0?8:0},(_,v)=>({id:'export'+v,kind:'export',path:'C:/demo/0-v'+v+'.jpg'}))]}))};
   const call=(name,data)=>async()=>{fixture.calls.push(name);return ok(data)};
   window.pywebview={api:{get_settings:call('settings',{library_available:true,library:'C:/demo/library',thumbnail_size:240,review_filters:[]}),list_activities:call('activities',[{id:'a',name:'演示活动'}]),list_people:call('people',[{id:'person',activity_id:'a',name:'人物一'}]),list_photos:call('photos',fixture.photos),list_identities:call('identities',[{id:'identity',name:'人物一',count:25,person_ids:['person'],cover_photo_id:'p0'}]),get_preview:call('preview',{url}),get_photo_details:call('details',{files:[]}),review_state:async()=>{fixture.calls.push('reviews');if(fixture.holdReviews)return new Promise(resolve=>fixture.resolveReview=data=>resolve(ok(data)));return ok({ratings:{},stacks:[],errors:[]})},rate_photos:call('rate',{}),edit_stack:call('stack',{}),suggest_stacks:call('suggest',{}),save_review_filters:call('filters',[]),save_settings:call('save',{})}};
  });
  try{await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);await p.locator('#activities [data-activity]').first().waitFor();await p.waitForTimeout(100);await fn(p);assert.deepEqual(errors,[]);console.log('PASS '+name)}catch(e){failures.push(name+': '+e.message);console.error('FAIL '+name+': '+e.message)}finally{await p.close()}
 }
 await check('photo context menu survives unrelated inspector scroll, gallery scroll closes it',async p=>{
  await p.locator('#all-photos').click();await p.locator('.photo').first().click();await p.waitForTimeout(100);
  const old=await p.locator('#inspector').evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop});assert(old>300,'fixture must scroll the real inspector');
  await p.waitForTimeout(80);await p.locator('.photo').nth(1).click({button:'right'});await p.waitForTimeout(100);
  assert((await p.locator('#inspector').evaluate(el=>el.scrollTop))<old,'shorter inspector must reproduce a scroll event');
  assert.equal(await p.getByRole('menu').count(),1,'unrelated inspector refresh must not close the new photo menu');
  await p.locator('#gallery').evaluate(el=>el.scrollTop=100);await p.waitForTimeout(150);
  assert.equal(await p.getByRole('menu').count(),0,'scrolling the originating photo surface must dismiss its menu');
 });
 await check('identity index and identity navigation reuse the loaded catalog and animate',async p=>{
  await p.locator('[data-view=library]').click();await p.waitForTimeout(350);await p.evaluate(()=>fixture.calls=[]);
  await p.locator('#people-identities').click();await p.waitForTimeout(60);
  assert.equal(await p.locator('.identity-folder').count(),1);
  let calls=await p.evaluate(()=>fixture.calls.filter(n=>['settings','activities','identities','photos','reviews'].includes(n)));
  assert.deepEqual(calls,[],'navigation must not re-read the catalog');
  assert(await p.locator('#gallery').evaluate(el=>el.getAnimations().some(a=>a.playState==='running')),'identity entry must have a live transition');
  await p.waitForTimeout(300);await p.locator('.identity-folder').click();
  await p.locator('#people-identities').click();assert.equal(await p.locator('.identity-folder.checked').count(),1,'repeated index click must keep folder selection');
  await p.locator('#identities [data-identity]').first().click();await p.waitForTimeout(60);
  assert.equal(await p.locator('.photo').count(),25);
  calls=await p.evaluate(()=>fixture.calls.filter(n=>['settings','activities','identities','photos','reviews'].includes(n)));
  assert.deepEqual(calls,[],'opening an existing identity must reuse the current snapshot');
  await p.locator('#people-all').click();await p.waitForTimeout(60);
  assert.equal(await p.locator('.person-folder').count(),1);
  calls=await p.evaluate(()=>fixture.calls.filter(n=>['settings','activities','identities','photos','reviews'].includes(n)));
  assert.deepEqual(calls,[],'returning to activity people must not reload the full catalog');
 });
 await check('returning to a scanned source keeps cards when review sync is unchanged',async p=>{
  await p.evaluate(async()=>{const {state}=await import('/store.js');state.scanId='scanned';state.source={path:'F:/DCIM'};state.sourceFolder='*';state.sourcePhotos=fixture.photos.map((p,i)=>({id:'s'+i,stem:p.stem,rating:0,files:[{id:'sf'+i,kind:'jpeg',path:'F:/DCIM/'+i+'.jpg'}],relative_dir:''}));});
  await p.locator('[data-view=library]').click();await p.waitForTimeout(350);
  for(let i=0;i<3;i++){
   await p.evaluate(()=>{fixture.holdReviews=true;fixture.resolveReview=null});
   await p.locator('[data-view=sd]').click();await p.waitForFunction(()=>Boolean(fixture.resolveReview));
   await p.waitForFunction(()=>document.querySelectorAll('#gallery .photo').length===25&&!document.querySelector('#gallery').hasAttribute('aria-busy'));
   await p.evaluate(()=>{fixture.firstCard=document.querySelector('.photo');fixture.childChanges=0;fixture.observer=new MutationObserver(records=>{fixture.childChanges+=records.filter(r=>r.type==='childList'&&r.target===document.querySelector('#gallery')).length});fixture.observer.observe(document.querySelector('#gallery'),{childList:true})});
   await p.evaluate(()=>fixture.resolveReview({ratings:{},stacks:[],errors:[]}));await p.waitForTimeout(120);
   assert(await p.evaluate(()=>fixture.firstCard===document.querySelector('.photo')),'unchanged review response must not replace the source cards during navigation');
   assert.equal(await p.evaluate(()=>fixture.childChanges),0,'unchanged review response must not rebuild the grid');
   await p.evaluate(()=>{fixture.observer.disconnect();fixture.holdReviews=false});
   await p.locator('[data-view=library]').click();await p.waitForTimeout(300);
  }
  await p.evaluate(()=>{fixture.holdReviews=true;fixture.resolveReview=null});await p.locator('[data-view=sd]').click();await p.waitForFunction(()=>Boolean(fixture.resolveReview));
  await p.evaluate(()=>fixture.resolveReview({ratings:{s0:5},stacks:[],errors:[]}));
  await p.waitForFunction(()=>document.querySelector('.photo[data-id=s0] [data-rating="5"]')?.getAttribute('aria-pressed')==='true');
  assert.equal(await p.locator('.photo').count(),25,'changed ratings still publish to the source UI');
 });
 await browser.close();server.close();if(failures.length){console.error(failures.join('\n'));process.exitCode=1}
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
