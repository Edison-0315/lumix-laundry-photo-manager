import {api} from '../api.js';
import {button, el} from '../store.js';

// The native service decides whether cancellation beat publication.
export async function followTransfer(host, job){
  if(!job?.task_id)return job;
  const box=el('div','transfer-status'), label=el('span','small');
  const progress=el('progress'), warning=el('div','field-error');
  progress.setAttribute('aria-label','文件处理进度');
  label.setAttribute('role','status');
  let requesting=false,finished=false;
  const stop=button('取消任务',async()=>{
    requesting=true;stop.disabled=true;
    try{
      const state=await api('cancel_task',job.task_id);
      if(!finished)paint(state);
    }catch(e){
      requesting=false;warning.textContent=e.message;
    }
  },'outline');
  function paint(task){
    const cancelling=task.status==='cancelling', publishing=task.status==='publishing';
    stop.disabled=requesting||!['queued','running'].includes(task.status);
    if(cancelling)requesting=true;
    stop.hidden=publishing;
    const count=task.total>0?' · '+task.done+' / '+task.total:'';
    label.textContent=cancelling?'正在取消，等待当前文件处理完成…':task.message+count;
    if(task.total>0){
      progress.max=task.total;
      progress.value=task.done;
    }else progress.removeAttribute('value');
  }
  box.append(label,stop,progress,warning);
  host.append(box);
  box.scrollIntoView({block:'nearest'});
  try{
    for(;;){
      const task=await api('get_task',job.task_id);
      if(task.status==='succeeded')return task.result;
      if(task.status==='cancelled')return {cancelled:true};
      if(['failed','partial'].includes(task.status))throw Error(task.errors?.[0]?.message||task.message);
      paint(task);
      await new Promise(resolve=>setTimeout(resolve,150));
    }
  }finally{finished=true;box.remove()}
}
