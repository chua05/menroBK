const assert = require("node:assert/strict");
const test = require("node:test");

const data = new Map();
let sequence = 0;
function rows(name) {
  if (!data.has(name)) data.set(name, new Map());
  return data.get(name);
}
function doc(name, id) {
  return {
    id,
    name,
    async get() {
      const value = rows(name).get(id);
      return { id, exists: value !== undefined, data: () => value };
    },
    async create(value) { rows(name).set(id, value); },
    collection(child) { return collection(`${name}/${id}/${child}`); },
  };
}
function collection(name) {
  return {
    doc(id = `report-${++sequence}`) { return doc(name, id); },
    orderBy() { return this; },
    async get() {
      return { docs: [...rows(name)].map(([id, value]) => ({ id, data: () => value })) };
    },
  };
}
const firebasePath = require.resolve("../src/config/firebase");
const db = {
  collection,
  async runTransaction(callback) {
    const writes = [];
    await callback({
      get: (reference) => reference.get(),
      create(reference, value) { writes.push(["create", reference, value]); },
      update(reference, value) { writes.push(["update", reference, value]); },
    });
    for (const [operation, reference, value] of writes) {
      const target = rows(reference.name);
      target.set(
        reference.id,
        operation === "update" ? { ...target.get(reference.id), ...value } : value
      );
    }
  },
};
require.cache[firebasePath] = {
  id: firebasePath, filename: firebasePath, loaded: true,
  exports: { db },
};
const service = require("../src/services/generatedReport.service");
const { REPORTS, toDocx, toPdf } = require("../src/services/reportDocuments.service");
const sharp = require("sharp");
const fs = require("node:fs/promises");
const path = require("node:path");
const { UPLOAD_ROOT } = require("../src/config/uploadRoot");

async function pdfText(bytes) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
  const document = await task.promise;
  const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) =>
    (await (await document.getPage(index + 1)).getTextContent()).items.map(item => item.str).join(" ")));
  await task.destroy();
  return pages.join("\n");
}

async function docxText(bytes) {
  const yauzl = require("yauzl");
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      let result = "";
      zip.on("entry", entry => {
        if (entry.fileName !== "word/document.xml") return zip.readEntry();
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks = [];
          stream.on("data", chunk => chunks.push(chunk));
          stream.on("end", () => { result = Buffer.concat(chunks).toString("utf8"); zip.close(); resolve(result); });
          stream.on("error", reject);
        });
      });
      zip.on("end", () => resolve(result));
      zip.on("error", reject);
      zip.readEntry();
    });
  });
}

test("event participation report uses real guest records without exporting contact numbers", async () => {
  rows("events").set("event-1", {
    name: "Bulan Planting", date: "2026-09-17", sourceRequestId: "request-1",
    plantingSiteName: "Site One",
  });
  rows("seedlingRequests").set("request-1", { participantName: "Requester" });
  rows("eventParticipants").set("guest-1", {
    eventId: "event-1", participantType: "guest", fullName: "Guest One",
    contactNumber: "09123456789",
  });
  rows("eventParticipants").set("registered-1", {
    eventId: "event-1", participantType: "participant", fullName: "Registered One",
  });
  rows("plantingContributions").set("contribution-1", {
    eventId: "event-1", participantId: "guest-1", species: "Narra", quantity: 5,
  });
  const filters = service.cleanFilters({ type: "event-participation", eventId: "event-1", participantType: "guest" });
  const reportRows = await service.buildRows(filters);
  assert.equal(reportRows.length, 1);
  assert.match(reportRows[0].participantId, /^MENRO-P-[A-F0-9]{10}$/);
  assert.equal(reportRows[0].quantityPlanted, 5);
  assert.equal(reportRows[0].species, "Narra");
  assert.equal(JSON.stringify(reportRows).includes("09123456789"), false);
  const generated = await service.generateReport(filters, { uid: "staff-1", fullName: "MENRO Staff" });
  assert.equal(generated.generatedBy, "staff-1");
  assert.match(generated.reportNumber, /^RPT-\d{4}-\d{3,}$/);
  assert.ok(generated.generatedAt.toDate());
  const pdf = await service.generatedPdf(generated.id);
  assert.match(pdf.bytes.subarray(0, 8).toString(), /^%PDF-1\./);
  const pdfContents = await pdfText(pdf.bytes);
  assert.match(pdfContents, /MENRO-P-[A-F0-9]{10}/);
  assert.equal(pdfContents.includes("Guest One"), false);
  assert.equal(pdfContents.includes("09123456789"), false);
  const docx = await service.generatedDocx(generated.id);
  assert.equal(docx.bytes.subarray(0, 2).toString(), "PK");
  assert.equal(docx.fileName.replace(/\.docx$/, ".pdf"), pdf.fileName);
  const docxContents = await docxText(docx.bytes);
  assert.match(docxContents, /MENRO-P-[A-F0-9]{10}/);
  assert.equal(docxContents.includes("Guest One"), false);
  assert.equal(docxContents.includes("09123456789"), false);
});

