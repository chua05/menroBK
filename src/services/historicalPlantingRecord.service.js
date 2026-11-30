// Historical Planting Records: plantings that happened before the system existed, encoded by MENRO Admin.
// They live in their own collection and never touch seedling requests, distributions, inventory or the
// regular Planting Reports workflow. References to existing requests/distributions are read-only links.
const { createHash, randomUUID } = require("node:crypto");
const { Timestamp } = require("firebase-admin/firestore");
const { db, getStorageBucket } = require("../config/firebase");
const { resolveEvidenceStorageConfig } = require("../config/evidenceStorage");
const { reserveRecordNumber, commitRecordNumber } = require("../utils/recordNumber.util");
const { contract } = require("../utils/requestClassification.util");
const { findSaplingSpecies } = require("../data/saplingSpecies");
const monitoringLifecycle = require("./historicalMonitoringLifecycle.service");

const COLLECTION = "historicalPlantingRecords";
const INVENTORY_COLLECTION = "seedlingInventory";
const OPERATIONS_COLLECTION = "historicalPlantingRecordOperations";
// One document per exact-duplicate key (see exactDuplicateKey); active while its record is Recorded.
const KEYS_COLLECTION = "historicalPlantingRecordKeys";
const RECORD_PREFIX = "HPR";
const COUNTER_KEY = "historicalPlantingRecords";
const RECORD_TYPE = "HISTORICAL";
const RECORD_STATUS = Object.freeze({ RECORDED: "Recorded", ARCHIVED: "Archived" });
const REFERENCE_TYPES = Object.freeze(["request", "distribution"]);
const DOCUMENT_TYPES = Object.freeze(["application/pdf", "image/jpeg", "image/png",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);
const LIMITS = Object.freeze({
  eventName: 200, purposeDetail: 200, organizer: 200, treeName: 120, trees: 50, quantity: 1_000_000,
  source: 500, seedlingSource: 200, references: 10, reference: 64, remarks: 2000,
  documents: 20, documentsPerUpload: 10, documentBytes: 10 * 1024 * 1024, earliestYear: 1900,
});
const INPUT_FIELDS = new Set(["plantingEventName", "originalPlantingDate", "plantingPurpose", "plantingPurposeDetail", "siteId",
  "organizer", "treesPlanted", "totalTreesPlanted", "sourceOfInformation", "seedlingSource", "existingReferences", "remarks",
  "clientSubmissionId", "previousMonitoringStatus", "previousMonitoringNotes"]);
// Whether the planting was monitored before it was encoded. A marker with reference notes only: survival results
// are recorded solely by MENRO Staff field assessments in Survival Monitoring and count only after Admin approval.
const PREVIOUS_MONITORING = Object.freeze({ NONE: "NO_RECORDED_MONITORING_DATA", OUTSIDE_SYSTEM: "MONITORED_OUTSIDE_SYSTEM" });
const PREVIOUS_MONITORING_NOTES_MAX = 1000;

const fail = (status, message, fieldErrors) => Object.assign(new Error(message), { status, ...(fieldErrors ? { fieldErrors } : {}) });
const safeId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const digest = value => createHash("sha256").update(value).digest("hex");
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function requireRole(user, roles) {
  if (!user?.uid) throw fail(401, "Authentication is required.");
  if (!roles.includes(String(user.role || "").toLowerCase())) throw fail(403, "You are not allowed to perform this action.");
}
const requireAdmin = user => requireRole(user, ["admin"]);
const requireViewer = user => requireRole(user, ["admin", "staff"]);

function text(input, field, { max, required = false, label }) {
  const value = input[field];
  if (value !== undefined && value !== null && typeof value !== "string") throw fail(400, `${label} must be text.`, { [field]: `${label} must be text.` });
  const cleaned = String(value ?? "").trim();
  if (required && !cleaned) throw fail(400, `${label} is required.`, { [field]: `${label} is required.` });
  if (cleaned.length > max) throw fail(400, `${label} must be at most ${max} characters.`, { [field]: `Use at most ${max} characters.` });
  return cleaned;
}

function manilaToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function plantingDate(value, now) {
  const message = "Enter a valid original planting date (YYYY-MM-DD).";
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw fail(400, message, { originalPlantingDate: message });
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw fail(400, message, { originalPlantingDate: message });
  if (Number(value.slice(0, 4)) < LIMITS.earliestYear) throw fail(400, `The original planting date cannot be before ${LIMITS.earliestYear}.`, { originalPlantingDate: `Use a date from ${LIMITS.earliestYear} onward.` });
  // A historical record documents a planting that already happened.
  if (value > manilaToday(now)) throw fail(400, "The original planting date cannot be in the future.", { originalPlantingDate: "The original planting date cannot be in the future." });
  return value;
}

function purpose(input) {
  const selected = typeof input.plantingPurpose === "string" ? input.plantingPurpose.trim() : "";
  const canonical = contract.purposes.includes(selected) ? selected : contract.legacyPurposes[selected];
  if (!canonical) throw fail(400, "Select a supported planting purpose.", { plantingPurpose: "Select a supported planting purpose." });
  const detail = text(input, "plantingPurposeDetail", { max: LIMITS.purposeDetail, required: canonical === "Other", label: "Planting purpose details" });
  return { plantingPurpose: canonical, plantingPurposeDetail: canonical === "Other" ? detail : "" };
}

function trees(input) {
  const rows = input.treesPlanted;
  if (!Array.isArray(rows) || !rows.length) throw fail(400, "Add at least one tree planted.", { treesPlanted: "Add at least one tree planted." });
  if (rows.length > LIMITS.trees) throw fail(400, `Add at most ${LIMITS.trees} tree entries.`, { treesPlanted: `Add at most ${LIMITS.trees} tree entries.` });
  const seen = new Set();
  const normalized = rows.map((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw fail(400, "Each tree entry needs a tree name and quantity.", { [`treesPlanted.${index}`]: "Enter a tree name and quantity." });
    const treeName = typeof row.treeName === "string" ? row.treeName.trim().replace(/\s+/g, " ") : "";
    if (!treeName) throw fail(400, "Enter the tree name.", { [`treesPlanted.${index}.treeName`]: "Enter the tree name." });
    if (treeName.length > LIMITS.treeName) throw fail(400, `Tree names must be at most ${LIMITS.treeName} characters.`, { [`treesPlanted.${index}.treeName`]: `Use at most ${LIMITS.treeName} characters.` });
    const key = treeName.toLowerCase();
    if (seen.has(key)) throw fail(400, "List each tree name once.", { [`treesPlanted.${index}.treeName`]: "This tree is already listed." });
    seen.add(key);
    const quantity = typeof row.quantity === "string" && /^\d+$/.test(row.quantity.trim()) ? Number(row.quantity.trim()) : row.quantity;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > LIMITS.quantity) {
      throw fail(400, "Quantities planted must be whole numbers greater than zero.", { [`treesPlanted.${index}.quantity`]: "Enter a whole number greater than zero." });
    }
    // Catalog names keep their canonical spelling; older species not in today's catalog are still allowed.
    const species = findSaplingSpecies(treeName);
    return { treeName: species?.treeName || treeName, scientificName: species?.scientificName || null, inCatalog: Boolean(species), quantity };
  });
  const total = normalized.reduce((sum, row) => sum + row.quantity, 0);
  if (input.totalTreesPlanted !== undefined && input.totalTreesPlanted !== null && input.totalTreesPlanted !== "" && Number(input.totalTreesPlanted) !== total) {
    throw fail(400, "Total Trees Planted does not match the tree quantities.", { totalTreesPlanted: "The total must equal the sum of the tree quantities." });
  }
  return { treesPlanted: normalized, totalTreesPlanted: total };
}

