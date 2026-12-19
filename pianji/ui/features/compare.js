import {state, selected, el, button} from '../store.js';
import {api} from '../api.js';
import {icon} from '../icons.js';

// Comparison owns only an open-session sequence and viewport transforms. Photos,
// ratings and temporary selection continue to live in the one shared store.
let instance;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
export function setupCompare(callbacks={}){
  if(instance){instance.setCallbacks(callbacks);return instance.controller}
  let hooks=callbacks,sequence=[],panels=[],activeIndex=1,mode=2,synced=false,session=0,changed=false,returnFocus=null,options={},pan=null,savedFour=[],referencePinned=true;
  // Keep native occupancy across close/open. Each visible panel owns at most one
  // unsent request; obsolete reads never enter Bridge's shared executor queue.
  const waiting=new Map();let reading=0,pumpQueued=false;
  function queuePump(){if(!pumpQueued){pumpQueued=true;queueMicrotask(pumpReads)}}
  function pumpReads(){
    pumpQueued=false;
    while(reading<2&&waiting.size){
      const p=waiting.has(active())?active():waiting.keys().next().value;
      const request=waiting.get(p);waiting.delete(p);
      if(!request.valid()){request.resolve(null);continue}
      reading++;
      Promise.resolve().then(()=>request.valid()?request.read():null).then(request.resolve,request.reject).finally(()=>{reading--;queuePump()});
    }
  }
  function requestPreview(p,valid,args){
    return new Promise((resolve,reject)=>{
      waiting.get(p)?.resolve(null);
      waiting.set(p,{valid,resolve,reject,read:()=>api('get_compare_preview',...args)});queuePump();
    });
  }
  const dialog=el('dialog','compare');dialog.id='compare';dialog.setAttribute('aria-label','照片比较');
  const toolbar=el('div','compare-toolbar'),title=el('strong','','照片比较');
  const modeSelect=el('select');modeSelect.id='compare-mode';modeSelect.setAttribute('aria-label','比较布局');
  for(const [value,label] of [[2,'两图比较'],[4,'四图比较']]){const option=el('option','',label);option.value=value;modeSelect.append(option)}
  const syncLabel=el('label','compare-sync','同步缩放与平移'),sync=el('input');sync.type='checkbox';sync.id='compare-sync';syncLabel.prepend(sync);
  const source=el('select');source.id='compare-source';source.setAttribute('aria-label','比较读取方式');
  for(const [value,label] of [['auto','自动读取'],['jpeg','JPEG'],['embedded','RAW 内嵌预览'],['rendered','RAW 渲染']]){const option=el('option','',label);option.value=value;source.append(option)}
  const prev=button('←',()=>step(-1)),next=button('→',()=>step(1));prev.id='compare-prev';next.id='compare-next';prev.setAttribute('aria-label','上一张候选');next.setAttribute('aria-label','下一张候选');
  prev.replaceChildren(icon('back'));next.replaceChildren(icon('chevron'));
  const fitButton=button('适应窗口',()=>{if(synced)panels.forEach(fit);else fit(active());updateControls()});fitButton.id='compare-fit';
  const actualButton=button('原始像素 100%',()=>{const p=active();if(p)load(p,true)});actualButton.id='compare-actual';actualButton.title='读取活动照片的真实像素';
  const choose=button('选中照片',toggle);choose.id='compare-select';choose.setAttribute('aria-pressed','false');
  const closeButton=button('✕',close);closeButton.id='compare-close';closeButton.setAttribute('aria-label','关闭比较');closeButton.replaceChildren(icon('close'));
  const referenceButton=button('设为参考',setReference);referenceButton.id='compare-reference';
  const unpinButton=button('取消固定',()=>{referencePinned=!referencePinned;updateControls()});unpinButton.id='compare-unpin';
  toolbar.append(title,modeSelect,syncLabel,source,referenceButton,unpinButton,prev,next,fitButton,actualButton,choose,closeButton);
  const grid=el('div','compare-grid'),footer=el('div','compare-footer'),hint=el('span','muted small','单击激活面板 · ← → 换图 · 空格选片 · 0–5 评分 · Esc 关闭'),status=el('span','compare-message');status.setAttribute('role','status');footer.append(hint,status);dialog.append(toolbar,grid,footer);document.body.append(dialog);
  const active=()=>panels[activeIndex];
  const sharedPhoto=id=>(state.view==='sd'?state.sourcePhotos:state.photos).find(p=>p.id===id)||sequence.find(p=>p.id===id);
  function apply(p){p.image.style.transform=`translate(${p.x}px,${p.y}px) scale(${p.scale})`;p.zoom.textContent=p.ready?`${p.original?'原始像素倍率':'预览倍率'} ${Math.round(p.scale*100)}%`:'—'}
  function fitScale(p){return Math.min(p.canvas.clientWidth/p.width,p.canvas.clientHeight/p.height,1)}
  function fit(p){if(!p.ready)return;p.scale=fitScale(p);p.x=0;p.y=0;apply(p)}
  function constrain(p){const x=Math.max(0,(p.width*p.scale-p.canvas.clientWidth)/2),y=Math.max(0,(p.height*p.scale-p.canvas.clientHeight)/2);p.x=clamp(p.x,-x,x);p.y=clamp(p.y,-y,y);apply(p)}
  function relative(p){return {zoom:p.scale/fitScale(p),x:p.x/(p.width*p.scale),y:p.y/(p.height*p.scale)}}
  function synchronize(p){if(!synced||!p.ready)return;const value=relative(p);for(const other of panels){if(other===p||!other.ready)continue;other.scale=clamp(fitScale(other)*value.zoom,.01,16);other.x=value.x*other.width*other.scale;other.y=value.y*other.height*other.scale;apply(other)}}
  function stopPan(){if(!pan)return;const {p,id}=pan;pan=null;p.canvas.classList.remove('panning');if(p.canvas.hasPointerCapture(id))p.canvas.releasePointerCapture(id)}
  function release(p){waiting.get(p)?.resolve(null);waiting.delete(p);p.ticket++;p.ready=false;p.original=false;p.image.removeAttribute('src');p.image.hidden=true;p.node.dataset.original='false';p.width=0;p.height=0}
  function describe(p){const photo=sharedPhoto(p.id),value=photo?.rating||0;for(const [index,star] of p.stars.entries()){star.classList.toggle('rated',index<value);star.setAttribute('aria-pressed',String(value===index+1))}p.clearRating.disabled=!value;p.picked.textContent=selected().has(p.id)?'已选中':'';p.node.classList.toggle('active',p===active());p.node.setAttribute('aria-label',`${p.name.textContent}，${p===active()?'活动面板':'比较面板'}`)}
  function updateControls(){
    for(const p of panels)describe(p);
    const p=active(),picked=p&&selected().has(p.id);choose.textContent=picked?'已选中':'选中照片';choose.setAttribute('aria-pressed',String(!!picked));choose.disabled=!p;fitButton.disabled=!p?.ready;actualButton.disabled=!p;
    referenceButton.hidden=unpinButton.hidden=mode!==2;referenceButton.disabled=referencePinned&&activeIndex===0;unpinButton.textContent=referencePinned?'取消固定':'固定参考';unpinButton.setAttribute('aria-pressed',String(referencePinned));grid.dataset.referencePinned=String(referencePinned);
    prev.disabled=!replacement(-1);next.disabled=!replacement(1);
  }
  async function load(p,original=false){
    stopPan();release(p);p.originalRequested=original;const ticket=p.ticket,revision=session,id=p.id;
    p.node.dataset.id=id;p.name.textContent=sequence.find(photo=>photo.id===id)?.stem||id;p.name.title=p.name.textContent;p.message.textContent=original?'正在读取原始像素…':'正在读取预览…';p.canvas.setAttribute('aria-busy','true');p.retry.hidden=true;apply(p);updateControls();
    const valid=()=>dialog.open&&revision===session&&p.ticket===ticket&&p.id===id&&(!original||p===active());
    let decoded;
    try{
      const result=await requestPreview(p,valid,[id,options.scanId??null,options.source||'auto',original]);if(!valid())return;
      if(!result?.url)throw new Error(result?.error||'无法读取此照片');
      if(original&&(!result.original||result.width!==result.original_width||result.height!==result.original_height))throw new Error('未能读取真实原始像素');
      decoded=new Image();decoded.src=result.url;await decoded.decode();if(!valid())return;
      if(decoded.naturalWidth!==result.width||decoded.naturalHeight!==result.height)throw new Error('预览尺寸校验失败');
      p.image.src=result.url;p.image.alt=p.name.textContent;p.image.hidden=false;p.width=result.width;p.height=result.height;p.ready=true;p.original=original;p.node.dataset.original=String(original);p.message.textContent='';p.canvas.setAttribute('aria-busy','false');
      fit(p);if(original){p.scale=1;p.x=0;p.y=0;apply(p)}updateControls();
    }catch(error){if(valid()){p.message.textContent=error.message||'无法读取此照片';p.canvas.setAttribute('aria-busy','false');p.retry.hidden=false;updateControls()}}
    finally{decoded?.removeAttribute('src')}
  }
  function activate(index,focus=true){
    if(index===activeIndex){if(focus)active()?.canvas.focus({preventScroll:true});return}
    stopPan();const previous=active();activeIndex=index;
    // Even an in-flight original read loses its ticket when focus leaves it.
    if(previous){const wasOriginal=previous.original||previous.originalRequested;if(wasOriginal)load(previous,false)}
    const p=active();if(p)state.current=p.id;if(focus)p?.canvas.focus({preventScroll:true});status.textContent='';updateControls();
  }
  function createPanel(id,index){
    const node=el('section','compare-panel');node.dataset.id=id;const head=el('div','compare-panel-head'),name=el('span','compare-name'),rating=el('span','compare-rating'),picked=el('span','compare-picked'),zoom=el('output','compare-zoom');head.append(name,rating,picked,zoom);
    const canvas=el('div','compare-canvas');canvas.tabIndex=0;canvas.setAttribute('aria-label','比较照片，滚轮缩放，拖动平移');const image=el('img');image.draggable=false;image.hidden=true;const message=el('span','compare-status'),retry=button('重新读取',()=>load(p));retry.classList.add('compare-retry');retry.hidden=true;canvas.append(image,message,retry);node.append(head,canvas);
    const stars=[];rating.setAttribute('role','group');rating.setAttribute('aria-label','照片评分');
    for(let value=1;value<=5;value++){const star=button('',()=>{activate(index);rate(sharedPhoto(p.id)?.rating===value?0:value)});star.setAttribute('aria-label',`${value} 星`);star.title=`${value} 星，重复点击清除`;const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z');svg.append(path);star.append(svg);stars.push(star);rating.append(star)}
    const clearRating=button('0',()=>{activate(index);rate(0)});clearRating.setAttribute('aria-label','清除评分');clearRating.title='清除评分（0）';rating.append(clearRating);
    const p={id,node,name,rating,stars,clearRating,picked,zoom,canvas,image,message,retry,ticket:0,width:0,height:0,scale:1,x:0,y:0,ready:false,original:false,originalRequested:false};
    node.addEventListener('pointerdown',()=>activate(index,false));canvas.addEventListener('focus',()=>activate(index,false));
    canvas.addEventListener('wheel',event=>{event.preventDefault();activate(index,false);if(!p.ready)return;const r=canvas.getBoundingClientRect(),old=p.scale,delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?r.height:1);p.scale=clamp(old*Math.exp(clamp(-delta*.0018,-.6,.6)),.01,16);const px=clamp(event.clientX-r.left-r.width/2,p.x-p.width*old/2,p.x+p.width*old/2),py=clamp(event.clientY-r.top-r.height/2,p.y-p.height*old/2,p.y+p.height*old/2);p.x=px-(px-p.x)*p.scale/old;p.y=py-(py-p.y)*p.scale/old;apply(p);synchronize(p)},{passive:false});
    canvas.addEventListener('pointerdown',event=>{if(event.button!==0||!p.ready||event.target.closest('button'))return;activate(index);stopPan();pan={p,id:event.pointerId,x:event.clientX,y:event.clientY,originX:p.x,originY:p.y};canvas.setPointerCapture(event.pointerId);canvas.classList.add('panning')});
    canvas.addEventListener('pointermove',event=>{if(pan?.p!==p||pan.id!==event.pointerId)return;event.preventDefault();p.x=pan.originX+event.clientX-pan.x;p.y=pan.originY+event.clientY-pan.y;constrain(p);synchronize(p)});
    for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,event=>{if(pan?.p===p&&pan.id===event.pointerId)stopPan()});
    grid.append(node);return p;
  }
  function render(ids,focusIndex){
    stopPan();for(const p of panels)release(p);grid.replaceChildren();activeIndex=focusIndex;grid.dataset.mode=mode;panels=ids.map(createPanel);modeSelect.value=String(mode);for(const p of panels)load(p);state.current=active()?.id;active()?.canvas.focus({preventScroll:true});updateControls();
  }
  function setReference(){if(mode!==2||!active())return;const ids=panels.map(p=>p.id);if(activeIndex===1)ids.reverse();referencePinned=true;render(ids,0)}
  function candidate(){return mode===2&&referencePinned?1:activeIndex}
  function replacement(delta){const target=panels[candidate()];if(!target)return null;let index=sequence.findIndex(p=>p.id===target.id)+delta;while(index>=0&&index<sequence.length){const photo=sequence[index];if(!panels.some(p=>p!==target&&p.id===photo.id))return photo;index+=delta}return null}
  function step(delta){const photo=replacement(delta);if(!photo)return;const index=candidate();activate(index);const p=active();p.id=photo.id;state.current=p.id;status.textContent='';load(p)}
  function toggle(){const p=active();if(!p)return;const set=selected();set.has(p.id)?set.delete(p.id):set.add(p.id);state.anchor[state.view]=p.id;state.current=p.id;changed=true;hooks.selectionChanged?.();updateControls()}
  async function rate(value){const p=active();if(!p||!hooks.rate)return;const revision=session,id=p.id;status.textContent='';try{await hooks.rate(id,value);if(dialog.open&&revision===session){changed=true;updateControls()}}catch(error){if(dialog.open&&revision===session)status.textContent=error.message||'评分保存失败'}}
  modeSelect.addEventListener('change',()=>{
    const nextMode=Number(modeSelect.value);if(mode===4)savedFour=panels.map(p=>p.id);mode=nextMode;const left=panels[0]?.id,right=(activeIndex>0?active()?.id:panels[1]?.id);const ids=[left,right].filter(Boolean);
    if(mode===4){for(const id of savedFour){if(ids.length<4&&!ids.includes(id))ids.push(id)}let start=sequence.findIndex(p=>p.id===right)+1;for(let i=0;i<sequence.length&&ids.length<4;i++){const id=sequence[(start+i)%sequence.length].id;if(!ids.includes(id))ids.push(id)}}
    render(ids,Math.min(1,ids.length-1));
  });
  sync.addEventListener('change',()=>{synced=sync.checked;if(synced)synchronize(active())});
  source.addEventListener('change',()=>{options.source=source.value;for(const p of panels)load(p)});
  function close(){if(!dialog.open)return;dialog.close();cleanup()}
  function cleanup(){if(!sequence.length)return;session++;stopPan();for(const p of panels)release(p);panels=[];sequence=[];grid.replaceChildren();status.textContent='';hooks.closed?.(changed);changed=false;if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true})}
  dialog.addEventListener('close',()=>{if(!dialog.open)cleanup()});dialog.addEventListener('cancel',event=>{event.preventDefault();close()});
  document.addEventListener('keydown',event=>{
    if(!dialog.open||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||!dialog.contains(document.activeElement)||event.target.closest('input,select,textarea,[contenteditable]:not([contenteditable="false"])'))return;
    if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();step(event.key==='ArrowLeft'?-1:1)}
    else if(event.code==='Space'&&(!event.target.closest('button')||event.target===choose)){event.preventDefault();if(!event.repeat)toggle()}
    else if(/^[0-5]$/.test(event.key)){event.preventDefault();if(!event.repeat)rate(Number(event.key))}
  });
  window.addEventListener('resize',()=>{if(dialog.open){stopPan();panels.forEach(fit);updateControls()}});
  const controller={open(photos,openOptions={}){
    if(dialog.open)close();else cleanup();options={...openOptions};sequence=[...new Map(photos.filter(p=>p?.id).map(p=>[p.id,p])).values()];if(sequence.length<2){sequence=[];return false}
    session++;changed=false;savedFour=[];referencePinned=true;synced=false;sync.checked=false;mode=Number(options.mode)===4?4:2;source.value=options.source||'auto';options.source=source.value||'auto';returnFocus=document.activeElement;dialog.showModal();
    const initial=sequence.findIndex(p=>p.id===options.initialId),ids=sequence.slice(0,mode).map(p=>p.id);if(initial>=mode)ids[1]=sequence[initial].id;render(ids,initial>=0&&initial<mode?initial:1);return true;
  },close,isOpen:()=>dialog.open};
  instance={controller,setCallbacks:value=>{hooks=value}};return controller;
}
