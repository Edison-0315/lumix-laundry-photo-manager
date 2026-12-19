const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const artifact = require('./helpers/artifact.cjs');
const root = path.resolve(__dirname, '../pianji/ui');
const server = http.createServer((req, res) => {
  const file = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
  try { res.setHeader('Content-Type', {'.js':'text/javascript','.css':'text/css','.html':'text/html'}[path.extname(file)] || 'text/plain'); res.end(fs.readFileSync(file)); }
  catch { res.writeHead(404).end(); }
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({channel:'msedge',headless:true});
  const page = await browser.newPage({viewport:{width:1040,height:720}});
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.evaluate(async () => {
      const { state } = await import('./store.js'); state.busy = false;
      const { createExportVersions } = await import('./features/export-versions.js');
      window.calls = [];
      window.pywebview = {api:{set_export_cover:async (...args) => {calls.push(['set_export_cover',...args]);return {ok:true,data:true}}}};
      const p = {id:'current',stem:'camera',primary_export_id:'old',latest_export_id:'latest',assets:[
        {id:'old',kind:'export',path:'C:/camera_v1.jpg',version:1},
        {id:'latest',kind:'export',path:'C:/camera_v2.jpg',version:2}
      ],detached_exports:[{id:'detached',path:'C:/camera_v3.jpg',version:3}]};
      document.querySelector('#inspector').replaceChildren(createExportVersions(p,{refresh:async()=>{},start:async (...args)=>{calls.push(args);return {status:'succeeded'}}}));
    });
    const latest = page.locator('.export-latest');
    assert.match(await latest.innerText(), /camera_v2.jpg/);
    assert.match(await latest.innerText(), /最新成片/);
    assert.equal(await page.locator('.export-history').getAttribute('open'), null);
    assert.equal(await page.locator('.export-detached').getAttribute('open'), null);
    assert.equal(await page.locator('.export-history .export-version').isVisible(), false);
    const heights = await page.locator('.export-history').evaluate(async node => {
      const sizes = [node.getBoundingClientRect().height];
      node.querySelector('summary').click();
      for (let i=0;i<18;i++) { await new Promise(requestAnimationFrame); sizes.push(node.getBoundingClientRect().height); }
      return sizes;
    });
    assert.ok(heights.some(value => value > heights[0] + 1 && value < heights.at(-1) - 1), 'history must render intermediate geometry');
    const reversed = await page.locator('.export-history').evaluate(async node => {
      node.querySelector('summary').click();
      await new Promise(resolve=>setTimeout(resolve,50));
      const before = node.getBoundingClientRect().height;
      node.querySelector('summary').click();
      const after = node.getBoundingClientRect().height;
      return {before,after};
    });
    assert.ok(Math.abs(reversed.before-reversed.after) < 3, 'reverse must begin at current presentation');
    await page.waitForFunction(() => document.querySelector('.export-history').innerText.includes('当前封面'));
    assert.match(await page.locator('.export-history').innerText(), /当前封面/);
    await latest.getByRole('button',{name:'设为封面',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>calls[0]), ['set_export_cover','current','latest']);
    await page.locator('.export-detached summary').click();
    await page.getByRole('button',{name:'重新关联',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>calls[1]), ['relink_export','current','detached']);
    await page.screenshot({path:artifact('export-versions-inspector.png')});
    await page.getByRole('button',{name:'移入回收站',exact:true}).click();
    assert.match(await page.locator('#modal').innerText(), /仅此保留版本/);
    await page.locator('#modal').getByRole('button',{name:'确认',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>calls[2]), ['trash_detached_export','current','detached']);
    await page.screenshot({path:artifact('export-versions.png')});
    await page.evaluate(async () => {
      document.querySelector('#modal').close();
      window.pywebview.api.list_trash = async () => ({ok:true,data:[
        {id:'original-trash',stem:'Original',activity_name:'活动',assets:[],file_count:2},
        {id:'export:single',entry_kind:'detached_export',stem:'camera',version:3,activity_name:'活动',assets:[{path:'C:/camera_v3.jpg',kind:'export'}],file_count:1}
      ]});
      const { trashDialog } = await import('./features/trash-dialogs.js');
      await trashDialog(async (...args) => { calls.push(args); return {status:'succeeded'}; });
    });
    assert.match(await page.locator('#modal').innerText(), /1 张照片 · 1 个保留版本/);
    await page.locator('#modal').getByRole('button',{name:'全选',exact:true}).click();
    await page.locator('#modal').getByRole('button',{name:'恢复所选',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>calls.at(-1)), ['restore_photos',['original-trash','export:single']]);
    await page.locator('#modal').getByRole('button',{name:'清空回收站',exact:true}).click();
    assert.match(await page.locator('#modal').innerText(), /1 张照片和 1 个独立保留版本/);
    await page.locator('#modal').getByRole('button',{name:'确认永久删除',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>calls.at(-1)), ['purge_trash',['original-trash','export:single']]);
    console.log('PASS export versions: latest independent of cover; folded history/detached; current-photo actions; single-asset confirmation');
  } finally { await browser.close(); server.close(); }
})().catch(error=>{console.error(error);server.close();process.exitCode=1});
