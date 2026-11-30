const fs = require("node:fs/promises"); const path = require("node:path");
(async () => {
  const r = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "mark.demo@menro.example", password: "Demo-Only!2026", returnSecureToken: true }) });
  const token = (await r.json()).idToken;
  const mon = new FormData();
  Object.entries({ plantingReportId: "event_demo-event-mark", totalMonitored: "60", healthyCount: "52", damagedCount: "5", deadCount: "3",
    maturityStatus: "Immature", monitoredDate: "2026-11-26", remarks: "Three Narra seedlings died after heavy rain; the rest are growing well." })
    .forEach(([k, v]) => mon.append(k, v));
  mon.append("photo", new Blob([await fs.readFile(path.join(__dirname, "photos", "mark-monitoring.jpg"))], { type: "image/jpeg" }), "IMG_monitoring.jpg");
  const res = await fetch("http://127.0.0.1:5000/api/monitoring", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: mon });
  console.log(res.status, JSON.stringify(await res.json()).slice(0, 300));
})();
