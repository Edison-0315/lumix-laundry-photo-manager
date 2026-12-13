import {state,$,selected,visible,error} from './store.js';
import {preview} from './previews.js';
import {api} from './api.js';
import {spring,reducedMotion} from './motion.js';
import {spatialMotion} from './chrome-motion.js';
import {animateArrival} from './feedback-motion.js';

let sequence=[],index=0,token=0,ready=false,pan=null,returnFocus=null,selectionChanged=false;
let hooks={selection:()=>{},closed:()=>{}},motion;
let entryRect=null,entryFromInspector=false,forcedExport=false;
let pendingDoubleClick=null;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const active=()=>sequence[index];
// Springs stay in the first preview's coordinate space when full pixels arrive.
// Swapping the decoded bitmap therefore preserves presentation, target and velocity.
let imageWidth=0,imageHeight=0,originalPixels=false,actualIntent=false,pixelToken=0,pixelPending=false,retryPixels=null,readContext=null;
let readingOriginal=false,waitingOriginal=null;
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
async function actualViewer(anchor=actualAnchor(),showPreviewZoom=false){
  if(!ready||pixelPending)return;stopPan();actualIntent=true;
  function zoomAtAnchor(scale){motion.to({scale,x:anchor.x-anchor.rx*imageWidth*scale,y:anchor.y-anchor.ry*imageHeight*scale})}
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
  const photo=active(),picked=Boolean(photo&&selected().has(photo.id));
  $('#viewer-prev').disabled=index<=0;$('#viewer-next').disabled=index>=sequence.length-1;
  $('#viewer-position').textContent=sequence.length?`${index+1} / ${sequence.length}`:'';
  const select=$('#viewer-select');select.disabled=!photo;select.textContent=picked?'已选中':'选中照片';select.setAttribute('aria-pressed',String(picked));select.title=picked?'取消选择':'选中照片';
  for(const id of ['viewer-in','viewer-out','viewer-fit','viewer-actual'])$('#'+id).disabled=!ready;
  const rating=$('#viewer-rating');if(rating){const node=photo&&hooks.renderRating?.((state.view==='sd'?state.sourcePhotos:state.photos).find(p=>p.id===photo.id)||photo);rating.replaceChildren(...(node?[node]:[]));if(node&&hooks.rate){const clear=document.createElement('button');clear.textContent='清除评分';clear.onclick=()=>{selectionChanged=true;Promise.resolve(hooks.rate(photo.id,0)).then(syncControls).catch(error)};rating.append(clear)}}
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
async function loadPhoto({switching=false}={}){
  const photo=active();if(!photo)return;
  pendingDoubleClick=null;
  cancelOriginal();stopPan();motion.stop();$('#viewer-image').getAnimations().forEach(animation=>animation.cancel());ready=false;const request=++token;
  readContext={view:state.view,scanId:state.scanId,library:state.settings.library,revision:state.navigationRevision,export:(forcedExport||state.stage==='exports')&&state.view==='library'};
  originalPixels=false;imageWidth=imageHeight=0;
  state.current=photo.id;hooks.selection();
  $('#viewer-name').textContent=photo.stem;$('#viewer-image').hidden=true;$('#viewer-zoom').textContent='—';
  setLoading(true,'正在读取大图…');syncControls();
  const context=readContext;
  const valid=()=>request===token&&$('#viewer').open&&state.view===context.view&&state.scanId===context.scanId&&state.settings.library===context.library&&state.navigationRevision===context.revision;
  try{
    const result=await preview(photo,(forcedExport||state.stage==='exports')&&state.view==='library'?'export':'preview',state.view==='sd'?state.scanId:null);
    if(!valid())return;
    if(!result.url)throw new Error(result.error||'无法预览这张照片');
    // Decode offscreen so an older image's load/error cannot mutate the new one.
    const decoded=new Image();decoded.src=result.url;await decoded.decode();if(!valid())return;
    imageWidth=decoded.naturalWidth;imageHeight=decoded.naturalHeight;
    const image=$('#viewer-image');image.src=result.url;image.alt=photo.stem;image.hidden=false;ready=true;
    fitViewer();
    if(pendingDoubleClick){
      const {x,y}=pendingDoubleClick;pendingDoubleClick=null;toggleViewerZoom(x,y);
    }else if(entryRect&&spatialMotion()){
      const target=motion.value;motion.jump(transformAt(entryRect));motion.to(target);
    }else if(switching)animateArrival(image,{id:'viewer-photo-change',duration:125,opacity:.75});
    entryRect=null;if(!pixelPending)setLoading(false);syncControls();
  }catch(error){if(valid()){ready=false;pendingDoubleClick=null;setLoading(false,error.message||'无法预览这张照片');syncControls()}}
}
export function openViewer(id,origin=null,preferExport=false){
  forcedExport=preferExport;
  if(!$('#viewer').open){
    // Native close dispatches an event later. Flush a previous filtered session
    // before replacing its state if the user reopens within that same task.
    if(selectionChanged){hooks.closed(true);selectionChanged=false}
    sequence=[...visible()];index=sequence.findIndex(p=>p.id===id);if(index<0)return;
    selectionChanged=false;returnFocus=document.activeElement;entryFromInspector=Boolean(origin?.closest('.inspector'));entryRect=spatialMotion()?sourceRect(id,origin):null;
    $('#viewer').showModal();$('#viewer-canvas').focus({preventScroll:true});
  }else{const next=sequence.findIndex(p=>p.id===id);if(next<0)return;index=next;entryRect=null}
  return loadPhoto();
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
  function step(delta){if(sequence[index+delta]){entryRect=null;index+=delta;loadPhoto({switching:true})}}
  dialog.addEventListener('keydown',event=>{
    if(!dialog.open||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.defaultPrevented)return;
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    if(event.target.closest('input,select,textarea,[contenteditable]'))return;
    event.preventDefault();step(event.key==='ArrowLeft'?-1:1);
  });
  function toggle(){const photo=active();if(!photo)return;const set=selected();set.has(photo.id)?set.delete(photo.id):set.add(photo.id);state.anchor[state.view]=photo.id;selectionChanged=true;hooks.selection();syncControls()}
  $('#viewer-select').onclick=toggle;$('#viewer-retry').onclick=()=>retryPixels?actualViewer(retryPixels):loadPhoto();
  $('#viewer-in').onclick=()=>zoom(1.25);$('#viewer-out').onclick=()=>zoom(.8);$('#viewer-fit').onclick=()=>fitViewer();
  $('#viewer-actual').onclick=()=>actualViewer();
  $('#viewer-prev').onclick=()=>step(-1);$('#viewer-next').onclick=()=>step(1);
  $('#viewer-close').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    if(dialog.open)return; // A queued close event may arrive after an immediate reopen.
    const destination=ready&&spatialMotion()?(entryFromInspector?sourceRect(active()?.id,$('.inspector .large-thumb')):sourceRect(active()?.id)):null;
    if(destination){
      const value=motion.value,target=transformAt(destination),image=$('#viewer-image');
      const factor=imageWidth/image.naturalWidth;
      image.animate([{transform:`translate(${value.x}px,${value.y}px) scale(${value.scale*factor})`,opacity:1},{transform:`translate(${target.x}px,${target.y}px) scale(${target.scale*factor})`,opacity:.1}],{duration:180,easing:'cubic-bezier(.23,1,.32,1)',fill:'forwards'});
    }
    entryRect=null;pendingDoubleClick=null;
    token++;cancelOriginal();readContext=null;stopPan();motion.stop();ready=false;setLoading(false);hooks.closed(selectionChanged);selectionChanged=false;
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
