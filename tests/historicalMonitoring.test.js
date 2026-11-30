// Historical Planting Records in Tree Survival Monitoring: lifecycle registration on save, Staff field
// assessments through the existing review/approval workflow, and no fabricated monitoring.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { queryMemory } = require("./helpers/queryMemory");
const memory = queryMemory();
const firebasePath = require.resolve("../src/config/firebase");
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db: memory.db } };
const records = require("../src/services/historicalPlantingRecord.service");
const monitoring = require("../src/services/monitoring.service");
const { historicalLifecycleId } = require("../src/services/historicalMonitoringLifecycle.service");

const admin = { uid: "admin-1", fullName: "MENRO Admin", role: "admin" };
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const reporters = ["staff-field-1", "staff-field-2"];
for (const species of ["Narra", "Bakawan"]) memory.records("seedlingInventory").set(`inv-${species}`, { species, currentQuantity: 0, isDeleted: false });
memory.records("sites").set("site-1", { siteId: "SITE-2024-001", siteName: "Mangrove Park", barangay: "Zone 1", latitude: 12.67, longitude: 123.87, status: "active" });
memory.records("users").set("staff-reviewer", { role: "staff", status: "active" });
memory.records("users").set("admin-1", { role: "admin", status: "active" });
test.after(async () => { for (const id of reporters) await fs.rm(path.join(process.cwd(), "uploads", "monitoring", id), { recursive: true, force: true }); });

const input = (overrides = {}) => ({
  plantingEventName: "2019 Coastal Planting", originalPlantingDate: "2019-06-05", plantingPurpose: "Reforestation / Mangrove / Riverbank / Slope",
  siteId: "site-1", treesPlanted: [{ treeName: "Narra", quantity: 30 }, { treeName: "Bakawan", quantity: 20 }],
  sourceOfInformation: "MENRO 2019 report", previousMonitoringStatus: "NO_RECORDED_MONITORING_DATA", ...overrides,
});
let hash = 0;
const assessment = (record, overrides = {}) => ({
  historicalRecordId: record.id, actorRole: "staff", monitoredBy: "staff-field-1",
  totalMonitored: 50, healthyCount: 40, damagedCount: 6, deadCount: 4, monitoredDate: today, maturityStatus: "Mature", remarks: "Full count",
  metadata: { latitude: 12.67, longitude: 123.87, capturedAt: new Date().toISOString() },
  imageHash: `historical-hash-${++hash}`, imageDetails: { format: "jpeg" },
  file: { originalname: "field.jpg", mimetype: "image/jpeg", size: 5, buffer: Buffer.from("field") }, ...overrides,
});
const lifecycleOf = record => memory.records("monitoringRecords").get(record.monitoringLifecycleId);
const shown = async record => monitoring.getMonitoringRecordById(record.monitoringLifecycleId);

test("saving a historical record registers one linked lifecycle with a MON number and no observations", async () => {
  const record = await records.createHistoricalRecord(admin, input());
  assert.match(record.monitoringNumber, /^MON-\d{4}-\d{3}$/);
  assert.equal(record.monitoringLifecycleId, historicalLifecycleId(record.id));
  const lifecycle = lifecycleOf(record);
  assert.equal(lifecycle.historicalRecordId, record.id);
  assert.equal(lifecycle.sourceRecordType, "HISTORICAL");
  assert.equal(lifecycle.monitoringNumber, record.monitoringNumber);
  assert.deepEqual(lifecycle.history, [], "registration never fabricates an observation");
  assert.equal(lifecycle.quantityPlanted, 50);
  assert.equal(lifecycle.authoritativePlantingDate, "2019-06-05");
  assert.equal(lifecycle.startMonitoringDate, today, "the window opens at registration, not at the 2019 planting date");
  assert.equal(lifecycle.coverageMethod, "PENDING_MENRO_DECISION");
  assert.equal(lifecycle.plantingReportId, "", "not linked to any planting report");
  const view = await shown(record);
  assert.equal(view.monitoringStatus, "Not Yet Monitored");
  assert.equal(view.condition, "Not Yet Monitored");
  assert.equal(view.status, "Available for Monitoring");
});

