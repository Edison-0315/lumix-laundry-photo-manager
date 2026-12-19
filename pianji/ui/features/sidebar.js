import {
  state,
  $,
  el,
  button,
  toast,
  error,
  folderPaths,
  sourceDirs,
  resetLibrarySelection,
} from "../store.js";
import { remember, beginNavigation } from "../navigation.js";
import { icon } from "../icons.js";
import { choices, syncChoices } from "../choice-list.js";
import { commandMenu } from "../context-menu.js";
import { newActivityDialog } from "./import-dialogs.js";
import { managePeopleDialog, deletePeopleDialog } from "./people-dialogs.js";
import { deleteActivityDialog } from "./trash-dialogs.js";
import {syncSidebar} from '../sidebar-motion.js';
import {api} from '../api.js';

import {personCommands} from './delivery.js';
export function createSidebar({ refresh, render, start }) {
  const safe =
    (fn) =>
    (...args) =>
      Promise.resolve()
        .then(() => fn(...args))
        .catch(error);
  function sideButton(label, active, fn, count) {
    const b = button("", safe(fn), "side-item" + (active ? " active" : ""));
    b.append(icon("folder"), el("span", "side-label", label));
    if (count !== undefined) b.append(el("span", "count", String(count)));
    b.title = label;
    return b;
  }
  async function openActivity(id) {
    if(state.view==='library'&&state.libraryScope==='activity'&&!state.identityId&&state.activity===id&&state.person==='all'&&state.stage==='all'&&state.browse==='folders'){beginNavigation();return;}
    const navigation=beginNavigation(),library=state.settings.library;
    const people=state.activity===id?state.people:state.allPeople.filter(p=>p.activity_id===id);
    const nextPeople=people.length?people:await api('list_people',id);
    if(navigation!==state.navigationRevision||library!==state.settings.library)return;
    if (
      state.identityId || state.activity !== id ||
      state.view !== "library" ||
      state.person !== "all" ||
      state.stage !== "all" ||
      state.browse !== "folders"
    )
      remember();
    resetLibrarySelection();
    state.identityId=null;
    state.libraryScope='activity';
    state.activity = id;
    state.person = "all";
    state.stage = "all";
    state.browse = "folders";
    state.view = "library";
    state.people=nextPeople;
    render();
  }
  async function openPerson(id, returnFolder = null) {
    if(!returnFolder&&state.view==='library'&&state.libraryScope==='activity'&&!state.identityId&&state.person===id&&state.stage==='all'&&state.browse===(id==='all'?'folders':'photos')){beginNavigation();return;}
    const navigation=beginNavigation(),library=state.settings.library;
    let activity=state.activity,people=state.people;
    if(!activity){
      activity=state.activities[0]?.id||null;
      const cached=state.allPeople.filter(p=>p.activity_id===activity);
      people=cached.length?cached:activity?await api('list_people',activity):[];
      if(navigation!==state.navigationRevision||library!==state.settings.library)return;
    }
    const layout = id === "all" ? "folders" : "photos";
    if (
      state.libraryScope !== 'activity' || state.identityId || state.person !== id ||
      state.view !== "library" ||
      state.browse !== layout ||
      state.stage !== "all"
    )
      remember(returnFolder);
    resetLibrarySelection();
    state.identityId=null;
    state.libraryScope='activity';
    state.person = id;
    state.stage = "all";
    state.browse = layout;
    state.date = "all";
    state.view = "library";
    state.activity=activity;state.people=people;
    render();
  }
  function openLibraryFolder(folder, returnFolder = null) {
    if (folder.kind === "person") openPerson(folder.person, returnFolder);
  }
  function createActivity() {
    if (!state.settings.library_available) {
      toast("请先创建或打开照片库");
      return;
    }
    newActivityDialog(async (activity) => {
      await openActivity(activity.id);
      await refresh();
    });
  }
  function chooseFolder(path, returnFolder = null) {
    beginNavigation();
    if (state.sourceFolder !== path) remember(returnFolder);
    state.identityId=null;
    state.sourceFolder = path;
    state.stackId = null;
    state.date = "all";
    state.onlySelected = false;
    state.current = null;
    render();
  }
  let foldersSignature = "", activitiesSignature = "", peopleSignature = "";
  function renderFolders() {
    const show = state.view === "sd" && Boolean(state.scanId);
    $("#source-section").hidden = !show;
    $("#source-breadcrumbs").hidden = !show;
    if (!show) return;
    const rows = folderPaths(),
      container = $("#source-folders");
    const counts = new Map();
    for (const p of state.sourcePhotos) {
      for (const dir of sourceDirs(p)) {
        counts.set(dir, (counts.get(dir) || 0) + 1);
      }
    }
    const nextSig = `${state.scanId || ""}|${state.source?.path || ""}|${rows.join("\0")}`;
    if (nextSig !== foldersSignature || container.childElementCount !== rows.length + (rows.length > 1 ? 1 : 0)) {
      foldersSignature = nextSig;
      container.replaceChildren();
      for (const path of rows) {
        const b = sideButton(
          path || "来源根目录",
          state.sourceFolder === path,
          () => chooseFolder(path),
          counts.get(path) || 0,
        );
        b.dataset.sourcePath = path;
        b.setAttribute("aria-label", "文件夹 " + (path || "来源根目录"));
        b.title = path || state.source?.path || "";
        container.append(b);
      }
      if (rows.length > 1) {
        const allBtn = sideButton(
          "全部子文件夹",
          state.sourceFolder === "*",
          () => chooseFolder("*"),
          state.sourcePhotos.length,
        );
        allBtn.dataset.sourcePath = "*";
        container.append(allBtn);
      }
    } else {
      for (const b of container.children) {
        const path = b.dataset.sourcePath ?? "";
        b.classList.toggle("active", state.sourceFolder === path);
        const countNode = b.querySelector(".count");
        if (countNode) {
          const c = path === "*" ? state.sourcePhotos.length : (counts.get(path) || 0);
          const text = String(c);
          if (countNode.textContent !== text) countNode.textContent = text;
        }
      }
    }
    const crumb = $("#source-breadcrumbs");
    crumb.replaceChildren(button("来源根目录", () => chooseFolder("")));
    if (state.sourceFolder === "*")
      crumb.append(el("span", "", "/ 全部子文件夹"));
    else {
      let path = "";
      for (const part of state.sourceFolder.split("/").filter(Boolean)) {
        path = path ? path + "/" + part : part;
        const target = path;
        crumb.append(
          el("span", "muted", "/"),
          button(part, () => chooseFolder(target)),
        );
      }
    }
  }
  function sidebarMenu(e) {
    if(e.defaultPrevented)return;
    const node = e.target.closest("[data-person],[data-activity]"),
      personArea = e.target.closest("#people-section");
    if (!node && !personArea && !e.target.closest("#activities-section"))
      return;
    e.preventDefault();
    const scope = node?.dataset.selectScope,
      key = node?.dataset.selectKey;
    if (scope && !choices(scope).has(key)) {
      choices(scope).clear();
      choices(scope).add(key);
      syncChoices(scope);
    }
    if (node?.dataset.person || personArea) {
      const ids = scope
          ? [...choices(scope)].filter((id) =>
              state.people.some((p) => p.id === id),
            )
          : node?.dataset.person
            ? [node.dataset.person]
            : [],
        people = state.people.filter((p) => ids.includes(p.id));
      commandMenu(e.clientX, e.clientY, "人物分类", [
        ...personCommands(people,refresh),
        {
          name: "添加人物",
          fn: () => $("#new-person").click(),
          disabled: state.busy || !state.activity,
        },
        {
          name: "查看人物照片",
          fn: () => openPerson(ids[0]),
          disabled: ids.length !== 1,
        },
        {
          name: "重命名人物",
          fn: () => managePeopleDialog(start, ids[0]),
          disabled:
            state.busy || people.length !== 1 || Boolean(people[0]?.role),
        },
        {
          name: "删除人物分类…",
          fn: () => deletePeopleDialog(ids, start),
          disabled: state.busy || !people.length || people.some((p) => p.role),
          danger: true,
        },
      ]);
    } else
      commandMenu(e.clientX, e.clientY, "活动", [
        {
          name: "新建活动",
          fn: createActivity,
          disabled: state.busy || !state.settings.library_available,
        },
        {
          name: "打开活动",
          fn: () => openActivity(node.dataset.activity),
          disabled: !node,
        },
        {
          name: "删除活动…",
          fn: () => deleteActivityDialog(node.dataset.activity, start),
          disabled: state.busy || !node,
          danger: true,
        },
      ]);
  }
  document.addEventListener("contextmenu", sidebarMenu);
  document.addEventListener("keydown", (e) => {
    if(e.defaultPrevented)return;
    if (
      (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) &&
      e.target.closest("#people-section,#activities-section")
    ) {
      const r = e.target.getBoundingClientRect();
      sidebarMenu({
        target: e.target,
        clientX: r.left,
        clientY: r.bottom,
        preventDefault: () => e.preventDefault(),
      });
    }
  });
  function renderNavigation() {
    const isSD = state.view === "sd";
    const actContainer = $("#activities");
    const nextActSig = state.activities.map((a) => `${a.id}\0${a.name}`).join("\n");
    if (nextActSig !== activitiesSignature || actContainer.childElementCount !== state.activities.length) {
      activitiesSignature = nextActSig;
      actContainer.replaceChildren(
        ...state.activities.map((a) => {
          const b = sideButton(
            a.name,
            state.libraryScope !== 'all' && !state.identityId && a.id === state.activity,
            () => openActivity(a.id),
          );
          b.firstElementChild.replaceWith(icon("calendar"));
          b.dataset.activity = a.id;
          return b;
        }),
      );
    } else {
      for (const b of actContainer.children) {
        b.classList.toggle("active", state.libraryScope !== 'all' && !state.identityId && b.dataset.activity === state.activity);
      }
    }
    $("#people-all").classList.toggle("active", state.libraryScope === 'activity' && !state.identityId && state.person === "all");
    syncPeopleDisclosure();
    const personCounts = new Map();
    if (!isSD && state.libraryScope !== 'all' && state.activity && state.people.length) {
      for (const row of state.photos) {
        if (row.activity_id === state.activity) {
          personCounts.set(row.person_id, (personCounts.get(row.person_id) || 0) + 1);
        }
      }
    }
    const peopleContainer = $("#people");
    const nextPeopleSig = state.people.map((p) => `${p.id}\0${p.name}\0${p.role || ""}`).join("\n");
    if (nextPeopleSig !== peopleSignature || peopleContainer.childElementCount !== state.people.length) {
      peopleSignature = nextPeopleSig;
      peopleContainer.replaceChildren(
        ...state.people.map((p) => {
          const b = sideButton(
            p.name,
            state.libraryScope !== 'all' && !state.identityId && state.person === p.id,
            () => openPerson(p.id),
            personCounts.get(p.id) || 0,
          );
          b.firstElementChild.replaceWith(
            icon(
              p.role === "group"
                ? "users"
                : p.role === "unclassified"
                  ? "inbox"
                  : "person",
            ),
          );
          b.dataset.person = p.id;
          return b;
        }),
      );
    } else {
      for (const b of peopleContainer.children) {
        const pid = b.dataset.person;
        b.classList.toggle("active", state.libraryScope !== 'all' && !state.identityId && state.person === pid);
        if (!isSD && state.libraryScope !== 'all') {
          const countNode = b.querySelector(".count");
          if (countNode) {
            const text = String(personCounts.get(pid) || 0);
            if (countNode.textContent !== text) countNode.textContent = text;
          }
        }
      }
    }
    const crumbs = $("#library-breadcrumbs");
    crumbs.hidden = isSD;
    crumbs.replaceChildren(button("全部人物", () => openPerson("all")));
    if (state.person !== "all") {
      crumbs.append(
        el("span", "muted", "/"),
        button(
          state.people.find((p) => p.id === state.person)?.name || "人物",
          () => openPerson(state.person),
        ),
      );
      if (state.stage !== "all")
        crumbs.append(
          el("span", "muted", "/"),
          el(
            "span",
            "",
            { pending: "选出原片", edited: "已修原片", exports: "成片" }[
              state.stage
            ],
          ),
        );
    } else if (state.browse === "photos")
      crumbs.append(el("span", "small muted", "/ 平铺照片"));
    renderFolders();
  }
  $("#new-activity").onclick = safe(createActivity);
  $("#people-all").onclick = () => openPerson("all");
  function syncPeopleDisclosure(animate=false){
    const body=$('#people-body');
    body.classList.toggle('people-disclosure-motion',animate);
    body.hidden=state.peopleCollapsed;body.inert=state.peopleCollapsed;
    $('#people-collapse').setAttribute('aria-expanded',String(!state.peopleCollapsed));
  }
  $("#people-collapse").onclick = () => {
    state.peopleCollapsed = !state.peopleCollapsed;
    syncPeopleDisclosure(true);
    syncSidebar();
  };
  return { renderNavigation, chooseFolder, openLibraryFolder };
}
