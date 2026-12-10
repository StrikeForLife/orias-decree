/** Drive the in-page prayer cards; never accept a browser confirmation dialog. */
export async function startPrayer(page, beliefId, waitForSave = true) {
  await page.click('#pray');
  const card =
    beliefId === undefined
      ? page.locator('[data-prayer-belief]').first()
      : page.locator(`[data-prayer-belief="${beliefId}"]`);
  await card.click();
  await confirmPrayer(page);
  if (waitForSave) await page.waitForSelector('#prayerDone:not([hidden])');
}
export async function confirmPrayer(page) {
  await page.locator('#prayerConfirmed').check();
  await page.click('#confirmPrayer');
}
export async function finishPrayer(page, total = 9) {
  await page.waitForSelector('#prayerDone:not([hidden])');
  await page.click('#prayerDone');
  await page.locator('[data-ritual-result] [name=total]').fill(String(total));
  await page.getByRole('button', { name: '確認結果', exact: true }).click();
  await page.locator('#prayerClose').click();
}
