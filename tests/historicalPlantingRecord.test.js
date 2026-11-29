const test = require("node:test"), assert = require("node:assert/strict"), express = require("express");
const { queryMemory } = require("./helpers/queryMemory");
const memory = queryMemory();
const firebasePath = require.resolve("../src/config/firebase");
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db: memory.db, getStorageBucket() { throw Error("storage must not be reached"); } } };
const identities = { admin: { uid: "verified-admin", fullName: "MENRO Admin", role: "admin" }, staff: { uid: "verified-staff", fullName: "MENRO Staff", role: "staff" }, participant: { uid: "verified-participant", role: "participant" } };
const authPath = require.resolve("../src/middleware/auth.middleware");
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { verifyToken(req, res, next) {
  const user = identities[String(req.headers.authorization || "").replace(/^Bearer /, "")];
  if (!user) return res.status(401).json({ success: false, message: "Unauthorized" }); req.user = user; next();
} } };
const service = require("../src/services/historicalPlantingRecord.service");
const app = express(); app.use(express.json()); app.use("/api/historical-planting-records", require("../src/routes/historicalPlantingRecord.routes"));
let server, base;
test.before(async () => { server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve)); base = `http://127.0.0.1:${server.address().port}/api/historical-planting-records`; });
test.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
const call = (role, path = "", options = {}) => fetch(`${base}${path}`, { ...options, headers: { ...(role ? { Authorization: `Bearer ${role}` } : {}), ...(typeof options.body === "string" ? { "content-type": "application/json" } : {}), ...options.headers } });
const post = (role, body) => call(role, "", { method: "POST", body: JSON.stringify(body) });

memory.records("sites").set("site-1", { siteId: "SITE-2024-001", siteName: "Mangrove Park", barangay: "Zone 1 (Poblacion)", latitude: "12.67", longitude: 123.87, status: "active" });
memory.records("sites").set("site-archived", { siteName: "Old Site", barangay: "Zone 2", latitude: 12.6, longitude: 123.8, status: "archived" });
memory.records("seedlingRequests").set("req-doc", { requestNumber: "REQ-2025-004", status: "Released" });
memory.records("distributions").set("DIST-2025-002", { distributionNumber: "DIST-2025-002" });
const valid = (overrides = {}) => ({
  plantingEventName: "2019 Coastal Cleanup Planting", originalPlantingDate: "2019-06-05", plantingPurpose: "Reforestation / Mangrove / Riverbank / Slope",
  siteId: "site-1", organizer: "Barangay Council", treesPlanted: [{ treeName: "narra", quantity: 30 }, { treeName: "Bakawan", quantity: "20" }],
  sourceOfInformation: "MENRO 2019 accomplishment report", existingReferences: [{ type: "request", reference: "REQ-2025-004" }], remarks: "Encoded from archives", ...overrides,
});
const snapshotOf = name => JSON.stringify([...memory.records(name)]);

test("Admin creates a Recorded historical record with a generated ID and site-derived location", async () => {
  const untouched = ["seedlingRequests", "distributions", "inventory", "plantingReports", "plantingContributions", "events"].map(snapshotOf);
  const response = await post("admin", valid({ barangay: undefined }));
  assert.equal(response.status, 201);
  const { data } = await response.json();
  assert.match(data.historicalRecordId, /^HPR-\d{4}-001$/);
  assert.equal(data.id, data.historicalRecordId);
  assert.equal(data.recordStatus, "Recorded"); assert.equal(data.recordType, "HISTORICAL");
  assert.equal(data.barangay, "Zone 1 (Poblacion)");
  assert.deepEqual(data.coordinates, { latitude: 12.67, longitude: 123.87 });
  assert.deepEqual(data.plantingSite, { id: "site-1", siteId: "SITE-2024-001", siteName: "Mangrove Park" });
  assert.equal(data.totalTreesPlanted, 50);
  assert.deepEqual(data.treesPlanted.map(row => [row.treeName, row.quantity, row.inCatalog]), [["Narra", 30, true], ["Bakawan", 20, false]]);
  assert.deepEqual(data.existingReferences, [{ type: "request", id: "req-doc", number: "REQ-2025-004" }]);
  assert.deepEqual(data.recordedBy, { uid: "verified-admin", name: "MENRO Admin", role: "admin" });
  assert.ok(data.recordedAt); assert.deepEqual(data.supportingDocuments, []); assert.equal(data.affectsInventory, false);
  // No artificial requests, distributions, inventory deductions or planting reports.
  assert.deepEqual(["seedlingRequests", "distributions", "inventory", "plantingReports", "plantingContributions", "events"].map(snapshotOf), untouched);
  const second = await (await post("admin", valid({ plantingEventName: "Second" , existingReferences: [] }))).json();
  assert.match(second.data.historicalRecordId, /^HPR-\d{4}-002$/);
});

