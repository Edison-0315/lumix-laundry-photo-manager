"""Read-only comparison images. Authorization and executor remain owned by Bridge."""
import base64
from io import BytesIO
from PIL import Image, ImageOps
from ..paths import inside


def _raw_image(asset, source, original):
    import rawpy
    with open(asset.path, 'rb') as stream, rawpy.imread(stream) as raw:
        dimensions = (raw.sizes.width, raw.sizes.height)
        if raw.sizes.flip in (5, 6):
            dimensions = dimensions[::-1]
        if source == 'embedded' or (source == 'auto' and not original):
            try:
                thumb = raw.extract_thumb()
                exif_oriented = False
                if thumb.format == rawpy.ThumbFormat.JPEG:
                    with Image.open(BytesIO(thumb.data)) as embedded:
                        exif_oriented = embedded.getexif().get(274, 1) in range(2, 9)
                        image = ImageOps.exif_transpose(embedded).convert('RGB')
                else:
                    image = Image.fromarray(thumb.data).convert('RGB')
                # LibRaw's bitmap and many JPEG thumbnails retain sensor order.
                # JPEG EXIF is applied above exactly once; already-upright JPEGs
                # without EXIF need no additional quarter turn.
                rotation = {3: Image.Transpose.ROTATE_180,
                            5: Image.Transpose.ROTATE_90,
                            6: Image.Transpose.ROTATE_270}.get(raw.sizes.flip)
                upright = ((image.width > image.height) == (dimensions[0] > dimensions[1])
                           and image.width != image.height)
                if rotation is not None and not exif_oriented and (raw.sizes.flip == 3 or not upright):
                    rotated = image.transpose(rotation)
                    image.close()
                    image = rotated
                if original and image.size != dimensions:
                    image.close()
                    raise ValueError('内嵌预览不是 RAW 原始像素；请选择 RAW 渲染')
                return image, dimensions
            except Exception:
                if source == 'embedded':
                    raise
        image = Image.fromarray(raw.postprocess(use_camera_wb=True, half_size=not original, output_bps=8))
        if original and image.size != dimensions:
            image.close()
            raise ValueError('RAW 解码尺寸与原始尺寸不符，无法提供原始像素')
        return image, dimensions


def _read_group(group, source, original):
    errors = []
    for asset in sorted(group.files, key=lambda item: item.kind != 'jpeg'):
        if asset.kind not in ('jpeg', 'raw', 'export'):
            continue
        if source == 'jpeg' and asset.kind not in ('jpeg', 'export'):
            continue
        if source in ('embedded', 'rendered') and asset.kind != 'raw':
            continue
        image = None
        try:
            if asset.kind == 'raw':
                image, dimensions = _raw_image(asset, source, original)
            else:
                with Image.open(asset.path) as file:
                    # Capture full oriented dimensions before any draft/thumbnail decode.
                    dimensions = file.size[::-1] if file.getexif().get(274) in (5, 6, 7, 8) else file.size
                    if not original:
                        file.draft('RGB', (2048, 2048))
                    image = ImageOps.exif_transpose(file).convert('RGB')
            if original and image.size != dimensions:
                raise ValueError('解码尺寸与原始尺寸不符')
            if not original:
                image.thumbnail((2048, 2048), Image.Resampling.LANCZOS, reducing_gap=3.0)
            encoded = BytesIO()
            image.save(encoded, 'JPEG', quality=92)
            return {'url': 'data:image/jpeg;base64,' + base64.b64encode(encoded.getvalue()).decode(),
                    'width': image.width, 'height': image.height,
                    'original_width': dimensions[0], 'original_height': dimensions[1],
                    'original': bool(original), 'error': None}
        except Exception as error:
            errors.append(f'{asset.path}: {error}')
        finally:
            if image is not None:
                image.close()
    return {'url': None, 'width': 0, 'height': 0, 'original_width': 0, 'original_height': 0,
            'original': False, 'error': '\n'.join(errors) or '没有可用于此读取方式的照片文件'}


def get_compare_preview(library, scans, photo_id, scan_id=None, source='auto', original=False, export_id=None):
    if source not in ('auto', 'jpeg', 'embedded', 'rendered', 'export'):
        raise ValueError('未知比较读取方式')
    if not isinstance(original, bool):
        raise ValueError('原始像素选项必须为布尔值')
    if scan_id:
        if export_id:
            raise ValueError('来源照片不包含成片版本')
        group = scans.get(scan_id, {}).get(photo_id)
        if group is None:
            raise ValueError('来源照片已失效，请重新扫描')
        return _read_group(group, source, original)
    with library.journal.access.read():
        library._ready()
        if export_id:
            from ..domain import FileAsset, PhotoGroup
            photo = library.catalog.photo(photo_id)
            target = next((a for a in photo['assets'] if a['id'] == export_id and a['kind'] == 'export'), None)
            if target is None:
                target = next((d for d in photo.get('detached_exports', []) if d['id'] == export_id), None)
            if target is None:
                raise ValueError('指定的成片版本不存在')
            inside(library.root, target['path'])
            group = PhotoGroup(
                photo['id'], '', photo['stem'], photo['captured_at'],
                [FileAsset(id=target['id'], photo_id=photo['id'], kind='export', path=target['path'], sha256=target.get('sha256') or '')],
            )
            return _read_group(group, 'auto', original)
        group = library.group(photo_id, prefer_export=source == 'export')
        for asset in group.files:
            inside(library.root, asset.path)
        return _read_group(group, source, original)
