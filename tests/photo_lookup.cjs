const assert = require("node:assert/strict");
(async () => {
  const {findNumbers} = await import("../pianji/ui/core/photo-lookup.js");
  const photos = [
    {id:"a",stem:"P1004821",activity_id:"one"},
    {id:"b",stem:"P1004856",activity_id:"one"},
    {id:"c",stem:"DSC_4821",activity_id:"two"},
    {id:"d",stem:"DSC_0002",activity_id:"two"},
  ];
  const matches = (text, scope) => findNumbers(text, photos, scope).map(r=>[r.token,r.photos.map(p=>p.id)]);
  assert.deepEqual(matches("老师，４８５６、4821 和 4902 麻烦精修一下！还有 4856", "one"),
    [["4856",["b"]],["4821",["a"]],["4902",[]]]);
  assert.deepEqual(matches("4821，0002"), [["4821",["a","c"]],["0002",["d"]]]);
  assert.deepEqual(matches("P1004821.RW2、DSC_4821.jpg"), [["P1004821",["a"]],["DSC_4821",["c"]]]);
  assert.deepEqual(matches("2026-12-13 18:52 这是我手机号 13800000000，选 0002 这 1 张"),[["0002",["d"]]]);
  assert.deepEqual(matches("4856 4821").map(x=>x[0]),["4856","4821"]);
  photos.push({id:"e",stem:"海边",activity_id:"one"});
  assert.deepEqual(matches("海边.jpg / DSC_4821.JPG、0002"),[["海边",["e"]],["DSC_4821",["c"]],["0002",["d"]]]);
  assert.deepEqual(matches("4821、4856-0002").map(r=>r[0]),["4821","4856","0002"]);
  console.log("PASS chat numbers, filenames, duplicates, leading zeros, activity scope and input order");
})().catch(e=>{console.error(e);process.exitCode=1});
