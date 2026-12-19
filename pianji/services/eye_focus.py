"""Offline eye-landmark localization reusing the bundled YuNet ONNX model."""
from collections import OrderedDict
import hashlib
import json
from pathlib import Path
import threading
import numpy as np
from ..domain import FileAsset, PhotoGroup
from ..paths import inside
from ..previews import decode


class EyeDetector:
    """Thread-safe lazy YuNet detector with bounded per-file LRU cache."""

    def __init__(self, model_root, cache_limit=128):
        self._model_root = Path(model_root)
        self._detector = None
        self._lock = threading.RLock()
        self._cache = OrderedDict()
        self._cache_limit = max(16, int(cache_limit))

    def _ensure_detector(self):
        if self._detector is not None:
            return self._detector
        import cv2
        manifest = json.loads((self._model_root / "manifest.json").read_text(encoding="utf-8"))
        entry = next((m for m in manifest.get("models", []) if m.get("filename") == "face_detection_yunet_2023mar.onnx"), None)
        if not entry:
            raise ValueError("缺少人脸检测模型清单")
        path = self._model_root / entry["filename"]
        if not path.is_file():
            raise ValueError("人脸模型缺失，请重新解压完整程序")
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
            raise ValueError("人脸模型校验失败，请重新解压完整程序")
        empty = np.empty(0, dtype=np.uint8)
        buf = np.frombuffer(raw, dtype=np.uint8)
        # Slightly lower score threshold (0.65) so cosplay makeup / angled portraits remain detectable.
        self._detector = cv2.FaceDetectorYN.create("onnx", buf, empty, (320, 320), 0.65, 0.3, 5000)
        return self._detector

    def detect_image(self, image, cache_key=None):
        with self._lock:
            if cache_key is not None and cache_key in self._cache:
                self._cache.move_to_end(cache_key)
                return self._cache[cache_key]
            import cv2
            detector = self._ensure_detector()
            work = image.copy()
            work.thumbnail((1600, 1600))
            w, h = work.width, work.height
            if w <= 0 or h <= 0:
                result = {"faces": [], "count": 0, "image_size": [0, 0], "error": None}
            else:
                bgr = cv2.cvtColor(np.asarray(work), cv2.COLOR_RGB2BGR)
                detector.setInputSize((w, h))
                _, rows = detector.detect(bgr)
                faces = []
                if rows is not None:
                    for row in rows:
                        x, y, bw, bh = [float(v) for v in row[0:4]]
                        rx, ry = float(row[4]), float(row[5])
                        lx, ly = float(row[6]), float(row[7])
                        conf = float(row[14]) if len(row) > 14 else float(row[-1])
                        if bw <= 4 or bh <= 4 or conf < 0.65:
                            continue
                        cx = max(0.0, min(1.0, ((rx + lx) * 0.5) / w))
                        cy = max(0.0, min(1.0, ((ry + ly) * 0.5) / h))
                        span = float(np.hypot((rx - lx) / w, (ry - ly) / h))
                        faces.append({
                            "box": [
                                round(max(0.0, min(1.0, x / w)), 5),
                                round(max(0.0, min(1.0, y / h)), 5),
                                round(max(0.0, min(1.0, bw / w)), 5),
                                round(max(0.0, min(1.0, bh / h)), 5),
                            ],
                            "eyes": [
                                [round(max(0.0, min(1.0, rx / w)), 5), round(max(0.0, min(1.0, ry / h)), 5)],
                                [round(max(0.0, min(1.0, lx / w)), 5), round(max(0.0, min(1.0, ly / h)), 5)],
                            ],
                            "focus": [round(cx, 5), round(cy, 5)],
                            "eye_span": round(span, 5),
                            "confidence": round(conf, 4),
                            "_area": bw * bh,
                        })
                faces.sort(key=lambda item: (-item["_area"], -item["confidence"]))
                for item in faces:
                    item.pop("_area", None)
                result = {"faces": faces, "count": len(faces), "image_size": [w, h], "error": None}
            if cache_key is not None:
                self._cache[cache_key] = result
                self._cache.move_to_end(cache_key)
                while len(self._cache) > self._cache_limit:
                    self._cache.popitem(last=False)
            return result


def _cache_key_for_group(group, source):
    parts = [source]
    for asset in group.files:
        try:
            st = Path(asset.path).stat()
            parts.append((asset.path, st.st_mtime_ns, st.st_size))
        except OSError:
            parts.append((asset.path, 0, 0))
    return tuple(parts)


def detect_photo_eyes(library, scans, detector, photo_id, scan_id=None, source="auto", export_id=None):
    if source not in ("auto", "jpeg", "embedded", "rendered", "export"):
        raise ValueError("未知读取方式")
    if scan_id:
        if export_id:
            raise ValueError("来源照片不包含成片版本")
        group = scans.get(scan_id, {}).get(photo_id)
        if group is None:
            raise ValueError("来源照片已失效，请重新扫描")
    else:
        with library.journal.access.read():
            library._ready()
            if export_id:
                photo = library.catalog.photo(photo_id)
                target = next((a for a in photo["assets"] if a["id"] == export_id and a["kind"] == "export"), None)
                if target is None:
                    target = next((d for d in photo.get("detached_exports", []) if d["id"] == export_id), None)
                if target is None:
                    raise ValueError("指定的成片版本不存在")
                inside(library.root, target["path"])
                group = PhotoGroup(
                    photo["id"], "", photo["stem"], photo["captured_at"],
                    [FileAsset(id=target["id"], photo_id=photo["id"], kind="export", path=target["path"], sha256=target.get("sha256") or "")],
                )
            else:
                group = library.group(photo_id, prefer_export=source == "export")
                for asset in group.files:
                    inside(library.root, asset.path)
    cache_key = _cache_key_for_group(group, source)
    image = None
    try:
        image = decode(group)
        return detector.detect_image(image, cache_key=cache_key)
    except Exception as error:
        return {"faces": [], "count": 0, "image_size": [0, 0], "error": str(error)}
    finally:
        if image is not None:
            image.close()
