"""Local burst sharpness analysis and conservative recommendation hints.

Strictly read-only on SD sources and library files. Never auto-deletes or rejects photos.
"""
import math
from pathlib import Path
import numpy as np
from ..paths import inside
from ..previews import decode


def _laplacian_var(gray_arr):
    import cv2
    if gray_arr.size < 64:
        return 0.0
    return float(cv2.Laplacian(gray_arr, cv2.CV_64F).var())


def _score_from_lap(lap):
    if lap <= 0:
        return 0
    return int(max(0, min(100, round(100.0 * math.log1p(lap) / math.log1p(900.0)))))


def _analyze_image(image, detector, cache_key):
    import cv2
    work = image.copy()
    work.thumbnail((1024, 1024))
    w, h = work.width, work.height
    if w < 16 or h < 16:
        return {"sharpness": 0, "blurry": False, "face_count": 0, "reason": "尺寸过小"}

    rgb = np.asarray(work)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    full_lap = _laplacian_var(gray)

    face_res = detector.detect_image(work, cache_key=cache_key) if detector is not None else {"faces": []}
    faces = face_res.get("faces") or []

    if faces:
        fx, fy, fw, fh = faces[0]["box"]
        x0 = max(0, int(fx * w))
        y0 = max(0, int(fy * h))
        x1 = min(w, int((fx + fw) * w))
        y1 = min(h, int((fy + fh) * h))
        # Focus on upper 65% of main face box (eyes/brow region) when large enough
        ey1 = max(y0 + 12, int(y0 + (y1 - y0) * 0.65))
        roi = gray[y0:min(y1, ey1), x0:x1]
        face_lap = _laplacian_var(roi) if roi.size >= 144 else full_lap
        effective_lap = face_lap * 0.75 + full_lap * 0.25
        mean_luma = float(roi.mean()) if roi.size >= 144 else float(gray.mean())
    else:
        mx0, mx1 = int(w * 0.2), int(w * 0.8)
        my0, my1 = int(h * 0.2), int(h * 0.8)
        center = gray[my0:my1, mx0:mx1]
        center_lap = _laplacian_var(center) if center.size >= 144 else full_lap
        effective_lap = center_lap * 0.7 + full_lap * 0.3
        mean_luma = float(center.mean()) if center.size >= 144 else float(gray.mean())

    sharpness = _score_from_lap(effective_lap)
    blurry = bool(effective_lap < 28.0)

    if blurry:
        reason = "眼部疑似失焦或手抖" if faces else "画面疑似失焦或手抖"
    elif mean_luma > 238.0:
        reason = "高光偏曝，建议检查细节"
    elif mean_luma < 24.0:
        reason = "画面偏暗，建议检查噪点"
    else:
        reason = "局部清晰度较高（仅供参考，建议 100% 核对眼部）" if faces else "主体清晰度较高（仅供参考）"

    return {
        "sharpness": sharpness,
        "blurry": blurry,
        "face_count": len(faces),
        "reason": reason,
    }


def _cache_key(group):
    parts = ["burst"]
    for asset in group.files:
        try:
            st = Path(asset.path).stat()
            parts.append((asset.path, st.st_mtime_ns, st.st_size))
        except OSError:
            parts.append((asset.path, 0, 0))
    return tuple(parts)


def analyze_burst_quality(
    library,
    scans,
    detector,
    photo_ids,
    scan_id=None,
    stacks=None,
    cancel=lambda: False,
    progress=lambda n, t, m: None,
):
    unique_ids = list(dict.fromkeys(photo_ids or []))
    scores = {}
    total = len(unique_ids)
    cancelled = False

    for idx, pid in enumerate(unique_ids, 1):
        if cancel():
            cancelled = True
            break
        try:
            if scan_id:
                group = scans.get(scan_id, {}).get(pid)
                if group is None:
                    continue
            else:
                with library.journal.access.read():
                    library._ready()
                    group = library.group(pid, prefer_export=False)
                    for asset in group.files:
                        inside(library.root, asset.path)
            im = None
            try:
                im = decode(group)
                info = _analyze_image(im, detector, _cache_key(group))
                info["recommended"] = False
                info["stack_id"] = None
                scores[pid] = info
            finally:
                if im is not None:
                    im.close()
        except Exception:
            continue
        finally:
            progress(idx, max(1, total), f"正在分析清晰度 ({idx}/{total})")

    recommended_ids = []
    if stacks:
        for stack in stacks:
            members = [mid for mid in (stack.get("member_ids") or []) if mid in scores]
            if len(members) < 2:
                continue
            best = max(
                members,
                key=lambda mid: (
                    0 if scores[mid]["blurry"] else 1,
                    1 if scores[mid]["face_count"] > 0 else 0,
                    scores[mid]["sharpness"],
                ),
            )
            scores[best]["recommended"] = True
            scores[best]["stack_id"] = stack.get("id")
            if not scores[best]["blurry"]:
                scores[best]["reason"] = "组内推荐 · " + scores[best]["reason"]
            recommended_ids.append(best)

    blurry_ids = [pid for pid, info in scores.items() if info["blurry"]]
    return {
        "scores": scores,
        "recommended_ids": recommended_ids,
        "blurry_ids": blurry_ids,
        "total": len(scores),
        "cancelled": cancelled,
    }
