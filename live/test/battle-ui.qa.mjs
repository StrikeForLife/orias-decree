/** Optional Chromium smoke test with two synthetic browser sessions and the real Worker. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gameplayPreview } from './fixtures/gameplay-preview.mjs';
import { addBattleActions } from './fixtures/battle-actions.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const fixture = await gameplayPreview();
const output = new URL('../../.runtime/battle-ui/', import.meta.url);
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const errors = [];

async function open(actor, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(fixture.origin + '/__qa/actor/' + actor);
  await page.locator('#refreshLive').waitFor();
  return page;
}

const capture = (page, name) =>
  page.screenshot({ path: fileURLToPath(new URL(name + '.png', output)), animations: 'disabled' });
const battleTab = (page) => page.getByRole('button', { name: '戰鬥追蹤器', exact: true });
try {
  addBattleActions(fixture.db.raw);
  fixture.db.raw.exec("UPDATE characters SET sheet=json_set(sheet,'$.Level',8) WHERE id='hero'");
  fixture.db.raw.exec("UPDATE characters SET state=json_set(state,'$.hp',0) WHERE id='hero'");
  const player = await open('owner');
  const card = player.locator('.death-chamber');
  await card.scrollIntoViewIfNeeded();
  assert.equal(await card.getByRole('heading', { name: '死亡豁免' }).count(), 1);
  const treatment = await player.evaluate(() => {
    const life = getComputedStyle(document.querySelector('.vitality-chamber'));
    const death = getComputedStyle(document.querySelector('.death-chamber'));
    return [life.borderTopLeftRadius, death.borderTopLeftRadius, life.paddingTop, death.paddingTop];
  });
  assert.equal(treatment[0], treatment[1]);
  assert.equal(treatment[2], treatment[3]);
  assert.equal(await card.locator('.death-success b').count(), 1);
  assert.equal(await card.locator('.death-failure b').count(), 1);
  await player.locator('#status').screenshot({
    path: fileURLToPath(new URL('death-card.png', output)),
    animations: 'disabled',
  });
  await player.locator('#stabilize').click();
  await player.waitForFunction(() => window.ORIA.state.characters.hero.hp === 2);

  const dm = await open('dm');
  await battleTab(dm).click();
  await dm.locator('#battleStart [name=dc]').fill('12');
  await dm.getByRole('button', { name: '開始戰鬥', exact: true }).click();
  await dm.locator('.battle-summary h3').filter({ hasText: '先攻核對' }).waitFor();
  await battleTab(player).click();
  await player.locator('.battle-summary h3').filter({ hasText: '先攻核對' }).waitFor();
  assert.equal(await player.locator('#battleAdvance').count(), 0);
  await dm.locator('[data-battle-member="hero"] [name=total]').fill('12');
  await dm.locator('[data-battle-member="otherhero"] [name=total]').fill('8');
  await dm.getByRole('button', { name: '儲存先攻', exact: true }).click();
  await dm.waitForFunction(
    () => document.querySelector('.battle-notice')?.textContent === '戰況已更新。',
  );
  await dm.locator('#battleAdvance').click();
  await dm.locator('.battle-summary h3').filter({ hasText: '己方階段' }).waitFor();
  await player.bringToFront();
  await player
    .locator('.battle-summary h3')
    .filter({ hasText: '己方階段' })
    .waitFor({ timeout: 8000 });
  assert.equal(
    await player.locator('[data-battle-member="hero"] .battle-resources dd').first().innerText(),
    '2',
  );
  assert.equal(
    await player
      .locator('[data-battle-member="otherhero"] .battle-resources dd')
      .first()
      .innerText(),
    '0',
  );
  const mine = player.locator('[data-battle-member="hero"]');
  const companion = player.locator('[data-battle-member="otherhero"]');
  assert.equal(await companion.locator('[data-battle-shortcut]').count(), 0);
  const secondTab = await player.context().newPage();
  await secondTab.goto(fixture.origin + '/#battle');
  await secondTab.locator('.battle-summary h3').filter({ hasText: '己方階段' }).waitFor();
  const attempts = [];
  await player.route('**/api/battle', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON().operationId);
    if (attempts.length !== 1) return route.continue();
    // Commit the first request, then lose the response before the browser sees it.
    const committed = await route.fetch();
    assert.equal(committed.status(), 200);
    await route.abort('connectionreset');
  });
  await player.bringToFront();
  await mine.locator('[data-battle-shortcut] select').selectOption('attack');
  const recordAction = mine.getByRole('button', { name: '記錄行動' });
  const failedResponse = player.waitForEvent('requestfailed', {
    predicate: (req) => req.url().endsWith('/api/battle') && req.method() === 'POST',
  });
  await recordAction.click();
  await failedResponse;
  await secondTab.bringToFront();
  await secondTab.locator('#battleRefresh').click();
  await secondTab.waitForFunction(
    () =>
      document.querySelector('[data-battle-member="hero"] .battle-resources dd')?.textContent ===
      '1',
  );
  await secondTab.close();
  await player.bringToFront();
  await mine.locator('[data-battle-shortcut] select').selectOption('attack');
  const replay = player.waitForResponse(
    (response) => response.url().endsWith('/api/battle') && response.request().method() === 'POST',
  );
  await recordAction.click();
  assert.equal((await replay).status(), 200);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.equal(
    fixture.db.raw
      .prepare('SELECT COUNT(*) AS count FROM battle_events WHERE operation_id=?')
      .get(attempts[0]).count,
    1,
  );
  await player.unroute('**/api/battle');
  await player.waitForFunction(
    () =>
      document.querySelector('[data-battle-member="hero"] .battle-resources dd')?.textContent ===
      '1',
  );
  await mine.getByText('資源明細與個別調整', { exact: true }).click();
  await mine.locator('[name=resource]').selectOption('cast');
  await mine.locator('[name=mode]').selectOption('grant');
  await mine.getByRole('button', { name: '記錄調整' }).click();
  await player.waitForFunction(
    () =>
      document.querySelectorAll('[data-battle-member="hero"] .battle-resources dd')[4]
        ?.textContent === '2',
  );
  assert.equal(await companion.locator('[data-battle-named]').count(), 0);
  await mine.getByText('具名行動', { exact: true }).click();
  const named = mine.locator('[data-battle-named]');
  await named.locator('select').selectOption({ label: '測試奧義 · 啟動奧義' });
  await named.getByText('長休剩餘 1／1', { exact: false }).waitFor();
  await named.locator('input[type=checkbox]').check();
  await named.getByRole('button', { name: '記錄具名行動' }).click();
  await named.getByText('長休剩餘 0／1', { exact: false }).waitFor();
  await named.getByText('休息次數已用盡。', { exact: true }).waitFor();
  await player.waitForFunction(() => window.ORIA.state.characters.hero.will === 1);
  await mine.screenshot({
    path: fileURLToPath(new URL('named-action.png', output)),
    animations: 'disabled',
  });
  await player.reload();
  await player.locator('.battle-summary h3').filter({ hasText: '己方階段' }).waitFor();
  await capture(dm, 'battle-dm');
  await player.setViewportSize({ width: 412, height: 900 });
  await mine.getByText('具名行動', { exact: true }).click();
  await named.locator('select').waitFor();
  assert.equal(await player.evaluate(() => document.documentElement.scrollWidth), 412);
  assert(
    await player.evaluate(
      () =>
        document.querySelector('.battle-workspace').getBoundingClientRect().top <
        document.querySelector('#status').getBoundingClientRect().top,
    ),
  );
  await player.locator('.battle-summary').scrollIntoViewIfNeeded();
  await capture(player, 'battle-player-narrow');
  assert.equal(await companion.locator('[data-battle-ready]').count(), 0);
  await mine.getByText('資源明細與個別調整', { exact: true }).click();
  await mine.locator('[name=resource]').selectOption('ap');
  await mine.locator('[name=mode]').selectOption('grant');
  await mine.getByRole('button', { name: '記錄調整' }).click();
  await player.waitForFunction(
    () =>
      document.querySelector('[data-battle-member="hero"] .battle-resources dd')?.textContent ===
      '1',
  );
  const ready = mine.locator('[data-battle-ready]');
  await ready.locator('summary').click();
  await ready.locator('select').selectOption({ label: '移動' });
  await ready.getByText('宣告預付 AP 1 · 移動名額 1。觸發後支付 1 反應。').waitFor();
  await ready.locator('[name=trigger]').fill('橋面打開');
  await ready.locator('[name=confirmed]').check();
  await ready.getByRole('button', { name: '預付並準備' }).click();
  await ready.getByText('準備動作 · 等待觸發', { exact: true }).waitFor();
  await player.reload();
  await ready.getByText('橋面打開', { exact: false }).waitFor();
  await ready.screenshot({
    path: fileURLToPath(new URL('ready-action.png', output)),
    animations: 'disabled',
  });
  await ready.locator('[name=confirmed]').check();
  await ready.getByRole('button', { name: '執行準備動作' }).click();
  await ready.getByText('準備動作 · 本輪已執行', { exact: true }).waitFor();
  assert.equal(await mine.locator('.battle-resources dd').nth(2).textContent(), '0');
  assert.equal(await player.evaluate(() => document.documentElement.scrollWidth), 412);
  assert.equal(await player.locator('.battle-history').count(), 0);
  assert.equal(await player.locator('.battle-analysis').count(), 0);
  await mine.getByText('資源明細與個別調整', { exact: true }).click();
  await mine.locator('[name=resource]').selectOption('ap');
  await mine.locator('[name=mode]').selectOption('grant');
  await mine.getByRole('button', { name: '記錄調整' }).click();
  await player.waitForFunction(
    () =>
      document.querySelector('[data-battle-member="hero"] .battle-resources dd')?.textContent ===
      '1',
  );
  await player.locator('#pray').click();
  const prayer = mine.locator('[data-battle-prayer]');
  await prayer.locator('[name=belief]').selectOption('faith');
  assert.equal(await prayer.locator('[name=petition]').count(), 0);
  await prayer.locator('[name=confirmed]').check();
  await prayer.getByRole('button', { name: '支付並祈願' }).click();
  await prayer.getByText('祈願 · 等待檢定', { exact: true }).waitFor();
  await prayer.locator('[name=total]').fill('8');
  await prayer.getByRole('button', { name: '記錄祈願結果' }).click();
  await prayer.getByText('祈願 · 失敗', { exact: true }).waitFor();
  assert.equal(
    await player.locator('[data-battle-member="otherhero"] [data-battle-prayer]').count(),
    0,
  );
  const recordedDamage = await player.evaluate(async () => {
    const response = await fetch('/api/characters/hero/resource', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.ORIA.csrf },
      body: JSON.stringify({
        operationId: 'browser-history-damage',
        command: { kind: 'damage', amount: 1, exempt: true },
      }),
    });
    return response.status;
  });
  assert.equal(recordedDamage, 200);
  await dm.bringToFront();
  const history = dm.locator('.battle-history:not(.battle-analysis)');
  await history.getByText('戰鬥紀錄', { exact: true }).click();
  await history.getByRole('heading', { name: '操作時間軸' }).waitFor();
  await history.getByText('黎明行者 · 執行準備動作 · 移動', { exact: true }).waitFor();
  await history.getByText('黎明行者 · 具名行動 · 測試奧義', { exact: true }).waitFor();
  await history.getByText('黎明行者 · 承受傷害', { exact: true }).waitFor();
  await history.getByText('黎明行者 · 祈願結果 · 自由', { exact: true }).waitFor();
  assert.equal(
    await dm.locator('[data-battle-member="hero"].lore-coloured .battle-vitals').count(),
    1,
  );
  assert.equal(await history.getByText('橋面打開').count(), 0);
  await dm.setViewportSize({ width: 412, height: 900 });
  assert.equal(await dm.evaluate(() => document.documentElement.scrollWidth), 412);
  await history.screenshot({
    path: fileURLToPath(new URL('battle-history.png', output)),
    animations: 'disabled',
  });
  await dm.locator('#battleRefresh').click();
  await dm.getByRole('button', { name: '結束戰鬥', exact: true }).click();
  await dm.locator('#battleStart').waitFor();
  const analysis = dm.locator('.battle-analysis');
  await analysis.getByText('戰鬥分析', { exact: true }).click();
  await analysis.getByRole('heading', { name: '行動資源' }).waitFor();
  await analysis.locator('[data-analysis-group]').selectOption({ label: '黎明行者' });
  await analysis.getByRole('row', { name: /測試奧義/ }).waitFor();
  assert.equal(await player.locator('[data-analysis-export]').count(), 0);
  const downloaded = dm.waitForEvent('download');
  await analysis.getByRole('button', { name: '下載 CSV', exact: true }).click();
  const file = await downloaded;
  assert.equal(file.suggestedFilename(), 'oria-battle-analysis.csv');
  const csv = await fs.readFile(await file.path(), 'utf8');
  assert(csv.startsWith('\uFEFF'));
  assert(csv.includes('"參戰角色","黎明行者"'));
  assert(!csv.includes('"參戰角色","遠行同伴"'));
  assert(csv.includes('"具名能力","測試奧義"'));
  assert(csv.includes('"行動資源"'));
  assert(!csv.includes('橋面打開'));
  assert.equal(await dm.evaluate(() => document.documentElement.scrollWidth), 412);
  assert.deepEqual(errors, []);
  console.log(
    'Battle browser QA passed: death card, shared battle, named and ready actions, history, analysis, and narrow layout.',
  );
} finally {
  await browser.close();
  await fixture.close();
}
