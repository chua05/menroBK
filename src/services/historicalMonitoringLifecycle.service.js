// Monitoring Lifecycle registration for Historical Planting Records.
//
// A Recorded historical record that is eligible for monitoring gets one lifecycle in "monitoringRecords"
// with a sequential MON-YYYY-NNN number, linked both ways (lifecycle.historicalRecordId and
// record.monitoringLifecycleId). Registration only records tracking: it never creates observations,
// evidence, approvals or survival figures, so the lifecycle starts Not Yet Monitored. Field assessments
// are submitted separately by MENRO Staff and follow the existing Staff review and Admin approval.
const { Timestamp } = require("firebase-admin/firestore");
const { lifecycleId } = require("../utils/monitoringLifecycleId.util");
const { reserveRecordNumber, commitRecordNumber } = require("../utils/recordNumber.util");
const { dateOnlyInManila } = require("../utils/earlyMonitoring.util");
const policy = require("../config/historicalMonitoring");

const firebaseDb = () => require("../config/firebase").db;
const SOURCE_RECORD_TYPE = "HISTORICAL";
const NOT_YET_MONITORED = "Not Yet Monitored";

// Stable for the life of the record: site or quantity corrections never move the lifecycle.
const historicalLifecycleId = (recordId) => lifecycleId("", `historical:${recordId}`, "", "");

function addYears(value, years) {
  const [year, month, day] = String(value).split("-").map(Number);
  const last = new Date(Date.UTC(year + years, month, 0)).getUTCDate();
  return `${year + years}-${String(month).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

// Eligible: a Recorded historical record at a registered site with a whole, positive number of trees.
function historicalMonitoringEligibility(record = {}) {
  if (record.recordType !== "HISTORICAL") return { eligible: false, reason: "NOT_HISTORICAL" };
  if (record.recordStatus !== "Recorded") return { eligible: false, reason: "NOT_RECORDED" };
  if (!record.plantingSite?.id) return { eligible: false, reason: "NO_PLANTING_SITE" };
  const quantity = Number(record.totalTreesPlanted);
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return { eligible: false, reason: "NO_TREES_PLANTED" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(record.originalPlantingDate || ""))) return { eligible: false, reason: "NO_PLANTING_DATE" };
  return { eligible: true, reason: "" };
}

// Cohort facts copied from the historical record; kept in step while no assessment exists.
function cohortFields(recordId, record) {
  const trees = Array.isArray(record.treesPlanted) ? record.treesPlanted : [];
  return {
    historicalRecordId: recordId,
    sourceRecordType: SOURCE_RECORD_TYPE,
    eventName: record.plantingEventName || "",
    siteId: record.plantingSite?.id || "",
    siteName: record.plantingSite?.siteName || "",
    barangay: record.barangay || "",
    // One species per lifecycle only when the record has one; mixed plantings keep their breakdown.
    species: trees.length === 1 ? trees[0].treeName : "",
    treesPlanted: trees.map((row) => ({ treeName: row.treeName, quantity: Number(row.quantity) })),
    quantityPlanted: Number(record.totalTreesPlanted),
    authoritativePlantingDate: record.originalPlantingDate,
  };
}

function lifecycleDocument(id, recordId, record, now) {
  const registered = dateOnlyInManila(now.toDate());
  return {
    id,
    recordType: "monitoringLifecycle",
    ...cohortFields(recordId, record),
    plantingReportId: "",
    plantingReportNumber: "",
    participantId: "",
    participantName: "",
    eventId: "",
    startMonitoringDate: registered,
    nextMonitoringDate: null,
    monitoringEndDate: addYears(registered, policy.windowYears),
    monitoringMethod: policy.monitoringMethod,
    coverageMethod: policy.coverageMethod,
    registrationSource: policy.registrationSource,
    monitoringStatus: NOT_YET_MONITORED,
    condition: NOT_YET_MONITORED,
    history: [],
    archived: false,
    registeredAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

/** Read phase (before any transaction write). Returns null when the record is not eligible. */
async function prepareHistoricalLifecycleInTransaction(transaction, { recordId, record, now = Timestamp.now(), db = firebaseDb() }) {
  if (!historicalMonitoringEligibility(record).eligible) return null;
  const id = historicalLifecycleId(recordId);
  const ref = db.collection("monitoringRecords").doc(id);
  const existing = await transaction.get(ref);
  if (existing.exists) {
    if (existing.data()?.historicalRecordId !== recordId) throw new Error("Monitoring lifecycle relationship is inconsistent.");
    return { ref, id, existing: true, monitoringNumber: existing.data().monitoringNumber };
  }
  const reservation = await reserveRecordNumber(transaction, { prefix: "MON", counterKey: "monitoringRecords", date: now.toDate(), db });
  return { ref, id, existing: false, candidate: lifecycleDocument(id, recordId, record, now), reservation, now };
}

/** Write phase. Returns { monitoringLifecycleId, monitoringNumber } or null. */
function commitHistoricalLifecycle(transaction, plan) {
  if (!plan) return null;
  if (plan.existing) return { monitoringLifecycleId: plan.id, monitoringNumber: plan.monitoringNumber };
  const monitoringNumber = commitRecordNumber(transaction, plan.reservation, plan.now);
  transaction.create(plan.ref, { ...plan.candidate, monitoringNumber });
  return { monitoringLifecycleId: plan.id, monitoringNumber };
}

/**
 * Read phase for a change to a saved record (edit, archive, restore). Returns a function that applies the
 * lifecycle side of the change in the write phase. Once a field assessment exists, the lifecycle keeps its
 * cohort: the record's site and Total Trees Planted can no longer be corrected.
 */
async function prepareHistoricalLifecycleChange(transaction, { recordId, before, after, now = Timestamp.now(), db = firebaseDb() }) {
  const ref = db.collection("monitoringRecords").doc(historicalLifecycleId(recordId));
  const doc = await transaction.get(ref);
  if (!doc.exists) {
    // Not registered yet (for example saved before monitoring linkage existed): register when eligible.
    const plan = await prepareHistoricalLifecycleInTransaction(transaction, { recordId, record: after, now, db });
    return () => commitHistoricalLifecycle(transaction, plan);
  }
  const lifecycle = doc.data();
  if (lifecycle.historicalRecordId !== recordId) throw new Error("Monitoring lifecycle relationship is inconsistent.");
  const assessed = (Array.isArray(lifecycle.history) ? lifecycle.history : []).length > 0;
  const cohortChanged = before.plantingSite?.id !== after.plantingSite?.id || Number(before.totalTreesPlanted) !== Number(after.totalTreesPlanted);
  if (assessed && cohortChanged && after.recordStatus === "Recorded") {
    throw Object.assign(new Error("Field assessments already exist for this planting, so its site and Total Trees Planted cannot change."),
      { status: 409, code: "HISTORICAL_MONITORING_COHORT_LOCKED" });
  }
  // An archived record's lifecycle is archived with it, so its results leave the monitoring analytics.
  const archived = after.recordStatus !== "Recorded";
  return () => {
    transaction.update(ref, { ...(assessed ? {} : cohortFields(recordId, after)), archived,
      archivedReason: archived ? "Historical record archived" : "", updatedAt: now });
    return { monitoringLifecycleId: doc.id, monitoringNumber: lifecycle.monitoringNumber };
  };
}

module.exports = {
  NOT_YET_MONITORED, SOURCE_RECORD_TYPE, historicalLifecycleId, historicalMonitoringEligibility,
  prepareHistoricalLifecycleInTransaction, commitHistoricalLifecycle, prepareHistoricalLifecycleChange,
};
