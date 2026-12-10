/** Optional workerd/D1 integration check. Uses only synthetic in-memory data. */
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setup, schema } from './fixtures/api-fixture.mjs';
import { addBattleActions } from './fixtures/battle-actions.mjs';
import { addCampaignDefinitions } from './fixtures/campaign-definitions.mjs';
import { createHandler } from '../server/worker.mjs';
const require = createRequire(import.meta.url);
const wranglerPackage = process.env.WRANGLER_MODULE_ROOT
  ? path.join(process.env.WRANGLER_MODULE_ROOT, 'package.json')
  : require.resolve('wrangler/package.json');
const wranglerRequire = createRequire(wranglerPackage);
const { Miniflare, convertV4MiniflareOptions } = wranglerRequire('miniflare');
const { unstable_splitSqlQuery } = wranglerRequire('./wrangler-dist/cli.js');
const source = await setup();
addCampaignDefinitions(source.db);
addBattleActions(source.db.raw);
source.db.raw.exec(
  "INSERT INTO site_owner VALUES(1,'owner',1);INSERT INTO character_weapons(character_id,weapon_id,quantity) VALUES('hero','blade',2);UPDATE characters SET state=json_set(state,'$.wounds',json('[3,3]')),sheet=json_set(sheet,'$.Beliefs','faith , other-faith') WHERE id='hero'",
);
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: 'export default {}',
    compatibilityDate: '2026-10-01',
    d1Databases: ['DB'],
  }),
);
try {
  const db = await mf.getD1Database('DB');
  await db.batch(unstable_splitSqlQuery(schema).map((sql) => db.prepare(sql)));
  const seed = [];
  for (const table of [
    'users',
    'campaigns',
    'access_grants',
    'definitions',
    'characters',
    'character_spells',
    'character_weapons',
    'sessions',
    'operations',
    'session_notes',
    'site_owner',
    'ruleset_releases',
    'ruleset_content',
    'ruleset_links',
    'ruleset_actions',
  ]) {
    for (const row of source.db.raw.prepare('SELECT * FROM ' + table).all())
      if (table !== 'character_spells' || !row.spell_id.startsWith('test-'))
        seed.push(
          db
            .prepare(
              'INSERT INTO ' +
                table +
                '(' +
                Object.keys(row).join(',') +
                ') VALUES(' +
                Object.keys(row)
                  .map(() => '?')
                  .join(',') +
                ')',
            )
            .bind(...Object.values(row)),
        );
  }
  await db.batch(seed);
  const handler = createHandler(),
    env = {
      DB: db,
      APP_ORIGIN: 'https://oria.example',
      GOOGLE_CLIENT_ID: 'isolated-test',
      ASSETS: { fetch: () => new Response('test') },
    };
  const call = (actor, path, body, method = 'POST') =>
    handler(
      new Request(env.APP_ORIGIN + path, {
        method,
        headers: {
          Cookie: '__Host-oria_session=' + Buffer.from(actor).toString('hex').padEnd(64, '0'),
          Origin: env.APP_ORIGIN,
          'X-CSRF-Token': 'csrf-' + actor,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  assert.equal(
    (
      await call(
        'owner',
        '/api/characters/hero/loadout',
        {
          version: 0,
          weapons: [
            { id: 'blade', quantity: 3 },
            { id: 'shield', quantity: 2 },
          ],
          beliefs: ['faith', 'other-faith'],
        },
        'PATCH',
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await db
        .prepare(
          "SELECT quantity FROM character_weapons WHERE character_id='hero' AND weapon_id='blade'",
        )
        .first()
    ).quantity,
    3,
  );
  assert.equal(
    (await call('owner', '/api/characters/hero/loadout', { version: 0, weapons: [] }, 'PATCH'))
      .status,
    409,
  );
  const adjust = {
    operationId: 'd1-free-adjustment',
    command: { kind: 'adjust', hp: -9, will: 2 },
  };
  assert.equal((await call('owner', '/api/characters/hero/resource', adjust)).status, 403);
  const result = await call('dm', '/api/characters/hero/resource', adjust);
  assert.equal(result.status, 200);
  const value = await result.json();
  assert.notEqual(value.replayed, true, 'A first D1 resource update must not be labelled a replay');
  assert.equal(value.state.hp, -9);
  assert.equal(value.state.will, 2);
  assert.deepEqual(value.state.wounds, [3, 3]);
  assert.equal(
    (await (await call('dm', '/api/characters/hero/resource', adjust)).json()).replayed,
    true,
  );
  assert.equal(
    (await call('dm', '/api/characters/hero/undo', { operationId: adjust.operationId })).status,
    200,
  );
  const counted = await db.batch([
    db.prepare("UPDATE characters SET state=state WHERE id='hero'"),
    db.prepare('SELECT changes() AS n'),
  ]);
  assert(counted[0].meta.changes > 1, 'D1 metadata must include normalization-trigger writes');
  assert.equal(counted[1].results[0].n, 1, 'SQL changes() still counts only the direct row');
  for (const [i, command] of [
    { kind: 'damage', amount: 1, exempt: false },
    { kind: 'settle', index: 0 },
    { kind: 'pray', beliefId: 'faith', confirmed: true },
  ].entries()) {
    const action = { operationId: 'd1-visible-feedback-' + i, command };
    const firstResponse = await call('owner', '/api/characters/hero/resource', action);
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json();
    assert.notEqual(first.replayed, true, command.kind + ' must allow first-use animation');
    const repeated = await (await call('owner', '/api/characters/hero/resource', action)).json();
    assert.equal(repeated.replayed, true);
    assert.equal(repeated.version, first.version);
    assert.deepEqual(repeated.state, first.state);
  }
  const outsideCheck = await call('owner', '/api/characters/hero/resource', {
    operationId: 'd1-outside-prayer-result',
    command: { kind: 'prayerResult', prayerId: 'd1-visible-feedback-2', total: 8 },
  });
  assert.equal(outsideCheck.status, 200);
  const shortBefore = JSON.parse(
    (await db.prepare("SELECT state FROM characters WHERE id='hero'").first()).state,
  );
  const shortResponse = await call('dm', '/api/characters/hero/resource', {
    operationId: 'd1-individual-short-rest',
    command: { kind: 'rest', duration: 'short' },
  });
  assert.equal(shortResponse.status, 200);
  assert.deepEqual((await shortResponse.json()).state, {
    ...shortBefore,
    restUses: { per_short_rest: {} },
  });
  const restBody = { campaignId: 'active', operationId: 'd1-full-party-rest' };
  assert.equal((await call('dm', '/api/admin/rest', restBody)).status, 200);
  const recovered = JSON.parse(
    (await db.prepare("SELECT state FROM characters WHERE id='hero'").first()).state,
  );
  assert.equal(recovered.hp, 15);
  assert.equal(recovered.will, 2);
  assert.equal(recovered.temp, 0);
  assert.deepEqual(recovered.wounds, []);
  const replayedRest = await call('dm', '/api/admin/rest', restBody);
  assert.equal(replayedRest.status, 200);
  assert.equal((await replayedRest.json()).replayed, true);
  assert.equal(
    (
      await call('dm', '/api/owner/content', {
        kind: 'info',
        id: '17512122',
        version: 0,
        payload: { system_id: '17512122', Name: '資訊', Content: 'Test' },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call('owner', '/api/owner/content', {
        kind: 'info',
        id: '17512122',
        version: 0,
        payload: { system_id: '17512122', Name: '資訊', Content: 'Plain text\n\nUpdated' },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call('owner', '/api/owner/content/archive', {
        kind: 'info',
        id: '17512122',
        version: 1,
        archived: true,
      })
    ).status,
    200,
  );
  const progression = {
    id: 'hero',
    version: await db.prepare("SELECT version FROM characters WHERE id='hero'").first('version'),
    level: 5,
    capacityAdjustment: 1,
    extraGrowthPoints: 2,
    editSpells: true,
  };
  assert.equal((await call('dm', '/api/admin/character', progression, 'PATCH')).status, 200);
  assert.equal(
    (
      await call('owner', '/api/characters/hero/reselect', {
        version: progression.version + 1,
        classId: 'ranger',
        schoolId: 'wind',
        spells: ['core', 'option'],
      })
    ).status,
    200,
  );
  const bootstrap = await (await call('reader', '/api/bootstrap', undefined, 'GET')).json();
  const hero = bootstrap.data.character.find((entry) => entry.system_id === 'hero');
  assert.equal(hero['Available Spell Slots'], '7');
  assert.equal(hero._spellCapacityAdjustment, 1);
  assert.equal(hero._extraGrowthPoints, 2);
  assert.deepEqual(hero.Spells.split(' , ').sort(), ['core', 'option']);
  assert.equal(bootstrap.data.info.length, 9);
  assert(!('inventory' in bootstrap.state.characters.hero));
  await db
    .prepare(
      "UPDATE characters SET state=json_set(state,'$.hp',0,'$.wounds',json('[2]')) WHERE id='hero'",
    )
    .run();
  const downedVersion = await db
    .prepare("SELECT version FROM characters WHERE id='hero'")
    .first('version');
  const save = await call('owner', '/api/characters/hero/resource', {
    operationId: 'd1-manual-death-save',
    command: { kind: 'deathSave', roll: 20 },
    version: downedVersion,
  });
  assert.equal(save.status, 200);
  const saved = (await save.json()).state;
  assert.equal(saved.hp, 1);
  assert.deepEqual(saved.wounds, [2]);
  const opened = await call('dm', '/api/battle', {
    campaignId: 'active',
    operationId: 'd1-open-first-battle',
    action: 'start',
    dc: 13,
    participantIds: ['hero'],
  });
  assert.equal(opened.status, 200);
  const encounter = (await opened.json()).battle;
  const initiative = await call('dm', '/api/battle', {
    campaignId: 'active',
    operationId: 'd1-record-initiative',
    action: 'initiative',
    battleId: encounter.id,
    version: encounter.version,
    entries: [{ id: 'hero', total: 13 }],
  });
  assert.equal(initiative.status, 200);
  const round = await call('dm', '/api/battle', {
    campaignId: 'active',
    operationId: 'd1-advance-battle',
    action: 'advance',
    battleId: encounter.id,
    version: (await initiative.json()).battle.version,
  });
  assert.equal(round.status, 200);
  const shared = await (await call('owner', '/api/battle', undefined, 'GET')).json();
  assert.equal(shared.battle.phase, 'allies');
  assert.equal(shared.participants[0].resources.ap, 2);
  assert.equal(shared.participants[0].hp, 1);
  const shortcut = await call('owner', '/api/battle', {
    campaignId: 'active',
    operationId: 'd1-battle-shove',
    action: 'shortcut',
    battleId: shared.battle.id,
    version: shared.battle.version,
    characterId: 'hero',
    shortcut: 'shove',
  });
  assert.equal(shortcut.status, 200);
  const afterShortcut = await shortcut.json();
  const resourcesAfter = afterShortcut.participants[0];
  assert.equal(resourcesAfter.resources.ap, 1);
  assert.equal(resourcesAfter.resourceDetails.shove.remaining, 0);
  assert.equal(resourcesAfter.resourceDetails.grapple.remaining, 1);
  const audit = await db
    .prepare(
      "SELECT json_extract(result,'$.changes.shove.after.used') used FROM battle_events WHERE operation_id='d1-battle-shove'",
    )
    .first('used');
  assert.equal(audit, 1);
  await db
    .prepare(
      "UPDATE characters SET sheet=json_set(sheet,'$.Level',8),version=version+1 WHERE id='hero'",
    )
    .run();
  const actions = await call('owner', '/api/battle/actions?characterId=hero', undefined, 'GET');
  assert.equal(actions.status, 200);
  assert(
    (await actions.json()).options.some(
      (option) => option.contentId === 'wind:8' && option.automatic,
    ),
  );
  const named = await call('owner', '/api/battle', {
    campaignId: 'active',
    operationId: 'd1-battle-named-apex',
    action: 'named',
    battleId: afterShortcut.battle.id,
    version: afterShortcut.battle.version,
    characterId: 'hero',
    kind: 'school_perk',
    contentId: 'wind:8',
    actionKey: 'activate',
    confirmed: true,
  });
  assert.equal(named.status, 200);
  const afterNamed = await named.json();
  const spent = afterNamed.participants[0];
  assert.equal(spent.resources.ap, 0);
  assert.equal(spent.resources.cast, 0);
  assert.equal(spent.will, resourcesAfter.will - 1);
  let battleView = afterNamed;
  async function battleCommand(action, operationId, fields) {
    const response = await call('owner', '/api/battle', {
      campaignId: 'active',
      battleId: battleView.battle.id,
      version: battleView.battle.version,
      characterId: 'hero',
      action,
      operationId,
      ...fields,
    });
    assert.equal(response.status, 200);
    battleView = await response.json();
    return battleView.participants[0];
  }
  await battleCommand('adjust', 'd1-ready-grant-ap', { resource: 'ap', mode: 'grant', amount: 1 });
  const prepared = await battleCommand('prepare', 'd1-ready-attack', {
    source: { shortcut: 'attack' },
    trigger: '敵人進入射程',
    confirmed: true,
  });
  assert.equal(prepared.resources.ap, 0);
  assert.equal(prepared.resources.attack, 0);
  assert.equal(prepared.resources.reaction, 1);
  const resolved = await battleCommand('executeReady', 'd1-ready-trigger', {
    preparationId: prepared.prepared.id,
    confirmed: true,
  });
  assert.equal(resolved.resources.ap, 0);
  assert.equal(resolved.resources.reaction, 0);
  assert.equal(resolved.prepared.executed, true);
  const healthCommand = {
    operationId: 'd1-linked-health',
    command: { kind: 'adjust', hp: 2 },
  };
  assert.equal((await call('dm', '/api/characters/hero/resource', healthCommand)).status, 200);
  assert.equal(
    (await (await call('dm', '/api/characters/hero/resource', healthCommand)).json()).replayed,
    true,
  );
  const history = await call(
    'dm',
    '/api/battle/history?battleId=' + battleView.battle.id,
    undefined,
    'GET',
  );
  assert.equal(history.status, 200);
  const historyView = await history.json();
  assert.equal(historyView.events[0].action, 'characterResource');
  assert.deepEqual(historyView.events[0].changes, [{ label: '生命', before: 1, after: 2 }]);
  assert.equal(historyView.events[1].action, 'executeReady');
  assert.equal(historyView.participants[0].name, 'Hero');
  assert(!JSON.stringify(historyView).includes('敵人進入射程'));
  await battleCommand('adjust', 'd1-prayer-grant-ap', { resource: 'ap', mode: 'grant', amount: 1 });
  const offered = await battleCommand('pray', 'd1-combat-prayer', {
    beliefId: 'faith',
    confirmed: true,
  });
  assert.equal(offered.will, 0);
  assert.equal(offered.resourceDetails.prayer.remaining, 0);
  const prayerResult = await battleCommand('prayerResult', 'd1-combat-prayer-result', {
    prayerId: offered.prayer.id,
    total: 8,
  });
  assert.equal(prayerResult.prayer.success, false);
  assert.equal(prayerResult.will, 0);
  const care = await call('owner', '/api/characters/hero/resource', {
    operationId: 'd1-analysis-care',
    command: { kind: 'stop' },
  });
  assert.equal(care.status, 200);
  const closed = await call('dm', '/api/battle', {
    campaignId: 'active',
    battleId: battleView.battle.id,
    version: battleView.battle.version,
    operationId: 'd1-analysis-close',
    action: 'end',
  });
  assert.equal(closed.status, 200);
  assert.equal((await closed.json()).battle, null);
  const analysis = await call('dm', '/api/battle/analysis', undefined, 'GET');
  assert.equal(analysis.status, 200);
  const summary = (await analysis.json()).battles[0].members[0];
  assert.equal(summary.totals.named, 1);
  assert.equal(summary.resources.ap.granted, 2);
  assert.equal(summary.resources.ap.available, 4);
  assert.equal(summary.totals.prayer, 1);
  const activationPath = '/api/admin/character/status';
  const availableVersion = await db
    .prepare("SELECT version FROM characters WHERE id='otherhero'")
    .first('version');
  const deactivate = {
    campaignId: 'active',
    id: 'otherhero',
    version: availableVersion,
    active: false,
    operationId: 'd1-character-inactive',
  };
  assert.equal((await call('dm', activationPath, deactivate, 'PATCH')).status, 200);
  assert.equal(
    (await (await call('dm', activationPath, deactivate, 'PATCH')).json()).replayed,
    true,
  );
  const inactive = await (await call('dm', activationPath, undefined, 'GET')).json();
  assert.deepEqual(
    inactive.inactive.map(({ id }) => id),
    ['otherhero'],
  );
  assert.equal(
    (
      await call('dm', '/api/battle', {
        campaignId: 'active',
        action: 'start',
        participantIds: ['otherhero'],
        dc: 12,
        operationId: 'd1-inactive-start',
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        'dm',
        activationPath,
        {
          ...deactivate,
          active: true,
          version: availableVersion + 1,
          operationId: 'd1-character-restore',
        },
        'PATCH',
      )
    ).status,
    200,
  );
  assert.equal(
    (await db.prepare('SELECT COUNT(*) n FROM character_activation_events').first()).n,
    2,
  );
  const availabilityPath = '/api/owner/content/availability';
  const classFlag = { kind: 'class', id: 'ranger', version: 0, enabled: false };
  assert.equal((await call('dm', availabilityPath, classFlag)).status, 403);
  assert.equal((await call('owner', availabilityPath, classFlag)).status, 200);
  const closedView = (await (await call('owner', '/api/bootstrap', undefined, 'GET')).json()).data;
  assert.equal(
    closedView.class.find(({ system_id }) => system_id === 'ranger').selectionEnabled,
    false,
  );
  assert.equal(
    closedView.school.find(({ system_id }) => system_id === 'wind').selectionEnabled,
    true,
  );
  assert.equal(
    (await call('owner', availabilityPath, { ...classFlag, enabled: true, version: 1 })).status,
    200,
  );
  assert.equal((await db.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM owner_checks').first()).n, 0);
  const grantVersion = await db
    .prepare("SELECT version FROM characters WHERE id='otherhero'")
    .first('version');
  const faithGrant = {
    action: 'grant',
    beliefId: 'other-faith',
    version: grantVersion,
    operationId: 'd1-grant-faith',
  };
  const faithPath = '/api/characters/otherhero/beliefs';
  assert.equal((await call('dm', faithPath, faithGrant)).status, 200);
  assert.equal((await (await call('dm', faithPath, faithGrant)).json()).replayed, true);
  assert(
    await db
      .prepare(
        "SELECT 1 held FROM character_beliefs WHERE character_id='otherhero' AND belief_id='other-faith'",
      )
      .first('held'),
  );
  await db
    .prepare("INSERT INTO ruleset_content VALUES('1.1','spell','option',?)")
    .bind(
      JSON.stringify({
        '學派 ID': 'wind',
        類型: '普通法術',
        learning_access: 'school_only',
        exception: 'dm_individual_permission',
      }),
    )
    .run();
  const learning = '/api/characters/otherhero/spell-learning';
  const spellGrant = {
    spellId: 'option',
    enabled: true,
    version: grantVersion + 1,
    operationId: 'd1-grant-learning',
  };
  assert.equal((await call('other', learning, spellGrant)).status, 403);
  assert.equal((await call('dm', learning, spellGrant)).status, 200);
  assert.equal((await (await call('dm', learning, spellGrant)).json()).replayed, true);
  assert.deepEqual((await (await call('other', learning, undefined, 'GET')).json()).allowed, [
    'option',
  ]);
  console.log(
    'Local D1 QA passed: migrations, loadout CAS, beliefs, DM resources, progression, spell reselect and permissions, owner info CRUD, privacy and integrity checks.',
  );
} finally {
  source.db.close();
  await mf.dispose();
}
