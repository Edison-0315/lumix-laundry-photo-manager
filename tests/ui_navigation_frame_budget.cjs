const {chromium}=require('playwright'),http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const artifact=require('./helpers/artifact.cjs'),root=path.resolve(process.env.NAV_ROOT||path.join(__dirname,'../pianji/ui'));
const server=http.createServer((req,res)=>{const f=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);if(!f.startsWith(root+path.sep)){res.writeHead(403).end();return}try{res.setHeader('Content-Type',{'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(f)]||'application/octet-stream');res.end(fs.readFileSync(f))}catch{res.writeHead(404).end()}});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'msedge',headless:true}),failures=[];
 async function check(name,fn){
  if(process.env.NAV_CASE&&!name.includes(process.env.NAV_CASE))return;

  const p=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{
   const ok=data=>({ok:true,data});window.fixture={calls:[],ratings:[],activities:[{id:'a',name:'漫展'},{id:'b',name:'新活动'}],people:[{id:'m2',activity_id:'b',name:'新人物'},{id:'m0',activity_id:'a',name:'人物 A'},{id:'m1',activity_id:'a',name:'人物 B'}],photos:Array.from({length:800},(_,i)=>({id:'p'+i,activity_id:'a',person_id:i%2?'m1':'m0',stem:'LUMIX_'+String(i).padStart(4,'0'),rating:0,assets:[{id:'f'+i,kind:'jpeg',path:'C:/fixture/'+i+'.jpg'}]}))};
   const url='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#456676"/><circle cx="200" cy="130" r="90" fill="#b48d66"/></svg>');
   window.pywebview={api:{get_settings:async()=>{fixture.calls.push('settings');if(fixture.hold)return new Promise(resolve=>fixture.release=()=>resolve(ok({library_available:true,library:'C:/fixture/lib',thumbnail_size:240,review_filters:[]})));return ok({library_available:true,library:'C:/fixture/lib',thumbnail_size:240,review_filters:[]})},list_activities:async()=>{fixture.calls.push('activities');return ok(fixture.activities)},list_people:async id=>{fixture.calls.push('people');return ok(fixture.people.filter(p=>p.activity_id===id))},list_photos:async()=>{fixture.calls.push('photos');return ok(fixture.photos)},get_preview:async()=>ok({url}),get_photo_details:async()=>ok({files:[]}),save_settings:async()=>ok({}),review_state:async()=>ok({ratings:{},stacks:[]}),rate_photos:async(ids,rating)=>{fixture.ratings.push([ids,rating]);return ok({ratings:{},stacks:[]})},edit_stack:async()=>ok({}),suggest_stacks:async()=>ok({}),save_review_filters:async()=>ok([])}};
  });
  try{await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);await p.locator('#activities [data-activity]').first().waitFor();await p.evaluate(async()=>window.state=(await import('/store.js')).state);await p.waitForTimeout(400);await fn(p);assert.deepEqual(errors,[]);console.log('PASS navigation '+name)}catch(e){failures.push(name+': '+e.message);console.error('FAIL navigation '+name+': '+e.message);await p.screenshot({path:artifact('nav-reliability-'+name.replace(/\W/g,'-')+'.png')})}finally{await p.close()}
 }


 await check('classic scrollbar width changes cannot snap top navigation to its destination',async p=>{
  await p.addStyleTag({content:'.sidebar-navigation{scrollbar-gutter:auto!important}body:has([data-view=library].active) .sidebar-navigation{overflow-y:scroll}body:has([data-view=library].active) .sidebar nav{width:calc(100% - 10px)}'});
  await p.locator('[data-view=library]').click();await p.locator('[data-view=sd]').click();await p.waitForTimeout(600);
  const results=[];
  for(const selector of ['[data-view=library]','#all-photos','[data-view=library]','[data-view=sd]']){
   await p.evaluate(selector=>{window.route=[];window.done=false;const start=performance.now();function tick(t){const lens=document.querySelector('.sidebar nav>.sidebar-selection');route.push({t:t-start,y:lens.getBoundingClientRect().y,w:document.querySelector('.sidebar nav').clientWidth});if(t-start<700)requestAnimationFrame(tick);else done=true}requestAnimationFrame(tick);document.querySelector(selector).click()},selector);
   await p.waitForFunction(()=>done);const frames=await p.evaluate(()=>route);results.push({selector,frames});fs.writeFileSync(artifact('nav-classic-scrollbar-frames.json'),JSON.stringify(results,null,2));assert(new Set(frames.map(f=>f.y.toFixed(1))).size>=8,'navigation must retain intermediate positions across native scrollbar resize: '+selector);
  }
 });
 await check('first library navigation remains responsive during glass preparation',async p=>{
  await p.evaluate(()=>{window.syncCanvasEncodes=0;const original=HTMLCanvasElement.prototype.toDataURL;HTMLCanvasElement.prototype.toDataURL=function(...args){syncCanvasEncodes++;const end=performance.now()+160;while(performance.now()<end){}return original.apply(this,args)};window.navFrames=[];window.navFinished=false;const start=performance.now();function frame(t){navFrames.push({time:t-start,y:document.querySelector('.sidebar nav>.sidebar-selection').getBoundingClientRect().y});if(t-start<850)requestAnimationFrame(frame);else navFinished=true}requestAnimationFrame(frame);document.querySelector('[data-view=library]').click()});
  await p.waitForFunction(()=>navFinished);const result=await p.evaluate(()=>({syncEncodes:syncCanvasEncodes,frames:navFrames}));fs.writeFileSync(artifact('nav-glass-first-frame.json'),JSON.stringify(result,null,2));assert.equal(result.syncEncodes,0,'glass preparation must not synchronously encode a canvas while navigation runs');const gaps=result.frames.map((f,i)=>i?f.time-result.frames[i-1].time:f.time);assert(result.frames.some(f=>f.time<100&&f.y>98),'visible navigation motion must start within 100ms');
  await p.waitForFunction(()=>[...document.querySelectorAll('.toolbar>.lens-backdrop')].every(n=>n.style.backdropFilter.includes('url(')));
 });
 await check('repeated 800 photo navigation has bounded gaps and retains optical glass',async p=>{
  for(const selector of ['[data-view=library]','#all-photos','[data-view=sd]']){await p.locator(selector).click();await p.waitForFunction(()=>!document.querySelector('#gallery').hasAttribute('aria-busy'))}await p.waitForTimeout(650);
  const reports=[];
  for(const selector of ['[data-view=library]','#all-photos','[data-view=library]','[data-view=sd]']){
   await p.evaluate(selector=>{window.frames=[];window.samplingDone=false;const start=performance.now();function frame(t){frames.push({time:t-start,y:document.querySelector('.sidebar nav>.sidebar-selection').getBoundingClientRect().y});if(t-start<900)requestAnimationFrame(frame);else samplingDone=true}requestAnimationFrame(frame);document.querySelector(selector).click()},selector);
   await p.waitForFunction(()=>samplingDone);const samples=await p.evaluate(()=>frames);const gaps=samples.map((f,i)=>i?f.time-samples[i-1].time:f.time);reports.push({selector,maxGap:Math.max(...gaps),frames:samples});await p.waitForFunction(()=>!document.querySelector('#gallery').hasAttribute('aria-busy'));assert(Math.max(...gaps)<100,'navigation frame gap must stay below 100ms: '+selector);
  }
  fs.writeFileSync(artifact('nav-glass-routes.json'),JSON.stringify(reports,null,2));assert.equal(await p.locator('.sidebar>.lens-backdrop').evaluate(n=>n.style.backdropFilter.includes('url(')),true);
 });
 await check('async glass maps ignore obsolete resize and destroyed surfaces',async p=>{
  await p.evaluate(async()=>{const {attachGlass}=await import('/glass.js');const original=HTMLCanvasElement.prototype.toBlob;window.encodes=[];HTMLCanvasElement.prototype.toBlob=function(callback,...args){if([321,341,361].includes(this.width))encodes.push({width:this.width,finish:()=>original.call(this,callback,...args)});else original.call(this,callback,...args)};const host=document.createElement('div');host.id='async-glass-probe';host.style.cssText='position:fixed;left:20px;top:100px;width:321px;height:79px';document.body.append(host);window.probe=attachGlass(host,{radius:19,strength:13});window.probeFilter=document.querySelector('#glass-definitions filter:last-child')});
  await p.waitForFunction(()=>encodes.some(e=>e.width===321));await p.locator('#async-glass-probe').evaluate(n=>n.style.width='341px');await p.waitForFunction(()=>encodes.some(e=>e.width===341));await p.evaluate(()=>encodes.find(e=>e.width===341).finish());await p.waitForFunction(()=>probeFilter.querySelector('feImage').getAttribute('width')==='341');const expected=await p.evaluate(()=>probeFilter.querySelector('feImage').getAttribute('href'));await p.evaluate(()=>encodes.find(e=>e.width===321).finish());await p.waitForTimeout(70);assert.equal(await p.evaluate(()=>probeFilter.querySelector('feImage').getAttribute('href')),expected);
  await p.locator('#async-glass-probe').evaluate(n=>n.style.width='361px');await p.waitForFunction(()=>encodes.some(e=>e.width===361));await p.evaluate(()=>{probe.destroy();encodes.find(e=>e.width===361).finish()});await p.waitForTimeout(70);assert.equal(await p.locator('#async-glass-probe>.lens-backdrop').count(),0);assert.equal(await p.evaluate(()=>probeFilter.isConnected),false);
 });
 await check('populated navigation bounds first-frame cards and hidden avatar reads',async p=>{
  const firstFrame=await p.evaluate(async()=>{
   state.identities=fixture.photos.slice(0,120).map((photo,index)=>({id:`identity-${index}`,name:`人物 ${index}`,cover_photo_id:photo.id,count:1,person_ids:[]}));
   pywebview.api.list_identities=async()=>({ok:true,data:state.identities});
   fixture.previewCalls=[];
   pywebview.api.get_preview=async(id,kind)=>{fixture.previewCalls.push([id,kind]);return {ok:true,data:{url:null}};};
   document.querySelector('#all-photos').click();await Promise.resolve();
   return {cards:document.querySelector('#gallery').childElementCount,requests:fixture.previewCalls.length};
  });
  assert(firstFrame.cards<=12,'populated navigation should yield before creating the rest of the gallery');
  assert(firstFrame.requests<=1,'only the existing ambient preview may start synchronously; hidden identity covers must stay idle');
  await p.waitForFunction(()=>document.querySelectorAll('.photo').length===800&&!document.querySelector('#gallery').hasAttribute('aria-busy'));
  await p.locator('[data-view=library]').click();
  const old=await p.locator('#identities [data-identity]').count();assert.equal(old,120);
  await p.locator('#all-photos').click();
  assert(await p.locator('#identities-section').evaluate(node=>node.hidden),'hidden sidebar should not rebuild its list or read covers');
 });
 await browser.close();server.close();assert.equal(failures.length,0,failures.join('\n'));console.log('PASS all glass navigation frame checks');
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
