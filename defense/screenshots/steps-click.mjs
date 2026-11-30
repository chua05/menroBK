export default async function (page) {
  for (const name of (process.env.CLICK || "").split("||").filter(Boolean)) {
    const loc = name.startsWith("label:") ? page.getByLabel(new RegExp(name.slice(6), "i")).first()
      : name.startsWith("css:") ? page.locator(name.slice(4)).first()
      : page.getByRole("button", { name: new RegExp(name, "i") }).first();
    await loc.click(); await page.waitForTimeout(Number(process.env.WAIT || 2500));
  }
}