test("report filters reject unknown types and invalid date ranges", () => {
  assert.throws(() => service.cleanFilters({ type: "invented" }), /Invalid/);
  assert.throws(() => service.cleanFilters({ type: "participant", dateFrom: "2026-09-18", dateTo: "2026-09-17" }), /Invalid/);
  assert.throws(() => service.cleanFilters({ type: "participant", dateFrom: "2026-02-30" }), /Invalid/);
});

test("all report categories produce matching, valid template-based PDF and editable DOCX files", async () => {
  const plantingPhoto = await sharp({ create: { width: 24, height: 12, channels: 3, background: "#176b3a" } }).png().toBuffer();
  const categories = Object.keys(REPORTS);
  for (const type of categories) {
    const config = REPORTS[type];
    const row = Object.fromEntries(config.columns.map(([, key]) => [key, key.toLowerCase().includes("date") ? "2026-09-17" : "Test value"]));
    Object.assign(row, {
      reportId: "PLT-2026-001", status: "Verified / Accepted", isVerified: true,
      quantityPlanted: 4, verifiedQuantity: 4, quantityReleased: 7,
      totalMonitored: 4, survivingCount: 3, survivalRate: 75,
      participantId: "MENRO-P-A1B2C3D4E5", periodLabel: "2026-09-14 to 2026-09-20",
    });
    const photos = type === "planting-activity" ? [{
      reportLabel: "PLT-2026-001", participant: "Bulan Youth Organization",
      plantingDate: "2026-09-17", site: "Site A", barangay: "Zone 1",
      species: "Narra", quantity: 4, status: "Verified / Accepted",
      latitude: 12.67, longitude: 123.87, capturedAt: "17 Sep 2026, 9:00:00 am PHT",
      photoIndex: 0, photoCount: 1, image: plantingPhoto,
      imageType: "image/png", imageDimensions: { width: 24, height: 12 },
    }] : [];
    const report = { id: "test-id", reportNumber: "RPT-2026-001", type,
      generatedByName: "Authorized Staff", generatedAtDisplay: "17 Sep 2026, 10:00 am PHT",
      filters: { dateFrom: "2026-09-01", dateTo: "2026-09-30" } };
    const pdf = await toPdf(report, [row], ["7", "1", "4", "75%"], photos);
    const docx = await toDocx(report, [row], ["7", "1", "4", "75%"], photos);
    assert.match(pdf.subarray(0, 8).toString(), /^%PDF-1\./, type);
    assert.equal(docx.subarray(0, 2).toString(), "PK", type);
    const [pdfContents, xml] = await Promise.all([pdfText(pdf), docxText(docx)]);
    assert.ok(pdfContents.includes(config.title), type);
    assert.ok(xml.includes(config.title), type);
    assert.ok(pdfContents.includes("RPT-2026-001"), type);
    assert.ok(xml.includes("RPT-2026-001"), type);
    if (type === "planting-activity") {
      assert.ok(pdfContents.includes("PHOTOGRAPHIC"), pdfContents);
      assert.ok(pdfContents.includes("Bulan Youth Organization"));
      assert.ok(xml.includes("SUBMITTED PHOTOGRAPHIC EVIDENCE"));
      assert.ok(docx.includes(Buffer.from("word/media/image1.png")));
      assert.ok(pdfContents.includes("12.67, 123.87"));
    }
  }
});

