from collections import namedtuple
from contextlib import contextmanager
from pathlib import Path
import json
import shutil
import time
import numpy as np
from PIL import Image
import pytest

from pianji.library import Library
from pianji.faces import Face, FaceResult, classify_activity
from pianji.services import maintenance, delivery, face_review
from pianji.services.source import scan_photos


def _make_jpeg(path: Path, color=(40, 80, 120)):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (200, 150), color).save(path, "JPEG", quality=90)
    return path


def test_ignored_passerby_stays_excluded_on_reclassify(tmp_path):
    lib = Library(tmp_path / "lib")
    src = tmp_path / "sd"
    _make_jpeg(src / "P100.JPG", (30, 60, 90))
    scans = {}
    scan = scan_photos(src, scans)
    gid = scan["photos"][0]["id"]
    lib.import_groups([scans[scan["scan_id"]][gid]], "漫展", "both")
    act = lib.catalog.activities()[0]
    p = lib.catalog.photos(act["id"])[0]
    xiaoyu = lib.catalog.add_person(act["id"], "小雨", embedding=[1.0, 0.0, 0.0, 0.0])
    group_person = next(x for x in lib.catalog.people(act["id"]) if x["role"] == "group")

    class TwoFaceEngine:
        def detect_and_embed(self, group):
            return FaceResult(
                [
                    Face([100, 100, 140, 160], 0.96, np.array([0.99, 0.05, 0.0, 0.0], dtype=np.float32)),
                    Face([520, 110, 90, 100], 0.94, np.array([0.0, 0.0, 1.0, 0.0], dtype=np.float32)),
                ],
                [800, 600],
            )

    try:
        # 1. First classify puts 2-face photo into 合照
        classify_activity(lib, act["id"], TwoFaceEngine())
        assert lib.catalog.photo(p["id"])["person_id"] == group_person["id"]

        # 2. Ignore the passerby face (second box at x ~ 520/800 = 0.65)
        faces = lib.catalog.rows("SELECT id,box FROM photo_faces WHERE photo_id=?", (p["id"],))
        passerby = next(f for f in faces if json.loads(f["box"])[0] > 0.5)
        face_review.ignore_background_face(lib, p["id"], passerby["id"], True)

        # 3. Re-classify now assigns the photo to 小雨 instead of bouncing back to 合照
        classify_activity(lib, act["id"], TwoFaceEngine())
        assert lib.catalog.photo(p["id"])["person_id"] == xiaoyu["id"]
        ign_row = lib.catalog.rows("SELECT ignored FROM photo_faces WHERE id=?", (passerby["id"],))[0]
        assert ign_row["ignored"] == 1

        # 4. Restoring the passerby face and re-classifying returns it to 合照
        face_review.ignore_background_face(lib, p["id"], passerby["id"], False)
        classify_activity(lib, act["id"], TwoFaceEngine())
        assert lib.catalog.photo(p["id"])["person_id"] == group_person["id"]
    finally:
        lib.close()


def test_catalog_photos_batched_assets_order_and_connection_count(tmp_path):
    lib = Library(tmp_path / "lib")
    try:
        act = lib.catalog.activity("大库测试")
        unclass = next(p for p in lib.catalog.people(act["id"]) if p["role"] == "unclassified")
        with lib.catalog.connect() as db:
            for i in range(600):
                pid = f"p{i:04d}"
                db.execute(
                    "INSERT INTO photos VALUES(?,?,?,?,?,0,0,NULL,NULL,?)",
                    (pid, act["id"], unclass["id"], f"P10{i:04d}", f"2026-12-14T10:{i//60:02d}:{i%60:02d}", f"sig-{i}"),
                )
                db.execute(
                    "INSERT INTO assets VALUES(?,?,?,?,?)",
                    (f"aj{i:04d}", pid, "jpeg", str(lib.root / f"P10{i:04d}.JPG"), f"sha-j-{i}"),
                )
                db.execute(
                    "INSERT INTO assets VALUES(?,?,?,?,?)",
                    (f"ar{i:04d}", pid, "raw", str(lib.root / f"P10{i:04d}.RW2"), f"sha-r-{i}"),
                )

        orig_connect = lib.catalog.connect
        calls = 0

        @contextmanager
        def counted():
            nonlocal calls
            calls += 1
            with orig_connect() as db:
                yield db

        lib.catalog.connect = counted
        t0 = time.perf_counter()
        rows = lib.catalog.photos()
        elapsed_ms = (time.perf_counter() - t0) * 1000
        assert len(rows) == 600
        # 600 photos must use O(N/400) batched connections (< 20), NOT 600+ N+1 connections!
        assert calls < 20, f"Expected batched queries, got {calls} connections"
        assert [a["kind"] for a in rows[0]["assets"]] == ["jpeg", "raw"]
        assert [a["kind"] for a in rows[-1]["assets"]] == ["jpeg", "raw"]
        assert elapsed_ms < 2000
    finally:
        lib.close()


def test_maintenance_and_delivery_disk_space_check_changed_count_and_safe_cancel(tmp_path, monkeypatch):
    lib = Library(tmp_path / "lib")
    src = tmp_path / "sd"
    out = tmp_path / "out"
    res_dir = tmp_path / "restored"
    out.mkdir(); res_dir.mkdir()
    _make_jpeg(src / "P300.JPG", (20, 40, 200))
    scans = {}
    scan = scan_photos(src, scans)
    gid = scan["photos"][0]["id"]
    lib.import_groups([scans[scan["scan_id"]][gid]], "活动", "both")
    photo = lib.catalog.photos()[0]

    Usage = namedtuple("usage", "total used free")
    real_disk_usage = shutil.disk_usage
    try:
        # 1. Disk space pre-check blocks backup & delivery cleanly before publishing
        monkeypatch.setattr(shutil, "disk_usage", lambda p: Usage(1024 * 1024, 1024 * 1000, 1024))
        with pytest.raises(ValueError, match="可用空间不足"):
            maintenance.backup(lib, out, True)
        assert list(out.iterdir()) == []

        snap = delivery.plan(lib, [photo["id"]], originals=True)
        with pytest.raises(ValueError, match="可用空间不足"):
            delivery.write(lib, snap, out, archive=False, sources=[])
        assert list(out.iterdir()) == []

        # Restore real disk_usage
        monkeypatch.setattr(shutil, "disk_usage", real_disk_usage)

        # 2. Safe cancel before publish leaves zero partial directories
        with pytest.raises(InterruptedError):
            maintenance.backup(lib, out, True, cancel=lambda: True)
        assert list(out.iterdir()) == []

        with pytest.raises(InterruptedError):
            delivery.write(lib, snap, out, archive=False, sources=[], cancel=lambda: True)
        assert list(out.iterdir()) == []

        # 3. External edit changes hash -> backup records changed=1 in manifest & meta_out
        asset_path = Path(photo["assets"][0]["path"])
        _make_jpeg(asset_path, (200, 180, 20))
        meta = {}
        bk = Path(maintenance.backup(lib, out, True, meta_out=meta))
        manifest = json.loads((bk / "backup.json").read_text("utf-8"))
        assert manifest["changed"] == 1
        assert meta["changed"] == 1

        # 4. Safe cancel on restore leaves zero partial library
        with pytest.raises(InterruptedError):
            maintenance.restore(lib, bk, res_dir, cancel=lambda: True)
        assert list(res_dir.iterdir()) == []
    finally:
        lib.close()
