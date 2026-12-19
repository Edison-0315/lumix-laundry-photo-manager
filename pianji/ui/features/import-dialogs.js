import { state, assets, visible, el, button, error, toast } from "../store.js";
import { api } from "../api.js";
import { modal, field, confirmAction } from "../core/modal.js";
import { animateArrival } from "../feedback-motion.js";

export async function importDialog(start, refresh, activityName = null, draft = {}) {
  if (!state.settings.library_available) {
    const { libraryDialog } = await import("../library-manager.js");
    if (!(await libraryDialog(refresh))) return;
  }
  const scan = state.scanId;
  const all = state.sourcePhotos.filter(p => state.selected.sd.has(p.id));
  const current = visible().filter(p => state.selected.sd.has(p.id));
  if (!all.length) return;
  const m = modal("导入所选照片"),
    labelActivity = el("label", "", "活动名称"),
    name = el("select");
  name.setAttribute("aria-label", "活动名称");
  const placeholder = el("option", "", "请选择活动");
  placeholder.value = "";
  placeholder.disabled = true;
  name.append(placeholder);
  state.activities.forEach((a) => {
    const o = el("option", "", a.name);
    o.value = a.name;
    name.append(o);
  });
  labelActivity.append(name);
  m.content.append(labelActivity);
  name.value =
    activityName ||
    state.activities.find((a) => a.id === state.activity)?.name ||
    state.activities[0]?.name ||
    "";
  m.content.append(
    button(
      "新建活动",
      () =>
        newActivityDialog(async (activity) => {
          await refresh();
          await importDialog(start, refresh, activity.name, {scope: scope.value, format: select.value});
        }),
      "outline",
    ),
    el(
      "p",
      "small muted",
      state.activities.length
        ? "选择要导入的活动，或新建一个活动。"
        : "还没有活动，请先点“新建活动”。",
    ),
  );
  const scope = el("select");
  if (all.length !== current.length) {
    const range = el("label", "", "导入范围");
    scope.setAttribute("aria-label", "导入范围");
    scope.append(new Option(`全部勾选 · ${all.length} 张`, "all"),
                 new Option(`仅当前可见 · ${current.length} 张`, "visible"));
    scope.options[1].disabled = !current.length;
    if (draft.scope === "visible" && current.length) scope.value = "visible";
    range.append(scope);
    m.content.append(range);
  }
  const selectedGroups = () => scope.value === "visible" ? current : all;
  const label = el("label", "", "导入格式"),
    select = el("select");
  for (const [value, text] of [
    ["both", "JPEG 和 RAW"],
    ["jpeg", "仅 JPEG"],
    ["raw", "仅 RAW"],
  ]) {
    const o = el("option", "", text);
    o.value = value;
    select.append(o);
  }
  label.append(select);
  m.content.append(label);
  select.value = draft.format || (state.format === "all" ? "both" : state.format);
  const summary = el("div", "notice");
  let eligible = [];
  summary.setAttribute("aria-live", "polite");
  const submit = m.submit("开始导入", () => {
    if (!name.value) throw new Error("请先选择或新建活动");
    if (scan !== state.scanId) throw new Error("来源已更换，请重新选择照片");
    return start(
      "import_selected",
      scan,
      eligible.map(p => p.id),
      name.value,
      select.value,
    );
  });
  const update = (event) => {
    const groups = selectedGroups();
    eligible = groups.filter(p => assets(p).some(a =>
      ["jpeg", "raw"].includes(a.kind) && (select.value === "both" || a.kind === select.value)));
    const files = eligible
        .flatMap(assets)
        .filter(
          (a) =>
            select.value === "both" ||
            a.kind === select.value ||
            (select.value === "raw" && a.kind === "xmp"),
        );
    const kept = all.length - eligible.length;
    summary.textContent = [
      `本次导入 ${eligible.length} 张，预计 ${files.length} 个文件。`,
      kept ? `另外 ${kept} 张保留勾选。` : "",
      groups.length !== eligible.length ? `${groups.length - eligible.length} 张缺少所选格式。` : "",
      name.value ? "目标文件夹 " + state.settings.library + "\\" + name.value : "请先选择或新建活动",
      "保留来源文件。自动匹配当前活动人物，多人归入合照，无法确定的保留在待分类。",
    ].filter(Boolean).join("\n");
    submit.disabled = !name.value || !eligible.length;
    if (event) animateArrival(summary, {id:"import-scope", y:2});
  };
  scope.onchange = update;
  name.onchange = update;
  select.onchange = update;
  update();
  m.content.append(summary);
}
export function newActivityDialog(done, initial = "") {
  const m = modal("新建活动"),
    name = field(m.content, "活动名称", initial);
  m.submit("创建活动", async () => {
    const activity = await api("create_activity", name.value.trim());
    await done(activity);
  });
  name.focus();
  name.select();
}
