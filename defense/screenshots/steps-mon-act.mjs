import path from "node:path"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export default async function (page) {
  const row = page.locator("tr", { hasText: /MON-/ }).first();
  await row.locator("button").first().click();
  await page.waitForTimeout(5000);
  for (let i = 0; i < 6; i++) { await page.mouse.move(1200, 500); await page.mouse.wheel(0, 700); await page.waitForTimeout(700); }
  await page.screenshot({ path: path.join(here, "raw", `${process.env.PFX}-bottom.png`) });
  const btns = (await page.getByRole("button").allInnerTexts()).filter(Boolean);
  console.log("BTN:", btns.join(" | ").slice(0, 500));
  const act = process.env.ACT;
  if (act) {
    await page.getByRole("button", { name: new RegExp(act, "i") }).first().click(); await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(here, "raw", `${process.env.PFX}-dialog.png`) });
    const b2 = (await page.getByRole("button").allInnerTexts()).filter(Boolean);
    console.log("BTN2:", b2.join(" | ").slice(-300));
    const remarks = page.locator("textarea").last();
    if (await remarks.count()) await remarks.fill(process.env.REMARKS || "Counts and photo verified against the site.");
    await page.getByRole("button", { name: new RegExp(process.env.CONFIRM || "Confirm", "i") }).last().click();
    await page.waitForTimeout(4000);
  }
}
