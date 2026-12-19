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
  const p=await browser.newPage({viewport:{width:1440,height:960}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4800);
  try{
    await p.addInitScript(()=>{
      const ok=data=>({ok:true,data});
      window.calls=[];
      window.pywebview={api:{
        get_settings:async()=>ok({library:'C:/lib',library_available:true}),
        list_libraries:async()=>ok([{name:'lib',path:'C:/lib',current:true,available:true}]),
        list_activities:async()=>ok([]),list_photos:async()=>ok([]),get_edit_task:async()=>ok(null),
        library_maintenance:async(action,key)=>{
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
    await click('快速检查');await modal.getByText('missing.jpg').waitFor();
    await click('深度检查');await click('查找缺失文件…');
    await modal.getByText('X → Y').waitFor();
    assert(!await p.evaluate(()=>calls.some(c=>c[0]==='recover')));
    await click('确认复制回原位（1）');
    await modal.getByText('已找回 1 个文件').waitFor();
    assert(await p.evaluate(()=>calls.some(c=>c[0]==='recover'&&c[1]==='ticket')));
    for(const name of ['备份管理数据…','完整备份…','恢复到新目录…']){
      await click(name);await modal.getByText('C:/new').waitFor();
    }
    await click('清理缓存…');assert(!await p.evaluate(()=>calls.some(c=>c[0]==='clear')));
    await click('确认清理');await modal.getByText('已清理 2 个缓存文件').waitFor();
    await click('返回');await click('关闭');assert.deepEqual(errors,[]);
    console.log('PASS maintenance, checks, explicit confirmations, snapshots and return');
  }catch(e){console.log(errors,await p.locator('#modal').textContent());throw e}
  finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
