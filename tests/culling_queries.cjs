// Real query boundary: hidden stack members must never enter the actionable view.
const assert=require('node:assert/strict'),{pathToFileURL}=require('node:url'),path=require('node:path');
(async()=>{
 const {createState}=await import(pathToFileURL(path.resolve(__dirname,'../pianji/ui/core/state.js')));
 const {createQueries}=await import(pathToFileURL(path.resolve(__dirname,'../pianji/ui/core/queries.js')));
 const s=createState(),q=createQueries(s);s.sourceFolder='*';
 s.sourcePhotos=[{id:'a',rating:4,files:[{kind:'jpeg'}]},{id:'b',rating:1,files:[{kind:'raw'}]},{id:'c',rating:0,files:[{kind:'jpeg'}]}];
 s.ratingFilter='min:3';assert.deepEqual(q.visible().map(p=>p.id),['a']);
 s.reviewStacks=[{id:'g',member_ids:['a','b'],cover_id:'b',manual:true}];s.stackMode='groups';
 assert.deepEqual(q.visibleStacks().map(g=>[g.id,g.member_ids,g.cover_id]),[['g',['a'],'a']]);
 s.stackId='g';assert.deepEqual(q.visible().map(p=>p.id),['a']);
 s.stackId='gone';assert.deepEqual(q.visible().map(p=>p.id),['a']);
 s.stackId=null;s.ratingFilter='unrated';assert.deepEqual(q.visible().map(p=>p.id),['c']);
 s.ratingFilter='exact:1';assert.deepEqual(q.visible().map(p=>p.id),['b']);
 console.log('PASS rating filters and scope-limited candidate members');
})().catch(e=>{console.error(e);process.exitCode=1});