function referenceInputs(input) {
  const rows = input.existingReferences ?? [];
  if (!Array.isArray(rows)) throw fail(400, "References must be a list.", { existingReferences: "References must be a list." });
  if (rows.length > LIMITS.references) throw fail(400, `Add at most ${LIMITS.references} references.`, { existingReferences: `Add at most ${LIMITS.references} references.` });
  const seen = new Set();
  return rows.map((row, index) => {
    const type = String(row?.type || "").trim().toLowerCase();
    const reference = typeof row?.reference === "string" ? row.reference.trim() : "";
    if (!REFERENCE_TYPES.includes(type) || !reference || reference.length > LIMITS.reference || !/^[A-Za-z0-9_-]+$/.test(reference)) {
      throw fail(400, "Enter a valid request or distribution reference.", { [`existingReferences.${index}`]: "Enter a valid request or distribution number." });
    }
    const key = `${type}:${reference.toUpperCase()}`;
    if (seen.has(key)) throw fail(400, "List each reference once.", { [`existingReferences.${index}`]: "This reference is already listed." });
    seen.add(key);
    return { type, reference, index };
  });
}

// Absent: undefined (an Add is refused without it; an edit keeps the stored marker, and older records stay unstated).
function previousMonitoring(input) {
  const status = input.previousMonitoringStatus, notesGiven = input.previousMonitoringNotes !== undefined;
  if (status === undefined) {
    if (notesGiven) throw fail(400, "Select whether the planting was monitored before it was encoded.", { previousMonitoringStatus: "Select whether the planting was monitored before it was encoded." });
    return undefined;
  }
  if (!Object.values(PREVIOUS_MONITORING).includes(status)) {
    throw fail(400, "Select whether the planting was monitored before it was encoded.", { previousMonitoringStatus: "Select whether the planting was monitored before it was encoded." });
  }
  const notes = text(input, "previousMonitoringNotes", { max: PREVIOUS_MONITORING_NOTES_MAX, label: "Previous monitoring notes" });
  if (status === PREVIOUS_MONITORING.OUTSIDE_SYSTEM && !notes) {
    throw fail(400, "Describe who monitored the planting and where the results are kept.", { previousMonitoringNotes: "Describe who monitored the planting and where the results are kept." });
  }
  if (status === PREVIOUS_MONITORING.NONE && notes) {
    throw fail(400, "Previous monitoring notes apply only to a planting monitored before.", { previousMonitoringNotes: "Remove these notes or select that the planting was monitored before." });
  }
  return { previousMonitoringStatus: status, previousMonitoringNotes: notes };
}

