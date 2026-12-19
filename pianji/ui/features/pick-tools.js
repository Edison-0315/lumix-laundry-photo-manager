import {state, $, el, button, error} from '../store.js';
import {api} from '../api.js';
import {beginNavigation} from '../navigation.js';
import {icon} from '../icons.js';
import {openBasket, openLookup} from './pick-dialogs.js';

const key=()=>state.view==='sd'?'sd':state.libraryScope==='all'?'all':'library';

export function setupPickTools({render,renderInspector,editTasks}){
  const lookup=button('编号查找',()=>openLookup(editTasks),'outline');
  lookup.id='number-lookup';lookup.prepend(icon('zoom'));
  $('#classify').before(lookup);
  const sort=el('select');
  sort.id='photo-sort';sort.setAttribute('aria-label','照片排序');
  for(const [value,name] of Object.entries({
    default:'默认排序','date-desc':'拍摄时间 · 新到旧','date-asc':'拍摄时间 · 旧到新',
    'name-asc':'文件名 · 升序','name-desc':'文件名 · 降序','rating-desc':'星级 · 高到低','rating-asc':'星级 · 低到高'
  }))sort.append(new Option(name,value));
  $('#select-all').before(sort);
  let saves=Promise.resolve();
  sort.onchange=()=>{
    beginNavigation();
    state.photoSorts[key()]=sort.value;
    render();
    const photo_sorts={...state.photoSorts};
    saves=saves.then(()=>api('save_settings',{photo_sorts})).catch(error);
  };
  const hide=el('label','check-label imported-filter');
  const check=el('input');check.type='checkbox';check.id='hide-imported';
  hide.append(check,'隐藏已完整导入');$('#only-selected').parentElement.after(hide);
  check.onchange=()=>{beginNavigation();state.hideImported=check.checked;render()};
  const count=button('已选 0 张',()=>openBasket(renderInspector),'pick-count');
  count.id='selection-count';
  $('#selection-count').replaceWith(count);
  function selection(){
    count.disabled=state.view!=='sd'||!state.selected.sd.size||state.busy;
    count.title=state.view==='sd'?'查看跨目录选片篮':'';
    lookup.disabled=state.busy||!state.settings.library_available;
    check.disabled=state.busy;
  }
  function sync(){
    const sd=state.view==='sd';
    lookup.hidden=sd;
    sort.value=state.photoSorts[key()]||'default';
    state.sortOrder=sort.value||'default';
    hide.hidden=!sd||!state.scanId||!state.settings.library_available;
    check.checked=state.hideImported;
    selection();
  }
  return {sync,selection,menu:{
    basket:()=>openBasket(renderInspector),
    lookup:()=>openLookup(editTasks),
    enqueue:(rows,position,task)=>editTasks.addPhotos(rows,position,task),
    edit:rows=>editTasks.startPhotos(rows)
  }};
}
