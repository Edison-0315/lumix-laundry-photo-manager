// Real application modules, with only the native bridge replaced.
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const artifact = require('./helpers/artifact.cjs');

const root = path.resolve(__dirname, '../pianji/ui');
const server = http.createServer((req, res) => {
  const file = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
  try {
    res.setHeader(
      'Content-Type',
      { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' }[path.extname(file)] || 'application/octet-stream',
    );
    res.end(fs.readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const failures = [];

  async function check(name, fn) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.addInitScript(() => {
      const ok = data => ({ ok: true, data });
      const makeSvg = (id, kind, tag) =>
        'data:image/svg+xml,' +
        encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${kind === 'preview' ? 1600 : 400}" height="${kind === 'preview' ? 1200 : 300}"><rect width="100%" height="100%" fill="#334858"/><text x="40" y="120" font-size="48" fill="white">${id}:${kind}:${tag}</text></svg>`,
        );
      const makePhotos = (count, source = false) =>
        Array.from({ length: count }, (_, i) => {
          const id = (source ? 's' : 'p') + i;
          const stem = 'LUMIX_' + String(i).padStart(4, '0');
          const file = { id: 'f_' + id, kind: i % 4 === 0 ? 'raw' : 'jpeg', path: (source ? 'F:/DCIM/' : 'C:/lib/') + stem + '.jpg' };
          return source
            ? { id, stem, relative_dir: '100PANA', captured_at: `2026-11-${String((i % 20) + 1).padStart(2, '0')}T12:00:00`, files: [file] }
            : { id, stem, activity_id: 'a', person_id: i % 2 ? 'm1' : 'm0', rating: 0, edited: 0, captured_at: `2026-11-${String((i % 20) + 1).padStart(2, '0')}T12:00:00`, assets: [file] };
        });

      window.fixture = {
        tag: 'v1',
        scanCount: 0,
        previewCalls: [],
        heldPreviews: new Map(),
        failPreviewId: null,
        activities: [{ id: 'a', name: '秋日漫展' }],
        people: [
          { id: 'm0', activity_id: 'a', name: '小雨' },
          { id: 'm1', activity_id: 'a', name: '阿青' },
        ],
        photos: makePhotos(200, false),
        sourcePhotos: makePhotos(200, true),
        makePhotos,
        ratings: [],
      };

      window.pywebview = {
        api: {
          get_settings: async () => ok({ library_available: true, library: 'C:/lib', thumbnail_size: 240, review_filters: [] }),
          save_settings: async v => ok(v),
          list_activities: async () => ok(fixture.activities),
          list_people: async id => ok(fixture.people.filter(row => row.activity_id === id)),
          list_photos: async () => ok(fixture.photos),
          list_identities: async () => ok([]),
          choose_source: async () => ok({ token: 'tok', name: 'SD', path: 'F:/DCIM' }),
          scan: async () => {
            fixture.scanCount++;
            return ok({ task_id: 'scan_' + fixture.scanCount });
          },
          get_task: async id =>
            ok({
              id,
              status: 'succeeded',
              errors: [],
              result: id.startsWith('scan_') ? { scan_id: id, photos: fixture.sourcePhotos, cancelled: false } : {},
            }),
          get_preview: async (id, kind, scanId) => {
            fixture.previewCalls.push({ id, kind, scanId: scanId || null, tag: fixture.tag });
            const key = `${id}:${kind}`;
            if (fixture.heldPreviews.has(key)) {
              const gate = fixture.heldPreviews.get(key);
              return new Promise((resolve, reject) => {
                gate.resolve = () => {
                  fixture.heldPreviews.delete(key);
                  if (fixture.failPreviewId === id && kind === 'preview') resolve(ok({ url: null, error: '损坏文件' }));
                  else resolve(ok({ url: makeSvg(id, kind, fixture.tag), error: null }));
                };
                gate.reject = err => {
                  fixture.heldPreviews.delete(key);
                  reject(err);
                };
              });
            }
            if (fixture.failPreviewId === id && kind === 'preview') {
              return ok({ url: null, error: '损坏文件' });
            }
            return ok({ url: makeSvg(id, kind, fixture.tag), error: null });
          },
          get_photo_details: async () => ok({ files: [], camera: 'DC-S5M2' }),
          get_compare_preview: async id =>
            ok({
              url: makeSvg(id, 'original', fixture.tag),
              width: 1600,
              height: 1200,
              original_width: 1600,
              original_height: 1200,
              original: true,
              error: null,
            }),
          review_state: async () => ok({ ratings: {}, stacks: [], errors: [] }),
          rate_photos: async (ids, value) => {
            fixture.ratings.push([ids, value]);
            return ok({ ratings: {}, stacks: [] });
          },
          edit_stack: async () => ok({ ratings: {}, stacks: [] }),
          suggest_stacks: async () => ok({ task_id: 'suggest' }),
          save_review_filters: async rows => ok(rows),
          set_edited: async () => ok({ task_id: 'edit_op' }),
        },
      };
    });

    try {
      await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);
      await p.locator('#activities [data-activity="a"]').waitFor({ state: 'attached' });
      await p.evaluate(async () => {
        window.state = (await import('/store.js')).state;
      });
      await p.waitForTimeout(250);
      await fn(p);
      assert.deepEqual(errors, []);
      console.log('PASS v0.16 ' + name);
    } catch (e) {
      failures.push(name + ': ' + e.message);
      console.error('FAIL v0.16 ' + name + ': ' + e.message);
      await p.screenshot({ path: artifact('v016-' + name.replace(/\W+/g, '-') + '.png') });
    } finally {
      await p.close();
    }
  }

  await check('top navigation remembers scroll per entry while keeping 0.15.4 filter reset rules', async p => {
    await p.locator('#choose-source').click();
    await p.locator('#source-folders .side-item').last().click();
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo').length === 200 && !document.querySelector('#gallery').hasAttribute('aria-busy'));
    await p.evaluate(() => {
      document.querySelector('#gallery').scrollTop = 1250;
    });
    const sdScroll = await p.locator('#gallery').evaluate(n => n.scrollTop);
    assert(sdScroll > 1000, 'SD grid must be scrollable');

    await p.locator('#all-photos').click();
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo').length === 200 && !document.querySelector('#gallery').hasAttribute('aria-busy'));
    await p.evaluate(() => {
      document.querySelector('#gallery').scrollTop = 1750;
    });
    const allScroll = await p.locator('#gallery').evaluate(n => n.scrollTop);
    assert(allScroll > 1400, 'All-photos grid must be scrollable');
    await p.locator('#only-selected').check();

    await p.locator('[data-view="library"]').click();
    await p.locator('.folder-card').first().waitFor();

    // Return to SD: restores SD scroll position while resetting transient filters
    await p.locator('[data-view="sd"]').click();
    await p.waitForFunction(() => !document.querySelector('#gallery').hasAttribute('aria-busy'));
    assert.equal(await p.locator('#only-selected').isChecked(), false);
    const restoredSd = await p.locator('#gallery').evaluate(n => n.scrollTop);
    assert(Math.abs(restoredSd - sdScroll) <= 4, `expected SD scroll ~${sdScroll}, got ${restoredSd}`);

    // Return to All Photos: resets filters per 0.15.4 rule and restores All Photos scroll
    await p.locator('#all-photos').click();
    await p.waitForFunction(() => !document.querySelector('#gallery').hasAttribute('aria-busy'));
    assert.equal(await p.evaluate(() => state.format), 'all');
    const restoredAll = await p.locator('#gallery').evaluate(n => n.scrollTop);
    assert(Math.abs(restoredAll - allScroll) <= 4, `expected All-Photos scroll ~${allScroll}, got ${restoredAll}`);

    // A fresh SD scan resets SD saved scroll to 0
    await p.locator('[data-view="sd"]').click();
    await p.waitForFunction(() => !document.querySelector('#gallery').hasAttribute('aria-busy'));
    await p.locator('#choose-source').click();
    await p.waitForFunction(() => !document.querySelector('#gallery').hasAttribute('aria-busy'));
    assert.equal(await p.locator('#gallery').evaluate(n => n.scrollTop), 0);
  });

  await check('grid reuses cached thumbnails across switches while inspect and viewer revalidate external saves', async p => {
    await p.locator('#all-photos').click();
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo').length === 200 && !document.querySelector('#gallery').hasAttribute('aria-busy'));
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo img').length >= 6);
    await p.waitForTimeout(150);

    await p.locator('[data-view="library"]').click();
    await p.locator('.folder-card').first().waitFor();
    await p.waitForTimeout(100);

    const beforeSwitchBack = await p.evaluate(() => fixture.previewCalls.filter(c => c.kind === 'thumb').length);
    await p.locator('#all-photos').click();
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo img').length >= 6 && !document.querySelector('#gallery').hasAttribute('aria-busy'));
    await p.waitForTimeout(150);
    const afterSwitchBack = await p.evaluate(() => fixture.previewCalls.filter(c => c.kind === 'thumb').length);
    assert.equal(afterSwitchBack - beforeSwitchBack, 0, 'warm return to All Photos must serve visible thumbnails from memory cache without IPC');

    // Simulate external Photoshop save: clicking a card revalidates inspector & updates card thumbnail
    await p.evaluate(() => {
      fixture.tag = 'ps_saved';
    });
    const firstId = await p.locator('#gallery .photo').first().getAttribute('data-id');
    await p.locator(`#gallery .photo[data-id="${firstId}"]`).click();
    await p.waitForFunction(
      id =>
        decodeURIComponent(document.querySelector('#inspector .large-thumb img')?.src || '').includes('ps_saved') &&
        decodeURIComponent(document.querySelector(`#gallery .photo[data-id="${id}"] img`)?.src || '').includes('ps_saved'),
      firstId,
    );
  });

  await check('viewer preloads directional neighbors and switches without hiding previous frame', async p => {
    await p.locator('#all-photos').click();
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo').length === 200 && !document.querySelector('#gallery').hasAttribute('aria-busy'));

    const ids = await p.locator('#gallery .photo').evaluateAll(nodes => nodes.slice(0, 7).map(n => n.dataset.id));
    await p.locator(`#gallery .photo[data-id="${ids[2]}"]`).dblclick();
    await p.locator('#viewer-image:not([hidden])').waitFor();

    // Wait for directional neighbor preloads (+1, +2, -1)
    await p.waitForFunction(
      ([n1, n2, p1]) => {
        const large = new Set(fixture.previewCalls.filter(c => c.kind === 'preview').map(c => c.id));
        return large.has(n1) && large.has(n2) && large.has(p1);
      },
      [ids[3], ids[4], ids[1]],
    );

    // Watch #viewer-image.hidden during ArrowRight & ArrowLeft: must NEVER become true
    await p.evaluate(() => {
      const img = document.querySelector('#viewer-image');
      window.__viewerHiddenSeen = img.hidden;
      new MutationObserver(() => {
        if (img.hidden) window.__viewerHiddenSeen = true;
      }).observe(img, { attributes: true, attributeFilter: ['hidden', 'src'] });
    });

    const countFor3Before = await p.evaluate(id => fixture.previewCalls.filter(c => c.kind === 'preview' && c.id === id).length, ids[3]);
    await p.keyboard.press('ArrowRight');
    await p.waitForFunction(id => decodeURIComponent(document.querySelector('#viewer-image').src).includes(id + ':preview:'), ids[3]);
    assert.equal(await p.evaluate(() => window.__viewerHiddenSeen), false, 'viewer image must never hide to black during switching');
    const countFor3After = await p.evaluate(id => fixture.previewCalls.filter(c => c.kind === 'preview' && c.id === id).length, ids[3]);
    assert.equal(countFor3After, countFor3Before, 'preloaded next photo must not re-fetch via IPC');

    // Step backward to ids[2]: served from session cache without IPC or black flash
    const countFor2Before = await p.evaluate(id => fixture.previewCalls.filter(c => c.kind === 'preview' && c.id === id).length, ids[2]);
    await p.keyboard.press('ArrowLeft');
    await p.waitForFunction(id => decodeURIComponent(document.querySelector('#viewer-image').src).includes(id + ':preview:'), ids[2]);
    assert.equal(await p.evaluate(() => window.__viewerHiddenSeen), false);
    const countFor2After = await p.evaluate(id => fixture.previewCalls.filter(c => c.kind === 'preview' && c.id === id).length, ids[2]);
    assert.equal(countFor2After, countFor2Before, 'revisiting previous photo in viewer session must use memory cache');
  });

  await check('slow uncached viewer switch retains previous image, delays dim spinner by 100ms, and locks unready actions', async p => {
    await p.locator('#all-photos').click();
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo').length === 200 && !document.querySelector('#gallery').hasAttribute('aria-busy'));
    const ids = await p.locator('#gallery .photo').evaluateAll(nodes => nodes.slice(0, 10).map(n => n.dataset.id));

    await p.locator(`#gallery .photo[data-id="${ids[0]}"]`).dblclick();
    await p.locator('#viewer-image:not([hidden])').waitFor();
    await p.waitForTimeout(180);

    // Hold ids[4] and ids[5] so jumping rapidly past preload window stalls on ids[5]
    await p.evaluate(([id4, id5]) => {
      fixture.heldPreviews.set(`${id4}:preview`, {});
      fixture.heldPreviews.set(`${id5}:preview`, {});
    }, [ids[4], ids[5]]);

    for (let i = 0; i < 5; i++) await p.keyboard.press('ArrowRight');

    // Immediately after burst: title/position reflect ids[5], previous decoded image remains visible, no instant dim yet, actions locked!
    const immediate = await p.evaluate(targetId => {
      const img = document.querySelector('#viewer-image');
      const canvas = document.querySelector('#viewer-canvas');
      const stars = [...document.querySelectorAll('#viewer-rating button')];
      return {
        hidden: img.hidden,
        hasPreviousSrc: Boolean(img.getAttribute('src')) && !decodeURIComponent(img.src).includes(targetId + ':preview:'),
        slowClass: canvas.classList.contains('viewer-switching-slow'),
        selectDisabled: document.querySelector('#viewer-select').disabled,
        zoomInDisabled: document.querySelector('#viewer-in').disabled,
        starsDisabled: stars.length > 0 && stars.every(b => b.disabled),
        position: document.querySelector('#viewer-position').textContent,
      };
    }, ids[5]);
    assert.equal(immediate.hidden, false, 'must keep previous frame visible');
    assert.equal(immediate.hasPreviousSrc, true, 'must retain previous decoded bitmap while target loads');
    assert.equal(immediate.slowClass, false, 'must not flash dim/spinner before ~100ms threshold');
    assert.equal(immediate.selectDisabled, true, 'must lock selection while target image is unready');
    assert.equal(immediate.zoomInDisabled, true, 'must lock zoom while target image is unready');
    assert.equal(immediate.starsDisabled, true, 'must lock rating buttons while target image is unready');
    assert.equal(immediate.position, '6 / 200');

    // After >110ms, gentle dim + loading indicator class activates
    await p.waitForTimeout(130);
    assert.equal(await p.locator('#viewer-canvas').evaluate(n => n.classList.contains('viewer-switching-slow')), true);

    // Resolving intermediate ids[4] late must NOT replace target ids[5]
    await p.evaluate(id4 => fixture.heldPreviews.get(`${id4}:preview`)?.resolve?.(), ids[4]);
    await p.waitForTimeout(50);
    assert.equal(
      await p.evaluate(id4 => decodeURIComponent(document.querySelector('#viewer-image').src).includes(id4 + ':preview:'), ids[4]),
      false,
      'stale intermediate switch request must never paint',
    );

    // Resolve final target ids[5]: swaps cleanly, removes slow class, unlocks selection & rating
    await p.evaluate(id5 => fixture.heldPreviews.get(`${id5}:preview`)?.resolve?.(), ids[5]);
    await p.waitForFunction(id5 => decodeURIComponent(document.querySelector('#viewer-image').src).includes(id5 + ':preview:'), ids[5]);
    const settled = await p.evaluate(() => ({
      slowClass: document.querySelector('#viewer-canvas').classList.contains('viewer-switching-slow'),
      selectDisabled: document.querySelector('#viewer-select').disabled,
      starsEnabled: [...document.querySelectorAll('#viewer-rating button[data-rating]')].every(b => !b.disabled),
    }));
    assert.deepEqual(settled, { slowClass: false, selectDisabled: false, starsEnabled: true });

    // Error on an unpreloaded photo (+3 = ids[8]) hides previous bitmap rather than showing wrong photo under error name
    await p.evaluate(id8 => {
      fixture.failPreviewId = id8;
    }, ids[8]);
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('ArrowRight');
    await p.locator('#viewer-retry').waitFor({ state: 'visible' });
    assert.equal(await p.locator('#viewer-image').evaluate(im => im.hidden), true, 'failed switch must not leave previous photo pixels under failed photo title');

    await p.locator('#viewer-close').click();
    await p.evaluate(() => {
      fixture.failPreviewId = null;
      fixture.tag = 'after_reopen';
    });
    await p.locator(`#gallery .photo[data-id="${ids[0]}"]`).dblclick();
    await p.waitForFunction(() => decodeURIComponent(document.querySelector('#viewer-image').src).includes('after_reopen'));
  });

  await check('below-the-fold deferred cards preserve geometry, marquee selection, and 800-photo layout', async p => {
    await p.evaluate(() => {
      fixture.photos = fixture.makePhotos(800, false);
      state.photos = fixture.photos;
    });
    await p.locator('#all-photos').click();
    await p.waitForFunction(() => document.querySelectorAll('#gallery .photo').length === 800 && !document.querySelector('#gallery').hasAttribute('aria-busy'));

    const layout = await p.evaluate(() => {
      const cards = [...document.querySelectorAll('#gallery .photo')];
      const firstRect = cards[0].getBoundingClientRect();
      const deepRect = cards[500].getBoundingClientRect();
      return {
        firstDeferred: cards[0].classList.contains('photo-deferred'),
        deepDeferred: cards[500].classList.contains('photo-deferred'),
        firstHeight: firstRect.height,
        deepHeight: deepRect.height,
      };
    });
    assert.equal(layout.firstDeferred, false, 'above-the-fold cards must not pay content-visibility:auto initial check');
    assert.equal(layout.deepDeferred, true, 'below-the-fold cards must defer subtree rendering');
    assert(Math.abs(layout.firstHeight - layout.deepHeight) <= 6, `offscreen intrinsic height (${layout.deepHeight}) must match rendered card height (${layout.firstHeight})`);

    // Sequential keyboard Tab navigation must seamlessly cross into .photo-deferred cards
    await p.evaluate(() => {
      const card23 = document.querySelectorAll('#gallery .photo')[23];
      const focusables = card23.querySelectorAll('button');
      focusables[focusables.length - 1].focus();
    });
    await p.keyboard.press('Tab');
    const focusedCardIndex = await p.evaluate(() => {
      const card = document.activeElement?.closest('#gallery .photo');
      return card ? [...document.querySelectorAll('#gallery .photo')].indexOf(card) : -1;
    });
    assert.equal(focusedCardIndex, 24, 'keyboard Tab must cross smoothly into below-the-fold deferred cards');

    // Scroll deep and perform drag marquee selection
    await p.evaluate(() => {
      document.querySelector('#gallery').scrollTop = 4200;
    });
    await p.waitForTimeout(80);
    const box = await p.locator('#gallery').boundingBox();
    await p.mouse.move(box.x + 16, box.y + 24);
    await p.mouse.down();
    await p.mouse.move(box.x + 420, box.y + 220, { steps: 8 });
    await p.mouse.up();
    assert((await p.evaluate(() => state.selected.library.size)) >= 2, 'marquee drag selection must work seamlessly over deferred cards');
  });

  await browser.close();
  server.close();
  if (failures.length) throw new Error(failures.join('\n'));
  console.log('PASS all v0.16 fluency checks');
})().catch(e => {
  console.error(e);
  server.close();
  process.exitCode = 1;
});