// Pure validation of the submitted fields; site and references are resolved against Firestore afterwards.
function normalizeHistoricalRecordInput(input, { now = new Date() } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw fail(400, "Historical record data is required.");
  const unsupported = Object.keys(input).filter(key => !INPUT_FIELDS.has(key));
  if (unsupported.length) throw fail(400, "Unsupported historical record fields.", Object.fromEntries(unsupported.map(key => [key, "This field is not supported."])));
  if (!safeId(input.siteId)) throw fail(400, "Select the planting site.", { siteId: "Select the planting site." });
  if (input.clientSubmissionId !== undefined && !UUID.test(String(input.clientSubmissionId))) throw fail(400, "Invalid submission identifier.");
  return {
    plantingEventName: text(input, "plantingEventName", { max: LIMITS.eventName, required: true, label: "Planting event name" }),
    originalPlantingDate: plantingDate(input.originalPlantingDate, now),
    ...purpose(input),
    siteId: input.siteId,
    organizer: text(input, "organizer", { max: LIMITS.organizer, label: "Organizer" }),
    ...trees(input),
    sourceOfInformation: text(input, "sourceOfInformation", { max: LIMITS.source, required: true, label: "Source of information" }),
    seedlingSource: text(input, "seedlingSource", { max: LIMITS.seedlingSource, label: "Seedling source" }),
    references: referenceInputs(input),
    remarks: text(input, "remarks", { max: LIMITS.remarks, label: "Remarks" }),
    ...previousMonitoring(input),
    clientSubmissionId: input.clientSubmissionId,
  };
}

const finiteCoordinate = value => value !== null && value !== undefined && String(value).trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null;

// Barangay and coordinates always come from the selected planting site, never from the client.
async function resolveSite(siteId) {
  const doc = await db.collection("sites").doc(siteId).get();
  if (!doc.exists) throw fail(400, "The selected planting site was not found.", { siteId: "Select an existing planting site." });
  const site = doc.data() || {};
  if (String(site.status || "active").trim().toLowerCase() === "archived") throw fail(400, "The selected planting site is archived.", { siteId: "Select an active planting site." });
  const latitude = finiteCoordinate(site.latitude), longitude = finiteCoordinate(site.longitude);
  return {
    plantingSite: { id: doc.id, siteId: site.siteId || doc.id, siteName: site.siteName || site.name || "" },
    barangay: site.barangay || "",
    coordinates: latitude !== null && longitude !== null ? { latitude, longitude } : null,
  };
}

// Links to existing requests/distributions are verified and stored as read-only references.
async function resolveReferences(references) {
  const collections = { request: ["seedlingRequests", "requestNumber"], distribution: ["distributions", "distributionNumber"] };
  return Promise.all(references.map(async ({ type, reference, index }) => {
    const [collection, numberField] = collections[type];
    let doc = await db.collection(collection).doc(reference).get();
    if (!doc.exists) {
      const matches = await db.collection(collection).where(numberField, "==", reference).limit(2).get();
      doc = matches.docs.length === 1 ? matches.docs[0] : null;
    }
    if (!doc?.exists) throw fail(400, `The ${type} reference ${reference} was not found.`, { [`existingReferences.${index}`]: `No ${type} matches this reference.` });
    return { type, id: doc.id, number: doc.data()?.[numberField] || doc.id };
  }));
}

function publicDocument(descriptor) {
  return { documentId: descriptor.documentId, originalName: descriptor.originalName, contentType: descriptor.contentType,
    sizeBytes: descriptor.sizeBytes, uploadedAt: descriptor.uploadedAt || null };
}