test("planting report document exports temporarily omit photos without changing source evidence", async () => {
  const folder = path.join(UPLOAD_ROOT, "planting-reports", "report-download-test");
  await fs.mkdir(folder, { recursive: true });
  try {
    const images = ["#176b3a", "#17365d"].map(background => sharp({
      create: { width: 32, height: 16, channels: 3, background },
    }).png().toBuffer());
    const buffers = await Promise.all(images);
    await Promise.all(buffers.map((buffer, index) => fs.writeFile(path.join(folder, `photo-${index}.png`), buffer)));
    rows("plantingReports").set("photo-report-1", {
      reportType: "regular", reportNumber: "PLT-2026-880", plantingDate: "2026-09-17",
      submittedAt: "2026-09-18", participantId: "participant-1", participantName: "Bulan Organization",
      siteName: "Bulan Eco Park", barangay: "Zone 1", species: "Narra", quantityPlanted: 12,
      verificationStatus: "Verified", staffReviewStatus: "Accepted",
      photos: buffers.map((_, index) => ({
        photoPath: `planting-reports/report-download-test/photo-${index}.png`,
        latitude: 12.67 + index / 100, longitude: 123.87 + index / 100,
        metadata: { capturedAt: `2026-09-17T09:0${index}:00+08:00` },
      })),
    });
    const generated = await service.generateReport({
      type: "planting-activity", dateFrom: "2026-09-01", dateTo: "2026-09-30",
    }, { uid: "staff-1", fullName: "MENRO Staff" });
    assert.equal(generated.rowCount, 1);
    const [pdf, docx] = await Promise.all([
      service.generatedDocument(generated.id, { role: "staff", uid: "staff-1" }, "pdf"),
      service.generatedDocument(generated.id, { role: "staff", uid: "staff-1" }, "docx"),
    ]);
    const pdfContents = await pdfText(pdf.bytes);
    const docxContents = await docxText(docx.bytes);
    assert.doesNotMatch(pdfContents, /Evidence 1 of 2|Evidence 2 of 2|12\.67, 123\.87|12\.68, 123\.88/);
    assert.doesNotMatch(docxContents, /Evidence 1 of 2|Evidence 2 of 2|12\.67, 123\.87|12\.68, 123\.88/);
    assert.match(docxContents, /Bulan Organization/);
    assert.equal(docx.bytes.includes(Buffer.from("word/media/")), true); // MENRO template logo remains.
    assert.equal(rows("plantingReports").get("photo-report-1").photos.length, 2);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
    rows("plantingReports").delete("photo-report-1");
  }
});

test("monthly reporting groups only dates backed by real records", async () => {
  rows("distributions").set("distribution-1", {
    releasedAt: "2026-09-17", totalQuantityReleased: 7,
  });
  const result = await service.buildRows(service.cleanFilters({
    type: "monthly", dateFrom: "2026-09-01", dateTo: "2026-09-30",
  }));
  assert.equal(result.length, 5);
  const populatedWeek = result.find(row => row.quantityReleased === 7);
  assert.equal(populatedWeek.period, "2026-09-14 to 2026-09-20");
  assert.equal(populatedWeek.quantityReleased, 7);
  assert.equal(populatedWeek.participantsJoined, 0);
});

test("tree monitoring report reads the stored survival fields", async () => {
  rows("monitoringRecords").set("monitor-1", {
    plantingReportId: "event_event-1", monitoringDate: "2026-09-17",
    quantityPlanted: 5,
    healthyCount: 3, damagedCount: 1, deadCount: 1,
    survivingCount: 4, survivalRate: 80, reviewStatus: "Approved",
  });
  const result = await service.buildRows(service.cleanFilters({ type: "tree-monitoring" }));
  assert.deepEqual(result[0], {
    monitoringId: "monitor-1", observationId: "monitor-1", reportId: "event_event-1", date: "2026-09-17",
    healthyCount: 3, damagedCount: 1, deadCount: 1,
    totalMonitored: 5, survivingCount: 4, survivalRate: 80,
    mortalityRate: null, coverage: "Full cohort", monitoredBy: "",
    workflowStatus: "Approved", revisionNumber: null,
    staffReviewedBy: "", adminDecidedBy: "", adminDecision: "",
    approvalBasis: "Legacy Validated",
  });
});

