import {
  state,
  $,
  selected,
  basePhotos,
  visible,
  el,
  button,
  resetLibrarySelection,
  libraryFolderMode,
  toast,
  error,
} from "../store.js";
import {
  renderGallery,
  syncSelection,
  setThumbnailSize,
  restoreGalleryScroll,
  onInspector,
  onFolder,
  onPicksChanged,
  setupViewer,
} from "../gallery.js";
import { setupSelection } from "../selection.js";
import { settingsDialog } from "./settings-dialog.js";
import { importDialog } from "./import-dialogs.js";
import {
  assignDialog,
  newPersonDialog,
  managePeopleDialog,
} from "./people-dialogs.js";
import { deleteDialog, trashDialog } from "./trash-dialogs.js";
import { confirmAction } from "../core/modal.js";
import { libraryDialog } from "../library-manager.js";
import { setupContextMenu } from "../context-menu.js";
import {
  choices,
  syncChoices,
  folderScope,
  selectableFolderKeys,
} from "../choice-list.js";
import { remember, goBack, beginNavigation, rememberTopScroll, recallTopScroll } from "../navigation.js";
import { decorateControls } from "../icons.js";
import { syncChrome } from "../chrome-motion.js";
import {prepareSidebarDetails} from '../sidebar-motion.js';
import {api} from '../api.js';
import {setupThumbnailWheel} from '../thumbnail-size.js';
import {setupPickTools} from './pick-tools.js';
import {openFaceReviewDialog} from './face-review.js';
import {
  enterWorkspaceFolder,
  stopWorkspaceTransition,
  folderIdentity,
} from "../workspace-motion.js";

