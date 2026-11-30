import path from "node:path"; import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
export default async function (page) {
  const n = process.env.REQ_NAME;
  await page.locator("tr", { hasText: n }).filter({ hasText: /Pending Review|Under Review/ }).first().getByLabel(/View details/).click();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.waitForTimeout(1500);
  if (process.env.SHOT) await page.screenshot({ path: path.join(here, "raw", process.env.SHOT) });
  const dialog = page.getByRole("dialog").last();
  console.log("DIALOG:", (await dialog.innerText()).replace(/\s+/g, " ").slice(0, 700));
  console.log("BUTTONS:", (await dialog.getByRole("button").allInnerTexts()).join(" | "));
}
