import { state, assets, el, button, error, toast } from '../store.js';
import { api } from '../api.js';
import { confirmAction } from '../core/modal.js';
import { invalidateLibraryPreviews } from '../previews.js';

function formatBytes(value) {
  if (value == null) return '';
  if (value < 1024) return `${value} B`;
  if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1048576).toFixed(1).replace(/\.0$/, '')} MB`;
}

function formatCreatedAt(value) {
  if (!value) return '';
  return String(value).replace('T', ' ').slice(0, 16);
}

// Current-photo controls only: selection and the edit queue are not read here.
export function createExportVersions(photo, { refresh, start, compareVersions } = {}) {
  const section = el('section', 'export-versions');
  const safe = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(error);
  const linked = assets(photo).filter(a => a.kind === 'export');
  const latest = linked.find(a => a.id === photo.latest_export_id) ||
    [...linked].sort((a, b) => (a.version || 0) - (b.version || 0)).at(-1);
  section.append(el('h3', '', '关联成片'), button('选择导出图片并关联', safe(() => start('choose_and_link_export', photo.id)), 'outline wide'));

  if (latest && compareVersions) {
    const bar = el('div', 'export-compare-bar');
    const vsOriginal = button('对比原片', () => compareVersions(photo, { mode: 'split', exportId: latest.id }), 'outline');
    vsOriginal.dataset.action = 'compare-original';
    bar.append(vsOriginal);
    if (linked.length >= 2) {
      const multi = button(`对比多版本 (${linked.length})`, () => compareVersions(photo, { mode: 'side', versionsOnly: true }), 'outline');
      multi.dataset.action = 'compare-versions';
      bar.append(multi);
    }
    section.append(bar);
  }

  function loadThumbMeta(asset, thumbBox, metaNode) {
    if (!window.pywebview?.api?.get_export_preview) return;
    api('get_export_preview', photo.id, asset.id, 'thumb').then(res => {
      if (!section.isConnected) return;
      if (res?.url) {
        const img = el('img');
        img.src = res.url;
        img.alt = asset.path.split(/[\\/]/).pop();
        img.loading = 'lazy';
        thumbBox.replaceChildren(img);
        thumbBox.classList.add('loaded');
      } else {
        thumbBox.replaceChildren(el('span', 'muted', '无图'));
      }
      const parts = [];
      const ts = res?.mtime || formatCreatedAt(asset.created_at);
      if (ts) parts.push(ts);
      if (res?.width && res?.height) parts.push(`${res.width}×${res.height}`);
      const sz = formatBytes(res?.bytes);
      if (sz) parts.push(sz);
      if (parts.length) metaNode.textContent = parts.join(' · ');
    }).catch(() => {
      if (section.isConnected) thumbBox.replaceChildren(el('span', 'muted', '无图'));
    });
  }

  function row(asset, detached = false) {
    const node = el('div', 'export-version');
    node.dataset.exportId = asset.id;

    const head = el('div', 'export-version-head');
    const thumbBox = el('button', 'export-thumb');
    thumbBox.type = 'button';
    thumbBox.setAttribute('aria-label', `预览或对比版本 ${asset.version || ''}`.trim());
    thumbBox.title = compareVersions && !detached ? '点击对比原片与此版本' : asset.path.split(/[\\/]/).pop();
    thumbBox.append(el('span', 'muted', '…'));
    if (compareVersions && !detached) {
      thumbBox.onclick = () => compareVersions(photo, { mode: 'split', exportId: asset.id });
    } else {
      thumbBox.disabled = true;
    }

    const info = el('div', 'export-version-info');
    info.append(el('div', 'export-name', asset.path.split(/[\\/]/).pop()));
    const labels = [asset.version ? `版本 ${asset.version}` : '保留版本'];
    if (!detached && asset.id === latest?.id) labels.push('最新成片');
    if (!detached && asset.id === photo.primary_export_id) labels.push('当前封面');
    info.append(el('div', 'small muted', labels.join(' · ')));

    const meta = el('div', 'export-meta small muted', formatCreatedAt(asset.created_at) || '');
    info.append(meta);
    head.append(thumbBox, info);
    node.append(head);

    loadThumbMeta(asset, thumbBox, meta);

    if (window.pywebview?.api?.set_export_note) {
      const noteRow = el('div', 'export-note-row');
      const input = el('input', 'export-note-input');
      input.type = 'text';
      input.maxLength = 120;
      input.value = asset.note || '';
      input.placeholder = '添加版本备注（如：暖色、改肤色）';
      input.setAttribute('aria-label', `版本 ${asset.version || ''} 备注`.trim());
      let savedValue = input.value;
      const saveNote = safe(async () => {
        const next = input.value.trim();
        if (next === savedValue) return;
        const result = await api('set_export_note', photo.id, asset.id, next);
        savedValue = result?.note ?? next;
        input.value = savedValue;
        asset.note = savedValue;
        toast(savedValue ? '已保存版本备注' : '已清除版本备注');
      });
      input.addEventListener('blur', saveNote);
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          input.blur();
        } else if (event.key === 'Escape') {
          input.value = savedValue;
          input.blur();
        }
      });
      noteRow.append(input);
      node.append(noteRow);
    }

    const actions = el('div', 'export-version-actions');
    if (detached) {
      actions.append(button('重新关联', safe(() => start('relink_export', photo.id, asset.id))));
      actions.append(button('移入回收站', () => confirmAction('保留版本移入回收站', '仅此保留版本移入当前照片库回收站，可恢复；原片和其他成片保留。', () => start('trash_detached_export', photo.id, asset.id)), 'danger'));
    } else {
      if (compareVersions) {
        actions.append(button('对比原片', () => compareVersions(photo, { mode: 'split', exportId: asset.id })));
      }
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
    const history = linked.filter(a => a.id !== latest.id).sort((a, b) => (b.version || 0) - (a.version || 0));
    if (history.length) folded('历史成片', 'export-history', history);
  } else section.append(el('p', 'small muted', '选一张修好后导出的图片，保留原片关联。'));
  const detached = photo.detached_exports || [];
  if (detached.length) folded('已取消关联', 'export-detached', detached, true);
  section.querySelectorAll('button').forEach(node => {
    if (!node.classList.contains('export-thumb') && !node.dataset.action) {
      node.dataset.mutation = 'true';
      node.disabled = state.busy;
    }
  });
  return section;
}
