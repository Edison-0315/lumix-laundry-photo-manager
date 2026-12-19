from pathlib import Path
import os
import time

from PIL import Image

from pianji.discovery import scan_source
from pianji.library import Library
from pianji.services import edit_tasks


def make_library(tmp_path):
    source = tmp_path / "SD"
    source.mkdir()
    Image.new("RGB", (60, 80), "red").save(source / "portrait.jpg")
    (source / "portrait.rw2").write_bytes(b"raw")
    library = Library(tmp_path / "library")
    library.import_groups(scan_source(source), "活动")
    return library


def save_new_jpeg(path, color):
    Image.new("RGB", (20, 20), color).save(path)
    future = time.time() + 2
    os.utime(path, (future, future))


def test_catalog_creates_edit_task_table(tmp_path):
    library = Library(tmp_path / "library")
    try:
        columns = {
            row["name"] for row in library.catalog.rows("PRAGMA table_info(edit_task)")
        }
        assert {
            "singleton",
            "photo_id",
            "return_context",
            "seen_files",
            "candidates",
        } <= columns
    finally:
        library.close()


def test_sync_sidecars_and_work_folder(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        raw = next(asset for asset in photo["assets"] if asset["kind"] == "raw")
        Path(raw["path"]).with_suffix(".xmp").write_text(
            "settings", encoding="utf-8"
        )

        added = library.sync_sidecars(photo["id"])
        work = {
            "id": "work",
            "photo_id": photo["id"],
            "kind": "work",
            "path": "job.psd",
            "sha256": "x",
        }
        destination = library._destinations(
            [work],
            photo["activity_id"],
            photo["person_id"],
            True,
            photo["stem"],
        )[0]

        assert [asset["kind"] for asset in added] == ["xmp"]
        assert Path(destination).parent.name == "工程"
        assert library.catalog.assets(photo["id"])[-1]["kind"] == "xmp"
    finally:
        library.close()


def test_collecting_work_and_export_keeps_external_files(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / "exports"
        output.mkdir()
        psd = output / "portrait.psd"
        psd.write_bytes(b"psd-project")
        jpg = output / "portrait.jpg"
        Image.new("RGB", (20, 20), "blue").save(jpg)
        before = {path: path.read_bytes() for path in (psd, jpg)}
        library.set_edited([photo["id"]], True)

        library.collect_work_file(photo["id"], psd)
        library.link_export(photo["id"], jpg, move_originals=False)

        after = library.catalog.photo(photo["id"])
        assets = after["assets"]
        work = next(asset for asset in assets if asset["kind"] == "work")
        export = next(asset for asset in assets if asset["kind"] == "export")
        assert Path(work["path"]).parent.name == "工程"
        assert Path(export["path"]).parent.name == "成片"
        assert after["primary_export_id"] == export["id"]
        assert {path: path.read_bytes() for path in before} == before
    finally:
        library.close()


def test_edit_task_moves_photo_and_persists_return_context(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / "exports"
        output.mkdir()
        context = {
            "view": "library",
            "activity": photo["activity_id"],
            "person": "all",
            "stage": "pending",
            "browse": "photos",
            "date": "2026-11-06",
            "format": "raw",
            "scroll_top": 240,
        }

        task = edit_tasks.start_edit_task(library, photo["id"], output, context)
        moved = library.catalog.photo(photo["id"])
        stored = edit_tasks.current_edit_task(library)

        assert task["state"] == "watching"
        assert moved["edited"] == 1
        assert all("已修原片" in asset["path"] for asset in moved["assets"])
        assert stored["photo_id"] == photo["id"]
        assert stored["export_dir"] == str(output.resolve())
        assert stored["return_context"] == context
    finally:
        library.close()


def test_single_stable_export_is_collected_and_task_is_removed(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / "exports"
        output.mkdir()
        task = edit_tasks.start_edit_task(
            library, photo["id"], output, {"stage": "pending", "scroll_top": 90}
        )
        export = output / "portrait.jpg"
        save_new_jpeg(export, "blue")
        original_bytes = export.read_bytes()
        stable_sizes = {}

        assert edit_tasks.collect_edit_task(library, stable_sizes)["state"] == "watching"
        result = edit_tasks.collect_edit_task(library, stable_sizes)
        saved = library.catalog.photo(photo["id"])

        assert result["state"] == "completed"
        assert result["return_context"] == task["return_context"]
        assert edit_tasks.current_edit_task(library) is None
        assert saved["primary_export_id"]
        assert export.read_bytes() == original_bytes
        assert Path(
            next(
                asset["path"]
                for asset in saved["assets"]
                if asset["id"] == saved["primary_export_id"]
            )
        ).parent.name == "成片"
    finally:
        library.close()


def test_two_stable_exports_require_confirmation_then_collect_selected(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / "exports"
        output.mkdir()
        edit_tasks.start_edit_task(library, photo["id"], output, {})
        first = output / "first.jpg"
        second = output / "second.jpg"
        save_new_jpeg(first, "red")
        save_new_jpeg(second, "green")
        stable_sizes = {}

        edit_tasks.collect_edit_task(library, stable_sizes)
        paused = edit_tasks.collect_edit_task(library, stable_sizes)
        completed = edit_tasks.confirm_edit_candidate(library, first)
        saved = library.catalog.photo(photo["id"])

        assert paused["state"] == "needs_confirmation"
        assert {Path(path).name for path in paused["candidates"]} == {
            "first.jpg",
            "second.jpg",
        }
        assert completed["state"] == "completed"
        assert edit_tasks.current_edit_task(library) is None
        assert Path(first).is_file() and Path(second).is_file()
        assert saved["primary_export_id"]
    finally:
        library.close()


def test_task_photo_cannot_be_sent_to_trash(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / "exports"
        output.mkdir()
        edit_tasks.start_edit_task(library, photo["id"], output, {})

        report = library.trash_photos([photo["id"]])

        assert report["errors"] == [
            {"id": photo["id"], "message": "请先结束当前修图任务，再移入回收站"}
        ]
        assert not library.catalog.rows(
            "SELECT photo_id FROM trashed_photos WHERE photo_id=?", (photo["id"],)
        )
    finally:
        library.close()


def test_task_persists_after_library_reopen_and_ignores_old_exports(tmp_path):
    library = make_library(tmp_path)
    root = library.root
    output = tmp_path / "exports"
    output.mkdir()
    stale = output / "already-there.jpg"
    save_new_jpeg(stale, "orange")
    old_time = time.time() - 20
    os.utime(stale, (old_time, old_time))
    photo = library.catalog.photos()[0]
    edit_tasks.start_edit_task(library, photo["id"], output, {"scroll_top": 31})
    library.close()

    reopened = Library(root)
    try:
        task = edit_tasks.current_edit_task(reopened)
        stable_sizes = {}
        result = edit_tasks.collect_edit_task(reopened, stable_sizes)

        assert task["photo_id"] == photo["id"]
        assert task["return_context"] == {"scroll_top": 31}
        assert result["state"] == "watching"
        assert not reopened.catalog.photo(photo["id"])["primary_export_id"]
    finally:
        reopened.close()


def test_corrupt_stable_export_keeps_task_and_records_error(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / "exports"
        output.mkdir()
        edit_tasks.start_edit_task(library, photo["id"], output, {})
        corrupt = output / "broken.jpg"
        corrupt.write_bytes(b"not-a-jpeg")
        future = time.time() + 2
        os.utime(corrupt, (future, future))
        stable_sizes = {}

        edit_tasks.collect_edit_task(library, stable_sizes)
        failed = edit_tasks.collect_edit_task(library, stable_sizes)

        assert failed["state"] == "error"
        assert "无法读取导出图片" in failed["error"]
        assert edit_tasks.current_edit_task(library)["photo_id"] == photo["id"]
        assert not library.catalog.photo(photo["id"])["primary_export_id"]
    finally:
        library.close()


def test_a_second_edit_task_adds_a_new_default_export_version(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        first_dir = tmp_path / "first"
        second_dir = tmp_path / "second"
        first_dir.mkdir()
        second_dir.mkdir()
        stable_sizes = {}

        edit_tasks.start_edit_task(library, photo["id"], first_dir, {})
        first = first_dir / "portrait_v1.jpg"
        save_new_jpeg(first, "red")
        edit_tasks.collect_edit_task(library, stable_sizes)
        edit_tasks.collect_edit_task(library, stable_sizes)
        first_id = library.catalog.photo(photo["id"])["primary_export_id"]

        edit_tasks.start_edit_task(library, photo["id"], second_dir, {})
        second = second_dir / "portrait_v2.jpg"
        save_new_jpeg(second, "green")
        stable_sizes = {}
        edit_tasks.collect_edit_task(library, stable_sizes)
        edit_tasks.collect_edit_task(library, stable_sizes)
        updated = library.catalog.photo(photo["id"])

        exports = [asset for asset in updated["assets"] if asset["kind"] == "export"]
        assert len(exports) == 2
        assert updated["primary_export_id"] != first_id
        assert {asset["id"] for asset in exports} >= {
            first_id,
            updated["primary_export_id"],
        }
    finally:
        library.close()


def test_new_unstable_second_candidate_prevents_early_single_collection(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / 'output'; output.mkdir()
        edit_tasks.start_edit_task(library, photo['id'], output, {})
        save_new_jpeg(output / 'first.jpg', 'red')
        stable = {}
        edit_tasks.collect_edit_task(library, stable)
        save_new_jpeg(output / 'second.jpg', 'blue')
        result = edit_tasks.collect_edit_task(library, stable)
        assert result['state'] != 'completed'
        assert not library.catalog.photo(photo['id'])['primary_export_id']
        assert edit_tasks.collect_edit_task(library, stable)['state'] == 'needs_confirmation'
    finally:
        library.close()


def test_scan_error_clears_after_directory_is_available(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / 'output'; output.mkdir()
        edit_tasks.start_edit_task(library, photo['id'], output, {})
        output.rmdir()
        assert edit_tasks.collect_edit_task(library, {})['error']
        output.mkdir()
        assert edit_tasks.collect_edit_task(library, {})['error'] is None
    finally:
        library.close()


def test_sidecar_poll_does_not_hash_originals(tmp_path, monkeypatch):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        def no_original_hash(path):
            assert Path(path).suffix.lower() == '.xmp'
            return 'sidecar-hash'
        monkeypatch.setattr('pianji.library.digest', no_original_hash)
        assert library.sync_sidecars(photo['id']) == []
    finally:
        library.close()


def test_resaved_work_is_collected_as_new_version_without_poll_duplicates(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / 'output'; output.mkdir()
        edit_tasks.start_edit_task(library, photo['id'], output, {})
        work = output / 'portrait.psd'; work.write_bytes(b'first-project')
        future = time.time() + 2; os.utime(work, (future,future))
        stable = {}
        for _ in range(3): edit_tasks.collect_edit_task(library, stable)
        work.write_bytes(b'revised-project')
        future += 2; os.utime(work, (future,future))
        for _ in range(3): edit_tasks.collect_edit_task(library, stable)
        assets = [a for a in library.catalog.assets(photo['id']) if a['kind']=='work']
        assert len(assets) == 2
        assert [Path(a['path']).read_bytes() for a in assets] == [b'first-project', b'revised-project']
    finally:
        library.close()


def test_unstable_work_delays_final_completion(tmp_path):
    library = make_library(tmp_path)
    try:
        photo = library.catalog.photos()[0]
        output = tmp_path / 'output'; output.mkdir()
        edit_tasks.start_edit_task(library, photo['id'], output, {})
        save_new_jpeg(output / 'portrait.jpg', 'red')
        stable = {}; edit_tasks.collect_edit_task(library, stable)
        work = output / 'portrait.psd'; work.write_bytes(b'project')
        future = time.time()+2; os.utime(work,(future,future))
        assert edit_tasks.collect_edit_task(library, stable)['state'] != 'completed'
        assert edit_tasks.collect_edit_task(library, stable)['state'] == 'completed'
        assert any(a['kind']=='work' for a in library.catalog.assets(photo['id']))
    finally:
        library.close()
