// Emulator-only demo data for the capstone paper screenshots. All people are fictional.
// Run with the backend running in emulator mode:  node defense/screenshots/seedDemo.js
const path = require("node:path");
const fs = require("node:fs/promises");
const sharp = require("sharp");
const { validateIntegrationEnvironment } = require("../../src/config/integrationEnvironment");

const state = validateIntegrationEnvironment();
if (!state.integration) throw new Error("Demo seed refused outside emulator integration mode.");
const { auth, db } = require("../../src/config/firebase");
const { Timestamp } = require("firebase-admin/firestore");
const { parentForEventInTransaction } = require("../../src/services/parentPlantingReport.service");

const API = "http://127.0.0.1:5000/api";
const PASSWORD = "Demo-Only!2026";
const ASSETS = path.join(__dirname, "..", "..", "..", "menrosystem", "src", "assets");
const OUT = path.join(__dirname, "photos");
const USERS = [
  ["demo-admin", "admin.demo@menro.example", "admin", "Carlos M. Mendoza", "MENRO", "MENRO"],
  ["demo-staff", "staff.demo@menro.example", "staff", "Ana L. Reyes", "MENRO", "MENRO"],
  ["demo-juan", "juan.demo@menro.example", "participant", "Juan D. Dela Cruz", "Organization Member", "Bical Green Volunteers"],
  ["demo-liza", "liza.demo@menro.example", "participant", "Liza P. Gomez", "Resident / Individual", ""],
  ["demo-mark", "mark.demo@menro.example", "participant", "Mark R. Villanueva", "Organization Member", "Bulan Youth for Nature"],
];
const SITES = [
  ["demo-site-1", "PS-2026-001", "Bical Riverside Reforestation Site", 12.671, 123.875],
  ["demo-site-2", "PS-2026-002", "Bical Upland Agroforestry Site", 12.6745, 123.8775],
];

