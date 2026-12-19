import {
  state,
  $,
  visible,
  selected,
  current,
  assets,
  el,
  button,
  toast,
  error,
} from "../store.js";
import { api } from "../api.js";
import { preview, invalidateLibraryPreviews } from "../previews.js";
import { openViewer, updatePhotoThumbnail } from "../gallery.js";
import { setSidebarScene } from "../sidebar-motion.js";
import { confirmAction } from "../core/modal.js";
import { photoIdentitiesSection } from './identities.js';
import {feedbackChange} from '../feedback-motion.js';
import {createExportVersions} from './export-versions.js';
import {fileStatus} from './queue-controls.js';

export function createInspector({ refresh, start, editTasks, compareVersions } = {}) {
  let inspectorRevision = 0;
  const safe =
    (fn) =>
    (...args) =>
      Promise.resolve()
        .then(() => fn(...args))
        .catch(error);
  async function renderInspector() {
    const box = $("#inspector"),
      p = current(),
      rev = ++inspectorRevision;
    box.replaceChildren();
    if (!p) $("#ambient-photo").style.backgroundImage = "none";
    if (!p) {
      const first = visible()[0];
      if (first)
        preview(
          first,
          state.view === "library" && state.stage === "exports"
            ? "export-thumb"
            : "thumb",
          state.view === "sd" ? state.scanId : null,
          { preferCache: true },
        )
          .then((result) => {
            if (rev === inspectorRevision)
              setSidebarScene(
                result.url?.startsWith("data:image/") ? result.url : null,
              );
          })
          .catch(() => {
            if (rev === inspectorRevision) setSidebarScene(null);
          });
      else setSidebarScene(null);
      const empty = el("div", "empty");
      empty.append(
        el("span", "", "选择一张照片"),
        el("small", "", "单击选择 · 双击查看大图\n拖动可批量选择"),
      );
      box.append(empty);
      feedbackChange(box,'empty',{axis:'x'});
      return;
    }
    const thumb = el("div", "large-thumb"),
      badge = el(
        "span",
        "format-chip",
        [
          ...new Set(
            assets(p)
              .filter((a) => a.kind === "jpeg" || a.kind === "raw")
              .map((a) => (a.kind === "raw" ? "RAW" : "JPG")),
          ),
        ].join(" + "),
      );
    badge.setAttribute("aria-label", "文件格式 " + badge.textContent);
    const showThumb = (im) => thumb.replaceChildren(im, badge);
    showThumb(el("span", "muted small", "正在读取…"));
    thumb.onclick = () => openViewer(p.id, thumb);
    box.append(thumb, el("div", "file-title", p.stem));
    const dl = el("dl");
    const add = (k, v) => dl.append(el("dt", "", k), el("dd", "", v));
    const fields = new Map();
    for (const label of [
      "文件大小",
      "拍摄日期",
      "相机型号",
      "镜头焦段",
      "镜头型号",
      "相机参数",
    ]) {
      add(label, "读取中…");
      fields.set(label, dl.lastElementChild);
    }
    const fillDetails = (details) => {
      if(state.view==='library'&&details.tracked?.length){
        const tracked=state.editTask?.photo_id===p.id?state.editTask.tracked:null;
        dl.after(fileStatus(tracked||details.tracked));
      }
      const size = (value) =>
        value == null
          ? "不可用"
          : value < 1024
            ? value + " B"
            : value < 1048576
              ? (value / 1024).toFixed(1) + " KB"
              : (value / 1048576).toFixed(1).replace(/\.0$/, "") + " MB";
      const files = (details.files || []).map(
        (f) =>
          (({ jpeg: "JPG", raw: "RAW", export: "成片", xmp: "XMP" })[f.kind] ||
            f.name) +
          " " +
          size(f.bytes),
      );
      fields.get("文件大小").textContent =
        (details.total_bytes != null
          ? size(details.total_bytes) + (files.length > 1 ? "（合计）" : "")
          : "未完整读取") + (files.length > 1 ? "\n" + files.join("\n") : "");
      fields.get("拍摄日期").textContent =
        details.captured_at || p.captured_at?.replace("T", " ") || "未记录";
      fields.get("相机型号").textContent = details.camera || "未记录";
      fields.get("镜头焦段").textContent = details.focal_length || "未记录";
      fields.get("镜头型号").textContent = details.lens || "未记录";
      fields.get("相机参数").textContent =
        [
          details.aperture,
          details.shutter,
          details.iso ? "ISO " + details.iso : null,
          details.exposure_bias,
        ]
          .filter(Boolean)
          .join(" · ") || "未记录";
    };
    api("get_photo_details", p.id, state.view === "sd" ? state.scanId : null)
      .then((details) => {
        if (rev === inspectorRevision) fillDetails(details);
      })
      .catch(() => {
        if (rev === inspectorRevision) fillDetails({});
      });
    if (state.view === "library") {
      add('来源活动',state.activities.find(a=>a.id===p.activity_id)?.name||'活动');
      add(
        "人物",
        state.people.find((person) => person.id === p.person_id)?.name ||
          "待分类",
      );
      add("修图阶段", p.edited ? "已修原片" : "选出原片");
      if (p.edited) {
        const kinds = new Set(assets(p).map(a => a.kind));
        const count = assets(p).filter(a => a.kind === 'export').length;
        add('修图状态', [count ? '已完成成片' : '待收取成片', kinds.has('xmp') ? '有 XMP' : '', kinds.has('work') ? '有工程' : '', count > 1 ? count + ' 个成片版本' : ''].filter(Boolean).join(' · '));
      }
      if (p.opened_at)
        add("PS请求", p.opened_at.slice(0, 16).replace("T", " "));
    }
    box.append(dl);
    if(state.view==='library'){
      const identities=photoIdentitiesSection(p,refresh);if(identities)box.append(identities);
    }
    if (p.error || p.missing)
      box.append(
        el(
          "p",
          "warning small",
          p.missing ? "部分文件缺失，请定位原文件后恢复。" : p.error,
        ),
      );
    if (state.view === "library") {
      if (editTasks && window.pywebview?.api?.get_edit_task) {
        const active = state.editTask?.photo_id === p.id;
        const count = active ? 1 : editTasks.inspectorTargets(p).length;
        const repairLabel = active ? '继续修图' : count > 1 ? `按队列修图 (${count})` : p.edited ? '再次修图' : '开始修图';
        const repair = button(repairLabel, safe(() => active ? editTasks.continueEditing() : editTasks.startFromInspector(p)), 'primary wide');
        repair.disabled = state.busy || Boolean(state.editTask && !active) || p.missing;
        const task=state.editTask;
        box.append(el('h3', '', '修图与收取'));
        if(task?.queue&&window.pywebview?.api?.add_edit_photos){
          const targets=selected().has(p.id)?visible().filter(row=>selected().has(row.id)):[p];
          const known=new Set([task.photo_id,...task.queue.remaining_ids,...task.queue.completed_ids]);
          const fresh=targets.filter(row=>!known.has(row.id));
          if(active&&!task.paused)box.append(repair);
          if(fresh.length){
            const group=el('div','queue-insert');
            for(const [label,position] of [['下一张修','next'],['追加到队尾','tail']]){
              const insert=button(label,safe(()=>editTasks.addPhotos(fresh,position,task)),'outline');
              insert.disabled=state.busy;
              group.append(insert);
            }
            box.append(el('p','small muted',`可加入 ${fresh.length} 张 · 已排队的照片自动略过`),group);
          }else{
            const pos=task.queue.remaining_ids.indexOf(p.id);
            const hint=active?(task.paused?'队列已暂停，可在底部恢复。':'当前正在修图'):pos>=0?`等待修图 · 第 ${pos+1} 张`:'本轮已完成';
            box.append(el('p','small muted',hint));
          }
        }else box.append(repair, el('p', 'small muted', '开始后归入已修原片，导出至指定目录后自动收取。'));
        if(window.pywebview?.api?.get_edit_export_directory){
          const folder=el('p','small muted','正在读取活动导出目录…');box.append(folder);
          const showFolder=result=>{if(rev===inspectorRevision){folder.textContent=result?.path?`活动导出目录：${result.path}${result.valid===false?'（不可用，请更换）':''}`:'首次修图时选择导出目录，此活动后续自动沿用。';folder.title=result?.path||''}};
          api('get_edit_export_directory',p.activity_id).then(showFolder).catch(()=>{if(rev===inspectorRevision)folder.textContent='活动导出目录暂不可用，请重新选择。'});
          const change=button('更换活动导出目录',safe(async()=>{const result=await api('choose_edit_export_directory',p.activity_id);if(rev===inspectorRevision&&result)showFolder(result);if(result&&state.editTask)await editTasks.poll()}),'outline wide');
          change.disabled=state.busy||Boolean(active&&(task.paused||task.state.startsWith('needs_')));box.append(change);
        }
        if (active) box.append(button(task.queue?.total>1?'结束修图队列':'结束本次修图', () => editTasks.finish(), 'wide'));
        box.append(button('打开原片位置', safe(() => api('open_photo_location', p.id, 'original')), 'outline wide'));
        if (p.edited) box.append(button('打开已修原片位置', safe(() => api('open_photo_location', p.id, 'edited')), 'wide'));
        if (p.primary_export_id) {
          box.append(button('预览成片', () => openViewer(p.id, thumb, true), 'wide'));
        }
        box.append(el('div', 'divider'));
      }
      if (state.stage !== "exports") {
        box.append(el("h3", "", "Photoshop"));
        const options = el("div", "format-options");
        const available = new Set(assets(p).map((a) => a.kind));
        if (!available.has(state.psFormat))
          state.psFormat = available.has("raw") ? "raw" : "jpeg";
        for (const format of ["jpeg", "raw"]) {
          const b = button(
            format === "jpeg" ? "JPEG" : "RAW",
            () => {
              state.psFormat = format;
              renderInspector();
            },
            state.psFormat === format ? "active" : "",
          );
          b.disabled = !available.has(format);
          options.append(b);
        }
        box.append(options);
        const ps = button(
          "用 Photoshop 打开",
          safe(async () => {
            await api("open_photoshop", p.id, state.psFormat);
            invalidateLibraryPreviews();
            toast("已请求 Photoshop 打开");
            await refresh();
          }),
          "primary wide",
        );
        ps.disabled = state.busy;
        box.append(ps, el("p", "small muted", "仅打开文件；使用上方“开始修图”可自动管理阶段与导出。"));
      }
      box.append(el("div", "divider"));
      const mark = button('标记为成片', safe(() => start('set_finished', [p.id], true)), 'outline wide');
      mark.disabled = state.busy || p.missing || Boolean(p.primary_export_id) || !assets(p).some(a => a.kind === 'jpeg') ||
        state.editTask?.photo_id === p.id || Boolean(state.editTask?.queue?.remaining_ids?.includes(p.id));
      mark.title = assets(p).some(a => a.kind === 'jpeg') ? '只将当前查看照片的 JPEG 标记为成片' : 'RAW 原片需先修图导出，才能作为成片';
      box.append(mark);
      box.append(createExportVersions(p,{refresh,start,compareVersions}));
      if (p.missing)
        box.append(
          button(
            "定位缺失文件",
            safe(() => start("relink_missing", p.id)),
            "outline wide",
          ),
        );
      if (state.lastOperation?.photoId === p.id)
        box.append(
          button(
            "撤销最近一次归档",
            safe(() => start("undo_operation", state.lastOperation.id)),
            "wide",
          ),
        );
      box.querySelectorAll("button").forEach((b) => {
        b.dataset.mutation = "true";
        if (state.busy) b.disabled = true;
      });
    }
    const details = el("details");
    details.append(el("summary", "muted small", "文件位置"));
    for (const a of assets(p)) details.append(el("p", "path", a.path));
    box.append(el("div", "divider"), details);
    feedbackChange(box,state.view+':'+p.id+':'+state.stage,{axis:'x'});
    try {
      const result = await preview(
        p,
        state.view === "library" && state.stage === "exports"
          ? "export-thumb"
          : "thumb",
        state.view === "sd" ? state.scanId : null,
      );
      if (rev !== inspectorRevision) return;
      if (result.url) {
        const im = el("img");
        im.src = result.url;
        im.alt = p.stem;
        showThumb(im);
        if (result.url.startsWith("data:image/")) {
          $("#ambient-photo").style.backgroundImage =
            'url("' + result.url.replaceAll('"', "%22") + '")';
          setSidebarScene(result.url);
        }
        updatePhotoThumbnail(p.id, result.url);
      } else {
        showThumb(el("span", "muted small", "无法预览"));
        setSidebarScene(null);
      }
    } catch {
      if (rev === inspectorRevision) {
        showThumb(el("span", "muted small", "无法预览"));
        setSidebarScene(null);
      }
    }
  }
  return renderInspector;
}
