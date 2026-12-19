/** Bound DOM work per task; newer renders cancel unfinished construction. */
export function appendGalleryBatches(iterator,{total,isCurrent,append,done,frameBatched=false}){
  // During the navigation fade, leave a paint between small batches. Once
  // motion has settled, the remaining offscreen cards can fill in via tasks.
  const paintUntil=frameBatched?performance.now()+320:0;
  let first=true;
  function batch(){
    if(!isCurrent())return;
    const nodes=[],start=performance.now();
    const pacing=start<paintUntil;
    const smallGallery=!pacing&&total<=64;
    const limit=pacing?(first?8:16):smallGallery?64:32;
    const minimum=pacing?4:24, budget=pacing?4:5;
    // A useful minimum avoids a layout pass for every one or two cards.
    while(nodes.length<limit&&(smallGallery||nodes.length<minimum||performance.now()-start<budget)){
      const next=iterator.next();
      if(next.done){append(nodes);done();return}
      nodes.push(next.value);
    }
    append(nodes);
    first=false;
    if(performance.now()<paintUntil)requestAnimationFrame(()=>setTimeout(batch,0));
    else if(globalThis.scheduler?.postTask)scheduler.postTask(batch,{priority:'user-visible'});
    else setTimeout(batch,0);
  }
  batch();
}
