import {state,$,el,button,error} from '../store.js';
import {reducedMotion} from '../motion.js';
import {api} from '../api.js';
import {modal,field,confirmAction} from '../core/modal.js';
import {commandMenu} from '../context-menu.js';

export function createAlbums(fields,load){
  let library,revision=0,section,list;
  async function update(action='list',name='',rules=null,key=null){
    const seq=++revision, owner=library;
    const rows=await api('smart_albums',action,name,rules,key);
    if(seq!==revision||owner!==state.settings.library)return;
    list.replaceChildren(...rows.map(row=>{
      const b=button(row.name,()=>open(row.rules).catch(error),'side-item');
      b.title=row.name;
      b.oncontextmenu=e=>{
        e.preventDefault();
        commandMenu(e.clientX,e.clientY,row.name,[
          {name:'重命名',fn:()=>edit(row)},
          {name:'删除智能相册…',danger:true,fn:()=>confirmAction('删除智能相册','仅删除「'+row.name+'」的筛选规则，保留所有照片。',()=>update('delete','',null,row.id))}
        ],{glass:true});
      };
      return b;
    }));
    if(action!=='list'&&!reducedMotion())list.animate([{opacity:.35,transform:'translateY(3px)'},{opacity:1,transform:'none'}],{duration:180,easing:'ease-out'});
  }
  async function open(rules){
    const rev=state.navigationRevision;
    if(rules.activity&&!state.activities.some(a=>a.id===rules.activity)||
       rules.identityId&&!state.identities.some(i=>i.id===rules.identityId))throw Error('相册对应的活动或身份已不存在');
    if(rules.person&&rules.person!=='all'){
      const groups=await Promise.all(state.activities.filter(a=>!rules.activity||rules.activity===a.id).map(a=>api('list_people',a.id)));
      if(rev!==state.navigationRevision)return;
      if(!groups.flat().some(p=>p.id===rules.person))throw Error('相册对应的人物已不存在');
    }
    await load(rules);
  }
  function edit(row){
    const m=modal(row?'重命名智能相册':'保存为智能相册');
    const input=field(m.content,'相册名称',row?.name||'');
    input.maxLength=80;
    const rules=Object.fromEntries(fields.map(k=>[k,state[k]??null]));
    if(!row)m.content.append(el('p','small muted','按当前范围和筛选条件自动更新。临时勾选不会保存到相册。'));
    m.submit('保存',()=>update(row?'rename':'save',input.value,row?null:rules,row?.id??null));
    input.focus();
  }
  return function sync(){
    if(!window.pywebview?.api?.smart_albums)return;
    if(!section){
      section=el('section');section.id='smart-albums';
      const header=el('div','section-head'), add=button('＋',()=>edit());
      add.setAttribute('aria-label','保存为智能相册');
      header.append(el('span','section-label','智能相册'),add);
      list=el('div');section.append(header,list);
      $('#people-section').after(section);
      const save=button('保存为智能相册',()=>edit(),'outline small');
      save.id='album-save-all';
      $('#save-review-filter').after(save);
    }
    const active=state.settings.library_available&&state.view==='library';
    section.hidden=!active||state.libraryScope==='all';
    $('#album-save-all').hidden=!active||state.libraryScope!=='all';
    if(!state.settings.library_available){library=null;revision++;list.replaceChildren();return}
    if(active&&library!==state.settings.library){
      library=state.settings.library;
      list.replaceChildren();
      update().catch(e=>{library=null;error(e)});
    }
  };
}
