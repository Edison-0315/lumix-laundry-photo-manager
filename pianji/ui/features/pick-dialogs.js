import {state, el, button, $, assets} from '../store.js';
import {findNumbers} from '../core/photo-lookup.js';
import {modal} from '../core/modal.js';
import {preview} from '../previews.js';
import {openViewer, syncSelection, renderGallery} from '../gallery.js';
import {animateArrival} from '../feedback-motion.js';
import {icon} from '../icons.js';

// A dialog keeps its own display order. Double click restores the previous pick.
function resultList(m, scan, selection, changed) {
  const list=el('div','pick-list');
  m.content.append(list);
  const cards=new Map(), photos=new Map();
  const observer=new IntersectionObserver(entries=>{
    for(const {isIntersecting,target} of entries){
      if(!isIntersecting)continue;
      observer.unobserve(target);
      const photo=photos.get(target.dataset.id);
      if(!photo)continue;
      preview(photo,'thumb',scan,{preferCache:true}).then(r=>{
        if(!target.isConnected||!r?.url)return;
        const img=el('img');img.alt='';img.src=r.url;img.draggable=false;
        target.querySelector('.pick-thumb').replaceChildren(img);
      }).catch(()=>{target.title='缩略图暂不可用'});
    }
  },{root:list,rootMargin:'100px'});
  m.dialog.addEventListener('close',()=>observer.disconnect(),{once:true});
  function update(){
    for(const [id,card] of cards)card.setAttribute('aria-pressed',String(selection.has(id)));
    changed();
  }
  function toggle(id){
    selection.has(id)?selection.delete(id):selection.add(id);
    update();
  }
  function add(p, detail){
    if(cards.has(p.id))return;
    photos.set(p.id,p);
    let before=false;
    const card=button('',e=>{
      if(e.detail>1)return;
      before=selection.has(p.id);
      toggle(p.id);
    },'pick-result');
    card.dataset.id=p.id;
    const thumb=el('span','pick-thumb'),copy=el('span','pick-copy');
    thumb.append(icon('image'));
    const types=assets(p).filter(a=>['jpeg','raw'].includes(a.kind)).map(a=>a.kind.toUpperCase()).join(' + ');
    copy.append(el('strong','',p.stem),el('small','muted',[detail,types,p.captured_at?.slice(0,10)].filter(Boolean).join(' · ')));
    const check=el('span','pick-tick');check.append(icon('check'));
    card.append(thumb,copy,check);
    card.title=[p.stem,detail].join(' · ');
    card.ondblclick=()=>{
      if(before!==selection.has(p.id))toggle(p.id);
      openViewer(p.id,thumb,false,{photos:[...photos.values()],selection,toggle,thumbnail:id=>cards.get(id)?.querySelector('.pick-thumb')});
    };
    cards.set(p.id,card);
    list.append(card);observer.observe(card);
  }
  function clear(){
    observer.disconnect();cards.clear();photos.clear();list.replaceChildren();list.scrollTop=0;
  }
  return {list,clear,add,update};
}

export function openBasket(inspect){
  const selection=state.selected.sd;
  const photos=state.sourcePhotos.filter(p=>selection.has(p.id));
  if(!photos.length||state.busy||state.view!=='sd')return;
  const m=modal('选片篮');
  const summary=el('p','muted small');
  m.content.append(summary);
  const rows=resultList(m,state.scanId,selection,()=>{
    summary.textContent='已选 '+selection.size+' 张 · 单击调整选择，双击预览';
    syncSelection();
  });
  for(const p of photos)rows.add(p,p.relative_dir||'来源根目录');
  rows.update();
  m.buttons.replaceChildren(button('完成',()=>m.dialog.close(),'primary'));
  m.dialog.addEventListener('close',()=>{
    if(state.onlySelected)renderGallery();
    inspect();
  },{once:true});
}

export function openLookup(editTasks){
  if(state.busy||state.view!=='library')return;
  const library=state.settings.library;
  const m=modal('编号查找');
  const scope=el('select'),input=el('textarea','lookup-text'),summary=el('div','pick-summary');
  scope.id='lookup-scope';scope.setAttribute('aria-label','查找范围');
  scope.append(new Option('整个照片库',''));
  for(const a of state.activities)scope.append(new Option(a.name,a.id));
  scope.value=state.activity||'';
  input.id='lookup-text';input.rows=2;input.maxLength=8000;
  input.setAttribute('aria-label','照片编号或聊天文字');
  input.placeholder='粘贴聊天文字、照片文件名或编号，例如 4821、4856、4902';
  const bar=el('label','lookup-scope','查找范围');bar.append(scope);
  summary.setAttribute('aria-live','polite');
  m.content.append(bar,input,summary);
  const selected=new Set(),activities=new Map(state.activities.map(a=>[a.id,a.name]));
  const people=new Map([...state.allPeople,...state.people].map(p=>[p.id,p.name]));
  let ordered=[],report='';
  const task=state.editTask;
  const adding=task?.queue&&window.pywebview?.api?.add_edit_photos;
  async function send(position){
    if(library!==state.settings.library||state.view!=='library')throw Error('照片库已切换，请重新查找');
    if(task?.id!==state.editTask?.id)throw Error('队列已变化，请重新查找');
    const chosen=ordered.filter(p=>selected.has(p.id));
    if(!chosen.length||chosen.some(p=>!state.photos.some(row=>row.id===p.id)))throw Error('照片已变化，请重新查找');
    const result=adding?await editTasks.addPhotos(chosen,position,task):await editTasks.startPhotos(chosen);
    if(!result)throw Error('已取消，保留查找结果');
  }
  const next=adding?m.submit('下一张修',()=>send('next')):null;
  if(next)next.className='outline';
  const submit=m.submit(adding?'追加到队尾':'确认送修',()=>send('tail'));
  const results=resultList(m,null,selected,()=>{
    summary.textContent=report;
    if(!adding)submit.textContent='确认送修 · '+selected.size+' 张';
    submit.disabled=!selected.size||(!adding&&Boolean(state.editTask))||state.busy;
    if(next)next.disabled=submit.disabled;
  });
  function search(){
    results.clear();selected.clear();m.err.textContent='';
    const matches=findNumbers(input.value,state.photos,scope.value);
    const missing=matches.filter(r=>!r.photos.length).map(r=>r.token);
    const ambiguous=matches.filter(r=>r.photos.length>1);
    report=!matches.length?'输入四至八位编号，按输入顺序送修。':
      [matches.length+' 个编号',ambiguous.length?ambiguous.length+' 个重号，请手选':'',
       missing.length?'未找到 '+missing.join('、'):''].filter(Boolean).join(' · ');
    const unique=new Map();
    for(const {token,photos} of matches){
      if(!photos.length)continue;
      const newPhotos=photos.filter(p=>!unique.has(p.id));
      if(newPhotos.length)results.list.append(el('div','pick-group',token+(photos.length>1?' · 重号，请核对':' ')));
      for(const p of newPhotos){
        unique.set(p.id,p);
        results.add(p,[activities.get(p.activity_id),people.get(p.person_id),p.edited?'已修':''].filter(Boolean).join(' · '));
      }
      if(photos.length===1)selected.add(photos[0].id);
    }
    ordered=[...unique.values()];
    results.update();
    if(ordered.length)animateArrival(results.list,{id:'lookup-results',y:3});
  }
  input.oninput=search;scope.onchange=search;search();input.focus();
}
