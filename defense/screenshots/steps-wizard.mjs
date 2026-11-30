// Fills the Request Seedlings wizard. Env: WIZ_GROUP=1 for an organization request, WIZ_SHOT=<prefix> to save step shots.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const backend = createRequire(path.join(here, "..", "..", "package.json"));
const { PDFDocument, StandardFonts } = backend("pdf-lib");

const group = process.env.WIZ_GROUP === "1";
const shot = process.env.WIZ_SHOT;
const species = (process.env.WIZ_SPECIES || "Narra:25").split(",");

async function letter() {
  const pdf = await PDFDocument.create(); const p = pdf.addPage([612, 792]);
  const f = await pdf.embedFont(StandardFonts.TimesRoman);
  ["Bical Green Volunteers", "Barangay Bical, Bulan, Sorsogon", "", "The Municipal Environment and Natural Resources Officer",
    "MENRO Bulan", "", "Dear Sir/Madam:", "", "We respectfully request seedlings for our community tree planting activity",
    "at the Bical Riverside Reforestation Site in December 2026.", "", "Respectfully yours,", "Juan D. Dela Cruz"]
    .forEach((t, i) => p.drawText(t, { x: 72, y: 720 - i * 18, size: 12, font: f }));
  return { name: "request-letter.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) };
}
async function snap(page, name) { if (shot) await page.screenshot({ path: path.join(here, "raw", `${shot}-${name}.png`) }); }

export default async function (page) {
  await page.getByText("Requester Information").waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  await page.getByLabel("Sector *").selectOption({ label: group ? "Civic Organization / NGO" : "Resident / Individual" });
  await page.getByLabel("Province *").selectOption("Sorsogon");
  await page.getByLabel("Municipality / City *").locator('option[value="Bulan"]').waitFor({ state: "attached" });
  await page.getByLabel("Municipality / City *").selectOption("Bulan");
  await page.getByLabel("Barangay *").first().selectOption("Bical");
  await page.getByLabel("Street / Purok / Sitio *").fill("Purok 3");
  await page.waitForTimeout(500);
  await snap(page, "step1");
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("heading", { name: "Request Details", exact: true }).waitFor();
  await page.getByLabel("Purpose of Request *").selectOption("Tree Planting Activity");
  for (let i = 0; i < species.length; i++) {
    const [sp, qty] = species[i].split(":");
    if (i > 0) await page.getByRole("button", { name: /Add (another )?(Seedling|Tree)/i }).click();
    const row = page.locator(".sr-tree-row").nth(i);
    const value = await row.locator("select").evaluate((s, name) =>
      [...s.options].find((o) => o.textContent.includes(name))?.value, sp);
    await row.locator("select").selectOption(value);
    await row.locator('input[type="number"]').fill(qty);
  }
  await page.getByLabel("Preferred Release Date *").fill(process.env.WIZ_RELEASE || "2026-12-07");
  await snap(page, "step2");
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("heading", { name: "Planting Information", exact: true }).waitFor();
  await page.getByLabel("Barangay *").last().selectOption("Bical");
  await page.locator("select").filter({ has: page.locator('option[value="demo-site-1"]') }).selectOption("demo-site-1");
  await page.getByLabel("Planting Area *").selectOption("1 hectare");
  await page.getByLabel("Pick-up").check();
  if (group) await page.getByLabel("Event Name *").fill("Bical Riverside Community Tree Planting");
  await page.getByLabel(group ? "Proposed Event Date *" : "Planned Planting Date *").fill(process.env.WIZ_PLANT || "2026-12-09");
  await page.getByLabel(group ? "Start Time *" : "Planned Start Time *").fill("08:00");
  if (group) await page.getByLabel("End Time *").fill("11:00");
  await page.getByLabel(group ? "Expected Participants *" : "Planned Number of Planters *").fill(group ? "25" : "2");
  await page.getByLabel("Who will be responsible for caring for the planted seedlings? *").fill(group ? "Bical Green Volunteers" : "Liza P. Gomez and family");
  await page.getByLabel("How often do you plan to check the planted seedlings? *").selectOption("Weekly");
  await page.getByLabel("How will you care for and maintain the seedlings after planting? *")
    .fill("Water the seedlings weekly, clear weeds, and replace any seedlings that die.");
  await snap(page, "step3");
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("heading", { name: "Review Your Request", exact: true }).waitFor();
  if (group) await page.locator('input[type="file"][accept*=".docx"]').setInputFiles(await letter());
  await page.getByLabel("Identification Type *").selectOption("national_id");
  await page.getByLabel("ID Number *").fill(group ? "1234-5678-9012-3456" : "6543-2109-8765-4321");
  await page.getByLabel(/I confirm that the information/).check();
  await page.waitForTimeout(500);
  await snap(page, "step4");
  await page.getByRole("button", { name: "Submit Request" }).click();
  await page.waitForURL(/\/participant\/my-requests/, { timeout: 30000 });
  await page.waitForTimeout(2500);
}
