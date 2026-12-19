import {state,el,button,error} from '../store.js';
import {modal} from '../core/modal.js';
import {reducedMotion} from '../motion.js';

export function fileStatus(items) {
  const list=el('div','edit-files');
  for(const {name,status,modified} of items||[]){
    const row=el('div','edit-file');
    const filename=el('span','',name);
    filename.title=name;
    const stamp=modified?new Date(modified*1000).toLocaleString('zh-CN',{hour12:false}):'';
    const label={missing:'文件缺失',updated:'已更新',new:'本次新增',saved:'已保存'}[status];
    row.append(filename,el('span',status==='missing'?'warning':'muted',[label,stamp].filter(Boolean).join(' · ')));
    list.append(row);
  }
  return list;
}

export function confirmProject(task,change){
  const m=modal('核对工程归属');
  const name=state.photos.find(p=>p.id===task.photo_id)?.stem;
  m.content.append(el('p','',`请选择属于「${name}」的工程。应用会复制工程，导出目录中的文件会保留。`));
  for(const path of task.work_candidates){
    const b=button('收取 '+path.split(/[\\/]/).pop(),async()=>{
      b.disabled=true;
      try{await change(task,'confirm_edit_project',path);m.dialog.close()}
      catch(e){m.err.textContent=e.message}
      finally{b.disabled=false}
    },'outline wide edit-candidate');
    b.title=path;m.content.append(b);
  }
  m.submit('都不收取',()=>change(task,'confirm_edit_project',null)).className='outline';
}

export function waitingControls(list,task,change){
  const order=task.queue.remaining_ids;
  const rows=[...list.querySelectorAll('.queue-waiting')];
  const run=(...args)=>change(task,...args).catch(error);
  const reorder=(from,to)=>{
    if(from===to)return;
    const ids=order.slice();
    ids.splice(to,0,...ids.splice(from,1));
    run('reorder_edit_queue',ids);
  };
  rows.forEach((row,index)=>{
    const grip=el('span','queue-grip','⠿');
    grip.title='拖动排序';
    grip.setAttribute('aria-hidden','true');
    const move=button('下一张修',()=>reorder(index,0),'outline');
    const remove=button('移出',()=>run('remove_edit_photo',order[index]),'outline');
    move.disabled=state.busy||!index;
    remove.disabled=state.busy;
    row.prepend(grip);row.append(move,remove);
    if(rows.length<2)return;
    grip.onpointerdown=event=>{
      if(event.button!==0||state.busy)return;
      event.preventDefault();
      const id=event.pointerId;
      const top=row.offsetTop+row.offsetHeight/2, origin=event.clientY;
      const startScroll=list.scrollTop;
      const offsets=rows.map(item=>item.offsetTop+item.offsetHeight/2);
      const bound=list.getBoundingClientRect();
      let pos=origin,frame=0,to=index;
      grip.setPointerCapture(id);row.classList.add('moving');
      function draw(){
        frame=0;
        if(!row.isConnected)return;
        const speed=pos<bound.top+18?-6:pos>bound.bottom-18?6:0;
        if(speed)list.scrollTop+=speed;
        const delta=pos-origin+list.scrollTop-startScroll;
        row.style.transform='translateY('+delta+'px)';
        const dest=offsets.reduce((a,v,i)=>Math.abs(v-top-delta)<Math.abs(offsets[a]-top-delta)?i:a,index);
        if(dest!==to){
          to=dest;
          rows.forEach((item,i)=>{
            if(i===index)return;
            const shift=i>index&&i<=to?-1:i<index&&i>=to?1:0;
            item.style.transform='translateY('+(offsets[i+shift]-offsets[i])+'px)';
          });
        }
        if(speed)frame=requestAnimationFrame(draw);
      }
      grip.onpointermove=e=>{pos=e.clientY;if(!frame)frame=requestAnimationFrame(draw)};
      const finish=e=>{
        if(e.pointerId!==id)return;
        cancelAnimationFrame(frame);
        if(e.type==='pointerup'){pos=e.clientY;draw();cancelAnimationFrame(frame)}
        grip.onpointermove=grip.onpointerup=grip.onlostpointercapture=grip.onpointercancel=null;
        row.classList.remove('moving');
        for(const item of rows)item.style.transform='';
        if(e.type==='pointerup')reorder(index,to);
      };
      grip.onpointerup=grip.onpointercancel=grip.onlostpointercapture=finish;
    };
  });
}

export function revealCurrent(panel){
  const list=panel.querySelector('.edit-task-queue');
  const current=list?.querySelector('.queue-current');
  if(current){
    const top=current.getBoundingClientRect().top-list.getBoundingClientRect().top;
    if(top<0||top+current.offsetHeight>list.clientHeight)list.scrollTop+=top-8;
  }
}

export function queuePresentation(node){
  const panel=node.querySelector('#edit-task-detail');
  const list=panel?.querySelector('.edit-task-queue');
  const panelTop=panel?.scrollTop||0, listTop=list?.scrollTop||0;
  const before=new Map();
  if(list&&!panel.hidden){
    for(const row of list.children)before.set(row.dataset.photo,row.getBoundingClientRect().top);
  }
  return (next,advanced)=>{
    if(next.hidden)return;
    next.scrollTop=panelTop;
    const target=next.querySelector('.edit-task-queue');
    if(!target)return;
    target.scrollTop=listTop;
    if(advanced||!list)revealCurrent(next);
    if(reducedMotion())return;
    for(const row of target.children){
      const y=before.get(row.dataset.photo);
      const delta=y==null?0:y-row.getBoundingClientRect().top;
      if(delta||y==null)row.animate([{transform:'translateY('+delta+'px)',opacity:y==null ? .3 : 1},{transform:'none',opacity:1}],
        {duration:210,easing:'cubic-bezier(.22,1,.36,1)'});
    }
  };
}
