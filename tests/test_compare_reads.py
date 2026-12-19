"""Compare preview contracts: real pixels, source grants and library read locking."""
import base64
import hashlib
from io import BytesIO
from types import SimpleNamespace
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
from pianji.bridge import Bridge
from pianji.discovery import scan_source
from pianji.domain import FileAsset, PhotoGroup


def bridge_for_source(tmp_path):
    folder = tmp_path / 'SD'
    folder.mkdir()
    image = Image.new('RGB', (3600, 2400), 'red')
    exif = image.getexif()
    exif[274] = 6
    image.save(folder / 'photo.jpg', exif=exif)
    bridge = Bridge(tmp_path / 'config')
    group = scan_source(folder)[0]
    bridge._scans['granted'] = {group.id: group}
    return bridge, group, folder / 'photo.jpg'


def test_compare_jpeg_is_full_oriented_pixels_only_when_requested(tmp_path):
    bridge, group, path = bridge_for_source(tmp_path)
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    try:
        assert callable(getattr(bridge, 'get_compare_preview', None)), 'compare preview bridge is missing'
        small = bridge.get_compare_preview(group.id, 'granted')['data']
        full = bridge.get_compare_preview(group.id, 'granted', 'jpeg', True)['data']
        assert small['error'] is None and max(small['width'], small['height']) <= 2048
        assert (small['original_width'], small['original_height']) == (2400, 3600)
        assert small['original'] is False
        assert (full['width'], full['height']) == (2400, 3600)
        assert full['original'] is True and full['error'] is None
        with Image.open(BytesIO(base64.b64decode(full['url'].split(',')[1]))) as out:
            assert out.size == (2400, 3600)
        assert hashlib.sha256(path.read_bytes()).hexdigest() == before
    finally:
        bridge._close()


def test_compare_rejects_unknown_scan_photo_source_and_paths(tmp_path):
    bridge, group, path = bridge_for_source(tmp_path)
    try:
        assert callable(getattr(bridge, 'get_compare_preview', None)), 'compare preview bridge is missing'
        assert not bridge.get_compare_preview(group.id, 'unknown')['ok']
        assert not bridge.get_compare_preview(str(path), 'granted')['ok']
        assert not bridge.get_compare_preview(group.id, 'granted', 'anything')['ok']
        path.write_bytes(b'broken image')
        failure = bridge.get_compare_preview(group.id, 'granted', 'jpeg', True)['data']
        assert failure['url'] is None and failure['error'] and failure['original'] is False
    finally:
        bridge._close()


def test_compare_raw_original_never_uses_small_embedded_thumbnail(tmp_path, monkeypatch):
    import numpy as np
    raw_path = tmp_path / 'test.rw2'
    raw_path.write_bytes(b'RAW fixture stand-in')
    thumb = BytesIO()
    Image.new('RGB', (300, 200)).save(thumb, 'JPEG')
    class Raw:
        sizes = SimpleNamespace(width=3600, height=2400, flip=0)
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def extract_thumb(self): return SimpleNamespace(format=1, data=thumb.getvalue())
        def postprocess(self, **kwargs):
            assert kwargs.get('half_size') is False
            return np.zeros((2400, 3600, 3), dtype=np.uint8)
    monkeypatch.setitem(sys.modules, 'rawpy', SimpleNamespace(imread=lambda stream: Raw(), ThumbFormat=SimpleNamespace(JPEG=1)))
    bridge = Bridge(tmp_path / 'config')
    group = PhotoGroup('raw', str(tmp_path), 'raw', None, [FileAsset('file', 'raw', 'raw', str(raw_path))])
    bridge._scans['granted'] = {'raw': group}
    try:
        assert callable(getattr(bridge, 'get_compare_preview', None)), 'compare preview bridge is missing'
        normal = bridge.get_compare_preview('raw', 'granted', 'embedded')['data']
        assert (normal['width'], normal['height']) == (300, 200) and not normal['original']
        original = bridge.get_compare_preview('raw', 'granted', 'auto', True)['data']
        assert original['original'] and (original['width'], original['height']) == (3600, 2400)
        refused = bridge.get_compare_preview('raw', 'granted', 'embedded', True)['data']
        assert refused['url'] is None and refused['error'] and not refused['original']
        assert raw_path.read_bytes() == b'RAW fixture stand-in'
    finally:
        bridge._close()


def test_compare_library_read_lock_blocks_moves(tmp_path, monkeypatch):
    bridge, group, path = bridge_for_source(tmp_path)
    from pianji.library import Library
    bridge._lib = Library(tmp_path / 'library')
    bridge._lib.import_groups([group], 'event')
    photo_id = bridge._lib.catalog.photos()[0]['id']
    opened, release, moving = threading.Event(), threading.Event(), threading.Event()
    original_open = Image.open
    def hold(*args, **kwargs):
        image = original_open(*args, **kwargs)
        opened.set()
        assert release.wait(5)
        return image
    monkeypatch.setattr(Image, 'open', hold)
    try:
        assert callable(getattr(bridge, 'get_compare_preview', None)), 'compare preview bridge is missing'
        with ThreadPoolExecutor(max_workers=2) as pool:
            reading = pool.submit(bridge.get_compare_preview, photo_id, None, 'auto', True)
            assert opened.wait(5)
            def move():
                try: return bridge._lib.set_edited([photo_id], True)
                finally: moving.set()
            writing = pool.submit(move)
            try: assert not moving.wait(.2), 'compare decoder must hold the Library read lock'
            finally: release.set()
            assert reading.result()['data']['original']
            assert not writing.result()['errors']
    finally:
        release.set()
        bridge._close()

