import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gameplayPreview } from './fixtures/gameplay-preview.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const fixture = await gameplayPreview({ extraChoices: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const output = new URL('../../.runtime/management-ui/', import.meta.url);
await fs.mkdir(output, { recursive: true });
const errors = [];
async function open(role, viewport) {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(7000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(fixture.origin + '/__qa/actor/' + role);
  return page;
}
try {
  const owner = await open('owner', { width: 1440, height: 1000 });
  const consoleDialog = owner.locator('#ownerConsole');
  const catalog = (kind) => consoleDialog.locator('[data-owner-kind="' + kind + '"]').click();
  const record = (id) => consoleDialog.locator('[data-owner-record="' + id + '"]').click();
  const ownerSearch = consoleDialog.locator('#ownerSearch');
  const description = consoleDialog.locator('[data-owner-field="Spell Desc"]');
  await owner.locator('#ownerConsoleButton').click();
  await record('core');
  await description.fill('保留的核心法術草稿');
  await record('option');
  await description.fill('另一筆草稿');
  await ownerSearch.fill('核心法術草稿');
  assert.deepEqual(
    await consoleDialog
      .locator('[data-owner-record]')
      .evaluateAll((items) => items.map((item) => item.dataset.ownerRecord)),
    ['core'],
  );
  await ownerSearch.clear();
  await consoleDialog.locator('#ownerCatalogStatus').selectOption('draft');
  await consoleDialog.locator('#ownerCatalogOrder').selectOption('asc');
  const firstOrder = await consoleDialog
    .locator('[data-owner-record]')
    .evaluateAll((items) => items.map((item) => item.dataset.ownerRecord));
  assert.equal(firstOrder.length, 2);
  await consoleDialog.locator('#ownerCatalogOrder').selectOption('desc');
  assert.deepEqual(
    await consoleDialog
      .locator('[data-owner-record]')
      .evaluateAll((items) => items.map((item) => item.dataset.ownerRecord)),
    firstOrder.toReversed(),
  );
  await catalog('school');
  await catalog('spell');
  assert.equal(await consoleDialog.locator('#ownerCatalogOrder').inputValue(), 'desc');
  await owner.keyboard.press('Escape');
  await owner.locator('#ownerConsoleButton').click();
  await record('core');
  assert.equal(await description.inputValue(), '保留的核心法術草稿');
  await consoleDialog.screenshot({
    path: fileURLToPath(new URL('owner-catalog.png', output)),
    animations: 'disabled',
  });
  await consoleDialog.getByRole('button', { name: '儲存變更' }).click();
  await consoleDialog.getByText('內容已儲存；玩家重新整理後即可看到。').waitFor();
  assert.equal(
    fixture.db.raw
      .prepare(
        "SELECT json_extract(payload,'$.\"Spell Desc\"') AS description FROM definitions WHERE id='core'",
      )
      .get().description,
    '保留的核心法術草稿',
  );
  await record('option');
  assert.equal(await description.inputValue(), '另一筆草稿');
  fixture.db.raw.exec(
    "UPDATE definitions SET version=version+1, payload=json_set(payload,'$.\"Spell Desc\"','其他管理者已更新') WHERE id='option'",
  );
  await consoleDialog.getByRole('button', { name: '儲存變更' }).click();
  await consoleDialog.getByText(/伺服器已有新版本/).waitFor();
  assert.equal(await description.inputValue(), '另一筆草稿');
  assert(await consoleDialog.getByRole('button', { name: '儲存變更' }).isDisabled());

  await consoleDialog.locator('[data-owner-tab="campaigns"]').click();
  await consoleDialog.locator('[data-owner-campaign="active"]').click();
  await consoleDialog.locator('#ownerCampaignIntro').fill('航路草稿');
  await consoleDialog.locator('[data-owner-tab="members"]').click();
  await consoleDialog.locator('#ownerMemberRoleFilter').selectOption('dm');
  assert.equal(await consoleDialog.locator('.owner-member').count(), 1);
  await consoleDialog.locator('[data-owner-role]').selectOption('player');
  await consoleDialog.locator('#ownerMemberRoleFilter').selectOption('draft');
  await consoleDialog.locator('#ownerMemberSearch').fill('找不到');
  assert.equal(await consoleDialog.locator('.owner-member').count(), 0);
  await consoleDialog.locator('[data-owner-tab="campaigns"]').click();
  assert.equal(await consoleDialog.locator('#ownerCampaignIntro').inputValue(), '航路草稿');
  await consoleDialog.getByRole('button', { name: '儲存戰役' }).click();
  await consoleDialog.getByText('戰役已儲存。').waitFor();
  await consoleDialog.locator('[data-owner-tab="members"]').click();
  await consoleDialog.locator('#ownerMemberSearch').clear();
  assert.equal(await consoleDialog.locator('[data-owner-role]').inputValue(), 'player');
  await consoleDialog.locator('[data-member-discard]').click();
  assert.equal(await consoleDialog.locator('.owner-member').count(), 0);

  const dm = await open('dm', { width: 1440, height: 1000 });
  await dm.locator('#adminPanel').click();
  const admin = dm.locator('#manageDialog');
  const member = (id) => admin.locator('[data-dm-member="' + id + '"]');
  const settings = admin.locator('[data-extra-growth]');
  await admin.locator('#dmMemberFilter').selectOption('urgent');
  assert.equal(await admin.locator('[data-dm-member]').count(), 1);
  await admin.locator('#dmMemberFilter').selectOption('');
  await admin.locator('#dmMemberOrder').selectOption('level');
  await member('hero').click();
  await settings.fill('3');
  await admin.locator('[data-exhaustion]').fill('2');
  await member('otherhero').click();
  assert.notEqual(await settings.inputValue(), '3');
  await admin.locator('#dmMemberFilter').selectOption('draft');
  await member('hero').waitFor();
  assert.equal(await admin.locator('[data-dm-member]').count(), 1);
  await dm.keyboard.press('Escape');
  await dm.locator('#adminPanel').click();
  assert.equal(await admin.locator('#dmMemberFilter').inputValue(), 'draft');
  assert.equal(await settings.inputValue(), '3');
  assert.equal(await admin.locator('[data-exhaustion]').inputValue(), '2');
  await admin.screenshot({
    path: fileURLToPath(new URL('dm-roster.png', output)),
    animations: 'disabled',
  });
  await admin.locator('#dmSaveResources').click();
  await admin.getByText('角色資源已儲存').waitFor();
  assert.equal(await settings.inputValue(), '3');
  await admin.locator('#dmSaveSettings').click();
  await admin.getByText('角色設定已儲存。').waitFor();
  assert.equal(await admin.locator('[data-dm-member]').count(), 0);
  await admin.locator('#dmMemberFilter').selectOption('');
  await member('hero').click();
  await admin.locator('[data-exhaustion]').fill('3');
  fixture.db.raw.exec("UPDATE characters SET version=version+1 WHERE id='hero'");
  await admin.locator('#dmSaveResources').click();
  await admin.getByText(/伺服器已有新版本/).waitFor();
  assert.equal(await admin.locator('[data-exhaustion]').inputValue(), '3');
  assert(await admin.locator('#dmSaveResources').isDisabled());
  dm.once('dialog', (confirm) => confirm.accept());
  await admin.locator('[data-dm-discard="resource"]').click();
  assert.equal(await admin.locator('[data-exhaustion]').inputValue(), '2');
  await admin.locator('#dmMemberSearch').fill('遠行');
  assert.equal(await member('otherhero').count(), 1);
  assert.equal(await member('hero').count(), 0);

  const phone = await open('dm', { width: 412, height: 860 });
  await phone.locator('#adminPanel').click();
  const mobile = phone.locator('#manageDialog');
  assert(await mobile.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await mobile
    .locator('.dm-roster-tools')
    .screenshot({ path: fileURLToPath(new URL('dm-mobile.png', output)), animations: 'disabled' });
  const phoneOwner = await open('owner', { width: 412, height: 860 });
  await phoneOwner.locator('#ownerConsoleButton').click();
  const mobileConsole = phoneOwner.locator('#ownerConsole');
  await mobileConsole.locator('#ownerCatalogOrder').selectOption('asc');
  assert(await mobileConsole.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  assert.deepEqual(errors, []);
  console.log(
    'Management UI QA passed: filters, sorting, scoped drafts, saves, stale versions and mobile.',
  );
} finally {
  await browser.close();
  await fixture.close();
}
