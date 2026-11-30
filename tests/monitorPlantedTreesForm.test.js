const test = require("node:test"), assert = require("node:assert/strict");

// In-memory Firestore stand-in (same behaviour as tests/sampleMonitoringVisit.test.js): collections of documents,
// equality filters, ordering, limits, cursors and transactions that apply their writes after the callback.
const tables = new Map();
const table = name => tables.get(name) || (tables.set(name, new Map()), tables.get(name));
const ref = (collectionName, id) => ({
  id,
  collectionName,
  get: async () => {
    const value = table(collectionName).get(id);
    return { id, exists: value !== undefined, data: () => value, ref: ref(collectionName, id) };
  },
});
const db = {
  collection: name => {
    const filters = [], orders = [];
    let max = Infinity, cursor = null;
    const query = {
      doc: id => ref(name, id),
      where: (field, operator, value) => { filters.push([field, operator, value]); return query; },
      orderBy: (field, direction = "asc") => { orders.push([field, direction]); return query; },
      limit: value => { max = Number(value); return query; },
      startAfter: doc => { cursor = doc.id; return query; },
      get: async () => {
        let rows = [...table(name)].filter(([, value]) => filters.every(([field, operator, expected]) => operator === "==" && value[field] === expected));
        rows.sort((a, b) => {
          for (const [field, direction] of orders) {
            const left = field === "__name__" ? a[0] : a[1][field], right = field === "__name__" ? b[0] : b[1][field];
            const compared = String(left ?? "").localeCompare(String(right ?? ""));
            if (compared) return direction === "desc" ? -compared : compared;
          }
          return 0;
        });
        if (cursor) {
          const at = rows.findIndex(([id]) => id === cursor);
          rows = at < 0 ? [] : rows.slice(at + 1);
        }
        return { docs: rows.slice(0, max).map(([id, value]) => ({ id, data: () => value, ref: ref(name, id) })), empty: rows.length === 0 };
      },
    };
    return query;
  },
  runTransaction: async callback => {
    const writes = [];
    const tx = { get: target => target.get(), create: (target, value) => writes.push([target, value, false]), update: (target, value) => writes.push([target, value, true]) };
    await callback(tx);
    writes.forEach(([target, value, merge]) => table(target.collectionName).set(target.id,
      merge ? { ...table(target.collectionName).get(target.id), ...value } : value));
  },
};

// The real visit service, with only Firestore and the cohort feature configuration replaced.
let enabled = true;
const provisionalAllowed = true;
require.cache[require.resolve("../src/config/firebase")] = { exports: { db } };
require.cache[require.resolve("../src/config/verifiedPlantingCohort")] = { exports: {
  resolveVerifiedPlantingCohortConfig: () => ({ enabled, provisionalSamplingAllowed: provisionalAllowed, provisionalSamplingPolicy: "test-only-ceil-10-percent-min-1-v1" }),
} };
const s = require("../src/services/sampleMonitoringVisit.service");
function seed() {
  tables.clear();
  enabled = true;
  table("verifiedPlantingCohorts").set("c", { source: { siteId: "site" }, samplingPlan: { status: "APPROVED", version: 1 },
    baseline: { approvalStatus: "APPROVED", sampleUnits: [{ permanentId: "TREE-001" }, { permanentId: "TREE-002" }] } });
}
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