def test_compare_rejects_library_asset_redirect_outside_root(tmp_path):
    bridge, group, path = bridge_for_source(tmp_path)
    from pianji.library import Library
    bridge._lib = Library(tmp_path / 'library')
    bridge._lib.import_groups([group], 'event')
    photo_id = bridge._lib.catalog.photos()[0]['id']
    with bridge._lib.catalog.connect() as db:
        db.execute('UPDATE assets SET path=? WHERE photo_id=?', (str(path), photo_id))
    try:
        result = bridge.get_compare_preview(photo_id, original=True)
        assert not result['ok'], 'a catalog record cannot grant reads outside the current library'
        assert '范围' in result['error']['message']
    finally:
        bridge._close()

# RAW orientation is a pixel contract: swapping only reported dimensions is insufficient.
import pytest

@pytest.mark.parametrize('flip,expected_corner', [(5, (0, 128, 0)), (6, (0, 0, 255))])
@pytest.mark.parametrize('thumbnail', ['bitmap', 'jpeg', 'jpeg-exif'])
def test_compare_embedded_raw_pixels_follow_raw_orientation_once(tmp_path, monkeypatch, flip, expected_corner, thumbnail):
    import numpy as np
    raw_path = tmp_path / 'portrait.rw2'
    raw_path.write_bytes(b'portrait RAW stand-in')
    original = Image.new('RGB', (300, 200), 'yellow')
    original.paste('red', (0, 0, 150, 100))
    original.paste('green', (150, 0, 300, 100))
    original.paste('blue', (0, 100, 150, 200))
    encoded = BytesIO()
    exif = original.getexif()
    if thumbnail == 'jpeg-exif':
        exif[274] = 8 if flip == 5 else 6
    original.save(encoded, 'JPEG', exif=exif)
    class Raw:
        sizes = SimpleNamespace(width=3600, height=2400, flip=flip)
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def extract_thumb(self):
            return SimpleNamespace(format=2 if thumbnail == 'bitmap' else 1,
                                   data=np.asarray(original) if thumbnail == 'bitmap' else encoded.getvalue())
    monkeypatch.setitem(sys.modules, 'rawpy', SimpleNamespace(imread=lambda stream: Raw(), ThumbFormat=SimpleNamespace(JPEG=1)))
    bridge = Bridge(tmp_path / 'config')
    group = PhotoGroup('raw', str(tmp_path), 'portrait', None, [FileAsset('file', 'raw', 'raw', str(raw_path))])
    bridge._scans['granted'] = {'raw': group}
    try:
        result = bridge.get_compare_preview('raw', 'granted', 'embedded')['data']
        assert (result['original_width'], result['original_height']) == (2400, 3600)
        assert (result['width'], result['height']) == (200, 300), 'embedded pixels must match the portrait RAW orientation'
        with Image.open(BytesIO(base64.b64decode(result['url'].split(',')[1]))) as image:
            assert image.size == (200, 300)
            corner = image.getpixel((20, 20))
            assert max(abs(actual - expected) for actual, expected in zip(corner, expected_corner)) < 20, 'apply the RAW/EXIF orientation exactly once in the correct direction'
        assert raw_path.read_bytes() == b'portrait RAW stand-in'
    finally:
        bridge._close()

def test_export_original_matches_cover_instead_of_original_jpeg(tmp_path):
    bridge, group, _ = bridge_for_source(tmp_path)
    from pianji.library import Library
    bridge._lib = Library(tmp_path / 'library')
    bridge._lib.import_groups([group], 'event')
    photo_id = bridge._lib.catalog.photos()[0]['id']
    export = tmp_path / 'finished.jpg'
    Image.new('RGB', (2700, 1800), 'blue').save(export)
    bridge._lib.link_export(photo_id, export)
    cover_id = bridge._lib.catalog.photo(photo_id)['primary_export_id']
    Image.new('RGB', (1500, 1000), 'green').save(export)
    bridge._lib.link_export(photo_id, export)
    assert bridge.set_export_cover(photo_id, cover_id)['ok']
    try:
        result = bridge.get_compare_preview(photo_id, None, 'export', True)
        assert result['ok'], result
        full = result['data']
        assert full['original'] and (full['width'], full['height']) == (2700, 1800)
        with Image.open(BytesIO(base64.b64decode(full['url'].split(',')[1]))) as image:
            assert image.getpixel((100, 100))[2] > 200
    finally:
        bridge._close()
