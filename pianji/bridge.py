"""Only methods without an underscore are exposed by pywebview."""

from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import json
import os
import time
import threading
from .api import api, PathNotGranted
from .review_bridge import ReviewBridge
from .pick_bridge import PickBridge
from . import source_reviews
from .domain import uid
from . import __version__
from .services import source, photo_reads, edit_tasks, compare_reads, queue_controls, eye_focus, burst_assist, face_review
from .library import Library
from .previews import PreviewCache
from .jobs import JobManager
from .photoshop import validate_executable, open_in_photoshop
from .paths import safe_name, inside


from .identity_bridge import IdentityBridge

from .export_workflow_bridge import ExportWorkflowBridge, restore_entries, purge_entries


class Bridge(ExportWorkflowBridge, ReviewBridge, IdentityBridge, PickBridge):
    def __init__(self, config_root, dialog=None, model_root=None):
        self._config = Path(config_root)
        self._config.mkdir(parents=True, exist_ok=True)
        self._settings_file = self._config / "settings.json"
        self._settings_lock = threading.RLock()
        try:
            self._settings = json.loads(self._settings_file.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            self._settings = {}
        self._dialog = dialog
        self._window = None
        self._grants = {}
        self._missing_plan = None
        self._recovery_revision = 0
        self._scans = {}
        self._review_scans = {}
        self._review_condition = threading.Condition()
        self._review_active = 0
        self._review_closing = False
        self._library_parents = {}
        self._library_deletions = {}
        self._jobs = JobManager()
        self._edit_poll_task_id = None
        self._previews = ThreadPoolExecutor(max_workers=2)
        self._cache = PreviewCache(self._config / "cache")
        self._lib = None
        self._model_root = model_root or Path(__file__).resolve().parents[1] / "models"
        self._eye_detector = None
        self._library_error = None
        if self._settings.get("library"):
            try:
                root = Path(self._settings["library"])
                self._validate_existing(root)
                self._lib = Library(root)
                self._start_edit_task_polling()
            except Exception as exc:
                if self._lib:
                    self._lib.close()
                    self._lib = None
                self._library_error = str(exc)

    @staticmethod
    def _has_catalog(path):
        try:
            return (Path(path)/'.片集'/'catalog.sqlite3').is_file()
        except OSError:
            return False

    @staticmethod
    def _validate_existing(root):
        import sqlite3
        from contextlib import closing
        path = root/'.片集'/'catalog.sqlite3'
        if not path.is_file():
            raise ValueError('未找到照片库数据库，请检查磁盘和原目录')
        if not os.access(path,os.W_OK):
            raise ValueError('照片库数据库只读，请检查写入权限')
        with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {'photos','assets','activities','people','operations'} <= tables:
                raise ValueError('照片库结构不完整，未自动初始化')
            if 'identity_schema' in tables and db.execute('SELECT version FROM identity_schema').fetchone() != (1,):
                raise ValueError('人物数据库版本不兼容，请使用匹配的应用版本')

    def _persist(self):
        with self._settings_lock:
            temp = self._settings_file.with_suffix(".tmp")
            temp.write_text(
                json.dumps(self._settings, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            temp.replace(self._settings_file)

    def _pick(self, kind):
        if self._dialog:
            return self._dialog(kind)
        if not self._window:
            raise ValueError("桌面窗口尚未就绪")
        import webview

        dialog_type = (
            webview.FileDialog.FOLDER
            if kind in ("source", "library", "library_parent", "export_folder")
            else webview.FileDialog.OPEN
        )
        types = (
            ("程序 (*.exe)",)
            if kind == "photoshop"
            else (
                ("图片 (*.jpg;*.jpeg;*.png;*.tif;*.tiff;*.webp)",)
                if kind == "export"
                else ()
            )
        )
        result = self._window.create_file_dialog(
            dialog_type, allow_multiple=False, file_types=types
        )
        return result[0] if result else None

    def _library(self):
        if not self._lib:
            raise ValueError("请先选择照片库文件夹")
        return self._lib

    def _submit(self, name, fn):
        return {"task_id": self._jobs.submit(name, fn)}

    def _start_edit_task_polling(self):
        if not self._lib or not edit_tasks.current_edit_task(self._lib):
            return None
        if self._edit_poll_task_id:
            try:
                if self._jobs.get_task(self._edit_poll_task_id)["status"] in (
                    "queued",
                    "running",
                    "cancelling",
                ):
                    return self._edit_poll_task_id
            except ValueError:
                pass
        stable_sizes = {}
        library = self._lib

        def watch(cancel, progress):
            while not cancel():
                result = edit_tasks.collect_edit_task(library, stable_sizes)
                from . import edit_workflow_bridge
                result = edit_workflow_bridge.advance_result(self, library, result, opener=open_in_photoshop)
                if not result or result.get("state") in ("completed", "finished"):
                    return result
                progress(
                    0,
                    0,
                    {
                        "watching": "等待 Photoshop 导出成片",
                        "needs_confirmation": "等待确认成片归属",
                        "error": result.get("error") or "等待导出文件可用",
                    }.get(result.get("state"), "等待导出文件可用"),
                )
                for _ in range(4):
                    if cancel():
                        break
                    time.sleep(0.25)
            return {"cancelled": True}

        self._edit_poll_task_id = self._jobs.submit_background("监视修图导出", watch)
        return self._edit_poll_task_id

    def _stop_edit_task_polling(self):
        if not self._edit_poll_task_id:
            return
        try:
            self._jobs.cancel_task(self._edit_poll_task_id)
            self._jobs.wait_task(self._edit_poll_task_id)
        except ValueError:
            pass
        self._edit_poll_task_id = None

    @api
    def choose_source(self):
        path = self._pick("source")
        if not path:
            return None
        root = Path(path).resolve()
        if not root.is_dir():
            raise ValueError("来源文件夹不存在")
        if self._lib and (
            root.is_relative_to(self._lib.root) or self._lib.root.is_relative_to(root)
        ):
            raise ValueError("来源和照片库须使用互不包含的文件夹")
        token = uid()
        self._grants[token] = root
        return {"token": token, "name": root.name, "path": str(root)}

    @api
    def scan(self, source_token, formats="both"):
        if source_token not in self._grants:
            raise PathNotGranted("请通过文件夹选择窗口指定来源")
        root = self._grants[source_token]
        def work(cancel, progress):
            result = source.scan_photos(root, self._scans, cancel, progress, formats)
            return self._prepare_picks(result, root, formats, cancel)
        return self._submit("扫描照片", work)

    @api
    def choose_library(self):
        self._check_switch()
        path = self._pick("library")
        if not path:
            return None
        return self._switch_library(Path(path).resolve())

    def _check_switch(self):
        if any(
            s.status in ("running", "queued", "cancelling", "publishing")
            for ident, s in list(self._jobs._tasks.items())
            if ident != self._edit_poll_task_id
        ):
            raise ValueError("请等待当前任务完成后切换照片库")

    def _check_library_root(self, root):
        if any(
            root.is_relative_to(source) or source.is_relative_to(root)
            for source in self._grants.values()
        ):
            raise ValueError("来源和照片库须使用互不包含的文件夹")
        paths = self._settings.get("recent_libraries", []) + (
            [self._settings["library"]] if self._settings.get("library") else []
        )
        if any(
            root != Path(p).resolve()
            and (
                root.is_relative_to(Path(p).resolve())
                or Path(p).resolve().is_relative_to(root)
            )
            for p in paths
        ):
            raise ValueError("照片库之间须使用互不包含的文件夹，请选择其他保存位置")

    def _switch_library(self, root):
        self._check_switch()
        self._check_library_root(root)
        if not self._lib or self._lib.root != root:
            if (root/'.片集').exists() or str(root) == self._settings.get('library'):
                self._validate_existing(root)
            new_library = Library(root)
            self._stop_edit_task_polling()
            if self._lib:
                self._lib.close()
            self._lib = new_library
        with self._settings_lock:
            prior = self._settings.get("recent_libraries", [])
            if self._settings.get("library"):
                prior = [self._settings["library"], *prior]
            seen = {str(root).casefold()}
            recent = [str(root)]
            for path in prior:
                key = str(Path(path).resolve()).casefold()
                if key not in seen:
                    seen.add(key)
                    recent.append(str(Path(path).resolve()))
            self._settings["library"] = str(root)
            self._settings["recent_libraries"] = recent
            self._persist()
        self._library_error = None
        self._start_edit_task_polling()
        return {"path": str(root), "recovery": self._lib.recovery}

    @api
    def choose_library_parent(self):
        self._check_switch()
        path = self._pick("library_parent")
        if not path:
            return None
        root = Path(path).resolve()
        if not root.is_dir():
            raise ValueError("保存位置不存在")
        token = uid()
        self._library_parents[token] = root
        return {"token": token, "path": str(root)}

    @api
    def create_library(self, parent_token, name):
        self._check_switch()
        safe_name(name)
        if parent_token not in self._library_parents:
            raise PathNotGranted("请先选择照片库的保存位置")
        root = inside(
            self._library_parents[parent_token],
            self._library_parents[parent_token] / name,
        )
        self._check_library_root(root)
        # Exclusive creation prevents adopting or overwriting an existing folder.
        root.mkdir(exist_ok=False)
        return self._switch_library(root)

    @api
    def list_libraries(self):
        paths = list(
            dict.fromkeys(
                ([self._settings["library"]] if self._settings.get("library") else [])
                + self._settings.get("recent_libraries", [])
            )
        )
        return [
            {
                "path": p,
                "name": Path(p).name,
                "available": self._has_catalog(p),
                "current": bool(self._lib and self._lib.root == Path(p).resolve()),
            }
            for p in paths
        ]

    @api
    def open_library(self, path):
        root = Path(path).resolve()
        known = self.list_libraries()["data"]
        if not any(Path(p["path"]).resolve() == root for p in known):
            raise PathNotGranted("请通过文件夹选择窗口打开其他照片库")
        if not (root / ".片集" / "catalog.sqlite3").is_file():
            raise ValueError("照片库不可用，请连接磁盘或重新选择位置")
        return self._switch_library(root)

    @api
    def remove_recent_library(self, path):
        root = Path(path).resolve()
        if self._lib and self._lib.root == root:
            raise ValueError("当前照片库不能从最近记录移除，请先切换")
        with self._settings_lock:
            self._settings["recent_libraries"] = [
                p
                for p in self._settings.get("recent_libraries", [])
                if Path(p).resolve() != root
            ]
            if (
                self._settings.get("library")
                and Path(self._settings["library"]).resolve() == root
            ):
                self._settings.pop("library")
            self._persist()
        return True

    @api
    def inspect_library_delete(self, path):
        from .library_deletion import inspect

        return inspect(self, path)

    @api
    def delete_library(self, token, name):
        from .library_deletion import execute

        return execute(self, token, name)

    @api
    def cleanup_empty_folders(self, path):
        from .cleanup import cleanup_library
        from .library_deletion import _root

        self._check_switch()
        root = _root(self, path)
        if self._lib and self._lib.root == root:
            return cleanup_library(self._lib)
        library = Library(root)
        try:
            return cleanup_library(library)
        finally:
            library.close()

    @api
    def get_settings(self):
        with self._settings_lock:
            public = {k: v for k, v in self._settings.items() if k != "pick_sessions"}
            return {**public, "app_version": __version__, "library_available": bool(self._lib), "library_error": self._library_error,
                    "recovery_revision": self._recovery_revision}

    @api
    def choose_photoshop(self):
        path = self._pick("photoshop")
        if not path:
            return None
        exe = validate_executable(path)
        with self._settings_lock:
            self._settings["photoshop"] = str(exe)
            self._persist()
        return str(exe)

    @api
    def save_settings(self, values):
        if set(values) - {"photoshop", "thumbnail_size", "photo_sorts"}:
            raise PathNotGranted("照片库须通过文件夹选择窗口设置")
        with self._settings_lock:
            if "photo_sorts" in values:
                sorts = values["photo_sorts"]
                allowed = {"default","name-asc","name-desc","rating-desc","rating-asc","date-asc","date-desc"}
                if not isinstance(sorts, dict) or set(sorts) - {"sd","library","all"} or not all(v in allowed for v in sorts.values()):
                    raise ValueError("无效的照片排序")
                self._settings["photo_sorts"] = dict(sorts)
            if "photoshop" in values:
                self._settings["photoshop"] = (
                    str(validate_executable(values["photoshop"]))
                    if values["photoshop"]
                    else ""
                )
            if "thumbnail_size" in values:
                self._settings["thumbnail_size"] = max(
                    80, min(720, int(values["thumbnail_size"]))
                )
            self._persist()
            return {k: v for k, v in self._settings.items() if k != "pick_sessions"}

    @api
    def list_activities(self):
        return self._library().catalog.activities()

    @api
    def create_activity(self, name):
        self._check_switch()
        return self._library().create_activity(name)

    @api
    def delete_activity(self, activity_id):
        lib = self._library()
        return self._submit(
            "删除活动", lambda c, p: lib.delete_activity(activity_id, c, p)
        )

    @api
    def library_maintenance(self, action, token=None, background=False):
        from .services import maintenance
        lib = self._library()
        if action in ('cache', 'clear'):
            return self._cache.maintenance(action == 'clear')
        self._check_switch()
        if action in ('quick', 'deep'):
            return maintenance.check(lib, action == 'deep')
        if action == 'recover':
            pending, self._missing_plan = self._missing_plan, None
            if not pending or pending[:2] != (lib, token):
                raise ValueError('请重新查找缺失文件')
            recovered = maintenance.recover(lib, pending[2])
            self._recovery_revision += 1
            return recovered
        if action not in ('locate','restore','full','metadata'):
            raise ValueError('未知维护操作')
        folder = self._pick('export_folder')
        if not folder:
            return None
        if self._lib is not lib:
            raise ValueError('照片库已切换')
        if action == 'locate':
            plan = maintenance.locate(lib, folder)
            key = uid()
            self._missing_plan = (lib, key, plan)
            return dict(token=key, **plan)
        blocked = [*self._grants.values(), *self._settings.get('recent_libraries', [])]
        if action == 'restore':
            parent = self._pick('export_folder')
            if not parent:
                return None
            if self._lib is not lib:
                raise ValueError('照片库已切换')
            if not background:
                return maintenance.restore(lib, folder, parent, blocked)
        if background:
            def transfer(cancel,progress,publish):
                if action == 'restore':
                    path = maintenance.restore(lib,folder,parent,blocked,cancel,progress,publish)
                    return {'path':path}
                info = {}
                maintenance.backup(lib,folder,action=='full',blocked,cancel,progress,info,publish)
                return info
            return {'task_id':self._jobs.submit_transfer('正在核对备份文件',transfer)}
        return maintenance.backup(lib, folder, action == 'full', blocked)

    @api
    def set_person_note(self, ident, role, memo):
        from .services import delivery
        delivery.note(self._library(),ident,role,memo)

    @api
    def smart_albums(self, action='list', name='', rules=None, key=None):
        from .services import delivery
        lib=self._library()
        if action!='list':
            delivery.album(lib,action,name,rules,key)
        return delivery.albums(lib)

    @api
    def delivery_preview(self, ids, originals=False):
        from .services import delivery
        snapshot=delivery.plan(self._library(),ids,originals)
        files=snapshot.pop('files')
        finals=sum(name.startswith('成片/') for _,name,*_ in files)
        return dict(snapshot,finals=finals,originals=len(files)-finals)

    @api
    def export_delivery(self, ids, originals, archive, token, background=False):
        from .services import delivery
        lib=self._library()
        if background:
            self._check_switch()
        target=self._pick('export_folder')
        if not target:
            return None
        if self._lib is not lib:
            raise ValueError('照片库已切换')
        snapshot=delivery.plan(lib,ids,originals)
        if snapshot['token']!=token:
            raise ValueError('文件已变化，请重新打开导出窗口')
        blocked=[*self._grants.values(), *self._settings.get('recent_libraries', [])]
        if background:
            def transfer(cancel,progress,publish):
                path = delivery.write(lib,snapshot,target,archive,blocked,cancel,progress,publish)
                return {'path':path}
            return {'task_id':self._jobs.submit_transfer('正在准备返图',transfer)}
        return delivery.write(lib,snapshot,target,archive,blocked)

    @api
    def list_people(self, activity_id):
        return [{k:v for k,v in p.items() if k != 'embedding'}
                for p in self._library().catalog.people(activity_id)]

    @api
    def list_photos(self, filters):
        lib = self._library()
        photos = lib.catalog.photos(
            filters.get("activity_id"), trashed=bool(filters.get("trashed"))
        )
        for p in photos:
            p["missing"] = any(not Path(a["path"]).is_file() for a in p["assets"])
            if filters.get("trashed"):
                activity = lib.catalog.rows(
                    "SELECT name FROM activities WHERE id=?", (p["activity_id"],)
                )
                p["activity_name"] = activity[0]["name"] if activity else "活动"
                p["purge_pending"] = bool(
                    lib.catalog.rows(
                        "SELECT photo_id FROM purges WHERE photo_id=?", (p["id"],)
                    )
                )
                p["file_count"] = (
                    len(p["assets"])
                    + lib.catalog.rows(
                        "SELECT count(*) AS n FROM detached_exports WHERE photo_id=?",
                        (p["id"],),
                    )[0]["n"]
                )
        return photos

    @api
    def trash_photos(self, photo_ids):
        lib = self._library()
        return self._submit(
            "移到回收站", lambda c, p: lib.trash_photos(photo_ids, c, p)
        )

    @api
    def restore_photos(self, photo_ids):
        lib = self._library()
        return self._submit(
            "恢复照片", lambda c, p: restore_entries(lib, photo_ids, c, p)
        )

    @api
    def purge_trash(self, photo_ids):
        lib = self._library()
        return self._submit(
            "永久删除照片", lambda c, p: purge_entries(lib, photo_ids, c, p)
        )

    @api
    def get_preview(self, photo_id, kind="thumb", scan_id=None):
        if kind not in ("thumb", "preview", "export", "export-thumb"):
            raise ValueError("未知预览类型")
        library = None if scan_id else self._library()
        return self._previews.submit(
            photo_reads.get_preview,
            library,
            self._cache,
            self._scans,
            photo_id,
            kind,
            scan_id,
        ).result()

    @api
    def get_compare_preview(self, photo_id, scan_id=None, source="auto", original=False, export_id=None):
        library = None if scan_id else self._library()
        return self._previews.submit(
            compare_reads.get_compare_preview,
            library, self._scans, photo_id, scan_id, source, original, export_id,
        ).result()

    @api
    def detect_photo_eyes(self, photo_id, scan_id=None, source="auto", export_id=None):
        library = None if scan_id else self._library()
        if self._eye_detector is None:
            self._eye_detector = eye_focus.EyeDetector(self._model_root)
        return self._previews.submit(
            eye_focus.detect_photo_eyes,
            library, self._scans, self._eye_detector, photo_id, scan_id, source, export_id,
        ).result()

    @api
    def analyze_burst_quality(self, photo_ids, scan_id=None, stacks=None):
        library = None if scan_id else self._library()
        if self._eye_detector is None:
            self._eye_detector = eye_focus.EyeDetector(self._model_root)
        detector = self._eye_detector
        return self._submit(
            "分析清晰度",
            lambda c, p: burst_assist.analyze_burst_quality(
                library, self._scans, detector, photo_ids, scan_id, stacks, cancel=c, progress=p
            ),
        )

    @api
    def list_face_review(self, activity_id):
        library = self._library()
        return face_review.list_face_review(library, activity_id)

    @api
    def ignore_background_face(self, photo_id, face_id, ignored=True):
        library = self._library()
        return face_review.ignore_background_face(library, photo_id, face_id, ignored)

    @api
    def add_person_reference(self, activity_id, person_id, photo_id):
        library = self._library()
        from .faces import FaceEngine
        return face_review.add_person_reference(
            library, activity_id, person_id, photo_id, lambda: FaceEngine(self._model_root)
        )

    @api
    def get_photo_details(self, photo_id, scan_id=None):
        library = None if scan_id else self._library()
        return self._previews.submit(
            photo_reads.get_photo_details, library, self._scans, photo_id, scan_id
        ).result()

    @api
    def import_selected(self, scan_id, photo_ids, activity, formats):
        lib = self._library()
        scanned = self._scans.get(scan_id)
        if not scanned or any(i not in scanned for i in photo_ids):
            raise ValueError("来源照片已失效，请重新扫描")
        groups = [scanned[i] for i in dict.fromkeys(photo_ids)]
        def work(cancel, progress):
            from .services.import_pipeline import import_and_classify
            from .faces import FaceEngine
            source_reviews.restore(self, scan_id, cancel)
            review = source_reviews.snapshot(self, scan_id, internal=True)
            return import_and_classify(lib, groups, activity, formats,
                                       lambda: FaceEngine(self._model_root), cancel, progress, review)
        return self._submit(
            "导入照片", work
        )

    @api
    def classify_activity(self, activity_id):
        lib = self._library()

        def work(cancel, progress):
            from .faces import FaceEngine, classify_activity

            return classify_activity(
                lib, activity_id, FaceEngine(self._model_root), cancel, progress
            )

        return self._submit("人物分类", work)

    @api
    def set_person(self, photo_ids, person_id):
        lib = self._library()
        return self._submit(
            "调整人物",
            lambda c, p: lib.set_person(photo_ids, person_id, cancel=c, progress=p),
        )

    @api
    def create_person(self, activity_id, name):
        lib = self._library()
        with lib.lock:
            lib._ready()
            if not any(a["id"] == activity_id for a in lib.catalog.activities()):
                raise ValueError("活动不存在")
            return {k:v for k,v in lib.catalog.add_person(activity_id, name).items() if k != 'embedding'}

    @api
    def delete_people(self, person_ids):
        lib = self._library()
        return self._submit(
            "删除人物分类", lambda c, p: lib.delete_people(person_ids, c, p)
        )

    @api
    def rename_person(self, person_id, name):
        lib = self._library()
        return self._submit(
            "重命名人物", lambda c, p: lib.rename_person(person_id, name)
        )

    @api
    def merge_people(self, source_id, target_id):
        lib = self._library()
        return self._submit(
            "合并人物",
            lambda c, p: lib.merge_people(source_id, target_id, cancel=c, progress=p),
        )

    @api
    def set_edited(self, photo_ids, value):
        lib = self._library()
        return self._submit(
            "整理修图阶段",
            lambda c, p: lib.set_edited(photo_ids, value, cancel=c, progress=p),
        )

    @api
    def set_finished(self, photo_ids, value):
        lib = self._library()
        return self._submit(
            "标为成片" if value else "取消成片",
            lambda c, p: lib.set_finished(photo_ids, value, cancel=c, progress=p),
        )

    @api
    def unlink_export(self, photo_id, asset_id):
        lib = self._library()
        return self._submit(
            "解除成片关联", lambda c, p: lib.unlink_export(photo_id, asset_id)
        )

    @api
    def choose_and_link_export(self, photo_id):
        lib = self._library()
        lib.catalog.photo(photo_id)
        edit_tasks.assert_photo_not_active(lib, photo_id)
        path = self._pick("export")
        if not path:
            return None
        return self._submit("关联成片", lambda c, p: lib.link_export(photo_id, path))

    @api
    def start_edit_task(self, photo_id, return_context):
        from . import edit_workflow_bridge
        return edit_workflow_bridge.start_queue(self, [photo_id], return_context,
                                                opener=open_in_photoshop, validate=validate_executable)

    @api
    def start_edit_queue(self, photo_ids, return_context):
        from . import edit_workflow_bridge
        return edit_workflow_bridge.start_queue(self, photo_ids, return_context,
                                                opener=open_in_photoshop, validate=validate_executable)

    @api
    def get_edit_export_directory(self, activity_id):
        from . import edit_workflow_bridge
        return edit_workflow_bridge.get_export_directory(self, activity_id)

    @api
    def choose_edit_export_directory(self, activity_id):
        from . import edit_workflow_bridge
        return edit_workflow_bridge.choose_export_directory(self, activity_id)

    @api
    def get_edit_task(self):
        return edit_tasks.current_edit_task(self._library())

    @api
    def pause_edit_queue(self, task_id, paused):
        result = queue_controls.pause(self._library(), task_id, paused)
        if not paused:
            self._start_edit_task_polling()
        return result

    @api
    def add_edit_photos(self, task_id, ids, position):
        lib = self._library()
        _, activities = queue_controls.pending_additions(lib,task_id,ids)
        directories = {}
        for aid, previous in activities.items():
            if not previous:
                selected = self._pick("export_folder")
                if not selected:
                    return None
                directories[aid] = selected
        if lib is not self._lib:
            raise ValueError("照片库已切换，请重试")
        return queue_controls.enqueue(lib,task_id,ids,position,directories)

    @api
    def reorder_edit_queue(self, task_id, waiting):
        return queue_controls.arrange(self._library(),task_id,waiting)

    @api
    def remove_edit_photo(self, task_id, photo_id):
        return queue_controls.remove(self._library(),task_id,photo_id)

    @api
    def skip_edit_photo(self, task_id):
        from . import edit_workflow_bridge
        lib = self._library()
        self._stop_edit_task_polling()
        try:
            result = queue_controls.skip(lib, task_id)
            return edit_workflow_bridge.advance_result(self,lib,result,opener=open_in_photoshop)
        finally:
            self._start_edit_task_polling()

    @api
    def confirm_edit_project(self, task_id, path=None):
        return queue_controls.project(self._library(),task_id,path)

    @api
    def continue_edit_task(self):
        from . import edit_workflow_bridge
        return edit_workflow_bridge.continue_task(self, opener=open_in_photoshop)

    @api
    def finish_edit_task(self):
        self._stop_edit_task_polling()
        return edit_tasks.finish_edit_task(self._library())

    @api
    def ignore_edit_candidates(self, task_id):
        return edit_tasks.ignore_edit_candidates(self._library(), task_id)

    @api
    def confirm_edit_candidate(self, path, task_id=None):
        self._stop_edit_task_polling()
        lib = self._library()
        try:
            result = edit_tasks.confirm_edit_candidate(lib, path, task_id)
            from . import edit_workflow_bridge
            return edit_workflow_bridge.advance_result(self, lib, result, opener=open_in_photoshop)
        finally:
            if edit_tasks.current_edit_task(lib):
                self._start_edit_task_polling()

    @api
    def set_export_cover(self, photo_id, asset_id):
        lib = self._library()
        with lib.lock:
            lib._ready()
            lib.catalog.photo(photo_id)
            if not any(
                a["id"] == asset_id and a["kind"] == "export"
                for a in lib.catalog.assets(photo_id)
            ):
                raise ValueError("成片不存在")
            with lib.catalog.connect() as db:
                db.execute(
                    "UPDATE photos SET primary_export_id=? WHERE id=?",
                    (asset_id, photo_id),
                )
        return True

    @api
    def open_photoshop(self, photo_id, format):
        return open_in_photoshop(
            self._library(), photo_id, format, self._settings.get("photoshop", "")
        )

    @api
    def open_export_folder(self, photo_id):
        return self._open_photo_location(photo_id, "export")

    def _open_photo_location(self, photo_id, target):
        lib = self._library()
        p = lib.catalog.photo(photo_id)
        if target not in ("original", "edited", "export"):
            raise ValueError("未知照片位置")
        if target == "export":
            asset = next(
                (a for a in p["assets"] if a["id"] == p["primary_export_id"]), None
            )
            message = "此照片尚无可用成片"
        elif target == "edited":
            asset = next(
                (a for a in reversed(p["assets"]) if a["kind"] == "work"), None
            ) or next((a for a in p["assets"] if a["kind"] in ("raw", "jpeg")), None)
            message = "此照片尚无可用已修原片"
        else:
            asset = next((a for a in p["assets"] if a["kind"] in ("raw", "jpeg")), None)
            message = "此照片尚无可用原片"
        if not asset or not Path(asset["path"]).is_file():
            raise ValueError(message)
        if target == 'edited' and not p['edited']:
            raise ValueError(message)
        os.startfile(str(inside(lib.root, asset['path']).parent))
        return True

    @api
    def open_photo_location(self, photo_id, target):
        return self._open_photo_location(photo_id, target)

    @api
    def open_edit_export_folder(self):
        task = edit_tasks.current_edit_task(self._library())
        if not task or not Path(task['export_dir']).is_dir():
            raise ValueError('当前修图任务的导出目录不可用')
        os.startfile(task['export_dir'])
        return True

    @api
    def relink_missing(self, photo_id):
        lib = self._library()
        photo = lib.catalog.photo(photo_id)
        root = self._pick("source")
        if not root:
            return None

        def work(cancel, progress):
            from .fileops import digest

            candidates = {}
            for parent, dirs, files in os.walk(root, followlinks=False):
                dirs[:] = [
                    d
                    for d in dirs
                    if not (Path(parent) / d).is_symlink()
                    and not (Path(parent) / d).is_junction()
                ]
                for name in files:
                    if cancel():
                        return {"cancelled": True}
                    f = Path(parent) / name
                    if f.is_file() and not f.is_symlink():
                        candidates.setdefault(f.suffix.lower(), []).append(f)
            recovered = []
            with lib.lock:
                for a in photo["assets"]:
                    if Path(a["path"]).is_file():
                        continue
                    matched = next(
                        (
                            f
                            for f in candidates.get(Path(a["path"]).suffix.lower(), [])
                            if digest(f) == a["sha256"]
                        ),
                        None,
                    )
                    if matched:
                        # Copy into the old managed location, never adopt/move an external source.
                        lib.journal.execute(
                            "relink",
                            [
                                {
                                    "src": str(matched),
                                    "dst": a["path"],
                                    "move": False,
                                    "sha256": a["sha256"],
                                }
                            ],
                            [],
                        )
                        self._recovery_revision += 1
                        recovered.append(a["id"])
            remaining = [a for a in photo["assets"] if not Path(a["path"]).is_file()]
            return {
                "recovered": recovered,
                "errors": [
                    {"id": a["id"], "message": "仍未找到：" + Path(a["path"]).name}
                    for a in remaining
                ],
            }

        return self._submit("定位缺失文件", work)

    @api
    def undo_operation(self, operation_id):
        lib = self._library()
        return self._submit("撤销归档", lambda c, p: lib.undo_operation(operation_id))

    @api
    def recover_pending(self):
        lib = self._library()
        return self._submit("恢复文件操作", lambda c, p: lib.recover_pending())

    @api
    def get_task(self, task_id):
        return self._jobs.get_task(task_id)

    @api
    def cancel_task(self, task_id):
        return self._jobs.cancel_task(task_id)

    def _close(self):
        with self._review_condition:
            self._review_closing = True
            self._review_condition.wait_for(lambda: self._review_active == 0)
        self._stop_edit_task_polling()
        self._jobs.close()
        self._previews.shutdown(wait=True)
        if self._lib:
            self._lib.close()
