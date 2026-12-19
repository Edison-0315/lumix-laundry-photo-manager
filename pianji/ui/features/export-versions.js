import { state, assets, el, button, error } from '../store.js';
import { api } from '../api.js';
import { confirmAction } from '../core/modal.js';
import { invalidateLibraryPreviews } from '../previews.js';

// Current-photo controls only: selection and the edit queue are not read here.
export function createExportVersions(photo, { refresh, start }) {
  const section = el('section', 'export-versions');
  const safe = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(error);
  const linked = assets(photo).filter(a => a.kind === 'export');
  const latest = linked.find(a => a.id === photo.latest_export_id) ||
    [...linked].sort((a,b) => (a.version || 0) - (b.version || 0)).at(-1);
  section.append(el('h3', '', '关联成片'), button('选择导出图片并关联', safe(() => start('choose_and_link_export', photo.id)), 'outline wide'));
  function row(asset, detached = false) {
    const node = el('div', 'export-version');
    node.dataset.exportId = asset.id;
    node.append(el('div', 'export-name', asset.path.split(/[\\/]/).pop()));
    const labels = [asset.version ? `版本 ${asset.version}` : '保留版本'];
    if (!detached && asset.id === latest?.id) labels.push('最新成片');
    if (!detached && asset.id === photo.primary_export_id) labels.push('当前封面');
    node.append(el('div', 'small muted', labels.join(' · ')));
    const actions = el('div', 'export-version-actions');
    if (detached) {
      actions.append(button('重新关联', safe(() => start('relink_export', photo.id, asset.id))));
      actions.append(button('移入回收站', () => confirmAction('保留版本移入回收站', '仅此保留版本移入当前照片库回收站，可恢复；原片和其他成片保留。', () => start('trash_detached_export', photo.id, asset.id)), 'danger'));
    } else {
      if (asset.id !== photo.primary_export_id) actions.append(button('设为封面', safe(async () => {
        await api('set_export_cover', photo.id, asset.id);
        invalidateLibraryPreviews();
        await refresh();
      })));
      actions.append(button('解除此版本关联', () => confirmAction('解除成片关联', '此版本移入照片库内的“取消关联保留”目录，原片和修图阶段保留，可稍后重新关联。', () => start('unlink_export', photo.id, asset.id))));
    }
    node.append(actions);
    return node;
  }
  function folded(label, className, items, detached = false) {
    const details = el('details', className);
    details.append(el('summary', 'small muted', `${label}（${items.length}）`));
    const content = el('div', 'export-version-list');
    items.forEach(a => content.append(row(a, detached)));
    details.append(content);
    section.append(details);
  }
  if (latest) {
    section.append(button('打开成片文件夹', safe(() => api('open_export_folder', photo.id)), 'wide'));
    const current = row(latest); current.classList.add('export-latest'); section.append(current);
    const history = linked.filter(a => a.id !== latest.id).sort((a,b) => (b.version || 0) - (a.version || 0));
    if (history.length) folded('历史成片', 'export-history', history);
  } else section.append(el('p', 'small muted', '选一张修好后导出的图片，保留原片关联。'));
  const detached = photo.detached_exports || [];
  if (detached.length) folded('已取消关联', 'export-detached', detached, true);
  section.querySelectorAll('button').forEach(node => {node.dataset.mutation = 'true'; node.disabled = state.busy;});
  return section;
}
