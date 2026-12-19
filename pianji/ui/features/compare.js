import {state, selected, assets, el, button, toast} from '../store.js';
import {api} from '../api.js';
import {icon} from '../icons.js';
import {invalidateLibraryPreviews} from '../previews.js';

// Comparison owns only an open-session sequence and viewport transforms. Photos,
// ratings and temporary selection continue to live in the one shared store.
let instance;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
export function setupCompare(callbacks={}){
  if(instance){instance.setCallbacks(callbacks);return instance.controller}
  let hooks=callbacks,sequence=[],panels=[],activeIndex=1,mode=2,synced=false,session=0,changed=false,returnFocus=null,options={},pan=null,savedFour=[],referencePinned=true;
  // Version-review session state (original vs export & multi-version compare)
  let reviewMode=false,reviewPhoto=null,reviewEntries=[],reviewView='split',slotAKey='orig',slotBKey=null,splitPos=50,toggleShowB=true,splitDrag=null;
  let splitCanvas=null,splitImgA=null,splitImgB=null,splitWrapB=null,splitHandle=null,splitLabelA=null,splitLabelB=null,splitStatus=null,splitZoomOut=null;
  let splitState={width:0,height:0,scale:1,x:0,y:0,readyA:false,readyB:false,original:false,ticket:0,eyeFaces:[],eyeIndex:0};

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
  const reviewSelect=el('select');reviewSelect.id='compare-version-mode';reviewSelect.setAttribute('aria-label','审片对比方式');reviewSelect.hidden=true;
  for(const [value,label] of [['split','滑动分割线'],['toggle','一键切换'],['side','左右并排']]){const option=el('option','',label);option.value=value;reviewSelect.append(option)}
  const slotASelect=el('select');slotASelect.id='compare-slot-a';slotASelect.setAttribute('aria-label','左侧或基准版本');slotASelect.hidden=true;
  const slotBSelect=el('select');slotBSelect.id='compare-slot-b';slotBSelect.setAttribute('aria-label','右侧或目标版本');slotBSelect.hidden=true;
  const flipButton=button('切换原片 / 成片',()=>{toggleShowB=!toggleShowB;applySplitView();updateControls()});flipButton.id='compare-flip';flipButton.hidden=true;
  const setCoverButton=button('设为封面',applySetCover,'primary');setCoverButton.id='compare-set-cover';setCoverButton.hidden=true;
  const syncLabel=el('label','compare-sync','同步缩放与平移'),sync=el('input');sync.type='checkbox';sync.id='compare-sync';syncLabel.prepend(sync);
  const source=el('select');source.id='compare-source';source.setAttribute('aria-label','比较读取方式');
  for(const [value,label] of [['auto','自动读取'],['jpeg','JPEG'],['embedded','RAW 内嵌预览'],['rendered','RAW 渲染']]){const option=el('option','',label);option.value=value;source.append(option)}
  const prev=button('←',()=>step(-1)),next=button('→',()=>step(1));prev.id='compare-prev';next.id='compare-next';prev.setAttribute('aria-label','上一张候选');next.setAttribute('aria-label','下一张候选');
  prev.replaceChildren(icon('back'));next.replaceChildren(icon('chevron'));
  const fitButton=button('适应窗口',()=>{if(isSplitOrToggle()){fitSplit()}else if(synced)panels.forEach(fit);else fit(active());updateControls()});fitButton.id='compare-fit';
  const actualButton=button('原始像素 100%',()=>{if(isSplitOrToggle())loadSplit(true);else{const p=active();if(p)load(p,true)}});actualButton.id='compare-actual';actualButton.title='读取活动照片的真实像素';
  const eyeButton=button('眼部对焦',runEyeFocus);eyeButton.id='compare-eye';eyeButton.title='自动定位人物眼部并放大检查对焦';
  const eyeNextButton=button('下一人脸',cycleEyeFocus);eyeNextButton.id='compare-eye-next';eyeNextButton.hidden=true;eyeNextButton.title='切换到下一张检测到的人脸';
  const choose=button('选中照片',toggle);choose.id='compare-select';choose.setAttribute('aria-pressed','false');
  const closeButton=button('✕',close);closeButton.id='compare-close';closeButton.setAttribute('aria-label','关闭比较');closeButton.replaceChildren(icon('close'));
  const referenceButton=button('设为参考',setReference);referenceButton.id='compare-reference';
  const unpinButton=button('取消固定',()=>{referencePinned=!referencePinned;updateControls()});unpinButton.id='compare-unpin';
  toolbar.append(title,modeSelect,reviewSelect,slotASelect,slotBSelect,flipButton,syncLabel,source,referenceButton,unpinButton,prev,next,fitButton,actualButton,eyeButton,eyeNextButton,setCoverButton,choose,closeButton);
  const grid=el('div','compare-grid'),footer=el('div','compare-footer'),hint=el('span','muted small','单击激活面板 · 使用上方按钮换图、选片与评分'),status=el('span','compare-message');status.setAttribute('role','status');footer.append(hint,status);dialog.append(toolbar,grid,footer);document.body.append(dialog);

  const isSplitOrToggle=()=>reviewMode&&(reviewView==='split'||reviewView==='toggle');
  const active=()=>panels[activeIndex];
  const sharedPhoto=id=>(state.view==='sd'?state.sourcePhotos:state.photos).find(p=>p.id===id)||sequence.find(p=>p.id===id);
  const entryByKey=key=>reviewEntries.find(e=>e.key===key)||reviewEntries[0];

  function apply(p){p.image.style.transform=`translate(${p.x}px,${p.y}px) scale(${p.scale})`;p.zoom.textContent=p.ready?`${p.original?'原始像素倍率':'预览倍率'} ${Math.round(p.scale*100)}%`:'—'}
  function fitScale(p){return Math.min(p.canvas.clientWidth/p.width,p.canvas.clientHeight/p.height,1)}
  function fit(p){if(!p?.ready)return;p.scale=fitScale(p);p.x=0;p.y=0;apply(p)}
  function constrain(p){const x=Math.max(0,(p.width*p.scale-p.canvas.clientWidth)/2),y=Math.max(0,(p.height*p.scale-p.canvas.clientHeight)/2);p.x=clamp(p.x,-x,x);p.y=clamp(p.y,-y,y);apply(p)}
  function relative(p){return {zoom:p.scale/fitScale(p),x:p.x/(p.width*p.scale),y:p.y/(p.height*p.scale)}}
  function synchronize(p){if(!synced||!p.ready)return;const value=relative(p);for(const other of panels){if(other===p||!other.ready)continue;other.scale=clamp(fitScale(other)*value.zoom,.01,16);other.x=value.x*other.width*other.scale;other.y=value.y*other.height*other.scale;apply(other)}}
  function stopPan(){if(!pan)return;const {p,id,canvas}=pan;pan=null;(canvas||p?.canvas)?.classList.remove('panning');if((canvas||p?.canvas)?.hasPointerCapture?.(id))(canvas||p.canvas).releasePointerCapture(id)}
  function release(p,keepEyes=false){waiting.get(p)?.resolve(null);waiting.delete(p);p.ticket++;p.ready=false;p.original=false;p.image.removeAttribute('src');p.image.hidden=true;p.node.dataset.original='false';p.width=0;p.height=0;if(!keepEyes){p.eyeFaces=[];p.eyeIndex=0}}

  function focusPanelOnEye(p,face){
    if(!p?.ready||!face?.focus)return;
    const [fx,fy]=face.focus;
    // Zoom to 100% (or at least 2.2x fitScale if preview is small) centered on the eyes.
    p.scale=p.original?1:Math.max(1,fitScale(p)*2.2);
    p.x=-(fx-0.5)*p.width*p.scale;
    p.y=-(fy-0.5)*p.height*p.scale;
    constrain(p);
  }

  function describe(p){
    if(reviewMode){
      const entry=entryByKey(p.id);
      p.name.textContent=entry?.label||p.id;
      p.name.title=entry?.note?`${entry.label} · ${entry.note}`:p.name.textContent;
      p.picked.textContent=entry?.note||'';
      p.rating.hidden=true;
      p.node.classList.toggle('active',p===active());
      p.node.setAttribute('aria-label',`${p.name.textContent}，${p===active()?'活动面板':'版本面板'}`);
      return;
    }
    p.rating.hidden=false;
    const photo=sharedPhoto(p.id),value=photo?.rating||0;for(const [index,star] of p.stars.entries()){star.classList.toggle('rated',index<value);star.setAttribute('aria-pressed',String(value===index+1))}p.clearRating.disabled=!value;p.picked.textContent=selected().has(p.id)?'已选中':'';p.node.classList.toggle('active',p===active());p.node.setAttribute('aria-label',`${p.name.textContent}，${p===active()?'活动面板':'比较面板'}`);
  }

  function targetExportForCover(){
    if(!reviewMode||!reviewPhoto)return null;
    if(isSplitOrToggle()){
      const b=entryByKey(slotBKey),a=entryByKey(slotAKey);
      if(reviewView==='toggle')return (toggleShowB?b:a)?.isExport?(toggleShowB?b:a):null;
      return b?.isExport?b:(a?.isExport?a:null);
    }
    const p=active();
    const entry=p?entryByKey(p.id):null;
    return entry?.isExport?entry:null;
  }

  function updateControls(){
    for(const p of panels)describe(p);
    modeSelect.hidden=reviewMode;
    reviewSelect.hidden=!reviewMode;
    slotASelect.hidden=slotBSelect.hidden=!isSplitOrToggle();
    flipButton.hidden=!(reviewMode&&reviewView==='toggle');
    setCoverButton.hidden=!reviewMode;
    syncLabel.hidden=isSplitOrToggle();
    source.hidden=reviewMode;
    choose.hidden=reviewMode;
    prev.hidden=next.hidden=reviewMode;
    referenceButton.hidden=unpinButton.hidden=reviewMode||mode!==2;

    if(reviewMode){
      const coverTarget=targetExportForCover();
      const isAlreadyCover=coverTarget&&coverTarget.exportId===reviewPhoto?.primary_export_id;
      setCoverButton.disabled=!coverTarget||Boolean(isAlreadyCover);
      setCoverButton.textContent=isAlreadyCover?'已是当前封面':'设为封面';
      if(reviewView==='toggle'){
        const cur=entryByKey(toggleShowB?slotBKey:slotAKey);
        const alt=entryByKey(toggleShowB?slotAKey:slotBKey);
        flipButton.textContent=`当前：${cur?.shortLabel||cur?.label||''} · 切到${alt?.shortLabel||alt?.label||''}`;
      }
      fitButton.disabled=isSplitOrToggle()?!(splitState.readyA||splitState.readyB):!active()?.ready;
      actualButton.disabled=isSplitOrToggle()?false:!active();
      const faces=isSplitOrToggle()?splitState.eyeFaces:(active()?.eyeFaces||[]);
      const idx=isSplitOrToggle()?splitState.eyeIndex:(active()?.eyeIndex||0);
      eyeNextButton.hidden=faces.length<=1;
      if(faces.length>1)eyeNextButton.textContent=`下一人脸 (${idx+1}/${faces.length})`;
      eyeButton.disabled=!window.pywebview?.api?.detect_photo_eyes;
      hint.textContent=reviewView==='split'?'拖动中间分割线对比 · 滚轮缩放 · 拖动平移'
        :reviewView==='toggle'?'点击画布或按空格一键切换原片与成片 · 滚轮缩放'
        :'单击激活版本 · 同步缩放平移检查细节 · 可直接设为封面';
      return;
    }
    const p=active(),picked=p&&selected().has(p.id);choose.textContent=picked?'已选中':'选中照片';choose.setAttribute('aria-pressed',String(!!picked));choose.disabled=!p;fitButton.disabled=!p?.ready;actualButton.disabled=!p;
    referenceButton.disabled=referencePinned&&activeIndex===0;unpinButton.textContent=referencePinned?'取消固定':'固定参考';unpinButton.setAttribute('aria-pressed',String(referencePinned));grid.dataset.referencePinned=String(referencePinned);
    prev.disabled=!replacement(-1);next.disabled=!replacement(1);
    const faces=p?.eyeFaces||[];
    eyeNextButton.hidden=faces.length<=1;
    if(faces.length>1)eyeNextButton.textContent=`下一人脸 (${(p.eyeIndex||0)+1}/${faces.length})`;
    eyeButton.disabled=!p||!window.pywebview?.api?.detect_photo_eyes;
    hint.textContent='单击激活面板 · 使用上方按钮换图、选片与评分';
  }

  async function load(p,original=false){
    stopPan();release(p,Boolean(p.eyeZoomPending));p.originalRequested=original;const ticket=p.ticket,revision=session,id=p.id;
    const entry=reviewMode?entryByKey(id):null;
    p.node.dataset.id=id;
    p.name.textContent=reviewMode?(entry?.label||id):(sequence.find(photo=>photo.id===id)?.stem||id);
    p.name.title=p.name.textContent;
    p.message.textContent=original?'正在读取原始像素…':'正在读取预览…';p.canvas.setAttribute('aria-busy','true');p.retry.hidden=true;apply(p);updateControls();
    const valid=()=>dialog.open&&revision===session&&p.ticket===ticket&&p.id===id&&(!original||p===active()||p.eyeZoomPending);
    let decoded;
    try{
      const args=reviewMode
        ?[reviewPhoto.id,null,'auto',original,entry?.exportId??null]
        :[id,options.scanId??null,options.source||'auto',original];
      const result=await requestPreview(p,valid,args);if(!valid())return;
      if(!result?.url)throw new Error(result?.error||'无法读取此照片');
      if(original&&(!result.original||result.width!==result.original_width||result.height!==result.original_height))throw new Error('未能读取真实原始像素');
      decoded=new Image();decoded.src=result.url;await decoded.decode();if(!valid())return;
      if(decoded.naturalWidth!==result.width||decoded.naturalHeight!==result.height)throw new Error('预览尺寸校验失败');
      p.image.src=result.url;p.image.alt=p.name.textContent;p.image.hidden=false;p.width=result.width;p.height=result.height;p.ready=true;p.original=original;p.node.dataset.original=String(original);p.message.textContent='';p.canvas.setAttribute('aria-busy','false');
      fit(p);
      if(p.pendingEyeFace){
        const targetFace=p.pendingEyeFace;p.pendingEyeFace=null;p.eyeZoomPending=false;
        focusPanelOnEye(p,targetFace);
      }else if(original){p.scale=1;p.x=0;p.y=0;apply(p)}
      updateControls();
    }catch(error){
      p.pendingEyeFace=null;p.eyeZoomPending=false;
      if(valid()){p.message.textContent=error.message||'无法读取此照片';p.canvas.setAttribute('aria-busy','false');p.retry.hidden=false;updateControls()}
    }
    finally{decoded?.removeAttribute('src')}
  }

  function activate(index,focus=true){
    if(index===activeIndex){if(focus)active()?.canvas.focus({preventScroll:true});return}
    stopPan();const previous=active();activeIndex=index;
    // Even an in-flight original read loses its ticket when focus leaves it.
    if(previous&&!reviewMode){const wasOriginal=previous.original||previous.originalRequested;if(wasOriginal)load(previous,false)}
    const p=active();if(p&&!reviewMode)state.current=p.id;if(focus)p?.canvas.focus({preventScroll:true});status.textContent='';updateControls();
  }

  function createPanel(id,index){
    const node=el('section','compare-panel');node.dataset.id=id;const head=el('div','compare-panel-head'),name=el('span','compare-name'),rating=el('span','compare-rating'),picked=el('span','compare-picked'),zoom=el('output','compare-zoom');head.append(name,rating,picked,zoom);
    const canvas=el('div','compare-canvas');canvas.tabIndex=0;canvas.setAttribute('aria-label','比较照片，滚轮缩放，拖动平移');const image=el('img');image.draggable=false;image.hidden=true;const message=el('span','compare-status'),retry=button('重新读取',()=>load(p));retry.classList.add('compare-retry');retry.hidden=true;canvas.append(image,message,retry);node.append(head,canvas);
    const stars=[];rating.setAttribute('role','group');rating.setAttribute('aria-label','照片评分');
    for(let value=1;value<=5;value++){const star=button('',()=>{activate(index);rate(sharedPhoto(p.id)?.rating===value?0:value)});star.setAttribute('aria-label',`${value} 星`);star.title=`${value} 星，重复点击清除`;const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z');svg.append(path);star.append(svg);stars.push(star);rating.append(star)}
    const clearRating=button('0',()=>{activate(index);rate(0)});clearRating.setAttribute('aria-label','清除评分');clearRating.title='清除评分';rating.append(clearRating);
    const p={id,node,name,rating,stars,clearRating,picked,zoom,canvas,image,message,retry,ticket:0,width:0,height:0,scale:1,x:0,y:0,ready:false,original:false,originalRequested:false,eyeFaces:[],eyeIndex:0,pendingEyeFace:null,eyeZoomPending:false};
    node.addEventListener('pointerdown',()=>activate(index,false));canvas.addEventListener('focus',()=>activate(index,false));
    canvas.addEventListener('wheel',event=>{event.preventDefault();activate(index,false);if(!p.ready)return;const r=canvas.getBoundingClientRect(),old=p.scale,delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?r.height:1);p.scale=clamp(old*Math.exp(clamp(-delta*.0018,-.6,.6)),.01,16);const px=clamp(event.clientX-r.left-r.width/2,p.x-p.width*old/2,p.x+p.width*old/2),py=clamp(event.clientY-r.top-r.height/2,p.y-p.height*old/2,p.y+p.height*old/2);p.x=px-(px-p.x)*p.scale/old;p.y=py-(py-p.y)*p.scale/old;apply(p);synchronize(p)},{passive:false});
    canvas.addEventListener('pointerdown',event=>{if(event.button!==0||!p.ready||event.target.closest('button'))return;activate(index);stopPan();pan={p,id:event.pointerId,x:event.clientX,y:event.clientY,originX:p.x,originY:p.y};canvas.setPointerCapture(event.pointerId);canvas.classList.add('panning')});
    canvas.addEventListener('pointermove',event=>{if(pan?.p!==p||pan.id!==event.pointerId)return;event.preventDefault();p.x=pan.originX+event.clientX-pan.x;p.y=pan.originY+event.clientY-pan.y;constrain(p);synchronize(p)});
    for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,event=>{if(pan?.p===p&&pan.id===event.pointerId)stopPan()});
    grid.append(node);return p;
  }

  // --- Split Slider & Quick Toggle View (for Original vs Export / Version A vs B) ---
  function applySplitTransform(){
    if(!splitImgA||!splitImgB)return;
    const t=`translate(${splitState.x}px,${splitState.y}px) scale(${splitState.scale})`;
    splitImgA.style.transform=t;
    splitImgB.style.transform=t;
    if(splitZoomOut)splitZoomOut.textContent=(splitState.readyA||splitState.readyB)?`${splitState.original?'原始像素倍率':'预览倍率'} ${Math.round(splitState.scale*100)}%`:'—';
  }
  function fitSplitScale(){
    if(!splitCanvas||!splitState.width||!splitState.height)return 1;
    return Math.min(splitCanvas.clientWidth/splitState.width,splitCanvas.clientHeight/splitState.height,1);
  }
  function fitSplit(){
    if(!splitState.width||!splitState.height)return;
    splitState.scale=fitSplitScale();splitState.x=0;splitState.y=0;applySplitTransform();
  }
  function constrainSplit(){
    if(!splitCanvas||!splitState.width)return;
    const x=Math.max(0,(splitState.width*splitState.scale-splitCanvas.clientWidth)/2);
    const y=Math.max(0,(splitState.height*splitState.scale-splitCanvas.clientHeight)/2);
    splitState.x=clamp(splitState.x,-x,x);splitState.y=clamp(splitState.y,-y,y);applySplitTransform();
  }
  function focusSplitOnEye(face){
    if(!splitState.width||!face?.focus)return;
    const [fx,fy]=face.focus;
    splitState.scale=splitState.original?1:Math.max(1,fitSplitScale()*2.2);
    splitState.x=-(fx-0.5)*splitState.width*splitState.scale;
    splitState.y=-(fy-0.5)*splitState.height*splitState.scale;
    constrainSplit();
  }
  function applySplitView(){
    if(!splitWrapB||!splitHandle)return;
    const a=entryByKey(slotAKey),b=entryByKey(slotBKey);
    if(splitLabelA)splitLabelA.textContent=a?.label||'原片';
    if(splitLabelB)splitLabelB.textContent=b?.label||'成片';
    if(reviewView==='split'){
      splitWrapB.hidden=false;
      splitWrapB.style.clipPath=`inset(0 0 0 ${splitPos}%)`;
      splitHandle.hidden=false;
      splitHandle.style.left=`${splitPos}%`;
      splitHandle.setAttribute('aria-valuenow',String(Math.round(splitPos)));
      if(splitLabelA)splitLabelA.hidden=false;
      if(splitLabelB)splitLabelB.hidden=false;
    }else{
      // Quick toggle mode: show B on top or hide B to reveal A
      splitHandle.hidden=true;
      splitWrapB.style.clipPath='none';
      splitWrapB.hidden=!toggleShowB;
      if(splitLabelA)splitLabelA.hidden=toggleShowB;
      if(splitLabelB)splitLabelB.hidden=!toggleShowB;
    }
  }
  function renderSplitStage(){
    stopPan();for(const p of panels)release(p);panels=[];grid.replaceChildren();grid.dataset.mode=reviewView;
    const stage=el('section','compare-split-stage');
    const head=el('div','compare-panel-head');
    const headTitle=el('span','compare-name',`${reviewPhoto.stem} · ${reviewView==='split'?'滑动分割对比':'一键切换对比'}`);
    splitZoomOut=el('output','compare-zoom','—');
    head.append(headTitle,splitZoomOut);
    splitCanvas=el('div','compare-canvas compare-split-canvas');splitCanvas.tabIndex=0;
    splitCanvas.setAttribute('aria-label',reviewView==='split'?'滑动分割线对比画布，滚轮缩放，拖动平移':'一键切换对比画布，点击或按空格切换原片与成片');
    splitImgA=el('img');splitImgA.className='compare-layer-a';splitImgA.draggable=false;splitImgA.hidden=true;
    splitWrapB=el('div','compare-layer-b-wrap');
    splitImgB=el('img');splitImgB.className='compare-layer-b';splitImgB.draggable=false;splitImgB.hidden=true;
    splitWrapB.append(splitImgB);
    splitLabelA=el('span','compare-badge compare-badge-a');
    splitLabelB=el('span','compare-badge compare-badge-b');
    splitHandle=el('div','compare-split-handle');splitHandle.tabIndex=0;splitHandle.setAttribute('role','slider');
    splitHandle.setAttribute('aria-label','分割线位置');splitHandle.setAttribute('aria-valuemin','5');splitHandle.setAttribute('aria-valuemax','95');splitHandle.setAttribute('aria-valuenow',String(Math.round(splitPos)));
    splitHandle.append(el('span','compare-split-knob','⇄'));
    splitStatus=el('span','compare-status');
    splitCanvas.append(splitImgA,splitWrapB,splitHandle,splitLabelA,splitLabelB,splitStatus);
    stage.append(head,splitCanvas);grid.append(stage);

    splitHandle.addEventListener('pointerdown',event=>{
      if(event.button!==0)return;
      event.stopPropagation();event.preventDefault();
      splitDrag={id:event.pointerId};splitHandle.setPointerCapture(event.pointerId);
    });
    splitHandle.addEventListener('pointermove',event=>{
      if(splitDrag?.id!==event.pointerId)return;
      const r=splitCanvas.getBoundingClientRect();
      splitPos=clamp(((event.clientX-r.left)/Math.max(1,r.width))*100,5,95);
      applySplitView();
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture'])splitHandle.addEventListener(type,event=>{
      if(splitDrag?.id===event.pointerId){splitDrag=null;if(splitHandle.hasPointerCapture(event.pointerId))splitHandle.releasePointerCapture(event.pointerId)}
    });
    splitHandle.addEventListener('keydown',event=>{
      if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
        event.preventDefault();splitPos=clamp(splitPos+(event.key==='ArrowLeft'?-4:4),5,95);applySplitView();
      }
    });
    splitCanvas.addEventListener('wheel',event=>{
      event.preventDefault();if(!splitState.width)return;
      const r=splitCanvas.getBoundingClientRect(),old=splitState.scale,delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?r.height:1);
      splitState.scale=clamp(old*Math.exp(clamp(-delta*.0018,-.6,.6)),.01,16);
      const px=clamp(event.clientX-r.left-r.width/2,splitState.x-splitState.width*old/2,splitState.x+splitState.width*old/2);
      const py=clamp(event.clientY-r.top-r.height/2,splitState.y-splitState.height*old/2,splitState.y+splitState.height*old/2);
      splitState.x=px-(px-splitState.x)*splitState.scale/old;
      splitState.y=py-(py-splitState.y)*splitState.scale/old;
      applySplitTransform();
    },{passive:false});
    let downPos=null;
    splitCanvas.addEventListener('pointerdown',event=>{
      if(event.button!==0||!splitState.width||event.target.closest('.compare-split-handle'))return;
      stopPan();downPos={x:event.clientX,y:event.clientY};
      pan={p:null,canvas:splitCanvas,id:event.pointerId,x:event.clientX,y:event.clientY,originX:splitState.x,originY:splitState.y};
      splitCanvas.setPointerCapture(event.pointerId);splitCanvas.classList.add('panning');
    });
    splitCanvas.addEventListener('pointermove',event=>{
      if(pan?.canvas!==splitCanvas||pan.id!==event.pointerId)return;
      event.preventDefault();
      splitState.x=pan.originX+event.clientX-pan.x;splitState.y=pan.originY+event.clientY-pan.y;constrainSplit();
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture'])splitCanvas.addEventListener(type,event=>{
      if(pan?.canvas===splitCanvas&&pan.id===event.pointerId){
        const moved=downPos&&Math.hypot(event.clientX-downPos.x,event.clientY-downPos.y)>5;
        stopPan();
        if(type==='pointerup'&&reviewView==='toggle'&&!moved){toggleShowB=!toggleShowB;applySplitView();updateControls()}
      }
    });
    splitCanvas.addEventListener('keydown',event=>{
      if(reviewView==='toggle'&&(event.key===' '||event.key==='Enter')){event.preventDefault();toggleShowB=!toggleShowB;applySplitView();updateControls()}
    });
    applySplitView();
    loadSplit(false);
    splitCanvas.focus({preventScroll:true});
    updateControls();
  }

  async function loadSplit(original=false,pendingFace=null){
    const ticket=++splitState.ticket,revision=session;
    splitState.readyA=false;splitState.readyB=false;splitState.original=original;
    const entryA=entryByKey(slotAKey),entryB=entryByKey(slotBKey);
    if(splitStatus)splitStatus.textContent=original?'正在读取原始像素…':'正在读取对比图…';
    const valid=()=>dialog.open&&revision===session&&ticket===splitState.ticket&&isSplitOrToggle();
    const readOne=async entry=>{
      const result=await api('get_compare_preview',reviewPhoto.id,null,'auto',original,entry?.exportId??null);
      if(!result?.url)throw new Error(result?.error||'无法读取照片');
      const img=new Image();img.src=result.url;await img.decode();
      img.removeAttribute('src');
      return result;
    };
    try{
      const [resA,resB]=await Promise.all([readOne(entryA),readOne(entryB)]);
      if(!valid())return;
      splitImgA.src=resA.url;splitImgA.alt=entryA.label;splitImgA.hidden=false;
      splitImgB.src=resB.url;splitImgB.alt=entryB.label;splitImgB.hidden=false;
      // Align B's rendered box to A's coordinate space so split/toggle overlaps cleanly even if resized slightly.
      splitState.width=resA.width;splitState.height=resA.height;
      splitImgB.style.width=`${resA.width}px`;splitImgB.style.height=`${resA.height}px`;
      splitState.readyA=true;splitState.readyB=true;
      if(splitStatus)splitStatus.textContent='';
      if(pendingFace){focusSplitOnEye(pendingFace)}
      else{fitSplit();if(original){splitState.scale=1;splitState.x=0;splitState.y=0;applySplitTransform()}}
      applySplitView();updateControls();
    }catch(error){
      if(valid()){if(splitStatus)splitStatus.textContent=error.message||'无法读取对比图';updateControls()}
    }
  }

  // --- Eye Focus Localization (Single & Multi-Panel) ---
  async function runEyeFocus(){
    if(!window.pywebview?.api?.detect_photo_eyes)return;
    const revision=session;
    status.textContent='正在定位眼部…';
    if(isSplitOrToggle()){
      const entryA=entryByKey(slotAKey),entryB=entryByKey(slotBKey);
      try{
        let res=await api('detect_photo_eyes',reviewPhoto.id,null,'auto',entryA?.exportId??null);
        if(!dialog.open||revision!==session)return;
        if((!res?.faces?.length)&&entryB&&entryB.key!==entryA?.key){
          res=await api('detect_photo_eyes',reviewPhoto.id,null,'auto',entryB.exportId??null);
          if(!dialog.open||revision!==session)return;
        }
        const faces=res?.faces||[];
        splitState.eyeFaces=faces;splitState.eyeIndex=0;
        if(!faces.length){
          status.textContent=res?.error?`无法定位眼部：${res.error}`:'未检测到人脸或眼部，可滚轮缩放或点击原始像素 100%';
          updateControls();return;
        }
        status.textContent=faces.length>1?`已定位到第 1/${faces.length} 张人脸眼部`:'已对焦到眼部';
        if(!splitState.original)await loadSplit(true,faces[0]);
        else focusSplitOnEye(faces[0]);
        updateControls();
      }catch(err){if(dialog.open&&revision===session){status.textContent=err.message||'眼部定位失败';updateControls()}}
      return;
    }

    // Multi-panel eye focus (both multi-photo compare and side-by-side version compare)
    const targets=[...panels];
    const results=await Promise.allSettled(targets.map(p=>{
      const entry=reviewMode?entryByKey(p.id):null;
      const args=reviewMode
        ?[reviewPhoto.id,null,'auto',entry?.exportId??null]
        :[p.id,options.scanId??null,options.source||'auto',null];
      return api('detect_photo_eyes',...args);
    }));
    if(!dialog.open||revision!==session)return;
    let found=0,missed=0;
    for(let i=0;i<targets.length;i++){
      const p=targets[i],outcome=results[i];
      const data=outcome.status==='fulfilled'?outcome.value:null;
      const faces=data?.faces||[];
      p.eyeFaces=faces;p.eyeIndex=0;
      if(faces.length){
        found++;
        if(p.original){focusPanelOnEye(p,faces[0])}
        else{p.pendingEyeFace=faces[0];p.eyeZoomPending=true;load(p,true)}
      }else{
        missed++;
      }
    }
    if(found===0){
      status.textContent='未检测到人脸或眼部，已保持当前画面（可手动缩放或点原始像素 100%）';
    }else if(missed>0){
      status.textContent=`已对焦 ${found} 张照片的眼部，另有 ${missed} 张未检测到人脸`;
    }else{
      const activeFaces=active()?.eyeFaces||[];
      status.textContent=activeFaces.length>1?`已对焦全部照片眼部（当前面板共 ${activeFaces.length} 张人脸，可切换）`:'已对焦全部照片眼部';
    }
    updateControls();
  }

  function cycleEyeFocus(){
    if(isSplitOrToggle()){
      if(splitState.eyeFaces.length<=1)return;
      splitState.eyeIndex=(splitState.eyeIndex+1)%splitState.eyeFaces.length;
      focusSplitOnEye(splitState.eyeFaces[splitState.eyeIndex]);
      status.textContent=`已切换到第 ${splitState.eyeIndex+1}/${splitState.eyeFaces.length} 张人脸眼部`;
      updateControls();return;
    }
    const p=active();
    if(!p||p.eyeFaces.length<=1)return;
    p.eyeIndex=(p.eyeIndex+1)%p.eyeFaces.length;
    focusPanelOnEye(p,p.eyeFaces[p.eyeIndex]);
    status.textContent=`已切换到第 ${p.eyeIndex+1}/${p.eyeFaces.length} 张人脸眼部`;
    updateControls();
  }

  async function applySetCover(){
    const target=targetExportForCover();
    if(!target||!reviewPhoto||target.exportId===reviewPhoto.primary_export_id)return;
    const revision=session;
    try{
      await api('set_export_cover',reviewPhoto.id,target.exportId);
      if(!dialog.open||revision!==session)return;
      reviewPhoto.primary_export_id=target.exportId;
      invalidateLibraryPreviews();
      rebuildReviewEntries();
      populateSlotSelects();
      applySplitView();
      changed=true;
      status.textContent=`已将版本 ${target.version||''} 设为当前封面`;
      toast(`已将版本 ${target.version||''} 设为封面`);
      updateControls();
      hooks.refresh?.();
    }catch(err){if(dialog.open&&revision===session)status.textContent=err.message||'设置封面失败'}
  }

  function rebuildReviewEntries(){
    const linked=assets(reviewPhoto).filter(a=>a.kind==='export').sort((a,b)=>(a.version||0)-(b.version||0));
    reviewEntries=[{key:'orig',photoId:reviewPhoto.id,exportId:null,label:'原片',shortLabel:'原片',isExport:false,note:''}];
    for(const a of linked){
      const tags=[`版本 ${a.version||'?'}`];
      if(a.id===reviewPhoto.latest_export_id)tags.push('最新');
      if(a.id===reviewPhoto.primary_export_id)tags.push('封面');
      reviewEntries.push({
        key:a.id,photoId:reviewPhoto.id,exportId:a.id,version:a.version,
        label:tags.join(' · '),shortLabel:`版本 ${a.version||'?'}`,isExport:true,note:a.note||''
      });
    }
  }
  function populateSlotSelects(){
    for(const [sel,cur] of [[slotASelect,slotAKey],[slotBSelect,slotBKey]]){
      sel.replaceChildren();
      for(const entry of reviewEntries){
        const opt=el('option','',entry.note?`${entry.label}（${entry.note}）`:entry.label);
        opt.value=entry.key;sel.append(opt);
      }
      sel.value=cur;
    }
  }

  function render(ids,focusIndex){
    stopPan();for(const p of panels)release(p);grid.replaceChildren();activeIndex=focusIndex;grid.dataset.mode=mode;panels=ids.map(createPanel);modeSelect.value=String(mode);for(const p of panels)load(p);if(!reviewMode)state.current=active()?.id;active()?.canvas.focus({preventScroll:true});updateControls();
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
  reviewSelect.addEventListener('change',()=>{
    reviewView=reviewSelect.value;status.textContent='';
    if(isSplitOrToggle()){renderSplitStage()}
    else{
      const ids=reviewEntries.length>=3?reviewEntries.slice(0,4).map(e=>e.key):[slotAKey,slotBKey];
      mode=ids.length>2?4:2;synced=true;sync.checked=true;
      render(ids,Math.min(1,ids.length-1));
    }
  });
  slotASelect.addEventListener('change',()=>{slotAKey=slotASelect.value;status.textContent='';loadSplit(splitState.original)});
  slotBSelect.addEventListener('change',()=>{slotBKey=slotBSelect.value;status.textContent='';loadSplit(splitState.original)});
  sync.addEventListener('change',()=>{synced=sync.checked;if(synced)synchronize(active())});
  source.addEventListener('change',()=>{options.source=source.value;for(const p of panels)load(p)});
  function close(){if(!dialog.open)return;dialog.close();cleanup()}
  function cleanup(){
    if(!sequence.length&&!reviewMode)return;
    session++;stopPan();splitDrag=null;
    for(const p of panels)release(p);
    panels=[];sequence=[];reviewMode=false;reviewPhoto=null;reviewEntries=[];
    splitCanvas=splitImgA=splitImgB=splitWrapB=splitHandle=splitLabelA=splitLabelB=splitStatus=splitZoomOut=null;
    splitState={width:0,height:0,scale:1,x:0,y:0,readyA:false,readyB:false,original:false,ticket:0,eyeFaces:[],eyeIndex:0};
    grid.replaceChildren();status.textContent='';hooks.closed?.(changed);changed=false;
    if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true});
  }
  dialog.addEventListener('close',()=>{if(!dialog.open)cleanup()});dialog.addEventListener('cancel',event=>{event.preventDefault();close()});
  window.addEventListener('resize',()=>{if(dialog.open){stopPan();if(isSplitOrToggle())fitSplit();else panels.forEach(fit);updateControls()}});

  const controller={
    open(photos,openOptions={}){
      if(dialog.open)close();else cleanup();
      reviewMode=false;title.textContent='照片比较';
      options={...openOptions};sequence=[...new Map(photos.filter(p=>p?.id).map(p=>[p.id,p])).values()];if(sequence.length<2){sequence=[];return false}
      session++;changed=false;savedFour=[];referencePinned=true;synced=false;sync.checked=false;mode=Number(options.mode)===4?4:2;source.value=options.source||'auto';options.source=source.value||'auto';returnFocus=document.activeElement;dialog.showModal();
      const initial=sequence.findIndex(p=>p.id===options.initialId),ids=sequence.slice(0,mode).map(p=>p.id);if(initial>=mode)ids[1]=sequence[initial].id;render(ids,initial>=0&&initial<mode?initial:1);return true;
    },
    openVersions(photo,openOptions={}){
      if(!photo)return false;
      const linked=assets(photo).filter(a=>a.kind==='export');
      if(!linked.length)return false;
      if(dialog.open)close();else cleanup();
      reviewMode=true;reviewPhoto=photo;title.textContent='成片审片对比';
      rebuildReviewEntries();
      const targetId=openOptions.exportId||photo.latest_export_id||linked.at(-1).id;
      slotAKey='orig';
      slotBKey=reviewEntries.some(e=>e.key===targetId)?targetId:reviewEntries[1].key;
      splitPos=50;toggleShowB=true;
      reviewView=openOptions.mode==='toggle'?'toggle':openOptions.mode==='side'?'side':'split';
      reviewSelect.value=reviewView;
      populateSlotSelects();
      session++;changed=false;returnFocus=document.activeElement;dialog.showModal();
      if(isSplitOrToggle()){
        renderSplitStage();
      }else{
        const ids=openOptions.versionsOnly&&linked.length>=2
          ?reviewEntries.filter(e=>e.isExport).slice(-4).map(e=>e.key)
          :[slotAKey,slotBKey];
        mode=ids.length>2?4:2;synced=true;sync.checked=true;
        render(ids,ids.length-1);
      }
      return true;
    },
    close,isOpen:()=>dialog.open,
  };
  instance={controller,setCallbacks:value=>{hooks=value}};return controller;
}
