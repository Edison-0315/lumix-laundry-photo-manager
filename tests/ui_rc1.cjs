const {chromium}=require('playwright'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../pianji/ui');
const server=http.createServer((req,res)=>{
  const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
  try{res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file))}
  catch{res.writeHead(404).end()}
});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const p=await browser.newPage({viewport:{width:1040,height:720}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4800);
  try{
    await p.addInitScript(()=>{
      const ok=data=>({ok:true,data});
      window.calls=[];
      window.pywebview={api:{
        get_settings:async()=>ok({library:'C:/lib',library_available:true}),
        list_libraries:async()=>ok([{name:'lib',path:'C:/lib',current:true,available:true}]),
        list_activities:async()=>ok([]),list_photos:async()=>ok([]),get_edit_task:async()=>ok(null),
        get_task:async()=>ok({status:window.phase,done:2,total:5,message:'正在处理',result:{path:'C:/done',changed:2}}),
        cancel_task:async()=>{window.phase='cancelled';return ok({status:'cancelling'})},
        delivery_preview:async()=>ok({token:'ticket',finals:1,originals:0,missing:[]}),
        export_delivery:async(...args)=>{
          window.exportArgs=args;window.phase='running';return ok({task_id:'delivery'});
        },
        library_maintenance:async(action,key,background)=>{
          if(background){window.phase='running';return ok({task_id:'transfer'})}
          calls.push([action,key]);
          if(['cache','clear'].includes(action))return ok({count:0,bytes:0,removed:2});
          if(action==='locate')return ok({matches:[{src:'X',dst:'Y'}],missing:1,errors:[],token:'ticket'});
          if(action==='recover')return ok(1);
          if(['full','metadata','restore'].includes(action))return ok('C:/new');
          return ok({count:4,issues:['missing.jpg']});
        }
      }};
    });
    await p.goto('http://127.0.0.1:'+server.address().port+'/index.html');
    const modal=p.locator('#modal');
    const click=name=>modal.getByRole('button',{name,exact:true}).click();
    await p.locator('#choose-library').click();await click('照片库维护');

    await click('恢复到新目录…');
    await modal.getByText(/2 \/ 5/).waitFor();
    const progress=modal.locator('progress');
    assert.equal(await progress.getAttribute('value'),'2');
    const b=await progress.boundingBox();
    assert(b.y>0&&b.y+b.height<720);
    await click('取消任务');
    await modal.getByText(/已取消恢复/).waitFor();
    await click('完整备份…');
    await progress.waitFor();
    await p.evaluate(()=>window.phase='publishing');
    await modal.getByRole('button',{name:'取消任务'}).waitFor({state:'hidden'});
    await p.evaluate(()=>window.phase='succeeded');
    await modal.getByText(/有 2 个文件/).waitFor();
    await click('返回');await click('关闭');
    await modal.waitFor({state:'hidden'});
    await p.evaluate(async()=>{(await import('/features/delivery.js')).deliveryDialog([{id:'x'}],'所选')});
    await click('选择位置并导出');
    await progress.waitFor();
    assert.deepEqual(await p.evaluate(()=>window.exportArgs),[['x'],false,false,'ticket',true]);
    await click('取消任务');
    await modal.getByText(/已取消导出/).waitFor();
    await click('选择位置并导出');
    await progress.waitFor();
    await p.evaluate(()=>window.phase='succeeded');
    await modal.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
    console.log('PASS RC1 progress and cancellation at 1040x720');
  }catch(e){console.log(errors,await p.locator('#modal').textContent());throw e}
  finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