test("tree monitoring reports include every validated observation in the selected range", async () => {
  rows("monitoringRecords").set("monitor-history", {
    plantingReportId: "report-history",
    quantityPlanted: 10,
    history: [
      { monitoredDate: "2026-08-01", healthyCount: 6, damagedCount: 2, deadCount: 2,
        survivingCount: 8, survivalRate: 80, reviewStatus: "Approved" },
      { monitoredDate: "2026-10-01", healthyCount: 1, damagedCount: 0, deadCount: 9,
        survivingCount: 1, survivalRate: 10, reviewStatus: "Pending" },
      { monitoredDate: "2026-09-01", healthyCount: 5, damagedCount: 2, deadCount: 3,
        survivingCount: 7, survivalRate: 70, reviewStatus: "Validated" },
      { monitoredDate: "2026-11-01", healthyCount: 0, damagedCount: 0, deadCount: 10,
        survivingCount: 0, survivalRate: 0, reviewStatus: "Rejected" },
    ],
  });

  try {
    const result = await service.buildRows(service.cleanFilters({
      type: "tree-monitoring", dateFrom: "2026-01-01", dateTo: "2026-12-31",
    }));
    const lifecycleRows = result.filter((item) => item.monitoringId === "monitor-history");
    assert.deepEqual(lifecycleRows.map((item) => item.date), ["2026-08-01", "2026-09-01"]);
  } finally {
    rows("monitoringRecords").delete("monitor-history");
  }
});

test("historical monitoring reports filter by actual monitoredDate before returning observations", async () => {
  rows("monitoringRecords").set("monitor-dates", {
    plantingReportId: "report-dates", quantityPlanted: 100,
    history: [
      { id: "august", monitoredDate: "2026-08-10", monitoredAt: "2026-11-01T00:00:00Z",
        healthyCount: 80, damagedCount: 10, deadCount: 10, totalMonitored: 100,
        reviewStatus: "Approved" },
      { id: "october", monitoredDate: "2026-10-10", monitoredAt: "2026-10-11T00:00:00Z",
        healthyCount: 70, damagedCount: 10, deadCount: 20, totalMonitored: 100,
        reviewStatus: "Approved" },
    ],
  });
  try {
    const result = await service.buildRows(service.cleanFilters({
      type: "tree-monitoring", dateFrom: "2026-08-01", dateTo: "2026-08-31",
    }));
    const row = result.find((item) => item.monitoringId === "monitor-dates");
    assert.equal(row.observationId, "august");
    assert.equal(row.date, "2026-08-10");
  } finally {
    rows("monitoringRecords").delete("monitor-dates");
  }
});

test("operational reports retain multiple partial observations and unknown legacy coverage", async () => {
  rows("monitoringRecords").set("monitor-partials", {
    plantingReportId: "report-partials", quantityPlanted: 100,
    history: [
      { id: "partial-1", monitoredDate: "2026-08-01", healthyCount: 18, damagedCount: 1,
        deadCount: 1, totalMonitored: 20, cohortQuantityAtObservation: 100,
        survivingCount: 19, survivalRate: 95, mortalityRate: 5, monitoredBy: "user-1",
        reviewStatus: "Approved" },
      { id: "partial-2", monitoredDate: "2026-08-15", healthyCount: 20, damagedCount: 3,
        deadCount: 2, totalMonitored: 25, cohortQuantityAtObservation: 100,
        survivingCount: 23, survivalRate: 92, mortalityRate: 8, monitoredBy: "user-2",
        reviewStatus: "Approved" },
    ],
  });
  rows("monitoringRecords").set("monitor-unknown", {
    plantingReportId: "report-unknown", monitoringDate: "2026-08-20",
    healthyCount: 3, damagedCount: 1, deadCount: 1, reviewStatus: "Approved",
  });
  try {
    const result = await service.buildRows(service.cleanFilters({
      type: "tree-monitoring", dateFrom: "2026-08-01", dateTo: "2026-08-31",
    }));
    const partials = result.filter((item) => item.monitoringId === "monitor-partials");
    assert.deepEqual(partials.map((item) => item.observationId), ["partial-1", "partial-2"]);
    assert.deepEqual(partials.map((item) => item.coverage), ["Partial observation", "Partial observation"]);
    assert.equal(result.find((item) => item.monitoringId === "monitor-unknown").coverage,
      "Coverage Unavailable / Legacy");
  } finally {
    rows("monitoringRecords").delete("monitor-partials");
    rows("monitoringRecords").delete("monitor-unknown");
  }
});

