import {$,state} from './store.js';
import {attachGlass} from './glass.js';
import {spring,reducedMotion} from './motion.js';
let groups=[],sceneURL='',front=0;
let detailsAnimation=null,detailsVisible,detailsBefore=null,detailsTicket=0;
export function prepareSidebarDetails(){
  const host=$('#sidebar-details');if(!host)return;
  if(detailsVisible===!(state.view==='library'&&state.libraryScope==='all'))return;
  const style=getComputedStyle(host);detailsBefore=host.hidden?{opacity:0,transform:'translateY(-8px)'}:{opacity:Number(style.opacity),transform:style.transform};
}
export function syncSidebarDetails(){
  const host=$('#sidebar-details');if(!host)return;
  const show=!(state.view==='library'&&state.libraryScope==='all');
  if(show===detailsVisible)return;
  const initial=detailsVisible===undefined;detailsVisible=show;
  const ticket=++detailsTicket,style=getComputedStyle(host),from=detailsBefore||{opacity:Number(style.opacity),transform:style.transform};
  detailsBefore=null;detailsAnimation?.cancel();host.hidden=false;host.inert=!show;
  if(initial){host.hidden=!show;return}
  const motion=host.animate([
    {opacity:from.opacity,transform:from.transform},
    {opacity:show?1:0,transform:show?'translateY(0)':'translateY(-8px)'}
  ],{duration:280,easing:'cubic-bezier(.22,.8,.22,1)',fill:'both'});
  detailsAnimation=motion;
  motion.finished.then(()=>{
    if(ticket!==detailsTicket)return;
    host.hidden=!show;motion.cancel();detailsAnimation=null;
  },()=>{});
}
// The primary highlight runs on the browser's animation timeline. Repainting
// thumbnails or a delayed JS frame must not stretch the highlight's travel.
function topHighlight(lens){
  let target, animation;
  const transform=({x,y})=>`translate3d(${x}px,${y}px,0)`;
  function stop(){animation?.cancel();animation=null}
  function jump(next){stop();target=next;lens.style.transform=transform(next)}
  function to(next){
    if(next.x===target?.x&&next.y===target?.y)return;
    const from=getComputedStyle(lens).transform;
    // Keep the presented position until the compositor samples the first
    // keyframe. Writing the target now can flash it for one pending frame.
    stop();target=next;lens.style.transform=from;
    const travel=animation=lens.animate([{transform:from},{transform:transform(next)}],{
      // Spread the travel across the transition instead of covering almost
      // the entire distance during the first cold layout of the photo grid.
      duration:320,fill:'both',easing:'cubic-bezier(.36,.22,.36,1)',
    });
    travel.finished.then(()=>{if(animation===travel)jump(next)},()=>{});
  }
  return {stop,jump,to};
}
export function setupSidebar(){
  attachGlass($('.sidebar'),{radius:22,strength:12,blur:20});
  for(const selector of ['.sidebar nav','#activities-section','#people-body','#source-section'])registerSidebarGroup($(selector));
}
export function registerSidebarGroup(host){
    if(!host||groups.some(group=>group.host===host))return;
    const lens=document.createElement('div');lens.className='sidebar-selection';lens.setAttribute('aria-hidden','true');host.prepend(lens);
    const motion=host.matches('.sidebar nav')?topHighlight(lens):spring({x:0,y:0},value=>lens.style.transform=`translate3d(${value.x}px,${value.y}px,0)`);
    const group={host,lens,motion,seen:false,width:0,height:0};groups.push(group);
    new ResizeObserver(()=>{
      const width=host.clientWidth,height=host.clientHeight;
      if(width===group.width&&height===group.height)return;
      group.width=width;group.height=height;syncGroup(group,true);
    }).observe(host);
}
export function syncThumbnailControl(value=state.thumbSize){
  const input=$('#thumb-size');input.style.setProperty('--thumb-progress',((value-80)/640*100)+'%');$('#thumb-size-label').textContent=value;
}
export function syncSidebar(resize=false){
  syncThumbnailControl();
  for(const group of groups)syncGroup(group,resize);
}
function syncGroup(group,resize=false){
    const {host,lens,motion}=group,active=host.id==='people-body'
      ?host.querySelector('#people-all.active,#people-identities.active,[data-person].active')
      :host.id==='identities-section'?host.querySelector('#identities .side-item.active')
      :host.querySelector('.nav.active,.side-item.active');
    if(!active||!host.getClientRects().length||host.hidden){lens.hidden=true;motion.stop();group.seen=false;return}
    // Use layout geometry: the button's brief press scale is foreground feedback.
    // Sampling its transformed bounds would leave the selection film undersized.
    lens.hidden=false;lens.style.width=active.offsetWidth+'px';lens.style.height=active.offsetHeight+'px';
    let node=active,x=0,y=0;
    while(node&&node!==host){x+=node.offsetLeft;y+=node.offsetTop;node=node.offsetParent}
    const target={x,y};
    if(!group.seen||resize&&!host.matches('.sidebar nav')||reducedMotion()||document.body.dataset.inputMode==='keyboard')motion.jump(target);else motion.to(target);
    group.seen=true;
}
export function setSidebarScene(url){
  if(url===sceneURL)return;sceneURL=url;
  const layers=[...document.querySelectorAll('.sidebar-photo')];if(!layers.length)return;
  if(!url){layers.forEach(layer=>{layer.style.opacity=0;layer.style.backgroundImage='none'});return}
  front=1-front;layers[front].style.backgroundImage='url("'+url.replaceAll('"','%22')+'")';
  layers.forEach((layer,i)=>layer.style.opacity=i===front?'1':'0');
}
