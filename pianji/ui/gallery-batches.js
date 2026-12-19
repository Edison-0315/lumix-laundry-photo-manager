/** Bound DOM work per task; newer renders cancel unfinished construction. */
export function appendGalleryBatches(iterator,{total,isCurrent,append,done}){
  function batch(){
    if(!isCurrent())return;
    const nodes=[],start=performance.now(),limit=total<=64?64:32;
    // A useful minimum avoids a layout pass for every one or two cards.
    while(nodes.length<limit&&(total<=64||nodes.length<24||performance.now()-start<5)){
      const next=iterator.next();
      if(next.done){append(nodes);done();return}
      nodes.push(next.value);
    }
    append(nodes);
    if(globalThis.scheduler?.postTask)scheduler.postTask(batch,{priority:'user-visible'});
    else setTimeout(batch,0);
  }
  batch();
}
