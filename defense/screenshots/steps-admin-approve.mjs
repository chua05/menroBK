export default async function (page) {
  const n = process.env.REQ_NAME;
  await page.locator("tr", { hasText: n }).filter({ hasText: /Awaiting Approval/ }).first().getByLabel(/View details/).click();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.waitForTimeout(1500);
  const texts = await page.locator("body").innerText();
  console.log("AFTER:", texts.slice(texts.lastIndexOf("Approve") - 400, texts.lastIndexOf("Approve") + 200).replace(/\s+/g, " "));
  const btns = await page.getByRole("button").allInnerTexts();
  console.log("BUTTONS:", btns.filter((b) => /approve|confirm|yes/i.test(b)).join(" | "));
  const confirm = page.getByRole("button", { name: /Confirm|Yes, Approve|Approve Request/i });
  if (await confirm.count()) { await confirm.last().click(); await page.waitForTimeout(4000); console.log("confirmed"); }
}
