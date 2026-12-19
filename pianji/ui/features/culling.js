import { state, $, el, button, visible, visibleStacks, selected, libraryFolderMode, error, toast } from '../store.js';
import { api } from '../api.js';
import { modal, field } from '../core/modal.js';
import { remember, beginNavigation } from '../navigation.js';
import { onCulling, renderGallery, restoreGalleryScroll } from '../gallery.js';
import {readAllPeople} from './all-photos.js';
import {attachToolGlass} from '../chrome-motion.js';
import {createAlbums} from './smart-albums.js';

const terminal = new Set(['succeeded', 'partial', 'failed', 'cancelled']);
const ratingValues = ['all', 'unrated', ...['exact', 'min'].flatMap(kind => [1,2,3,4,5].map(n => `${kind}:${n}`))];
const filterFields = ['libraryScope','activity','person','identityId','stage','date','format','ratingFilter','stackMode'];

/** Owns UI requests only; photos, selection and filters remain in the one shared state. */
export function createCullingController({ refresh, render, renderInspector }) {
  const syncAlbums=createAlbums(filterFields,loadFilter);
  let context = null, epoch = 0, disposed = false, syncTicket = 0, job = null, timer = null;
  const contexts = new Map();
  let batching = false, paintQueued = false, filterTicket = 0;
  const saveQueue = [];
  let activeSaves = 0;
  let libraryChanging = false;
  const supported = () => ['review_state','rate_photos','edit_stack','suggest_stacks','save_review_filters'].every(name => typeof window.pywebview?.api?.[name] === 'function');
  const key = () => state.view === 'sd' ? 'sd:' + (state.scanId || '') : 'library:' + (state.settings.library || '');
  const available = () => supported() && (state.view === 'sd' ? Boolean(state.scanId) : Boolean(state.settings.library_available));
  const rows = () => state.view === 'sd' ? state.sourcePhotos : state.photos;
  const active = ctx => !disposed && context === ctx && ctx.epoch === epoch && ctx.key === key();
  const safe = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(error);
  function getContext() {
    const next = key();
    if (context?.key !== next) {
      epoch++; syncTicket++; clearTimeout(timer); timer = null; job = null;
      context = contexts.get(next) || {key:next, scan:state.view === 'sd' ? state.scanId : null, edits:new Map(), clock:0, groupClock:0, stacks:[], errors:[], syncing:null};
      context.epoch = epoch; context.syncing = null;
      contexts.set(next, context); state.reviewStacks = context.stacks; state.stackId = null;
      state.qualityMap = new Map();
    }
    return context;
  }
  function applySnapshot(result, ctx, clock, ratings = true, groupClock = ctx.groupClock) {
    if (!active(ctx) || !result) return false;
    let changed = false;
    if (ratings) for (const p of rows()) {
      const edit = ctx.edits.get(p.id);
      const value = edit && (edit.version > clock || edit.promise || edit.error)
        ? edit.value : result.ratings?.[p.id] ?? 0;
      if ((p.rating || 0) !== value) changed = true;
      p.rating = value;
    }
    if (groupClock === ctx.groupClock) {
      const stacks = result.stacks || [];
      if (JSON.stringify(ctx.stacks) !== JSON.stringify(stacks)) changed = true;
      ctx.stacks = stacks; state.reviewStacks = ctx.stacks;
    }
    ctx.errors = result.errors || [];
    const previousStack = state.stackId;
    normaliseStack();
    return changed || previousStack !== state.stackId;
  }
  function normaliseStack() {
    if (state.stackId && !visibleStacks().some(g => g.id === state.stackId)) state.stackId = null;
  }
  function draw() {
    if (disposed) return;
    renderControls(); updateRatings();
    // Preview/compare own stable launch sequences until closing.
    if (!$('#viewer').open && !$('#compare')?.open) {
      const scroll = $('#gallery').scrollTop;
      renderGallery(); restoreGalleryScroll(scroll); renderInspector();
    }
  }
  async function sync() {
    if (!available() || disposed) { renderControls(); return; }
    const ctx = getContext();
    state.savedReviewFilters = state.settings.review_filters || [];
    if (ctx.syncing) return ctx.syncing;
    const clock = ctx.clock, groupClock = ctx.groupClock, ticket = ++syncTicket;
    ctx.syncing = (async () => {
      try {
        const result = await api('review_state', ctx.scan);
        if (!active(ctx) || ticket !== syncTicket) return;
        ctx.loadError = null;
        const changed = applySnapshot(result, ctx, clock, true, groupClock);
        if (result.restore_task_id) watch(result.restore_task_id, ctx, '恢复来源评分', clock, groupClock);
        return changed;
      } catch (e) { if (active(ctx)) ctx.loadError = e.message; }
      finally { ctx.syncing = null; if (active(ctx)) renderControls(); }
    })();
    return ctx.syncing;
  }
  function updateRatings(photoId = null) {
    const photos = new Map(rows().map(p => [p.id, p]));
    const selector = photoId === null ? '.photo-rating' : `.photo-rating[data-photo-id="${CSS.escape(photoId)}"]`;
    for (const node of document.querySelectorAll(selector)) {
      const p = photos.get(node.dataset.photoId); if (!p) continue;
      for (const star of node.querySelectorAll('[data-rating]')) {
        const on = Number(star.dataset.rating) === (p.rating || 0);
        star.setAttribute('aria-pressed', String(on));
        star.classList.toggle('filled', Number(star.dataset.rating) <= (p.rating || 0));
      }
      const edit = context?.edits.get(p.id), status = node.querySelector('.rating-state');
      if (status) { status.textContent = edit?.promise ? '保存中' : edit?.error ? '未保存' : ''; status.title = edit?.error || ''; }
    }
  }
  function withSaveSlot(run) {
    return new Promise((resolve, reject) => {
      saveQueue.push({run, resolve, reject}); pumpSaves();
    });
  }
  function pumpSaves() {
    while (activeSaves < 2 && saveQueue.length) {
      const request = saveQueue.shift(); activeSaves++;
      Promise.resolve().then(request.run).then(request.resolve, request.reject).finally(() => {
        activeSaves--; pumpSaves();
      });
    }
  }
  async function saveEntry(ctx, id, entry) {
    while (true) {
      let version = entry.version;
      try {
        await withSaveSlot(() => {
          version = entry.version;
          if (disposed || !ctx.scan && ctx.key !== 'library:' + state.settings.library)
            throw Error('照片库已切换，评分未保存；请返回原库重试');
          return api('rate_photos', [id], entry.value, ctx.scan);
        });
        if (version === entry.version) { entry.error = null; break; }
      } catch (e) {
        if (version !== entry.version) continue;
        entry.error = e.message; throw e;
      }
    }
    // A mutation snapshot contains unrelated, possibly older ratings. Never apply it.
  }
  function launchSave(ctx, id, entry) {
    entry.error = null;
    entry.promise = saveEntry(ctx, id, entry).finally(() => {
      entry.promise = null;
      if (active(ctx)) {
        updateRatings(id);
        if (!paintQueued) { paintQueued = true; queueMicrotask(() => {
          paintQueued = false; if (!active(ctx)) return;
          if (state.ratingFilter !== 'all' || state.stackMode === 'groups') draw();
          else renderControls();
        }); }
      }
    });
    return entry.promise;
  }
  async function rate(photoId, value) {
    if (!Number.isInteger(value) || value < 0 || value > 5) throw Error('评分须为 0–5');
    if (!available()) return;
    if (libraryChanging && state.view === 'library') throw Error('正在切换照片库，请等待评分保存与切换完成');
    const ctx = getContext(), photo = rows().find(p => p.id === photoId); if (!photo) return;
    let entry = ctx.edits.get(photoId);
    if (!entry) { entry = {}; ctx.edits.set(photoId, entry); }
    entry.value = value; entry.version = ++ctx.clock; entry.error = null;
    photo.rating = value;
    if (!entry.promise) launchSave(ctx, photoId, entry);
    if (!batching) { renderControls(); updateRatings(photoId); }
    await entry.promise;
    return photo;
  }
  function selectionRows() { return libraryFolderMode() ? [] : visible().filter(p => selected().has(p.id)); }
  async function rateSelection(value) {
    const photos = selectionRows();
    let requests;
    batching = true;
    try { requests = photos.map(p => rate(p.id, value)); }
    finally { batching = false; renderControls(); updateRatings(); }
    const results = await Promise.allSettled(requests);
    const failed = results.filter(r => r.status === 'rejected').length;
    if (failed) throw Error(`${failed} 张评分未保存，请重试`);
  }
  let ratingTemplate;
  function renderRating(photo) {
    if (!available()) return null;
    if(!ratingTemplate){
      ratingTemplate=el('div','photo-rating');
      for(let n=1;n<=5;n++){
        const b=el('button','rating-star');b.type='button';b.dataset.rating=n;b.title=`${n} 星（再次点击清除）`;b.setAttribute('aria-label',`${n} 星`);
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
        const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z');svg.append(path);b.append(svg);ratingTemplate.append(b);
      }
      ratingTemplate.append(el('span','rating-state'));
    }
    const box=ratingTemplate.cloneNode(true);box.dataset.photoId=photo.id;
    box.setAttribute('role', 'group'); box.setAttribute('aria-label', '照片评分：' + photo.stem);
    for (const b of box.querySelectorAll('button')) {const n=Number(b.dataset.rating);
      b.classList.toggle('filled', n <= (photo.rating || 0)); b.setAttribute('aria-pressed', String(n === (photo.rating || 0)));
    }
    box.addEventListener('click',e=>{const b=e.target.closest('[data-rating]');if(!b)return;e.stopPropagation();const n=Number(b.dataset.rating);safe(()=>rate(photo.id,(photo.rating||0)===n?0:n))()});
    box.addEventListener('dblclick', e => e.stopPropagation());
    return box;
  }
  function openStack(group) {
    beginNavigation();
    remember(); state.stackId = group.id; state.current = null; render();
  }
  async function editStack(action) {
    const ctx = getContext(), ids = selectionRows().map(p => p.id), group = state.stackId;
    if (state.busy) return;
    if (action === 'merge' && ids.length < 2) return;
    if (action !== 'merge' && !group) return;
    const groupClock = ++ctx.groupClock;
    const result = await api('edit_stack', action, action === 'dissolve' ? [] : ids, group, action === 'cover' ? ids[0] : null, ctx.scan);
    applySnapshot(result, ctx, ctx.clock, false, groupClock); draw();
  }
  function watch(id, ctx, label, clock = ctx.clock, groupClock = ctx.groupClock) {
    clearTimeout(timer); const tracked = {id, ctx, label, clock, done:0, total:0}; job = tracked;
    async function poll() {
      try {
        const snap = await api('get_task', id);
        if (!active(ctx) || job !== tracked) return;
        Object.assign(tracked, {label:snap.message || label, done:snap.done, total:snap.total});
        if (terminal.has(snap.status)) {
          job = null;
          if (snap.result?.scores) {
            for (const [pid, info] of Object.entries(snap.result.scores)) state.qualityMap.set(pid, info);
            const rec = (snap.result.recommended_ids || []).length;
            const blur = (snap.result.blurry_ids || []).length;
            if (snap.status === 'succeeded') toast(`清晰度分析完成（共 ${snap.result.total || 0} 张${rec ? ` · 组内推荐 ${rec} 张` : ''}${blur ? ` · 疑似模糊 ${blur} 张` : ''}）`);
          } else if (snap.result) applySnapshot(snap.result, ctx, clock, true, groupClock);
          if (snap.status === 'failed') ctx.loadError = snap.message || '候选组处理失败';
          draw(); return;
        }
        renderControls(); timer = setTimeout(poll, 250);
      } catch (e) { if (active(ctx) && job === tracked) { job = null; ctx.loadError = e.message; renderControls(); } }
    }
    poll(); renderControls();
  }
  async function suggest() {
    if (job || state.busy) return;
    const ctx = getContext(), result = await api('suggest_stacks', ctx.scan, ctx.scan ? null : state.activity);
    if (active(ctx)) watch(result.task_id, ctx, '建议候选组');
  }
  async function analyzeQuality() {
    if (job || state.busy || !window.pywebview?.api?.analyze_burst_quality) return;
    const ctx = getContext();
    const list = visible();
    if (!list.length) { toast('当前没有可分析的照片'); return; }
    const ids = list.map(p => p.id);
    const result = await api('analyze_burst_quality', ids, ctx.scan, ctx.stacks);
    if (active(ctx)) watch(result.task_id, ctx, '分析清晰度');
  }
  function stepStack(delta) {
    const groups = visibleStacks();
    if (!state.stackId || groups.length < 2) return;
    const idx = groups.findIndex(g => g.id === state.stackId);
    if (idx < 0) return;
    const next = groups[idx + delta];
    if (!next) return;
    beginNavigation();
    state.stackId = next.id;
    state.current = null;
    render();
  }
  async function retry() {
    const ctx = getContext();
    const requests = [...ctx.edits].filter(([,e]) => e.error && !e.promise).map(([id,e]) => launchSave(ctx,id,e));
    renderControls(); updateRatings();
    await Promise.allSettled(requests);
    draw();
  }
  /** Wait in the old scan. Errors keep that scan and its retryable records intact. */
  async function beforeSourceChange() {
    const ctx = contexts.get('sd:' + (state.scanId || ''));
    if (!ctx) return;
    await Promise.allSettled([...ctx.edits.values()].map(e => e.promise).filter(Boolean));
    const count = [...ctx.edits.values()].filter(e => e.error || e.promise).length;
    if (count) throw Error(`来源还有 ${count} 张评分未保存，请重试后再更换来源或导入`);
  }
  /** Drain against the old native library before a manager operation can replace it. */
  async function beforeLibraryChange() {
    if (libraryChanging) throw Error('照片库正在切换，请等待完成');
    libraryChanging = true;
    const release = () => { libraryChanging = false; renderControls(); };
    try {
      const ctx = contexts.get('library:' + (state.settings.library || ''));
      if (ctx) {
        await Promise.allSettled([...ctx.edits.values()].map(e => e.promise).filter(Boolean));
        const count = [...ctx.edits.values()].filter(e => e.error || e.promise).length;
        if (count) throw Error(`当前照片库还有 ${count} 张评分未保存，请重试后再切换或删除照片库`);
      }
      return release;
    } catch (e) { release(); throw e; }
  }
  async function loadFilter(filter) {
    const navigation = beginNavigation();
    remember();
    const library = state.settings.library, view = state.view, loadTicket = ++filterTicket;
    const missing = [];
    state.libraryScope=['all','identities'].includes(filter.libraryScope)?filter.libraryScope:'activity';
    if (filter.activity && !state.activities.some(a => a.id === filter.activity)) missing.push('活动');
    const identityValid=filter.identityId&&state.identities?.some(i=>i.id===filter.identityId);
    state.activity = (identityValid||state.libraryScope!=='activity')&&filter.activity===null ? null : filter.activity && !missing.length ? filter.activity : state.activity;
    if(state.libraryScope==='activity'&&!identityValid&&!state.activity)state.activity=state.activities[0]?.id||null;
    const targetActivity = state.activity;
    state.person = 'all'; state.stackId = null; state.onlySelected = false; state.current = null;
    for (const field of ['stage','date','format','ratingFilter','stackMode']) state[field] = filter[field] || ({stage:'all',date:'all',format:'all',ratingFilter:'all',stackMode:'flat'}[field]);
    if (state.view === 'library') {
      const people = state.activity ? await api('list_people', state.activity) : [];
      const allPeople=state.libraryScope==='all'?await readAllPeople(state.activities):[];
      if (library !== state.settings.library || view !== state.view || loadTicket !== filterTicket ||
          targetActivity !== state.activity || navigation !== state.navigationRevision) return;
      state.people = people;
      state.allPeople=allPeople;
      if (filter.person && filter.person !== 'all') {
        if ((state.libraryScope==='all'?allPeople:people).some(p => p.id === filter.person)) state.person = filter.person;
        else missing.push('人物');
      }
      state.browse = state.libraryScope==='identities'?'folders':'photos';
    }
    if (filter.identityId && !state.identities?.some(i => i.id === filter.identityId)) missing.push('人物身份');
    state.identityId = filter.identityId && !missing.includes('人物身份') ? filter.identityId : null;
    if(state.identityId)state.person='all';
    if (missing.length) toast('保存筛选中的' + missing.join('、') + '已不存在，已忽略');
    normaliseStack(); render();
  }
  function saveFilter() {
    const m = modal('保存当前筛选'), name = field(m.content, '筛选名称'); name.setAttribute('aria-label','筛选名称'); name.maxLength = 200;
    m.content.append(el('p','small muted','跨照片库保存通用筛选条件（评分、分组、格式等），临时选择和来源文件夹不会保存。若仅针对当前照片库的活动/人物，推荐使用左侧「智能相册」。'));
    m.submit('保存', async () => {
      if (!name.value.trim()) throw Error('请输入筛选名称');
      const item = {id:crypto.randomUUID(),name:name.value.trim()};
      for (const key of filterFields) if (state[key] !== undefined) item[key] = state[key];
      const saved = await api('save_review_filters', [...state.savedReviewFilters, item]);
      state.savedReviewFilters = saved; state.settings.review_filters = saved; renderControls();
    });
  }
  function manageFilters() {
    const m = modal('管理保存筛选');
    for (const filter of state.savedReviewFilters) {
      const row = el('div','saved-filter-row'); const name = field(row,'名称',filter.name); name.maxLength=200;
      row.append(button('重命名', safe(async () => { const next=state.savedReviewFilters.map(f=>f.id===filter.id?{...f,name:name.value.trim()}:f); state.savedReviewFilters=await api('save_review_filters',next);state.settings.review_filters=state.savedReviewFilters;renderControls();m.dialog.close(); }), 'outline'));
      row.append(button('删除',safe(async()=>{state.savedReviewFilters=await api('save_review_filters',state.savedReviewFilters.filter(f=>f.id!==filter.id));state.settings.review_filters=state.savedReviewFilters;renderControls();m.dialog.close();}),'outline')); m.content.append(row);
    }
    if (!state.savedReviewFilters.length) m.content.append(el('p','muted','还没有保存的筛选'));
  }
  function selectControl(id, title, options, change) {
    const label = el('label','', title), select = el('select'); select.id = id; select.setAttribute('aria-label',title);
    for (const [value,text] of options) {const o=el('option','',text);o.value=value;select.append(o)}
    select.onchange = change; label.append(select); return label;
  }
  function mount() {
    if ($('#culling-controls')) return;
    const filters = el('div','culling-filters'); filters.id='culling-controls';
    filters.append(selectControl('rating-filter','评分',ratingValues.map(value=>[value,value==='all'?'所有评分':value==='unrated'?'未评分':value.startsWith('exact')?`恰好 ${value.slice(-1)} 星`:`至少 ${value.slice(-1)} 星`]),e=>{beginNavigation();state.ratingFilter=e.target.value;state.stackId=null;render()}),
      selectControl('stack-mode','浏览',[['flat','平铺照片'],['groups','折叠候选组']],e=>{beginNavigation();remember();state.stackMode=e.target.value;state.stackId=null;render()}));
    $('#select-all').before(filters);
    const bar=el('section','culling-actions');bar.id='culling-actions';bar.setAttribute('aria-label','选片工具');
    const add=(id,text,fn)=>{const b=button(text,safe(fn),'outline');b.id=id;bar.append(b);return b};
    add('compare-selected','比较所选',()=>{});
    const suggestButton=add('suggest-stacks','建议候选组',suggest);
    suggestButton.title='把相似连拍建议分为候选组，方便比较与评分；不会自动选中、移动或删除照片。可在“折叠候选组”中查看和调整。';
    const qualityButton=add('analyze-quality','分析清晰度',analyzeQuality);
    qualityButton.title='本地离线评估当前照片的眼部/主体清晰度，并标出候选组推荐与疑似模糊项；不会自动删除或淘汰照片。';
    add('cancel-review-task','取消',()=>job&&api('cancel_task',job.id));
    bar.append(selectControl('batch-rating','所选评分',[['','批量评分'],...Array.from({length:6},(_,n)=>[String(n),n?n+' 星':'清除评分'])],e=>{const value=e.target.value;e.target.value='';if(value!=='')safe(()=>rateSelection(Number(value)))()}));
    add('merge-stack','合并为组',()=>editStack('merge'));add('stack-prev','上一组',()=>stepStack(-1));add('stack-next','下一组',()=>stepStack(1));add('remove-stack','移出所选',()=>editStack('remove'));add('cover-stack','设为封面',()=>editStack('cover'));add('dissolve-stack','解散候选组',()=>editStack('dissolve'));
    bar.append(selectControl('saved-review-filters','保存筛选',[['','加载筛选']],e=>{const filter=state.savedReviewFilters.find(f=>f.id===e.target.value);e.target.value='';if(filter)safe(()=>loadFilter(filter))()}));
    const saveFilterBtn=add('save-review-filter','保存筛选',saveFilter);
    saveFilterBtn.title='保存跨照片库通用的筛选条件；仅针对当前库请使用左侧「智能相册」';
    add('manage-review-filters','管理筛选',manageFilters);
    const status=el('span','small muted');status.id='review-status';status.setAttribute('role','status');bar.append(status);
    add('review-retry','重试保存',retry);attachToolGlass(bar);$('#gallery').before(bar);
  }
  let savedFiltersSignature = null;
  function renderControls() {
    mount(); const show=available();$('#culling-controls').hidden=!show;$('#culling-actions').hidden=!show;
    syncAlbums();
    if (!show) return;
    const old=context,ctx=getContext();
    // Navigation has already drawn the cached source/library. An unchanged
    // review acknowledgement must not replace those cards during its transition.
    if(old!==ctx) sync().then(changed=>{if(changed&&active(ctx))draw()});
    normaliseStack();
    $('#rating-filter').value=state.ratingFilter;$('#stack-mode').value=state.stackMode;
    const count=selectionRows().length;
    $('#compare-selected').disabled=count<2||state.busy;$('#compare-selected').textContent=`比较所选${count?' ('+count+')':''}`;
    $('#batch-rating').disabled=!count||state.busy||libraryChanging;$('#batch-rating').title=`只作用于当前可见的 ${count} 张已选照片`;
    $('#merge-stack').hidden=count<2;$('#merge-stack').disabled=state.busy;
    for(const id of ['remove-stack','cover-stack','dissolve-stack'])$('#'+id).hidden=!state.stackId;
    const stacksNow=state.stackId?visibleStacks():[];
    const stackIdx=state.stackId?stacksNow.findIndex(g=>g.id===state.stackId):-1;
    $('#stack-prev').hidden=!state.stackId||stacksNow.length<2;
    $('#stack-next').hidden=!state.stackId||stacksNow.length<2;
    $('#stack-prev').disabled=stackIdx<=0||state.busy;
    $('#stack-next').disabled=stackIdx<0||stackIdx>=stacksNow.length-1||state.busy;
    $('#remove-stack').disabled=!count||state.busy;$('#cover-stack').disabled=count!==1||state.busy;$('#dissolve-stack').disabled=state.busy;
    $('#suggest-stacks').disabled=Boolean(job)||state.busy||libraryFolderMode();
    $('#analyze-quality').hidden=!window.pywebview?.api?.analyze_burst_quality;
    $('#analyze-quality').disabled=Boolean(job)||state.busy||libraryFolderMode();
    $('#cancel-review-task').hidden=!job;
    const pending=[...ctx.edits.values()].filter(e=>e.promise).length,failed=[...ctx.edits.values()].filter(e=>e.error&&!e.promise).length;
    $('#review-status').textContent=[pending?`保存中 · ${pending} 张未保存`:failed?`${failed} 张评分未保存`:ctx.edits.size?'评分已保存':'',job?`${job.label}${job.total?' '+job.done+'/'+job.total:''}`:'',ctx.loadError||'',ctx.errors.length?`${ctx.errors.length} 项读取错误：${ctx.errors.map(e=>[e.path,e.message].filter(Boolean).join('：')).join('；')}`:''].filter(Boolean).join(' · ');
    $('#review-status').title=[...ctx.edits.values()].filter(e=>e.error).map(e=>e.error).join('；');$('#review-retry').hidden=!failed;
    const nextSavedSig = state.savedReviewFilters.map(f => `${f.id}:${f.name}`).join('\0');
    const saved = $('#saved-review-filters');
    if (nextSavedSig !== savedFiltersSignature) {
      savedFiltersSignature = nextSavedSig;
      saved.replaceChildren();
      for (const f of [{id:'',name:'加载筛选'},...state.savedReviewFilters]) {
        const o = el('option','',f.name); o.value = f.id; saved.append(o);
      }
    }
    saved.value = '';
  }
  const unsavedCount=()=>[...contexts.values()].reduce((n,c)=>n+[...c.edits.values()].filter(x=>x.promise||x.error).length,0);
  // Native close reads this synchronously from a worker, never from its UI closing callback.
  window.__pianjiUnsavedRatings=unsavedCount;
  const beforeUnload=e=>{const count=unsavedCount();if(count){e.preventDefault();e.returnValue=`还有 ${count} 张评分未保存`;}};
  window.addEventListener('beforeunload',beforeUnload);
  onCulling({renderRating,selectionChanged:renderControls,openStack});
  return {sync,renderControls,rate,rateSelection,renderRating,beforeSourceChange,beforeLibraryChange,dispose(){disposed=true;epoch++;clearTimeout(timer);window.removeEventListener('beforeunload',beforeUnload);if(window.__pianjiUnsavedRatings===unsavedCount)delete window.__pianjiUnsavedRatings;onCulling({});}};
}
