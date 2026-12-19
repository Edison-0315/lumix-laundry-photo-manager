// Real compare module in Edge: catches wrong active target, stale decodes, false 1:1 and modal shortcuts.
const {chromium}=require('playwright');
const http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const artifact=require('./helpers/artifact.cjs');
const root=path.resolve(__dirname,'../pianji/ui');
const server=http.createServer((req,res)=>{
 const name=new URL(req.url,'http://localhost').pathname;
 if(name==='/harness'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="app.css"><link rel="stylesheet" href="glass.css"><link rel="stylesheet" href="pearl.css"><link rel="stylesheet" href="compare.css"></head><body><button id="launch">比较</button><dialog id="modal"><input aria-label="名称"></dialog><div id="toast" hidden></div></body></html>');return}
 const file=path.resolve(root,'.'+name);if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return}
 try{res.setHeader('Content-Type',{'.js':'text/javascript','.css':'text/css'}[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file))}catch{res.writeHead(404).end()}
});
(async()=>{
 assert(fs.existsSync(path.join(root,'features/compare.js')),'comparison module is missing');
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({channel:'msedge',headless:true});let failures=[];
 async function check(name,fn){
  const p=await browser.newPage({viewport:{width:1040,height:720}}),errors=[];p.setDefaultTimeout(3500);p.on('pageerror',e=>errors.push(e.message));
  try{
   await p.goto(`http://127.0.0.1:${server.address().port}/harness`);
   await p.evaluate(async()=>{
    const {state}=await import('./store.js');window.state=state;
    const photos=['a','b','c','d','e','f'].map(id=>({id,stem:'照片_'+id,rating:0,files:[{id:'f'+id,kind:'jpeg',path:'C:/SD/'+id+'.jpg'}]}));state.sourcePhotos=photos;state.scanId='scan';
    const url=(id,full)=>{const w=id==='b'?1200:1800,h=id==='b'?1800:1200;return 'data:image/svg+xml,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${full?w*2:w}" height="${full?h*2:h}"><rect width="100%" height="100%" fill="#425264"/><text x="200" y="300" fill="white" font-size="100">${id}</text></svg>`)};
    window.test={photos,rates:[],changed:0,closed:[],delay:null,resolvers:[],requests:[]};
    window.pywebview={api:{get_compare_preview:async(id,scan,source,original)=>{
     test.requests.push({id,scan,source,original});const w=id==='b'?1200:1800,h=id==='b'?1800:1200;
     const result={ok:true,data:{url:url(id,original),width:original?w*2:w,height:original?h*2:h,original_width:w*2,original_height:h*2,original:!!original,error:null}};
     if(test.delayAll||id===test.delay&&(!test.delayOriginal||original))return new Promise(resolve=>test.resolvers.push(()=>resolve(result)));return result;
    }}};
    const mod=await import('./features/compare.js');window.compare=mod.setupCompare({rate:async(id,value)=>{test.rates.push([id,value]);const photo=state.sourcePhotos.find(p=>p.id===id);photo.rating=value;return photo},selectionChanged:()=>test.changed++,closed:changed=>test.closed.push(changed)});
    window.openCompare=(options={})=>compare.open(test.photos,{scanId:'scan',...options});await openCompare();
   });
   await p.locator('.compare-panel img:not([hidden])').first().waitFor();await fn(p);assert.deepEqual(errors,[]);console.log('PASS compare '+name);
  }catch(e){failures.push(name+': '+e.message);console.error('FAIL compare '+name+': '+e.message);await p.screenshot({path:artifact('compare-'+name.replace(/\W/g,'-')+'.png')})}finally{await p.close()}
 }
 const ids=p=>p.locator('.compare-panel').evaluateAll(nodes=>nodes.map(n=>n.dataset.id));
 const transforms=p=>p.locator('.compare-panel img').evaluateAll(nodes=>nodes.map(im=>{const m=new DOMMatrix(getComputedStyle(im).transform);return {scale:m.a,x:m.e,y:m.f}}));
 await check('reference fixed and active-only rating',async p=>{
  assert.deepEqual(await ids(p),['a','b']);await p.locator('#compare-next').click();await p.waitForFunction(()=>document.querySelectorAll('.compare-panel')[1].dataset.id==='c');assert.deepEqual(await ids(p),['a','c']);
  await p.locator('#compare-mode').selectOption('4');assert.deepEqual(await ids(p),['a','c','d','e']);await p.locator('.compare-panel').nth(3).click();await p.locator('.compare-panel.active').getByRole('button',{name:'5 星',exact:true}).click();assert.deepEqual(await p.evaluate(()=>test.rates),[['e',5]]);assert.deepEqual(await p.evaluate(()=>test.photos.map(p=>p.rating)),[0,0,0,0,5,0]);
  await p.locator('#compare-next').click();assert.deepEqual(await ids(p),['a','c','d','f']);await p.locator('#compare-mode').selectOption('2');assert.deepEqual(await ids(p),['a','f']);await p.locator('#compare-mode').selectOption('4');assert.deepEqual(await ids(p),['a','f','c','d']);
 });
 await check('candidate becomes reference and unpin permits replacement',async p=>{
  await p.locator('#compare-actual').click();await p.waitForFunction(()=>document.querySelectorAll('.compare-panel img')[1].naturalHeight===3600);
  await p.getByRole('button',{name:'设为参考',exact:true}).click();assert.deepEqual(await ids(p),['b','a']);assert.equal(await p.evaluate(()=>state.current),'b');await p.waitForFunction(()=>document.querySelectorAll('.compare-panel img')[0].naturalHeight===1800);assert.equal(await p.locator('.compare-panel[data-original="true"]').count(),0);
  await p.locator('.compare-panel.active').getByRole('button',{name:'3 星',exact:true}).click();assert.deepEqual(await p.evaluate(()=>test.rates),[['b',3]]);await p.locator('#compare-next').click();assert.deepEqual(await ids(p),['b','c']);
  await p.getByRole('button',{name:'取消固定',exact:true}).click();await p.locator('.compare-canvas').first().focus();await p.locator('#compare-next').click();assert.deepEqual(await ids(p),['d','c']);await p.locator('.compare-panel.active').getByRole('button',{name:'4 星',exact:true}).click();assert.deepEqual(await p.evaluate(()=>test.rates),[['b',3],['d',4]]);
  await p.getByRole('button',{name:'设为参考',exact:true}).click();await p.locator('#compare-prev').click();assert.deepEqual(await ids(p),['d','b']);
 });
 await check('preview 1x remains labelled preview until original succeeds',async p=>{
  await p.locator('.compare-canvas').nth(1).evaluate(canvas=>{const r=canvas.getBoundingClientRect();for(let i=0;i<12;i++){const scale=new DOMMatrix(getComputedStyle(canvas.querySelector('img')).transform).a;if(Math.abs(scale-1)<.00001)break;canvas.dispatchEvent(new WheelEvent('wheel',{deltaY:-Math.min(.6,Math.log(1/scale))/.0018,clientX:r.x+r.width/2,clientY:r.y+r.height/2,bubbles:true,cancelable:true}))}});
  assert.match(await p.locator('.compare-zoom').nth(1).textContent(),/预览倍率\s*100%/);assert.equal(await p.locator('.compare-panel').nth(1).getAttribute('data-original'),'false');
  await p.locator('#compare-actual').click();await p.waitForFunction(()=>document.querySelectorAll('.compare-panel img')[1].naturalHeight===3600);assert.match(await p.locator('.compare-zoom').nth(1).textContent(),/原始像素倍率\s*100%/);
 });
 await check('click stars toggle only active rating',async p=>{
  await p.locator('.compare-panel').nth(1).getByRole('button',{name:'3 星',exact:true}).click();assert.deepEqual(await p.evaluate(()=>test.rates),[['b',3]]);
  await p.locator('.compare-panel').nth(1).getByRole('button',{name:'3 星',exact:true}).click();assert.deepEqual(await p.evaluate(()=>test.rates),[['b',3],['b',0]]);
  await p.locator('.compare-panel').first().getByRole('button',{name:'2 星',exact:true}).click();assert.deepEqual(await p.evaluate(()=>test.rates),[['b',3],['b',0],['a',2]]);
 });
 await check('sync relative zoom drag and replacement fit',async p=>{
  const canvas=p.locator('.compare-canvas').nth(1),rect=await canvas.boundingBox();const before=await transforms(p);
  await p.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await p.mouse.wheel(0,-240);await p.waitForTimeout(60);let after=await transforms(p);assert.equal(after[0].scale,before[0].scale);assert(after[1].scale>before[1].scale);
  await p.locator('#compare-fit').click();await p.locator('#compare-sync').check();const fit=await transforms(p);await p.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await p.mouse.wheel(0,-500);await p.waitForTimeout(60);after=await transforms(p);assert(Math.abs(after[0].scale/fit[0].scale-after[1].scale/fit[1].scale)<.01,'sync uses zoom relative to each image fit');
  await p.mouse.down();await p.mouse.move(rect.x+rect.width/2+30,rect.y+rect.height/2+20);await p.mouse.up();const drag=await transforms(p);assert(drag[0].y!==0&&drag[1].y!==0,'sync drags both panels in a pannable dimension');
  await p.locator('#compare-next').click();await p.waitForFunction(()=>document.querySelectorAll('.compare-panel')[1].dataset.id==='c'&&!document.querySelectorAll('.compare-panel img')[1].hidden);after=await transforms(p);assert.equal(after[1].x,0);assert.equal(after[1].y,0);assert(after[1].scale<1);
 });
 await check('stale results and close release pixels',async p=>{
  await p.evaluate(()=>{test.delay='c'});await p.locator('#compare-next').click();await p.waitForFunction(()=>test.resolvers.length===1);await p.locator('#compare-next').click();await p.waitForFunction(()=>document.querySelectorAll('.compare-panel')[1].dataset.id==='d'&&!document.querySelectorAll('.compare-panel img')[1].hidden);await p.evaluate(()=>test.resolvers.shift()());await p.waitForTimeout(70);assert.deepEqual(await ids(p),['a','d']);assert.equal(await p.locator('.compare-panel img').nth(1).getAttribute('alt'),'照片_d');
  await p.evaluate(()=>{test.delay='e'});await p.locator('#compare-next').click();await p.waitForFunction(()=>test.resolvers.length===1);await p.locator('#compare-close').click();await p.evaluate(()=>test.resolvers.shift()());await p.waitForTimeout(70);assert(!await p.evaluate(()=>compare.isOpen()));assert.equal(await p.locator('#compare img[src]').count(),0);assert.equal(await p.locator('.compare-panel').count(),0);assert.equal(await p.evaluate(()=>test.closed.length),1);
 });
 await check('original active only and downgrade on activation',async p=>{
  await p.locator('#compare-actual').click();await p.waitForFunction(()=>document.querySelectorAll('.compare-panel img')[1].naturalHeight===3600);assert.equal((await transforms(p))[1].scale,1);
  await p.locator('.compare-panel').first().click();await p.locator('#compare-actual').click();await p.waitForFunction(()=>document.querySelectorAll('.compare-panel img')[0].naturalWidth===3600&&document.querySelectorAll('.compare-panel img')[1].naturalHeight===1800);assert.equal(await p.locator('.compare-panel[data-original="true"]').count(),1);
 });
 await check('pending original drops on activation and rapid reopen',async p=>{
  await p.evaluate(()=>{test.delay='b';test.delayOriginal=true});await p.locator('#compare-actual').click();await p.waitForFunction(()=>test.resolvers.length===1);await p.locator('.compare-panel').first().click();await p.evaluate(()=>test.resolvers.shift()());await p.waitForTimeout(50);assert.equal(await p.locator('.compare-panel[data-original="true"]').count(),0);assert.equal(await p.locator('.compare-panel img').nth(1).evaluate(im=>im.naturalHeight),1800);
  await p.evaluate(async()=>{test.delay='c';test.delayOriginal=false;compare.close();await openCompare({initialId:'c'})});await p.waitForFunction(()=>test.resolvers.length===1);await p.evaluate(async()=>{compare.close();test.delay=null;await openCompare({initialId:'d'});test.resolvers.shift()()});await p.waitForFunction(()=>document.querySelectorAll('.compare-panel img')[1].alt==='照片_d');assert.deepEqual(await ids(p),['a','d']);
 });
 // These regressions count actual API emissions, rather than only discarding stale DOM results.
 await check('rapid navigation coalesces native requests and prioritizes the latest candidate',async p=>{
  await p.evaluate(()=>{compare.close();test.photos=Array.from({length:100},(_,i)=>({id:'rapid-'+i,stem:'rapid-'+i,rating:0}));test.requests=[];test.delayAll=true;openCompare()});
  for(let i=0;i<60;i++)await p.locator('#compare-next').click();
  assert.equal(await p.evaluate(()=>test.requests.length),2,'stalled native requests must remain bounded after 60 keypresses');
  assert.equal((await ids(p))[1],'rapid-61');
  await p.evaluate(()=>test.resolvers.shift()());await p.waitForFunction(()=>test.requests.length===3);
  assert.equal(await p.evaluate(()=>test.requests.at(-1).id),'rapid-61','free slot must skip the obsolete candidate history');
  await p.evaluate(()=>compare.close());const before=await p.evaluate(()=>test.requests.length);
  await p.evaluate(()=>test.resolvers.splice(0).forEach(resolve=>resolve()));await p.waitForTimeout(70);
  assert.equal(await p.evaluate(()=>test.requests.length),before,'close must cancel unsent panel work');
 });
 await check('four panels source original and immediate reopen share one native limit',async p=>{
  await p.evaluate(()=>{compare.close();test.photos=Array.from({length:100},(_,i)=>({id:'four-'+i,stem:'four-'+i,rating:0}));test.requests=[];test.delayAll=true;openCompare({mode:4})});
  for(let i=0;i<10;i++)await p.locator('#compare-next').click();
  await p.locator('#compare-source').selectOption('jpeg');await p.locator('#compare-source').selectOption('embedded');
  for(let i=0;i<10;i++)await p.locator('#compare-actual').click();
  assert.equal(await p.evaluate(()=>test.requests.length),2,'four/source/original requests must not fill native executor queue');
  await p.evaluate(()=>test.resolvers.shift()());await p.waitForFunction(()=>test.requests.length===3);
  assert.deepEqual(await p.evaluate(()=>test.requests.at(-1)),{id:'four-13',scan:'scan',source:'embedded',original:true});
  await p.locator('#compare-mode').selectOption('2');
  await p.evaluate(()=>{compare.close();openCompare({initialId:'four-90'})});
  assert.equal(await p.evaluate(()=>test.requests.length),3,'reopening cannot reset the in-flight limit');
  await p.evaluate(()=>test.resolvers.shift()());await p.waitForFunction(()=>test.requests.length===4);
  assert.deepEqual(await p.evaluate(()=>test.requests.at(-1)),{id:'four-90',scan:'scan',source:'auto',original:false});
  await p.evaluate(()=>{compare.close();test.resolvers.splice(0).forEach(resolve=>resolve())});await p.waitForTimeout(70);
  assert.equal(await p.evaluate(()=>test.requests.length),4,'old source/layout/session queues must not restart after close');
 });
 await check('keyboard modal input selection and compact geometry',async p=>{
  await p.locator('#compare-select').click();assert.deepEqual(await p.evaluate(()=>[...state.selected.sd]),['b']);assert.equal(await p.evaluate(()=>test.changed),1);
  await p.evaluate(()=>document.querySelector('#modal').showModal());await p.keyboard.press('4');await p.keyboard.press('ArrowRight');assert.deepEqual(await p.evaluate(()=>test.rates),[]);assert.deepEqual(await ids(p),['a','b']);await p.keyboard.press('Escape');await p.locator('#modal').evaluate(async dialog=>{await Promise.all(dialog.getAnimations().map(animation=>animation.finished.catch(()=>{})))});
  await p.locator('#compare-mode').focus();await p.keyboard.press('2');assert.deepEqual(await p.evaluate(()=>test.rates),[]);
  await p.locator('#compare-mode').selectOption('4');assert((await p.locator('.compare-toolbar').boundingBox()).height<100,'toolbar must leave room for photos');const boxes=await p.locator('.compare-panel').evaluateAll(ns=>ns.map(n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height}}));for(const b of boxes){assert(b.x>=0&&b.y>=0&&b.right<=1040&&b.bottom<=720&&b.width>200&&b.height>180)}assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await p.screenshot({path:artifact('compare-final-1040.png')});await p.setViewportSize({width:1440,height:960});await p.locator('#compare-mode').selectOption('2');await p.waitForTimeout(70);await p.screenshot({path:artifact('compare-final-1440.png')});
 });
 await browser.close();server.close();if(failures.length)throw new Error(failures.join('\n'));console.log('PASS all comparison checks');
})().catch(e=>{console.error(e);server.close();process.exitCode=1});
