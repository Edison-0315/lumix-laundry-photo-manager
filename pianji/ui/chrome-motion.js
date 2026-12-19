import {$,selected} from './store.js';
import {attachGlass} from './glass.js';
import {spring,reducedMotion} from './motion.js';
import {setupSidebar,syncSidebar} from './sidebar-motion.js';
let indicator,slide,seen=false,input='pointer',lastWidth=0;
export const spatialMotion=()=>input==='pointer'&&!reducedMotion();
export function setupChrome(){
  setupSidebar();
  attachGlass($('footer'),{radius:20,strength:14,blur:8});
  attachGlass($('#modal'),{radius:22,strength:16,blur:12});
  attachGlass($('.viewer-toolbar'),{radius:18,strength:12,blur:10});
  const rail=$('#stage-tabs');indicator=document.createElement('div');indicator.className='stage-indicator';indicator.setAttribute('aria-hidden','true');rail.prepend(indicator);
  attachGlass(indicator,{radius:13,strength:10,blur:5});
  slide=spring({x:0},value=>indicator.style.transform=`translateX(${value.x}px)`);
  document.addEventListener('pointerdown',()=>{input='pointer';document.body.dataset.inputMode=input},true);
  document.addEventListener('keydown',()=>{input='keyboard';document.body.dataset.inputMode=input},true);
  new ResizeObserver(()=>syncChrome(true)).observe(rail);
  new ResizeObserver(()=>{
    const height=$('footer').offsetHeight;
    $('main').style.setProperty('--floating-footer-height',height+'px');
  }).observe($('footer'));
}
export function syncChrome(resize=false){
  if(!indicator)return;
  syncSidebar(resize);
  $('footer').classList.toggle('has-selection',selected().size>0);
  const rail=$('#stage-tabs'),active=rail.querySelector('button.active');
  if(rail.hidden||!active||!active.offsetWidth){seen=false;return}
  const width=active.offsetWidth;
  if(width!==lastWidth){indicator.style.width=width+'px';lastWidth=width}
  const target={x:active.offsetLeft};
  if(!seen||resize||reducedMotion()||input==='keyboard')slide.jump(target);else slide.to(target);
  seen=true;
}
