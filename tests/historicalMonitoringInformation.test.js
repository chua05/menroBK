// Task 7: Survival Monitoring information on the Add Historical Planting Record form.
// Real services over the in-memory Firestore: the record's previous-monitoring marker, its association with
// the linked lifecycle, and the existing Staff field assessment → Staff review → Admin approval → analytics path.
const test = require("node:test"), assert = require("node:assert/strict"), express = require("express");
const fs = require("node:fs/promises"), path = require("node:path");
const { queryMemory } = require("./helpers/queryMemory");
const memory = queryMemory();
const firebasePath = require.resolve("../src/config/firebase");
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true,
  exports: { db: memory.db, getStorageBucket() { throw Error("storage must not be reached"); } } };
const identities = { admin: { uid: "admin-1", fullName: "MENRO Admin", role: "admin" }, staff: { uid: "staff-field-1", fullName: "MENRO Staff", role: "staff" },
  participant: { uid: "participant-1", role: "participant" } };
const authPath = require.resolve("../src/middleware/auth.middleware");
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { verifyToken(req, res, next) {
  const user = identities[String(req.headers.authorization || "").replace(/^Bearer /, "")];
  if (!user) return res.status(401).json({ success: false, message: "Unauthorized" }); req.user = user; next();
} } };
const records = require("../src/services/historicalPlantingRecord.service");
const monitoring = require("../src/services/monitoring.service");
const { historicalLifecycleId } = require("../src/services/historicalMonitoringLifecycle.service");
const { getDashboard } = require("../src/services/analytics.service");

const app = express(); app.use(express.json());
app.use("/api/historical-planting-records", require("../src/routes/historicalPlantingRecord.routes"));
app.use("/api/monitoring", require("../src/routes/monitoring.routes"));
let server, base;
test.before(async () => { server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve)); base = `http://127.0.0.1:${server.address().port}/api`; });
test.after(async () => {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await fs.rm(path.join(process.cwd(), "uploads", "monitoring", "staff-field-1"), { recursive: true, force: true });
});
const call = (role, route, body, method = "POST") => fetch(`${base}${route}`, { method,
  headers: { ...(role ? { Authorization: `Bearer ${role}` } : {}), "content-type": "application/json" }, body: JSON.stringify(body) });

const admin = identities.admin, staff = identities.staff;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const yesterday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - 86_400_000));
for (const species of ["Narra", "Bakawan", "Pili"]) memory.records("seedlingInventory").set(`inv-${species}`, { species, currentQuantity: 0, isDeleted: false });
memory.records("sites").set("site-1", { siteId: "SITE-2024-001", siteName: "Mangrove Park", barangay: "Zone 1", latitude: 12.67, longitude: 123.87, status: "active" });
memory.records("users").set("staff-reviewer", { role: "staff", status: "active" });
memory.records("users").set("admin-1", { role: "admin", status: "active" });

let seq = 0;
const input = (overrides = {}) => ({
  plantingEventName: `Historical Planting ${++seq}`, originalPlantingDate: new Date(Date.UTC(2010, 0, 1) + seq * 86_400_000).toISOString().slice(0, 10), plantingPurpose: "Reforestation / Mangrove / Riverbank / Slope",
  siteId: "site-1", treesPlanted: [{ treeName: "Narra", quantity: 30 }, { treeName: "Bakawan", quantity: 20 }],
  sourceOfInformation: "MENRO 2019 report", previousMonitoringStatus: "NO_RECORDED_MONITORING_DATA", ...overrides,
});
let hash = 0;
const assessment = (record, overrides = {}) => ({
  historicalRecordId: record.id, actorRole: "staff", monitoredBy: "staff-field-1",
  totalMonitored: 50, healthyCount: 40, damagedCount: 6, deadCount: 4, monitoredDate: today, maturityStatus: "Mature", remarks: "Full count",
  metadata: { latitude: 12.67, longitude: 123.87, capturedAt: new Date().toISOString() },
  imageHash: `t7-hash-${++hash}`, imageDetails: { format: "jpeg" },
  file: { originalname: "field.jpg", mimetype: "image/jpeg", size: 5, buffer: Buffer.from("field") }, ...overrides,
});
const lifecycleOf = record => memory.records("monitoringRecords").get(record.monitoringLifecycleId);
const lifecyclesFor = id => [...memory.records("monitoringRecords").values()].filter(row => row.historicalRecordId === id);

