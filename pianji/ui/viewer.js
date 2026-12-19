import {state,$,selected,visible,error,toast} from './store.js';
import {preview} from './previews.js';
import {api} from './api.js';
import {spring,reducedMotion} from './motion.js';
import {spatialMotion} from './chrome-motion.js';
import {animateArrival} from './feedback-motion.js';

let sequence=[],index=0,token=0,ready=false,pan=null,returnFocus=null,selectionChanged=false;
let hooks={selection:()=>{},closed:()=>{}},motion;
let entryRect=null,entryFromInspector=false,forcedExport=false;
let resultView=null;
let pendingDoubleClick=null;
let lastStepDirection=1,slowSwitchTimer=0,restoreSelectFocus=false;
const SESSION_CACHE_LIMIT=12;
const sessionCache=new Map(),preloadInflight=new Map();
let preloadQueue=[],preloadEpoch=0,preloading=false;
const clamp=(n,min,max)=>Math.max(min,min>max?min:Math.min(max,n));
const active=()=>sequence[index];
// Springs stay in the first preview's coordinate space when full pixels arrive.
// Swapping the decoded bitmap therefore preserves presentation, target and velocity.
let imageWidth=0,imageHeight=0,originalPixels=false,actualIntent=false,pixelToken=0,pixelPending=false,retryPixels=null,readContext=null;
let readingOriginal=false,waitingOriginal=null;
let eyeFaces=[],eyeIndex=0,eyePhotoKey='',eyeToken=0,eyeBusy=false;

function sessionKind(){
  return !resultView&&(forcedExport||state.stage==='exports')&&state.view==='library'?'export':'preview';
}
function sessionScanId(){
  return state.view==='sd'?state.scanId:null;
}
function sessionKey(photoId,kind,scanId){
  return `${scanId||''}:${kind}:${photoId}`;
}
function storeSessionEntry(key,entry){
  if(sessionCache.has(key)){
    const prev=sessionCache.get(key);
    if(prev!==entry)prev.img?.removeAttribute('src');
    sessionCache.delete(key);
  }
  sessionCache.set(key,entry);
  while(sessionCache.size>SESSION_CACHE_LIMIT){
    const oldestKey=sessionCache.keys().next().value;
    const evicted=sessionCache.get(oldestKey);
    evicted?.img?.removeAttribute('src');
    sessionCache.delete(oldestKey);
  }
}
function clearSessionPreloads(){
  preloadEpoch++;
  preloadQueue=[];
  preloadInflight.clear();
  for(const entry of sessionCache.values())entry?.img?.removeAttribute('src');
  sessionCache.clear();
}
function clearSlowSwitchIndicator(){
  clearTimeout(slowSwitchTimer);
  slowSwitchTimer=0;
  $('#viewer-canvas')?.classList.remove('viewer-switching-slow');
}
function fetchAndDecodePreview(photo,kind,scanId,{revalidate=false}={}){
  const key=sessionKey(photo.id,kind,scanId);
  if(!revalidate&&sessionCache.has(key)){
    const hit=sessionCache.get(key);
    storeSessionEntry(key,hit);
    return Promise.resolve(hit);
  }
  if(!revalidate&&preloadInflight.has(key))return preloadInflight.get(key);
  const task=(async()=>{
    const result=await preview(photo,kind,scanId,{preferCache:!revalidate});
    if(!result?.url)throw new Error(result?.error||'无法预览这张照片');
    const decoded=new Image();
    decoded.src=result.url;
    await decoded.decode();
    return {url:result.url,width:decoded.naturalWidth,height:decoded.naturalHeight,img:decoded};
  })();
  preloadInflight.set(key,task);
  task.finally(()=>{if(preloadInflight.get(key)===task)preloadInflight.delete(key)}).catch(()=>{});
  return task;
}
function scheduleNeighborPreloads(direction=lastStepDirection){
  preloadEpoch++;
  preloadQueue=[];
  if(!$('#viewer').open||!ready||pixelPending||sequence.length<=1)return;
  const offsets=direction>=0?[1,2,-1]:[-1,-2,1];
  const kind=sessionKind(),scanId=sessionScanId(),epoch=preloadEpoch;
  const context=readContext;
  for(const offset of offsets){
    const neighbor=sequence[index+offset];
    if(!neighbor)continue;
    const key=sessionKey(neighbor.id,kind,scanId);
    if(sessionCache.has(key)||preloadInflight.has(key))continue;
    preloadQueue.push({neighbor,kind,scanId,key,epoch,context});
  }
  pumpNeighborPreloads();
}
function pumpNeighborPreloads(){
  if(preloading||!preloadQueue.length||!$('#viewer').open||pixelPending)return;
  const item=preloadQueue.shift();
  if(!item||item.epoch!==preloadEpoch)return;
  const stillValid=()=>item.epoch===preloadEpoch&&$('#viewer').open&&readContext===item.context&&!pixelPending;
  if(!stillValid())return;
  preloading=true;
  fetchAndDecodePreview(item.neighbor,item.kind,item.scanId,{revalidate:false})
    .then(entry=>{
      if(!$('#viewer').open||state.settings.library!==item.context.library||state.scanId!==item.context.scanId){
        entry?.img?.removeAttribute('src');
        return;
      }
      storeSessionEntry(item.key,entry);
    })
    .catch(()=>{})
    .finally(()=>{
      preloading=false;
      if(item.epoch===preloadEpoch)pumpNeighborPreloads();
    });
}

