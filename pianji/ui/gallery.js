import {state,$,selected,visible,visibleStacks,current,assets,el,button,error,childFolders,libraryFolderMode,libraryFolders,sourceDirs} from './store.js';
import {bindChoice,choices,folderScope,syncChoices} from './choice-list.js';
import {api} from './api.js';
import {icon,decorateButton} from './icons.js';
import {preview,getCachedPreview} from './previews.js';
import {openViewer,setupViewer as attachViewer,fitViewer} from './viewer.js';
import {animateArrival,feedbackChange,observeFeedbackCards} from './feedback-motion.js';
import {hasParent} from './navigation.js';
import {appendGalleryBatches} from './gallery-batches.js';
import {setThumbnailSize,setCardChromeHeight,estimateCardIntrinsicHeight} from './thumbnail-size.js';
export {setThumbnailSize};
export {openViewer,fitViewer};
let inspectorHook=()=>{},folderHook=()=>{},observer,queue=[],queuedNodes=new Set(),intersectingNodes=new Set(),active=0,previewFrame=0,revision=0,cards=new Map(),drawn=new Set(),beforeClick=null,filterTimer;
let culling={},restoringScroll=null,checkIconTemplate=null,transitionQuietUntil=0,measureFrame=0;
export function restoreGalleryScroll(top){
  const grid=$('#gallery');
  grid.scrollTop=top;
  if(!grid.hasAttribute('aria-busy'))return;
  const record={top,revision,cancel:()=>{if(restoringScroll===record)restoringScroll=null;cleanup()}};
  const cleanup=()=>{for(const type of ['wheel','pointerdown','keydown'])grid.removeEventListener(type,record.cancel)};
  restoringScroll?.cancel();restoringScroll=record;
  for(const type of ['wheel','pointerdown','keydown'])grid.addEventListener(type,record.cancel,{once:true,passive:true});
}