test("without previous monitoring: an explicit 'no recorded monitoring data' choice, no fabricated results, still eligible", async () => {
  const counter = JSON.stringify([...memory.records("counters")]);
  await assert.rejects(records.createHistoricalRecord(admin, input({ previousMonitoringStatus: undefined })),
    error => error.status === 400 && error.fieldErrors?.previousMonitoringStatus === "Select whether the planting was monitored before it was encoded.",
    "an Add must state the choice; nothing is defaulted");
  assert.equal(JSON.stringify([...memory.records("counters")]), counter, "a refused Add reserves no record number");
  const explicit = await records.createHistoricalRecord(admin, input({ previousMonitoringStatus: "NO_RECORDED_MONITORING_DATA" }));
  assert.equal(explicit.previousMonitoringStatus, "NO_RECORDED_MONITORING_DATA");
  assert.equal(explicit.previousMonitoringNotes, "");
  for (const record of [explicit]) {
    const lifecycle = lifecycleOf(record);
    assert.deepEqual(lifecycle.history, [], "no observation is fabricated");
    assert.equal(lifecycle.monitoringStatus, "Not Yet Monitored");
    for (const key of ["healthyCount", "survivalRate", "monitoredDate", "totalMonitored"]) assert.equal(key in record, false, `${key} is not stored on the record`);
    const view = await monitoring.getMonitoringRecordById(record.monitoringLifecycleId);
    assert.equal(view.status, "Available for Monitoring", "future monitoring follows the existing rules");
  }
});

