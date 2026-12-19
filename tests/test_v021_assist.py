from pathlib import Path
import json
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from pianji.bridge import Bridge


def _make_sharp_jpeg(path: Path, size=(400, 300), accent=(240, 240, 240)):
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new("RGB", size, (128, 128, 128))
    draw = ImageDraw.Draw(im)
    for x in range(0, size[0], 16):
        for y in range(0, size[1], 16):
            if (x // 16 + y // 16) % 2 == 0:
                draw.rectangle([x, y, x + 15, y + 15], fill=accent)
            else:
                draw.rectangle([x, y, x + 15, y + 15], fill=(20, 20, 20))
    im.save(path, "JPEG", quality=94)
    return path


def _make_blurry_jpeg(path: Path, size=(400, 300)):
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new("RGB", size, (125, 130, 128))
    draw = ImageDraw.Draw(im)
    draw.ellipse([120, 80, 280, 220], fill=(155, 150, 148))
    im = im.filter(ImageFilter.GaussianBlur(radius=14))
    im.save(path, "JPEG", quality=90)
    return path


def _wait(bridge: Bridge, task_id: str):
    bridge._jobs.wait_task(task_id)
    return bridge._jobs.get_task(task_id)


def test_burst_quality_distinguishes_sharp_vs_blurry_and_sd_readonly(tmp_path):
    cfg = tmp_path / "cfg"
    lib_root = tmp_path / "lib"
    src_root = tmp_path / "sd"
    sharp_sd = _make_sharp_jpeg(src_root / "P100001.JPG")
    blur_sd = _make_blurry_jpeg(src_root / "P100002.JPG")
    before_sharp = sharp_sd.read_bytes()
    before_blur = blur_sd.read_bytes()

    picks = [str(lib_root), str(src_root)]
    bridge = Bridge(cfg, dialog=lambda kind: picks.pop(0))
    try:
        assert bridge.choose_library()["ok"]
        src_info = bridge.choose_source()["data"]
        scan_task = bridge.scan(src_info["token"], "both")["data"]["task_id"]
        scan = _wait(bridge, scan_task)["result"]
        scan_id = scan["scan_id"]
        p_sharp = next(p for p in scan["photos"] if p["stem"] == "P100001")
        p_blur = next(p for p in scan["photos"] if p["stem"] == "P100002")

        # Analyze on SD with a candidate stack
        stacks = [{"id": "s1", "member_ids": [p_sharp["id"], p_blur["id"]]}]
        t = bridge.analyze_burst_quality([p_sharp["id"], p_blur["id"]], scan_id, stacks)["data"]["task_id"]
        res = _wait(bridge, t)["result"]
        assert res["total"] == 2
        assert not res["cancelled"]
        s_info = res["scores"][p_sharp["id"]]
        b_info = res["scores"][p_blur["id"]]
        assert s_info["sharpness"] > b_info["sharpness"]
        assert s_info["blurry"] is False
        assert b_info["blurry"] is True
        assert s_info["recommended"] is True
        assert b_info["recommended"] is False
        assert res["recommended_ids"] == [p_sharp["id"]]
        assert res["blurry_ids"] == [p_blur["id"]]
        # SD bytes untouched
        assert sharp_sd.read_bytes() == before_sharp
        assert blur_sd.read_bytes() == before_blur
    finally:
        bridge._close()


def test_face_review_candidates_ignore_passerby_and_add_reference(tmp_path):
    cfg = tmp_path / "cfg"
    lib_root = tmp_path / "lib"
    src_root = tmp_path / "sd"
    _make_sharp_jpeg(src_root / "P200001.JPG", accent=(240, 240, 240))
    _make_sharp_jpeg(src_root / "P200002.JPG", accent=(220, 240, 200))
    picks = [str(lib_root), str(src_root)]
    bridge = Bridge(cfg, dialog=lambda kind: picks.pop(0))
    try:
        assert bridge.choose_library()["ok"]
        src_info = bridge.choose_source()["data"]
        scan_task = bridge.scan(src_info["token"], "both")["data"]["task_id"]
        scan = _wait(bridge, scan_task)["result"]
        imp = bridge.import_selected(scan["scan_id"], [p["id"] for p in scan["photos"]], "漫展A", "both")["data"]["task_id"]
        _wait(bridge, imp)

        lib = bridge._lib
        act = bridge.list_activities()["data"][0]
        photos = bridge.list_photos({})["data"]
        p1, p2 = photos[0], photos[1]

        # Create regular person 小雨 with known embedding [1, 0, 0, 0]
        v_xiaoyu = [1.0, 0.0, 0.0, 0.0]
        v_near = [0.92, 0.39, 0.0, 0.0]
        v_passerby = [0.0, 0.0, 1.0, 0.0]
        xiaoyu = lib.catalog.add_person(act["id"], "小雨", embedding=v_xiaoyu)

        # Seed stored face rows for p1 (unclassified, 1 face matching 小雨) and p2 (2 faces: 小雨 + passerby)
        with lib.catalog.connect() as db:
            db.execute(
                "INSERT INTO photo_faces(id,photo_id,box,identity_id,manual,embedding,confidence,ignored) VALUES(?,?,?,?,?,?,?,?)",
                ("face-1", p1["id"], json.dumps([0.2, 0.2, 0.3, 0.4]), None, 0, json.dumps(v_near), 0.80, 0),
            )
            db.execute(
                "INSERT INTO photo_faces(id,photo_id,box,identity_id,manual,embedding,confidence,ignored) VALUES(?,?,?,?,?,?,?,?)",
                ("face-2a", p2["id"], json.dumps([0.2, 0.2, 0.3, 0.4]), None, 0, json.dumps(v_near), 0.94, 0),
            )
            db.execute(
                "INSERT INTO photo_faces(id,photo_id,box,identity_id,manual,embedding,confidence,ignored) VALUES(?,?,?,?,?,?,?,?)",
                ("face-2b", p2["id"], json.dumps([0.7, 0.1, 0.1, 0.12]), None, 0, json.dumps(v_passerby), 0.72, 0),
            )

        # 1. List face review returns candidates from current activity
        review = bridge.list_face_review(act["id"])
        assert review["ok"]
        data = review["data"]
        assert len(data["items"]) == 2
        item1 = next(it for it in data["items"] if it["photo_id"] == p1["id"])
        assert item1["candidates"][0]["person_id"] == xiaoyu["id"]
        assert item1["candidates"][0]["score"] >= 85

        # 2. Ignore background passerby face on p2
        ign = bridge.ignore_background_face(p2["id"], "face-2b", True)
        assert ign["ok"] and ign["data"]["ignored"] is True and ign["data"]["active_faces"] == 1
        # Photo p2 still exists in library
        assert len(bridge.list_photos({})["data"]) == 2

        # 3. Add p1 as reference sample for 小雨 (blends embedding cleanly, preserves manual flags)
        ref = bridge.add_person_reference(act["id"], xiaoyu["id"], p1["id"])
        assert ref["ok"] and ref["data"]["updated"] is True
        updated_person = lib.catalog.person(xiaoyu["id"])
        updated_vec = np.asarray(json.loads(updated_person["embedding"]), dtype=np.float32)
        assert abs(float(np.linalg.norm(updated_vec)) - 1.0) < 1e-4
        assert updated_vec[1] > 0.05  # blended toward v_near

        # Fixed roles cannot accept reference samples
        unclassified = next(p for p in lib.catalog.people(act["id"]) if p["role"] == "unclassified")
        bad_ref = bridge.add_person_reference(act["id"], unclassified["id"], p1["id"])
        assert not bad_ref["ok"]
    finally:
        bridge._close()