test("Staff field assessments use the existing structure and stay pending until Admin approval", async () => {
  const record = await records.createHistoricalRecord(admin, input({ plantingEventName: "Assessed Planting", originalPlantingDate: "2018-01-10" }));
  for (const [overrides, pattern] of [
    [{ actorRole: "admin" }, /Only MENRO Staff/],
    [{ totalMonitored: 51, healthyCount: 41 }, /between 1 and the Total Trees Planted \(50\)/],
    [{ healthyCount: 1 }, /must equal the total/],
    [{ monitoredDate: "2999-01-01" }, /future/],
    [{ metadata: { latitude: null, longitude: null } }, /GPS location metadata/],
  ]) await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(record, overrides)), pattern);
  assert.deepEqual(lifecycleOf(record).history, []);

  const submitted = await monitoring.createHistoricalMonitoringObservation(assessment(record));
  const entry = submitted.history.at(-1);
  assert.equal(entry.reviewStatus, "Pending Review");
  assert.equal(entry.historicalRecordId, record.id);
  assert.equal(entry.isFullCohortAssessment, true);
  assert.equal(entry.cohortQuantityAtObservation, 50);
  assert.equal(submitted.monitoringStatus, "Not Yet Monitored", "a submitted assessment does not mark the trees monitored");
  assert.equal(submitted.condition, "Not Yet Monitored");
  await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(record)), error => error.code === "OUTSTANDING_OBSERVATION_EXISTS");

  await assert.rejects(monitoring.reviewMonitoringObservation({ monitoringId: submitted.id, observationId: entry.id, expectedVersion: 0, actorId: "staff-field-1", actorRole: "staff" }),
    error => error.code === "MONITORING_SELF_REVIEW_FORBIDDEN");
  await monitoring.reviewMonitoringObservation({ monitoringId: submitted.id, observationId: entry.id, expectedVersion: 0, actorId: "staff-reviewer", actorRole: "staff" });
  assert.equal((await shown(record)).monitoringStatus, "Not Yet Monitored", "Staff review alone is not approval");
  const approved = await monitoring.approveMonitoringObservation({ monitoringId: submitted.id, observationId: entry.id, expectedVersion: 1, actorId: "admin-1", actorRole: "admin" });
  assert.equal(approved.monitoringStatus, "Monitored");
  assert.equal(approved.condition, entry.condition);
  assert.equal(approved.history.at(-1).reviewStatus, "Approved");
  // A newer pending assessment does not replace the approved condition.
  await memory.db.runTransaction(async tx => tx.update(memory.db.collection("monitoringRecords").doc(submitted.id),
    { history: [...lifecycleOf(record).history, { ...entry, id: "OBS-newer", monitoredDate: today, condition: "Critical", reviewStatus: "Pending Review", adminDecision: null }] }));
  const withPending = await shown(record);
  assert.equal(withPending.condition, entry.condition);
  assert.equal(withPending.monitoringStatus, "Monitored");
});

test("a returned assessment is corrected by its reporter against the historical record", async () => {
  const record = await records.createHistoricalRecord(admin, input({ plantingEventName: "Returned Planting", originalPlantingDate: "2017-02-02" }));
  const submitted = await monitoring.createHistoricalMonitoringObservation(assessment(record, { monitoredBy: "staff-field-2", totalMonitored: 20, healthyCount: 15, damagedCount: 3, deadCount: 2 }));
  const entry = submitted.history.at(-1);
  assert.equal(entry.isFullCohortAssessment, false, "partial coverage is recorded as such, not rejected");
  await monitoring.returnMonitoringObservation({ monitoringId: submitted.id, observationId: entry.id, expectedVersion: 0, actorId: "staff-reviewer", actorRole: "staff", reason: "Recount the damaged trees" });
  const resubmitted = await monitoring.resubmitMonitoringObservation({ monitoringId: submitted.id, observationId: entry.id, expectedVersion: 1,
    actorId: "staff-field-2", actorRole: "staff", retainEvidenceRevision: 1, totalMonitored: 20, healthyCount: 14, damagedCount: 4, deadCount: 2,
    monitoredDate: today, maturityStatus: "Mature", remarks: "Recounted" });
  assert.equal(resubmitted.history.at(-1).reviewStatus, "Pending Review");
  assert.equal(resubmitted.history.at(-1).revisionNumber, 2);
});

