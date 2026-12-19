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
  const parent=parentLocation();if(!parent)return;
  beginNavigation();
  const match=[...state.history].reverse().find(entry=>entry.library===state.settings.library&&entry.scan===state.scanId&&fields.every(key=>entry[key]===parent[key]));
  resetLibrarySelection();Object.assign(state,parent);state.onlySelected=false;state.current=null;
  await refresh({navigationOnly:true,folderReturn:match?.returnFolder,scroll:match?.scroll||0});
}
export function parentLocation(){
  const parent=Object.fromEntries(fields.map(key=>[key,state[key]]));
  if(state.stackId){parent.stackId=null;return parent}
  if(state.view==='sd'){
    if(!state.sourceFolder)return null;
    parent.sourceFolder=state.sourceFolder==='*'?'':state.sourceFolder.split('/').slice(0,-1).join('/');parent.date='all';return parent;
  }
  if(state.libraryScope==='all'||state.libraryScope==='identities')return null;
  if(state.identityId){Object.assign(parent,{libraryScope:'identities',identityId:null,activity:null,person:'all',stage:'all',browse:'folders',date:'all'});return parent}
  if(state.person!=='all'||state.browse==='photos'){Object.assign(parent,{person:'all',stage:'all',browse:'folders',date:'all'});return parent}
  return null;
}
export const hasParent=()=>Boolean(parentLocation());
