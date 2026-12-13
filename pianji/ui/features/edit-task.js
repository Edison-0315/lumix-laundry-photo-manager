import { state, $, el, button, visible, selected, toast, error } from '../store.js';
import { api } from '../api.js';
import { modal, confirmAction } from '../core/modal.js';
import { invalidateLibraryPreviews } from '../previews.js';
import { beginNavigation } from '../navigation.js';
import {icon} from '../icons.js';
import {reducedMotion} from '../motion.js';
import {animateArrival} from '../feedback-motion.js';

/** One UI controller, sharing the existing application session. */
export function createEditTaskController({ refresh, render, closeCompare = () => {} }) {
  let timer = null, polling = false, disposed = false, revision = 0, signature = '', libraryPath;
  let expanded = false, statusSignature = '', panelAnimation, lastQueueId, lastQueuePhoto;
  const supported = () => Boolean(window.pywebview?.api?.get_edit_task);
  const safe = fn => () => Promise.resolve().then(fn).catch(error);
  const captureContext = () => ({
    view: 'library', libraryScope: state.libraryScope, activity: state.activity, person: state.person,
    identityId: state.identityId,
    stage: 'pending', browse: 'photos', date: state.date, format: state.format,
    ratingFilter: state.ratingFilter, stackMode: state.stackMode, stackId: state.stackId,
    scroll_top: $('#gallery').scrollTop,
  });
  function strip() {
    let node = $('#edit-task-status');
    if (!node) {
      node = el('section', 'edit-task-status');
      node.id = 'edit-task-status';
      node.setAttribute('aria-label', '当前修图任务');
      node.hidden = true;
      $('#gallery').after(node);
    }
    return node;
  }
  function schedule() {
    clearTimeout(timer);
    if (!disposed && state.editTask) timer = setTimeout(() => poll().catch(error), 1000);
  }
  function guideStep(step, number, title, detail, { current = false, done = false } = {}) {
    const item = el('li', 'edit-task-step');
    const copy = el('div', 'edit-task-step-copy');
    item.dataset.editStep = step;
    item.classList.toggle('current', current);
    item.classList.toggle('done', done);
    copy.append(el('strong', '', title), el('span', '', detail));
    item.append(el('span', 'edit-task-step-number', String(number)), copy);
    return item;
  }
  function guidance(task) {
    const choosing = task.state === 'needs_confirmation';
    const failed = task.state === 'error';
    const exportDetail = choosing
      ? task.candidates?.length > 1 ? '发现多张成片，请选择要收取的一张。' : '文件名无法唯一对应当前原片，请核对成片。'
      : failed
        ? '收取暂未完成，请检查导出目录后继续修图。'
        : task.queue?.total > 1 ? '请使用原片名导出，改名或重名的成片需要确认。'
        : '导出 JPEG、PNG 或 WebP 到指定目录，应用会自动收取。';
    const guide = el('ol', 'edit-task-guide');
    const opened=!task.open_state||task.open_state==='opened';
    guide.append(
      guideStep('prepare', 1, '原片已整理', opened?'已移到已修原片，并已在 Photoshop 中打开。':'已移到已修原片。请点“继续修图”，确认 Photoshop 成功打开。', { done: true }),
      guideStep('edit', 2, '完成修图与工程保存', '可继续在 Photoshop 中调整；PSD、TIFF 和 XMP 会随本次任务收取。', { current: !choosing && !failed, done: choosing }),
      guideStep('export', 3, '导出一张成片', exportDetail, { current: choosing || failed }),
    );
    return guide;
  }
  function renderStatus() {
    const node = strip(), task = state.editTask;
    node.hidden = !task;
    if (!task) { panelAnimation?.cancel(); node.replaceChildren(); statusSignature=''; expanded=false; lastQueueId=lastQueuePhoto=null; return; }
    const photo = state.photos.find(p => p.id === task.photo_id);
    const next = JSON.stringify([task, state.busy, photo?.stem]);
    if (statusSignature === next) return;
    const summaryHadFocus = document.activeElement?.classList.contains('edit-task-summary');
    statusSignature = next; panelAnimation?.cancel();
    node.replaceChildren();
    const queue=task.queue, total=queue?.total||1;
    const done=queue?.completed_ids||[], waiting=queue?.remaining_ids||[];
    const isBatch=total>1;
    const queueAdvanced=Boolean(queue&&queue.id===lastQueueId&&lastQueuePhoto&&task.photo_id!==lastQueuePhoto);
    lastQueueId=queue?.id;lastQueuePhoto=task.photo_id;
    const currentStatus=task.state==='needs_confirmation'?'待确认成片':task.state==='error'?'需要处理':task.open_state==='opening'?'等待打开':task.open_state==='pending'?'准备打开':'正在修图';
    const attention=task.state==='needs_confirmation'?'待确认成片 · ':task.error?'请查看提示 · ':'';
    const progress=isBatch?`${attention}已完成 ${done.length} / ${total} · 待修 ${waiting.length} 张`:currentStatus;
    const currentName=photo?.stem||'当前照片';
    const summary=button('',()=>setExpanded(!expanded),'edit-task-summary');
    summary.setAttribute('aria-controls','edit-task-detail');
    const summaryCopy=el('span','edit-task-summary-copy');
    const currentLabel=el('strong','',currentStatus+' · '+currentName);currentLabel.title=currentName;
    summaryCopy.append(currentLabel,el('span','small muted',progress));
    const summaryAction=el('span','edit-task-summary-action','');
    summary.append(icon('edit'),summaryCopy,summaryAction,icon('chevron'));
    const panel=el('div','edit-task-detail');panel.id='edit-task-detail';
    const text = el('div', 'edit-task-copy');
    const status = {watching:'第 2 步：正在修图',needs_confirmation:'第 3 步：请选择成片',error:'需要检查导出目录'}[task.state] || '第 2 步：正在修图';
    const heading = el('strong', 'edit-task-title', '修图流程 · ' + (photo?.stem || '当前照片'));
    heading.dataset.editTaskHeading = '';
    heading.setAttribute('role', 'status');
    const target = el('span', 'edit-task-target', task.error || '本次导出目录：' + task.export_dir);
    target.title = task.error || task.export_dir;
    text.append(el('span', 'edit-task-kicker', status), heading, target, guidance(task));
    const actions = el('div', 'edit-task-actions');
    if (task.state === 'needs_confirmation') actions.append(button('选择成片', safe(chooseCandidate), 'primary'));
    actions.append(
      button('打开导出目录', safe(() => api('open_edit_export_folder')), 'outline'),
      button('继续修图', safe(continueEditing), 'outline'),
      button('结束任务', finish, ''),
    );
    if(window.pywebview?.api?.choose_edit_export_directory&&photo)actions.append(button('更换导出目录',safe(async()=>{
      const result=await api('choose_edit_export_directory',photo.activity_id);if(result)await poll();
    }),'outline'));
    actions.querySelectorAll('button').forEach(b => b.disabled = state.busy);
    panel.append(text, actions);
    if(isBatch){
      const names=new Map(state.photos.map(p=>[p.id,p.stem]));
      const list=el('ol','edit-task-queue');list.setAttribute('aria-label','修图队列');
      const addRows=(ids,label,kind)=>{for(const id of ids){
        const item=el('li',`queue-${kind}`);
        item.append(el('span','queue-photo-name',names.get(id)||'照片不可用'),el('span','queue-photo-state',label));
        if(kind==='current')item.setAttribute('aria-current','step');
        list.append(item);
      }};
      addRows(done,'已收取成片','done');addRows([task.photo_id],currentStatus,'current');addRows(waiting,'等待修图','waiting');
      panel.prepend(el('h3','edit-task-queue-heading','队列 · '+progress),list);
    }
    node.append(summary,panel);
    function setExpanded(value,animate=true){
      const style=getComputedStyle(panel),start=panel.hidden?{opacity:0,transform:'translateY(12px) scale(.985)'}:{opacity:+style.opacity,transform:style.transform};
      expanded=value;panelAnimation?.cancel();summary.setAttribute('aria-expanded',String(value));
      summary.setAttribute('aria-label',(value?'收起修图详情':'展开修图详情')+' · '+currentName+(isBatch?' · '+progress:''));
      summaryAction.textContent=value?'收起':isBatch?'查看队列':'查看详情';
      panel.inert=!value;node.classList.toggle('expanded',value);
      if(value)panel.hidden=false;
      if(!animate||reducedMotion()){panel.hidden=!value;return}
      panelAnimation=panel.animate([start,value?{opacity:1,transform:'none'}:{opacity:0,transform:'translateY(8px) scale(.99)'}],{duration:value?260:180,easing:'cubic-bezier(.22,1,.36,1)'});
      const animation=panelAnimation;animation.finished.then(()=>{if(panelAnimation===animation)panel.hidden=!value}).catch(()=>{});
    }
    setExpanded(expanded,false);
    if(summaryHadFocus)summary.focus({preventScroll:true});
    if(queueAdvanced)animateArrival(summaryCopy,{id:'edit-queue-advanced',duration:150,y:3});
  }
  function update(task) {
    state.editTask = task;
    const next = JSON.stringify(task);
    if (next !== signature) { signature = next; renderStatus(); }
    schedule();
  }
  async function restore(task) {
    closeCompare();
    beginNavigation();
    revision++;
    const viewer = $('#viewer');
    if (viewer.open) {
      const closed = new Promise(resolve => viewer.addEventListener('close', resolve, {once:true}));
      viewer.close();
      await closed;
    }
    const context = task.return_context || {};
    state.libraryScope=context.libraryScope==='all'?'all':'activity';
    for (const key of ['view','activity','person','identityId','stage','browse','date','format','ratingFilter','stackMode','stackId']) {
      if (context[key] !== undefined) state[key] = context[key];
    }
    state.view = 'library'; state.stage = 'pending'; state.browse = 'photos';
    state.identityId=context.identityId&&state.identities.some(i=>i.id===context.identityId)?context.identityId:null;
    if(state.activity&&!state.activities.some(a=>a.id===state.activity))state.activity=null;
    if(state.identityId)state.person='all';
    state.onlySelected = false; state.current = null;
    state.selected.library.delete(task.photo_id);
    state.editTask = null; signature = ''; clearTimeout(timer);
    invalidateLibraryPreviews();
    await refresh({scroll: Math.max(0, Number(context.scroll_top) || 0)});
    renderStatus();
    toast('成片已收取，已回到选出原片');
  }
  async function poll() {
    if (!supported() || polling || disposed) return;
    if (state.busy) { schedule(); return; }
    polling = true;
    const ticket = revision, library = state.settings.library, previous = state.editTask;
    try {
      const task = state.settings.library_available ? await api('get_edit_task') : null;
      if (ticket !== revision || library !== state.settings.library || disposed) return;
      if (!task && previous) await restore(previous);
      else {
        update(task);
        if(previous&&task&&previous.id!==task.id){invalidateLibraryPreviews();await refresh()}
      }
    } finally { polling = false; schedule(); }
  }
  async function startPhotos(photos) {
    if (state.busy || !supported()) return;
    if (state.editTask) { toast('请先继续或结束当前修图任务'); return; }
    const context = captureContext();
    state.busy = true; render();
    revision++;
    try {
      const task = photos.length>1 ? await api('start_edit_queue',photos.map(p=>p.id),context) : await api('start_edit_task', photos[0].id, context);
      if (!task) return;
      state.editTask = task;
      if(task.queue?.total>1)expanded=true;
      photos.forEach(photo=>state.selected.library.delete(photo.id)); state.current = null;
      invalidateLibraryPreviews();
      await refresh();
      toast(task.error ? '修图任务已保留，可点继续修图重试' : '修图任务已就绪：完成修图后，将一张成片导出到指定目录');
      return task;
    } finally {
      state.busy = false; signature = ''; render(); renderStatus(); schedule();
    }
  }
  function selectedVisiblePhotos() {
    const selection = selected();
    return visible().filter(photo => selection.has(photo.id));
  }
  function inspectorTargets(photo) {
    if (state.view !== 'library' || !['all', 'pending'].includes(state.stage)) return [photo];
    const photos = selectedVisiblePhotos();
    return photos.length > 1 ? photos : [photo];
  }
  async function startForSelection() {
    const photos = selectedVisiblePhotos();
    if (photos.length && photos.every(photo => !photo.edited)) return startPhotos(photos);
  }
  async function continueEditing() {
    const result=await api('continue_edit_task');
    await poll();
    if(result&&Object.hasOwn(result,'opened')&&!result.opened)throw Error(result.task?.error||'Photoshop 尚未打开，请检查后重试');
    toast('Photoshop 已打开，可继续保存工程或导出成片');
  }
  function finish() {
    const task = state.editTask;
    const queue=(task?.queue?.total||1)>1;
    confirmAction(queue?'结束修图队列':'结束本次修图', queue?'停止当前修图及全部剩余队列；当前照片和已收取工程保留，尚未开始的原片不变。':'停止等待导出，照片和已收取工程仍保留在已修原片。', async () => {
      if (!task || state.editTask?.id !== task.id) throw new Error('修图任务已变化，请刷新后重试');
      revision++; clearTimeout(timer);
      await api('finish_edit_task');
      state.editTask = null; signature = '';
      await refresh(); renderStatus();
    });
  }
  function chooseCandidate() {
    const task = state.editTask;
    if (!task || task.state !== 'needs_confirmation') return;
    const m = modal('选择本次成片');
    const stem = state.photos.find(p=>p.id===task.photo_id)?.stem || '当前原片';
    m.content.append(el('p', '', `请选择属于「${stem}」的成片。收取后将继续修图流程，导出目录里的文件都会保留。`));
    for (const path of task.candidates) {
      const b = button('收取 ' + path.split(/[\\/]/).pop(), async () => {
        b.disabled = true;
        try {
          if (state.editTask?.id !== task.id) throw new Error('修图任务已变化，请重新选择成片');
          await api('confirm_edit_candidate', path, task.id);
          m.dialog.close(); await poll();
        } catch (e) { m.err.textContent = e.message; }
        finally { b.disabled = false; }
      }, 'outline wide edit-candidate');
      b.dataset.editCandidate = path; b.title = path; m.content.append(b);
    }
    if (window.pywebview?.api?.ignore_edit_candidates) {
      m.submit('都不收取，继续等待', async () => {
        await api('ignore_edit_candidates', task.id);
        await poll();
      }).className = 'outline';
    }
  }
  async function initialise() { if (supported()) await poll(); }
  async function syncLibrary() {
    const path = state.settings.library_available ? state.settings.library : null;
    if (path === libraryPath) return;
    libraryPath = path; revision++; signature = ''; clearTimeout(timer);
    state.editTask = null;
    if (path && supported()) {
      const ticket = revision;
      const task = await api('get_edit_task');
      if (ticket === revision) state.editTask = task;
    }
    schedule();
  }
  function dispose() { disposed = true; revision++; clearTimeout(timer); }
  window.addEventListener('pagehide', dispose, {once:true});
  return {initialise, syncLibrary, startForSelection, startPhotos, inspectorTargets,
    startFromInspector: photo => startPhotos(inspectorTargets(photo)),
    poll, restore, renderStatus, continueEditing, finish, dispose};
}