export function setupWorkspace({
  refresh,
  renderInspector,
  start,
  scanSource,
  cancel,
  sidebar,
  editTasks,
  culling,
  compare,
  identities,
  allPhotos,
  picks,
}) {
  const begin = button('开始修图', () => editTasks.startForSelection().catch(error), 'primary');
  begin.id = 'start-edit'; begin.hidden = true;
  $('#library-actions').prepend(begin);
  const safe =
    (fn) =>
    (...args) =>
      Promise.resolve()
        .then(() => fn(...args))
        .catch(error);
  let lastTopView, lastDatesKey = '';
  const tools=setupPickTools({render,renderInspector,editTasks});
  onPicksChanged(()=>{tools.selection();picks.schedule()});
  function render() {
    prepareSidebarDetails();
    stopWorkspaceTransition();
    const isSD = state.view === "sd";
    tools.sync();
    document
      .querySelectorAll("[data-view]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.view === state.view && !(b.dataset.view === 'library' && state.libraryScope === 'all')),
      );
    $("#title").textContent = isSD
      ? "选片"
      : state.libraryScope === 'all' ? '所有照片'
      : state.libraryScope === 'identities' ? '跨活动人物'
      : state.identityId ? state.identities.find(i=>i.id===state.identityId)?.name || '人物身份'
      : state.activities.find((a) => a.id === state.activity)?.name || "照片库";
    $("#subtitle").textContent = isSD
      ? state.source?.path || "选择SD卡或照片文件夹，在这里查看和选片"
      : state.libraryScope === 'all' ? '当前照片库 · '+(state.sortOrder==='default'?'按拍摄日期从新到旧':$('#photo-sort').selectedOptions[0].textContent)
      : state.libraryScope === 'identities' ? '按人物集中查看不同活动的照片'
      : state.identityId ? '跨活动照片 · 保留原活动与目录' : "原片与成片关联管理 · 人物和修图阶段分别整理";
    $("#context").textContent = isSD
      ? "浏览来源 · 选择后导入"
      : "照片库 · " +
        (state.libraryScope === 'all' ? '所有照片' : state.libraryScope==='identities'?'跨活动人物':state.identityId ? state.identities.find(i=>i.id===state.identityId)?.name || '人物身份' : state.people.find((p) => p.id === state.person)?.name || "全部人物");
    $("#choose-source").hidden = !isSD;
    $("#classify").hidden = isSD;
    $("#classify").disabled = !state.activity || state.busy;
    const faceReviewBtn = $("#face-review");
    if (faceReviewBtn) {
      faceReviewBtn.hidden = isSD || !state.activity || !window.pywebview?.api?.list_face_review;
      faceReviewBtn.disabled = !state.activity || state.busy;
    }
    $("#source-read-label").hidden = !isSD;
    $("#toggle-browse").hidden = isSD || state.libraryScope === 'all' || state.libraryScope === 'identities' || Boolean(state.identityId) || state.person !== "all";
    $("#toggle-browse").textContent =
      state.browse === "folders" ? "平铺照片" : "人物文件夹";
    $("#stage-tabs").hidden = isSD;
    $("#people-section").hidden = isSD;
    $("#import").hidden = !isSD;
    $("#library-actions").hidden = isSD;
    $("#library-path").textContent =
      state.settings.library?.split(/[\\/]/).filter(Boolean).pop() ||
      "尚未选择照片库";
    $("#choose-library").textContent = "管理照片库";
    $("#format-filter").value = state.format;
    sidebar.renderNavigation();
    identities?.renderNavigation();
    allPhotos?.renderNavigation();
    document
      .querySelectorAll("[data-stage]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.stage === state.stage),
      );
    const dates = [
      ...new Set(
        basePhotos().map((p) => p.captured_at?.slice(0, 10) || "unknown"),
      ),
    ].sort();
    const date = $("#date-filter");
    const datesKey = dates.join("|");
    if (datesKey !== lastDatesKey) {
      lastDatesKey = datesKey;
      date.replaceChildren();
      for (const value of ["all", ...dates]) {
        const o = el(
          "option",
          "",
          value === "all"
            ? "所有日期"
            : value === "unknown"
              ? "拍摄日期未知"
              : value,
        );
        o.value = value;
        date.append(o);
      }
    }
    if (!dates.includes(state.date)) state.date = "all";
    date.value = state.date;
    $("#only-selected").checked = state.onlySelected;
    const rows = visible();
    if (!rows.some((p) => p.id === state.current))
      state.current = rows.find((p) => selected().has(p.id))?.id || null;
    const topView = isSD ? 'source' : state.libraryScope === 'all' ? 'all' : 'library';
    const frameBatched = topView !== lastTopView;
    lastTopView = topView;
    renderGallery({frameBatched});
    $("#compare-selected").onclick = () => compare.open(visible().filter(p=>selected().has(p.id)),{scanId:state.view==='sd'?state.scanId:null,initialId:state.current});
    renderInspector();
    editTasks.renderStatus();
    decorateControls();
    syncChrome();
    $("#library-path").title = state.settings.library || "";
  }
  document.querySelectorAll("[data-view]").forEach(
    (b) =>
      (b.onclick = safe(async() => {
        const leaveAll=b.dataset.view==='library'&&state.libraryScope==='all';
        if(state.view===b.dataset.view&&!leaveAll){beginNavigation();return;}
        const navigation=beginNavigation(),library=state.settings.library;
        const nextActivity=leaveAll||!state.activity?state.activities[0]?.id||null:state.activity;
        let people=state.people;
        if(b.dataset.view==='library'&&nextActivity&&(!people.length||people.some(p=>p.activity_id&&p.activity_id!==nextActivity))){
          people=state.allPeople.filter(p=>p.activity_id===nextActivity);
          if(!people.length)people=await api('list_people',nextActivity);
          if(navigation!==state.navigationRevision||library!==state.settings.library)return;
        }
        if (state.view !== b.dataset.view||leaveAll) { rememberTopScroll(); remember(); }
        if(leaveAll){resetLibrarySelection();state.libraryScope='activity';state.identityId=null;state.activity=state.activities[0]?.id||null;state.person='all';state.browse='folders';state.stage='all'}
        state.view = b.dataset.view;
        if(state.view==='sd')state.identityId=null;
        state.current = null;
        state.date = "all";
        state.onlySelected = false;
        if(state.view==='library'){state.people=people;if(!state.activity&&state.libraryScope!=='all'&&!state.identityId)state.activity=nextActivity}
        render();
        const savedScroll = recallTopScroll();
        if (savedScroll > 0) restoreGalleryScroll(savedScroll);
      })),
  );
  document.querySelectorAll("[data-stage]").forEach(
    (b) =>
      (b.onclick = () => {
        beginNavigation();
        if (state.stage !== b.dataset.stage || state.browse !== "photos")
          remember();
        resetLibrarySelection();
        state.stage = b.dataset.stage;
        state.browse = state.libraryScope==='identities'?'folders':"photos";
        state.date = "all";
        state.onlySelected = false;
        render();
      }),
  );
  $("#choose-source").onclick = safe(scanSource);
  $("#choose-library").onclick = safe(() => libraryDialog(refresh));
  $("#trash").onclick = safe(() => trashDialog(start));
  $("#settings").onclick = safe(() => settingsDialog(start));
  $("#import").onclick = safe(async () => {await culling.beforeSourceChange();return importDialog(start, refresh)});
  $("#toggle-browse").onclick = () => {
    beginNavigation();
    remember();
    resetLibrarySelection();
    state.browse = state.browse === "folders" ? "photos" : "folders";
    render();
  };
  $("#back").onclick = safe(() => goBack(refresh));
  $("#classify").onclick = safe(() =>
    confirmAction(
      "识别人脸",
      "在本机按当前活动分人物并记录每张脸。多人照片进入合照，不确定的保留待分类；人工归档和人脸纠正将保留。",
      () => start("classify_activity", state.activity),
    ),
  );
  if ($("#face-review")) {
    $("#face-review").onclick = safe(() => openFaceReviewDialog({ refresh, start }));
  }
  const actionIds = () =>
    libraryFolderMode()
      ? []
      : visible()
          .filter((p) => selected().has(p.id))
          .map((p) => p.id);
  $("#assign").onclick = () => assignDialog(actionIds(), start, refresh);
  $("#new-person").onclick = () =>
    newPersonDialog(async () => {
      await refresh();
      toast("人物已创建");
    });
  $("#manage-people").onclick = () => managePeopleDialog(start);
  $("#mark-edited").onclick = safe(() =>
    start("set_edited", actionIds(), true),
  );
  $("#mark-pending").onclick = safe(() => {
    const ids = actionIds();
    if (state.photos.some((p) => ids.includes(p.id) && p.primary_export_id))
      confirmAction(
        "恢复待修",
        "这些照片已有成片，恢复待修会移动原片并保留全部成片关联。",
        () => start("set_edited", ids, false),
      );
    else return start("set_edited", ids, false);
  });
  $("#mark-finished").onclick = safe(() =>
    start("set_finished", actionIds(), true),
  );
  $("#unmark-finished").onclick = () => {
    const ids = actionIds();
    confirmAction(
      "取消成片",
      "取消所选照片的全部成片关联，复制文件移入库内“取消关联保留”目录；原片与修图阶段保留。",
      () => start("set_finished", ids, false),
    );
  };
  $("#date-filter").onchange = (e) => {
    rememberTopScroll();
    beginNavigation();
    if (state.view === "library") resetLibrarySelection();
    state.date = e.target.value;
    renderGallery();
    renderInspector();
  };
  $("#only-selected").onchange = (e) => {
    rememberTopScroll();
    beginNavigation();
    state.onlySelected = e.target.checked;
    renderGallery();
  };
  $("#format-filter").onchange = (e) => {
    rememberTopScroll();
    beginNavigation();
    if (state.view === "library") resetLibrarySelection();
    state.format = e.target.value;
    renderGallery();
    renderInspector();
  };
  $("#select-all").onclick = () => {
    const folders = selectableFolderKeys(),
      rows = libraryFolderMode() ? [] : visible(),
      set = choices(folderScope());
    const all =
      folders.length + rows.length > 0 &&
      folders.every((key) => set.has(key)) &&
      rows.every((p) => selected().has(p.id));
    folders.forEach((key) => (all ? set.delete(key) : set.add(key)));
    rows.forEach((p) => (all ? selected().delete(p.id) : selected().add(p.id)));
    syncChoices(folderScope());
    if (state.onlySelected) renderGallery();
    else syncSelection();
    renderInspector();
  };
  $("#thumb-size").oninput = (e) => setThumbnailSize(e.target.value);
  setupThumbnailWheel();
  $("#thumb-smaller").onclick = () => setThumbnailSize(state.thumbSize - 40);
  $("#thumb-larger").onclick = () => setThumbnailSize(state.thumbSize + 40);
  $("#cancel-task").onclick = safe(cancel);
  setupSelection(renderInspector);
  setupViewer({rate:culling.rate,renderRating:culling.renderRating});
  onInspector(renderInspector);
  onFolder((folder, source) => {
    const identity = folderIdentity(source);
    return enterWorkspaceFolder(source, () =>
      folder.kind === 'identity' ? identities.openIdentity(folder.identity,identity) : folder.kind === "source"
        ? sidebar.chooseFolder(folder.path, identity)
        : sidebar.openLibraryFolder(folder, identity),
    ).catch(error);
  });
  setupContextMenu(
    {
      trash: () => deleteDialog(actionIds(), start),
      compareVersions: (photo, opts) => compare?.openVersions?.(photo, opts),
      ...tools.menu,
    },
    renderInspector,
  );
  return render;
}
