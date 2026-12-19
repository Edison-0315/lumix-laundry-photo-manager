import {$,selected,state} from './store.js';
import {attachGlass,prioritizeNavigation} from './glass.js';
import {spring,reducedMotion} from './motion.js';
import {setupSidebar,syncSidebar,syncSidebarDetails} from './sidebar-motion.js';
import {choices,folderScope} from './choice-list.js';
let indicator,slide,seen=false,input='pointer',lastWidth=0,lastView,viewAnimation,viewHost;
const toolSurfaces=new WeakMap();
export function attachToolGlass(host){
  if(!host||toolSurfaces.has(host))return;
  host.classList.add('workspace-tools');
  toolSurfaces.set(host,attachGlass(host,{radius:18,strength:12,blur:14}));
}
export const spatialMotion=()=>input==='pointer'&&!reducedMotion();
export function setupChrome(){
  setupSidebar();
  attachToolGlass($('.toolbar'));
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
  if(!resize){syncViewTransition();syncSidebarDetails()}
  // A stage rail appearing/resizing must not snap an unrelated sidebar spring.
  syncSidebar();
  $('footer').classList.toggle('has-selection',selected().size+choices(folderScope()).size>0);
  const rail=$('#stage-tabs'),active=rail.querySelector('button.active');
  if(rail.hidden||!active||!active.offsetWidth){seen=false;return}
  const width=active.offsetWidth;
  if(width!==lastWidth){indicator.style.width=width+'px';lastWidth=width}
  const target={x:active.offsetLeft};
  if(!seen||resize||reducedMotion()||input==='keyboard')slide.jump(target);else slide.to(target);
  seen=true;
}
function syncViewTransition(){
  const key=state.view==='sd'?'sd':state.libraryScope==='all'?'all-photos':state.libraryScope==='identities'?'identity-index':state.identityId?'identity:'+state.identityId:'library';
  if(lastView===key)return;
  const first=lastView===undefined,top=value=>value==='sd'?'sd':value==='all-photos'?'all-photos':'library',whole=top(key)!==top(lastView);lastView=key;
  const host=whole?$('#workspace-dissolve'):$('#gallery'),running=viewAnimation?.playState==='running'&&viewHost===host;
  const live=running?getComputedStyle(host):null;
  const presentation=live?{opacity:live.opacity,transform:live.transform}:null;
  viewAnimation?.cancel();
  if(first||!whole&&(reducedMotion()||input==='keyboard'))return;
  if(whole)prioritizeNavigation();
  const tokens=getComputedStyle(document.documentElement);
  // Keep the photos and backdrop-filter surfaces out of a moving opacity group.
  // A flat, non-interactive cover can dissolve over the live workspace instead.
  const frames=whole?[{opacity:presentation?.opacity??.45},{opacity:0}]:[
    {opacity:presentation?.opacity??.78,transform:presentation?.transform??'translateY(4px)'},
    {opacity:1,transform:'translateY(0)'},
  ];
  viewAnimation=host.animate(frames,{
    duration:whole?245:parseFloat(tokens.getPropertyValue('--motion-layer'))||200,easing:tokens.getPropertyValue('--ease-fluid').trim(),
  });
  viewHost=host;
}
