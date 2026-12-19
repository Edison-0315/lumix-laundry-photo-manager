import {state,$,selected,visible,current,assets,button,el,error} from './store.js';
import {syncSelection,openViewer,renderGallery} from './gallery.js';
import {reducedMotion} from './motion.js';
import {attachGlass} from './glass.js';
import {icon} from './icons.js';
import {deliveryDialog} from './features/delivery.js';
let menu=null,origin=null,menuGlass=null,scrollBoundary=null,scrollTop=0;
const close=(focus=false)=>{
  const outgoing=menu,glass=menuGlass;menu=null;menuGlass=null;scrollBoundary=null;
  if(outgoing){
    if(reducedMotion()){glass?.destroy();outgoing.remove()}
    else{
      const style=getComputedStyle(outgoing),opacity=style.opacity,transform=style.transform;
      outgoing.inert=true;outgoing.setAttribute('aria-hidden','true');outgoing.removeAttribute('role');
      outgoing.querySelectorAll('[role]').forEach(node=>node.removeAttribute('role'));
      outgoing.style.pointerEvents='none';outgoing.style.animation='none';
      const exit=outgoing.animate([{opacity,transform},{opacity:0,transform:'scale(.97)'}],{duration:120,easing:getComputedStyle(document.documentElement).getPropertyValue('--ease-fluid').trim(),fill:'forwards'});
      const remove=()=>{glass?.destroy();outgoing.remove()};exit.finished.then(remove,remove);
    }
  }
  if(focus)origin?.focus();
};
export function commandMenu(x,y,title,entries,options={}){
  close();origin=document.activeElement;scrollBoundary=(options.anchor||document.elementFromPoint(x,y))?.closest('#gallery,.sidebar-navigation,#inspector,dialog')||null;menu=el('div','context-menu');menu.setAttribute('role','menu');menu.setAttribute('aria-label',title);menu.append(el('div','menu-heading',title));
  for(const item of entries){const b=button(item.name,()=>{close();Promise.resolve().then(item.fn).catch(error)},item.danger?'danger':'');if(item.icon)b.prepend(icon(item.icon));b.disabled=Boolean(item.disabled);b.setAttribute('role','menuitem');menu.append(b)}
  if(options.glass)menuGlass=attachGlass(menu,{radius:14,strength:10,blur:14});
  placeMenu(x,y);menu.querySelector('button:not(:disabled)')?.focus();
}
function placeMenu(x,y){
  scrollTop=scrollBoundary?.scrollTop;
  document.body.append(menu);const width=menu.offsetWidth,height=menu.offsetHeight;
  const left=Math.max(8,Math.min(x,innerWidth-width-8)),top=Math.max(8,Math.min(y,innerHeight-height-8));
  menu.style.left=left+'px';menu.style.top=top+'px';menu.style.transformOrigin=`${Math.max(0,Math.min(width,x-left))}px ${Math.max(0,Math.min(height,y-top))}px`;
}

