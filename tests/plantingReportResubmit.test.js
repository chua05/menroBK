const assert = require("node:assert/strict");
const test = require("node:test");
const sharp = require("sharp");

// In-memory Firestore double (same shape as the other workflow tests).
const records = new Map();
let generated = 0;
function table(name) {
  if (!records.has(name)) records.set(name, new Map());
  return records.get(name);
}
function ref(name, id) {
  return {
    id, name,
    async get() {
      const value = table(name).get(id);
      return { id, exists: value !== undefined, data: () => value };
    },
  };
}
function query(name, filter) {
  return {
    limit() { return this; },
    async get() {
      const docs = [...table(name)].filter(([, data]) => filter(data))
        .map(([id, data]) => ({ id, data: () => data }));
      return { docs, empty: docs.length === 0 };
    },
  };
}
const db = {
  collection(name) {
    return {
      doc(id = `generated-${++generated}`) { return ref(name, id); },
      limit() { return this; },
      async get() { return query(name, () => true).get(); },
      where(field, operator, value) {
        assert.ok(["==", "array-contains"].includes(operator));
        return query(name, (data) => operator === "array-contains"
          ? Array.isArray(data[field]) && data[field].includes(value)
          : data[field] === value);
      },
    };
  },
  async runTransaction(callback) {
    const writes = [];
    const transaction = {
      get: (reference) => reference.get(),
      update(reference, value) { writes.push(["update", reference, value]); },
      set(reference, value) { writes.push(["set", reference, value]); },
      create(reference, value) { writes.push(["create", reference, value]); },
    };
    const result = await callback(transaction);
    for (const [operation, reference, value] of writes) {
      const target = table(reference.name);
      if (operation === "create" && target.has(reference.id)) throw new Error("Already exists");
      target.set(reference.id, operation === "update" ? { ...target.get(reference.id), ...value } : value);
    }
    return result;
  },
};

const firebasePath = require.resolve("../src/config/firebase");
require.cache[firebasePath] = {
  id: firebasePath, filename: firebasePath, loaded: true, exports: { db, auth: {} },
};
let savedPhotoCount = 0;
const deletedPhotoPaths = [];
const storagePath = require.resolve("../src/services/fileStorage.service");
require.cache[storagePath] = {
  id: storagePath, filename: storagePath, loaded: true,
  exports: {
    async savePlantingPhoto({ participantId }) {
      savedPhotoCount += 1;
      return {
        filePath: `planting-reports/${participantId}/photo-${savedPhotoCount}.jpg`,
        photoURL: `http://localhost:5000/uploads/photo-${savedPhotoCount}.jpg`,
      };
    },
    async deletePlantingPhoto(path) { deletedPhotoPaths.push(path); },
  },
};

const service = require("../src/services/plantingReport.service");
const controller = require("../src/controller/plantingReport.controller");
const routes = require("../src/routes/plantingReport.routes");

let imageSeed = 0;
async function makePhoto({ latitude = "12/1 34/1 12/1" } = {}) {
  imageSeed += 1;
  const buffer = await sharp({
    create: { width: 6, height: 6, channels: 3,
      background: { r: (imageSeed * 37) % 256, g: (imageSeed * 91) % 256, b: (imageSeed * 53) % 256 } },
  }).jpeg().withExif({
    IFD0: { Make: "Test Camera", Model: `Resubmit ${imageSeed}` },
    IFD3: {
      GPSLatitudeRef: "N", GPSLatitude: latitude,
      GPSLongitudeRef: "E", GPSLongitude: "123/1 57/1 54/1",
    },
  }).toBuffer();
  return { buffer, mimetype: "image/jpeg", originalname: `evidence-${imageSeed}.jpg`, size: buffer.length };
}

