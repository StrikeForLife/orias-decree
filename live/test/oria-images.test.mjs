import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { BELIEF_KEYS, beliefKey, originKey } from '../../dist/lore-colours.mjs';

const humanistBeliefs = [
  ['e6050c0f', '佩拉紀亞', 'velarchia'],
  ['db609a82', '伊索尼斯', 'exoris'],
  ['5cd1d426', '德米黛菲亞', 'demidelfia'],
  ['04dba4ed', '涻納聯合研究院', 'surf'],
];

test('humanist beliefs use their faction background colours and keep the generic illustration', () => {
  for (const [id, faction, key] of humanistBeliefs) {
    assert.equal(beliefKey(id), key);
    assert.equal(beliefKey(id), originKey(faction));
    assert.equal(BELIEF_KEYS[id], undefined);
  }
  assert.equal(beliefKey('e9ba87fb'), 'neutral');
  assert.equal(beliefKey('fb43faea'), 'freedom');
});

test('all Oria introductions resolve to a complete PNG; unknown beliefs have no portrait', async () => {
  const source = await fs.readFile(new URL('../../dist/app.js', import.meta.url), 'utf8');
  const detail = source.slice(
    source.indexOf('function beliefDisplay('),
    source.indexOf('function beliefTile('),
  );
  for (const id of [...Object.keys(BELIEF_KEYS), 'unknown']) {
    let portrait;
    const element = {
      classList: { remove() {} },
      set innerHTML(html) {
        portrait = html;
      },
    };
    vm.runInNewContext(`${detail}\nbeliefDetail(id);`, {
      id,
      BELIEF_KEYS,
      beliefKey,
      data: { school: [] },
      find: () => ({ Name: '測試神祇 Test', Title: '測試尊稱' }),
      chineseName: () => '測試神祇',
      esc: (s) => s ?? '',
      $: () => element,
      detailSection: () => '',
      paintLore() {},
    });
    if (id === 'unknown') {
      assert(!portrait.includes('<img'));
      continue;
    }
    const path = `oria/${BELIEF_KEYS[id]}.png`;
    assert(portrait.includes(`src="${path}"`));
    assert(portrait.includes('alt="" aria-hidden="true"'));
    const png = await fs.readFile(new URL(`../../dist/${path}`, import.meta.url));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0);
  }
});

test('belief tabs reuse each Oria portrait as decorative art and retain the belief click target', async () => {
  const source = await fs.readFile(new URL('../../dist/app.js', import.meta.url), 'utf8');
  const tile = source.slice(
    source.indexOf('function beliefDisplay('),
    source.indexOf('function backgroundView('),
  );
  for (const id of [...Object.keys(BELIEF_KEYS), 'unknown']) {
    const html = vm.runInNewContext(
      `${tile}\nbeliefTile({system_id: id, Name: '測試神祇', Title: '測試尊稱'});`,
      {
        id,
        BELIEF_KEYS,
        esc: (s) => s,
        chineseName: (s) => s,
      },
    );
    assert(html.includes(`data-belief="${id}"`));
    if (id === 'unknown') assert(!html.includes('<img'));
    else {
      assert(html.includes(`src="oria/${BELIEF_KEYS[id]}.png"`));
      assert(html.includes('alt="" aria-hidden="true"'));
      assert(html.includes('loading="lazy"'));
    }
  }
});
