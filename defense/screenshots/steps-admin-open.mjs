import path from "node:path"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export default async function (page) {
  const n = process.env.REQ_NAME;
  await page.locator("tr", { hasText: n }).filter({ hasText: /Review|Approval|Reviewed/ }).first().getByLabel(/View details/).click();
  await page.waitForTimeout(2000);
  console.log("BUTTONS:", (await page.getByRole("dialog").last().getByRole("button").allInnerTexts()).join(" | "));
  const reveal = page.getByRole("button", { name: /View ID|Show ID|Reveal|View Identification/i });
  if (await reveal.count()) { await reveal.first().click(); await page.waitForTimeout(1500); }
  if (process.env.SHOT) await page.screenshot({ path: path.join(here, "raw", process.env.SHOT) });
  if (process.env.APPROVE === "1") {
    await page.getByRole("dialog").last().getByRole("button", { name: /^Approve/ }).click();
    await page.waitForTimeout(1500);
    const d = page.getByRole("dialog").last();
    console.log("CONFIRM:", (await d.innerText()).replace(/\s+/g, " ").slice(0, 400));
    console.log("CBUTTONS:", (await d.getByRole("button").allInnerTexts()).join(" | "));
  }
}
