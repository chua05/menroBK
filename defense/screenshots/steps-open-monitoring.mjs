import path from "node:path"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export default async function (page) {
  const row = page.locator("tr", { hasText: /MON-|Bical Riverside/ }).first();
  await row.scrollIntoViewIfNeeded();
  await row.locator("button").first().click();
  await page.waitForTimeout(6000);
  await page.screenshot({ path: path.join(here, "raw", `${process.env.PFX || "mon"}-top.png`) });
  for (let i = 1; i <= 3; i++) {
    await page.mouse.move(720, 200); await page.mouse.wheel(0, 650); await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(here, "raw", `${process.env.PFX || "mon"}-scroll${i}.png`) });
  }
  console.log("BTN:", (await page.getByRole("button").allInnerTexts()).filter(Boolean).join(" | ").slice(0, 600));
}
