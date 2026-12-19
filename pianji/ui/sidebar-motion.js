import {$,state} from './store.js';
import {attachGlass} from './glass.js';
import {spring,reducedMotion} from './motion.js';
let groups=[],sceneURL='',front=0;
export function setupSidebar(){
  attachGlass($('.sidebar'),{radius:28,strength:20,blur:16});
  attachGlass($('.thumbnail-control'),{radius:22,strength:12,blur:12});
  for(const selector of ['.sidebar nav','#activities-section','#people-body','#source-section']){
    const host=$(selector),lens=document.createElement('div');lens.className='sidebar-selection';lens.setAttribute('aria-hidden','true');host.prepend(lens);
    attachGlass(lens,{radius:13,strength:8,blur:6});
    const motion=spring({x:0,y:0},value=>lens.style.transform=`translate(${value.x}px,${value.y}px)`);
    groups.push({host,lens,motion,seen:false});
    new ResizeObserver(()=>syncSidebar(true)).observe(host);
  }
}
export function syncThumbnailControl(value=state.thumbSize){
  const input=$('#thumb-size');input.style.setProperty('--thumb-progress',((value-80)/640*100)+'%');$('#thumb-size-label').textContent=value;
}
export function syncSidebar(resize=false){
  syncThumbnailControl();
  for(const group of groups){
    const {host,lens,motion}=group,active=host.querySelector('.nav.active,.side-item.active');
    if(!active||!host.getClientRects().length||host.hidden){lens.hidden=true;motion.stop();group.seen=false;continue}
    const h=host.getBoundingClientRect(),r=active.getBoundingClientRect();
    lens.hidden=false;lens.style.width=r.width+'px';lens.style.height=r.height+'px';
    const target={x:r.left-h.left-host.clientLeft+host.scrollLeft,y:r.top-h.top-host.clientTop+host.scrollTop};
    if(!group.seen||resize||reducedMotion()||document.body.dataset.inputMode==='keyboard')motion.jump(target);else motion.to(target);
    group.seen=true;
  }
}
export function setSidebarScene(url){
  if(url===sceneURL)return;sceneURL=url;
  const layers=[...document.querySelectorAll('.sidebar-photo')];if(!layers.length)return;
  if(!url){layers.forEach(layer=>{layer.style.opacity=0;layer.style.backgroundImage='none'});return}
  front=1-front;layers[front].style.backgroundImage='url("'+url.replaceAll('"','%22')+'")';
  layers.forEach((layer,i)=>layer.style.opacity=i===front?'1':'0');
}