function toIso(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function presentRecord(id, data) {
  const { supportingDocuments = [], duplicateKey, ...rest } = data;
  return { ...rest, id, recordedAt: toIso(data.recordedAt), updatedAt: toIso(data.updatedAt), archivedAt: toIso(data.archivedAt), version: Number(data.version || 1),
    supportingDocuments: supportingDocuments.map(publicDocument), documentCount: supportingDocuments.length };
}

// ------------------------------------------------------------
// Duplicate prevention
// Exact duplicate: same site, original planting date, event name and tree quantities. Always refused, and
// enforced inside the transaction by a key document so two concurrent saves cannot both succeed.
// Possible duplicate: another Recorded record at the same site on the same date. Refused until the Admin
// confirms it is a separate planting (confirmPossibleDuplicate: true).
// ------------------------------------------------------------
const normalizedName = value => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
function exactDuplicateKey({ siteDocId, originalPlantingDate, plantingEventName, treesPlanted }) {
  const trees = [...treesPlanted].map(row => `${normalizedName(row.treeName)}=${row.quantity}`).sort();
  return digest(JSON.stringify([siteDocId, originalPlantingDate, normalizedName(plantingEventName), trees]));
}
const duplicateSummary = (id, data) => ({ id, historicalRecordId: data.historicalRecordId || id, plantingEventName: data.plantingEventName,
  originalPlantingDate: data.originalPlantingDate, siteName: data.plantingSite?.siteName || "", totalTreesPlanted: data.totalTreesPlanted });

async function findDuplicates({ siteDocId, originalPlantingDate, duplicateKey, excludeId }) {
  const snapshot = await db.collection(COLLECTION).where("plantingSite.id", "==", siteDocId).where("originalPlantingDate", "==", originalPlantingDate).get();
  const active = snapshot.docs.filter(doc => doc.id !== excludeId && doc.data().recordType === RECORD_TYPE && doc.data().recordStatus === RECORD_STATUS.RECORDED);
  return {
    exact: active.filter(doc => doc.data().duplicateKey === duplicateKey).map(doc => duplicateSummary(doc.id, doc.data())),
    possible: active.filter(doc => doc.data().duplicateKey !== duplicateKey).map(doc => duplicateSummary(doc.id, doc.data())),
  };
}
function assertNoDuplicates({ exact, possible }, confirmed) {
  if (exact.length) {
    throw Object.assign(fail(409, `This planting is already recorded as ${exact[0].historicalRecordId}.`, { plantingEventName: `Already recorded as ${exact[0].historicalRecordId}.` }),
      { code: "HISTORICAL_RECORD_DUPLICATE", duplicates: exact });
  }
  if (possible.length && confirmed !== true) {
    throw Object.assign(fail(409, "Another historical record exists for this planting site and date. Confirm that this is a separate planting before saving."),
      { code: "HISTORICAL_RECORD_POSSIBLE_DUPLICATE", duplicates: possible });
  }
}
// Reads the key document; the caller writes it after all transaction reads.
async function readDuplicateKey(transaction, duplicateKey, recordId) {
  const ref = db.collection(KEYS_COLLECTION).doc(duplicateKey);
  const doc = await transaction.get(ref);
  if (doc.exists && doc.data().active === true && doc.data().recordId !== recordId) {
    throw Object.assign(fail(409, `This planting is already recorded as ${doc.data().recordId}.`, { plantingEventName: `Already recorded as ${doc.data().recordId}.` }),
      { code: "HISTORICAL_RECORD_DUPLICATE", duplicates: [{ id: doc.data().recordId, historicalRecordId: doc.data().recordId }] });
  }
  return ref;
}

const META_FIELDS = ["confirmPossibleDuplicate", "editReason", "expectedVersion", "reason"];
function splitMeta(input, allowedMeta) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw fail(400, "Historical record data is required.");
  const meta = {}, fields = {};
  for (const [key, value] of Object.entries(input)) {
    if (META_FIELDS.includes(key)) {
      if (!allowedMeta.includes(key)) throw fail(400, "Unsupported historical record fields.", { [key]: "This field is not supported." });
      meta[key] = value;
    } else fields[key] = value;
  }
  if (meta.confirmPossibleDuplicate !== undefined && typeof meta.confirmPossibleDuplicate !== "boolean") throw fail(400, "Invalid duplicate confirmation.");
  return { meta, fields };
}
const actorOf = user => ({ uid: user.uid, name: user.fullName || user.username || user.email || "", role: String(user.role).toLowerCase() });
function auditReason(value, field) {
  if (typeof value !== "string" || !value.trim()) throw fail(400, "Enter the reason for this change.", { [field]: "Enter the reason for this change." });
  if (value.trim().length > 1000) throw fail(400, "The reason must be at most 1000 characters.", { [field]: "Use at most 1000 characters." });
  return value.trim();
}
function expectedVersionOf(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw fail(400, "Refresh the historical record before changing it.");
  return value;
}

async function resolveRecordInput(fields, { now }) {
  const normalized = normalizeHistoricalRecordInput(fields, { now });
  const [site, existingReferences] = await Promise.all([resolveSite(normalized.siteId), resolveReferences(normalized.references)]);
  const { references, siteId, clientSubmissionId, ...values } = normalized;
  const duplicateKey = exactDuplicateKey({ siteDocId: site.plantingSite.id, ...values });
  return { values: { ...values, ...site, existingReferences, duplicateKey }, siteId, clientSubmissionId };
}

