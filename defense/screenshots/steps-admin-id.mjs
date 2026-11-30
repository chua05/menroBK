export default async function (page) {
  await page.locator("tr", { hasText: "Liza" }).filter({ hasText: /Awaiting Approval/ }).first().getByLabel(/View details/).click();
  await page.waitForTimeout(1500);
  const show = page.getByRole("button", { name: /Show Full ID Number/ });
  await show.click(); await page.waitForTimeout(1500);
  await page.getByText("Identification Information").scrollIntoViewIfNeeded();
  await page.getByText("Identification Information").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(800);
}
