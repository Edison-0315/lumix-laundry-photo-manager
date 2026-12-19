import {api} from '../api.js';
import {state,el,button} from '../store.js';
import {invalidateLibraryPreviews} from '../previews.js';
import {reducedMotion} from '../motion.js';
import {followTransfer} from './transfer-progress.js';

export function maintenancePanel(m, run, home, refresh){
  const call=(action,key=null)=>api('library_maintenance',action,key);
  const title=m.dialog.querySelector('h2');
  const panel=el('div','maintenance-panel');
  const report=el('div','maintenance-report');
  report.setAttribute('role','status');
  title.textContent='照片库维护';
  m.content.replaceChildren(el('div','path',state.settings.library),panel,report);
  const back=()=>{
    title.textContent='管理照片库';
    m.err.textContent='';
    home();
  };
  m.buttons.replaceChildren(button('返回',back));
  function motion(node){
    if(reducedMotion())return;
    node.getAnimations().forEach(a=>a.cancel());
    node.animate([{opacity:.35,transform:'translateY(5px)'},{opacity:1,transform:'none'}],
      {duration:200,easing:'cubic-bezier(.22,.78,.3,1)'});
  }
  function show(text,lines=[]){
    report.replaceChildren(el('strong','',text));
    if(lines.length){
      const list=el('div','maintenance-list small muted');
      list.append(...lines.map(line=>el('div','',line)));
      report.append(list);
    }
    motion(report);
    report.scrollIntoView({block:'nearest'});
  }
  function action(label,fn,style='outline'){
    return button(label,run(async()=>{
      try{await fn()}catch(e){report.replaceChildren();throw e}
    }),style);
  }
  function section(name,description,...buttons){
    const group=el('section'),bar=el('div','maintenance-actions');
    bar.append(...buttons);
    group.append(el('strong','',name),el('div','small muted',description),bar);
    panel.append(group);
    return group;
  }
  async function check(mode){
    show(mode==='deep'?'正在逐个核对文件内容…':'正在检查文件位置…');
    const result=await call(mode);
    show('检查了 '+result.count+' 个文件 · '+result.issues.length+' 项问题',result.issues);
  }
  async function locate(){
    show('请选择搜索目录。按内容查找，文件改名也能匹配。');
    const plan=await call('locate');
    if(!plan)return show('已取消查找');
    show('缺失 '+plan.missing+' 个 · 匹配 '+plan.matches.length+' 个 · 读取错误 '+plan.errors.length,
      [...plan.matches.map(item=>item.src+' → '+item.dst),...plan.errors]);
    if(plan.matches.length)report.append(action('确认复制回原位（'+plan.matches.length+'）',async()=>{
      show('正在复制并校验，保留外部文件…');
      const count=await call('recover',plan.token);
      invalidateLibraryPreviews();
      show('已找回 '+count+' 个文件');
      await refresh();
    },'primary'));
  }
  section('文件检查','快速检查文件是否存在，深度检查还会核对内容。检查不会改动文件。',
    action('快速检查',()=>check('quick')),action('深度检查',()=>check('deep')),action('查找缺失文件…',locate));
  async function snapshot(mode){
    const restore=mode==='restore';
    const baseText=restore?'先选备份目录，再选新库的保存位置。正在等待选择或校验文件…':'请选择备份位置。复制和校验期间请勿关闭程序。';
    show(baseText);
    const job=await api('library_maintenance',mode,null,true);
    if(job?.task_id)report.replaceChildren();
    const result=await followTransfer(report,job);
    if(result?.cancelled)return show(restore?'已取消恢复，未创建新库':'已取消备份，未生成备份目录');
    if(!result)return show('已取消选择');
    const path=typeof result==='string'?result:result.path;
    const changed=typeof result==='object'?Number(result.changed||0):0;
    const lines=[path];
    if(!restore&&changed>0)lines.push(`提示：有 ${changed} 个文件的当前内容与最初登记哈希不同（如外部重新保存的工程），`+
      (mode==='full'?'已按当前字节完整备份。':'已记录当前校验值，管理数据备份不含照片文件。'));
    show(restore?'新库已恢复，可返回并选择「打开已有照片库」':'备份已完成',lines);
  }
  section('备份与恢复','管理数据备份需要当前库中的照片配合恢复。完整备份包括登记的原片、成片、工程和回收站。恢复时先选备份目录，再选保存位置，只生成新库。',
    action('备份管理数据…',()=>snapshot('metadata')),action('完整备份…',()=>snapshot('full')),action('恢复到新目录…',()=>snapshot('restore')));
  const space=el('span','small muted','正在统计…');
  const update=data=>{space.textContent=data.count+' 个文件 · '+(data.bytes/1048576).toFixed(2)+' MB'};
  const clear=action('清理缓存…',async()=>{
    show('清理所有照片库共用的预览缓存？再次浏览时会重新生成，保留正在使用的文件。');
    report.append(action('确认清理',async()=>{
      show('正在清理…');
      const data=await call('clear');
      update(data);
      show('已清理 '+data.removed+' 个缓存文件');
    },'primary'));
  });
  clear.disabled=true;
  section('预览缓存','所有照片库及选片来源共用，仅清理可重新生成的缩略图和预览。',space,clear);
  call('cache').then(data=>{update(data);clear.disabled=false}).catch(e=>space.textContent=e.message);
  motion(panel);
}
