const { db } = require("../config/firebase");
const { Timestamp } = require("firebase-admin/firestore");
const { REPORTS, toDocx, toPdf } = require("./reportDocuments.service");
const { plantingEvidenceForUser } = require("./evidenceAccess.service");
const { Writable } = require("node:stream");
const fs = require("node:fs/promises");
const sharp = require("sharp");
const { createHash } = require("node:crypto");
const { getPlantingReportById } = require("./plantingReport.service");
const { nextRecordNumber } = require("../utils/recordNumber.util");
const {
  validatedMonitoringHistory,
  monitoringObservationTotal,
  monitoringCoverageClassification,
  monitoringApprovalBasis,
} = require("../utils/monitoringObservation.util");

const history = db.collection("generatedReports");
const REPORT_DATA_UNAVAILABLE = "Report data is unavailable for the selected report type or filters.";
const TYPES = new Set([
  "seedling-distribution", "planting-activity", "tree-monitoring",
  "participant", "event-participation", "monthly", "annual",
]);

// A PDF/DOCX pair is requested as two authenticated GETs. Keep one short-lived,
// role-scoped prepared snapshot so both formats share the exact same rows and
// protected evidence bytes. Entries are deliberately bounded and never shared
// between users or roles.
const PREPARED_TTL_MS = 5 * 60 * 1000;
const PREPARED_MAX_ENTRIES = 2;
const preparedReports = new Map();