function dms(value) {
  const a = Math.abs(value), d = Math.floor(a), mv = (a - d) * 60, m = Math.floor(mv);
  return `${d}/1 ${m}/1 ${Math.round((mv - m) * 600000)}/10000`;
}
async function photo(name, source, crop, lat, lng, capturedAt) {
  const meta = await sharp(source).metadata();
  const w = Math.floor(meta.width * crop[2]), h = Math.floor(w * 0.75);
  const left = Math.floor(meta.width * crop[0]), top = Math.min(Math.floor(meta.height * crop[1]), meta.height - h);
  const buffer = await sharp(source).extract({ left, top, width: w, height: Math.min(h, meta.height - top) })
    .resize(1024, 768, { fit: "cover" }).jpeg({ quality: 88 })
    .withMetadata({ exif: { IFD0: { Make: "Samsung", Model: "Galaxy A15" },
      IFD2: { DateTimeOriginal: capturedAt, DateTimeDigitized: capturedAt },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: dms(lat), GPSLongitudeRef: "E", GPSLongitude: dms(lng) } } })
    .toBuffer();
  await fs.writeFile(path.join(OUT, name), buffer);
  return buffer;
}
async function signIn(email) {
  const r = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(JSON.stringify(b)); return b.idToken;
}
async function call(token, method, url, body, isForm = false) {
  const r = await fetch(API + url, { method, headers: { authorization: `Bearer ${token}`, ...(isForm ? {} : { "content-type": "application/json" }) },
    body: isForm ? body : JSON.stringify(body) });
  const b = await r.json().catch(() => ({}));
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(b)}`);
  return b.data;
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  for (const [uid, email, role, fullName, userType, org] of USERS) {
    await auth.deleteUser(uid).catch(() => {});
    await auth.createUser({ uid, email, password: PASSWORD, emailVerified: true, displayName: fullName });
    await db.collection("users").doc(uid).set({ uid, email, role, fullName, username: uid,
      contactNumber: "0917" + String(Math.abs(uid.length * 1234567)).slice(0, 7), userType, userTypeDetail: org,
      organization: org, affiliationName: org, barangay: "Bical", municipality: "Bulan", province: "Sorsogon",
      profileComplete: true, status: "active", createdAt: new Date("2026-06-15T08:00:00+08:00") });
  }
  for (const [id, siteId, siteName, lat, lng] of SITES) {
    const d = 0.0008;
    await db.collection("sites").doc(id).set({ siteId, siteName, barangay: "Bical", municipality: "Bulan",
      province: "Sorsogon", latitude: lat, longitude: lng, coverageRadiusMeters: 100, coverageRadius: 100,
      polygon: [{ lat: lat - d, lng: lng - d }, { lat: lat + d, lng: lng - d }, { lat: lat + d, lng: lng + d }, { lat: lat - d, lng: lng + d }],
      siteType: "Riverbank / Riparian Zone", areaHectares: 2, maximumCapacity: 2000, currentTreeCount: 0,
      coordinator: "Ana L. Reyes", status: "Active", archived: false, createdAt: new Date("2026-07-01T08:00:00+08:00") });
  }
  const staff = await signIn("staff.demo@menro.example");
  const inventory = {};
  for (const [species, category, qty] of [["Narra", "Native Tree", 450], ["Molave / Jamorawon", "Native Tree", 180],
    ["Kamagong", "Hardwood", 240], ["Langka", "Fruit Tree", 120], ["Pili", "Fruit Tree", 300], ["Mangga", "Fruit Tree", 60]]) {
    const item = await call(staff, "POST", "/inventory", { species, category, initialQuantity: qty, stockStatus: "Available", sourceType: "MENRO Propagation",
      storageLocation: "MENRO Nursery", dateReceived: "2026-09-15", description: `${species} seedlings from the MENRO nursery` });
    inventory[species] = item.id || item.inventoryId;
  }

  // Completed historical plantings (released earlier) for Mark and Juan.
  async function plantedEvent(key, participant, name, date, items, siteIdx) {
    const [siteDoc, , siteName] = SITES[siteIdx];
    const requestId = `demo-request-${key}`, eventId = `demo-event-${key}`;
    const its = items.map(([sp, q]) => ({ inventoryId: inventory[sp], species: sp, requestedQuantity: q, releasedQuantity: q, quantity: q }));
    const total = items.reduce((s, [, q]) => s + q, 0);
    const user = USERS.find((u) => u[0] === participant);
    await db.collection("seedlingRequests").doc(requestId).set({ status: "Released", eventId, participantId: participant,
      participantName: user[3], requestNumber: `REQ-2026-${key === "mark" ? "0007" : "0011"}`, items: its, purpose: "Tree Planting Activity",
      preferredReleaseDate: date, plantingLocation: siteName, createdAt: new Date(`${date}T08:00:00+08:00`) });
    await db.collection("distributions").doc(requestId).set({ status: "Released", requestId, eventId, participantId: participant,
      participantName: user[3], plantingSiteId: siteDoc, items: its, totalQuantityReleased: total,
      distributionNumber: `DIST-2026-${key === "mark" ? "0005" : "0009"}`, releasedAt: new Date(`${date}T07:00:00+08:00`) });
    const event = { name, sourceRequestId: requestId, plantingSiteId: siteDoc, plantingSiteName: siteName, barangay: "Bical",
      date, startTime: "08:00", endTime: "11:00", status: "Completed", recordStatus: "Scheduled",
      allocationReleasedAt: Timestamp.now(), seedlingItems: its.map(({ inventoryId, species, quantity }) => ({ inventoryId, species, quantity })),
      seedlingTotalQuantity: total, organizer: user[5] || user[3], location: siteName };
    await db.collection("events").doc(eventId).set(event);
    await db.runTransaction((t) => parentForEventInTransaction(t, eventId, event, Timestamp.now()));
    return { requestId, eventId, reportId: `event_${eventId}`, siteDoc, siteName, user, event };
  }
  async function submitPlanting(ctx, sp, qty, img) {
    const token = await signIn(ctx.user[1]);
    const form = new FormData();
    Object.entries({ distributionId: ctx.requestId, inventoryId: inventory[sp], siteId: ctx.siteDoc, barangay: "Bical",
      quantityPlanted: String(qty), plantingDate: ctx.event.date, plantingLocation: ctx.siteName, eventId: ctx.eventId,
      eventName: ctx.event.name, submittedByName: ctx.user[3], submittedBySector: ctx.user[4], submittedByContactNumber: "09171234567",
      remarks: `${sp} seedlings planted along the site.` }).forEach(([k, v]) => form.append(k, v));
    form.append("photos", new Blob([img], { type: "image/jpeg" }), `IMG_${sp.slice(0, 4)}.jpg`);
    return call(token, "POST", "/planting-reports", form, true);
  }
  const forest = path.join(ASSETS, "forest.jpg"), about = path.join(ASSETS, "aboutsys.jpg"), header = path.join(ASSETS, "headerimg.jpg");

  const mark = await plantedEvent("mark", "demo-mark", "Bical Riverside Tree Planting", "2026-09-12", [["Narra", 40], ["Kamagong", 20]], 0);
  const m1 = await submitPlanting(mark, "Narra", 40, await photo("mark-narra.jpg", forest, [0.05, 0.2, 0.5], 12.6711, 123.8751, "2026:09:12 08:40:00"));
  const m2 = await submitPlanting(mark, "Kamagong", 20, await photo("mark-kamagong.jpg", forest, [0.45, 0.35, 0.5], 12.6709, 123.8748, "2026:09:12 09:15:00"));
  for (const s of [...(m1.submissions || []), ...(m2.submissions || [])]) {
    await call(staff, "PATCH", `/planting-reports/${s.id}/approve`, { remarks: "Photo and location verified." }).catch((e) => console.log("approve:", e.message));
  }
  await call(await signIn(mark.user[1]), "PATCH", `/planting-reports/${mark.reportId}/finalize`, {}).catch((e) => console.log("finalize:", e.message));

  const juan = await plantedEvent("juan", "demo-juan", "Bical Upland Agroforestry Planting", "2026-11-21", [["Pili", 30], ["Langka", 15]], 1);
  await submitPlanting(juan, "Pili", 30, await photo("juan-pili.jpg", about, [0.1, 0.15, 0.55], 12.6746, 123.8776, "2026:11:21 08:50:00"));
  await submitPlanting(juan, "Langka", 15, await photo("juan-langka.jpg", header, [0.2, 0.1, 0.6], 12.6744, 123.8774, "2026:11:21 09:30:00"));

  // Survival monitoring observation by Mark (pending staff review).
  const mon = new FormData();
  Object.entries({ plantingReportId: mark.reportId, totalMonitored: "60", healthyCount: "52", damagedCount: "5", deadCount: "3",
    maturityStatus: "Seedling", monitoredDate: "2026-11-26", remarks: "Three Narra seedlings died after heavy rain; others healthy." })
    .forEach(([k, v]) => mon.append(k, v));
  mon.append("photo", new Blob([await photo("mark-monitoring.jpg", forest, [0.25, 0.05, 0.55], 12.6710, 123.8750, "2026:11:26 08:20:00")],
    { type: "image/jpeg" }), "IMG_monitoring.jpg");
  await call(await signIn(mark.user[1]), "POST", "/monitoring", mon, true).catch((e) => console.log("monitoring:", e.message));
  console.log("Demo data seeded. Password for all demo accounts:", PASSWORD);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
