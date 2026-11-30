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
const app = express(); app.use(express.json()); app.use("/api/historical-planting-records", require("../src/routes/historicalPlantingRecord.routes"));
let server, base;
test.before(async () => { server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve)); base = `http://127.0.0.1:${server.address().port}/api/historical-planting-records`; });
test.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
const call = (role, path = "", options = {}) => fetch(`${base}${path}`, { ...options, headers: { ...(role ? { Authorization: `Bearer ${role}` } : {}), ...(typeof options.body === "string" ? { "content-type": "application/json" } : {}) } });
const send = (role, method, path, body) => call(role, path, { method, body: JSON.stringify(body) });

memory.records("sites").set("site-1", { siteId: "SITE-2024-001", siteName: "Mangrove Park", barangay: "Zone 1", latitude: 12.67, longitude: 123.87, status: "active" });
const inv = memory.records("seedlingInventory");
inv.set("a", { species: "Narra", scientificName: "Pterocarpus indicus", sourceType: "Donation", currentQuantity: 40, isDeleted: false });
inv.set("b", { species: "narra ", sourceType: "Purchase", currentQuantity: 0, isDeleted: false });
inv.set("c", { species: "Pili", scientificName: "Canarium ovatum", sourceType: "Donation", currentQuantity: 0, isDeleted: false });
inv.set("d", { species: "Mangga", currentQuantity: 12, isDeleted: true });
inv.set("e", { species: "   ", currentQuantity: 5, isDeleted: false });
inv.set("f", { currentQuantity: 5 });
inv.set("g", { species: "Kamagong", currentQuantity: 3 });
const body = (overrides = {}) => ({ plantingEventName: "Hist", originalPlantingDate: "2019-06-05", plantingPurpose: "Reforestation / Mangrove / Riverbank / Slope",
  siteId: "site-1", organizer: "Council", treesPlanted: [{ treeName: "Narra", quantity: 5 }], sourceOfInformation: "Report", existingReferences: [], previousMonitoringStatus: "NO_RECORDED_MONITORING_DATA", ...overrides });
const names = async role => (await (await call(role, "/options")).json()).data.speciesCatalog.map(row => row.treeName);
const stock = () => JSON.stringify([...inv]);

test("options list inventory species once, include zero stock, exclude deleted/blank/invalid", async () => {
  assert.deepEqual(await names("admin"), ["Kamagong", "Narra", "Pili"]);
  assert.deepEqual(await names("staff"), ["Kamagong", "Narra", "Pili"]);
});

test("unauthorized roles are refused", async () => {
  assert.equal((await call(null, "/options")).status, 401);
  assert.equal((await call("participant", "/options")).status, 403);
  assert.equal((await send("staff", "POST", "", body())).status, 403);
  assert.equal((await send("participant", "POST", "", body())).status, 403);
});

test("create accepts inventory species (incl. zero stock), uses canonical name, never touches inventory", async () => {
  const before = stock();
  const response = await send("admin", "POST", "", body({ treesPlanted: [{ treeName: "narra", quantity: 5 }, { treeName: "Pili", quantity: 7 }] }));
  assert.equal(response.status, 201);
  const { data } = await response.json();
  assert.deepEqual(data.treesPlanted.map(row => [row.treeName, row.quantity]), [["Narra", 5], ["Pili", 7]]);
  assert.equal(stock(), before);
});

test("create rejects species missing from inventory, deleted or blank", async () => {
  for (const name of ["Mangga", "Bakawan", "Acacia"]) {
    const response = await send("admin", "POST", "", body({ plantingEventName: `x${name}`, treesPlanted: [{ treeName: "Narra", quantity: 1 }, { treeName: name, quantity: 2 }] }));
    assert.equal(response.status, 400);
    const json = await response.json();
    assert.ok(json.fieldErrors["treesPlanted.1.treeName"], name);
  }
});

test("duplicate tree entries are still refused", async () => {
  const response = await send("admin", "POST", "", body({ plantingEventName: "dup", treesPlanted: [{ treeName: "Narra", quantity: 1 }, { treeName: "narra", quantity: 2 }] }));
  assert.equal(response.status, 400);
});

test("existing records with a species no longer in inventory still load and stay editable", async () => {
  const created = await (await send("admin", "POST", "", body({ plantingEventName: "Legacy", originalPlantingDate: "2018-01-01" }))).json();
  inv.delete("a"); inv.delete("b");
  assert.equal((await names("admin")).includes("Narra"), false);
  const loaded = await (await call("staff", `/${created.data.id}`)).json();
  assert.equal(loaded.data.treesPlanted[0].treeName, "Narra");
  // Other fields remain editable with the preserved species
  const edit = await send("admin", "PATCH", `/${created.data.id}`, { ...body({ plantingEventName: "Legacy", originalPlantingDate: "2018-01-01", remarks: "note" }), editReason: "Note", expectedVersion: created.data.version });
  assert.equal(edit.status, 200);
  // But switching another record row to a species that is not in inventory is refused
  const bad = await send("admin", "PATCH", `/${created.data.id}`, { ...body({ plantingEventName: "Legacy", originalPlantingDate: "2018-01-01", treesPlanted: [{ treeName: "Narra", quantity: 5 }, { treeName: "Mangga", quantity: 1 }] }), editReason: "Add", expectedVersion: created.data.version + 1 });
  assert.equal(bad.status, 400);
  // A new record cannot use the removed species
  assert.equal((await send("admin", "POST", "", body({ plantingEventName: "Fresh", originalPlantingDate: "2017-01-01" }))).status, 400);
});
