import {state,$,el,button,error,toast,current,resetLibrarySelection} from '../store.js';
import {api} from '../api.js';
import {modal,field,confirmAction} from '../core/modal.js';
import {remember,beginNavigation} from '../navigation.js';
import {preview} from '../previews.js';
import {icon} from '../icons.js';
import {commandMenu} from '../context-menu.js';
import {deliveryDialog} from './delivery.js';
import {registerSidebarGroup} from '../sidebar-motion.js';
import {choices,folderScope,syncChoices} from '../choice-list.js';

const supported = () => typeof window.pywebview?.api?.list_identities === 'function';
const safe = fn => () => Promise.resolve().then(fn).catch(error);
function select(label, rows, value='') {
  const node=el('select');node.setAttribute('aria-label',label);
  for(const row of rows){const option=el('option','',row.name);option.value=row.id;node.append(option)}
  if(value)node.value=value;
  return node;
}

/** One shared identity scope; null activity means all activities only in this scope. */
export function createIdentitiesController({refresh,render}) {
  let revision=0;
  let coverObserver, coverEpoch=0, activeCovers=0, coverQueue=[];
  function pumpCovers(){
    while(activeCovers<2&&coverQueue.length){
      const {art,photo,epoch}=coverQueue.shift();
      if(epoch!==coverEpoch||!art.isConnected)continue;
      activeCovers++;
      preview(photo,'thumb',null,{preferCache:true}).then(result=>{
        if(epoch!==coverEpoch||!art.isConnected||!result.url)return;
        const image=el('img');image.alt='';image.decoding='async';image.src=result.url;art.replaceChildren(image);
      }).catch(()=>{}).finally(()=>{activeCovers--;pumpCovers()});
    }
  }
  function revealActive() {
    if(state.view!=='library'||!state.identityId)return;
    const active=$('#identities .active'),nav=active?.closest('.sidebar-navigation');
    if(!nav)return;
    const row=active.getBoundingClientRect(),bounds=nav.getBoundingClientRect();
    if(row.bottom>bounds.bottom)nav.scrollTop+=row.bottom-bounds.bottom+4;
    else if(row.top<bounds.top)nav.scrollTop-=bounds.top-row.top+4;
  }
  async function sync(isCurrent=()=>true) {
    const ticket=++revision,library=state.settings.library;
    if(!isCurrent())return;
    if(!supported()||!state.settings.library_available){state.identities=[];state.identitiesError='';return}
    state.identitiesLoading=true;state.identitiesError='';
    const loading=el('p','small muted','正在读取人物…');loading.setAttribute('role','status');$('#identities')?.append(loading);
    try{
      const rows=await api('list_identities');
      if(ticket!==revision||library!==state.settings.library||!isCurrent())return;
      state.identities=rows;
    }catch(e){if(ticket===revision&&isCurrent())state.identitiesError=e.message}
    finally{loading.remove();if(ticket===revision)state.identitiesLoading=false}
  }
  async function openIdentity(id,returnFolder=null) {
    if(state.busy)return;
    if(!returnFolder&&state.view==='library'&&state.identityId===id&&state.activity===null&&state.stage==='all'&&state.browse==='photos'&&state.date==='all'){beginNavigation();return;}
    const loaded=state.identities.some(row=>row.id===id);
    beginNavigation();remember(returnFolder);resetLibrarySelection();
    state.libraryScope='activity';state.identityId=id;state.activity=null;state.person='all';state.stage='all';
    state.browse='photos';state.date='all';state.view='library';
    // The index already owns the complete current catalog snapshot. Commit its
    // folder navigation synchronously so ViewTransition captures the new grid.
    if(returnFolder||loaded){state.people=[];render();requestAnimationFrame(revealActive);return}
    await refresh();
    requestAnimationFrame(revealActive);
  }
  async function openIndex(){
    if(state.busy)return;
    if(state.view==='library'&&state.libraryScope==='identities'&&state.browse==='folders'&&state.stage==='all'&&state.date==='all'){beginNavigation();return;}
    beginNavigation();remember();resetLibrarySelection();
    state.view='library';state.libraryScope='identities';state.activity=null;state.identityId=null;state.person='all';state.browse='folders';state.stage='all';state.date='all';state.peopleCollapsed=false;
    state.people=[];
    render();
  }
  function create() {
    const m=modal('新建人物身份'),name=field(m.content,'全局人物名称');name.maxLength=200;
    m.content.append(el('p','small muted','身份用于同一照片库内跨活动浏览；活动目录保留原名。'));
    m.submit('创建',async()=>{const row=await api('create_identity',name.value);await openIdentity(row.id)});name.focus();
  }
  function renameIdentity(id) {
    const identity=state.identities.find(i=>i.id===id);if(!identity||state.busy)return;
    const library=state.settings.library,m=modal('重命名跨活动人物'),name=field(m.content,'人物名称',identity.name);name.maxLength=200;
    m.content.append(el('p','small muted','只修改跨活动人物名称，活动人物目录保持原名。'));
    m.submit('保存',async()=>{
      if(library!==state.settings.library)throw Error('照片库已切换，请重新打开人物菜单');
      await api('update_identity',id,name.value);await refresh();toast('人物名称已保存');
    });name.focus();name.select();
  }
  function deleteIdentity(ids) {
    const rows=state.identities.filter(i=>ids.includes(i.id));if(!rows.length||state.busy)return;
    const library=state.settings.library;
    confirmAction('删除跨活动人物',`删除 ${rows.length} 个人物（${rows.map(i=>i.name).join('、')}）的身份及关联元数据。照片文件、成片和活动人物目录都会保留。`,async()=>{
      const remaining=rows.filter(row=>state.identities.some(i=>i.id===row.id));let deleted=rows.length-remaining.length;
      try{if(library!==state.settings.library)throw Error('照片库已切换，请重新打开人物菜单');for(const row of remaining){if(library!==state.settings.library)throw Error('照片库已切换，请重新打开人物菜单');await api('delete_identity',row.id);deleted++}}
      catch(e){if(library===state.settings.library)await refresh();throw Error(`已删除 ${deleted} / ${rows.length} 个人物：${e.message}`)}
      await refresh();toast('跨活动人物已删除，照片已保留');
    });
  }
  function contextMenu(event) {
    const row=event.target.closest('[data-identity]');if(!row||!row.closest('#identities')&&!row.classList.contains('identity-folder'))return;
    event.preventDefault();let ids=[row.dataset.identity];
    if(row.classList.contains('identity-folder')){
      const chosen=choices(folderScope());if(!chosen.has(ids[0])){chosen.clear();chosen.add(ids[0]);syncChoices(folderScope())}
      ids=[...chosen].filter(id=>state.identities.some(i=>i.id===id));
    }
    const photos=state.photos.filter(p=>p.identity_ids?.some(id=>ids.includes(id)));
    commandMenu(event.clientX,event.clientY,'跨活动人物',[
      ...window.pywebview?.api?.delivery_preview?[
        {name:'导出返图…',disabled:state.busy||!photos.length,fn:()=>deliveryDialog(photos,state.identities.filter(i=>ids.includes(i.id)).map(i=>i.name).join('、'))},
        {name:'查看各场角色与备注',disabled:ids.length!==1,fn:()=>manage(ids[0])}
      ]:[],
      {name:'重命名',icon:'edit',fn:()=>renameIdentity(ids[0]),disabled:state.busy||ids.length!==1},
      {name:'删除…',icon:'trash',fn:()=>deleteIdentity(ids),disabled:state.busy||!ids.length,danger:true},
    ],{glass:true});
  }
  async function manage(initialId=state.identityId) {
    const identity=state.identities.find(i=>i.id===initialId)||state.identities[0];
    if(!identity){create();return}
    const library=state.settings.library,m=modal('管理人物身份');
    const valid=()=>{if(library!==state.settings.library)throw Error('照片库已切换，请重新打开人物管理')};
    const chosen=select('人物身份',state.identities,identity.id);chosen.id='identity-manage-select';
    m.content.append(chosen,el('p','small muted','全局名称与活动目录分别维护。关联、合并、解除或删除身份均保留照片文件。'));
    const name=field(m.content,'全局人物名称',identity.name);name.maxLength=200;
    chosen.onchange=()=>manage(chosen.value).catch(error);
    m.submit('保存名称',async()=>{valid();await api('update_identity',chosen.value,name.value);await refresh();toast('人物名称已保存')});
    const photo=current();
    const cover=button('使用当前照片作封面',safe(async()=>{valid();await api('update_identity',chosen.value,null,photo.id);m.dialog.close();await refresh();toast('人物封面已保存')}),'outline wide');
    cover.disabled=!photo||!photo.identity_ids?.includes(identity.id)||state.busy;
    cover.title=cover.disabled?'先选择该人物的一张照片':'';m.content.append(cover);
    const relationships=el('div','identity-relationships');m.content.append(el('h3','','活动关联'),relationships);
    const loading=el('p','small muted','正在读取活动人物…');relationships.append(loading);
    const guard=()=>m.content.isConnected&&m.dialog.open&&library===state.settings.library;
    try{
      const people=(await Promise.all(state.activities.map(async a=>(await api('list_people',a.id)).filter(p=>!p.role).map(p=>({...p,activity_id:a.id,displayName:a.name+' / '+p.name}))))).flat();
      if(!guard())return;
      relationships.replaceChildren();
      for(const person of people.filter(p=>identity.person_ids.includes(p.id))){
        const row=el('div','identity-link');
        const unlink=button('解除关联',async()=>{unlink.disabled=true;try{valid();await api('unlink_person_identity',person.id);row.remove();await refresh();toast('活动关联已解除')}catch(e){m.err.textContent=e.message;unlink.disabled=false}},'outline');
        unlink.dataset.unlinkPerson=person.id;row.append(el('span','',[person.displayName,person.cos_role,person.memo].filter(Boolean).join(' · ')),unlink);relationships.append(row);
      }
      if(!relationships.children.length)relationships.append(el('p','small muted','尚未关联活动人物，可在下方选择。'));
      const local=select('活动人物',people.map(p=>({id:p.id,name:p.displayName})));local.id='identity-local-person';
      const link=button('关联活动人物',async()=>{link.disabled=true;try{valid();await api('link_person_identity',local.value,chosen.value);m.dialog.close();await refresh();toast('活动人物已关联')}catch(e){m.err.textContent=e.message;link.disabled=false}},'outline wide');
      link.disabled=!people.length;relationships.append(local,link);
    }catch(e){if(guard()){loading.remove();m.err.textContent=e.message;relationships.append(button('重试读取',()=>manage().catch(error),'outline'))}}
    if(!guard())return;
    const others=state.identities.filter(i=>i.id!==identity.id),target=select('合并到人物身份',others);target.id='identity-merge-target';
    const merge=button('合并身份…',()=>{valid();m.dialog.close();confirmAction('合并人物身份','将当前身份的活动关联与脸实例合并到所选身份，保留全部照片和目录。',async()=>{valid();await api('merge_identities',[identity.id],target.value);beginNavigation();state.identityId=target.value;await refresh()})},'outline');
    merge.disabled=!others.length;m.content.append(el('h3','','合并身份'),target,merge);
    m.content.append(button('删除身份…',()=>{valid();m.dialog.close();confirmAction('删除人物身份','解除该身份的全部活动关联与脸身份，保留照片文件与活动人物分类。',async()=>{valid();await api('delete_identity',identity.id);await refresh()})},'danger'));
  }
  function mount() {
    if($('#identities-section'))return;
    const section=el('div');section.id='identities-section';
    const head=el('div','identity-entry-row'),title=button('跨活动人物',safe(openIndex),'side-item'),add=button('＋',create);title.id='people-identities';title.prepend(icon('users'));add.setAttribute('aria-label','新建人物身份');add.id='new-identity';head.append(title,add);
    const list=el('div');list.id='identities';const manageButton=button('管理人物身份',()=>manage().catch(error),'muted small');manageButton.id='manage-identities';
    section.append(head,list,manageButton);$('#people-all').after(section);
    registerSidebarGroup(section);
    list.addEventListener('contextmenu',contextMenu);
    $('#gallery').addEventListener('contextmenu',contextMenu);
    const keyboardMenu=event=>{
      if(event.key!=='ContextMenu'&&!(event.shiftKey&&event.key==='F10'))return;
      if(!event.target.closest('[data-identity]'))return;
      const bounds=event.target.getBoundingClientRect();contextMenu({target:event.target,clientX:bounds.left,clientY:bounds.bottom,preventDefault:()=>event.preventDefault()});
    };list.addEventListener('keydown',keyboardMenu);$('#gallery').addEventListener('keydown',keyboardMenu);
    const sizeObserver=new ResizeObserver(()=>requestAnimationFrame(revealActive));
    sizeObserver.observe(section.closest('.sidebar-navigation'));
    window.addEventListener('pagehide',()=>sizeObserver.disconnect(),{once:true});
    const scope=el('div','identity-scope'),label=el('label','','来源活动 '),filter=el('select');filter.id='identity-activity-filter';filter.setAttribute('aria-label','人物来源活动');label.append(filter);scope.append(label);scope.id='identity-scope';$('#library-breadcrumbs').after(scope);
    filter.onchange=safe(async()=>{beginNavigation();remember();resetLibrarySelection();state.activity=filter.value||null;await refresh()});
  }
  function renderNavigation() {
    mount();const show=supported()&&state.settings.library_available&&state.view==='library'&&state.libraryScope!=='all';$('#identities-section').hidden=!show;
    const scope=$('#identity-scope');scope.hidden=!show||!state.identityId;
    coverObserver?.disconnect();coverQueue=[];const epoch=++coverEpoch;
    if(!show)return;
    $('#people-identities').classList.toggle('active',state.libraryScope==='identities');
    const list=$('#identities');list.replaceChildren();
    const covers=new Map(),photos=new Map(state.photos.map(photo=>[photo.id,photo]));
    coverObserver=new IntersectionObserver((entries,observer)=>{
      if(epoch!==coverEpoch)return;
      for(const {target,isIntersecting} of entries){
        if(!isIntersecting)continue;
        observer.unobserve(target);coverQueue.push({art:target,photo:covers.get(target),epoch});covers.delete(target);
      }
      pumpCovers();
    },{root:list.closest('.sidebar-navigation')});
    for(const identity of state.identities){
      const active=state.libraryScope!=='all'&&state.identityId===identity.id;
      const node=button('',safe(()=>openIdentity(identity.id)),'side-item'+(active?' active':''));node.dataset.identity=identity.id;
      const cover=photos.get(identity.cover_photo_id),art=el('span','identity-avatar');art.append(icon('person'));
      node.append(art,el('span','side-label',identity.name),el('span','count',String(identity.count)));node.title=identity.name;
      node.setAttribute('aria-current',active?'page':'false');list.append(node);
      if(cover){covers.set(art,cover);coverObserver.observe(art)}
    }
    if(state.identitiesLoading)list.append(el('p','small muted','正在读取人物…'));
    else if(state.identitiesError)list.append(el('p','small warning',state.identitiesError),button('重试',safe(refresh),'outline'));
    else if(!state.identities.length)list.append(el('p','small muted','关联活动人物或为合照添加身份，可在这里跨活动浏览。'));
    $('#new-identity').disabled=state.busy;$('#manage-identities').disabled=state.busy;
    if(state.libraryScope==='identities')$('#library-breadcrumbs').replaceChildren(el('span','','跨活动人物'),el('span','small muted','/ 人物文件夹'));
    if(!scope.hidden){
      const filter=$('#identity-activity-filter');filter.replaceChildren();
      for(const row of [{id:'',name:'全部活动'},...state.activities]){const option=el('option','',row.name);option.value=row.id;filter.append(option)}
      filter.value=state.activity||'';filter.disabled=state.busy;
      $('#library-breadcrumbs').replaceChildren(el('span','',state.identities.find(i=>i.id===state.identityId)?.name||'人物身份'),el('span','small muted','/ 跨活动照片'));
      requestAnimationFrame(revealActive);
    }
  }
  return {sync,renderNavigation,openIdentity};
}

