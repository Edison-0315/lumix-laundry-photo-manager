/** Slider state updates immediately; gallery layout commits at most once per frame. */
import { state, $, error } from './store.js';
import { api } from './api.js';
import { syncThumbnailControl } from './sidebar-motion.js';

let frame = 0, saveTimer = 0, cardChromeHeight = 98;

export function setCardChromeHeight(px) {
  if (Number.isFinite(px) && px >= 40 && px <= 220) cardChromeHeight = px;
}

export function estimateCardIntrinsicHeight(thumbSize = state.thumbSize, grid = $('#gallery')) {
  const avail = grid?.clientWidth ? Math.max(80, grid.clientWidth - 36) : thumbSize;
  const width = Math.min(thumbSize, avail);
  // contain-intrinsic-size specifies content-box height; subtract 14px vertical padding+border.
  return Math.round(Math.max(86, (width - 14) * 0.75 + cardChromeHeight - 14));
}

export function setThumbnailSize(value) {
  state.thumbSize = Math.max(80, Math.min(720, Number(value) || 240));
  $('#thumb-size').value = state.thumbSize;
  syncThumbnailControl(state.thumbSize);

  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    const grid = $('#gallery');
    grid.dispatchEvent(new Event('layoutchange'));
    grid.style.setProperty('--thumb-size', state.thumbSize + 'px');
    grid.style.setProperty('--card-intrinsic-height', estimateCardIntrinsicHeight(state.thumbSize, grid) + 'px');
  });

  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api('save_settings', {
    thumbnail_size: state.thumbSize,
  }).catch(error), 500);
}

/** Own Ctrl+wheel only inside the grid; native controls retain their wheel semantics. */
export function setupThumbnailWheel() {
  const grid = $('#gallery');
  if (grid.dataset.thumbnailWheel === 'ready') return;
  grid.dataset.thumbnailWheel = 'ready';
  grid.addEventListener('wheel', event => {
    if (!event.ctrlKey || event.defaultPrevented || $('#viewer')?.open ||
        event.target.closest('input,textarea,select,button,[contenteditable],dialog,[role="slider"],[role="spinbutton"],[role="combobox"]')) return;
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? grid.clientHeight : 1);
    if (!pixels) return;
    event.preventDefault();
    setThumbnailSize(state.thumbSize - pixels / 6);
  }, {passive: false});
}
