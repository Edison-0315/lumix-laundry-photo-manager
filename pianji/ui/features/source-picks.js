import {state, $, button, el, error, toast, folderPaths} from '../store.js';
import {api} from '../api.js';
import {modal} from '../core/modal.js';
import {restoreGalleryScroll, renderGallery, syncSelection, updateImportBadges} from '../gallery.js';

export function createSourcePicks({render, inspect}){
  let generation=0, lastScan=null, lastLibrary=null, catalogKey='', timer, lastSaved='', sequence=0;
  let folder='', scroll=0, suspended=false, saving=null;
  const canSave=()=>Boolean(state.scanId&&window.pywebview?.api?.save_pick_session);
  function snapshot(){
    return [state.scanId,[...state.selected.sd],folder,Math.round(scroll)];
  }
  function save(){
    clearTimeout(timer);
    if(!canSave()||suspended)return;
    const args=snapshot(),key=JSON.stringify(args);
    if(key===lastSaved)return saving;
    lastSaved=key;
    saving=api('save_pick_session',...args,++sequence).catch(e=>{
      if(lastSaved===key){lastSaved='';error(new Error('选片进度未保存 · '+e.message));}
    });
    return saving;
  }
  function schedule(){
    if(!canSave()||suspended||lastScan!==state.scanId)return;
    if(state.view==='sd'){
      if(folder!==state.sourceFolder){folder=state.sourceFolder;scroll=0}
    }
    clearTimeout(timer);
    timer=setTimeout(save,220);
  }
  $('#gallery').addEventListener('scroll',()=>{
    if(state.view==='sd'&&!state.onlySelected&&!state.stackId&&!suspended&&!$('#gallery').hasAttribute('aria-busy')){
      scroll=$('#gallery').scrollTop;
      schedule();
    }
  },{passive:true});
  // The native close worker can persist even a last click inside the debounce window.
  window.__pianjiPickSnapshot=()=>canSave()&&!suspended?[...snapshot(),++sequence]:null;

  function scanStarted(result){
    lastScan=result.scan_id;folder='';scroll=0;lastSaved='';catalogKey='';generation++;
    state.hideImported=false;state.importMarks=new Map();
    suspended=Boolean(result.resume);
  }
  function offerResume(result){
    const resume=result?.resume;
    if(!resume||result.scan_id!==state.scanId)return;
    if($('#modal').open){
      $('#modal').addEventListener('close',()=>offerResume(result),{once:true});
      return;
    }
    const m=modal('继续上次选片？');
    m.content.append(el('p','',`已核对 ${resume.ids.length} 张勾选照片，可以恢复上次的目录和浏览位置。`));
    let restored=false;
    m.buttons.replaceChildren(button('重新选片',()=>m.dialog.close(),'outline'));
    m.submit('继续选片',()=>{
      if(state.scanId!==result.scan_id)throw Error('来源已更换');
      restored=true;
      for(const id of resume.ids)state.selected.sd.add(id);
      state.sourceFolder=folder=resume.folder==='*'||folderPaths().includes(resume.folder)?resume.folder:'';
      state.view='sd';state.onlySelected=false;state.stackId=null;state.stackMode='flat';state.ratingFilter='all';state.date='all';
      render();scroll=resume.scroll;restoreGalleryScroll(scroll);
    });
    m.dialog.addEventListener('close',()=>{
      if(state.scanId!==result.scan_id)return;
      suspended=false;
      if(!restored){folder=state.sourceFolder;scroll=0}
      schedule();
    },{once:true});
  }
  async function check(scan,ticket){
    const ids=state.sourcePhotos.map(p=>p.id),marks=new Map(),errors=[];
    for(let i=0;i<ids.length;i+=12){
      if(ticket!==generation)return;
      const part=await api('source_import_status',scan,ids.slice(i,i+12),i===0);
      if(ticket!==generation)return;
      if(part.empty)break;
      errors.push(...(part.errors||[]));
      for(const [id,value] of Object.entries(part.marks))marks.set(id,value);
      if(!state.hideImported&&state.view==='sd')updateImportBadges(part.marks);
    }
    if(ticket!==generation)return;
    state.importMarks=marks;
    const missing=[...marks.values()].filter(value=>value==='missing').length;
    if(missing)toast(`${missing} 张库内缺失，请在「管理照片库 → 照片库维护」中查找缺失文件`);
    if(state.view==='sd'){
      if(state.hideImported){const top=$('#gallery').scrollTop;renderGallery();restoreGalleryScroll(top);inspect()}
      else updateImportBadges(Object.fromEntries(marks));
    }
    if(errors.length){
      const e=errors[0];
      toast(`${errors.length} 张未能核对 · ${e.path} ${e.winerror?'WinError '+e.winerror:''} ${e.message}`);
    }
  }
  function refreshed(){
    if(!state.scanId||!window.pywebview?.api?.source_import_status)return;
    const library=state.settings.library_available?state.settings.library:null;
    const key=JSON.stringify([state.scanId,state.settings.recovery_revision,state.photos.map(p=>[p.id,p.signature,p.assets?.length])]);
    if(key===catalogKey&&library===lastLibrary)return;
    catalogKey=key;lastLibrary=library;
    const ticket=++generation;
    state.importMarks=new Map();
    if(!library){state.hideImported=false;return}
    const scan=state.scanId;
    setTimeout(()=>check(scan,ticket).catch(e=>{if(ticket===generation){catalogKey='';error(e)}}),250);
  }
  return {save,schedule,scanStarted,offerResume,refreshed};
}
