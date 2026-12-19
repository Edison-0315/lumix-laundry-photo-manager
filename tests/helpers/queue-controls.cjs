const assert=require('node:assert/strict');

module.exports=async(p,bar)=>{
  p.setDefaultTimeout(5500);
  await p.evaluate(()=>{
    const t=fixture.task,q=t.queue;
    const ok=()=>({ok:true,data:t});
    q.id='queue';
    Object.assign(window.pywebview.api,{
      pause_edit_queue:async(id,value)=>{t.paused=value;return ok()},
      add_edit_photos:async(id,ids,position)=>{
        q.remaining_ids[position==='next'?'unshift':'push'](...ids);q.total+=ids.length;return ok();
      },
      reorder_edit_queue:async(id,ids)=>{q.remaining_ids=ids;return ok()},
      remove_edit_photo:async(id,i)=>{q.remaining_ids=q.remaining_ids.filter(v=>v!==i);q.total--;return ok()},
      skip_edit_photo:async()=>{q.skipped_ids=[t.photo_id];t.photo_id=q.remaining_ids.shift();t.id='third';return ok()},
      confirm_edit_project:async(id,path)=>{fixture.project=path;t.state='watching';t.work_candidates=[];return ok()},
    });
    t.tracked=[{name:'p1.xmp',kind:'xmp',status:'updated',modified:1700000000}];
  });
  const action=(root,name)=>root.getByRole('button',{name,exact:true});
  const order=async ids=>p.waitForFunction(expected=>fixture.task.queue.remaining_ids.join(',')===expected,ids);
  const collapse=async()=>{await bar.locator('.edit-task-summary').click();await p.locator('#edit-task-detail').waitFor({state:'hidden'})};
  const expand=async()=>{await bar.locator('.edit-task-summary').click();await p.waitForTimeout(290)};
  await action(bar,'暂停队列').click();
  await action(bar,'恢复队列').waitFor();
  assert.match(await bar.innerText(),/已暂停/);
  assert.match(await bar.innerText(),/已更新/);
  await action(bar,'恢复队列').click();
  await collapse();
  await p.locator('.photo[data-id=p3]').click({button:'right'});
  await p.getByRole('menuitem',{name:'追加到队尾'}).click();
  await order('p2,p3');
  await p.locator('.photo[data-id=p4]').click();
  await action(p.locator('#inspector'),'下一张修').click();
  await order('p4,p2,p3');
  await p.locator('#number-lookup').click();
  await p.locator('#lookup-text').fill('LUMIX_5.jpg');
  await action(p.locator('#modal'),'追加到队尾').click();
  await order('p4,p2,p3,p5');
  await expand();
  const rows=bar.locator('.queue-waiting');
  const bounds=await p.locator('#edit-task-detail').boundingBox();
  const pause=await action(bar,'暂停队列').boundingBox();
  assert(pause.y>=bounds.y&&pause.y+pause.height<=bounds.y+bounds.height,'pause must remain visible for long queues');
  await action(rows.last(),'下一张修').click();
  await order('p5,p4,p2,p3');
  await action(rows.last(),'移出').click();
  await order('p5,p4,p2');
  await p.waitForTimeout(300);
  const handle=await rows.first().locator('.queue-grip').boundingBox(),last=await rows.last().boundingBox();
  await p.mouse.move(handle.x+6,handle.y+8);await p.mouse.down();
  await p.mouse.move(handle.x+6,last.y+last.height-2,{steps:12});await p.mouse.up();
  await order('p4,p2,p5');
  await action(bar,'跳过当前').click();
  await p.waitForFunction(()=>fixture.task.id==='third');
  await bar.locator('.queue-skipped').waitFor();
  await p.evaluate(()=>Object.assign(fixture.task,{state:'needs_work_confirmation',work_candidates:['C:/输出/custom.psd']}));
  await action(bar,'核对工程').click();
  await action(p.locator('#modal'),'收取 custom.psd').click();
  await p.waitForFunction(()=>fixture.project==='C:/输出/custom.psd');
  console.log('PASS pause, resume, inspector/menu/number additions, reorder, drag, remove, skip and project confirmation');
};