async function createHistoricalRecord(user, input, { now = new Date() } = {}) {
  requireAdmin(user);
  const { meta, fields } = splitMeta(input, ["confirmPossibleDuplicate"]);
  const { values, siteId, clientSubmissionId } = await resolveRecordInput(fields, { now });
  // An Add states explicitly whether the planting was monitored before; nothing is defaulted.
  if (values.previousMonitoringStatus === undefined) {
    throw fail(400, "Select whether the planting was monitored before it was encoded.", { previousMonitoringStatus: "Select whether the planting was monitored before it was encoded." });
  }
  values.treesPlanted = await assertInventorySpecies(values.treesPlanted);
  values.duplicateKey = exactDuplicateKey({ siteDocId: values.plantingSite.id, ...values });
  const fingerprint = digest(JSON.stringify({ ...values, siteId }));
  const operationRef = clientSubmissionId ? db.collection(OPERATIONS_COLLECTION).doc(digest(`${user.uid}:${clientSubmissionId}`)) : null;
  // A retry of a confirmed save returns the saved record instead of being reported as its own duplicate.
  const earlier = operationRef ? await operationRef.get() : null;
  if (earlier?.exists) {
    if (earlier.data().fingerprint !== fingerprint || earlier.data().recordedByUid !== user.uid) throw fail(409, "This submission key has already been used with different record data.");
    return getHistoricalRecord(user, earlier.data().recordId);
  }
  assertNoDuplicates(await findDuplicates({ siteDocId: values.plantingSite.id, originalPlantingDate: values.originalPlantingDate, duplicateKey: values.duplicateKey }),
    meta.confirmPossibleDuplicate);
  let recordId;
  await db.runTransaction(async transaction => {
    // All reads precede writes.
    const operation = operationRef ? await transaction.get(operationRef) : null;
    if (operation?.exists) {
      if (operation.data().fingerprint !== fingerprint || operation.data().recordedByUid !== user.uid) throw fail(409, "This submission key has already been used with different record data.");
      recordId = operation.data().recordId; return;
    }
    const keyRef = await readDuplicateKey(transaction, values.duplicateKey, null);
    const reservation = await reserveRecordNumber(transaction, { prefix: RECORD_PREFIX, counterKey: COUNTER_KEY, date: now, db });
    const timestamp = Timestamp.fromDate(now);
    // An eligible record is linked to a new Monitoring Lifecycle in the same save (read phase here).
    const lifecyclePlan = await monitoringLifecycle.prepareHistoricalLifecycleInTransaction(transaction, {
      recordId: reservation.number, record: { recordType: RECORD_TYPE, recordStatus: RECORD_STATUS.RECORDED, ...values }, now: timestamp, db });
    recordId = commitRecordNumber(transaction, reservation, timestamp);
    const linked = monitoringLifecycle.commitHistoricalLifecycle(transaction, lifecyclePlan);
    transaction.create(db.collection(COLLECTION).doc(recordId), {
      ...(linked || { monitoringLifecycleId: "", monitoringNumber: "" }),
      historicalRecordId: recordId,
      recordType: RECORD_TYPE,
      recordStatus: RECORD_STATUS.RECORDED,
      ...values,
      possibleDuplicateConfirmed: meta.confirmPossibleDuplicate === true,
      supportingDocuments: [],
      // Traceability: a historical record is documentation only.
      affectsInventory: false,
      createsSeedlingRequest: false,
      createsDistribution: false,
      recordedBy: actorOf(user),
      recordedAt: timestamp,
      updatedAt: timestamp,
      version: 1,
      changeHistory: [],
    });
    transaction.set(keyRef, { recordId, active: true, updatedAt: timestamp });
    if (operationRef) transaction.create(operationRef, { recordId, fingerprint, recordedByUid: user.uid, createdAt: timestamp });
  });
  return getHistoricalRecord(user, recordId);
}

const EDITABLE_FIELDS = ["plantingEventName", "originalPlantingDate", "plantingPurpose", "plantingPurposeDetail", "plantingSite", "barangay", "coordinates",
  "organizer", "treesPlanted", "totalTreesPlanted", "sourceOfInformation", "seedlingSource", "existingReferences", "remarks",
  "previousMonitoringStatus", "previousMonitoringNotes"];

