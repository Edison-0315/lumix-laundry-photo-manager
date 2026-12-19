import { el, button } from "../store.js";
import { modal } from "../core/modal.js";

export function resultDialog(snapshot, kind = "", retry = null) {
  const scanCancelled = kind === "scan" && snapshot.status === "cancelled";
  const m = modal(
    scanCancelled
      ? "读取已取消"
      : kind === "scan"
        ? "读取结果"
        : snapshot.status === "failed"
          ? "任务未完成"
          : snapshot.status === "cancelled"
            ? "任务已取消"
            : "部分文件需要处理",
  );
  const result = snapshot.result || {};
  const format = {both:"JPEG 和 RAW",jpeg:"JPEG",raw:"RAW"}[retry?.format];
  m.content.append(
    el(
      "p",
      "",
      retry
        ? `还有 ${retry.count} 张失败或尚未处理。重试时将导入「${retry.activity}」（${format}），已入库的照片会保留。`
        : kind === "import_selected" && result.source_outcomes
        ? "已复制的照片保留在活动中。未完成人物分类的照片可在照片库中重新识别。"
        : scanCancelled
        ? "已停止读取，保留此前的选片结果。"
        : kind === "scan"
          ? result.scan_id
            ? `已读取 ${result.photos.length} 张可用照片，下面的文件或文件夹未能读取；其他照片可继续选片。`
            : "未读取到可用照片，保留此前的选片结果。请查看具体错误路径。"
          : snapshot.status === "cancelled"
            ? "已经完整完成的照片保留，未完成的文件已尝试恢复；可重新执行。"
            : "已完成的照片保留，请检查下面的文件后重试。",
    ),
  );
  const list = el("div", "notice");
  list.style.maxHeight = "300px";
  list.style.overflow = "auto";
  for (const e of snapshot.errors || [])
    list.append(
      el(
        "p",
        "",
        (e.operation || "") +
          " " +
          (e.path || e.name || e.id || "") +
          (e.winerror ? ` · WinError ${e.winerror}` : "") +
          " " +
          (e.message || JSON.stringify(e)),
      ),
    );
  if (result.source_outcomes)
    list.prepend(el("p", "", `新增 ${result.imported?.length || 0} 张，补充 ${result.updated?.length || 0} 张，跳过 ${result.skipped || 0} 张。`));
  else if (!list.children.length)
    list.textContent = `完成 ${result.imported?.length ?? result.classified ?? snapshot.done ?? 0} 项。`;
  m.content.append(list);
  m.buttons.replaceChildren(
    button(retry ? "稍后处理" : "知道了", () => m.dialog.close(), retry ? "outline" : "primary"),
  );
  if (retry) m.submit(`重试 ${retry.count} 张`, retry.run);
}
