import { seedFixture } from './fixtures/seed-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteDB } from '../scripts/sqlite-adapter.mjs';
import { createHandler } from '../server/worker.mjs';
import { seed } from '../scripts/import-data.mjs';
import { setup, schema } from './fixtures/api-fixture.mjs';
test('synthetic snapshot imports transactionally, then refuses overwrite', async () => {
  const db = sqliteDB();
  db.raw.exec(schema);
  const result = await seed(db, seedFixture());
  assert.equal(result.characters, 10);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM characters').first()).n, 10);
  await assert.rejects(seed(db, seedFixture()), /not empty/);
  db.close();
});
test('bootstrap filters inactive campaign, private inventory/notes and locked perks', async () => {
  const { db, request } = await setup();
  const response = await request('reader', '/api/bootstrap');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.character.length, 2);
  assert(!JSON.stringify(body).includes('SECRET'));
  assert(!JSON.stringify(body).includes('PRIVATE'));
  assert.equal(body.permissions.hero.edit, false);
  assert.equal(
    (
      await request('owner', '/api/characters/oldhero/resource', 'POST', {
        operationId: 'inactive-op',
        command: { kind: 'pray' },
      })
    ).status,
    404,
  );
  db.close();
});
test('owner damage: temporary HP first, exact 20% wound, idempotent replay', async () => {
  const { db, request } = await setup();
  const body = { operationId: 'damage-123', command: { kind: 'damage', amount: 5, exempt: false } };
  const r = await request('owner', '/api/characters/hero/resource', 'POST', body);
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.state.hp, 13);
  assert.equal(out.state.temp, 0);
  assert.deepEqual(out.state.wounds, [1]);
  const repeat = await (
    await request('owner', '/api/characters/hero/resource', 'POST', body)
  ).json();
  assert.equal(repeat.state.hp, 13);
  assert.equal(repeat.replayed, true);
  db.close();
});
test('other player and reader cannot modify a character; client identity headers do not grant DM', async () => {
  const { db, request } = await setup();
  for (const actor of ['other', 'reader'])
    assert.equal(
      (
        await request(
          actor,
          '/api/characters/hero/resource',
          'POST',
          { operationId: 'forbidden-123', command: { kind: 'pray' } },
          { 'oai-authenticated-user-email': 'dm@gmail.com' },
        )
      ).status,
      403,
    );
  assert.equal((await request('reader', '/api/characters', 'POST', {})).status, 403);
  db.close();
});
test('missing CSRF and foreign Origin are rejected', async () => {
  const { db, request } = await setup();
  const body = { operationId: 'csrf-test', command: { kind: 'pray' } };
  assert.equal(
    (
      await request('owner', '/api/characters/hero/resource', 'POST', body, {
        'X-CSRF-Token': 'wrong',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request('owner', '/api/characters/hero/resource', 'POST', body, {
        Origin: 'https://evil.example',
      })
    ).status,
    403,
  );
  db.close();
});
test('DM reads private session notes but cannot create, edit or delete another player note', async () => {
  const { db, request } = await setup();
  const note = {
    id: 'note-test',
    title: 'Session',
    date: '2026-10-23',
    body: 'private note',
    version: null,
  };
  assert.equal((await request('owner', '/api/characters/hero/notes', 'POST', note)).status, 201);
  assert.equal((await request('dm', '/api/characters/hero/notes')).status, 200);
  assert.equal((await request('other', '/api/characters/hero/notes')).status, 403);
  assert.equal(
    (await request('dm', '/api/characters/hero/notes', 'POST', { ...note, version: 0 })).status,
    403,
  );
  assert.equal(
    (await request('dm', '/api/characters/hero/notes', 'DELETE', { id: note.id, version: 0 }))
      .status,
    403,
  );
  db.close();
});
test('stale private edits and undo after subsequent change are rejected', async () => {
  const { db, request } = await setup();
  assert.equal(
    (
      await request('owner', '/api/characters/hero/private', 'PATCH', {
        field: 'general',
        value: 'one',
        version: 0,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await request('owner', '/api/characters/hero/private', 'PATCH', {
        field: 'general',
        value: 'stale',
        version: 0,
      })
    ).status,
    409,
  );
  await request('owner', '/api/characters/hero/resource', 'POST', {
    operationId: 'pray-test-123',
    command: { kind: 'temp', amount: 3 },
  });
  await request('owner', '/api/characters/hero/resource', 'POST', {
    operationId: 'pray-test-456',
    command: { kind: 'temp', amount: 4 },
  });
  assert.equal(
    (await request('owner', '/api/characters/hero/undo', 'POST', { operationId: 'pray-test-123' }))
      .status,
    409,
  );
  assert.equal(
    (await request('owner', '/api/characters/hero/undo', 'POST', { operationId: 'pray-test-456' }))
      .status,
    200,
  );
  db.close();
});
test('long rest is DM-only and replay-safe; restores health and will, clears wounds', async () => {
  const { db, request } = await setup();
  await request('owner', '/api/characters/hero/resource', 'POST', {
    operationId: 'damage-rest',
    command: { kind: 'damage', amount: 5, exempt: false },
  });
  await request('dm', '/api/characters/hero/resource', 'POST', {
    operationId: 'pray-rest',
    command: { kind: 'adjust', will: 1 },
  });
  const body = { operationId: 'rest-test-123', campaignId: 'active' };
  assert.equal((await request('owner', '/api/admin/rest', 'POST', body)).status, 403);
  assert.equal((await request('dm', '/api/admin/rest', 'POST', body)).status, 200);
  assert.equal((await request('dm', '/api/admin/rest', 'POST', body)).status, 200);
  const st = JSON.parse(
    (await db.prepare("SELECT state FROM characters WHERE id='hero'").first()).state,
  );
  assert.equal(st.will, 2);
  assert.equal(st.hp, 15);
  assert.deepEqual(st.wounds, []);
  db.close();
});
test('Google callback accepts only matching nonce and binds server-controlled invites', async () => {
  const { db, env } = await setup();
  const handler = createHandler(async () => ({
    sub: 'new-google',
    email: 'owner@gmail.com',
    email_verified: true,
    name: 'Owner',
  }));
  const config = await handler(new Request(env.APP_ORIGIN + '/api/auth/config'), env),
    nonce = (await config.json()).nonce;
  const req = (n) =>
    new Request(env.APP_ORIGIN + '/api/auth/google', {
      method: 'POST',
      headers: { Origin: env.APP_ORIGIN, Cookie: '__Host-oria_nonce=' + nonce },
      body: JSON.stringify({ credential: 'test-only-fixture', nonce: n }),
    });
  assert.equal((await handler(req('wrong'), env)).status, 403);
  const r = await handler(req(nonce), env);
  assert.equal(r.status, 200);
  assert(r.headers.get('Set-Cookie').includes('Secure'));
  db.close();
});
test('configuration is fail-closed and private snapshots are not static assets', async () => {
  const { db, env, handler } = await setup();
  assert.equal(
    (
      await handler(new Request(env.APP_ORIGIN + '/api/auth/config'), {
        ...env,
        GOOGLE_CLIENT_ID: '',
      })
    ).status,
    503,
  );
  assert.equal((await handler(new Request(env.APP_ORIGIN + '/data.json'), env)).status, 404);
  assert.equal((await handler(new Request(env.APP_ORIGIN + '/api/bootstrap'), env)).status, 401);
  db.close();
});
test('the Google login document sends only its origin as a cross-site referrer', async () => {
  const handler = createHandler();
  const env = {
    ASSETS: {
      fetch: (request) =>
        new Response('fixture', {
          headers: {
            'Content-Type':
              new URL(request.url).pathname === '/'
                ? 'text/html; charset=utf-8'
                : 'text/javascript',
          },
        }),
    },
  };
  const login = await handler(new Request('https://oria.example/'), env);
  const script = await handler(new Request('https://oria.example/boot.js'), env);
  assert.equal(login.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.equal(script.headers.get('Referrer-Policy'), 'same-origin');
  assert.equal(login.headers.get('Cross-Origin-Opener-Policy'), 'same-origin-allow-popups');
});
async function addDefinitions(db) {
  for (const [kind, item] of [
    [
      'class',
      {
        system_id: 'ranger',
        'Class Name (Chinese)': '游俠',
        'Level 1 Perk': 'VISIBLE',
        'Level 8 Perk': 'LOCKED_SECRET',
      },
    ],
    [
      'school',
      {
        system_id: 'wind',
        Class: 'ranger',
        'School Name (Chinese)': '風道',
        'Main Spell': 'core',
        Belief: 'freedom',
      },
    ],
    ['spell', { system_id: 'core', School: 'wind', Exclusive: 'TRUE' }],
    ['spell', { system_id: 'other', School: 'wind', Exclusive: '' }],
    ['background', { system_id: 'origin', Name: 'Origin' }],
  ])
    await db
      .prepare('INSERT INTO definitions(kind,id,payload) VALUES(?,?,?)')
      .bind(kind, item.system_id, JSON.stringify(item))
      .run();
}
test('locked future perks never reach the player bootstrap', async () => {
  const { db, request } = await setup();
  await addDefinitions(db);
  const player = await (await request('owner', '/api/bootstrap')).json();
  assert.equal(player.data.class[0]['Level 1 Perk'], 'VISIBLE');
  assert(!JSON.stringify(player).includes('LOCKED_SECRET'));
  const dm = await (await request('dm', '/api/bootstrap')).json();
  assert.equal(dm.data.class[0]['Level 8 Perk'], 'LOCKED_SECRET');
  db.close();
});
test('school profiles expose reviewed CURRENT text independently of legacy locked perks', async () => {
  const { db, request } = await setup();
  try {
    await addDefinitions(db);
    db.raw.exec(`
      INSERT INTO ruleset_releases VALUES('1.1',printf('%064d',1));
      INSERT INTO ruleset_content VALUES
        ('1.1','school','wind','{"school_id":"wind","學派描述":"公開概覽","passive_text":"公開被動","passive_source":"內部索引"}'),
        ('1.1','school_perk','wind:8','{"等級":8,"能力名稱":"公開奧義","規則條文":"公開規則","來源":"內部索引"}'),
        ('1.1','class_entrance','ranger:8','{"等級":8,"能力名稱":"導覽","規則條文":"導覽"}'),
        ('1.1','class','ranger','{}');
      INSERT INTO ruleset_links VALUES
        ('1.1','school_perk','wind:8','school','school','wind'),
        ('1.1','class_entrance','ranger:8','class','class','ranger');
    `);
    const outcome = await (await request('owner', '/api/bootstrap')).json();
    assert.equal(outcome.data.school[0].reference.overview, '公開概覽');
    assert.deepEqual(outcome.data.progression, [
      { ownerId: 'wind', kind: 'school_perk', level: 8, name: '公開奧義', text: '公開規則' },
    ]);
    assert(!JSON.stringify(outcome).includes('內部索引'));
    assert(!JSON.stringify(outcome).includes('LOCKED_SECRET'));
  } finally {
    db.close();
  }
});
test('the player catalogue uses CURRENT display text while preserving stored fields and spell identity', async () => {
  const { db, request } = await setup();
  try {
    await addDefinitions(db);
    const stored = db.raw
      .prepare("SELECT payload FROM definitions WHERE kind='spell' AND id='core'")
      .get().payload;
    db.raw.exec(`
      INSERT INTO ruleset_releases VALUES('1.1',printf('%064d',1));
      INSERT INTO ruleset_content VALUES
        ('1.1','class','ranger','{"職業描述":"新版職業介紹"}'),
        ('1.1','school','wind','{"school_id":"wind","學派描述":"新版學派概覽","passive_text":"新版學派被動"}'),
        ('1.1','spell','core','{"法術名稱":"新版法術名稱","英文名稱":"Current Spell","完整效果":"新版完整效果","距離、目標與範圍":"新版目標","行動成本與名額摘要":"新版行動成本","學派 ID":"wrong","決策及來源":"內部資料"}');
    `);
    const { data } = await (await request('owner', '/api/bootstrap')).json();
    const spell = data.spell.find((entry) => entry.system_id === 'core');
    assert.equal(data.class[0]['Class Desc'], '新版職業介紹');
    assert.equal(data.school[0].Desc, '新版學派概覽');
    assert.equal(data.school[0].Passive, '新版學派被動');
    assert.equal(data.school[0]['Main Spell'], 'core');
    assert.equal(spell['Spell Name (Chinese)'], '新版法術名稱');
    assert.equal(spell['Spell Name (English)'], 'Current Spell');
    assert.equal(spell['Spell Desc'], '新版完整效果');
    assert.equal(spell.Target, '新版目標');
    assert.equal(spell.actionSummary, '新版行動成本');
    assert.equal(spell.School, 'wind');
    assert(!JSON.stringify(spell).includes('內部資料'));
    assert.equal(
      db.raw.prepare("SELECT payload FROM definitions WHERE kind='spell' AND id='core'").get()
        .payload,
      stored,
    );
  } finally {
    db.close();
  }
});
test('character creation validates stat budget and mandatory spell server-side', async () => {
  const { db, request } = await setup();
  await addDefinitions(db);
  const good = {
    name: 'New hero',
    classId: 'ranger',
    schoolId: 'wind',
    backgroundId: 'origin',
    base: { Strength: 4, Dexterity: 3, Constitution: 1, Intelligence: 0, Wisdom: 0, Charisma: 0 },
    spells: ['core'],
  };
  assert.equal(
    (await request('owner', '/api/characters', 'POST', { ...good, spells: ['other'] })).status,
    400,
  );
  assert.equal(
    (
      await request('owner', '/api/characters', 'POST', {
        ...good,
        base: { ...good.base, Dexterity: 4 },
      })
    ).status,
    400,
  );
  assert.equal((await request('owner', '/api/characters', 'POST', good)).status, 201);
  db.close();
});
test('DM permission allows exactly one reselect and failed validation leaves original choice intact', async () => {
  const { db, request } = await setup();
  await addDefinitions(db);
  const choose = { version: 0, classId: 'ranger', schoolId: 'wind', spells: ['core'] };
  assert.equal(
    (await request('owner', '/api/characters/hero/reselect', 'POST', choose)).status,
    403,
  );
  await db.prepare("UPDATE characters SET edit_spells=1 WHERE id='hero'").run();
  assert.equal(
    (
      await request('owner', '/api/characters/hero/reselect', 'POST', {
        ...choose,
        spells: ['other'],
      })
    ).status,
    400,
  );
  assert.equal(
    (await db.prepare("SELECT edit_spells FROM characters WHERE id='hero'").first()).edit_spells,
    1,
  );
  assert.equal(
    (await request('owner', '/api/characters/hero/reselect', 'POST', choose)).status,
    200,
  );
  assert.equal(
    (await db.prepare("SELECT edit_spells FROM characters WHERE id='hero'").first()).edit_spells,
    0,
  );
  assert.equal(
    (await request('owner', '/api/characters/hero/reselect', 'POST', { ...choose, version: 1 }))
      .status,
    403,
  );
  db.close();
});
test('concurrent resource commands are rebased without losing a hit', async () => {
  const { db, request } = await setup();
  const results = await Promise.all(
    ['concurrent-1', 'concurrent-2'].map((operationId) =>
      request('owner', '/api/characters/hero/resource', 'POST', {
        operationId,
        command: { kind: 'damage', amount: 5, exempt: false },
      }),
    ),
  );
  assert(results.every((r) => r.status === 200));
  const row = await db.prepare("SELECT * FROM characters WHERE id='hero'").first(),
    st = JSON.parse(row.state);
  assert.equal(row.version, 2);
  assert.equal(st.hp, 9);
  assert.deepEqual(st.wounds, [1, 1]);
  db.close();
});

const baseStats = {
  Strength: 4,
  Dexterity: 3,
  Constitution: 1,
  Intelligence: 0,
  Wisdom: 0,
  Charisma: 0,
};
const zeroGrowth = () => Object.fromEntries(Object.keys(baseStats).map((k) => [k, 0]));
async function trackedHero(db) {
  const row = db.raw.prepare("SELECT sheet FROM characters WHERE id='hero'").get();
  db.raw.prepare("UPDATE characters SET sheet=? WHERE id='hero'").run(
    JSON.stringify({
      ...JSON.parse(row.sheet),
      ...Object.fromEntries(Object.entries(baseStats).map(([k, v]) => [k, String(v)])),
      _baseStats: baseStats,
      _growth: zeroGrowth(),
    }),
  );
}
test('DM sets level, owner allocates earned points, and forged DM stats cannot change a sheet', async () => {
  const { db, request } = await setup();
  try {
    await trackedHero(db);
    const route = '/api/admin/character';
    assert.equal(
      (await request('dm', route, 'PATCH', { id: 'hero', version: 0, level: 4, stats: baseStats }))
        .status,
      403,
    );
    assert.equal(db.raw.prepare("SELECT version FROM characters WHERE id='hero'").get().version, 0);
    assert.equal(
      (await request('owner', route, 'PATCH', { id: 'hero', version: 0, level: 4 })).status,
      403,
    );
    assert.equal(
      (await request('dm', route, 'PATCH', { id: 'hero', version: 0, level: 4 })).status,
      200,
    );
    const growth = { ...zeroGrowth(), Strength: 1, Constitution: 1 },
      body = { version: 1, growth };
    for (const actor of ['dm', 'other', 'reader'])
      assert.equal((await request(actor, '/api/characters/hero/growth', 'POST', body)).status, 403);
    assert.equal(
      (
        await request('owner', '/api/characters/hero/growth', 'POST', {
          ...body,
          growth: { ...growth, Wisdom: 1 },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request('owner', '/api/characters/hero/growth', 'POST', {
          ...body,
          growth: { ...zeroGrowth(), Strength: 2 },
        })
      ).status,
      400,
    );
    assert.equal((await request('owner', '/api/characters/hero/growth', 'POST', body)).status, 200);
    const sheet = JSON.parse(
      db.raw.prepare("SELECT sheet FROM characters WHERE id='hero'").get().sheet,
    );
    assert.equal(sheet.Strength, '5');
    assert.equal(sheet.Constitution, '2');
    assert.equal(sheet['Max Health'], '40');
    assert.deepEqual(sheet._baseStats, baseStats);
    assert.equal((await request('owner', '/api/characters/hero/growth', 'POST', body)).status, 409);
    assert.equal(
      (await request('dm', route, 'PATCH', { id: 'hero', version: 2, level: 2 })).status,
      409,
    );
    assert.equal(
      JSON.parse(db.raw.prepare("SELECT sheet FROM characters WHERE id='hero'").get().sheet).Level,
      '4',
    );
    assert.equal(
      (
        await request('owner', '/api/characters/hero/growth', 'POST', {
          version: 2,
          growth: zeroGrowth(),
        })
      ).status,
      200,
    );
    assert.equal(
      (await request('dm', route, 'PATCH', { id: 'hero', version: 3, level: 2 })).status,
      200,
    );
  } finally {
    db.close();
  }
});
test('legacy level changes preserve attributes and do not invent a stat allocation history', async () => {
  const { db, request } = await setup();
  try {
    const before = JSON.parse(
      db.raw.prepare("SELECT sheet FROM characters WHERE id='hero'").get().sheet,
    );
    assert.equal(
      (await request('dm', '/api/admin/character', 'PATCH', { id: 'hero', version: 0, level: 6 }))
        .status,
      200,
    );
    const after = JSON.parse(
      db.raw.prepare("SELECT sheet FROM characters WHERE id='hero'").get().sheet,
    );
    for (const key of Object.keys(baseStats)) assert.equal(after[key], before[key]);
    assert.equal(after._baseStats, undefined);
    assert.equal(
      (
        await request('owner', '/api/characters/hero/growth', 'POST', {
          version: 1,
          growth: zeroGrowth(),
        })
      ).status,
      409,
    );
  } finally {
    db.close();
  }
});
test('DM bootstrap exposes current unlock flags without granting another character owner controls', async () => {
  const { db, request } = await setup();
  try {
    db.raw.exec("UPDATE characters SET edit_class=1,edit_spells=1 WHERE id='hero'");
    const dm = await (await request('dm', '/api/bootstrap')).json();
    assert.equal(dm.permissions.hero.classUnlocked, true);
    assert.equal(dm.permissions.hero.spellsUnlocked, true);
    assert.equal(dm.permissions.hero.editClass, false);
    const reader = await (await request('reader', '/api/bootstrap')).json();
    assert.equal(reader.permissions.hero.classUnlocked, false);
  } finally {
    db.close();
  }
});
