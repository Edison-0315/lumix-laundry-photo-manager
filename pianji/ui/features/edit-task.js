import { state, $, el, button, visible, selected, toast, error } from '../store.js';
import { api } from '../api.js';
import { modal, confirmAction } from '../core/modal.js';
import { invalidateLibraryPreviews } from '../previews.js';
import { beginNavigation } from '../navigation.js';

/** One UI controller, sharing the existing application session. */
export function createEditTaskController({ refresh, render, closeCompare = () => {} }) {
  let timer = null, polling = false, disposed = false, revision = 0, signature = '', libraryPath;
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
      $('#gallery').before(node);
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
      ? '发现多张成片，请选择要收取的一张。'
      : failed
        ? '收取暂未完成，请检查导出目录后继续修图。'
        : '导出 JPEG、PNG 或 WebP 到指定目录，应用会自动收取。';
    const guide = el('ol', 'edit-task-guide');
    guide.append(
      guideStep('prepare', 1, '原片已整理', '已移到已修原片，并已在 Photoshop 中打开。', { done: true }),
      guideStep('edit', 2, '完成修图与工程保存', '可继续在 Photoshop 中调整；PSD、TIFF 和 XMP 会随本次任务收取。', { current: !choosing && !failed, done: choosing }),
      guideStep('export', 3, '导出一张成片', exportDetail, { current: choosing || failed }),
    );
    return guide;
  }
  function renderStatus() {
    const node = strip(), task = state.editTask;
    node.hidden = !task;
    if (!task) { node.replaceChildren(); return; }
    node.replaceChildren();
    const photo = state.photos.find(p => p.id === task.photo_id);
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
    actions.querySelectorAll('button').forEach(b => b.disabled = state.busy);
    node.append(text, actions);
  }
  function update(task) {
    state.editTask = task;
    const next = JSON.stringify(task);
    if (next !== signature) { signature = next; render(); renderStatus(); }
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
      else update(task);
    } finally { polling = false; schedule(); }
  }
  async function startAgain(photo) {
    if (state.busy || !supported()) return;
    if (state.editTask) { toast('请先继续或结束当前修图任务'); return; }
    const context = captureContext();
    state.busy = true; render();
    revision++;
    try {
      const task = await api('start_edit_task', photo.id, context);
      if (!task) return;
      state.editTask = task;
      state.selected.library.delete(photo.id); state.current = null;
      invalidateLibraryPreviews();
      await refresh();
      toast(task.error ? '修图任务已保留，可点继续修图重试' : '修图任务已就绪：完成修图后，将一张成片导出到指定目录');
    } finally {
      state.busy = false; signature = ''; render(); renderStatus(); schedule();
    }
  }
  async function startForSelection() {
    const photos = visible().filter(p => selected().has(p.id));
    if (photos.length === 1 && !photos[0].edited) return startAgain(photos[0]);
  }
  async function continueEditing() {
    await api('continue_edit_task');
    await poll();
    toast('Photoshop 已打开，可继续保存工程或导出成片');
  }
  function finish() {
    const task = state.editTask;
    confirmAction('结束本次修图', '停止等待导出，照片和已收取工程仍保留在已修原片。', async () => {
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
    m.content.append(el('p', '', '有多张导出图片，请明确选择与本次原片关联的一张。外部文件都会保留。'));
    for (const path of task.candidates) {
      const b = button('收取 ' + path.split(/[\\/]/).pop(), async () => {
        b.disabled = true;
        try {
          if (state.editTask?.id !== task.id) throw new Error('修图任务已变化，请重新选择成片');
          const result = await api('confirm_edit_candidate', path);
          m.dialog.close(); await restore({...task, ...result});
        } catch (e) { m.err.textContent = e.message; }
        finally { b.disabled = false; }
      }, 'outline wide edit-candidate');
      b.dataset.editCandidate = path; b.title = path; m.content.append(b);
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
  return {initialise, syncLibrary, startForSelection, startAgain, poll, restore, renderStatus, continueEditing, finish, dispose};
}
