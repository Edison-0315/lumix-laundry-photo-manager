import {state, $, el, resetLibrarySelection, error} from '../store.js';
import {api} from '../api.js';
import {remember, beginNavigation, rememberTopScroll, recallTopScroll} from '../navigation.js';
import {restoreGalleryScroll} from '../gallery.js';
import {icon} from '../icons.js';

/** Derived navigation over the existing catalog; never owns a second photo list. */
export async function readAllPeople(activities) {
  return (await Promise.all(activities.map(a=>api('list_people',a.id)))).flat();
}
export function createAllPhotosController({refresh,render}) {
  let metadataTicket=0,pending=null,loadedKey='',loadedRows=null;
  function syncPeople(activities,force=false){
    const library=state.settings.library,key=JSON.stringify([library,activities.map(a=>a.id)]);
    if(pending?.key===key)return pending.promise;
    if(!force&&key===loadedKey&&state.allPeople===loadedRows)return Promise.resolve(loadedRows);
    const ticket=++metadataTicket;
    const promise=readAllPeople(activities).then(rows=>{
      // These are library metadata, not a stage/rating selection. An in-scope
      // filter change must not abandon the only pending load of its options.
      if(ticket===metadataTicket&&library===state.settings.library&&state.view==='library'&&state.libraryScope==='all'){
        state.allPeople=loadedRows=rows;loadedKey=key;renderNavigation();
      }
      return rows;
    }).finally(()=>{if(pending?.ticket===ticket)pending=null});
    pending={key,ticket,promise};return promise;
  }
  const entry=$('#all-photos');entry.prepend(icon('image'));
  const scope=el('div','all-photos-scope');scope.id='all-photos-scope';scope.hidden=true;
  const activity=el('select'),person=el('select');
  activity.id='all-photos-activity-filter';person.id='all-photos-person-filter';
  function label(text,input){input.setAttribute('aria-label',text);const node=el('label','',text);node.append(input);return node}
  scope.append(label('活动',activity),label('人物',person));$('#library-breadcrumbs').after(scope);
  const safe=fn=>()=>Promise.resolve().then(fn).catch(error);
  entry.onclick=safe(async()=>{
    if(state.busy)return;
    if(state.view==='library'&&state.libraryScope==='all'&&!state.activity&&state.person==='all'&&!state.identityId&&state.stage==='all'&&state.date==='all'&&state.format==='all'&&state.ratingFilter==='all'&&state.stackMode==='flat'&&!state.stackId&&!state.onlySelected){beginNavigation();return;}
    beginNavigation();rememberTopScroll();remember();resetLibrarySelection();
    state.libraryScope='all';state.view='library';state.activity=null;state.person='all';state.identityId=null;
    state.stage='all';state.date='all';state.format='all';state.ratingFilter='all';state.stackMode='flat';state.browse='photos';
    render();
    const savedScroll=recallTopScroll();if(savedScroll>0)restoreGalleryScroll(savedScroll);
  });
  activity.onchange=safe(async()=>{
    beginNavigation();remember();resetLibrarySelection();state.activity=activity.value||null;state.person='all';await refresh();
  });
  person.onchange=safe(async()=>{
    beginNavigation();remember();resetLibrarySelection();
    const value=person.value;state.identityId=value.startsWith('identity:')?value.slice(9):null;
    state.person=value.startsWith('person:')?value.slice(7):'all';await refresh();
  });
  function option(parent,value,name){const item=el('option','',name);item.value=value;parent.append(item)}
  function renderNavigation(){
    const active=state.view==='library'&&state.libraryScope==='all';
    entry.classList.toggle('active',active);entry.setAttribute('aria-current',active?'page':'false');entry.disabled=state.busy||!state.settings.library_available;
    scope.hidden=!active;if(!active)return;
    syncPeople(state.activities).catch(error);
    activity.replaceChildren();option(activity,'','全部活动');for(const a of state.activities)option(activity,a.id,a.name);activity.value=state.activity||'';
    person.replaceChildren();option(person,'all','全部人物');
    if(state.identities.length){const group=el('optgroup');group.label='跨活动人物';for(const i of state.identities)option(group,'identity:'+i.id,i.name);person.append(group)}
    for(const a of state.activities.filter(a=>!state.activity||a.id===state.activity)){
      const people=state.allPeople.filter(p=>p.activity_id===a.id);if(!people.length)continue;
      const group=el('optgroup');group.label=a.name;for(const p of people)option(group,'person:'+p.id,p.name);person.append(group);
    }
    person.value=state.identityId?'identity:'+state.identityId:state.person==='all'?'all':'person:'+state.person;
    activity.disabled=person.disabled=state.busy;
    $('#library-breadcrumbs').replaceChildren(el('span','','所有照片'),el('span','small muted','/ '+(state.activity?state.activities.find(a=>a.id===state.activity)?.name||'活动':'全部活动')));
  }
  return {renderNavigation,syncPeople};
}