// MENRO Admin corrects a Recorded record. Every change keeps who, when, why and which fields changed.
async function updateHistoricalRecord(user, id, input, { now = new Date() } = {}) {
  requireAdmin(user);
  if (!safeId(id)) throw fail(404, "Historical record not found.");
  const { meta, fields } = splitMeta(input, ["confirmPossibleDuplicate", "editReason", "expectedVersion"]);
  if (fields.clientSubmissionId !== undefined) throw fail(400, "Unsupported historical record fields.", { clientSubmissionId: "This field is not supported." });
  const reason = auditReason(meta.editReason, "editReason");
  const expectedVersion = expectedVersionOf(meta.expectedVersion);
  const { values } = await resolveRecordInput(fields, { now });
  const recordRef = db.collection(COLLECTION).doc(id);
  const before = await recordRef.get();
  if (!before.exists || before.data().recordType !== RECORD_TYPE) throw fail(404, "Historical record not found.");
  values.treesPlanted = await assertInventorySpecies(values.treesPlanted, before.data().treesPlanted);
  values.duplicateKey = exactDuplicateKey({ siteDocId: values.plantingSite.id, ...values });
  // Only a new site or date needs a fresh possible-duplicate confirmation; exact duplicates are always refused.
  const samePlace = before.data().plantingSite?.id === values.plantingSite.id && before.data().originalPlantingDate === values.originalPlantingDate;
  assertNoDuplicates(await findDuplicates({ siteDocId: values.plantingSite.id, originalPlantingDate: values.originalPlantingDate, duplicateKey: values.duplicateKey, excludeId: id }),
    samePlace || meta.confirmPossibleDuplicate);
  await db.runTransaction(async transaction => {
    const doc = await transaction.get(recordRef);
    if (!doc.exists || doc.data().recordType !== RECORD_TYPE) throw fail(404, "Historical record not found.");
    const current = doc.data();
    if (current.recordStatus !== RECORD_STATUS.RECORDED) throw fail(409, "Restore the archived record before editing it.");
    if (Number(current.version || 1) !== expectedVersion) throw fail(409, "This historical record was changed by someone else. Refresh it before editing.");
    // A marker left out of the edit keeps the stored one (records saved before it existed are not back-filled).
    const changedFields = EDITABLE_FIELDS.filter(field => field in values && JSON.stringify(current[field] ?? null) !== JSON.stringify(values[field] ?? null));
    if (!changedFields.length) throw fail(400, "No changes were made to the historical record.");
    const keyChanged = current.duplicateKey !== values.duplicateKey;
    const newKeyRef = keyChanged ? await readDuplicateKey(transaction, values.duplicateKey, id) : null;
    const timestamp = Timestamp.fromDate(now);
    const applyLifecycle = await monitoringLifecycle.prepareHistoricalLifecycleChange(transaction, {
      recordId: id, before: current, after: { ...current, ...values }, now: timestamp, db });
    const linked = applyLifecycle();
    if (keyChanged) {
      if (current.duplicateKey) transaction.set(db.collection(KEYS_COLLECTION).doc(current.duplicateKey), { recordId: id, active: false, updatedAt: timestamp });
      transaction.set(newKeyRef, { recordId: id, active: true, updatedAt: timestamp });
    }
    transaction.update(recordRef, {
      ...values,
      ...(linked || {}),
      possibleDuplicateConfirmed: current.possibleDuplicateConfirmed === true || meta.confirmPossibleDuplicate === true,
      version: expectedVersion + 1,
      updatedAt: timestamp,
      updatedBy: actorOf(user),
      changeHistory: [...(current.changeHistory || []), { action: "Edited", reason, changedFields, by: actorOf(user), at: now.toISOString() }],
    });
  });
  return getHistoricalRecord(user, id);
}

// Archiving withdraws a record (for example one encoded in error) without deleting it.
async function setHistoricalRecordArchived(user, id, input, archived, { now = new Date() } = {}) {
  requireAdmin(user);
  if (!safeId(id)) throw fail(404, "Historical record not found.");
  const { meta, fields } = splitMeta(input || {}, ["reason", "expectedVersion"]);
  if (Object.keys(fields).length) throw fail(400, "Unsupported historical record fields.");
  const reason = auditReason(meta.reason, "reason");
  const expectedVersion = expectedVersionOf(meta.expectedVersion);
  const recordRef = db.collection(COLLECTION).doc(id);
  await db.runTransaction(async transaction => {
    const doc = await transaction.get(recordRef);
    if (!doc.exists || doc.data().recordType !== RECORD_TYPE) throw fail(404, "Historical record not found.");
    const current = doc.data();
    const target = archived ? RECORD_STATUS.ARCHIVED : RECORD_STATUS.RECORDED;
    if (current.recordStatus === target) throw fail(409, `This historical record is already ${target}.`);
    if (Number(current.version || 1) !== expectedVersion) throw fail(409, "This historical record was changed by someone else. Refresh it first.");
    // Restoring re-claims the duplicate key, so a record restored over a newer identical one is refused.
    const keyRef = current.duplicateKey ? (archived ? db.collection(KEYS_COLLECTION).doc(current.duplicateKey) : await readDuplicateKey(transaction, current.duplicateKey, id)) : null;
    const timestamp = Timestamp.fromDate(now);
    // The linked lifecycle is archived and restored with the record.
    const applyLifecycle = await monitoringLifecycle.prepareHistoricalLifecycleChange(transaction, {
      recordId: id, before: current, after: { ...current, recordStatus: target }, now: timestamp, db });
    const linked = applyLifecycle();
    if (keyRef) transaction.set(keyRef, { recordId: id, active: !archived, updatedAt: timestamp });
    transaction.update(recordRef, {
      ...(linked || {}),
      recordStatus: target,
      ...(archived ? { archivedAt: timestamp, archivedBy: actorOf(user), archiveReason: reason } : { archivedAt: null, archivedBy: null, archiveReason: "" }),
      version: expectedVersion + 1,
      updatedAt: timestamp,
      updatedBy: actorOf(user),
      changeHistory: [...(current.changeHistory || []), { action: archived ? "Archived" : "Restored", reason, changedFields: ["recordStatus"], by: actorOf(user), at: now.toISOString() }],
    });
  });
  return getHistoricalRecord(user, id);
}

async function getHistoricalRecord(user, id) {
  requireViewer(user);
  if (!safeId(id)) throw fail(404, "Historical record not found.");
  const doc = await db.collection(COLLECTION).doc(id).get();
  if (!doc.exists || doc.data().recordType !== RECORD_TYPE) throw fail(404, "Historical record not found.");
  return presentRecord(id, doc.data());
}