export function setupContextMenu(actions,inspect){
  const show=(x,y,previous=null)=>{
    close();const rows=visible().filter(p=>selected().has(p.id));if(!rows.length)return;
    origin=document.activeElement;scrollBoundary=$('#gallery');menu=el('div','context-menu');menu.setAttribute('role','menu');menu.setAttribute('aria-label',`已选 ${rows.length} 张照片`);
    menu.append(el('div','menu-heading',`已选 ${rows.length} 张照片`));
    const add=(name,fn,disabled=false,danger=false)=>{const b=button(name,()=>{close();Promise.resolve().then(fn).catch(error)},danger?'danger':'');b.setAttribute('role','menuitem');b.disabled=disabled;menu.append(b)};
    add('查看大图',()=>openViewer(current()?.id||rows[0].id),rows.length!==1);
    if(state.view==='sd'){
      add('导入所选',()=>$('#import').click(),state.busy);
      if(actions.basket){
        if(previous)add('加入选片篮',()=>{previous.forEach(id=>selected().add(id));syncSelection();inspect()},state.busy);
        else add('移出选片篮',()=>{
          rows.forEach(p=>selected().delete(p.id));
          if(state.onlySelected)renderGallery();else syncSelection();
          inspect();
        },state.busy);
        add('查看选片篮',actions.basket,state.busy);
      }
      add('取消选择',()=>{selected().clear();syncSelection();inspect()});
    }else{
      const task=state.editTask;
      if(task?.queue&&actions.enqueue&&window.pywebview?.api?.add_edit_photos){
        add('下一张修',()=>actions.enqueue(rows,'next',task),state.busy);
        add('追加到队尾',()=>actions.enqueue(rows,'tail',task),state.busy);
      }else if(actions.edit)add(rows.length>1?'按队列修图 ('+rows.length+')':'开始修图',()=>actions.edit(rows),state.busy||Boolean(task));
      if(actions.compareVersions&&rows.length===1){
        const linked=assets(rows[0]).filter(a=>a.kind==='export');
        if(linked.length){
          add('对比原片与成片',()=>actions.compareVersions(rows[0],{mode:'split'}),state.busy);
          if(linked.length>=2)add('对比成片版本',()=>actions.compareVersions(rows[0],{mode:'side',versionsOnly:true}),state.busy);
        }
      }
      if(actions.lookup)add('编号查找',actions.lookup,state.busy);
      if(window.pywebview?.api?.delivery_preview)add('导出返图…',()=>deliveryDialog(rows,'已选照片'),state.busy);
      add('调整人物',()=>$('#assign').click(),state.busy);
      for(const [id,label]of [['mark-edited','标为已修'],['mark-pending','恢复待修'],['mark-finished','标为成片'],['unmark-finished','取消成片']]){
        const source=$('#'+id);if(!source.hidden)add(label,()=>source.click(),source.disabled);
      }
      add('删除照片…',actions.trash,state.busy,true);
    }
    placeMenu(x,y);menu.querySelector('button:not(:disabled)')?.focus();
  };
  $('#gallery').addEventListener('contextmenu',e=>{
    if(e.target.closest('.person-folder,.identity-folder'))return;
    e.preventDefault();const card=e.target.closest('.photo,.stack-card');if(!card)return;
    const ids=card.dataset.members?JSON.parse(card.dataset.members):[card.dataset.id];
    const previous=ids.every(id=>selected().has(id))?null:new Set(selected());
    if(previous){selected().clear();ids.forEach(id=>selected().add(id))}
    state.current=ids[0];state.anchor[state.view]=ids[0];syncSelection();inspect();show(e.clientX,e.clientY,previous);
  });
  $('#more-actions').onclick=()=>{const r=$('#more-actions').getBoundingClientRect();show(r.left,r.top)};
  document.addEventListener('pointerdown',e=>{if(menu&&!menu.contains(e.target))close()});
  // Inspector replacement can clamp its scroll after a photo menu opens.
  // Only scrolling the menu's own surface or an ancestor invalidates its anchor.
  document.addEventListener('scroll',e=>{
    if(!menu)return;
    // Layout may deliver a scroll queued before the menu was placed.
    if(e.isTrusted&&e.target===scrollBoundary&&scrollBoundary.scrollTop===scrollTop)return;
    if(!scrollBoundary||e.target===document||e.target===scrollBoundary||e.target?.contains?.(scrollBoundary))close();
  },true);window.addEventListener('resize',()=>close());
  document.addEventListener('keydown',e=>{
    if(menu){
      if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();close(true);return}
      if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();const items=[...menu.querySelectorAll('button:not(:disabled)')],at=items.indexOf(document.activeElement);items[e.key==='Home'?0:e.key==='End'?items.length-1:(at+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus()}
      return;
    }
    if($('#modal').open||$('#viewer').open||!e.target.closest('#gallery'))return;
    if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();const r=$('#gallery').getBoundingClientRect();show(r.left+32,r.top+32)}
  });
}