export function onCulling(hooks){culling=hooks}
let picksChanged=()=>{};
export function onPicksChanged(fn){picksChanged=fn}
function importBadge(card,mark){
  const old=card.querySelector('.import-state');
  if(!mark||old?.classList.contains(mark))return;
  old?.remove();
  const label=mark==='missing'?'库内缺失':mark==='complete'?'已导入':mark==='jpeg'?'仅 JPEG 已导入':'仅 RAW 已导入';
  const tag=el('span','import-state '+mark,label);
  tag.title=mark==='missing'?'管理照片库 → 照片库维护 → 查找缺失文件':label;
  card.querySelector('.picture').append(tag);
}
export function updateImportBadges(marks){
  for(const [id,value] of Object.entries(marks)){
    const card=cards.get(id);
    if(card)importBadge(card,value);
  }
}
export function onInspector(fn){inspectorHook=fn}
export function onFolder(fn){folderHook=fn}
export function syncSelection(){
  $('#back').disabled=state.busy||!hasParent();
  const set=selected();
  for(const id of new Set([...drawn,...set])){if(drawn.has(id)===set.has(id))continue;const card=cards.get(id);if(!card)continue;const checked=set.has(id);card.classList.toggle('checked',checked);card.setAttribute('aria-selected',String(checked));card.querySelector('.pick').setAttribute('aria-pressed',String(checked))}
  drawn=new Set([...set].filter(id=>cards.has(id)));
  for(const card of document.querySelectorAll('#gallery .stack-card')){const ids=JSON.parse(card.dataset.members);const yes=ids.every(id=>set.has(id));card.classList.toggle('checked',yes);card.setAttribute('aria-selected',String(yes))}
  const folderCount=choices(folderScope()).size;
  $('footer').classList.toggle('has-selection',set.size+folderCount>0);
  const count=libraryFolderMode()?`已选 ${folderCount} 个文件夹`:`已选 ${set.size} 张`+(state.view==='sd'&&folderCount?` · ${folderCount} 个文件夹`:'');if($('#selection-count').textContent!==count)$('#selection-count').textContent=count;
  const rows=libraryFolderMode()?[]:visible();
  const picked=[];let allSelected=rows.length>0;
  for(let i=0;i<rows.length;i++){
    const p=rows[i];
    if(set.has(p.id))picked.push(p);
    else allSelected=false;
  }
  $('#select-all').textContent=allSelected?'取消全选':'全选';
  $('#import').disabled=state.view!=='sd'||!set.size||state.busy;
  $('#import').title=`导入全部勾选的 ${set.size} 张照片，可在弹窗调整范围`;
  if(libraryFolderMode()){const folders=libraryFolders(),chosen=choices(folderScope());$('#select-all').textContent=folders.length&&folders.every(p=>chosen.has(p.key))?'取消全选':'全选'}
  else if(state.view==='sd'&&childFolders().length){const folders=childFolders();$('#select-all').textContent=folders.every(key=>choices(folderScope()).has(key))&&allSelected?'取消全选':'全选'}
  const exportView=state.view==='library'&&state.stage==='exports';
  const begin=$('#start-edit');if(begin){begin.hidden=state.view!=='library'||state.stage!=='pending'||!picked.length||picked.some(p=>p.edited);begin.disabled=state.busy||Boolean(state.editTask);begin.textContent=picked.length>1?`按队列修图 (${picked.length})`:'开始修图'}
  const canAssign=Boolean(state.activity)&&picked.every(p=>p.activity_id===state.activity);
  $('#assign').disabled=!picked.length||state.busy||!canAssign;
  $('#assign').title=canAssign?'将当前活动照片整理到人物目录':'请先筛选单一活动，再调整人物';
  $('#more-actions').disabled=!picked.length||state.busy;$('#trash').disabled=!state.settings.library_available||state.busy;
  $('#mark-edited').hidden=exportView;$('#mark-pending').hidden=exportView;$('#mark-finished').hidden=exportView;
  $('#mark-edited').disabled=!picked.some(p=>!p.edited)||state.busy;$('#mark-pending').disabled=!picked.some(p=>p.edited)||state.busy;
  $('#mark-finished').disabled=!picked.some(p=>!p.primary_export_id&&assets(p).some(a=>a.kind==='jpeg'))||state.busy;
  $('#unmark-finished').hidden=!exportView&&!picked.some(p=>p.primary_export_id);$('#unmark-finished').disabled=!picked.some(p=>p.primary_export_id)||state.busy;
  for(const id of ['choose-source','choose-library','settings','new-person','manage-people','new-activity'])$('#'+id).disabled=state.busy||(['new-person','manage-people'].includes(id)&&!state.activity)||(id==='new-activity'&&!state.settings.library_available);
  culling.selectionChanged?.();
  picksChanged();
}
export function selectPhoto(id,event={}){
  if(event.detail>1)return;
  const set=selected(),rows=visible(),anchor=state.anchor[state.view];
  if(event.detail===1)beforeClick={id,view:state.view,selected:new Set(set)};
  if(event.shiftKey&&anchor&&rows.some(p=>p.id===anchor)){
    const a=rows.findIndex(p=>p.id===anchor),b=rows.findIndex(p=>p.id===id);
    if(!event.ctrlKey&&!event.metaKey)set.clear();rows.slice(Math.min(a,b),Math.max(a,b)+1).forEach(p=>set.add(p.id));
  }else{set.has(id)?set.delete(id):set.add(id);state.anchor[state.view]=id}
  state.current=id;syncSelection();inspectorHook();
  clearTimeout(filterTimer);if(state.onlySelected&&!set.has(id))filterTimer=setTimeout(renderGallery,500);
}
export function doubleClickPhoto(id){clearTimeout(filterTimer);if(beforeClick?.id===id&&beforeClick.view===state.view){selected().clear();beforeClick.selected.forEach(value=>selected().add(value));syncSelection()}beforeClick=null;if(state.onlySelected)renderGallery();openViewer(id)}
export function updatePhotoThumbnail(id,url){const picture=cards.get(id)?.querySelector('.picture');if(!picture||picture.querySelector('img')?.src===url)return;const im=el('img');im.src=url;im.alt=cards.get(id).querySelector('.name').textContent;im.draggable=false;picture.querySelector('img,.placeholder')?.remove();picture.prepend(im)}
function applyPreviewResult(node,p,result){
  node.querySelector('img,.placeholder')?.remove();
  if(result?.url){const im=el('img');im.decoding='async';im.src=result.url;im.alt=p.stem;im.draggable=false;node.append(im)}
  else node.append(el('span','placeholder','无法预览'));
}
function schedulePreviews(){
  const maxActive=performance.now()<transitionQuietUntil?1:2;
  if(previewFrame||active>=maxActive||!queue.length)return;
  // Even a sequence of native cache hits gives the browser a paint between reads.
  previewFrame=requestAnimationFrame(()=>{previewFrame=0;pump()});
}
function pump(){
  // Apply memory-cached thumbnails without consuming cold IPC slots.
  let memoryApplied=0;
  while(queue.length&&memoryApplied<16){
    const head=queue[0];
    if(!head.node.isConnected||head.rev!==revision||!intersectingNodes.has(head.node)){
      queue.shift();queuedNodes.delete(head.node);continue;
    }
    const kind=head.exported?'export-thumb':'thumb',scan=head.view==='sd'?head.scanId:null;
    const hit=getCachedPreview(head.p,kind,scan);
    if(!hit)break;
    queue.shift();queuedNodes.delete(head.node);intersectingNodes.delete(head.node);
    observer?.unobserve(head.node);
    applyPreviewResult(head.node,head.p,hit);
    memoryApplied++;
  }
  const maxActive=performance.now()<transitionQuietUntil?1:2;
  while(active<maxActive&&queue.length){
    const {node,p,rev,view,scanId,exported}=queue.shift();
    queuedNodes.delete(node);
    if(!node.isConnected||rev!==revision||!intersectingNodes.has(node))continue;
    intersectingNodes.delete(node);
    observer?.unobserve(node);
    const kind=exported?'export-thumb':'thumb',scan=view==='sd'?scanId:null;
    const hit=getCachedPreview(p,kind,scan);
    if(hit){applyPreviewResult(node,p,hit);continue}
    active++;
    preview(p,kind,scan,{preferCache:true}).then(result=>{
      if(!node.isConnected||rev!==revision)return;
      applyPreviewResult(node,p,result);
    }).catch(()=>{if(node.isConnected&&rev===revision)node.replaceChildren(el('span','placeholder','无法预览'))}).finally(()=>{active--;schedulePreviews()});
  }
  if(queue.length&&active<maxActive)schedulePreviews();
}
function pickSourceFolderExamples(path){
  const out=[],prefix=path+'/';
  for(let i=0;i<state.sourcePhotos.length&&out.length<3;i++){
    const p=state.sourcePhotos[i];
    if(!sourceDirs(p).some(dir=>dir===path||dir.startsWith(prefix)))continue;
    if(state.format!=='all'&&!assets(p).some(a=>a.kind===state.format))continue;
    if(state.date!=='all'&&(p.captured_at?.slice(0,10)||'unknown')!==state.date)continue;
    out.push(p);
  }
  return out;
}
let shownScan=null,scanArrival;
export function renderGallery({frameBatched=false}={}){
  scanArrival?.cancel();cancelAnimationFrame(measureFrame);
  clearTimeout(filterTimer);beforeClick=null;restoringScroll?.cancel();revision++;queue=[];queuedNodes.clear();intersectingNodes.clear();observer?.disconnect();cards=new Map();drawn=new Set();
  const grid=$('#gallery'),rows=libraryFolderMode()?[]:visible(),rev=revision;grid.replaceChildren();
  const scan=state.view==='sd'&&state.scanId;
  const freshScan=scan&&scan!==shownScan;
  if(scan)shownScan=scan;
  transitionQuietUntil=frameBatched?performance.now()+260:0;
  if(!rows.some(p=>p.id===state.current)){const next=rows.find(p=>selected().has(p.id))?.id||null;if(next!==state.current){state.current=next;queueMicrotask(inspectorHook)}}
  const showActivity=state.view==='library'&&(Boolean(state.identityId)||state.libraryScope==='all');
  const estimatedChrome=64+(showActivity?19:0)+($('#culling-controls')&&!$('#culling-controls').hidden?28:0);
  setCardChromeHeight(estimatedChrome);
  grid.style.setProperty('--thumb-size',state.thumbSize+'px');
  grid.style.setProperty('--card-intrinsic-height',estimateCardIntrinsicHeight(state.thumbSize,grid)+'px');
  $('#photo-count').textContent=`${rows.length} 张照片`;
  const targets=new Map();
  const folders=state.view==='sd'?childFolders().map(path=>({key:path,label:path.split('/').pop(),kind:'source',path,examples:pickSourceFolderExamples(path)})):libraryFolders();
  if(libraryFolderMode()){const valid=new Set(folders.map(f=>f.key)),chosen=choices(folderScope());for(const key of chosen)if(!valid.has(key))chosen.delete(key)}
  if(libraryFolderMode())$('#photo-count').textContent=`${folders.filter(f=>!state.onlySelected||choices(folderScope()).has(f.key)).length} 个文件夹`;
  for(const folder of folders){
    if(state.onlySelected&&!choices(folderScope()).has(folder.key))continue;
    const b=button('',()=>{},'folder-card '+(folder.kind==='person'?'person-folder':folder.kind==='stage'?'stage-folder':folder.kind==='identity'?'identity-folder':''));
    if(folder.person)b.dataset.person=folder.person;if(folder.stage)b.dataset.stage=folder.stage;if(folder.identity)b.dataset.identity=folder.identity;
    const art=el('div','folder-art'),folderIcon=icon('folder');folderIcon.classList.add('folder-icon');art.append(folderIcon);
    if(folder.examples?.length){const samples=el('div','folder-samples');for(const photo of folder.examples){const slot=el('div','folder-sample');samples.append(slot);targets.set(slot,photo)}art.append(samples)}
    b.append(art,el('strong','',folder.label),el('span','small muted',folder.count===undefined?'双击进入':folder.count+' 张照片 · 双击进入'));
    b.setAttribute('aria-label',folder.label);b.title=folder.label;bindChoice(b,folderScope(),folder.key,()=>folderHook(folder,b),syncSelection);grid.append(b);
    if(folder.progress){
      const {pending,edited,finished}=folder.progress;
      b.querySelector('strong').textContent=[folder.label,folder.role].filter(Boolean).join(' · ');
      b.lastElementChild.textContent=folder.count+' 张 · 成片 '+finished;
      b.append(el('span','folder-progress','待修 '+pending+' · 已修未出片 '+edited));
      b.title=[...b.children].slice(1).map(n=>n.textContent).join(' · ');
    }
  }
  if(!rows.length&&!folders.length){
    const empty=el('div','empty'),emptyIcon=el('div','empty-icon');emptyIcon.append(icon('image'));empty.append(emptyIcon,el('span','',state.view==='sd'?(state.source?'没有符合条件的照片':'从SD卡开始选片'):(state.settings.library_available?'当前筛选下没有照片':'先选择照片库')),
      el('small','',state.view==='sd'?'选择来源后，单击选中、双击查看，拖动可批量选择':'导入的照片将在这里按活动、人物与修图阶段整理'));
    if(state.view==='sd'&&!state.source)empty.append(button('选择照片来源',()=>$('#choose-source').click(),'outline'));
    else if(state.view==='library'&&!state.settings.library_available)empty.append(button('选择照片库',()=>$('#choose-library').click(),'outline'));
    else if(state.date!=='all'||state.format!=='all'||state.onlySelected||state.ratingFilter!=='all'||state.stackId)empty.append(button('清除筛选',()=>{state.date='all';state.format='all';state.ratingFilter='all';state.stackId=null;state.onlySelected=false;$('#date-filter').value='all';$('#format-filter').value='all';$('#only-selected').checked=false;renderGallery();inspectorHook()},'outline'));
    grid.append(empty);
  }
  const stacks=!libraryFolderMode()&&state.stackMode==='groups'&&!state.stackId?visibleStacks():[];
  const grouped=new Set(stacks.flatMap(g=>g.member_ids));
  const rowById=stacks.length?new Map(rows.map(p=>[p.id,p])):null;
  for(const group of stacks){
    const card=el('article','stack-card');card.dataset.stackId=group.id;card.dataset.members=JSON.stringify(group.member_ids);card.setAttribute('role','option');card.tabIndex=0;
    const cover=rowById.get(group.cover_id),picture=el('div','picture');picture.append(el('span','placeholder','正在读取…'));targets.set(picture,cover);
    const ratings=group.member_ids.map(id=>rowById.get(id)?.rating||0),summary=[...new Set(ratings)].sort((a,b)=>a-b).map(n=>n?n+' 星':'未评分').join(' / ');
    card.append(picture,el('span','stack-kind',group.manual?'人工候选组':'建议候选组'),el('div','name',`${group.member_ids.length} 张照片`),el('div','stack-summary',summary+' · 双击展开'));
    let before=null;
    card.addEventListener('click',e=>{if(e.detail>1)return;if(e.detail===1)before=new Set(selected());const all=group.member_ids.every(id=>selected().has(id));group.member_ids.forEach(id=>all?selected().delete(id):selected().add(id));state.current=group.cover_id;syncSelection();inspectorHook()});
    card.addEventListener('dblclick',()=>{if(before){selected().clear();before.forEach(id=>selected().add(id))}before=null;culling.openStack?.(group)});
    card.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();culling.openStack?.(group)}if(e.code==='Space'){e.preventDefault();if(!e.repeat)card.click()}});
    grid.append(card);
  }
  const photoRows=grouped.size?rows.filter(p=>!grouped.has(p.id)):rows;
  const activityNames=showActivity?new Map(state.activities.map(a=>[a.id,a.name])) : null;
  if(!checkIconTemplate)checkIconTemplate=icon('check');
  const selSet=selected();
  let cardIndex=0;
  function* photoNodes(){for(const p of photoRows){
    const idx=cardIndex++;
    const card=el('article',idx>=24?'photo photo-deferred':'photo');card.dataset.id=p.id;card.setAttribute('role','option');
    const picture=el('div','picture');picture.append(el('span','placeholder','正在读取…'));targets.set(picture,p);
    const pick=button('',e=>{e.stopPropagation();selectPhoto(p.id,{ctrlKey:true})},'pick');pick.setAttribute('aria-label','选择 '+p.stem);pick.append(checkIconTemplate.cloneNode(true));
    const fileList=assets(p);
    let hasRaw=false,hasJpeg=false,hasXmp=false,hasWork=false,exportCount=0;
    for(let i=0;i<fileList.length;i++){
      const k=fileList[i].kind;
      if(k==='raw')hasRaw=true;
      else if(k==='jpeg')hasJpeg=true;
      else if(k==='xmp')hasXmp=true;
      else if(k==='work')hasWork=true;
      else if(k==='export')exportCount++;
    }
    const badge=el('span','badge',hasRaw?(hasJpeg?'JPEG + RAW':'RAW'):'JPEG');
    const q=state.qualityMap?.get(p.id);
    if(q&&(q.recommended||q.blurry)){
      const chip=el('span',q.recommended?'quality-chip recommended':'quality-chip blurry',q.recommended?'推荐':'疑似模糊');
      chip.title=`${q.reason||''}（清晰度 ${q.sharpness}）`;
      picture.append(chip);
    }
    const meta=el('div','meta');meta.append(el('span','',p.captured_at?.slice(0,10)||'日期未知'),el('span',p.missing?'warning':p.edited?'success':'',p.missing?'文件缺失':state.view==='sd'?'':p.primary_export_id?'有成片':p.edited?'已修':'待修'));
    card.append(picture,badge,pick,el('div','name',p.stem),meta);
    if(scan)importBadge(card,state.importMarks.get(p.id));
    if(showActivity){const label=el('div','photo-activity',activityNames.get(p.activity_id)||'活动');label.title=label.textContent;card.append(label)}
    const rating=culling.renderRating?.(p);if(rating)card.append(rating);
    if(state.view==='library'&&p.edited){
      const tags=[exportCount?'已完成成片':'待收取成片',hasXmp?'有 XMP':'',hasWork?'有工程':'',exportCount>1?exportCount+' 个成片版本':''].filter(Boolean);
      const status=el('div','edit-photo-status',tags.join(' · '));
      status.title=status.textContent;
      card.classList.add('with-edit-status');
      card.append(status);
    }
    const checked=selSet.has(p.id);card.classList.toggle('checked',checked);card.setAttribute('aria-selected',String(checked));pick.setAttribute('aria-pressed',String(checked));if(checked)drawn.add(p.id);cards.set(p.id,card);
    yield card;
  }}
  observer=new IntersectionObserver(entries=>{
    if(rev!==revision)return;
    let added=false;
    for(const entry of entries){
      if(entry.isIntersecting){
        intersectingNodes.add(entry.target);
        if(!queuedNodes.has(entry.target)){
          queuedNodes.add(entry.target);
          const distance=Math.abs(entry.boundingClientRect.top-(entry.rootBounds?.top??0)-200);
          queue.push({node:entry.target,p:targets.get(entry.target),rev,view:state.view,scanId:state.scanId,exported:state.view==='library'&&state.stage==='exports',distance});
          added=true;
        }
      }else{
        intersectingNodes.delete(entry.target);
      }
    }
    if(added){
      queue=queue.filter(item=>item.rev===revision&&item.node.isConnected&&intersectingNodes.has(item.node)).sort((a,b)=>a.distance-b.distance);
      schedulePreviews();
    }
  },{root:grid,rootMargin:'200px'});
  for(const target of targets.keys())observer.observe(target);
  const markVisible=observeFeedbackCards(grid);
  grid.setAttribute('aria-busy','true');
  let calibrated=false;
  appendGalleryBatches(photoNodes(),{total:photoRows.length,frameBatched:frameBatched||Boolean(freshScan),isCurrent:()=>rev===revision,append:nodes=>{
    const fragment=document.createDocumentFragment();for(const node of nodes)fragment.append(node);grid.append(fragment);
    for(const node of nodes){markVisible(node);observer.observe(node.querySelector('.picture'))}
    if(!calibrated&&nodes.length){
      calibrated=true;
      const sample=nodes[0];
      measureFrame=requestAnimationFrame(()=>{
        measureFrame=0;
        if(rev!==revision||!sample.isConnected)return;
        // Measure the common card body. Edited cards reserve their extra line
        // separately, even when the first card in the current sort is edited.
        const status=sample.querySelector('.edit-photo-status');
        const h=sample.offsetHeight-(status?status.offsetHeight+parseFloat(getComputedStyle(status).marginBottom):0),w=sample.offsetWidth;
        if(h>40&&w>40){
          setCardChromeHeight(h-(w-14)*0.75);
          // contain-intrinsic-size applies to content-box; subtract 14px vertical padding+border.
          grid.style.setProperty('--card-intrinsic-height',Math.max(86,h-14)+'px');
        }
      });
    }
    if(restoringScroll?.revision===rev)grid.scrollTop=restoringScroll.top;
  },done:()=>{grid.removeAttribute('aria-busy');if(restoringScroll?.revision===rev)grid.scrollTop=restoringScroll.top;restoringScroll?.cancel();grid.dispatchEvent(new Event('galleryready'))}});
  syncSelection();
  feedbackChange(grid,JSON.stringify([state.activity,state.person,state.identityId,state.stage,state.date,state.format,state.onlySelected,state.ratingFilter,state.stackId,state.stackMode,state.sortOrder,state.hideImported]),{scope:JSON.stringify([state.view,state.libraryScope,state.libraryScope==='all'?null:state.identityId,state.browse])});
  if(freshScan&&(rows.length||folders.length))scanArrival=animateArrival(grid,{id:'source-scan-ready',duration:165,opacity:.72});
}
export function setupViewer(options={}){
  attachViewer({...options,selection:()=>syncSelection(),closed:changed=>{if(changed&&state.onlySelected||state.ratingFilter!=='all')renderGallery();syncSelection();inspectorHook()}});
}
