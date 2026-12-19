/** Composition root: module wiring and initial application load only. */
import { ready, api } from "./api.js";
import { state, $, visible, error, toast } from "./store.js";
import { setupChrome } from "./chrome-motion.js";
import { leaveWorkspaceFolder } from "./workspace-motion.js";
import { createTaskController } from "./features/tasks.js";
import { createInspector } from "./features/inspector.js";
import { createSidebar } from "./features/sidebar.js";
import { setupWorkspace } from "./features/workspace.js";
import { createEditTaskController } from "./features/edit-task.js";
import { createCullingController } from "./features/culling.js";
import { setupCompare } from "./features/compare.js";
import { syncSelection, restoreGalleryScroll } from "./gallery.js";
import { onBeforeLibraryChange } from "./library-manager.js";
import { createIdentitiesController } from "./features/identities.js";
import { createAllPhotosController } from "./features/all-photos.js";
import { createSourcePicks } from "./features/source-picks.js";

setupChrome();
const picks = createSourcePicks({render:()=>render(),inspect:()=>renderInspector()});
const tasks = createTaskController({
  picks,
  refresh,
  renderInspector: () => renderInspector(),
  beforeSourceChange: () => culling.beforeSourceChange(),
});
const editTasks = createEditTaskController({refresh, render: () => render(), inspect:()=>renderInspector(), closeCompare: () => compare.close()});
const identities = createIdentitiesController({refresh, render: () => render()});
const allPhotos = createAllPhotosController({refresh,render:()=>render()});
const renderInspector = createInspector({ refresh, start: tasks.start, editTasks, compareVersions: (photo, opts) => compare.openVersions(photo, opts) });
const culling = createCullingController({refresh, render: () => render(), renderInspector});
onBeforeLibraryChange(culling.beforeLibraryChange);
const compare = setupCompare({rate:culling.rate, refresh, selectionChanged:()=>{syncSelection();renderInspector()},closed:()=>render()});
const sidebar = createSidebar({
  refresh,
  render: () => render(),
  start: tasks.start,
});
const render = setupWorkspace({ refresh, renderInspector, ...tasks, sidebar, editTasks, culling, compare, identities, allPhotos, picks });

let refreshRevision = 0;
async function refresh(options = null) {
  if(options?.navigationOnly){
    const draw=()=>{render();if(options.scroll!==undefined)restoreGalleryScroll(options.scroll)};
    return options.folderReturn?leaveWorkspaceFolder(options.folderReturn,draw):draw();
  }
  const ticket = ++refreshRevision, navigation = state.navigationRevision, view = state.view;
  let library = state.settings.library, activity = state.activity, identity = state.identityId;
  const libraryScope = state.libraryScope;
  let retryQueued=false;
  const isCurrent = () => {
    // Cached navigation must not discard a concurrent import/edit-task refresh.
    // Re-read in the latest scope; never publish the obsolete scope's results.
    if(ticket===refreshRevision&&library===state.settings.library&&navigation!==state.navigationRevision&&!retryQueued){
      retryQueued=true;queueMicrotask(()=>{if(ticket===refreshRevision&&library===state.settings.library)refresh().catch(error)});
    }
    return ticket === refreshRevision && navigation === state.navigationRevision &&
    library === state.settings.library && view === state.view &&
    activity === state.activity && identity === state.identityId && libraryScope === state.libraryScope;
  };
  const settings = await api("get_settings");
  if (!isCurrent()) return;
  state.settings = settings;
  library = settings.library;
  await editTasks.syncLibrary();
  if (!isCurrent()) return;
  if (state.settings.library_available) {
    const activities = await api("list_activities");
    if (!isCurrent()) return;
    await identities.sync(isCurrent);
    if (!isCurrent()) return;
    const identityMissing = identity && !state.identities.some(i => i.id === identity);
    const nextIdentity = identityMissing ? null : identity;
    const nextActivity = libraryScope === 'identities' ? null : libraryScope === 'all' ? (activities.some(a=>a.id===activity)?activity:null)
      : nextIdentity && activity === null ? null
      : activities.some(a => a.id === activity) ? activity : activities[0]?.id || null;
    const people = nextActivity
      ? await api("list_people", nextActivity)
      : [];
    if (!isCurrent()) return;
    const allPeople = libraryScope === 'all' ? await allPhotos.syncPeople(activities,true) : [];
    if (!isCurrent()) return;
    const photos = await api("list_photos", {});
    if (!isCurrent()) return;
    // Publish this scope's data together. No old request can normalize a newer
    // person, selection, activity or identity after an awaited bridge read.
    state.activities = activities;
    state.activity = activity = nextActivity;
    state.identityId = identity = nextIdentity;
    state.people = people;
    state.allPeople = allPeople;
    state.photos = photos;
    if (identityMissing) {
      state.person = 'all'; state.browse = libraryScope === 'all' ? 'photos' : 'folders';
      toast(libraryScope === 'all' ? '人物身份已不存在，已返回所有照片' : '人物身份已不存在，已返回活动');
    }
    if (
      state.person !== "all" &&
      !(libraryScope === 'all' ? allPeople : people).some((p) => p.id === state.person)
    ) {
      state.person = "all";
      state.stage = "all";
      state.browse = libraryScope === 'all' ? 'photos' : "folders";
    }
    const context =
      state.view === "library"
        ? visible()
        : state.photos.filter((p) => p.activity_id === state.activity);
    const valid = new Set(context.map((p) => p.id));
    for (const id of state.selected.library)
      if (!valid.has(id)) state.selected.library.delete(id);
  } else {
    await identities.sync(isCurrent);
    if (!isCurrent()) return;
    state.activities = [];
    state.people = [];
    state.allPeople = [];
    state.photos = [];
    state.identityId = identity = null;
  }
  await culling.sync();
  if (!isCurrent()) return;
  picks.refreshed();
  const draw = () => {
    if (!isCurrent()) return;
    render();
    editTasks.renderStatus();
    if (options?.scroll !== undefined) restoreGalleryScroll(options.scroll);
  };
  if (options?.folderReturn)
    return leaveWorkspaceFolder(options.folderReturn, draw);
  draw();
}
ready()
  .then(async () => {
    state.settings = await api("get_settings");
    state.photoSorts = {...state.settings.photo_sorts};
    state.thumbSize = state.settings.thumbnail_size || 240;
    $("#thumb-size").value = state.thumbSize;
    await refresh();
    await editTasks.initialise();
    if(state.settings.library_error&&!state.settings.library_available)$("#choose-library").click();
  })
  .catch(error);