test("record edits keep the lifecycle in step until assessments exist; archive and restore follow the record", async () => {
  const record = await records.createHistoricalRecord(admin, input({ plantingEventName: "Editable Planting", originalPlantingDate: "2016-03-03" }));
  const edited = await records.updateHistoricalRecord(admin, record.id, { ...input({ plantingEventName: "Editable Planting", originalPlantingDate: "2016-03-03" }),
    treesPlanted: [{ treeName: "Narra", quantity: 60 }], editReason: "Count corrected", expectedVersion: 1 });
  assert.equal(lifecycleOf(record).quantityPlanted, 60);
  assert.equal(lifecycleOf(record).species, "Narra");
  assert.equal(edited.monitoringNumber, record.monitoringNumber, "the lifecycle and its MON number never change");

  await monitoring.createHistoricalMonitoringObservation(assessment(record, { totalMonitored: 60, healthyCount: 50, damagedCount: 5, deadCount: 5 }));
  await assert.rejects(records.updateHistoricalRecord(admin, record.id, { ...input({ plantingEventName: "Editable Planting", originalPlantingDate: "2016-03-03" }),
    treesPlanted: [{ treeName: "Narra", quantity: 70 }], editReason: "Another count", expectedVersion: 2 }), error => error.code === "HISTORICAL_MONITORING_COHORT_LOCKED");
  const remarksOnly = await records.updateHistoricalRecord(admin, record.id, { ...input({ plantingEventName: "Editable Planting", originalPlantingDate: "2016-03-03" }),
    treesPlanted: [{ treeName: "Narra", quantity: 60 }], remarks: "Logbook page 4", editReason: "Note", expectedVersion: 2 });
  assert.equal(remarksOnly.version, 3);

  await records.archiveHistoricalRecord(admin, record.id, { reason: "Encoded in error", expectedVersion: 3 });
  assert.equal(lifecycleOf(record).archived, true);
  await assert.rejects(monitoring.createHistoricalMonitoringObservation(assessment(record)), error => error.code === "HISTORICAL_RECORD_NOT_MONITORABLE");
  await records.restoreHistoricalRecord(admin, record.id, { reason: "Archived by mistake", expectedVersion: 4 });
  assert.equal(lifecycleOf(record).archived, false);
  assert.equal(lifecycleOf(record).history.length, 1, "archive and restore keep the assessment history");
});

test("records saved before monitoring linkage are registered on their next change; regular reports are untouched", async () => {
  const record = await records.createHistoricalRecord(admin, input({ plantingEventName: "Older Planting", originalPlantingDate: "2015-05-05" }));
  memory.records("monitoringRecords").delete(record.monitoringLifecycleId);
  memory.records("historicalPlantingRecords").set(record.id, { ...memory.records("historicalPlantingRecords").get(record.id), monitoringLifecycleId: "", monitoringNumber: "" });
  const edited = await records.updateHistoricalRecord(admin, record.id, { ...input({ plantingEventName: "Older Planting", originalPlantingDate: "2015-05-05" }), remarks: "Linked", editReason: "Link monitoring", expectedVersion: 1 });
  assert.equal(edited.monitoringLifecycleId, historicalLifecycleId(record.id));
  assert.match(edited.monitoringNumber, /^MON-/);
  assert.equal([...memory.records("monitoringRecords").values()].every(row => row.sourceRecordType === "HISTORICAL"), true);
  assert.equal(memory.records("plantingReports").size, 0);
});
