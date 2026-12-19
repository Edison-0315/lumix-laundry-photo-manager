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
 s.view='library';s.libraryScope='all';s.activity=null;s.person='all';s.ratingFilter='all';s.date='all';s.stackId=null;
 s.photos=[{id:'old',activity_id:'a',captured_at:'2026-01-01',assets:[{kind:'jpeg'},{kind:'raw'}]},
   {id:'unknown',activity_id:'b',assets:[{kind:'jpeg'}]},
   {id:'new',activity_id:'b',captured_at:'2026-11-11',identity_ids:['i'],assets:[{kind:'jpeg'}]}];
 assert.deepEqual(q.visible().map(p=>p.id),['new','old','unknown']);assert.equal(q.libraryFolderMode(),false);
 assert.deepEqual(s.photos.map(p=>p.id),['old','unknown','new']);
 s.activity='b';assert.deepEqual(q.visible().map(p=>p.id),['new','unknown']);s.identityId='i';assert.deepEqual(q.visible().map(p=>p.id),['new']);
 s.identityId=null;s.activity=null;s.format='raw';assert.deepEqual(q.visible().map(p=>p.id),['old']);
 console.log('PASS aggregate scope sort, identity/activity/format and associated asset boundary');
 s.libraryScope='identities';s.format='all';s.browse='folders';s.identities=[{id:'i',name:'跨活动模特',cover_photo_id:'new'}];
 assert(q.libraryFolderMode());assert.deepEqual(q.libraryFolders().map(f=>[f.kind,f.identity,f.count,f.examples[0].id]),[['identity','i',1,'new']]);
 console.log('PASS cross-activity identity folder scope and cover');
})().catch(e=>{console.error(e);process.exitCode=1});
