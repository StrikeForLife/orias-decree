import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { addBeliefEvidence } from './fixtures/belief-evidence.mjs';
import { gameplayPreview } from './fixtures/gameplay-preview.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const fixture = await gameplayPreview();
addBeliefEvidence(fixture.db.raw);
const output = new URL('../../.runtime/character-beliefs/', import.meta.url);
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const errors = [];
async function open(actor, viewport) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(fixture.origin + '/__qa/actor/' + actor);
  await page.locator('#refreshLive').waitFor();
  return page;
}
try {
  const owner = await open('owner', { width: 412, height: 900 });
  await owner.locator('#editLoadout').click();
  const applications = owner.locator('[data-player-beliefs]');
  await applications.locator('summary').click();
  await applications.getByText('霧行、岸語', { exact: true }).waitFor();
  assert.equal(await owner.locator('[data-loadout-belief="other-faith"]').count(), 0);
  assert(
    await owner.locator('#manageDialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  await applications.screenshot({
    path: fileURLToPath(new URL('player-application.png', output)),
    animations: 'disabled',
  });
  await applications.getByRole('button', { name: '提出申請' }).click();
  await applications.getByText('智慧 · 待 DM 審核', { exact: true }).waitFor();

  const dm = await open('dm', { width: 1440, height: 1000 });
  await dm.locator('#adminPanel').click();
  const review = dm.locator('[data-dm-beliefs]');
  await review.locator('summary').click();
  await review.getByText('智慧 · 待 DM 審核', { exact: true }).waitFor();
  await review.screenshot({
    path: fileURLToPath(new URL('dm-review.png', output)),
    animations: 'disabled',
  });
  await review.getByRole('button', { name: '核准', exact: true }).click();
  await review.getByText('信念已核准。', { exact: true }).waitFor();
  await owner.reload();
  await owner.locator('#editLoadout').click();
  const gained = owner.locator('[data-loadout-belief="other-faith"]');
  assert.equal(await gained.getAttribute('aria-pressed'), 'true');
  await gained.click();
  await owner.locator('#saveLoadout').click();
  await owner.locator('#manageDialog').waitFor({ state: 'hidden' });
  assert.equal(await owner.evaluate(() => window.ORIA.state.characters.hero.will), 2);
  assert.deepEqual(errors, []);
  console.log('Belief browser QA passed: mobile application, DM approval, and owner renunciation.');
} finally {
  await browser.close();
  await fixture.close();
}