function seedEvent(key, released = 50) {
  const requestId = `req-${key}`;
  const eventId = `evt-${key}`;
  table("users").set("staff-1", { role: "staff", status: "active" });
  table("seedlingRequests").set(requestId, {
    participantId: "requester-1", participantName: "Requester One",
    requestNumber: `REQ-${key}`, status: "Released", eventId,
  });
  table("distributions").set(requestId, {
    status: "Released", requestId, eventId, participantId: "requester-1",
    participantName: "Requester One", plantingSiteId: "site-1",
    items: [{ inventoryId: "narra", species: "Narra", requestedQuantity: released, releasedQuantity: released }],
  });
  table("events").set(eventId, {
    sourceRequestId: requestId, name: "Tree Planting", status: "Upcoming", recordStatus: "scheduled",
    date: "2026-09-17", plantingSiteId: "site-1", barangay: "Bical",
    seedlingItems: [{ inventoryId: "narra", species: "Narra", quantity: released }],
    seedlingTotalQuantity: released, allocationReleasedAt: new Date("2026-09-10T00:00:00Z"),
    recordedSeedlingQuantity: 0, remainingSeedlingQuantity: released, recordedSeedlingsByInventory: {},
  });
  table("sites").set("site-1", {
    status: "active", siteName: "Site One", barangay: "Bical",
    latitude: 12.57, longitude: 123.965, coverageRadiusMeters: 50,
  });
  return { requestId, eventId, reportId: `event_${eventId}` };
}

function basePayload({ requestId, eventId }, overrides = {}) {
  return {
    distributionId: requestId, inventoryId: "narra", siteId: "site-1", barangay: "Bical",
    participantId: "requester-1", participantName: "Requester One",
    submittedByName: "Requester One", submittedBySector: "Volunteer", submittedByContactNumber: "09171234567",
    quantityPlanted: 20, plantingDate: "2026-09-17", plantingLocation: "Site One",
    eventId, eventName: "Tree Planting", remarks: "",
    ...overrides,
  };
}

// Submits through the real create path, then rejects through the real Staff path.
async function rejectedSubmission(key, { photoCount = 2, quantity = 20 } = {}) {
  const ids = seedEvent(key);
  const photos = [];
  for (let index = 0; index < photoCount; index += 1) photos.push(await makePhoto());
  const created = await service.createPlantingReport(basePayload(ids, { quantityPlanted: quantity }), photos);
  const submissionId = created.submissions[0].id;
  await service.rejectPlantingReport(submissionId, "staff-1", "Photos do not show the planted seedlings", "Staff Name");
  return { ...ids, submissionId, files: photos, original: table("plantingContributions").get(submissionId) };
}

function resubmitBody(ids, overrides = {}) {
  return {
    quantityPlanted: "20", plantingDate: "2026-09-17", siteId: "site-1", plantingLocation: "Site One",
    barangay: "Bical", eventId: ids.eventId, eventName: "Tree Planting", remarks: "Corrected evidence",
    locationSource: "Photo Metadata (EXIF)",
    ...overrides,
  };
}

async function callController(id, { uid = "requester-1", body = {}, photos = [] } = {}) {
  const res = {
    result: {},
    status(code) { this.result.code = code; return this; },
    json(payload) { this.result.body = payload; return this; },
    setHeader() {},
  };
  await controller.resubmitReport({
    params: { id }, headers: {}, body, files: photos.length ? { photos } : {},
    user: { uid, role: "participant", fullName: "Requester One" },
  }, res);
  return res.result;
}

test("resubmit route is participant-only, PATCH /:id/resubmit, with the POST upload stack", async () => {
  const layer = routes.stack.find((entry) => entry.route?.path === "/:id/resubmit" && entry.route.methods.patch);
  assert.ok(layer, "PATCH /:id/resubmit exists");
  const post = routes.stack.find((entry) => entry.route?.path === "/" && entry.route.methods.post);
  assert.equal(layer.route.stack.length, post.route.stack.length, "same middleware chain as POST");
  let allowed = false;
  const res = { status(code) { this.code = code; return this; }, json() { return this; } };
  layer.route.stack[1].handle({ user: { uid: "staff-1", role: "staff" } }, res, () => { allowed = true; });
  assert.equal(allowed, false);
  assert.equal(res.code, 403);
  layer.route.stack[1].handle({ user: { uid: "p", role: "participant" } }, res, () => { allowed = true; });
  assert.equal(allowed, true);
});