async function listHistoricalRecords(user, { cursor, limit } = {}) {
  requireViewer(user);
  const pageSize = limit === undefined ? 50 : Number(limit);
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw fail(400, "Invalid page size.");
  let query = db.collection(COLLECTION).orderBy("recordedAt", "desc").orderBy("__name__", "desc");
  if (cursor !== undefined) {
    if (!safeId(cursor)) throw fail(400, "Invalid historical record cursor.");
    const boundary = await db.collection(COLLECTION).doc(cursor).get();
    if (!boundary.exists) throw fail(400, "Invalid historical record cursor.");
    query = query.startAfter(boundary);
  }
  const snapshot = await query.limit(pageSize + 1).get();
  const page = snapshot.docs.slice(0, pageSize);
  return { records: page.map(doc => presentRecord(doc.id, doc.data())), nextCursor: snapshot.docs.length > pageSize ? page.at(-1).id : null };
}

// Tree names offered for historical records: the distinct valid species in Seedling Inventory (any source type,
// zero stock included). Read-only: nothing here reserves or deducts stock.
async function inventorySpeciesOptions() {
  const snapshot = await db.collection(INVENTORY_COLLECTION).get();
  const byKey = new Map();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (!data || typeof data !== "object" || data.isDeleted === true || typeof data.species !== "string") continue;
    const label = data.species.trim().replace(/\s+/g, " ");
    if (!label) continue;
    const catalog = findSaplingSpecies(label);
    const treeName = catalog?.treeName || label, key = normalizedName(treeName);
    const scientificName = catalog?.scientificName || (typeof data.scientificName === "string" && data.scientificName.trim()) || null;
    const known = byKey.get(key);
    if (!known) byKey.set(key, { treeName, scientificName });
    else if (!known.scientificName && scientificName) known.scientificName = scientificName;
  }
  return [...byKey.values()].sort((a, b) => a.treeName.localeCompare(b.treeName));
}

// New or changed tree names must exist in inventory. Names already stored on the record being edited are preserved.
async function assertInventorySpecies(treesPlanted, existingTrees = []) {
  const allowed = new Map((await inventorySpeciesOptions()).map(row => [normalizedName(row.treeName), row]));
  const preserved = new Set((Array.isArray(existingTrees) ? existingTrees : []).map(row => normalizedName(row?.treeName)));
  treesPlanted.forEach((row, index) => {
    if (allowed.has(normalizedName(row.treeName)) || preserved.has(normalizedName(row.treeName))) return;
    const message = "Select a tree from the seedling inventory.";
    throw fail(400, message, { [`treesPlanted.${index}.treeName`]: message });
  });
  return treesPlanted.map(row => {
    const match = allowed.get(normalizedName(row.treeName));
    return match ? { ...row, treeName: match.treeName, scientificName: match.scientificName || row.scientificName } : row;
  });
}

async function listOptions(user) {
  requireViewer(user);
  return { purposes: [...contract.purposes], previousMonitoringStatuses: Object.values(PREVIOUS_MONITORING), referenceTypes: [...REFERENCE_TYPES], speciesCatalog: await inventorySpeciesOptions(),
    documentTypes: [...DOCUMENT_TYPES], limits: { ...LIMITS }, recordStatus: RECORD_STATUS.RECORDED, recordStatuses: Object.values(RECORD_STATUS) };
}

// ------------------------------------------------------------
// Supporting documents (historical photos, PDFs, DOCX). Stored privately, bound to the record by sha256.
// Historical photos are not geo-tag verified: they predate the system.
// ------------------------------------------------------------
function storageConfig(write) {
  const storage = resolveEvidenceStorageConfig();
  if ((write && !storage.cloudWorkflow) || !storage.cloudRead || !storage.bucket) {
    throw fail(503, write ? "Private document storage is unavailable. The historical record is saved; add documents later." : "Private document retrieval is unavailable.");
  }
  return storage;
}
const objectNameFor = (recordId, sha256) => `historical-planting-records/v1/${recordId}/${sha256}`;
const boundDescriptor = (recordId, descriptor) => descriptor && /^[a-f0-9]{64}$/.test(descriptor.sha256) && descriptor.objectName === objectNameFor(recordId, descriptor.sha256);