test("with previous monitoring: the marker and notes are stored as reference only; no observation is created", async () => {
  const record = await records.createHistoricalRecord(admin, input({ previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM",
    previousMonitoringNotes: "  CENRO Sorsogon survival count, March 2021; report on file  " }));
  assert.equal(record.previousMonitoringStatus, "MONITORED_OUTSIDE_SYSTEM");
  assert.equal(record.previousMonitoringNotes, "CENRO Sorsogon survival count, March 2021; report on file");
  assert.deepEqual(lifecycleOf(record).history, []);
  const view = await monitoring.getMonitoringRecordById(record.monitoringLifecycleId);
  assert.equal(view.monitoringStatus, "Not Yet Monitored", "earlier monitoring outside the system is not an approved assessment");

  const refused = [
    [{ previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM" }, "previousMonitoringNotes"],
    [{ previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM", previousMonitoringNotes: "x".repeat(1001) }, "previousMonitoringNotes"],
    [{ previousMonitoringStatus: "NO_RECORDED_MONITORING_DATA", previousMonitoringNotes: "Monitored in 2020" }, "previousMonitoringNotes"],
    [{ previousMonitoringStatus: "APPROVED" }, "previousMonitoringStatus"],
    [{ previousMonitoringStatus: true }, "previousMonitoringStatus"],
  ];
  for (const [overrides, field] of refused) {
    await assert.rejects(records.createHistoricalRecord(admin, input(overrides)), error => error.status === 400 && Boolean(error.fieldErrors?.[field]), JSON.stringify(overrides));
  }
  // Survival figures have one entry path only: the Staff field assessment.
  for (const field of ["healthyCount", "damagedCount", "deadCount", "totalMonitored", "monitoredDate", "survivalRate"]) {
    await assert.rejects(records.createHistoricalRecord(admin, input({ [field]: 1 })), error => error.status === 400 && error.fieldErrors?.[field] === "This field is not supported.");
  }
});

test("edits keep, change and audit the marker; legacy records are not back-filled", async () => {
  const record = await records.createHistoricalRecord(admin, input());
  const base = input({ plantingEventName: record.plantingEventName, originalPlantingDate: record.originalPlantingDate, previousMonitoringStatus: undefined });
  const kept = await records.updateHistoricalRecord(admin, record.id, { ...base, remarks: "Logbook p.4", editReason: "Note", expectedVersion: 1 });
  assert.equal(kept.previousMonitoringStatus, "NO_RECORDED_MONITORING_DATA", "an edit without the field keeps the stored marker");
  assert.deepEqual(kept.changeHistory.at(-1).changedFields, ["remarks"]);
  const changed = await records.updateHistoricalRecord(admin, record.id, { ...base, remarks: "Logbook p.4", previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM",
    previousMonitoringNotes: "Barangay count 2020", editReason: "Found monitoring report", expectedVersion: 2 });
  assert.deepEqual(changed.changeHistory.at(-1).changedFields, ["previousMonitoringStatus", "previousMonitoringNotes"]);
  assert.deepEqual(lifecycleOf(record).history, []);

  const legacy = await records.createHistoricalRecord(admin, input());
  const stored = memory.records("historicalPlantingRecords").get(legacy.id);
  delete stored.previousMonitoringStatus; delete stored.previousMonitoringNotes;
  const edited = await records.updateHistoricalRecord(admin, legacy.id, { ...input({ plantingEventName: legacy.plantingEventName, originalPlantingDate: legacy.originalPlantingDate, previousMonitoringStatus: undefined }), remarks: "x", editReason: "Note", expectedVersion: 1 });
  assert.equal("previousMonitoringStatus" in edited, false, "nothing is claimed for a record saved before the marker existed");
});

test("multiple planted species: one lifecycle holds the breakdown; assessments are checked against the total planted", async () => {
  const record = await records.createHistoricalRecord(admin, input({ treesPlanted: [{ treeName: "Narra", quantity: 30 }, { treeName: "Bakawan", quantity: 20 }, { treeName: "Pili", quantity: 10 }] }));
  const lifecycle = lifecycleOf(record);
  assert.deepEqual(lifecycle.treesPlanted, [{ treeName: "Narra", quantity: 30 }, { treeName: "Bakawan", quantity: 20 }, { treeName: "Pili", quantity: 10 }]);
  assert.equal(lifecycle.species, "", "a mixed planting is not labelled with one species");
  assert.equal(lifecycle.quantityPlanted, 60);
  await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(record, { totalMonitored: 61, healthyCount: 51, damagedCount: 6, deadCount: 4 })), /Total Trees Planted \(60\)/);
  const submitted = await monitoring.createHistoricalMonitoringObservation(assessment(record, { totalMonitored: 60, healthyCount: 50, damagedCount: 6, deadCount: 4 }));
  assert.equal(submitted.history.at(-1).isFullCohortAssessment, true);
});

test("monitoring dates: not before the planting/window start, not in the future", async () => {
  const record = await records.createHistoricalRecord(admin, input({ originalPlantingDate: yesterday }));
  for (const [monitoredDate, pattern] of [
    ["2999-01-01", /future/],
    [yesterday, /cannot be earlier than the current monitoring date|within the monitoring period/],
    ["2019-06-05", /cannot be earlier than the current monitoring date|within the monitoring period/],
    ["2026-02-30", /valid calendar date/],
  ]) await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(record, { monitoredDate })), pattern, monitoredDate);
  assert.ok(lifecycleOf(record).startMonitoringDate >= record.originalPlantingDate, "the window never opens before the planting date");
  const accepted = await monitoring.createHistoricalMonitoringObservation(assessment(record, { monitoredDate: today }));
  assert.equal(accepted.history.at(-1).monitoredDate, today);
});

test("invalid quantities are refused and nothing is written", async () => {
  const record = await records.createHistoricalRecord(admin, input());
  for (const overrides of [
    { healthyCount: -1, damagedCount: 47, deadCount: 4 },
    { healthyCount: 39.5, damagedCount: 6.5, deadCount: 4 },
    { totalMonitored: 0, healthyCount: 0, damagedCount: 0, deadCount: 0 },
    { totalMonitored: 51, healthyCount: 41 },
    { healthyCount: 40, damagedCount: 6, deadCount: 3 },
  ]) await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(record, overrides)), /Total trees checked|must equal the total/, JSON.stringify(overrides));
  assert.deepEqual(lifecycleOf(record).history, []);
});

