const sharp = require("sharp"); const path = require("path"); const fs = require("fs");
const OUT = path.join(__dirname, "..", "paper", "figures", "screens"); fs.mkdirSync(OUT, { recursive: true });
const MAP = {
  "landing-login": ["landing", "login"], "register-verify": ["register", "complete-profile"],
  "notifications-profile": ["juan-notifications", "juan-profile"],
  "participant-request-wizard": ["juan-wizard-step2", "juan-wizard-step4"],
  "participant-my-requests": ["juan-myrequests", "juan-request-detail"],
  "participant-event-calendar": ["juan-calendar", "guest-join"],
  "participant-planting-report": ["juan-submit-report", "juan-reports"],
  "participant-monitoring": ["mark-monitoring", "mark-monitor-form"],
  "staff-inventory": ["staff-inventory"], "staff-requests": ["staff-requests", "staff-review-dialog"],
  "staff-sites-events": ["staff-sites", "staff-add-site"],
  "staff-planting-review": ["staff-planting-review", "staff-planting-review-details"],
  "staff-monitoring-review": ["staff-monitoring-review"],
  "admin-dashboard": ["admin-dashboard", "admin-analytics"], "admin-approval": ["admin-approval"],
  "admin-map-reports": ["admin-map", "staff-reports"], "admin-users": ["admin-users"],
};
(async () => {
  for (const [name, parts] of Object.entries(MAP)) {
    const H = 1350, gap = 24, border = 2;
    const imgs = await Promise.all(parts.map(async (p) => {
      const buf = await sharp(path.join(__dirname, "raw", p + ".png")).resize({ height: H }).extend({ top: border, bottom: border, left: border, right: border, background: "#9ca3af" }).png().toBuffer();
      return { buf, w: (await sharp(buf).metadata()).width };
    }));
    const W = imgs.reduce((s, i) => s + i.w, 0) + gap * (imgs.length - 1);
    let x = 0; const comp = imgs.map((i) => { const c = { input: i.buf, left: x, top: 0 }; x += i.w + gap; return c; });
    const flat = await sharp({ create: { width: W, height: H + 2 * border, channels: 3, background: "#ffffff" } }).composite(comp).png().toBuffer();
    await sharp(flat).resize({ width: Math.min(W, 3200) }).jpeg({ quality: 88 }).toFile(path.join(OUT, name + ".jpg"));
    console.log(name, parts.length);
  }
})();
