const {chromium}=require('playwright'),http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const artifact=require('./helpers/artifact.cjs');
const root=path.resolve(__dirname,'../pianji/ui');
const server=http.createServer((req,res)=>{const f=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);if(!f.startsWith(root+path.sep)){res.writeHead(403).end();return}try{res.setHeader('Content-Type',{'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(f)]||'application/octet-stream');res.end(fs.readFileSync(f))}catch{res.writeHead(404).end()}});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true}),failures=[];
 async function check(name,fn,options={}){
  const p=await browser.newPage({viewport:{width:1440,height:960},...options});p.setDefaultTimeout(5000);const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{
   const ok=data=>({ok:true,data}),url='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#35586a"/><circle cx="250" cy="160" r="120" fill="#a77a59"/></svg>');
   window.fixture={photos:Array.from({length:18},(_,i)=>({id:'p'+i,activity_id:'a',person_id:i<9?'u':'m',stem:'LUMIX_'+i,rating:0,captured_at:'2026-11-11T12:00:00',assets:[{id:'f'+i,kind:i%2?'raw':'jpeg',path:'C:/fixture/'+i+'.jpg'}]}))};
   window.pywebview={api:{get_settings:async()=>ok({library_available:true,library:'C:/fixture/library',thumbnail_size:240}),list_activities:async()=>ok([{id:'a',name:'漫展'}]),list_people:async()=>ok([{id:'u',activity_id:'a',name:'待分类',role:'unclassified'},{id:'m',activity_id:'a',name:'人物 A'}]),list_photos:async()=>ok(fixture.photos),get_preview:async()=>ok({url}),get_photo_details:async()=>ok({files:[],camera:'DC-S5M2'}),save_settings:async()=>ok({})}};
  });
  try{await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);await p.locator('#choose-source:not([disabled])').waitFor();await p.evaluate(async()=>window.state=(await import('/store.js')).state);await p.waitForTimeout(400);await fn(p);assert.deepEqual(errors,[]);console.log('PASS motion '+name)}catch(e){failures.push(name+': '+e.message);console.error('FAIL motion '+name+': '+e.message);await p.screenshot({path:artifact('motion-'+name.replace(/\W/g,'-')+'.png')})}finally{await p.close()}
 }
 const frames=async(p,selector,action,duration=360)=>{
  const clickTarget=typeof action==='string'?action:null;
  await p.evaluate(({selector,duration,clickTarget})=>{window.motionFrames=[];window.motionDone=false;const start=performance.now();function tick(t){const n=document.querySelector(selector),s=getComputedStyle(n),b=n.getBoundingClientRect();motionFrames.push({t:t-start,opacity:+s.opacity,transform:s.transform,x:b.x,y:b.y,width:b.width,height:b.height});if(t-start<duration)requestAnimationFrame(tick);else motionDone=true}requestAnimationFrame(tick);if(clickTarget)document.querySelector(clickTarget).click()},{selector,duration,clickTarget});
  if(!clickTarget)await action();await p.waitForFunction(()=>motionDone);return p.evaluate(()=>motionFrames);
 };
 const photos=async p=>{await p.locator('#all-photos').click();await p.locator('.photo').first().waitFor();await p.waitForFunction(()=>!document.querySelector('#gallery').hasAttribute('aria-busy'));await p.waitForTimeout(360)};
 await check('one top navigation lens traverses all three destinations',async p=>{
  assert.equal(await p.locator('.sidebar nav #all-photos').count(),1,'all three destinations must share one navigation coordinate space');
  const initial=await p.locator('.sidebar nav > .sidebar-selection').boundingBox();
  const f=await frames(p,'.sidebar nav > .sidebar-selection','#all-photos',700);
  const target=await p.locator('#all-photos').boundingBox();fs.writeFileSync(artifact('top-nav-frames.json'),JSON.stringify({initial,target,frames:f},null,2));assert.equal(await p.locator('.sidebar nav .active').count(),1,'only the real destination is active');
  assert(Math.abs(f.at(-1).y-target.y)<1);
  // The native frame-budget checks measure actual frame delivery. Here sample
  // the timeline itself so a stalled headless browser cannot hide its geometry.
  const travel=await p.evaluate(async()=>{
   const lens=document.querySelector('.sidebar nav > .sidebar-selection');
   const animate=lens.animate;
   const started=new Promise(resolve=>{
    const timer=setTimeout(()=>resolve(null),2500);
    lens.animate=function(...args){
     const motion=animate.apply(this,args);motion.pause();clearTimeout(timer);resolve(motion);return motion;
    };
   });
   document.querySelector('[data-view=sd]').click();
   const motion=await started;delete lens.animate;
   if(!motion)return [];
   const duration=motion.effect.getTiming().duration;
   const positions=[0,.15,.3,.45,.6,.75,1].map(progress=>{
    motion.currentTime=duration*progress;
    return lens.getBoundingClientRect().y;
   });
   motion.finish();return positions;
  });
  assert.equal(travel.length,7,'glass lens needs a continuous animation timeline');
  assert(travel.slice(1).every((y,i)=>y<travel[i]),'glass lens must travel through distinct intermediate positions');
  assert(Math.abs(travel[0]-target.y)<1&&Math.abs(travel.at(-1)-initial.y)<1);
  await p.locator('#all-photos').click();await p.waitForTimeout(340);
  await p.locator('[data-view=library]').click();await p.waitForTimeout(65);const before=await p.locator('.sidebar nav > .sidebar-selection').boundingBox();await p.locator('#all-photos').click();const after=await p.locator('.sidebar nav > .sidebar-selection').boundingBox();assert(Math.abs(after.y-before.y)<25,'reverse must not teleport');
  await p.waitForTimeout(700);assert.equal(await p.locator('.sidebar nav .active').count(),1);
 });
 await check('selection has intermediate motion without changing layout or delaying multi select',async p=>{
  await photos(p);const bounds=await p.locator('.photo').first().boundingBox();
  const f=await frames(p,'.photo[data-id=p0] .picture',()=>p.locator('.photo[data-id=p0]').click());
  assert(new Set(f.map(v=>v.transform)).size>=3,'photo selection needs real intermediate scale frames');
  const after=await p.locator('.photo').first().boundingBox();assert.deepEqual(after,bounds,'card geometry must remain stable');
  await p.locator('.photo[data-id=p1]').click();assert.equal(await p.locator('.photo.checked').count(),2);await p.locator('.photo[data-id=p0]').dblclick();assert.equal(await p.locator('.photo.checked').count(),2);await p.locator('#viewer-close').click();
  await p.waitForTimeout(280);await p.screenshot({path:artifact('motion-feedback-1440.png')});
 });
 await check('selection cancel reverses and settles with immediate model state',async p=>{
  await photos(p);await p.evaluate(()=>document.querySelector('.photo[data-id=p0]').click());await p.waitForTimeout(55);
  const f=await frames(p,'.photo[data-id=p0] .picture',async()=>{await p.evaluate(()=>document.querySelector('.photo[data-id=p0]').click());assert.equal(await p.evaluate(()=>state.selected.library.has('p0')),false)});
  assert(new Set(f.map(v=>v.transform)).size>=3,'deselect should settle from presentation');assert.equal(f.at(-1).transform,'matrix(1, 0, 0, 1, 0, 0)');
 });
 await check('folder selection animates artwork and preserves selection on enter',async p=>{
  await p.locator('[data-view=library]').click();await p.locator('.folder-card').first().waitFor();await p.waitForTimeout(360);
  const folder=p.locator('.folder-card').first(),bounds=await folder.boundingBox();const f=await frames(p,'.folder-card .folder-art',()=>folder.click());assert(new Set(f.map(v=>v.transform)).size>=3,'folder artwork needs selection feedback');assert.deepEqual(await folder.boundingBox(),bounds);
  await folder.dblclick();await p.locator('.photo').first().waitFor();await p.locator('#back').click();await p.locator('.folder-card').first().waitFor();assert.equal(await p.locator('.folder-card.checked').count(),1);
 });
 await check('top destinations dissolve over fixed glass without blocking input',async p=>{
  for(const target of ['[data-view=library]','#all-photos','[data-view=sd]']){
   const f=await frames(p,'#workspace-dissolve',async()=>{
    await p.locator(target).click();
    const live=await p.locator('main').evaluate(main=>{
     const cover=main.querySelector('#workspace-dissolve'),r=cover.getBoundingClientRect(),control=main.querySelector('#select-all'),b=control.getBoundingClientRect();
     return {allCovered:r.width>=main.clientWidth&&r.height>=main.clientHeight,
       hit:document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest('#select-all')===control,
       opacity:getComputedStyle(main).opacity,transform:getComputedStyle(main).transform};
    });
    assert.deepEqual(live,{allCovered:true,hit:true,opacity:'1',transform:'none'});
   });
   assert(f.some(v=>v.opacity>.1),'whole main must transition for '+target);
   assert(new Set(f.filter(v=>v.opacity>0&&v.opacity<.4).map(v=>v.opacity)).size>=3);
   assert.equal(f.at(-1).opacity,0);
  }
  await p.locator('#all-photos').click();await p.waitForTimeout(35);await p.locator('[data-view=sd]').click();await p.locator('[data-view=library]').click();await p.waitForTimeout(650);assert.equal(await p.locator('[data-view=library]').evaluate(n=>n.classList.contains('active')),true);assert.equal(await p.locator('#sidebar-details').evaluate(n=>n.hidden||n.inert),false);
 });
 await check('filter result and inspector updates have local feedback without replay on refresh',async p=>{
  await photos(p);const f=await frames(p,'#gallery',()=>p.locator('#format-filter').selectOption('raw'));assert(f.some(v=>v.opacity<.98),'filter results need local continuity feedback');assert.equal(await p.locator('.photo').count(),9);
  const g=await frames(p,'#inspector',()=>p.locator('.photo[data-id=p1]').click());assert(g.some(v=>v.opacity<.98),'inspector must acknowledge new photo');await p.evaluate(async()=>{const {syncSelection}=await import('/gallery.js');syncSelection()});assert.equal(await p.locator('#inspector').evaluate(n=>n.getAnimations().length),0,'same selection refresh must not replay');
 });
 await check('aggregate activity and person filters animate their results',async p=>{
  await photos(p);const a=await frames(p,'#gallery',()=>p.locator('#all-photos-activity-filter').selectOption('a'));assert(a.some(v=>v.opacity<.98),'activity filter needs local result continuity');
  const b=await frames(p,'#gallery',()=>p.locator('#all-photos-person-filter').selectOption('person:m'));assert(b.some(v=>v.opacity<.98),'person filter needs local result continuity');assert.equal(await p.locator('.photo').count(),9);
 });
 await check('toast and task surfaces animate both directions and latest toast survives',async p=>{
  for(const id of ['toast','taskbar']){
   const f=await frames(p,'#'+id,()=>p.evaluate(id=>{const n=document.getElementById(id);if(id==='toast')n.textContent='完成';n.hidden=false},id),280);assert(f.some(v=>v.opacity>0&&v.opacity<.98),id+' entrance needs intermediate opacity');
   await p.evaluate(id=>document.getElementById(id).hidden=true,id);const exit=await p.locator('#'+id).evaluate(n=>({hidden:n.hidden,painted:n.getBoundingClientRect().height}));assert(exit.hidden&&exit.painted>0,id+' exit keeps the painted surface briefly, state already hidden');await p.waitForTimeout(260);assert.equal(await p.locator('#'+id).evaluate(n=>n.getBoundingClientRect().height),0);
  }
  await p.evaluate(async()=>{const {toast}=await import('/store.js');toast('旧提示');toast('新提示')});assert.equal(await p.locator('#toast').textContent(),'新提示');
  await p.evaluate(()=>document.querySelector('#taskbar').hidden=false);await p.waitForTimeout(45);await p.evaluate(()=>document.querySelector('#taskbar').hidden=true);await p.waitForTimeout(30);await p.evaluate(()=>document.querySelector('#taskbar').hidden=false);await p.waitForTimeout(240);assert.equal(await p.locator('#taskbar').evaluate(n=>({hidden:n.hidden,opacity:getComputedStyle(n).opacity})).then(v=>v.hidden||v.opacity!=='1'),false,'rapid re-entry keeps the current task visible');
 });
 await check('menu dismissal releases input during its visual exit',async p=>{
  await photos(p);await p.locator('.photo[data-id=p0]').click({button:'right'});const menu=p.getByRole('menu');await menu.waitFor();assert(await menu.getByRole('menuitem',{name:'查看大图',exact:true}).isEnabled());await p.keyboard.press('Escape');assert.equal(await p.getByRole('menu').count(),0);const exit=await p.locator('.context-menu').evaluate(n=>({inert:n.inert,pointer:getComputedStyle(n).pointerEvents}));assert(exit.inert&&exit.pointer==='none');await p.waitForTimeout(180);assert.equal(await p.locator('.context-menu').count(),0);
 });
 await check('800 photo bulk selection settles and drag remains direct',async p=>{
  await p.evaluate(()=>{fixture.photos=Array.from({length:800},(_,i)=>({...fixture.photos[i%18],id:'p'+i,stem:'LUMIX_'+i}));});await p.evaluate(async()=>{const {state}=await import('/store.js');state.photos=fixture.photos});await photos(p);
  const stats=await p.evaluate(async()=>{
   const intervals=[];let last=performance.now(),done=false;function tick(t){intervals.push(t-last);last=t;if(!done)requestAnimationFrame(tick)}requestAnimationFrame(tick);
   const start=performance.now();document.querySelector('#select-all').click();const mutationMs=performance.now()-start;
   await new Promise(requestAnimationFrame);const animated=[...new Set(document.getAnimations().map(a=>a.effect?.target?.closest?.('.photo')).filter(Boolean))];const offscreenAnimated=animated.filter(n=>!n.classList.contains('motion-visible')).length;
   await new Promise(r=>setTimeout(r,320));done=true;return {mutationMs,intervals,chosen:state.selected.library.size,photos:document.querySelectorAll('.photo').length,animatedCards:animated.length,visibleCards:document.querySelectorAll('.photo.motion-visible').length,offscreenAnimated};
  });
  fs.writeFileSync(artifact('motion-800-photo-timing.json'),JSON.stringify(stats,null,2));assert.equal(stats.chosen,800);assert.equal(stats.photos,800);assert(stats.mutationMs<100,'bulk motion must not add a long input lock');assert.equal(stats.offscreenAnimated,0,'offscreen cards must never create selection animations');assert(stats.animatedCards>0&&stats.animatedCards<=stats.visibleCards,'animate visible selected cards only');
  await p.locator('#select-all').click();await p.waitForTimeout(220);const box=await p.locator('#gallery').boundingBox();await p.mouse.move(box.x+4,box.y+4);await p.mouse.down();await p.mouse.move(box.x+Math.min(450,box.width-8),box.y+180,{steps:12});const during=await p.locator('.photo.checked').count();assert(during>0,'drag updates selection before release');await p.mouse.up();assert.equal(await p.locator('.photo.checked').count(),during);
 });
 await check('pending folder capture cannot overwrite a newer top navigation',async p=>{
  await p.locator('[data-view=library]').click();await p.locator('.folder-card').first().waitFor();await p.waitForTimeout(350);
  await p.evaluate(()=>{const original=document.startViewTransition.bind(document);document.startViewTransition=update=>original(async()=>{await new Promise(resolve=>window.releaseCapture=resolve);return update()});const read=pywebview.api.list_photos;pywebview.api.list_photos=()=>new Promise(resolve=>window.releasePhotos=async()=>resolve(await read()))});
  await p.locator('.folder-card').first().dblclick();await p.waitForFunction(()=>window.releaseCapture);await p.locator('[data-view=sd]').click();await p.evaluate(()=>releaseCapture());await p.waitForTimeout(80);assert.equal(await p.evaluate(()=>state.view),'sd','latest back navigation wins before its refresh completes');await p.waitForTimeout(220);assert.equal(await p.evaluate(()=>state.view),'sd');
 });
 await check('small window and forced colors retain targets and feedback',async p=>{
  await p.setViewportSize({width:1040,height:720});await photos(p);await p.locator('.photo').first().click();await p.emulateMedia({forcedColors:'active'});assert.equal(await p.locator('.photo.checked').count(),1);assert(await p.locator('#all-photos').isVisible());assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);const colors=await p.locator('.photo.checked .pick').evaluate(n=>({background:getComputedStyle(n).backgroundColor,foreground:getComputedStyle(n.querySelector('svg')).color}));assert.notEqual(colors.background,colors.foreground,'selection tick needs contrast in forced colors');assert(await p.locator('.photo.checked .pick').evaluate(n=>getComputedStyle(n).forcedColorAdjust==='none'),'native button color remapping must not erase the selected tick');await p.screenshot({path:artifact('motion-feedback-1040.png')});
 });
 await browser.close();server.close();assert.equal(failures.length,0,failures.join('\n'));console.log('PASS all motion feedback checks');
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
