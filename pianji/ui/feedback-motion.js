import {reducedMotion} from './motion.js';

// Presentation lifetime only. Business state and selection stay in store.js.
const presentations=new WeakMap();
const visibility=new WeakMap();
export function animateArrival(node,{id,duration=140,opacity=.72,y=0}={}){
  if(reducedMotion())return;
  const frames=y?[{opacity,transform:`translateY(${y}px)`},{opacity:1,transform:'none'}]:[{opacity},{opacity:1}];
  const animation=node.animate(frames,{duration,easing:getComputedStyle(document.documentElement).getPropertyValue('--ease-fluid').trim()});
  animation.id=id||'';
  return animation;
}
export function observeFeedbackCards(grid){
  visibility.get(grid)?.disconnect();
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries)target.classList.toggle('motion-visible',isIntersecting);
  },{root:grid,rootMargin:'40px'});
  visibility.set(grid,observer);
  for(const card of grid.querySelectorAll('.photo,.stack-card,.folder-card'))observer.observe(card);
  return node=>observer.observe(node);
}
export function feedbackChange(node,key,{scope='',axis='y',duration=180}={}){
  const previous=presentations.get(node);
  if(previous?.key===key&&previous.scope===scope)return;
  const running=previous?.animation?.playState==='running';
  const style=running?getComputedStyle(node):null;
  const from={opacity:running?style.opacity:.62,transform:running?style.transform:`translate${axis.toUpperCase()}(4px)`};
  previous?.animation?.cancel();
  const record={key,scope,animation:null};presentations.set(node,record);
  // Scope changes belong to the existing workspace/folder transition. Same-key
  // refreshes, thumbnail completion and polling never replay a content flourish.
  if(!previous||previous.scope!==scope||reducedMotion())return;
  const easing=getComputedStyle(document.documentElement).getPropertyValue('--ease-fluid').trim();
  record.animation=node.animate([from,{opacity:1,transform:'translate(0)'}],{duration,easing});
}