test("survival rate = (Healthy + Damaged living) / Total monitored, per the existing policy", async () => {
  for (const [counts, expected] of [[[40, 6, 4], 92], [[0, 50, 0], 100], [[0, 0, 50], 0], [[1, 0, 2], 33.33]]) {
    const total = counts.reduce((a, b) => a + b, 0);
    const record = await records.createHistoricalRecord(admin, input({ treesPlanted: [{ treeName: "Narra", quantity: Math.max(total, 50) }] }));
    const submitted = await monitoring.createHistoricalMonitoringObservation(assessment(record,
      { totalMonitored: total, healthyCount: counts[0], damagedCount: counts[1], deadCount: counts[2] }));
    const entry = submitted.history.at(-1);
    assert.equal(entry.survivalRate, expected, counts.join("/"));
    assert.equal(entry.survivingCount, counts[0] + counts[1], "damaged-but-living trees survive");
  }
});

test("duplicates: one lifecycle per record (also on retry), one outstanding assessment, one use per image", async () => {
  const clientSubmissionId = "6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
  const first = await records.createHistoricalRecord(admin, input({ plantingEventName: "Retry Planting", originalPlantingDate: "2005-05-05", clientSubmissionId }));
  const retried = await records.createHistoricalRecord(admin, input({ plantingEventName: "Retry Planting", originalPlantingDate: "2005-05-05", clientSubmissionId }));
  assert.equal(retried.id, first.id);
  assert.equal(lifecyclesFor(first.id).length, 1);
  await assert.rejects(records.createHistoricalRecord(admin, input({ plantingEventName: "Retry Planting", originalPlantingDate: "2005-05-05" })), error => error.code === "HISTORICAL_RECORD_DUPLICATE");
  assert.equal(lifecyclesFor(first.id).length, 1);

  const submitted = await monitoring.createHistoricalMonitoringObservation(assessment(first, { imageHash: "t7-shared-image" }));
  await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(first)), error => error.code === "OUTSTANDING_OBSERVATION_EXISTS");
  const other = await records.createHistoricalRecord(admin, input());
  await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(other, { imageHash: "t7-shared-image" })), /Duplicate monitoring image/);
  assert.equal(lifecycleOf(first).history.length, 1);
  assert.equal(submitted.history.length, 1);
});

