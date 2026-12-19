from pathlib import Path
import base64
from io import BytesIO
import numpy as np
from PIL import Image
from pianji.bridge import Bridge
from pianji.services.eye_focus import EyeDetector


def _make_jpeg(path: Path, size=(320, 240), color=(40, 80, 120)):
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new("RGB", size, color)
    im.save(path, "JPEG", quality=92)
    return path


def _wait(bridge: Bridge, task_id: str):
    bridge._jobs.wait_task(task_id)
    return bridge._jobs.get_task(task_id)


def _setup_photo_with_exports(tmp_path: Path):
    cfg = tmp_path / "cfg"
    lib_root = tmp_path / "lib"
    src_root = tmp_path / "sd"
    ext_root = tmp_path / "exports"
    _make_jpeg(src_root / "P100001.JPG", (400, 300), (20, 40, 200))
    v1 = _make_jpeg(ext_root / "P100001_v1.jpg", (400, 300), (200, 40, 40))
    v2 = _make_jpeg(ext_root / "P100001_v2.jpg", (500, 375), (40, 200, 40))
    picks = [str(lib_root), str(src_root), str(v1), str(v2)]
    bridge = Bridge(cfg, dialog=lambda kind: picks.pop(0))
    assert bridge.choose_library()["ok"]
    src_info = bridge.choose_source()["data"]
    scan_task = bridge.scan(src_info["token"], "both")["data"]["task_id"]
    scan = _wait(bridge, scan_task)["result"]
    scan_id = scan["scan_id"]
    src_photo_id = scan["photos"][0]["id"]
    imp_task = bridge.import_selected(scan_id, [src_photo_id], "漫展", "both")["data"]["task_id"]
    _wait(bridge, imp_task)
    photo = bridge.list_photos({})["data"][0]
    t1 = bridge.choose_and_link_export(photo["id"])["data"]["task_id"]
    _wait(bridge, t1)
    t2 = bridge.choose_and_link_export(photo["id"])["data"]["task_id"]
    _wait(bridge, t2)
    photo = bridge.list_photos({})["data"][0]
    return bridge, scan_id, src_photo_id, photo, src_root / "P100001.JPG"


def test_export_notes_preview_and_version_compare(tmp_path):
    bridge, scan_id, src_photo_id, photo, _ = _setup_photo_with_exports(tmp_path)
    try:
        exports = sorted(
            [a for a in photo["assets"] if a["kind"] == "export"],
            key=lambda a: a.get("version") or 0,
        )
        assert len(exports) == 2
        v1_id, v2_id = exports[0]["id"], exports[1]["id"]

        # 1. Save & persist export note
        res = bridge.set_export_note(photo["id"], v1_id, "  初版调色   暖色  ")
        assert res["ok"] and res["data"]["note"] == "初版调色 暖色"
        refreshed = bridge.list_photos({})["data"][0]
        v1_ref = next(a for a in refreshed["assets"] if a["id"] == v1_id)
        assert v1_ref["note"] == "初版调色 暖色"
        assert v1_ref["created_at"]

        bad = bridge.set_export_note(photo["id"], "nonexistent-id", "test")
        assert not bad["ok"]

        # 2. Export preview returns thumbnail + exact dimensions + bytes + mtime
        prev2 = bridge.get_export_preview(photo["id"], v2_id, "thumb")
        assert prev2["ok"]
        data2 = prev2["data"]
        assert data2["url"].startswith("data:image/jpeg;base64,")
        assert data2["width"] == 500 and data2["height"] == 375
        assert data2["bytes"] > 0 and data2["mtime"]

        # 3. Compare preview distinguishes original vs v1 vs v2
        orig = bridge.get_compare_preview(photo["id"], None, "auto", True)["data"]
        cmp1 = bridge.get_compare_preview(photo["id"], None, "auto", True, v1_id)["data"]
        cmp2 = bridge.get_compare_preview(photo["id"], None, "auto", True, v2_id)["data"]
        assert (orig["width"], orig["height"]) == (400, 300)
        assert (cmp1["width"], cmp1["height"]) == (400, 300)
        assert (cmp2["width"], cmp2["height"]) == (500, 375)

        def avg_rgb(data_url):
            raw = base64.b64decode(data_url.split(",", 1)[1])
            with Image.open(BytesIO(raw)) as im:
                return tuple(int(v) for v in np.asarray(im).mean(axis=(0, 1)))

        orig_rgb, v1_rgb, v2_rgb = avg_rgb(orig["url"]), avg_rgb(cmp1["url"]), avg_rgb(cmp2["url"])
        assert orig_rgb[2] > 150  # blue original
        assert v1_rgb[0] > 150    # red v1
        assert v2_rgb[1] > 150    # green v2

        # 4. Detached export also supports preview & note
        unlink_t = bridge.unlink_export(photo["id"], v1_id)["data"]["task_id"]
        _wait(bridge, unlink_t)
        det_prev = bridge.get_export_preview(photo["id"], v1_id, "thumb")
        assert det_prev["ok"] and det_prev["data"]["width"] == 400
    finally:
        bridge._close()


def test_eye_focus_detection_fallback_and_sd_readonly(tmp_path):
    bridge, scan_id, src_photo_id, photo, sd_file = _setup_photo_with_exports(tmp_path)
    try:
        before_bytes = sd_file.read_bytes()
        # Real bundled YuNet runs cleanly on blank synthetic JPEG (graceful 0 faces)
        lib_res = bridge.detect_photo_eyes(photo["id"])
        assert lib_res["ok"]
        assert lib_res["data"]["faces"] == []
        assert lib_res["data"]["count"] == 0
        assert lib_res["data"]["error"] is None

        sd_res = bridge.detect_photo_eyes(src_photo_id, scan_id)
        assert sd_res["ok"]
        assert sd_res["data"]["faces"] == []
        assert sd_res["data"]["error"] is None
        assert sd_file.read_bytes() == before_bytes
    finally:
        bridge._close()


def test_eye_detector_sorts_multiple_faces_by_area_and_caches(tmp_path):
    class FakeDetector:
        def __init__(self):
            self.calls = 0

        def setInputSize(self, size):
            self.size = size

        def detect(self, bgr):
            self.calls += 1
            # Two faces: smaller one first, larger subject second
            rows = np.array([
                [10, 20, 60, 60, 25, 40, 55, 40, 40, 55, 30, 65, 50, 65, 0.92],
                [180, 40, 140, 160, 220, 100, 280, 100, 250, 130, 230, 160, 270, 160, 0.95],
                [5, 5, 30, 30, 12, 15, 22, 15, 17, 20, 14, 25, 20, 25, 0.40],  # below threshold
            ], dtype=np.float32)
            return 1, rows

    detector = EyeDetector(tmp_path)
    fake = FakeDetector()
    detector._detector = fake
    im = Image.new("RGB", (400, 300), (120, 120, 120))
    first = detector.detect_image(im, cache_key=("k", 1, 2))
    second = detector.detect_image(im, cache_key=("k", 1, 2))
    assert fake.calls == 1
    assert first == second
    assert first["count"] == 2
    # Largest face (140x160) comes first, midpoint of eyes (220,100)-(280,100) = (250,100) -> (0.625, 0.33333)
    assert abs(first["faces"][0]["focus"][0] - 0.625) < 0.001
    assert abs(first["faces"][0]["focus"][1] - (100 / 300)) < 0.001
    assert abs(first["faces"][1]["focus"][0] - 0.1) < 0.001
