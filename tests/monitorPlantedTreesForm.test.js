const test=require("node:test"),assert=require("node:assert/strict");
const tables=new Map(),table=n=>tables.get(n)||(tables.set(n,new Map()),tables.get(n));const ref=(c,id)=>({id,collectionName:c,get:async()=>{const v=table(c).get(id);return{id,exists:v!==undefined,data:()=>v,ref:ref(c,id)}}});const db={collection:c=>{const filters=[],orders=[];let max=Infinity,cursor=null;const query={doc:id=>ref(c,id),where:(field,operator,value)=>{filters.push([field,operator,value]);return query},orderBy:(field,direction="asc")=>{orders.push([field,direction]);return query},limit:value=>{max=Number(value);return query},startAfter:doc=>{cursor=doc.id;return query},get:async()=>{let rows=[...table(c)].filter(([,v])=>filters.every(([f,o,x])=>o==="=="&&v[f]===x));rows.sort((a,b)=>{for(const [field,direction] of orders){const av=field==="__name__"?a[0]:a[1][field],bv=field==="__name__"?b[0]:b[1][field];const cmp=String(av??"").localeCompare(String(bv??""));if(cmp)return direction==="desc"?-cmp:cmp}return 0});if(cursor){const at=rows.findIndex(([id])=>id===cursor);rows=at<0?[]:rows.slice(at+1)}return{docs:rows.slice(0,max).map(([id,v])=>({id,data:()=>v,ref:ref(c,id)})),empty:rows.length===0}}};return query},runTransaction:async fn=>{const w=[],tx={get:r=>r.get(),create:(r,v)=>w.push([r,v,false]),update:(r,v)=>w.push([r,v,true])};await fn(tx);w.forEach(([r,v,u])=>table(r.collectionName).set(r.id,u?{...table(r.collectionName).get(r.id),...v}:v));}};
let enabled=true,provisionalAllowed=true;const fp=require.resolve("../src/config/firebase"),cp=require.resolve("../src/config/verifiedPlantingCohort");require.cache[fp]={exports:{db}};require.cache[cp]={exports:{resolveVerifiedPlantingCohortConfig:()=>({enabled,provisionalSamplingAllowed:provisionalAllowed,provisionalSamplingPolicy:"test-only-ceil-10-percent-min-1-v1"})}};const s=require("../src/services/sampleMonitoringVisit.service");
function seed(){tables.clear();enabled=true;table("verifiedPlantingCohorts").set("c",{source:{siteId:"site"},samplingPlan:{status:"APPROVED",version:1},baseline:{approvalStatus:"APPROVED",sampleUnits:[{permanentId:"TREE-001"},{permanentId:"TREE-002"}]}})}
// Task 6 (Monitor Planted Trees form audit): regression checks of the real save/submit service and validation
// behind the form's Save Draft and Submit Monitoring Visit buttons. No production data or emulator is touched.
const assessments=[{sampleId:"TREE-001",condition:"Healthy",heightCentimeters:120},{sampleId:"TREE-002",condition:"Dead",remarks:"Dried out"}];
test("Task 6: a submitted visit cannot be submitted twice, with the same or a newer version",async()=>{
  seed();const visit=await s.create({actorRole:"staff",cohortId:"c",actorId:"staff",visitDate:"2026-11-01",testOnly:true});
  const submitted=await s.save({actorRole:"staff",visitId:visit.id,actorId:"staff",expectedVersion:0,submit:true,assessments,dateMonitored:"2026-11-01"});
  assert.equal(submitted.status,"PENDING_ADMIN_APPROVAL");assert.equal(submitted.version,1);
  for(const expectedVersion of [0,1])await assert.rejects(s.save({actorRole:"staff",visitId:visit.id,actorId:"staff",expectedVersion,submit:true,assessments}),error=>error.status===409&&/no longer editable/.test(error.message));
  const stored=await s.get(visit.id);assert.equal(stored.version,1);assert.equal(stored.history.filter(entry=>entry.status==="PENDING_ADMIN_APPROVAL").length,1);
});
test("Task 6: totals and survival are derived from the saved trees; client totals are ignored",async()=>{
  seed();const visit=await s.create({actorRole:"staff",cohortId:"c",actorId:"staff",visitDate:"2026-11-01",testOnly:true});
  const saved=await s.save({actorRole:"staff",visitId:visit.id,actorId:"staff",expectedVersion:0,submit:true,dateMonitored:"2026-11-01",
    assessments:assessments.map(row=>({...row,summary:{healthy:99}})),summary:{healthy:99,survivalRate:100}});
  assert.equal(saved.summary.healthy,1);assert.equal(saved.summary.confirmedDead,1);assert.equal(saved.summary.total,2);assert.equal(saved.summary.survivalRate,50);
});
test("Task 6: only the creating Staff member saves; other Staff and Admin are refused without a write",async()=>{
  seed();const visit=await s.create({actorRole:"staff",cohortId:"c",actorId:"staff",visitDate:"2026-11-01",testOnly:true});
  await assert.rejects(s.save({actorRole:"staff",visitId:visit.id,actorId:"other-staff",expectedVersion:0,assessments}),error=>error.status===409);
  await assert.rejects(s.save({actorRole:"admin",visitId:visit.id,actorId:"admin",expectedVersion:0,assessments}),error=>error.status===403);
  assert.equal((await s.get(visit.id)).version,0);
});
test("Task 6: the form context names the visit's own due date separately from the next visit's date",async()=>{
  seed();table("verifiedPlantingCohorts").get("c").permanentSampleSchedule={nextVisitNumber:3,nextScheduledDueDate:"2027-02-01"};
  const visit=await s.create({actorRole:"staff",cohortId:"c",actorId:"staff",visitDate:"2026-11-01",testOnly:true});
  const schedule=(await s.get(visit.id,{actorId:"staff",actorRole:"staff"})).visitContext.schedule;
  assert.equal(schedule.scheduledDueDate,"2026-11-01");assert.equal(schedule.nextMonitoringDate,"2027-02-01");
});
