export default async function (page) {
  const n = process.env.REQ_NAME || "Liza";
  const row = page.locator("tr", { hasText: n }).first();
  await row.getByLabel(/View details/).click();
  await page.waitForTimeout(2000);
  const buttons = await page.getByRole("button").allInnerTexts();
  console.log("BUTTONS:", buttons.filter(Boolean).join(" | ").slice(0, 600));
}