test("Staff and Admin can view; only Admin can create", async () => {
  for (const [role, status] of [[null, 401], ["participant", 403], ["staff", 403]]) assert.equal((await post(role, valid())).status, status);
  for (const role of ["staff", "admin"]) {
    const list = await (await call(role)).json();
    assert.ok(list.data.records.length >= 2);
    assert.equal((await call(role, `/${list.data.records[0].id}`)).status, 200);
    assert.equal((await call(role, "/options")).status, 200);
  }
  assert.equal((await call("participant")).status, 403);
  assert.equal((await call("staff", "/HPR-1999-999")).status, 404);
});

test("validation rejects incomplete, inconsistent and spoofed input", async () => {
  const cases = [
    [{ plantingEventName: " " }, "plantingEventName"],
    [{ originalPlantingDate: "2019-02-30" }, "originalPlantingDate"],
    [{ originalPlantingDate: "2999-01-01" }, "originalPlantingDate"],
    [{ plantingPurpose: "Fun" }, "plantingPurpose"],
    [{ plantingPurpose: "Other" }, "plantingPurposeDetail"],
    [{ siteId: "missing-site" }, "siteId"],
    [{ siteId: "site-archived" }, "siteId"],
    [{ treesPlanted: [] }, "treesPlanted"],
    [{ treesPlanted: [{ treeName: "Narra", quantity: 0 }] }, "treesPlanted.0.quantity"],
    [{ treesPlanted: [{ treeName: "Narra", quantity: 1.5 }] }, "treesPlanted.0.quantity"],
    [{ treesPlanted: [{ treeName: "Narra", quantity: 1 }, { treeName: "NARRA", quantity: 2 }] }, "treesPlanted.1.treeName"],
    [{ totalTreesPlanted: 49 }, "totalTreesPlanted"],
    [{ sourceOfInformation: "" }, "sourceOfInformation"],
    [{ existingReferences: [{ type: "distribution", reference: "DIST-0000-404" }] }, "existingReferences.0"],
    [{ barangay: "Spoofed" }, "barangay"],
    [{ recordStatus: "Approved" }, "recordStatus"],
  ];
  for (const [overrides, field] of cases) {
    const response = await post("admin", valid(overrides));
    assert.equal(response.status, 400, field);
    assert.ok((await response.json()).fieldErrors?.[field], field);
  }
});

test("distribution references resolve by document ID; client submission IDs make creation idempotent", async () => {
  const clientSubmissionId = "6c1a7a2e-3f0b-4b7e-9d3f-2b4a5c6d7e8f";
  const body = valid({ existingReferences: [{ type: "distribution", reference: "DIST-2025-002" }], clientSubmissionId });
  const first = await (await post("admin", body)).json();
  const retry = await (await post("admin", body)).json();
  assert.equal(retry.data.historicalRecordId, first.data.historicalRecordId);
  assert.equal((await post("admin", { ...body, remarks: "changed" })).status, 409);
});

test("document upload is Admin-only and fails closed without private storage", async () => {
  const id = [...memory.records("historicalPlantingRecords").keys()][0];
  assert.equal((await call("staff", `/${id}/documents`, { method: "PUT" })).status, 403);
  const form = new FormData(); form.append("documents", new Blob(["%PDF-1.4"], { type: "application/pdf" }), "a.pdf");
  assert.equal((await call("admin", `/${id}/documents`, { method: "PUT", body: form })).status, 503);
  assert.equal((await call("staff", `/${id}/documents/6c1a7a2e-3f0b-4b7e-9d3f-2b4a5c6d7e8f`)).status, 503);
});

test("normalizeHistoricalRecordInput computes the total and blanks purpose detail unless Other", () => {
  const result = service.normalizeHistoricalRecordInput(valid({ plantingPurposeDetail: "ignored" }), { now: new Date("2026-01-01T00:00:00Z") });
  assert.equal(result.totalTreesPlanted, 50); assert.equal(result.plantingPurposeDetail, "");
  const other = service.normalizeHistoricalRecordInput(valid({ plantingPurpose: "Other", plantingPurposeDetail: "Memorial" }));
  assert.equal(other.plantingPurposeDetail, "Memorial");
});