/** Face boxes are normalized x/y/width/height over the displayed image itself. */
export function photoIdentitiesSection(photo,refresh) {
  if(!supported())return null;
  const section=el('section','photo-identities');section.append(el('h3','','照片中的人物'));
  const names=(photo.identity_ids||[]).map(id=>state.identities.find(i=>i.id===id)?.name).filter(Boolean);
  section.append(el('p','small muted',names.join(' · ')||'尚未确认人物身份'));
  const open=button('查看与纠正人脸',()=>faceDialog(photo,refresh).catch(error),'outline wide');open.id='manage-photo-faces';open.disabled=state.busy;section.append(open);return section;
}

async function faceDialog(photo,refresh) {
  const library=state.settings.library,m=modal('照片中的人物'),loading=el('p','small muted','正在读取人脸…');m.content.append(loading);
  const valid=()=>{if(library!==state.settings.library)throw Error('照片库已切换，请重新打开照片')};
  const live=()=>m.content.isConnected&&m.dialog.open&&library===state.settings.library;
  try{
    const [faces,result]=await Promise.all([api('get_photo_faces',photo.id),preview(photo,'preview')]);
    if(!live())return;m.content.replaceChildren();
    m.content.append(el('p','small muted','纠正脸身份只修改索引；合照保留原目录。未确定的脸可以保持未确认。'));
    const image=el('div','identity-face-image');
    if(result.url){const im=el('img');im.src=result.url;im.alt=photo.stem;image.append(im);m.content.append(image)}
    const edits=new Map();
    faces.forEach((face,index)=>{
      if(face.box&&result.url){const [x,y,w,h]=face.box,box=el('span','identity-face-box',String(index+1));Object.assign(box.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'});box.dataset.face=face.id;box.title='人脸 '+(index+1);image.append(box)}
      const row=el('label','identity-face-row',`${face.box?'人脸 '+(index+1):'照片关联'}${face.manual?' · 已确认':''}`);
      const picker=select('人脸 '+(index+1)+' 身份',[{id:'',name:'未确认'},...state.identities],face.identity_id||'');picker.dataset.faceSelect=face.id;
      picker.onchange=()=>edits.set(face.id,picker.value||null);row.append(picker);m.content.append(row);
    });
    if(!faces.length)m.content.append(el('p','small muted','尚无检测到的脸。可先对该活动识别人脸，或直接添加照片人物关联。'));
    m.submit('保存人脸纠正',async()=>{valid();for(const [id,identity] of edits)await api('assign_face_identity',id,identity);await refresh();toast('人脸身份已保存')});
    const add=select('添加照片人物',state.identities);add.id='photo-identity-add';m.content.append(el('h3','','添加照片人物'),add);
    const addButton=button('添加人物到照片',async()=>{addButton.disabled=true;try{valid();await api('add_photo_identity',photo.id,add.value,null);await refresh();toast('人物已添加到照片')}catch(e){m.err.textContent=e.message}finally{addButton.disabled=false}},'outline wide');addButton.disabled=!state.identities.length;m.content.append(addButton);
  }catch(e){if(live()){loading.remove();m.err.textContent=e.message;m.content.append(button('重试',()=>faceDialog(photo,refresh).catch(error),'outline'))}}
}
