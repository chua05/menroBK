import path from "node:path"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export default async function (page) {
  const row = page.locator("tr", { hasText: process.env.REQ_NAME || "Juan" }).first();
  await row.locator("button").last().click();
  await page.waitForTimeout(8000);
  await page.screenshot({ path: path.join(here, "raw", `${process.env.PFX || "report"}-top.png`) });
  for (let i = 1; i <= 4; i++) {
    await page.mouse.move(720, 160); await page.mouse.wheel(0, 600); await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(here, "raw", `${process.env.PFX || "report"}-scroll${i}.png`) });
  }
  const t = await page.locator("body").innerText();
  console.log("TEXT:", t.replace(/\s+/g, " ").slice(-900));
}
