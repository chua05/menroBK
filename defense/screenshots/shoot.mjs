// Usage: node shoot.mjs <role|none> <path> <out.png> [steps.mjs] [--full] [--w=1440] [--h=900]
// role: admin | staff | juan | liza | mark | none. steps.mjs exports default async (page) => {}.
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "..", "..", "..", "menrosystem", "package.json"));
const { chromium } = require("@playwright/test");

const [role, target, out, ...rest] = process.argv.slice(2);
const stepsFile = rest.find((a) => a.endsWith(".mjs"));
const full = rest.includes("--full");
const w = Number((rest.find((a) => a.startsWith("--w=")) || "--w=1440").slice(4));
const h = Number((rest.find((a) => a.startsWith("--h=")) || "--h=900").slice(4));
const FRONT = "http://localhost:5173";
const EMAIL = { admin: "admin.demo@menro.example", staff: "staff.demo@menro.example", juan: "juan.demo@menro.example",
  liza: "liza.demo@menro.example", mark: "mark.demo@menro.example" };

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1.5,
  timezoneId: "Asia/Manila", locale: "en-PH", serviceWorkers: "block",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", geolocation: { latitude: 12.671, longitude: 123.875 }, permissions: ["geolocation"] });
// The OSM tile server is unreachable from this network; serve the same z/x/y tile from MapTiler (OSM data).
const mtKey = (await import("node:fs")).readFileSync(path.join(here, "..", "..", "..", "menrosystem", ".env"), "utf8")
  .match(/VITE_MAPTILER_API_KEY\s*=\s*"?([^"\s]+)/)?.[1];
if (mtKey) {
  await context.addInitScript((key) => {
    const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      get() { return d.get.call(this); },
      set(v) {
        const m = /tile\.openstreetmap\.org\/(\d+)\/(\d+)\/(\d+)\.png/.exec(String(v));
        d.set.call(this, m ? `https://api.maptiler.com/maps/streets-v2/256/${m[1]}/${m[2]}/${m[3]}.png?key=${key}` : v);
      },
    });
  }, mtKey);
}
const page = await context.newPage();
page.on("pageerror", (e) => console.log("pageerror:", e.message.slice(0, 200)));
page.on("requestfailed", (r) => console.log("requestfailed:", r.url().slice(0, 120), r.failure()?.errorText));
page.on("response", async (r) => { if (r.status() >= 400 && r.url().includes("/api/")) console.log("http", r.status(), r.url().slice(0, 140), (await r.text().catch(() => "")).slice(0, 300)); });
try {
  if (role !== "none") {
    await page.goto(`${FRONT}/login`);
    await page.getByLabel("Email Address").fill(EMAIL[role]);
    await page.locator("#login-password").fill("Demo-Only!2026");
    await page.locator(".login-primary-btn").click();
    await page.waitForURL(/\/(participant|staff|admin)\//, { timeout: 30000 });
  }
  await page.goto(FRONT + target);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(2500);
  if (stepsFile) {
    const steps = (await import(pathToFileURL(path.resolve(here, stepsFile)).href)).default;
    await steps(page);
    await page.waitForTimeout(1500);
  }
  await page.screenshot({ path: path.resolve(here, "raw", out), fullPage: full });
  console.log("saved", out, page.url());
} catch (e) {
  console.log("FAILED", out, e.message.slice(0, 400));
  await page.screenshot({ path: path.resolve(here, "raw", "_error.png") }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
