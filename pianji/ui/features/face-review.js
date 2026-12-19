import { state, el, button, toast, error } from '../store.js';
import { api } from '../api.js';
import { modal } from '../core/modal.js';
import { preview } from '../previews.js';

export async function openFaceReviewDialog({ refresh, start }) {
  if (!state.activity) {
    toast('请先在左侧选择一个活动');
    return;
  }
  const m = modal('人脸识别纠错');
  m.dialog.classList.add('face-review-dialog');
  const safe = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(error);
  const body = el('div', 'face-review-body');
  m.content.append(body);

  let checkedIds = new Set();

  async function renderList() {
    body.replaceChildren(el('p', 'muted small', '正在核对当前活动的人物与人脸记录…'));
    let data;
    try {
      data = await api('list_face_review', state.activity);
    } catch (err) {
      body.replaceChildren(el('p', 'warning small', err.message || '无法加载人脸纠错列表'));
      return;
    }
    if (!m.dialog.open) return;
    const items = data?.items || [];
    const people = data?.people || [];
    checkedIds = new Set([...checkedIds].filter(id => items.some(it => it.photo_id === id)));
    body.replaceChildren();

    const summary = el(
      'p',
      'small muted face-review-summary',
      items.length
        ? `当前活动共有 ${items.length} 张待核对照片（待分类、多人或置信度偏低）。仅匹配本活动人物，所有人工分类均会保留。`
        : '当前活动没有待核对的不确定照片。',
    );
    body.append(summary);

    if (!items.length) return;

    if (people.length) {
      const batchBar = el('div', 'face-review-batch');
      const selectAllLabel = el('label', 'check-label');
      const selectAll = el('input');
      selectAll.type = 'checkbox';
      selectAll.checked = checkedIds.size === items.length && items.length > 0;
      selectAllLabel.append(selectAll, '全选');

      const personSelect = el('select');
      personSelect.id = 'face-review-batch-person';
      personSelect.setAttribute('aria-label', '批量归入人物');
      for (const person of people) {
        const opt = el('option', '', person.name);
        opt.value = person.id;
        personSelect.append(opt);
      }

      const applyBatch = button('批量归入人物', safe(async () => {
        const ids = [...checkedIds];
        if (!ids.length) { toast('请先勾选需要归类的照片'); return; }
        const targetId = personSelect.value;
        await start('set_person', ids, targetId);
        checkedIds.clear();
        await refresh();
        await renderList();
      }), 'primary');
      applyBatch.id = 'face-review-batch-apply';
      applyBatch.disabled = checkedIds.size === 0 || state.busy;

      selectAll.onchange = () => {
        checkedIds.clear();
        if (selectAll.checked) items.forEach(it => checkedIds.add(it.photo_id));
        body.querySelectorAll('.face-review-check').forEach(cb => { cb.checked = selectAll.checked; });
        applyBatch.disabled = checkedIds.size === 0 || state.busy;
      };

      batchBar.append(selectAllLabel, personSelect, applyBatch);
      body.append(batchBar);
    }

    const list = el('div', 'face-review-list');
    for (const item of items) {
      const row = el('article', 'face-review-item');
      row.dataset.photoId = item.photo_id;

      const left = el('div', 'face-review-left');
      const cb = el('input', 'face-review-check');
      cb.type = 'checkbox';
      cb.checked = checkedIds.has(item.photo_id);
      cb.setAttribute('aria-label', `选择 ${item.stem}`);
      cb.onchange = () => {
        if (cb.checked) checkedIds.add(item.photo_id);
        else checkedIds.delete(item.photo_id);
        const btn = body.querySelector('#face-review-batch-apply');
        if (btn) btn.disabled = checkedIds.size === 0 || state.busy;
      };

      const thumbWrap = el('div', 'face-review-thumb');
      thumbWrap.append(el('span', 'muted small', '…'));
      const photoObj = state.photos.find(p => p.id === item.photo_id) || { id: item.photo_id, stem: item.stem };
      preview(photoObj, 'thumb', null, { preferCache: true }).then(res => {
        if (!row.isConnected) return;
        thumbWrap.replaceChildren();
        if (res?.url) {
          const img = el('img');
          img.src = res.url;
          img.alt = item.stem;
          thumbWrap.append(img);
        } else {
          thumbWrap.append(el('span', 'muted small', '无图'));
        }
        item.faces.forEach((face, idx) => {
          if (!face.box || face.box.length !== 4) return;
          const [bx, by, bw, bh] = face.box;
          const box = el('span', face.ignored ? 'face-review-box ignored' : 'face-review-box', String(idx + 1));
          box.style.left = `${bx * 100}%`;
          box.style.top = `${by * 100}%`;
          box.style.width = `${bw * 100}%`;
          box.style.height = `${bh * 100}%`;
          thumbWrap.append(box);
        });
      }).catch(() => {});

      left.append(cb, thumbWrap);

      const info = el('div', 'face-review-info');
      const titleLine = el('div', 'face-review-head');
      titleLine.append(
        el('strong', 'face-review-stem', item.stem),
        el('span', 'face-review-reason', `${item.person_name} · ${item.reason}`),
      );
      info.append(titleLine);

      const candRow = el('div', 'face-review-candidates');
      if (item.candidates.length) {
        for (const cand of item.candidates) {
          const b = button(`归为 ${cand.name} (${cand.score}%)`, safe(async () => {
            await start('set_person', [item.photo_id], cand.person_id);
            await refresh();
            await renderList();
          }), 'outline');
          b.dataset.candidatePerson = cand.person_id;
          candRow.append(b);
        }
      } else {
        candRow.append(el('span', 'small muted', '暂无高匹配人物候选，可在上方批量归入或补充参考照'));
      }
      info.append(candRow);

      if (item.faces.length) {
        const facesRow = el('div', 'face-review-faces');
        item.faces.forEach((face, idx) => {
          const pill = el('div', face.ignored ? 'face-pill ignored' : 'face-pill');
          pill.append(el('span', 'small', `人脸 ${idx + 1} (${Math.round((face.confidence || 0) * 100)}%)`));
          const toggleIgnore = button(
            face.ignored ? '恢复人脸' : '忽略路人',
            safe(async () => {
              const res = await api('ignore_background_face', item.photo_id, face.id, !face.ignored);
              toast(res.ignored ? '已忽略该背景路人脸（不删除照片）' : '已恢复该人脸');
              await refresh();
              await renderList();
            }),
            'outline',
          );
          toggleIgnore.dataset.faceId = face.id;
          pill.append(toggleIgnore);
          facesRow.append(pill);
        });
        info.append(facesRow);
      }

      if (people.length) {
        const refRow = el('div', 'face-review-ref');
        const defaultPersonId = (!item.person_role && people.some(p => p.id === item.person_id))
          ? item.person_id
          : (item.candidates[0]?.person_id || people[0].id);
        const refSelect = el('select');
        refSelect.setAttribute('aria-label', `为 ${item.stem} 选择参考人物`);
        for (const person of people) {
          const opt = el('option', '', person.name);
          opt.value = person.id;
          refSelect.append(opt);
        }
        refSelect.value = defaultPersonId;
        const refBtn = button('设为参考照', safe(async () => {
          const targetId = refSelect.value;
          const targetName = people.find(p => p.id === targetId)?.name || '人物';
          await api('add_person_reference', state.activity, targetId, item.photo_id);
          toast(`已将 ${item.stem} 补充为「${targetName}」的参考样本`);
          await renderList();
        }), 'outline');
        refBtn.dataset.action = 'add-reference';
        refRow.append(refSelect, refBtn);
        info.append(refRow);
      }

      row.append(left, info);
      list.append(row);
    }
    body.append(list);
  }

  await renderList();
}