test("owner resubmits a rejected submission: same doc updated, history kept, counters re-applied", async () => {
  const ids = await rejectedSubmission("happy");
  const before = table("plantingContributions").size;
  const parentBefore = table("plantingReports").get(ids.reportId);
  assert.equal(parentBefore.activeSubmittedQuantity, 0);
  assert.equal(parentBefore.remainingAvailableQuantity, 50);
  const logsBefore = table("verificationLogs").size;

  const newPhoto = await makePhoto();
  const keep = ids.original.photos.map((photo) => photo.imageHash);
  const result = await callController(ids.submissionId, {
    body: resubmitBody(ids, { quantityPlanted: "30", keptPhotoHashes: JSON.stringify(keep) }),
    photos: [newPhoto],
  });
  assert.equal(result.code, 200, JSON.stringify(result.body));
  assert.equal(result.body.success, true);
  assert.equal(result.body.data.id, ids.reportId, "response is the parent report, like POST");

  assert.equal(table("plantingContributions").size, before, "no new submission doc");
  const updated = table("plantingContributions").get(ids.submissionId);
  assert.equal(updated.staffReviewStatus, "Pending Review");
  assert.equal(updated.quantity, 30);
  assert.equal(updated.rejectionReason, "");
  assert.equal(updated.reviewedBy, "");
  assert.equal(updated.reviewedByName, "");
  assert.equal(updated.reviewedAt, null);
  assert.equal(updated.rejectedAt, null);
  assert.ok(updated.resubmittedAt);
  assert.equal(updated.resubmissionCount, 1);
  assert.ok(updated.updatedAt);
  assert.equal(updated.recordedAt, ids.original.recordedAt, "recordedAt preserved");
  assert.equal(updated.remarks, "Corrected evidence");
  assert.equal(updated.inventoryId, "narra");
  assert.equal(updated.species, "Narra");
  assert.equal(updated.correctionHistory.length, 1);
  assert.equal(updated.correctionHistory[0].rejectionReason, "Photos do not show the planted seedlings");
  assert.equal(updated.correctionHistory[0].reviewedBy, "staff-1");
  assert.equal(updated.correctionHistory[0].reviewedByName, "Staff Name");
  assert.ok(updated.correctionHistory[0].rejectedAt);
  assert.ok(updated.correctionHistory[0].resubmittedAt);
  assert.equal(updated.correctionHistory[0].previousQuantity, 20);

  // Kept photos are the original stored objects, untouched; the new one follows them.
  assert.equal(updated.photos.length, 3);
  assert.deepEqual(updated.photos.slice(0, 2), ids.original.photos);
  assert.equal(updated.photos[2].gpsValid, true);
  assert.equal(updated.photos[2].siteGpsValid, true);
  assert.equal(updated.photos[2].municipalityScope, "inside");
  assert.ok(updated.photos[2].photoURL);
  assert.deepEqual(updated.imageHashes, updated.photos.map((photo) => photo.imageHash));
  assert.ok(table("plantingEvidenceHashes").has(updated.photos[2].imageHash));

  // Counters re-applied exactly like a fresh submission.
  const parent = table("plantingReports").get(ids.reportId);
  assert.equal(parent.activeSubmittedQuantity, 30);
  assert.equal(parent.pendingReviewQuantity, 30);
  assert.equal(parent.remainingAvailableQuantity, 20);
  assert.equal(parent.rejectedQuantity, 0);
  const event = table("events").get(ids.eventId);
  assert.equal(event.recordedSeedlingQuantity, 30);
  assert.equal(event.recordedSeedlingsByInventory.narra, 30);
  assert.equal(event.remainingSeedlingQuantity, 20);

  const logs = [...table("verificationLogs").values()];
  assert.equal(table("verificationLogs").size, logsBefore + 1, "existing logs kept");
  const log = logs.find((entry) => entry.action === "Participant Resubmission");
  assert.ok(log);
  assert.equal(log.plantingReportId, ids.reportId);
  assert.equal(log.previousStatus, "Rejected");
  assert.equal(log.newStatus, "Pending Review");
  assert.equal(log.performedBy, "requester-1");
  assert.ok(logs.some((entry) => entry.action === "Staff Rejection"));

  // Participant read path exposes what the edit form needs.
  const [mine] = (await service.getPlantingReportsByParticipantId("requester-1"))
    .filter((report) => report.id === ids.reportId);
  const own = mine.submissions.find((entry) => entry.id === ids.submissionId);
  assert.equal(own.staffReviewStatus, "Pending Review");
  assert.equal(own.correctionHistory.length, 1);
  assert.ok(own.photos.every((photo) => photo.imageHash && (photo.photoURL || photo.photoPath)));
});

