const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.resolve(__dirname, '../pianji/ui');
const server = http.createServer((req, res) => {
  const file = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
  try {
    res.setHeader('Content-Type', { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' }[path.extname(file)] || 'text/plain');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404).end(); }
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.evaluate(async () => {
      const makePng = (w, h, color) => {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, w, h);
        return c.toDataURL('image/png');
      };
      window.imgs = {
        orig: makePng(800, 600, '#2a4d8f'),
        v1: makePng(800, 600, '#8f2a2a'),
        v2: makePng(800, 600, '#2a8f4d'),
        sd1: makePng(1200, 800, '#554477'),
        sd2: makePng(1200, 800, '#446655'),
      };
      window.calls = [];
      window.pywebview = {
        api: {
          get_export_preview: async (photoId, assetId) => {
            calls.push(['get_export_preview', photoId, assetId]);
            return {
              ok: true,
              data: {
                url: assetId === 'v2' ? imgs.v2 : imgs.v1,
                width: assetId === 'v2' ? 500 : 400,
                height: assetId === 'v2' ? 375 : 300,
                bytes: assetId === 'v2' ? 2097152 : 1048576,
                mtime: '2026-12-14 12:30',
                error: null,
              },
            };
          },
          set_export_note: async (photoId, assetId, note) => {
            calls.push(['set_export_note', photoId, assetId, note]);
            return { ok: true, data: { id: assetId, photo_id: photoId, note } };
          },
          set_export_cover: async (photoId, assetId) => {
            calls.push(['set_export_cover', photoId, assetId]);
            return { ok: true, data: true };
          },
          get_compare_preview: async (photoId, scanId, source, original, exportId) => {
            calls.push(['get_compare_preview', photoId, scanId, source, original, exportId]);
            const url = exportId === 'v2' ? imgs.v2 : exportId === 'v1' ? imgs.v1 : (scanId ? (photoId === 'sd1' ? imgs.sd1 : imgs.sd2) : imgs.orig);
            const w = scanId ? 1200 : 800, h = scanId ? 800 : 600;
            return { ok: true, data: { url, width: w, height: h, original_width: w, original_height: h, original: Boolean(original), error: null } };
          },
          get_preview: async (photoId, kind, scanId) => {
            const url = scanId ? (photoId === 'sd1' ? imgs.sd1 : imgs.sd2) : imgs.orig;
            return { ok: true, data: { url, error: null } };
          },
          detect_photo_eyes: async (photoId, scanId, source, exportId) => {
            calls.push(['detect_photo_eyes', photoId, scanId, source, exportId]);
            if (photoId === 'sd2' || photoId === 'p_noface') {
              return { ok: true, data: { faces: [], count: 0, image_size: [1200, 800], error: null } };
            }
            return {
              ok: true,
              data: {
                faces: [
                  { box: [0.2, 0.2, 0.2, 0.3], eyes: [[0.26, 0.3], [0.34, 0.3]], focus: [0.3, 0.3], eye_span: 0.08, confidence: 0.96 },
                  { box: [0.6, 0.25, 0.15, 0.2], eyes: [[0.64, 0.32], [0.70, 0.32]], focus: [0.67, 0.32], eye_span: 0.06, confidence: 0.91 },
                ],
                count: 2,
                image_size: [1200, 800],
                error: null,
              },
            };
          },
        },
      };

      const { state } = await import('./store.js');
      const { createExportVersions } = await import('./features/export-versions.js');
      const { setupCompare } = await import('./features/compare.js');
      const { setupViewer, openViewer } = await import('./viewer.js');
      const { setupContextMenu } = await import('./context-menu.js');

      state.busy = false;
      state.view = 'library';
      window.photo = {
        id: 'p1',
        stem: 'P1004821',
        activity_id: 'a1',
        person_id: 'per1',
        primary_export_id: 'v1',
        latest_export_id: 'v2',
        assets: [
          { id: 'raw1', kind: 'jpeg', path: 'C:/lib/P1004821.JPG' },
          { id: 'v1', kind: 'export', path: 'C:/lib/P1004821_v1.jpg', version: 1, note: '初版', created_at: '2026-12-14 11:00' },
          { id: 'v2', kind: 'export', path: 'C:/lib/P1004821_v2.jpg', version: 2, note: '', created_at: '2026-12-14 12:30' },
        ],
        detached_exports: [],
      };
      window.photoNoExport = {
        id: 'p_noface',
        stem: 'P1004822',
        activity_id: 'a1',
        person_id: 'per1',
        assets: [{ id: 'raw2', kind: 'jpeg', path: 'C:/lib/P1004822.JPG' }],
        detached_exports: [],
      };
      state.photos = [photo, photoNoExport];
      state.activity = 'a1';
      state.person = 'per1';

      window.compare = setupCompare({ refresh: async () => { calls.push(['refresh']); } });
      window.openViewer = openViewer;
      setupViewer({ selection: () => {}, closed: () => {} });
      setupContextMenu({
        trash: () => {},
        compareVersions: (p, opts) => compare.openVersions(p, opts),
      }, () => {});

      const sec = createExportVersions(photo, {
        refresh: async () => {},
        start: async () => ({ status: 'succeeded' }),
        compareVersions: (p, opts) => compare.openVersions(p, opts),
      });
      document.querySelector('#inspector').replaceChildren(sec);
    });

    // 1. Verify export version thumbnails, metadata, and inline note save
    await page.waitForFunction(() => document.querySelector('.export-latest .export-thumb img') !== null);
    const metaText = await page.locator('.export-latest .export-meta').innerText();
    assert.match(metaText, /500×375/);
    assert.match(metaText, /2 MB/);
    const noteInput = page.locator('.export-latest .export-note-input');
    await noteInput.fill('暖色皮肤微调');
    await noteInput.press('Enter');
    await page.waitForFunction(() => calls.some(c => c[0] === 'set_export_note' && c[3] === '暖色皮肤微调'));

    // 2. Open original-vs-export split slider compare from inspector
    await page.locator('.export-compare-bar button[data-action="compare-original"]').click();
    await page.waitForFunction(() => document.querySelector('#compare').open && document.querySelector('.compare-layer-b')?.hidden === false);
    assert.equal(await page.locator('.compare-badge-a').innerText(), '原片');
    assert.match(await page.locator('.compare-badge-b').innerText(), /版本 2/);
    await page.locator('.compare-split-handle').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.compare-split-handle').getAttribute('aria-valuenow'), '54');

    // Switch to quick toggle mode & flip + set cover
    await page.locator('#compare-version-mode').selectOption('toggle');
    await page.waitForFunction(() => document.querySelector('#compare-flip').hidden === false);
    const beforeHidden = await page.locator('.compare-layer-b-wrap').evaluate(n => n.hidden);
    assert.equal(beforeHidden, false);
    await page.locator('#compare-flip').click();
    const afterHidden = await page.locator('.compare-layer-b-wrap').evaluate(n => n.hidden);
    assert.equal(afterHidden, true);
    await page.locator('#compare-flip').click(); // back to v2
    await page.locator('#compare-set-cover').click();
    await page.waitForFunction(() => calls.some(c => c[0] === 'set_export_cover' && c[2] === 'v2'));
    assert.equal(await page.locator('#compare-set-cover').innerText(), '已是当前封面');

    // Switch to side-by-side multi-version compare
    await page.locator('#compare-version-mode').selectOption('side');
    await page.waitForFunction(() => document.querySelectorAll('.compare-panel').length >= 3);
    assert.equal(await page.locator('#compare-sync').isChecked(), true);
    await page.locator('#compare-close').click();

    // 3. Single-photo eye focus in #viewer on SD scan (multi-face + no-face fallback)
    await page.evaluate(async () => {
      const { state } = await import('./store.js');
      state.view = 'sd';
      state.scanId = 'scan-1';
      state.sourcePhotos = [
        { id: 'sd1', stem: 'P100001', assets: [{ id: 'a1', kind: 'jpeg', path: 'SD:/P100001.JPG' }] },
        { id: 'sd2', stem: 'P100002', assets: [{ id: 'a2', kind: 'jpeg', path: 'SD:/P100002.JPG' }] },
      ];
      await openViewer('sd1');
    });
    await page.waitForFunction(() => document.querySelector('#viewer').open && document.querySelector('#viewer-eye').disabled === false);
    await page.locator('#viewer-eye').click();
    await page.waitForFunction(() => document.querySelector('#viewer-eye-next').hidden === false);
    assert.equal(await page.locator('#viewer-eye-next').innerText(), '下一人脸 (1/2)');
    assert.ok(await page.evaluate(() => calls.some(c => c[0] === 'detect_photo_eyes' && c[1] === 'sd1' && c[2] === 'scan-1')));
    await page.locator('#viewer-eye-next').click();
    assert.equal(await page.locator('#viewer-eye-next').innerText(), '下一人脸 (2/2)');

    // Step to sd2 (no faces): image stays visible, toast informs gently
    await page.locator('#viewer-next').click();
    await page.waitForFunction(() => document.querySelector('#viewer-name').textContent === 'P100002' && document.querySelector('#viewer-eye-next').hidden === true);
    await page.locator('#viewer-eye').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('未检测到人脸或眼部'));
    assert.equal(await page.locator('#viewer-image').evaluate(n => n.hidden), false);
    await page.locator('#viewer-close').click();

    // 4. Multi-photo eye focus in #compare
    await page.evaluate(async () => {
      const { state } = await import('./store.js');
      compare.open(state.sourcePhotos, { scanId: 'scan-1', initialId: 'sd1' });
    });
    await page.waitForFunction(() => document.querySelector('#compare').open && document.querySelectorAll('.compare-panel img:not([hidden])').length === 2);
    await page.locator('#compare-eye').click();
    await page.waitForFunction(() => document.querySelector('.compare-message').textContent.includes('已对焦 1 张照片的眼部'));
    assert.equal(await page.locator('#compare-eye-next').innerText(), '下一人脸 (1/2)');
    await page.locator('#compare-close').click();

    console.log('PASS v0.19.0 review: export thumbs/meta/notes, split/toggle/side version compare, viewer & compare eye focus');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
