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
  const page = await browser.newPage({ viewport: { width: 1040, height: 720 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const ok = data => ({ ok: true, data });
      window.pywebview = {
        api: {
          get_settings: async () => ok({ app_version: '0.24.0', library_available: true, library: 'C:/lib', photo_sorts: {}, review_filters: [] }),
          list_libraries: async () => ok([{ name: 'lib', path: 'C:/lib', current: true, available: true }]),
          list_activities: async () => ok([{ id: 'a1', name: '漫展' }]),
          list_people: async () => ok([{ id: 'p1', activity_id: 'a1', name: '小雨', role: null }]),
          list_identities: async () => ok([]),
          list_photos: async () => ok([{ id: 'ph1', stem: 'P100001', activity_id: 'a1', person_id: 'p1', captured_at: '2026-12-14T10:00:00', assets: [{ id: 'as1', kind: 'jpeg', path: 'C:/lib/P100001.JPG' }], identity_ids: [] }]),
          get_preview: async () => ok({ url: null, error: null }),
          get_photo_details: async () => ok({}),
          get_edit_task: async () => ok(null),
          review_state: async () => ok({ ratings: { ph1: 0 }, stacks: [], errors: [] }),
          rate_photos: async () => ok({ ratings: {}, stacks: [], errors: [] }),
          edit_stack: async () => ok({ ratings: {}, stacks: [], errors: [] }),
          suggest_stacks: async () => ok({ task_id: 't' }),
          save_review_filters: async f => ok(f),
          smart_albums: async () => ok([{ id: 'al1', name: '四星未修', rules: { stage: 'pending' } }]),
          library_maintenance: async action => {
            if (action === 'cache') return ok({ count: 2, bytes: 204800, removed: 0 });
            if (action === 'full') return ok({ path: 'C:/bk/完整备份', changed: 2 });
            return ok('C:/bk');
          },
        },
      };
    });

    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.locator('[data-view="library"]').click();
    await page.locator('#toggle-browse').click();
    await page.waitForFunction(() => document.querySelector('#culling-actions') && !document.querySelector('#culling-actions').hidden);

    // 1. Check 1040x720 reachability of toolbar, smart albums, and save-filter scope guidance
    for (const sel of ['#culling-controls', '#culling-actions', '#smart-albums', '#save-review-filter', '#choose-library']) {
      const box = await page.locator(sel).boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0, `${sel} must be visible at 1040x720`);
      assert.ok(box.x >= 0 && box.x + box.width <= 1042, `${sel} must fit within 1040px viewport`);
    }

    await page.locator('#save-review-filter').click();
    assert.match(await page.locator('#modal').innerText(), /跨照片库保存/);
    assert.match(await page.locator('#modal').innerText(), /智能相册/);
    await page.locator('#modal').getByRole('button', { name: '取消', exact: true }).click();

    // 2. Settings dialog shows dynamic version (never hardcoded v0.15.0)
    await page.locator('#settings').click();
    const settingsText = await page.locator('#modal').innerText();
    assert.match(settingsText, /0\.24\.0/);
    assert.doesNotMatch(settingsText, /0\.15\.0/);
    await page.locator('#modal').getByRole('button', { name: '取消', exact: true }).click();

    // 3. Maintenance panel under reduced motion shows changed-file notice cleanly
    await page.locator('#choose-library').click();
    await page.locator('#modal').getByRole('button', { name: '照片库维护', exact: true }).click();
    await page.locator('#modal').getByRole('button', { name: '完整备份…', exact: true }).click();
    await page.locator('#modal').getByText(/有 2 个文件的当前内容与最初登记哈希不同/).waitFor();
    await page.locator('#modal').getByRole('button', { name: '返回', exact: true }).click();
    await page.locator('#modal').getByRole('button', { name: '关闭', exact: true }).click();

    assert.deepEqual(errors, []);
    console.log('PASS v0.24.0 polish: 1040x720 reachability, filter/album scope guidance, dynamic version, reduced-motion maintenance notice');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
