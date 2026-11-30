import review from "./steps-review.mjs";
export default async function (page) {
  await review(page);
  await page.getByRole("dialog").last().getByRole("button", { name: "Complete Review" }).click();
  await page.waitForTimeout(3000);
}
