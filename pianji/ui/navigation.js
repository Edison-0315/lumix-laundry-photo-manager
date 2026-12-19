import {state,$,resetLibrarySelection} from './store.js';
const fields=['view','libraryScope','activity','person','identityId','stage','browse','sourceFolder','date','format','ratingFilter','stackMode','stackId'];
state.history=[];
/** Invalidate asynchronous navigation work even when the user picks the same destination. */
export function beginNavigation(){return state.navigationRevision=(state.navigationRevision||0)+1}
export function clearHistory(){state.history=[]}
export function remember(returnFolder=null){
  const entry=Object.fromEntries(fields.map(key=>[key,state[key]]));entry.library=state.settings.library;entry.scan=state.scanId;entry.scroll=$('#gallery')?.scrollTop||0;
  entry.returnFolder=returnFolder;
  const last=state.history.at(-1);
  if(!last||fields.some(key=>last[key]!==entry[key])||last.library!==entry.library||last.scan!==entry.scan)state.history.push(entry);
  else if(returnFolder){last.returnFolder=returnFolder;last.scroll=entry.scroll}
  if(state.history.length>80)state.history.shift();
}
export async function goBack(refresh){
  if(state.busy)return;
  beginNavigation();
  while(state.history.length){
    const entry=state.history.pop();
    if(entry.library!==state.settings.library||entry.view==='sd'&&entry.scan!==state.scanId)continue;
    if(entry.view==='library'&&entry.activity&&!state.activities.some(a=>a.id===entry.activity))continue;
    if(entry.identityId&&!state.identities.some(i=>i.id===entry.identityId))continue;
    resetLibrarySelection();for(const key of fields)state[key]=entry[key];
    await refresh({folderReturn:entry.returnFolder,scroll:entry.scroll});return;
  }
  $('#back').disabled=true;
}