function isoDate(value) {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = typeof value.toDate === "function" ? value.toDate()
    : value.seconds !== undefined || value._seconds !== undefined
      ? new Date((value.seconds ?? value._seconds) * 1000)
      : new Date(value);
  return Number.isNaN(date.getTime()) ? ""
    : new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function validDate(value) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function cleanFilters(input = {}) {
  const type = String(input.type || "");
  const dateFrom = String(input.dateFrom || "");
  const dateTo = String(input.dateTo || "");
  const eventId = String(input.eventId || "");
  const participantType = String(input.participantType || "all").toLowerCase();
  if (!TYPES.has(type) || !validDate(dateFrom) || !validDate(dateTo) ||
      dateFrom && dateTo && dateFrom > dateTo || eventId.includes("/") ||
      !["all", "guest", "registered"].includes(participantType)) {
    throw new Error("Invalid report type or filters.");
  }
  return { type, dateFrom, dateTo, eventId, participantType };
}

function within(date, filters) {
  return (!filters.dateFrom || date >= filters.dateFrom) &&
    (!filters.dateTo || date <= filters.dateTo);
}

function participantReportId(value) {
  return `MENRO-P-${createHash("sha256").update(String(value || "unknown")).digest("hex").slice(0, 10).toUpperCase()}`;
}

async function snapshotRows(collection) {
  const snapshot = await db.collection(collection).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

function observationSubmissionMillis(observation) {
  const value = observation.monitoredAt || observation.createdAt;
  if (!value) return 0;
  if (typeof value.toDate === "function") return value.toDate().getTime();
  if (value.seconds !== undefined || value._seconds !== undefined) {
    return Number(value.seconds ?? value._seconds) * 1000;
  }
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function validatedMonitoringRows(records) {
  return records.flatMap((record) => {
    const observations = validatedMonitoringHistory(record)
      .map((observation, index) => ({ observation, index }))
      .sort((a, b) => isoDate(a.observation.monitoredDate || a.observation.monitoringDate ||
        a.observation.monitoredAt || a.observation.createdAt).localeCompare(
        isoDate(b.observation.monitoredDate || b.observation.monitoringDate ||
          b.observation.monitoredAt || b.observation.createdAt)) ||
        observationSubmissionMillis(a.observation) - observationSubmissionMillis(b.observation) ||
        a.index - b.index);
    return observations.map(({ observation }) => ({
      ...observation,
      monitoringId: record.monitoringNumber || record.id,
      observationId: observation.id || "",
      plantingReportNumber: record.plantingReportNumber || "",
      plantingReportId: record.plantingReportId || "",
      monitoringDate: observation.monitoredDate || observation.monitoringDate ||
        observation.monitoredAt || observation.createdAt || "",
      totalMonitored: monitoringObservationTotal(observation),
      coverageClassification: monitoringCoverageClassification(observation, record),
      approvalBasis: monitoringApprovalBasis(observation, record),
    }));
  });
}

// Recorded Historical Planting Records in the Planting Activity Report, dated by their Original Planting Date.
async function historicalPlantingRows(filters) {
  const records = await snapshotRows("historicalPlantingRecords");
  return records.filter((record) => record.recordType === "HISTORICAL" && record.recordStatus === "Recorded" &&
    within(isoDate(record.originalPlantingDate), filters))
    .sort((a, b) => String(a.originalPlantingDate).localeCompare(String(b.originalPlantingDate)) || String(a.id).localeCompare(String(b.id)))
    .map((record) => ({
      recordType: "Historical",
      reportId: record.historicalRecordId || record.id,
      requestId: (record.existingReferences || []).map((reference) => reference.number || reference.id).join(", "),
      eventId: "",
      eventName: record.plantingEventName || "",
      requester: record.organizer || "",
      site: record.plantingSite?.siteName || "",
      barangay: record.barangay || "",
      date: isoDate(record.originalPlantingDate),
      quantityPlanted: Number(record.totalTreesPlanted || 0),
      treesPlanted: (record.treesPlanted || []).map((row) => `${row.treeName}: ${Number(row.quantity || 0)}`).join("; "),
      status: record.recordStatus,
    }));
}

async function buildRows(filters) {
  const { type } = filters;
  if (type === "participant" || type === "event-participation") {
    const [participants, events, requests, contributions] = await Promise.all([
      snapshotRows("eventParticipants"), snapshotRows("events"),
      snapshotRows("seedlingRequests"), snapshotRows("plantingContributions"),
    ]);
    const eventById = new Map(events.map((event) => [event.id, event]));
    const requestById = new Map(requests.map((request) => [request.id, request]));
    return participants.filter((entry) => {
      const event = eventById.get(entry.eventId);
      return event && (!filters.eventId || filters.eventId === entry.eventId) &&
        within(event.date || "", filters) &&
        (filters.participantType === "all" ||
          (filters.participantType === "guest") === (entry.participantType === "guest"));
    }).map((entry) => {
      const event = eventById.get(entry.eventId);
      const request = requestById.get(event.sourceRequestId);
      const own = contributions.filter((item) => item.participantId === entry.id && item.eventId === entry.eventId);
      return {
        eventId: entry.eventId,
        eventName: event.name || "",
        eventDate: event.date || "",
        requestId: event.sourceRequestId || "",
        requester: request?.participantName || "",
        site: event.plantingSiteName || "",
        participantId: participantReportId(entry.userId || entry.participantId || entry.id),
        participantType: entry.participantType || "",
        joinedAt: isoDate(entry.joinedAt),
        quantityPlanted: own.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
        species: [...new Set(own.map((item) => item.species).filter(Boolean))].join(", "),
        contributions: own.map((item) =>
          `${item.species || item.inventoryId}: ${Number(item.quantity || 0)} (${isoDate(item.recordedAt)})`
        ).join("; "),
      };
    });
  }

  const collection = {
    "seedling-distribution": "distributions",
    "planting-activity": "plantingReports",
    "tree-monitoring": "monitoringRecords",
  }[type];
  if (collection) {
    const sourceRecords = await snapshotRows(collection);
    const historicalRows = type === "planting-activity" ? await historicalPlantingRows(filters) : [];
    const records = type === "tree-monitoring"
      ? validatedMonitoringRows(sourceRecords)
      : sourceRecords;
    const inRange = records.filter((record) => within(isoDate(
      type === "tree-monitoring" ? record.monitoringDate || record.createdAt
        : type === "planting-activity" ? record.plantingDate || record.submittedAt || record.createdAt
          : record.releasedAt || record.submittedAt || record.createdAt
    ), filters));
    const plantingDetails = type === "planting-activity"
      ? await Promise.all(inRange.map(async record => {
        try { return await getPlantingReportById(record.id); }
        catch { return record; }
      }))
      : inRange;
    return plantingDetails.map((record, index) => {
      if (type === "seedling-distribution") return {
        distributionId: record.distributionNumber || record.id,
        requestId: record.requestNumber || record.requestId || "",
        participant: record.participantName || "", date: isoDate(record.releasedAt),
        quantityReleased: Number(record.totalQuantityReleased ?? record.quantityReleased ?? 0),
        species: record.species || (record.items || []).map(item => item.species).filter(Boolean).join(", "),
        barangay: record.barangay || "",
        releaseMethod: record.releaseMethod || record.method || "",
        releasedBy: record.releasedByName || "",
        status: record.status || "",
      };
      if (type === "planting-activity") {
        const source = inRange[index];
        const photos = Array.isArray(record.photos) ? record.photos : record.photoURL || record.photoPath ? [record] : [];
        const submitters = Array.isArray(record.submissions) ? record.submissions : [];
        const site = record.plantingSiteName || record.siteName || record.plantingLocation || record.location || "";
        const date = isoDate(record.plantingDate || record.eventDate || record.submittedAt || record.createdAt);
        const isVerified = ["Accepted", "Approved"].includes(record.staffReviewStatus) ||
          record.workflowStatus === "COMPLETED" || record.verificationStatus === "Approved" ||
          (record.verificationStatus === "Verified" && ["Not Required", "Accepted", "Approved"].includes(record.staffReviewStatus));
        const status = isVerified ? "Verified / Accepted"
          : record.staffReviewStatus === "Rejected" || record.verificationStatus === "Rejected" ? "Rejected"
            : record.verificationStatus === "Verified" ? "Automated check passed; MENRO review pending"
              : record.verificationStatus || record.workflowStatus || "Pending Review";
        return {
          recordType: record.reportType === "parent" ? "Consolidated" : "Regular",
          plantingRecordId: source.id,
          reportId: record.reportNumber || source.reportNumber || source.id,
          requestId: record.requestNumber || record.requestId || "", eventId: record.eventId || "",
          eventName: record.eventName || record.plantingEventName || "",
          participant: record.organizationAffiliation || record.participantName || record.submittedByName ||
            submitters.map(item => item.organizationAffiliation || item.contributorName || item.submittedByName).filter(Boolean).join(", "),
          barangay: record.participantBarangay || record.barangay || "",
          site, siteBarangay: [site, record.participantBarangay || record.barangay].filter(Boolean).join(" / "),
          species: record.species || record.treesPlanted?.map?.(item => item.treeName || item.species).filter(Boolean).join(", ") ||
            record.allocationSummary?.map?.(item => item.species).filter(Boolean).join(", ") || "",
          date, quantityPlanted: Number(record.quantityPlanted || 0),
          verifiedQuantity: Number(record.acceptedQuantity ?? record.quantityPlanted ?? 0),
          isVerified, status,
          photos: photos.map((photo, photoIndex) => ({
            photoIndex, latitude: photo.latitude ?? photo.metadata?.latitude ?? null,
            longitude: photo.longitude ?? photo.metadata?.longitude ?? null,
            capturedAt: photo.capturedAt || photo.photoCapturedAt || photo.locationCapturedAt || photo.metadata?.capturedAt || null,
          })),
          plantingDate: date,
        };
      }
      return {
        monitoringId: record.monitoringNumber || record.monitoringId || record.id,
        observationId: record.observationId || "",
        reportId: record.plantingReportNumber || record.plantingReportId || "",
        date: isoDate(record.monitoringDate || record.createdAt),
        healthyCount: record.healthyCount ?? null,
        damagedCount: record.damagedCount ?? null,
        deadCount: record.deadCount ?? null,
        totalMonitored: record.totalMonitored ?? null,
        survivingCount: record.survivingCount ?? null,
        survivalRate: record.survivalRate ?? null,
        mortalityRate: record.mortalityRate ?? null,
        coverage: record.coverageClassification === "full" ? "Full cohort"
          : record.coverageClassification === "partial" ? "Partial observation"
            : "Coverage Unavailable / Legacy",
        monitoredBy: record.monitoredBy || "",
        workflowStatus: record.reviewStatus || "",
        revisionNumber: record.revisionNumber ?? null,
        staffReviewedBy: record.staffReviewedBy || "",
        adminDecidedBy: record.adminDecidedBy || "",
        adminDecision: record.adminDecision || "",
        approvalBasis: record.approvalBasis || "",
      };
    }).concat(historicalRows);
  }

  const [requests, distributions, reports, monitoringRecords, participants] = await Promise.all([
    snapshotRows("seedlingRequests"), snapshotRows("distributions"),
    snapshotRows("plantingReports"), snapshotRows("monitoringRecords"),
    snapshotRows("eventParticipants"),
  ]);
  const monitoring = validatedMonitoringRows(monitoringRecords);
  if (!filters.dateFrom) throw new Error("A date range is required for monthly and annual reports.");
  const acceptedReports = reports.filter(item => item.verificationStatus === "Approved" ||
    item.staffReviewStatus === "Accepted" || item.reportingProgress === "Completed" ||
    item.verificationStatus === "Verified" && item.staffReviewStatus === "Not Required")
    .filter(item => within(isoDate(item.plantingDate || item.submittedAt || item.createdAt), filters));
  const activity = [
    ...requests.map(item => ({ ...item, _kind: "request", _date: isoDate(item.createdAt) })),
    ...distributions.map(item => ({ ...item, _kind: "release", _date: isoDate(item.releasedAt) })),
    ...acceptedReports.map(item => ({ ...item, _kind: "planting", _date: isoDate(item.plantingDate || item.submittedAt || item.createdAt) })),
    ...monitoring.map(item => ({ ...item, _kind: "monitoring", _date: isoDate(item.monitoringDate || item.createdAt) })),
    ...participants.map(item => ({ ...item, _kind: "participant", _date: isoDate(item.joinedAt) })),
  ].filter(item => item._date && within(item._date, filters));
  const periods = new Map();
  for (const item of activity) {
    const date = new Date(`${item._date}T00:00:00Z`);
    const start = new Date(date);
    if (type === "monthly") start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    else start.setUTCDate(1);
    const key = start.toISOString().slice(0, 10);
    const group = periods.get(key) || { start: key, requests: [], releases: [], plantings: [], monitoring: [], participants: [] };
    group[{ request: "requests", release: "releases", planting: "plantings", monitoring: "monitoring", participant: "participants" }[item._kind]].push(item);
    periods.set(key, group);
  }
  const startBound = filters.dateFrom;
  const endBound = filters.dateTo || filters.dateFrom;
  let bucket = new Date(`${startBound}T00:00:00Z`);
  if (type === "monthly") bucket.setUTCDate(bucket.getUTCDate() - ((bucket.getUTCDay() + 6) % 7));
  else bucket.setUTCDate(1);
  const finalDate = new Date(`${endBound}T00:00:00Z`);
  while (bucket <= finalDate) {
    const key = bucket.toISOString().slice(0, 10);
    if (!periods.has(key)) periods.set(key, { start: key, requests: [], releases: [], plantings: [], monitoring: [], participants: [] });
    if (type === "monthly") bucket.setUTCDate(bucket.getUTCDate() + 7);
    else bucket.setUTCMonth(bucket.getUTCMonth() + 1, 1);
  }
  return [...periods.values()].sort((a, b) => a.start.localeCompare(b.start)).map(group => {
    const endDate = new Date(`${group.start}T00:00:00Z`);
    if (type === "monthly") endDate.setUTCDate(endDate.getUTCDate() + 6);
    else endDate.setUTCMonth(endDate.getUTCMonth() + 1, 0);
    const endKey = endDate.toISOString().slice(0, 10);
    const start = group.start < filters.dateFrom ? filters.dateFrom : group.start;
    const end = filters.dateTo && filters.dateTo < endKey ? filters.dateTo : endKey;
    const quantityReleased = group.releases.reduce((sum, item) => sum + Number(item.totalQuantityReleased ?? item.quantityReleased ?? 0), 0);
    const verifiedTrees = group.plantings.reduce((sum, item) => sum + Number(item.acceptedQuantity ?? item.quantityPlanted ?? 0), 0);
    const totalMonitored = group.monitoring.reduce((sum, item) => sum + Number(item.totalMonitored || 0), 0);
    const survivingTrees = group.monitoring.reduce((sum, item) => sum + Number(item.survivingCount || 0), 0);
    const barangayNames = [...new Set([...group.releases, ...group.plantings].map(item => item.barangay || item.participantBarangay).filter(Boolean))];
    const month = new Date(`${group.start}T00:00:00Z`).toLocaleString("en-PH", { month: "long", timeZone: "UTC" });
    return {
      period: type === "monthly" ? `${start} to ${end}` : group.start.slice(0, 7),
      periodLabel: type === "monthly" ? `${start} to ${end}` : month,
      requests: group.requests.length, quantityReleased, verifiedTrees,
      approvedPlantingReports: group.plantings.length,
      totalMonitored, survivingCount: survivingTrees,
      survivalRate: totalMonitored ? survivingTrees / totalMonitored * 100 : null,
      barangaysCovered: barangayNames.length, barangayNames,
      monitoringRecords: group.monitoring.length,
      participantsJoined: group.participants.length,
      remarks: `Requests submitted: ${group.requests.length}`,
      hasData: group.requests.length + group.releases.length + group.plantings.length + group.monitoring.length + group.participants.length > 0,
    };
  });
}

async function generateReport(input, user) {
  const filters = cleanFilters(input);
  const rows = await buildRows(filters);
  if (rows.length === 0 || rows.every(row => row.hasData === false)) {
    const error = new Error(REPORT_DATA_UNAVAILABLE);
    error.code = "REPORT_DATA_UNAVAILABLE";
    throw error;
  }
  const ref = history.doc();
  const generatedAt = Timestamp.now();
  const chunkSize = 25;
  for (let index = 0; index < rows.length; index += chunkSize) {
    await ref.collection("chunks").doc(String(index / chunkSize).padStart(6, "0"))
      .create({ rows: rows.slice(index, index + chunkSize) });
  }
  let reportNumber = "";
  const record = {
    type: filters.type,
    filters,
    generatedBy: user.uid,
    generatedByName: user.fullName || "",
    generatedAt,
    rowCount: rows.length,
    chunkCount: Math.ceil(rows.length / chunkSize),
    status: "Generated",
    fileName: "",
  };
  await db.runTransaction(async (transaction) => {
    reportNumber = await nextRecordNumber(transaction, {
      prefix: "RPT",
      counterKey: "plantingReports",
      date: generatedAt.toDate(),
      timestamp: generatedAt,
    });
    record.reportNumber = reportNumber;
    record.fileName = `${reportNumber}.pdf`;
    transaction.create(ref, record);
  });
  return { id: ref.id, ...record, downloadPath: `/api/reports/${ref.id}/download` };
}

async function listGeneratedReports() {
  const snapshot = await history.get();
  return snapshot.docs.map((doc) => ({
    id: doc.id, ...doc.data(), downloadPath: `/api/reports/${doc.id}/download`,
  })).sort((a, b) => (b.generatedAt?.seconds || 0) - (a.generatedAt?.seconds || 0));
}

function displayTimestamp(value) {
  const date = value?.toDate ? value.toDate()
    : value?.seconds !== undefined || value?._seconds !== undefined
      ? new Date(Number(value.seconds ?? value._seconds) * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila",
  }).format(date) + " PHT";
}

function evidenceTimestamp(value) {
  if (!value) return "";
  const date = value?.toDate ? value.toDate() : value?.seconds !== undefined || value?._seconds !== undefined
    ? new Date(Number(value.seconds ?? value._seconds) * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : `${new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Manila",
  }).format(date)} PHT`;
}

function countLabel(value) {
  return Number(value || 0).toLocaleString("en-PH");
}

function summarize(type, rows) {
  const sum = key => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  const distinct = key => new Set(rows.map(row => row[key]).filter(Boolean)).size;
  if (type === "seedling-distribution") return [sum("quantityReleased"), rows.length, distinct("species"), distinct("barangay")].map(countLabel);
  if (type === "planting-activity") {
    const verified = rows.filter(row => row.isVerified === true);
    return [sumVerified(verified), verified.length, distinct("site"), distinct("barangay")].map(countLabel);
  }
  if (type === "tree-monitoring") {
    const total = sum("totalMonitored"), survivors = sum("survivingCount");
    return [rows.length, total, survivors, total ? `${(survivors / total * 100).toFixed(1)}%` : "Unavailable"].map(value => typeof value === "number" ? countLabel(value) : value);
  }
  if (["participant", "event-participation"].includes(type)) return [distinct("participantId"), rows.length, sum("quantityPlanted"), distinct("eventId")].map(countLabel);
  if (type === "monthly" || type === "annual") {
    const total = sum("totalMonitored"), surviving = rows.reduce((acc, row) => acc + Number(row.survivingCount || 0), 0);
    const rate = total ? `${(surviving / total * 100).toFixed(1)}%` : "Unavailable";
    const barangayCount = new Set(rows.flatMap(row => row.barangayNames || [])).size;
    return type === "monthly"
      ? [sum("quantityReleased"), sum("verifiedTrees"), sum("approvedPlantingReports"), rate].map(value => typeof value === "number" ? countLabel(value) : value)
      : [sum("quantityReleased"), sum("verifiedTrees"), countLabel(barangayCount), rate];
  }
  return [rows.length, rows.length, rows.length, rows.length].map(countLabel);
}

function sumVerified(rows) {
  return rows.reduce((total, row) => total + Number(row.verifiedQuantity ?? row.quantityPlanted ?? 0), 0);
}

async function evidenceBytes(reportId, photoIndex, user) {
  const evidence = await plantingEvidenceForUser(reportId, String(photoIndex), user);
  if (evidence.absolutePath) return fs.readFile(evidence.absolutePath);
  const chunks = [];
  class BufferSink extends Writable {
    constructor() { super(); this.headersSent = false; }
    setHeader() {}
    _write(chunk, encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); }
  }
  await evidence.streamTo(new BufferSink());
  return Buffer.concat(chunks);
}

async function resolvePlantingReport(row, cache) {
  const directId = row.plantingRecordId || (row.recordType === "Historical" ? "" : row.reportId);
  if (directId) {
    try { return await getPlantingReportById(directId); } catch { /* try public report number next */ }
  }
  const displayId = row.reportId;
  if (!displayId) return null;
  if (cache.has(displayId)) return cache.get(displayId);
  const matches = await db.collection("plantingReports").where("reportNumber", "==", displayId).limit(1).get();
  const match = matches.docs[0];
  if (!match) return null;
  const details = await getPlantingReportById(match.id);
  cache.set(displayId, details);
  return details;
}

async function plantingPhotos(rows, user) {
  const result = [], cache = new Map(), tasks = [];
  for (const row of rows) {
    if (row.recordType === "Historical") continue;
    let record;
    try { record = await resolvePlantingReport(row, cache); } catch { record = null; }
    const photos = Array.isArray(record?.photos) ? record.photos
      : Array.isArray(row.photos) ? row.photos : [];
    for (let photoIndex = 0; photoIndex < photos.length; photoIndex += 1) {
      const photo = photos[photoIndex] || {};
      const resultPhoto = {
        reportLabel: row.reportId || record?.reportNumber || record?.id || "Planting report",
        participant: row.participant || record?.organizationAffiliation || record?.participantName || record?.submittedByName || "",
        plantingDate: row.date || isoDate(record?.plantingDate),
        site: row.site || record?.plantingSiteName || record?.siteName || record?.plantingLocation || "",
        barangay: row.barangay || record?.participantBarangay || record?.barangay || "",
        species: row.species || record?.species || "",
        quantity: row.quantityPlanted ?? record?.quantityPlanted ?? "",
        status: row.status || record?.verificationStatus || "",
        latitude: photo.latitude ?? photo.metadata?.latitude ?? record?.latitude ?? null,
        longitude: photo.longitude ?? photo.metadata?.longitude ?? record?.longitude ?? null,
        capturedAt: evidenceTimestamp(photo.capturedAt || photo.photoCapturedAt || photo.locationCapturedAt || photo.metadata?.capturedAt),
        photoIndex,
        photoCount: photos.length,
      };
      const reportId = row.plantingRecordId || record?.id || row.reportId;
      result.push(resultPhoto);
      tasks.push({ resultPhoto, reportId, photoIndex, reportLabel: resultPhoto.reportLabel });
    }
  }
  const transientEvidenceErrors = new Set(["EVIDENCE_TIMEOUT", "EVIDENCE_STORAGE_UNAVAILABLE", "EVIDENCE_DELIVERY_FAILED"]);
  const loadPhoto = async task => {
    const { resultPhoto, reportId, photoIndex, reportLabel } = task;
    if (!user || !["admin", "staff"].includes(user.role) || !reportId) {
      throw new Error(`Planting evidence access could not be verified for ${reportLabel}.`);
    }
    let bytes, lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try { bytes = await evidenceBytes(reportId, photoIndex, user); lastError = null; break; }
      catch (error) {
        lastError = error;
        if (!transientEvidenceErrors.has(error.code) || attempt === 1) break;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }
    if (lastError) throw new Error(`Could not retrieve submitted photograph ${photoIndex + 1} for ${reportLabel} (${lastError.code || "EVIDENCE_ERROR"}).`);
    let meta = await sharp(bytes).metadata();
    const convert = !["jpeg", "png"].includes(meta.format) || (meta.orientation && meta.orientation !== 1);
    if (convert) {
      bytes = await sharp(bytes).rotate().jpeg({ quality: 98, chromaSubsampling: "4:4:4" }).toBuffer();
      meta = await sharp(bytes).metadata(); resultPhoto.imageType = "image/jpeg";
    } else resultPhoto.imageType = meta.format === "png" ? "image/png" : "image/jpeg";
    resultPhoto.image = bytes;
    resultPhoto.imageDimensions = { width: meta.width || 1, height: meta.height || 1 };
  };
  // The evidence adapter itself permits at most three active streams. Match
  // that limit, while avoiding the old one-by-one waits across all photographs.
  for (let index = 0; index < tasks.length; index += 3) {
    await Promise.all(tasks.slice(index, index + 3).map(loadPhoto));
  }
  return result;
}

async function prepareGeneratedReport(id, user) {
  if (!id || id.includes("/")) throw new Error("Generated report not found.");
  const cacheKey = `${id}:${user?.uid || ""}:${user?.role || ""}`;
  const existing = preparedReports.get(cacheKey);
  if (existing && existing.expiresAt > Date.now()) return existing.promise;
  if (existing) preparedReports.delete(cacheKey);
  const promise = (async () => {
  const ref = history.doc(id);
  const doc = await ref.get();
  if (!doc.exists) throw new Error("Generated report not found.");
  const chunks = await ref.collection("chunks").orderBy("__name__").get();
  let rows = chunks.docs.flatMap((chunk) => chunk.data().rows || []);
  const metadata = doc.data();
  const report = { ...metadata, id: doc.id, generatedAtDisplay: displayTimestamp(metadata.generatedAt) };
  if (!REPORTS[report.type]) throw new Error("Generated report type is unsupported.");
  if (["participant", "event-participation"].includes(report.type)) {
    rows = rows.map(row => {
      const sourceId = row.participantId || row.participantName || row.participant || row.requester || row.eventId || row.id;
      const participantId = /^MENRO-P-[A-F0-9]{10}$/.test(String(row.participantId || ""))
        ? row.participantId : participantReportId(sourceId);
      const safe = { ...row, participantId };
      for (const key of ["participantName", "fullName", "requester", "contactNumber", "participantContactNumber", "submittedByContactNumber", "email", "emailAddress", "phone"]) delete safe[key];
      return safe;
    });
  }
  // Planting photographs are temporarily excluded from generated documents
  // while the protected-evidence retrieval path is being stabilized. Source
  // photos, references, and the normal evidence verification endpoints remain
  // untouched; restore this call when the deferred export enhancement lands.
  const photos = [];
  const stats = summarize(report.type, rows);
  return { report, rows, stats, photos, metadata };
  })();
  preparedReports.set(cacheKey, { expiresAt: Date.now() + PREPARED_TTL_MS, promise });
  while (preparedReports.size > PREPARED_MAX_ENTRIES) preparedReports.delete(preparedReports.keys().next().value);
  try { return await promise; }
  catch (error) { preparedReports.delete(cacheKey); throw error; }
}

async function generatedDocument(id, user, format = "pdf") {
  if (!["pdf", "docx"].includes(format)) throw new Error("Choose PDF or DOCX format.");
  const { report, rows, stats, photos, metadata } = await prepareGeneratedReport(id, user);
  const baseName = String(metadata.reportNumber || metadata.fileName || id)
    .replace(/\.(pdf|docx)$/i, "").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 100) || id;
  const bytes = format === "docx" ? await toDocx(report, rows, stats, photos) : await toPdf(report, rows, stats, photos);
  return { fileName: `${baseName}.${format === "docx" ? "docx" : "pdf"}`, bytes, contentType: format === "docx"
    ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/pdf" };
}

module.exports = {
  REPORT_DATA_UNAVAILABLE,
  cleanFilters,
  buildRows,
  generateReport,
  listGeneratedReports,
  generatedDocument,
  generatedPdf: (id, user) => generatedDocument(id, user, "pdf"),
  generatedDocx: (id, user) => generatedDocument(id, user, "docx"),
  summarize,
};