test("record, lifecycle and observation are associated both ways; the Survival Monitoring list returns the planting", async () => {
  const record = await records.createHistoricalRecord(admin, input({ previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM", previousMonitoringNotes: "DENR 2020" }));
  assert.equal(record.monitoringLifecycleId, historicalLifecycleId(record.id));
  const lifecycle = lifecycleOf(record);
  assert.equal(lifecycle.historicalRecordId, record.id);
  assert.equal(lifecycle.siteId, "site-1");
  assert.equal(lifecycle.authoritativePlantingDate, record.originalPlantingDate);
  const submitted = await monitoring.createHistoricalMonitoringObservation(assessment(record));
  assert.equal(submitted.history.at(-1).historicalRecordId, record.id);

  const listed = (await monitoring.getAllMonitoringRecords()).find(row => row.id === record.monitoringLifecycleId);
  assert.ok(listed, "eligible historical planting is retrievable by Survival Monitoring");
  assert.equal(listed.sourceRecordType, "HISTORICAL");
  assert.equal(listed.monitoringNumber, record.monitoringNumber);
  assert.equal(listed.monitoringStatus, "Not Yet Monitored");

  await records.archiveHistoricalRecord(admin, record.id, { reason: "Encoded in error", expectedVersion: 1 });
  assert.equal((await monitoring.getAllMonitoringRecords()).some(row => row.id === record.monitoringLifecycleId), false, "archived plantings leave the list");
});

test("official analytics: unapproved assessments never count; Admin-approved ones count once", async () => {
  // Isolated dataset: one record, its lifecycle and assessment, through the real services.
  const keep = [...memory.records("monitoringRecords").keys()];
  for (const id of keep) memory.records("monitoringRecords").set(id, { ...memory.records("monitoringRecords").get(id), archived: true });
  const record = await records.createHistoricalRecord(admin, input({ previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM", previousMonitoringNotes: "Old count: 45 of 50 alive" }));
  const survival = async () => (await getDashboard({})).summary.overallSurvivalRate;
  assert.equal(await survival(), null, "the marker and its notes never produce a survival figure");

  const submitted = await monitoring.createHistoricalMonitoringObservation(assessment(record, { monitoredBy: "staff-field-1" }));
  const entry = submitted.history.at(-1);
  assert.equal(await survival(), null, "Pending Review is excluded");
  await monitoring.reviewMonitoringObservation({ monitoringId: submitted.id, observationId: entry.id, expectedVersion: 0, actorId: "staff-reviewer", actorRole: "staff" });
  assert.equal(await survival(), null, "Staff review alone is excluded");
  await monitoring.approveMonitoringObservation({ monitoringId: submitted.id, observationId: entry.id, expectedVersion: 1, actorId: "admin-1", actorRole: "admin" });
  assert.equal(await survival(), 92, "approved: (40 + 6) / 50");
  const dashboard = await getDashboard({});
  assert.equal(dashboard.monitoringConditions.reduce((sum, row) => sum + row.count, 0), 50, "counted once");
});

test("unauthorized access: only Admin saves the section; only Staff submit assessments; Admin cannot submit", async () => {
  for (const role of ["staff", "participant", null]) {
    const response = await call(role, "/historical-planting-records", input({ previousMonitoringStatus: "NO_RECORDED_MONITORING_DATA" }));
    assert.equal(response.status, role ? 403 : 401, `${role} cannot add a historical record`);
  }
  await assert.rejects(records.createHistoricalRecord(staff, input()), error => error.status === 403);
  const record = await records.createHistoricalRecord(admin, input());
  await assert.rejects(records.updateHistoricalRecord(staff, record.id, { ...input({ plantingEventName: record.plantingEventName, originalPlantingDate: record.originalPlantingDate }),
    previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM", previousMonitoringNotes: "x", editReason: "x", expectedVersion: 1 }), error => error.status === 403);
  for (const role of ["admin", "participant"]) {
    const response = await call(role, "/monitoring", { historicalRecordId: record.id, totalMonitored: 50, healthyCount: 50, damagedCount: 0, deadCount: 0 });
    assert.equal(response.status, 403, `${role} cannot submit a monitoring observation`);
  }
  await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(record, { actorRole: "admin", monitoredBy: "admin-1" })), error => error.status === 403);
  assert.deepEqual(lifecycleOf(record).history, []);
});

test("atomic save: if the lifecycle cannot be written, neither the record nor its number or duplicate key is saved", async () => {
  const year = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", year: "numeric" }).format(new Date());
  const counter = memory.records("counters").get(`historicalPlantingRecords_${year}`);
  const next = `HPR-${year}-${String(Number(counter.lastNumber) + 1).padStart(3, "0")}`;
  memory.records("monitoringRecords").set(historicalLifecycleId(next), { historicalRecordId: "HPR-OTHER" });
  const keysBefore = memory.records("historicalPlantingRecordKeys").size;
  await assert.rejects(records.createHistoricalRecord(admin, input({ previousMonitoringStatus: "MONITORED_OUTSIDE_SYSTEM", previousMonitoringNotes: "x" })), /inconsistent/);
  assert.equal(memory.records("historicalPlantingRecords").has(next), false);
  assert.equal(memory.records("counters").get(`historicalPlantingRecords_${year}`).lastNumber, counter.lastNumber);
  assert.equal(memory.records("historicalPlantingRecordKeys").size, keysBefore);
  memory.records("monitoringRecords").delete(historicalLifecycleId(next));
});