function pumpOriginal(){
  if(readingOriginal||!waitingOriginal)return;
  const request=waitingOriginal;waitingOriginal=null;
  if(!request.valid()){request.resolve(null);pumpOriginal();return}
  readingOriginal=true;
  Promise.resolve().then(()=>request.valid()?api('get_compare_preview',...request.args):null).then(request.resolve,request.reject).finally(()=>{readingOriginal=false;pumpOriginal()});
}
function readOriginal(valid,args){return new Promise((resolve,reject)=>{waitingOriginal?.resolve(null);waitingOriginal={valid,args,resolve,reject};pumpOriginal()})}
function paint(value){
  const image=$('#viewer-image'),factor=imageWidth/(image.naturalWidth||imageWidth||1);
  image.style.transform=`translate(${value.x}px,${value.y}px) scale(${value.scale*factor})`;
  const kind=originalPixels?'原始像素倍率':'预览倍率',label=(originalPixels?'':'预览 ')+Math.round(value.scale*(originalPixels?factor:1)*100)+'%';
  if($('#viewer-zoom').textContent!==label)$('#viewer-zoom').textContent=label;
  $('#viewer-zoom').setAttribute('aria-label',kind);$('#viewer-zoom').title=kind;
}
function cancelOriginal(){pixelToken++;pixelPending=false;retryPixels=null;actualIntent=false;if(ready)setLoading(false)}
function fitScale(){const canvas=$('#viewer-canvas');return Math.min(canvas.clientWidth/imageWidth,canvas.clientHeight/imageHeight,originalPixels?$('#viewer-image').naturalWidth/imageWidth:1)}
function actualAnchor(clientX,clientY){
  const r=$('#viewer-canvas').getBoundingClientRect(),value=motion.value;
  const x=(clientX??r.left+r.width/2)-r.left-r.width/2,y=(clientY??r.top+r.height/2)-r.top-r.height/2;
  return {x,y,rx:clamp((x-value.x)/(imageWidth*value.scale),-.5,.5),ry:clamp((y-value.y)/(imageHeight*value.scale),-.5,.5)};
}
function resetEyeFocus(){
  eyeToken++;eyeBusy=false;eyeFaces=[];eyeIndex=0;eyePhotoKey='';
  const nextBtn=$('#viewer-eye-next');
  if(nextBtn){nextBtn.hidden=true;nextBtn.textContent='下一人脸'}
}
function focusViewerFace(face){
  if(!face?.focus||!ready)return;
  const [fx,fy]=face.focus;
  actualViewer({x:0,y:0,rx:clamp(fx-0.5,-0.5,0.5),ry:clamp(fy-0.5,-0.5,0.5),clamp:true},true);
}
async function eyeFocusViewer(){
  const photo=active();
  if(!photo||!ready||eyeBusy||!window.pywebview?.api?.detect_photo_eyes)return;
  const kind=sessionKind(),scanId=sessionScanId(),key=sessionKey(photo.id,kind,scanId);
  if(eyePhotoKey===key&&eyeFaces.length){
    focusViewerFace(eyeFaces[eyeIndex]);
    return;
  }
  const req=++eyeToken,photoToken=token,context=readContext;
  eyeBusy=true;syncControls();
  const valid=()=>req===eyeToken&&photoToken===token&&$('#viewer').open&&context===readContext;
  try{
    const res=await api('detect_photo_eyes',photo.id,scanId,kind==='export'?'export':'auto');
    if(!valid())return;
    eyeBusy=false;
    const faces=res?.faces||[];
    eyeFaces=faces;eyeIndex=0;eyePhotoKey=key;
    if(!faces.length){
      toast(res?.error?`无法定位眼部：${res.error}`:'未检测到人脸或眼部，可双击手动 100% 放大');
      syncControls();return;
    }
    if(faces.length>1)toast(`检测到 ${faces.length} 张人脸，已对焦主人物眼部`);
    focusViewerFace(faces[0]);
    syncControls();
  }catch(err){
    if(valid()){eyeBusy=false;toast(err.message||'眼部定位失败');syncControls()}
  }
}
function cycleViewerEye(){
  if(!ready||eyeFaces.length<=1)return;
  eyeIndex=(eyeIndex+1)%eyeFaces.length;
  focusViewerFace(eyeFaces[eyeIndex]);
  toast(`已切换到第 ${eyeIndex+1}/${eyeFaces.length} 张人脸眼部`);
  syncControls();
}
async function actualViewer(anchor=actualAnchor(),showPreviewZoom=false){
  if(!ready||pixelPending)return;stopPan();actualIntent=true;preloadEpoch++;preloadQueue=[];
  function zoomAtAnchor(scale){
    const target={scale,x:anchor.x-anchor.rx*imageWidth*scale,y:anchor.y-anchor.ry*imageHeight*scale};
    motion.to(anchor.clamp?constrain(target):target);
  }
  if(originalPixels){zoomAtAnchor($('#viewer-image').naturalWidth/imageWidth);return}
  if(showPreviewZoom)zoomAtAnchor(fitScale()*1.6);
  const request=++pixelToken,photoToken=token,context=readContext;
  const valid=()=>request===pixelToken&&photoToken===token&&$('#viewer').open&&context===readContext&&state.view===context.view&&state.scanId===context.scanId&&state.settings.library===context.library&&state.navigationRevision===context.revision;
  pixelPending=true;retryPixels=anchor;setLoading(true,'正在读取原始像素…');
  let decoded;
  try{
    const result=await readOriginal(valid,[active().id,context.view==='sd'?context.scanId:null,context.export?'export':'auto',true]);if(!valid())return;
    if(!result?.url)throw new Error(result?.error||'无法读取原始像素');
    if(!result.original||result.width!==result.original_width||result.height!==result.original_height)throw new Error('未能读取真实原始像素');
    decoded=new Image();decoded.src=result.url;await decoded.decode();if(!valid())return;
    if(decoded.naturalWidth!==result.width||decoded.naturalHeight!==result.height)throw new Error('原始像素尺寸校验失败');
    // Embedded RAW previews may crop or round the full sensor aspect ratio.
    imageHeight=imageWidth*result.height/result.width;
    $('#viewer-image').src=result.url;originalPixels=true;pixelPending=false;retryPixels=null;paint(motion.value);setLoading(false);zoomAtAnchor(result.width/imageWidth);
  }catch(error){if(valid()){pixelPending=false;actualIntent=false;setLoading(false,error.message||'无法读取原始像素')}}
  finally{decoded?.removeAttribute('src')}
}