test("removing a kept photo drops it from the array without deleting storage", async () => {
  const ids = await rejectedSubmission("remove", { photoCount: 2 });
  const [first, second] = ids.original.photos;
  const deletedBefore = deletedPhotoPaths.length;
  const result = await callController(ids.submissionId, {
    body: resubmitBody(ids, { keptPhotoHashes: JSON.stringify([second.imageHash]) }),
  });
  assert.equal(result.code, 200, JSON.stringify(result.body));
  const updated = table("plantingContributions").get(ids.submissionId);
  assert.deepEqual(updated.photos, [second]);
  assert.deepEqual(updated.imageHashes, [second.imageHash]);
  assert.equal(deletedPhotoPaths.length, deletedBefore, "no storage objects deleted");
  assert.ok(table("plantingEvidenceHashes").has(first.imageHash), "removed hash still reserved");
});

test("omitting keptPhotoHashes keeps every existing photo", async () => {
  const ids = await rejectedSubmission("keep-all");
  const result = await callController(ids.submissionId, { body: resubmitBody(ids) });
  assert.equal(result.code, 200, JSON.stringify(result.body));
  assert.deepEqual(table("plantingContributions").get(ids.submissionId).photos, ids.original.photos);
});

test("re-uploading a kept or removed photo as NEW evidence is a duplicate", async () => {
  const ids = await rejectedSubmission("dup", { photoCount: 1 });
  const original = ids.original.photos[0];
  const file = ids.files[0];
  const kept = await callController(ids.submissionId, {
    body: resubmitBody(ids, { keptPhotoHashes: JSON.stringify([original.imageHash]) }), photos: [file],
  });
  assert.equal(kept.code, 400);
  assert.equal(kept.body.message, "Duplicate planting image detected.");
  const removed = await callController(ids.submissionId, {
    body: resubmitBody(ids, { keptPhotoHashes: "[]" }), photos: [file],
  });
  assert.equal(removed.code, 400);
  assert.equal(removed.body.message, "Duplicate planting image detected.");
  assert.equal(table("plantingContributions").get(ids.submissionId).staffReviewStatus, "Rejected");
});

test("zero total photos is a 400 and nothing changes", async () => {
  const ids = await rejectedSubmission("zero");
  const result = await callController(ids.submissionId, { body: resubmitBody(ids, { keptPhotoHashes: "[]" }) });
  assert.equal(result.code, 400);
  assert.equal(result.body.message, "At least one planting evidence photo is required.");
  assert.equal(table("plantingContributions").get(ids.submissionId).staffReviewStatus, "Rejected");
});

test("more than 10 total photos is a 400", async () => {
  const ids = await rejectedSubmission("eleven", { photoCount: 2 });
  const photos = [];
  for (let index = 0; index < 9; index += 1) photos.push(await makePhoto());
  const result = await callController(ids.submissionId, { body: resubmitBody(ids), photos });
  assert.equal(result.code, 400);
  assert.equal(result.body.message, "A maximum of 10 planting evidence photos is allowed.");
});

test("unknown or malformed keptPhotoHashes are a 400", async () => {
  const ids = await rejectedSubmission("bad-kept");
  const unknown = await callController(ids.submissionId, {
    body: resubmitBody(ids, { keptPhotoHashes: JSON.stringify(["not-a-hash-of-this-submission"]) }),
  });
  assert.equal(unknown.code, 400);
  assert.equal(unknown.body.message, "Kept evidence photos do not match this submission.");
  const malformed = await callController(ids.submissionId, {
    body: resubmitBody(ids, { keptPhotoHashes: "{nope" }),
  });
  assert.equal(malformed.code, 400);
  assert.equal(malformed.body.message, "Kept evidence photos do not match this submission.");
});

