export default async function (page) {
  const row = page.locator("tr", { hasText: "Juan" }).first();
  await row.locator("button").last().click();
  await page.waitForTimeout(5000);
  for (let k = 0; k < 2; k++) {
    const btn = page.getByRole("button", { name: "Review", exact: true }).first();
    if (!(await btn.count())) break;
    await btn.scrollIntoViewIfNeeded(); await btn.click(); await page.waitForTimeout(1500);
    const all = await page.getByRole("button").allInnerTexts();
    console.log("BTN:", all.filter((b) => /accept|confirm|approve|submit/i.test(b)).join(" | "));
    const ok = page.getByRole("button", { name: /Accept|Confirm|Approve/i }).last();
    await ok.click(); await page.waitForTimeout(4000);
  }
}
