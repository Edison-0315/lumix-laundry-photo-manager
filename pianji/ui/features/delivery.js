import {state,el,toast} from '../store.js';
import {api} from '../api.js';
import {modal,field} from '../core/modal.js';
import {followTransfer} from './transfer-progress.js';

export function deliveryDialog(photos,label){
  const ids=[...new Set(photos.map(p=>p.id))];
  const m=modal('导出返图'), summary=el('p'), missing=el('div','delivery-missing muted small');
  m.content.append(el('strong','',label+' · '+ids.length+' 张'),summary,
    el('p','small muted','优先导出封面，没有封面时取最新关联版。按原片名复制，重名自动编号。'));
  const jpeg=field(m.content,'附带全部所选原片 JPEG（单独存放）','','checkbox');
  const zip=field(m.content,'打包为 ZIP','','checkbox');
  m.content.append(missing);
  let ticket=0,token;
  const submit=m.submit('选择位置并导出',async()=>{
    const cancel=m.buttons.firstElementChild,block=e=>e.preventDefault();
    m.dialog.addEventListener('cancel',block);
    cancel.disabled=jpeg.disabled=zip.disabled=true;
    submit.textContent='正在导出…';
    try{
      const job=await api('export_delivery',ids,jpeg.checked,zip.checked,token,true);
      const result=await followTransfer(m.content,job);
      if(result?.cancelled)throw Error('已取消导出，未生成返图副本');
      const path=result?.path||result;
      if(!path)throw Error('未选择导出位置');
      toast('已导出到 '+path);
    }finally{
      m.dialog.removeEventListener('cancel',block);
      cancel.disabled=jpeg.disabled=zip.disabled=false;
      submit.textContent='选择位置并导出';
    }
  });
  async function preview(){
    const id=++ticket;
    submit.disabled=true;
    summary.textContent='正在核对文件…';
    missing.replaceChildren();
    m.err.textContent='';
    try{
      const data=await api('delivery_preview',ids,jpeg.checked);
      if(id!==ticket||!m.content.isConnected)return;
      token=data.token;
      summary.textContent='成片 '+data.finals+' 张 · 原片 JPEG '+data.originals+' 张';
      if(data.missing.length)missing.append(el('strong','','将跳过以下缺失文件'),...data.missing.map(s=>el('div','',s)));
      submit.disabled=!data.finals&&!data.originals;
    }catch(e){if(id===ticket)m.err.textContent=e.message}
  }
  jpeg.onchange=preview;
  preview();
}

export function personCommands(people,refresh){
  if(!people.length||!window.pywebview?.api?.delivery_preview)return [];
  const ids=new Set(people.map(p=>p.id)), person=people[0];
  const photos=state.photos.filter(p=>ids.has(p.person_id));
  return [
    {name:'导出返图…',disabled:state.busy||!photos.length,fn:()=>deliveryDialog(photos,people.map(p=>p.name).join('、'))},
    {name:'编辑角色与备注…',disabled:state.busy||people.length!==1||!!person.role,fn:()=>{
      const m=modal(person.name+' · 本场资料');
      const role=field(m.content,'本场角色',person.cos_role||'');
      role.maxLength=80;
      const memo=field(m.content,'备注',person.memo||'');
      memo.maxLength=500;
      m.submit('保存',async()=>{
        await api('set_person_note',person.id,role.value,memo.value);
        await refresh();
      });
    }}
  ];
}
