import { state, $, toast } from "../store.js";
import { api } from "../api.js";
import { syncSelection } from "../gallery.js";
import { invalidateLibraryPreviews } from "../previews.js";
import { clearChoices } from "../choice-list.js";
import { remember, clearHistory } from "../navigation.js";
import { resultDialog } from "./result-dialog.js";

export function createTaskController({ refresh, renderInspector, picks, beforeSourceChange = async () => {} }) {
  let taskId = null,
    proposedSource = null;
  async function start(name, ...args) {
    if (state.busy) throw new Error("请等待当前任务完成");
    const library = state.settings.library;
    state.busy = true;
    syncSelection();
    $("#inspector")
      .querySelectorAll("[data-mutation]")
      .forEach((b) => (b.disabled = true));
    try {
      const result = await api(name, ...args);
      if (!result) return;
      if (!result.task_id) return result;
      if ($("#modal").open) $("#modal").close();
      taskId = result.task_id;
      $("#taskbar").hidden = false;
      $("#cancel-task").disabled = false;
      $("#classify").disabled = true;
      while (taskId) {
        const snap = await api("get_task", taskId);
        $("#task-message").textContent = snap.message || "处理中";
        $("#task-progress").textContent = snap.total
          ? `${snap.done} / ${snap.total}`
          : "请稍候";
        const meter = $("#task-meter");
        if (snap.total) {
          meter.max = snap.total;
          meter.value = snap.done;
        } else meter.removeAttribute("value");
        if (
          ["succeeded", "partial", "failed", "cancelled"].includes(snap.status)
        ) {
          if (
            name === "scan" &&
            ["succeeded", "partial"].includes(snap.status) &&
            snap.result?.scan_id
          ) {
            clearHistory();
            state.source = proposedSource;
            state.sourceFolder = "";
            state.format = "all";
            state.scanId = snap.result.scan_id;
            state.sourcePhotos = snap.result.photos;
            state.selected.sd.clear();
            picks?.scanStarted(snap.result);
            state.current = null;
            clearChoices();
          }
          const importing = name === "import_selected";
          const sameSource = () => args[0] === state.scanId && library === state.settings.library;
          if (importing && snap.result?.activity_id && sameSource()) {
            remember();
            state.activity = snap.result.activity_id;
            state.identityId = null;
            state.libraryScope = 'activity';
            state.view = "library";
            state.person = "all";
            state.stage = "all";
            const outcomes = snap.result.source_outcomes;
            const complete = !outcomes && snap.status === "succeeded" && snap.result.skipped === 0;
            for (const id of args[1]) {
              if (complete || ["imported", "updated", "existing"].includes(outcomes?.[id]))
                state.selected.sd.delete(id);
            }
            await picks?.save();
          }
          if (
            ["set_person", "set_edited"].includes(name) &&
            snap.result?.operations?.length
          )
            state.lastOperation = {
              id: snap.result.operations.at(-1),
              photoId: snap.result.photo_ids?.at(-1),
            };
          else if (name !== "scan") state.lastOperation = null;
          if (name !== "scan") invalidateLibraryPreviews();
          taskId = null;
          await refresh();
          if (snap.status !== "succeeded") {
            let retry;
            if (importing && sameSource()) {
              const [scan, ids, activity, format] = args;
              const outcomes = snap.result?.source_outcomes;
              const notStarted = snap.status === "cancelled" && !snap.result?.activity_id;
              const remaining = ids.filter(id => notStarted || ["failed", "pending"].includes(outcomes?.[id]));
              if (remaining.length) retry = {
                count: remaining.length, activity, format,
                run: () => {
                  if (!sameSource()) throw new Error("来源或照片库已更换，请重新选择照片");
                  if (snap.result?.activity_id && !state.activities.some(a => a.id === snap.result.activity_id && a.name === activity))
                    throw new Error("活动已更改，请回到选片重新导入");
                  return start(name, scan, remaining, activity, format);
                },
              };
            }
            resultDialog(snap, name, retry);
          }
          else
            toast(
              name === "scan"
                ? `已读取 ${snap.result.photos.length} 张照片`
                : name === "import_selected"
                  ? `导入 ${snap.result.imported.length} 张，补充 ${snap.result.updated?.length || 0} 张，跳过 ${snap.result.skipped} 张`
                  : "操作已完成",
            );
          if(name==="scan"&&snap.result?.scan_id)picks?.offerResume(snap.result);
          return snap;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      taskId = null;
      state.busy = false;
      $("#taskbar").hidden = true;
      syncSelection();
      renderInspector();
      $("#classify").disabled = !state.activity;
    }
  }
  async function scanSource() {
    if (state.busy) return;
    await beforeSourceChange();
    await picks?.save();
    const result = await api("choose_source");
    if (!result) return;
    proposedSource = result;
    await start("scan", result.token, $("#source-read-format").value);
  }
  async function cancel() {
    if (taskId) {
      await api("cancel_task", taskId);
      $("#cancel-task").disabled = true;
      $("#task-message").textContent = "正在等待当前照片安全结束…";
    }
  }
  return { start, scanSource, cancel };
}
