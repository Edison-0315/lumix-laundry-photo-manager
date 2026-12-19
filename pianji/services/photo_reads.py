"""Preview and EXIF reads. Caller owns the executor, cache and scan registry."""

import base64
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from PIL import Image
from ..domain import FileAsset, PhotoGroup
from ..paths import inside


def get_preview(library, cache, scans, photo_id, kind="thumb", scan_id=None):
    if kind not in ("thumb", "preview", "export", "export-thumb"):
        raise ValueError("未知预览类型")
    if scan_id:
        group = scans.get(scan_id, {}).get(photo_id)
        if not group:
            raise ValueError("来源照片已失效，请重新扫描")
        result = cache.get(group, 640 if kind in ("thumb", "export-thumb") else 4096)
    else:
        with library.journal.access.read():
            library._ready()
            group = library.group(
                photo_id, prefer_export=kind in ("export", "export-thumb")
            )
            result = cache.get(
                group, 640 if kind in ("thumb", "export-thumb") else 4096
            )
    if result.error:
        return {"url": None, "error": result.error}
    return {
        "url": "data:image/jpeg;base64," + base64.b64encode(result.content).decode(),
        "error": None,
    }


def get_export_preview(library, cache, photo_id, asset_id, kind="thumb"):
    if kind not in ("thumb", "preview"):
        raise ValueError("未知成片预览类型")
    with library.journal.access.read():
        library._ready()
        photo = library.catalog.photo(photo_id)
        target = next((a for a in photo["assets"] if a["id"] == asset_id and a["kind"] == "export"), None)
        if target is None:
            target = next((d for d in photo.get("detached_exports", []) if d["id"] == asset_id), None)
        if target is None:
            raise ValueError("成片版本不存在或不属于当前照片")
        path = Path(inside(library.root, target["path"]))
        width = height = 0
        file_bytes = None
        mtime = ""
        try:
            st = path.stat()
            file_bytes = st.st_size
            mtime = datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M")
            with Image.open(path) as im:
                orient = im.getexif().get(274)
                width, height = im.size[::-1] if orient in (5, 6, 7, 8) else im.size
        except OSError:
            pass
        group = PhotoGroup(
            photo["id"], "", photo["stem"], photo["captured_at"],
            [FileAsset(id=target["id"], photo_id=photo["id"], kind="export", path=str(path), sha256=target.get("sha256") or "")],
        )
        result = cache.get(group, 320 if kind == "thumb" else 2048)
    if result.error:
        return {"url": None, "width": width, "height": height, "bytes": file_bytes, "mtime": mtime, "error": result.error}
    return {
        "url": "data:image/jpeg;base64," + base64.b64encode(result.content).decode(),
        "width": width,
        "height": height,
        "bytes": file_bytes,
        "mtime": mtime,
        "error": None,
    }


def get_photo_details(library, scans, photo_id, scan_id=None):
    from ..metadata import photo_details

    if scan_id:
        group = scans.get(scan_id, {}).get(photo_id)
        if not group:
            raise ValueError("来源照片已失效，请重新扫描")
        return photo_details([asdict(a) for a in group.files], group.captured_at)
    with library.journal.access.read():
        library._ready()
        photo = library.catalog.photo(photo_id)
        for asset in photo["assets"]:
            inside(library.root, asset["path"])
        from .edit_tracking import tracked
        details = photo_details(photo["assets"], photo["captured_at"])
        details["tracked"] = tracked(library, photo)
        return details
