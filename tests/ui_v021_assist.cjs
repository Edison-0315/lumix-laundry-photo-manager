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
    await page.addInitScript(() => {
      const ok = data => ({ ok: true, data });
      const makePng = color => {
        const c = document.createElement('canvas'); c.width = 160; c.height = 120;
        const ctx = c.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 160, 120);
        return c.toDataURL('image/png');
      };
      window.calls = [];
      const stacks = [
        { id: 's1', member_ids: ['p1', 'p2'], cover_id: 'p1', manual: false },
        { id: 's2', member_ids: ['p3', 'p4'], cover_id: 'p3', manual: false },
      ];
      let reviewItems = [
        {
          photo_id: 'p1',
          stem: 'P100001',
          person_id: 'unclass',
          person_name: '待分类',
          person_role: 'unclassified',
          manual_person: false,
          reason: '待分类',
          faces: [
            { id: 'f1', box: [0.2, 0.2, 0.25, 0.35], confidence: 0.94, ignored: false, candidates: [{ person_id: 'per1', name: '小雨', score: 92 }] },
            { id: 'f2', box: [0.7, 0.15, 0.12, 0.15], confidence: 0.72, ignored: false, candidates: [] },
          ],
          candidates: [{ person_id: 'per1', name: '小雨', score: 92 }],
        },
      ];
      const photos = [
        { id: 'p1', stem: 'P100001', activity_id: 'a1', person_id: 'unclass', captured_at: '2026-12-14T10:00:01', assets: [{ id: 'a1', kind: 'jpeg', path: 'C:/lib/P100001.JPG' }], identity_ids: [] },
        { id: 'p2', stem: 'P100002', activity_id: 'a1', person_id: 'unclass', captured_at: '2026-12-14T10:00:02', assets: [{ id: 'a2', kind: 'jpeg', path: 'C:/lib/P100002.JPG' }], identity_ids: [] },
        { id: 'p3', stem: 'P100003', activity_id: 'a1', person_id: 'unclass', captured_at: '2026-12-14T10:01:01', assets: [{ id: 'a3', kind: 'jpeg', path: 'C:/lib/P100003.JPG' }], identity_ids: [] },
        { id: 'p4', stem: 'P100004', activity_id: 'a1', person_id: 'unclass', captured_at: '2026-12-14T10:01:02', assets: [{ id: 'a4', kind: 'jpeg', path: 'C:/lib/P100004.JPG' }], identity_ids: [] },
      ];
      const tasks = {};
      window.pywebview = {
        api: {
          get_settings: async () => ok({ library_available: true, library: 'C:/lib', photo_sorts: {}, review_filters: [], smart_albums: [] }),
          list_activities: async () => ok([{ id: 'a1', name: '漫展A' }]),
          list_people: async () => ok([
            { id: 'per1', activity_id: 'a1', name: '小雨', role: null },
            { id: 'unclass', activity_id: 'a1', name: '待分类', role: 'unclassified' },
          ]),
          list_identities: async () => ok([]),
          list_photos: async () => ok(photos),
          get_preview: async () => ok({ url: makePng('#354866'), error: null }),
          get_photo_details: async () => ok({}),
          get_edit_task: async () => ok(null),
          review_state: async () => ok({ ratings: { p1: 0, p2: 0, p3: 0, p4: 0 }, stacks, errors: [] }),
          rate_photos: async () => ok({ ratings: {}, stacks, errors: [] }),
          edit_stack: async () => ok({ ratings: {}, stacks, errors: [] }),
          suggest_stacks: async () => ok({ task_id: 't_suggest' }),
          save_review_filters: async (f) => ok(f),
          analyze_burst_quality: async (ids, scanId, st) => {
            calls.push(['analyze_burst_quality', ids, scanId, st?.length || 0]);
            tasks['t_qual'] = {
              status: 'succeeded',
              done: ids.length,
              total: ids.length,
              message: '分析完成',
              result: {
                scores: {
                  p1: { sharpness: 88, blurry: false, recommended: true, face_count: 1, stack_id: 's1', reason: '组内推荐 · 眼部清晰' },
                  p2: { sharpness: 14, blurry: true, recommended: false, face_count: 1, stack_id: null, reason: '眼部疑似失焦或手抖' },
                  p3: { sharpness: 82, blurry: false, recommended: true, face_count: 1, stack_id: 's2', reason: '组内推荐 · 主体清晰' },
                  p4: { sharpness: 50, blurry: false, recommended: false, face_count: 0, stack_id: null, reason: '主体清晰' },
                },
                recommended_ids: ['p1', 'p3'],
                blurry_ids: ['p2'],
                total: 4,
                cancelled: false,
              },
            };
            return ok({ task_id: 't_qual' });
          },
          get_task: async (id) => ok(tasks[id] || { status: 'succeeded', result: {} }),
          list_face_review: async (actId) => {
            calls.push(['list_face_review', actId]);
            return ok({ activity_id: actId, items: reviewItems, people: [{ id: 'per1', name: '小雨', has_embedding: true }] });
          },
          ignore_background_face: async (photoId, faceId, ignored) => {
            calls.push(['ignore_background_face', photoId, faceId, ignored]);
            const f = reviewItems[0].faces.find(x => x.id === faceId);
            if (f) f.ignored = ignored;
            return ok({ photo_id: photoId, face_id: faceId, ignored, active_faces: 1 });
          },
          add_person_reference: async (actId, personId, photoId) => {
            calls.push(['add_person_reference', actId, personId, photoId]);
            return ok({ activity_id: actId, person_id: personId, photo_id: photoId, updated: true });
          },
          set_person: async (ids, personId) => {
            calls.push(['set_person', ids, personId]);
            tasks['t_set'] = { status: 'succeeded', result: { moved: ids.length, errors: [] } };
            return ok({ task_id: 't_set' });
          },
        },
      };
    });

    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.locator('[data-view="library"]').click();
    await page.locator('#toggle-browse').click(); // flat photos in activity
    await page.waitForFunction(() => document.querySelectorAll('.photo').length === 4);

    // 1. Trigger burst quality analysis & verify badges (no auto-selection or deletion)
    await page.locator('#analyze-quality').click();
    await page.waitForFunction(() => document.querySelector('.photo[data-id="p1"] .quality-chip.recommended') !== null);
    assert.equal(await page.locator('.photo[data-id="p1"] .quality-chip').innerText(), '推荐');
    assert.equal(await page.locator('.photo[data-id="p2"] .quality-chip.blurry').innerText(), '疑似模糊');
    assert.equal(await page.locator('.photo').count(), 4);

    // 2. Fold candidate stacks, enter s1, and use 「下一组」/「上一组」
    await page.locator('#stack-mode').selectOption('groups');
    await page.waitForFunction(() => document.querySelectorAll('.stack-card').length === 2);
    await page.locator('.stack-card[data-stack-id="s1"]').dblclick();
    await page.waitForFunction(() => document.querySelectorAll('.photo').length === 2 && !document.querySelector('#stack-next').hidden);
    assert.equal(await page.locator('#stack-prev').isDisabled(), true);
    assert.equal(await page.locator('#stack-next').isDisabled(), false);
    await page.locator('#stack-next').click();
    await page.waitForFunction(() => document.querySelector('.photo[data-id="p3"]') !== null);
    assert.equal(await page.locator('#stack-prev').isDisabled(), false);
    assert.equal(await page.locator('#stack-next').isDisabled(), true);

    // 3. Open Face Review workbench: ignore passerby, add reference, assign candidate
    await page.locator('#face-review').click();
    await page.waitForFunction(() => document.querySelector('.face-review-item[data-photo-id="p1"]') !== null);
    await page.locator('.face-review-item button[data-face-id="f2"]').click();
    await page.waitForFunction(() => calls.some(c => c[0] === 'ignore_background_face' && c[2] === 'f2' && c[3] === true));
    await page.locator('.face-review-item button[data-action="add-reference"]').click();
    await page.waitForFunction(() => calls.some(c => c[0] === 'add_person_reference' && c[2] === 'per1' && c[3] === 'p1'));
    await page.locator('.face-review-item button[data-candidate-person="per1"]').click();
    await page.waitForFunction(() => calls.some(c => c[0] === 'set_person' && c[2] === 'per1'));

    console.log('PASS v0.21.0 assist: sharpness badges, burst group prev/next, face review workbench (ignore passerby, reference, candidate assign)');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