test("report generation accepts small datasets and does not persist zero-data attempts", async () => {
  rows("distributions").set("small-1", {
    releasedAt: "2026-10-01", totalQuantityReleased: 1,
  });
  rows("distributions").set("small-2", {
    releasedAt: "2026-10-02", totalQuantityReleased: 2,
  });

  const one = await service.generateReport({
    type: "seedling-distribution", dateFrom: "2026-10-01", dateTo: "2026-10-01",
  }, { uid: "staff-1", fullName: "MENRO Staff" });
  assert.equal(one.rowCount, 1);

  const two = await service.generateReport({
    type: "seedling-distribution", dateFrom: "2026-10-01", dateTo: "2026-10-02",
  }, { uid: "staff-1", fullName: "MENRO Staff" });
  assert.equal(two.rowCount, 2);

  const historyBefore = rows("generatedReports").size;
  await assert.rejects(
    service.generateReport({
      type: "seedling-distribution", dateFrom: "1999-01-01", dateTo: "1999-01-02",
    }, { uid: "staff-1", fullName: "MENRO Staff" }),
    (error) => error.code === "REPORT_DATA_UNAVAILABLE" &&
      error.message === service.REPORT_DATA_UNAVAILABLE
  );
  assert.equal(rows("generatedReports").size, historyBefore);
});

test("every report type exposed by the Reports page generates from one or more real rows", async () => {
  rows("plantingReports").set("planting-1", {
    submittedAt: "2026-11-03", reportNumber: "RPT-2026-900",
    quantityPlanted: 3, verificationStatus: "Pending Review",
  });
  const cases = [
    { type: "seedling-distribution", dateFrom: "2026-10-01", dateTo: "2026-10-01" },
    { type: "planting-activity", dateFrom: "2026-11-03", dateTo: "2026-11-03" },
    { type: "tree-monitoring", dateFrom: "2026-09-17", dateTo: "2026-09-17" },
    { type: "participant", dateFrom: "2026-09-17", dateTo: "2026-09-17" },
    { type: "monthly", dateFrom: "2026-09-01", dateTo: "2026-09-30" },
    { type: "annual", dateFrom: "2026-01-01", dateTo: "2026-12-31" },
  ];
  for (const filters of cases) {
    const generated = await service.generateReport(filters, {
      uid: "staff-1", fullName: "MENRO Staff",
    });
    assert.ok(generated.rowCount >= 1, `${filters.type} should contain real rows`);
  }
});

test("Planting Activity Report lists Recorded historical records by Original Planting Date beside regular reports", async () => {
  rows("plantingReports").set("planting-hist-1", { submittedAt: "2019-06-20", reportNumber: "RPT-2019-001", quantityPlanted: 7, verificationStatus: "Approved" });
  rows("historicalPlantingRecords").set("HPR-2026-001", {
    historicalRecordId: "HPR-2026-001", recordType: "HISTORICAL", recordStatus: "Recorded", plantingEventName: "Coastal Mangrove Planting",
    originalPlantingDate: "2019-06-05", recordedAt: "2026-11-20T02:00:00.000Z", organizer: "Barangay Council",
    plantingSite: { id: "site-2", siteName: "Zone 1 Riverbank" }, barangay: "Zone 1 (Poblacion)",
    treesPlanted: [{ treeName: "Narra", quantity: 30 }, { treeName: "Bakawan", quantity: 20 }], totalTreesPlanted: 50,
    existingReferences: [{ type: "request", id: "req-9", number: "REQ-2019-009" }],
  });
  rows("historicalPlantingRecords").set("HPR-2026-002", { historicalRecordId: "HPR-2026-002", recordType: "HISTORICAL", recordStatus: "Archived",
    originalPlantingDate: "2019-06-10", treesPlanted: [{ treeName: "Narra", quantity: 99 }], totalTreesPlanted: 99 });
  const june = await service.buildRows(service.cleanFilters({ type: "planting-activity", dateFrom: "2019-06-01", dateTo: "2019-06-30" }));
  assert.deepEqual(june.map((row) => [row.recordType, row.reportId, row.quantityPlanted]),
    [["Regular", "RPT-2019-001", 7], ["Historical", "HPR-2026-001", 50]], "archived records are left out");
  const record = june.find((row) => row.recordType === "Historical");
  assert.equal(record.date, "2019-06-05");
  assert.equal(record.treesPlanted, "Narra: 30; Bakawan: 20");
  assert.equal(record.requestId, "REQ-2019-009");
  // Filtered by the original planting date, never by when it was encoded.
  const november = await service.buildRows(service.cleanFilters({ type: "planting-activity", dateFrom: "2026-11-01", dateTo: "2026-11-30" }));
  assert.equal(november.some((row) => row.recordType === "Historical"), false);
});
