"""Edit-workflow orchestration using the owning Bridge and Library only."""

from .photoshop import open_in_photoshop, validate_executable
from .services import edit_tasks


def get_export_directory(bridge, activity_id):
    return edit_tasks.get_export_directory(bridge._library(), activity_id)


def choose_export_directory(bridge, activity_id):
    library = bridge._library()
    # Authorize the activity before invoking a native picker.
    edit_tasks.get_export_directory(library, activity_id)
    selected = bridge._pick("export_folder")
    if not selected:
        return None
    if bridge._library() is not library:
        raise ValueError("照片库已切换，请重试")
    return edit_tasks.set_export_directory(library, activity_id, selected)


def open_pending(bridge, library, *, opener=None, prefer_work=False):
    """Claim durably before launching; repeated polls/restarts never relaunch it."""
    if bridge._lib is not library:
        return edit_tasks.current_edit_task(library)
    # Serialize claiming and launch with stop/change operations on this Library.
    with library.lock:
        task = edit_tasks.claim_pending_open(library)
        if not task:
            return edit_tasks.current_edit_task(library)
        try:
            library.sync_sidecars(task["photo_id"])
            queue = task.get("queue") or {}
            use_saved_work = prefer_work or queue.get("total", 0) > 1
            (opener or open_in_photoshop)(
                library, task["photo_id"], "auto", bridge._settings.get("photoshop", ""),
                **({"prefer_work": True} if use_saved_work else {}),
            )
        except Exception as error:
            return edit_tasks.record_open_failed(library, task["id"], error)
        return edit_tasks.record_opened(library, task["id"])


def start_queue(bridge, photo_ids, return_context, *, opener=None, validate=None):
    library = bridge._library()
    if edit_tasks.current_edit_task(library):
        raise ValueError("已有修图任务，请先继续或结束当前任务")
    if not isinstance(photo_ids, (list, tuple)) or not photo_ids:
        raise ValueError("请选择要修图的照片")
    # Validate every target before presenting dialogs or touching any files.
    activities = list(dict.fromkeys(library.catalog.photo(ident)["activity_id"] for ident in photo_ids))
    (validate or validate_executable)(bridge._settings.get("photoshop", ""))
    directories = {}
    for activity in activities:
        stored = edit_tasks.get_export_directory(library, activity)
        if stored["path"]:
            if not stored["valid"]:
                raise ValueError(f"活动导出目录不可用，请更换导出目录：{stored['path']}")
            directories[activity] = stored["path"]
        else:
            selected = bridge._pick("export_folder")
            if not selected:
                return None
            directories[activity] = selected
    if bridge._library() is not library:
        raise ValueError("照片库已切换，请重试")
    edit_tasks.start_edit_queue(library, photo_ids, directories, return_context)
    task = open_pending(bridge, library, opener=opener)
    bridge._start_edit_task_polling()
    return task


def continue_task(bridge, *, opener=None):
    library = bridge._library()
    if not edit_tasks.current_edit_task(library):
        raise ValueError("当前没有进行中的修图任务")
    bridge._stop_edit_task_polling()
    try:
        edit_tasks.prepare_retry(library)
    except Exception:
        bridge._start_edit_task_polling()
        raise
    opened = None

    def capture_open(*args, **kwargs):
        nonlocal opened
        opened = (opener or open_in_photoshop)(*args, **kwargs)
        return opened

    task = open_pending(bridge, library, opener=capture_open, prefer_work=True)
    bridge._start_edit_task_polling()
    return {"task": task, "opened": opened}


def advance_result(bridge, library, result, *, opener=None):
    """Call after *every* collect/confirm result, including the final one.

    If a queue still exists, return its current task so the same poller keeps
    running. At the final photo preserve the completed result/return_context.
    """
    if bridge._lib is not library:
        return result
    current = edit_tasks.current_edit_task(library)
    if current and current.get("queue"):
        return open_pending(bridge, library, opener=opener)
    return result
