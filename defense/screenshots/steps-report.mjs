export default async function (page) {
  await page.getByText("Seedling Distribution Report").first().click();
  const dates = page.locator('input[type="date"]');
  await dates.nth(0).fill("2026-06-01"); await dates.nth(1).fill("2026-11-30");
  await page.getByRole("button", { name: /Generate Report/ }).click();
  await page.waitForTimeout(6000);
  await page.getByText("Generated Reports").first().scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 250); await page.waitForTimeout(1500);
}