test("non-owner gets 403, missing gets 404, not-returned gets 409", async () => {
  const ids = await rejectedSubmission("perm");
  const other = await callController(ids.submissionId, { uid: "someone-else", body: resubmitBody(ids) });
  assert.equal(other.code, 403);
  assert.equal(other.body.message, "You can only correct your own planting report submissions.");
  const missing = await callController("does-not-exist", { body: resubmitBody(ids) });
  assert.equal(missing.code, 404);
  assert.equal(missing.body.message, "Planting report submission not found.");

  const ok = await callController(ids.submissionId, { body: resubmitBody(ids) });
  assert.equal(ok.code, 200);
  const pending = await callController(ids.submissionId, { body: resubmitBody(ids) });
  assert.equal(pending.code, 409);
  assert.equal(pending.body.message, "Only planting report submissions returned for correction can be resubmitted.");
  await service.approvePlantingReport(ids.submissionId, "staff-1", "", "Staff Name");
  const accepted = await callController(ids.submissionId, { body: resubmitBody(ids) });
  assert.equal(accepted.code, 409);
});

test("quantity above the remaining available quantity is a 400", async () => {
  const ids = await rejectedSubmission("qty", { quantity: 20 });
  // Another contributor takes 40 of the 50 while this one is returned.
  await service.createPlantingReport(basePayload(ids, {
    participantId: "member-2", participantName: "Member Two", submittedByName: "Member Two",
    quantityPlanted: 40,
  }), [await makePhoto()]);
  assert.equal(table("plantingReports").get(ids.reportId).remainingAvailableQuantity, 10);
  const result = await callController(ids.submissionId, { body: resubmitBody(ids, { quantityPlanted: "11" }) });
  assert.equal(result.code, 400);
  assert.match(result.body.message, /^Quantity exceeds the remaining reportable quantity\. Only 10 trees/);
  const ok = await callController(ids.submissionId, { body: resubmitBody(ids, { quantityPlanted: "10" }) });
  assert.equal(ok.code, 200, JSON.stringify(ok.body));
  assert.equal(table("plantingReports").get(ids.reportId).remainingAvailableQuantity, 0);
});

test("seedling request references cannot change on resubmit", async () => {
  const ids = await rejectedSubmission("refs");
  for (const field of [{ inventoryId: "mahogany" }, { distributionId: "req-other" }, { species: "Mahogany" }]) {
    const result = await callController(ids.submissionId, { body: resubmitBody(ids, field) });
    assert.equal(result.code, 400, JSON.stringify(field));
    assert.equal(result.body.message, "Seedling request references cannot be changed when resubmitting a planting report.");
  }
});

test("staff can reject again and a second resubmit appends a second history entry", async () => {
  const ids = await rejectedSubmission("twice");
  assert.equal((await callController(ids.submissionId, { body: resubmitBody(ids) })).code, 200);
  await service.rejectPlantingReport(ids.submissionId, "staff-1", "Still blurry", "Staff Name");
  const rejectedAgain = table("plantingContributions").get(ids.submissionId);
  assert.equal(rejectedAgain.staffReviewStatus, "Rejected");
  assert.equal(table("plantingReports").get(ids.reportId).activeSubmittedQuantity, 0);
  assert.ok(table("notifications").has(
    `planting_report_rejected_${ids.reportId}_${ids.submissionId}_requester-1`), "first-round id unchanged");
  assert.ok(table("notifications").has(
    `planting_report_rejected_${ids.reportId}_${ids.submissionId}_requester-1_r1`), "second rejection notifies");
  const second = await callController(ids.submissionId, {
    body: resubmitBody(ids, { quantityPlanted: "25" }), photos: [await makePhoto()],
  });
  assert.equal(second.code, 200, JSON.stringify(second.body));
  const updated = table("plantingContributions").get(ids.submissionId);
  assert.equal(updated.correctionHistory.length, 2);
  assert.equal(updated.correctionHistory[0].rejectionReason, "Photos do not show the planted seedlings");
  assert.equal(updated.correctionHistory[1].rejectionReason, "Still blurry");
  assert.equal(updated.resubmissionCount, 2);
  assert.equal(table("plantingReports").get(ids.reportId).activeSubmittedQuantity, 25);
  assert.equal([...table("verificationLogs").values()]
    .filter((log) => log.plantingReportId === ids.reportId && log.action === "Participant Resubmission").length, 2);
});

