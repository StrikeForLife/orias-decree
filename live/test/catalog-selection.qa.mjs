import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gameplayPreview } from './fixtures/gameplay-preview.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const fixture = await gameplayPreview({ extraChoices: true });
const output = new URL('../../.runtime/catalog-selection/', import.meta.url);
await fs.mkdir(output, { recursive: true });
fixture.db.raw.exec(`
  INSERT INTO catalog_selection_flags VALUES('school','tide',0);
  UPDATE characters SET edit_class=1,edit_spells=1 WHERE id='hero';
`);
fixture.db.raw.prepare("INSERT INTO ruleset_releases VALUES('1.1',?)").run('a'.repeat(64));
fixture.db.raw.prepare("INSERT INTO ruleset_content VALUES('1.1','belief','fb43faea',?)").run(
  JSON.stringify({
    name_zh: '旅途之風',
    name_en: 'Wind of the Road',
    title_zh: '無拘之翼',
    title_en: 'The Unbound Wing',
  }),
);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(fixture.origin + '/__qa/actor/owner');
  const console = page.locator('#ownerConsole');
  const open = () => page.locator('#ownerConsoleButton').click();
  const close = () => page.keyboard.press('Escape');
  await open();
  await console.locator('[data-owner-kind="class"]').click();
  await console.locator('[data-owner-record="ranger"]').click();
  await console.getByRole('button', { name: '停用新選與新習得' }).click();
  await console.getByText('已停用新選與新習得。').waitFor();
  await console.locator('[data-owner-kind="school"]').click();
  await console
    .locator('[data-owner-record="wind"]')
    .getByText('自身已開放 · 所屬職業未開放')
    .waitFor();
  await console
    .locator('[data-owner-record="tide"]')
    .getByText('已停用', { exact: true })
    .waitFor();
  await console.locator('[data-owner-record="wind"]').click();
  await console.locator('.owner-availability').screenshot({
    path: fileURLToPath(new URL('inherited-state.png', output)),
    animations: 'disabled',
  });
  await close();

  await page.locator('#newCharacter').click();
  assert.equal(await page.locator('#createClass .choice-input[value="ranger"]').count(), 0);
  await close();
  await page.locator('#reselectCharacter').click();
  await page.locator('#reSchool').getByText('保留既有資格 · 暫停新習得', { exact: true }).waitFor();
  assert.equal(await page.locator('#reSpells [data-pick="option"]').count(), 0);
  assert.equal(await page.locator('#reSpells [data-pick="core"]').count(), 1);
  await close();

  await open();
  await console.locator('[data-owner-kind="class"]').click();
  await console.locator('[data-owner-record="ranger"]').click();
  await console.getByRole('button', { name: '重新開放', exact: true }).click();
  await console.getByText('已更新此條目的開放狀態。').waitFor();
  await close();
  await page.setViewportSize({ width: 412, height: 900 });
  await page.locator('#newCharacter').click();
  await page.locator('#createClass .choice-input[value="ranger"]').check();
  assert.equal(await page.locator('#createSchool .choice-input[value="wind"]').count(), 1);
  assert.equal(await page.locator('#createSchool .choice-input[value="tide"]').count(), 0);
  assert.equal(
    await page.evaluate(
      () =>
        document.querySelector('#manageDialog').scrollWidth <=
        document.querySelector('#manageDialog').clientWidth + 1,
    ),
    true,
  );
  await close();
  await open();
  await console.locator('[data-owner-kind="beliefs"]').click();
  await console.locator('[data-owner-record="fb43faea"]').click();
  const source = console.locator('.owner-belief-source');
  await source.getByText('The Unbound Wing', { exact: true }).waitFor();
  await source.screenshot({
    path: fileURLToPath(new URL('belief-label-review.png', output)),
    animations: 'disabled',
  });
  await source.getByRole('button', { name: '帶入 v1.1 名稱與尊稱' }).click();
  assert.equal(
    await console.getByLabel('英文名稱', { exact: true }).inputValue(),
    'Wind of the Road',
  );
  assert.equal(
    await page.evaluate(
      () => window.ORIA.data.beliefs.find((item) => item.system_id === 'fb43faea').Name,
    ),
    '自由',
  );
  await console.getByRole('button', { name: '儲存變更' }).click();
  await console.getByText('內容已儲存；玩家重新整理後即可看到。').waitFor();
  await close();
  await page.locator('[data-page="典籍"]').click();
  await page.getByRole('tab', { name: '信仰', exact: true }).click();
  await page.locator('.belief-monument[data-belief="fb43faea"]').click();
  await page.locator('.divine-heading').getByText('Wind of the Road', { exact: true }).waitFor();
  assert.equal(await page.locator('.divine-title [lang="en"]').textContent(), 'The Unbound Wing');
  assert.deepEqual(errors, []);
  globalThis.console.log(
    'Catalog selection browser QA passed: inherited state, creation, retained reselect and narrow layout.',
  );
} finally {
  await browser.close();
  await fixture.close();
}