async function uploadSupportingDocuments(user, id, files) {
  requireAdmin(user);
  const config = storageConfig(true);
  if (!safeId(id)) throw fail(404, "Historical record not found.");
  const list = Array.isArray(files) ? files : [];
  if (!list.length) throw fail(400, "Select at least one photo or document.", { documents: "Select at least one photo or document." });
  if (list.length > LIMITS.documentsPerUpload) throw fail(400, `Upload at most ${LIMITS.documentsPerUpload} files at a time.`, { documents: `Upload at most ${LIMITS.documentsPerUpload} files at a time.` });
  const { validateRequestLetterFile } = require("./requestLetterStorage.service");
  const validated = [];
  for (const file of list) {
    try { validated.push(await validateRequestLetterFile(file)); }
    catch { throw fail(400, "Each file must be a valid PDF, JPEG, PNG or DOCX not larger than 10 MB.", { documents: `${String(file?.originalname || "A file")} is not a valid PDF, JPEG, PNG or DOCX.` }); }
  }
  const unique = [...new Map(validated.map(file => [file.sha256, file])).values()];
  const recordRef = db.collection(COLLECTION).doc(id);
  const current = await recordRef.get();
  if (!current.exists || current.data().recordType !== RECORD_TYPE) throw fail(404, "Historical record not found.");
  if (current.data().recordStatus !== RECORD_STATUS.RECORDED) throw fail(409, "Restore the archived record before adding files.");
  const existing = new Set((current.data().supportingDocuments || []).map(doc => doc.sha256));
  const pending = unique.filter(file => !existing.has(file.sha256));
  if (existing.size + pending.length > LIMITS.documents) throw fail(409, `A historical record can hold at most ${LIMITS.documents} files.`, { documents: `At most ${LIMITS.documents} files per record.` });
  const bucket = getStorageBucket();
  if (bucket.name !== config.bucket) throw fail(503, "Private document storage is unavailable.");
  const stored = [];
  for (const file of pending) {
    const objectName = objectNameFor(id, file.sha256);
    const object = bucket.file(objectName);
    // Content-addressed and create-only: a retry of the same bytes reuses the existing object.
    try {
      await object.save(file.bytes, { resumable: false, validation: "crc32c", preconditionOpts: { ifGenerationMatch: 0 },
        metadata: { contentType: file.contentType, cacheControl: "private, no-store", metadata: { sha256: file.sha256 } } });
    } catch (error) { if (Number(error.code) !== 412) throw error; }
    const [metadata] = await object.getMetadata();
    if (String(metadata.size) !== String(file.sizeBytes) || metadata.metadata?.sha256 !== file.sha256) throw fail(503, "Private document integrity verification failed.");
    stored.push({ documentId: randomUUID(), objectName, bucket: config.bucket, generation: String(metadata.generation), contentType: file.contentType,
      sha256: file.sha256, sizeBytes: file.sizeBytes, originalName: file.originalName, uploadedAt: metadata.timeCreated || new Date().toISOString(), uploadedBy: user.uid });
  }
  await db.runTransaction(async transaction => {
    const latest = await transaction.get(recordRef);
    if (!latest.exists) throw fail(404, "Historical record not found.");
    if (latest.data().recordStatus !== RECORD_STATUS.RECORDED) throw fail(409, "Restore the archived record before adding files.");
    const documents = latest.data().supportingDocuments || [];
    const known = new Set(documents.map(doc => doc.sha256));
    const additions = stored.filter(doc => !known.has(doc.sha256));
    if (documents.length + additions.length > LIMITS.documents) throw fail(409, `A historical record can hold at most ${LIMITS.documents} files.`);
    if (additions.length) transaction.update(recordRef, { supportingDocuments: [...documents, ...additions], updatedAt: Timestamp.now() });
  });
  return getHistoricalRecord(user, id);
}

async function streamSupportingDocument(user, id, documentId, response) {
  requireViewer(user);
  const storage = storageConfig(false);
  if (!safeId(id) || !UUID.test(String(documentId || ""))) throw fail(404, "Document not found.");
  const doc = await db.collection(COLLECTION).doc(id).get();
  const descriptor = doc.exists ? (doc.data().supportingDocuments || []).find(row => row.documentId === documentId) : null;
  if (!descriptor || !boundDescriptor(id, descriptor) || descriptor.bucket !== storage.bucket) throw fail(404, "Document not found.");
  const bucket = getStorageBucket();
  if (bucket.name !== descriptor.bucket) throw fail(503, "Private document retrieval is unavailable.");
  const object = bucket.file(descriptor.objectName, { generation: descriptor.generation });
  const [bytes] = await object.download();
  if (bytes.length !== descriptor.sizeBytes || bytes.length > LIMITS.documentBytes || digest(bytes) !== descriptor.sha256) throw fail(503, "Private document integrity verification failed.");
  const extension = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" }[descriptor.contentType] || "docx";
  response.setHeader("Content-Type", descriptor.contentType);
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
  response.setHeader("Content-Disposition", `${descriptor.contentType.startsWith("image/") ? "inline" : "attachment"}; filename="${id}-${descriptor.documentId.slice(0, 8)}.${extension}"`);
  response.end(bytes);
}

module.exports = {
  COLLECTION, RECORD_TYPE, RECORD_STATUS, LIMITS, PREVIOUS_MONITORING,
  normalizeHistoricalRecordInput,
  createHistoricalRecord, getHistoricalRecord, listHistoricalRecords, listOptions, updateHistoricalRecord,
  archiveHistoricalRecord: (user, id, input, options) => setHistoricalRecordArchived(user, id, input, true, options),
  restoreHistoricalRecord: (user, id, input, options) => setHistoricalRecordArchived(user, id, input, false, options),
  exactDuplicateKey,
  uploadSupportingDocuments, streamSupportingDocument,
  assertDocumentStorageAvailable: () => { storageConfig(true); },
};