function toggleViewerZoom(x,y){
  if(actualIntent||motion.target.scale>fitScale()+.001)fitViewer(true);
  else actualViewer(actualAnchor(x,y),true);
}

function sourceRect(id,origin=null){
  const source=origin||[...$('#gallery').querySelectorAll('.photo')].find(card=>card.dataset.id===id)?.querySelector('.picture');
  if(!source?.isConnected)return null;
  const rect=source.getBoundingClientRect(),clip=origin?{top:0,left:0,right:innerWidth,bottom:innerHeight}:$('#gallery').getBoundingClientRect();
  if(rect.bottom<=clip.top||rect.top>=clip.bottom||rect.right<=clip.left||rect.left>=clip.right)return null;
  return {x:rect.x,y:rect.y,width:rect.width,height:rect.height};
}
function transformAt(rect){
  const canvas=$('#viewer-canvas').getBoundingClientRect();
  return {scale:Math.min(rect.width/imageWidth,rect.height/imageHeight),x:rect.x+rect.width/2-canvas.x-canvas.width/2,y:rect.y+rect.height/2-canvas.y-canvas.height/2};
}
function bounds(scale){
  const canvas=$('#viewer-canvas');
  return {x:Math.max(0,(imageWidth*scale-canvas.clientWidth)/2),y:Math.max(0,(imageHeight*scale-canvas.clientHeight)/2)};
}
function constrain(value){const b=bounds(value.scale);return {...value,x:clamp(value.x,-b.x,b.x),y:clamp(value.y,-b.y,b.y)}}
function rubber(value,bound,dimension){
  const edge=clamp(value,-bound,bound),over=value-edge;
  return edge+over*dimension*.35/(dimension+.35*Math.abs(over));
}
function unRubber(value,bound,dimension){
  const edge=clamp(value,-bound,bound),over=value-edge;
  return edge+over*dimension/(.35*Math.max(1,dimension-Math.abs(over)));
}
function syncControls(){
  const photo=active(),picked=Boolean(photo&&(resultView?.selection||selected()).has(photo.id));
  $('#viewer-prev').disabled=index<=0;$('#viewer-next').disabled=index>=sequence.length-1;
  $('#viewer-position').textContent=sequence.length?`${index+1} / ${sequence.length}`:'';
  const select=$('#viewer-select');
  const selectHadFocus=document.activeElement===select;
  const shouldDisableSelect=!photo||!ready;
  if(shouldDisableSelect&&selectHadFocus)restoreSelectFocus=true;
  select.disabled=shouldDisableSelect;
  if(!shouldDisableSelect&&restoreSelectFocus){restoreSelectFocus=false;select.focus({preventScroll:true})}
  select.textContent=picked?'已选中':'选中照片';select.setAttribute('aria-pressed',String(picked));select.title=picked?'取消选择':'选中照片';
  for(const id of ['viewer-in','viewer-out','viewer-fit','viewer-actual'])$('#'+id).disabled=!ready;
  const eyeBtn=$('#viewer-eye'),eyeNextBtn=$('#viewer-eye-next');
  if(eyeBtn){eyeBtn.disabled=!ready||eyeBusy||!window.pywebview?.api?.detect_photo_eyes;eyeBtn.textContent=eyeBusy?'定位中…':'眼部对焦'}
  if(eyeNextBtn){
    eyeNextBtn.hidden=!ready||eyeFaces.length<=1;
    if(eyeFaces.length>1)eyeNextBtn.textContent=`下一人脸 (${eyeIndex+1}/${eyeFaces.length})`;
  }
  const rating=$('#viewer-rating');
  if(rating){
    const node=photo&&hooks.renderRating?.((state.view==='sd'?state.sourcePhotos:state.photos).find(p=>p.id===photo.id)||photo);
    rating.replaceChildren(...(node?[node]:[]));
    if(node&&hooks.rate){
      const clear=document.createElement('button');
      clear.textContent='清除评分';
      clear.onclick=()=>{if(!ready)return;selectionChanged=true;Promise.resolve(hooks.rate(photo.id,0)).then(syncControls).catch(error)};
      rating.append(clear);
    }
    rating.querySelectorAll('button').forEach(b=>{b.disabled=!ready});
  }
}
function setLoading(loading,message=''){
  $('#viewer-canvas').setAttribute('aria-busy',String(loading));$('#viewer-error').textContent=message;
  $('#viewer-retry').hidden=loading||!message;$('#viewer-status').hidden=!loading&&!message;
}
function stopPan(){
  if(!pan)return;const id=pan.id;pan=null;$('#viewer-canvas').classList.remove('panning');
  if($('#viewer-canvas').hasPointerCapture(id))$('#viewer-canvas').releasePointerCapture(id);
}
export function fitViewer(animate=false){
  if(!ready)return;
  cancelOriginal();stopPan();const next={scale:fitScale(),x:0,y:0};
  if(animate)motion.to(next);else motion.jump(next);
}
function commitDecodedPhoto(photo,entry,switching){
  clearSlowSwitchIndicator();
  imageWidth=entry.width;imageHeight=entry.height;
  const image=$('#viewer-image');
  image.src=entry.url;image.alt=photo.stem;image.hidden=false;ready=true;
  fitViewer();
  if(pendingDoubleClick){
    const {x,y}=pendingDoubleClick;pendingDoubleClick=null;toggleViewerZoom(x,y);
  }else if(entryRect&&spatialMotion()){
    const target=motion.value;motion.jump(transformAt(entryRect));motion.to(target);
  }else if(switching){
    animateArrival(image,{id:'viewer-photo-change',duration:115,opacity:.82});
  }
  entryRect=null;
  if(!pixelPending)setLoading(false);
  syncControls();
  scheduleNeighborPreloads(lastStepDirection);
}
async function loadPhoto({switching=false,revalidate=false}={}){
  const photo=active();if(!photo)return;
  pendingDoubleClick=null;
  resetEyeFocus();
  clearSlowSwitchIndicator();
  preloadEpoch++;preloadQueue=[];
  cancelOriginal();stopPan();motion.stop();$('#viewer-image').getAnimations().forEach(animation=>animation.cancel());
  const request=++token;
  const kind=sessionKind(),scanId=sessionScanId(),key=sessionKey(photo.id,kind,scanId);
  readContext={view:state.view,scanId:state.scanId,library:state.settings.library,revision:state.navigationRevision,export:kind==='export'};
  originalPixels=false;
  if(!resultView)state.current=photo.id;
  $('#viewer-name').textContent=photo.stem;

  // Synchronous zero-flicker fast path when neighbor was preloaded & decoded in session memory.
  const cached=!revalidate?sessionCache.get(key):null;
  if(cached){
    storeSessionEntry(key,cached);
    commitDecodedPhoto(photo,cached,switching);
    return;
  }

  ready=false;
  const image=$('#viewer-image');
  const retainPrevious=Boolean(switching&&!image.hidden&&image.getAttribute('src'));
  if(!retainPrevious){
    imageWidth=imageHeight=0;
    image.hidden=true;
    $('#viewer-zoom').textContent='—';
    setLoading(true,'正在读取大图…');
  }else{
    $('#viewer-canvas').setAttribute('aria-busy','true');
    $('#viewer-error').textContent='';
    $('#viewer-retry').hidden=true;
    $('#viewer-status').hidden=true;
    slowSwitchTimer=setTimeout(()=>{
      slowSwitchTimer=0;
      if(request===token&&!ready&&$('#viewer').open){
        $('#viewer-canvas').classList.add('viewer-switching-slow');
        setLoading(true,'正在读取大图…');
      }
    },100);
  }
  syncControls();
  const context=readContext;
  const valid=()=>request===token&&$('#viewer').open&&state.view===context.view&&state.scanId===context.scanId&&state.settings.library===context.library&&state.navigationRevision===context.revision;
  try{
    const entry=await fetchAndDecodePreview(photo,kind,scanId,{revalidate});
    if(!valid()){
      if(!sessionCache.has(key))storeSessionEntry(key,entry);
      return;
    }
    storeSessionEntry(key,entry);
    commitDecodedPhoto(photo,entry,switching);
  }catch(err){
    if(valid()){
      clearSlowSwitchIndicator();
      ready=false;imageWidth=imageHeight=0;
      image.hidden=true;$('#viewer-zoom').textContent='—';
      pendingDoubleClick=null;
      setLoading(false,err.message||'无法预览这张照片');
      syncControls();
    }
  }
}
export function openViewer(id,origin=null,preferExport=false,results=null){
  forcedExport=preferExport;
  let freshlyOpened=false;
  if(!$('#viewer').open){
    // Native close dispatches an event later. Flush a previous filtered session
    // before replacing its state if the user reopens within that same task.
    if(selectionChanged){hooks.closed(true);selectionChanged=false}
    clearSessionPreloads();
    lastStepDirection=1;
    restoreSelectFocus=false;
    resultView=results;
    sequence=[...(results?.photos||visible())];index=sequence.findIndex(p=>p.id===id);if(index<0){resultView=null;return}
    selectionChanged=false;returnFocus=document.activeElement;entryFromInspector=Boolean(origin?.closest('.inspector'));entryRect=spatialMotion()?sourceRect(id,origin):null;
    $('#viewer').showModal();$('#viewer-canvas').focus({preventScroll:true});
    freshlyOpened=true;
  }else{
    const next=sequence.findIndex(p=>p.id===id);if(next<0)return;
    lastStepDirection=next>=index?1:-1;
    index=next;entryRect=null;
  }
  return loadPhoto({switching:!freshlyOpened,revalidate:freshlyOpened});
}
export function setupViewer(callbacks){
  hooks=callbacks;const canvas=$('#viewer-canvas'),dialog=$('#viewer');
  if(!$('#viewer-rating')){const rating=document.createElement('div');rating.id='viewer-rating';$('.viewer-hint').prepend(rating)}
  motion=spring({scale:1,x:0,y:0},paint);
  $('#viewer-actual').title='按需读取真实原始像素';
  $('.viewer-hint span').textContent='滚轮缩放 · 拖动平移 · 双击适应窗口 / 原始像素';
  $('.viewer-hint span:last-child').textContent='← / → 切换照片 · 上方按钮选片与关闭';
  function zoom(factor,clientX,clientY){
    if(!ready)return;cancelOriginal();stopPan();const r=canvas.getBoundingClientRect(),value=motion.value;
    const pixelUnit=originalPixels?$('#viewer-image').naturalWidth/imageWidth:1;
    const targetScale=clamp(motion.target.scale*factor,.02*pixelUnit,16*pixelUnit),ratio=targetScale/value.scale;
    const px=(clientX??r.left+r.width/2)-r.left-r.width/2,py=(clientY??r.top+r.height/2)-r.top-r.height/2;
    const anchorX=clamp(px,value.x-imageWidth*value.scale/2,value.x+imageWidth*value.scale/2);
    const anchorY=clamp(py,value.y-imageHeight*value.scale/2,value.y+imageHeight*value.scale/2);
    // Both translation and scale use the same spring, keeping this image pixel anchored.
    const next={scale:targetScale,x:anchorX-(anchorX-value.x)*ratio,y:anchorY-(anchorY-value.y)*ratio};
    // Preserve the pointed pixel even when a zoom interrupts the entry flight.
    // Keep at least a small photo edge visible without forcing it back to center.
    const width=imageWidth*targetScale,height=imageHeight*targetScale;
    const limitX=(width+r.width)/2-Math.min(48,width/2,r.width/2),limitY=(height+r.height)/2-Math.min(48,height/2,r.height/2);
    next.x=clamp(next.x,-limitX,limitX);next.y=clamp(next.y,-limitY,limitY);
    motion.to(next);
  }
  function step(delta){
    if(sequence[index+delta]){
      entryRect=null;
      lastStepDirection=delta>=0?1:-1;
      index+=delta;
      loadPhoto({switching:true,revalidate:false});
    }
  }
  dialog.addEventListener('keydown',event=>{
    if(!dialog.open||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.defaultPrevented)return;
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    if(event.target.closest('input,select,textarea,[contenteditable]'))return;
    event.preventDefault();step(event.key==='ArrowLeft'?-1:1);
  });
  function toggle(){
    const photo=active();if(!photo||!ready)return;
    if(resultView){resultView.toggle(photo.id);syncControls();return}
    const set=selected();set.has(photo.id)?set.delete(photo.id):set.add(photo.id);
    state.anchor[state.view]=photo.id;selectionChanged=true;hooks.selection();syncControls();
  }
  $('#viewer-select').onclick=toggle;$('#viewer-retry').onclick=()=>retryPixels?actualViewer(retryPixels):loadPhoto({revalidate:true});
  $('#viewer-in').onclick=()=>zoom(1.25);$('#viewer-out').onclick=()=>zoom(.8);$('#viewer-fit').onclick=()=>fitViewer();
  $('#viewer-actual').onclick=()=>actualViewer();
  const eyeBtn=$('#viewer-eye'),eyeNextBtn=$('#viewer-eye-next');
  if(eyeBtn)eyeBtn.onclick=()=>eyeFocusViewer();
  if(eyeNextBtn)eyeNextBtn.onclick=()=>cycleViewerEye();
  $('#viewer-prev').onclick=()=>step(-1);$('#viewer-next').onclick=()=>step(1);
  $('#viewer-close').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    if(dialog.open)return; // A queued close event may arrive after an immediate reopen.
    clearSlowSwitchIndicator();
    restoreSelectFocus=false;
    const destination=ready&&spatialMotion()?(resultView?sourceRect(active()?.id,resultView.thumbnail(active()?.id)):entryFromInspector?sourceRect(active()?.id,$('.inspector .large-thumb')):sourceRect(active()?.id)):null;
    if(destination){
      const value=motion.value,target=transformAt(destination),image=$('#viewer-image');
      const factor=imageWidth/image.naturalWidth;
      image.animate([{transform:`translate(${value.x}px,${value.y}px) scale(${value.scale*factor})`,opacity:1},{transform:`translate(${target.x}px,${target.y}px) scale(${target.scale*factor})`,opacity:.1}],{duration:180,easing:'cubic-bezier(.23,1,.32,1)',fill:'forwards'});
    }
    clearSessionPreloads();
    resetEyeFocus();
    entryRect=null;pendingDoubleClick=null;
    token++;cancelOriginal();readContext=null;stopPan();motion.stop();ready=false;setLoading(false);hooks.closed(selectionChanged);selectionChanged=false;
    if(resultView){resultView=null;returnFocus?.focus({preventScroll:true});return}
    const card=[...$('#gallery').querySelectorAll('.photo')].find(node=>node.dataset.id===state.current);
    const target=card||(returnFocus?.isConnected&&returnFocus!==document.body?returnFocus:$('#gallery'));
    if(card)card.tabIndex=-1;target.focus({preventScroll:true});
  });
  canvas.addEventListener('dblclick',e=>{
    if(e.target.closest('button,input,select,textarea,[contenteditable]'))return;
    e.preventDefault();
    if(ready)toggleViewerZoom(e.clientX,e.clientY);
    else if(canvas.getAttribute('aria-busy')==='true')pendingDoubleClick=pendingDoubleClick?null:{x:e.clientX,y:e.clientY};
  });
  canvas.addEventListener('wheel',e=>{
    e.preventDefault();const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);
    zoom(Math.exp(clamp(-pixels*.0018,-.4,.4)),e.clientX,e.clientY);
  },{passive:false});
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0||!ready||pan||e.target.closest('button'))return;
    // Do not let a late decode move the image underneath a held pointer.
    // Preserve the requested mode so a second double click still reverses to fit.
    if(pixelPending){cancelOriginal();actualIntent=true}
    motion.stop();canvas.focus({preventScroll:true});const value=motion.value;
    const b=bounds(value.scale);
    pan={id:e.pointerId,x:e.clientX,y:e.clientY,origin:value,rawX:unRubber(value.x,b.x,canvas.clientWidth),rawY:unRubber(value.y,b.y,canvas.clientHeight),time:e.timeStamp,vx:0,vy:0};
    canvas.setPointerCapture(e.pointerId);canvas.classList.add('panning');
  });
  canvas.addEventListener('pointermove',e=>{
    if(!pan||pan.id!==e.pointerId)return;e.preventDefault();if(pixelPending&&(Math.abs(e.clientX-pan.x)>2||Math.abs(e.clientY-pan.y)>2))cancelOriginal();const dt=e.timeStamp-pan.time,b=bounds(pan.origin.scale);
    const next={...pan.origin,x:rubber(pan.rawX+e.clientX-pan.x,b.x,canvas.clientWidth),y:rubber(pan.rawY+e.clientY-pan.y,b.y,canvas.clientHeight)};
    const previous=motion.value;if(dt>0){pan.vx=(next.x-previous.x)/dt*1000;pan.vy=(next.y-previous.y)/dt*1000}pan.time=e.timeStamp;motion.jump(next);
  });
  function release(e,cancel=false){
    if(!pan||pan.id!==e.pointerId)return;
    const value=motion.value,age=e.timeStamp-pan.time;
    const velocity=cancel||age>90?{x:0,y:0}:{x:clamp(pan.vx,-1800,1800),y:clamp(pan.vy,-1800,1800)};
    const next=constrain({...value,x:value.x+velocity.x*.1,y:value.y+velocity.y*.1});
    stopPan();motion.to(next,velocity);
  }
  canvas.addEventListener('pointerup',e=>release(e));canvas.addEventListener('pointercancel',e=>release(e,true));
  canvas.addEventListener('lostpointercapture',e=>release(e,true));
  window.addEventListener('resize',()=>{if(dialog.open)fitViewer()});
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',()=>{if(reducedMotion())motion.jump(constrain(motion.target))});
}