const notificationsOfType = (type) => [...table("notifications").entries()]
  .filter(([, value]) => value.type === type);

test("a flagged NEW photo on resubmit notifies staff with a round-unique id; clean resubmit does not", async () => {
  const clean = await rejectedSubmission("flag-clean");
  assert.equal((await callController(clean.submissionId, { body: resubmitBody(clean) })).code, 200);
  assert.equal(notificationsOfType("planting_evidence_flagged")
    .filter(([key]) => key.includes(`${clean.submissionId}_1_`)).length, 0, "kept-only resubmit sends no resubmit flag alert");

  const ids = await rejectedSubmission("flag-new");
  // About 550 m north of the registered site, still inside Bulan.
  const result = await callController(ids.submissionId, {
    body: resubmitBody(ids), photos: [await makePhoto({ latitude: "12/1 34/1 30/1" })],
  });
  assert.equal(result.code, 200, JSON.stringify(result.body));
  const id = `planting_evidence_flagged_${ids.reportId}_${ids.submissionId}_1_staff-1`;
  const notification = table("notifications").get(id);
  assert.ok(notification, "staff flagged-evidence notification created");
  assert.equal(notification.recipientUserId, "staff-1");
  assert.equal(notification.type, "planting_evidence_flagged");
  assert.equal(notification.relatedRecordId, ids.reportId);
  assert.equal(notification.relatedSubrecordId, ids.submissionId);
  assert.ok(notification.details.suspiciousFlags.includes("OUTSIDE_REGISTERED_SITE"));

  await service.rejectPlantingReport(ids.submissionId, "staff-1", "Retake", "Staff Name");
  const second = await callController(ids.submissionId, {
    body: resubmitBody(ids), photos: [await makePhoto({ latitude: "12/1 34/1 30/1" })],
  });
  assert.equal(second.code, 200, JSON.stringify(second.body));
  assert.ok(table("notifications").has(`planting_evidence_flagged_${ids.reportId}_${ids.submissionId}_2_staff-1`),
    "second round gets its own notification");
});

test("staff approval after resubmit accepts and fixes counters; non-staff still blocked", async () => {
  const ids = await rejectedSubmission("approve", { quantity: 20 });
  assert.equal((await callController(ids.submissionId, { body: resubmitBody(ids, { quantityPlanted: "30" }) })).code, 200);
  await assert.rejects(
    () => service.approvePlantingReport(ids.submissionId, "admin-1", "", "Admin", "admin"),
    /may only be accepted by MENRO Staff/);
  assert.equal(table("plantingContributions").get(ids.submissionId).staffReviewStatus, "Pending Review");
  await service.approvePlantingReport(ids.submissionId, "staff-1", "Looks good", "Staff Name", "staff");
  assert.equal(table("plantingContributions").get(ids.submissionId).staffReviewStatus, "Accepted");
  const parent = table("plantingReports").get(ids.reportId);
  assert.equal(parent.acceptedQuantity, 30);
  assert.equal(parent.pendingReviewQuantity, 0);
  assert.equal(parent.activeSubmittedQuantity, 30);
});

test("resubmit response hides other contributors' contact numbers", async () => {
  const ids = await rejectedSubmission("privacy");
  table("plantingContributions").set("other-contribution", {
    ...table("plantingContributions").get(ids.submissionId),
    contributorId: "other-user", participantId: "other-user",
    participantContactNumber: "09990000000", submittedByContactNumber: "09990000000",
    staffReviewStatus: "Accepted", quantity: 1,
  });
  const result = await callController(ids.submissionId, { body: resubmitBody(ids) });
  assert.equal(result.code, 200, JSON.stringify(result.body));
  assert.ok(!JSON.stringify(result.body.data).includes("09990000000"), "other contributor number absent");
  assert.ok(result.body.data.submissions.some((entry) => entry.contributorId === "other-user"), "other submission present");
  const own = result.body.data.submissions.find((entry) => entry.id === ids.submissionId);
  assert.equal(own.submittedByContactNumber, "09171234567", "own number kept");
});
