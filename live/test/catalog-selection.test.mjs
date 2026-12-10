import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './fixtures/api-fixture.mjs';
import { addCampaignDefinitions } from './fixtures/campaign-definitions.mjs';

const availability = '/api/owner/content/availability';
const creation = {
  name: 'Fixture',
  classId: 'ranger',
  schoolId: 'wind',
  backgroundId: 'origin',
  base: { Strength: 3, Dexterity: 2, Constitution: 2, Intelligence: 1, Wisdom: 0, Charisma: 0 },
  spells: ['core'],
};

function seed(db) {
  addCampaignDefinitions(db);
  db.raw.exec(`
    INSERT INTO site_owner VALUES(1,'owner',1);
    INSERT INTO character_spells VALUES('hero','core'),('hero','option');
    UPDATE characters SET edit_spells=1 WHERE id='hero';
    INSERT INTO ruleset_releases VALUES('1.1',printf('%064d',2));
    INSERT INTO ruleset_availability VALUES('1.1','school','incomplete',0);
  `);
  const insert = db.raw.prepare('INSERT INTO definitions(kind,id,payload) VALUES(?,?,?)');
  for (const [kind, id, fields] of [
    [
      'school',
      'closed-source',
      {
        'School Name (Chinese)': '潮汐',
        Class: 'ranger',
        Belief: 'faith',
        'Main Spell': 'tide-key',
        Desc: '海潮',
        Passive: '潮生',
      },
    ],
    ['school', 'incomplete', { 'School Name (Chinese)': '霧徑', Class: 'ranger' }],
    [
      'spell',
      'tide-key',
      { 'Spell Name (Chinese)': '潮浪', School: 'closed-source', 'Spell Desc': '引潮' },
    ],
    ['spell', 'other-spell', { 'Spell Name (Chinese)': '潮回', School: 'closed-source' }],
    ['spell', 'not-learned', { 'Spell Name (Chinese)': '風回', School: 'wind' }],
  ])
    insert.run(kind, id, JSON.stringify({ system_id: id, ...fields }));
}

test('the archived belief is removed from play without reassigning existing character beliefs', async () => {
  const { db, request } = await setup();
  try {
    seed(db);
    db.raw.exec(`
      INSERT INTO definitions(kind,id,payload) VALUES
        ('beliefs','e9ba87fb','{"system_id":"e9ba87fb","Name":"舊人本信念"}'),
        ('beliefs','e6050c0f','{"system_id":"e6050c0f","Name":"佩拉紀亞人本學派","Enable":true}');
      UPDATE definitions SET payload=json_set(payload,'$.Belief','e9ba87fb') WHERE id='wind';
      UPDATE characters SET sheet=json_set(sheet,'$.Beliefs','e9ba87fb') WHERE id='hero';
      UPDATE definitions SET archived=1 WHERE kind='beliefs' AND id='e9ba87fb';
    `);
    const bootstrap = await (await request('owner', '/api/bootstrap')).json();
    assert(!bootstrap.data.beliefs.some((belief) => belief.system_id === 'e9ba87fb'));
    const create = () => request('owner', '/api/characters', 'POST', creation);
    assert.equal((await create()).status, 409);
    const outsidePrayer = await request('owner', '/api/characters/hero/resource', 'POST', {
      operationId: 'old-belief-no-prayer',
      command: { kind: 'pray', beliefId: 'e9ba87fb', confirmed: true },
    });
    assert.equal(outsidePrayer.status, 400);
    const grant = await request('dm', '/api/characters/hero/beliefs', 'POST', {
      action: 'grant',
      beliefId: 'e9ba87fb',
      version: 0,
      operationId: 'grant-e9ba87fb',
    });
    assert.equal(grant.status, 409);
    db.raw.exec(
      "UPDATE definitions SET payload=json_set(payload,'$.Belief','e6050c0f'),version=version+1 WHERE id='wind'",
    );
    const response = await create();
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const held = db.raw.prepare(
      'SELECT belief_id FROM character_beliefs WHERE character_id=? ORDER BY ordinal',
    );
    assert.deepEqual(
      held.all(id).map((row) => row.belief_id),
      ['e6050c0f'],
    );
    assert.deepEqual(
      held.all('hero').map((row) => row.belief_id),
      ['e9ba87fb'],
    );
  } finally {
    db.close();
  }
});

test('selection flags inherit through classes but preserve child flags and existing learned spells', async () => {
  const { db, request } = await setup();
  try {
    seed(db);
    const toggle = (kind, id, enabled, version = 0, who = 'owner', headers) =>
      request(who, availability, 'POST', { kind, id, enabled, version }, headers);
    const create = (spells = creation.spells) =>
      request('owner', '/api/characters', 'POST', { ...creation, spells });
    assert.equal((await toggle('class', 'ranger', false, 0, 'dm')).status, 403);
    assert.equal(
      (await toggle('class', 'ranger', false, 0, 'owner', { 'X-CSRF-Token': 'wrong' })).status,
      403,
    );
    assert.equal((await toggle('school', 'closed-source', false)).status, 200);
    assert.equal((await create(['core', 'other-spell'])).status, 400);
    assert.equal((await toggle('class', 'ranger', false)).status, 200);
    assert.equal((await create()).status, 400);
    const flags = await (await request('owner', '/api/bootstrap')).json();
    assert.equal(
      flags.data.class.find(({ system_id }) => system_id === 'ranger').selectionEnabled,
      false,
    );
    assert.equal(
      flags.data.school.find(({ system_id }) => system_id === 'wind').selectionEnabled,
      true,
    );
    assert.equal((await toggle('school', 'incomplete', true)).status, 409);
    assert.equal(
      (
        await request('owner', '/api/characters/hero/reselect', 'POST', {
          version: 0,
          classId: 'ranger',
          schoolId: 'wind',
          spells: ['core', 'option', 'not-learned'],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request('owner', '/api/characters/hero/reselect', 'POST', {
          version: 0,
          classId: 'ranger',
          schoolId: 'wind',
          spells: ['core', 'option'],
        })
      ).status,
      200,
    );
    assert.equal((await toggle('class', 'ranger', true)).status, 409);
    assert.equal((await toggle('class', 'ranger', true, 1)).status, 200);
    assert.equal((await create(['core', 'other-spell'])).status, 400);
    assert.equal((await create()).status, 201);
    assert.equal((await toggle('school', 'closed-source', true, 1)).status, 200);
    assert.equal((await create(['core', 'other-spell'])).status, 201);
    assert.equal(
      db.raw
        .prepare("SELECT COUNT(*) total FROM owner_audit WHERE action='content.availability'")
        .get().total,
      4,
    );
  } finally {
    db.close();
  }
});

test('a selection change during character creation rejects the write atomically', async () => {
  const { db, request } = await setup();
  try {
    seed(db);
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      db.raw.exec("INSERT INTO catalog_selection_flags VALUES('school','wind',0)");
      return batch(statements);
    };
    const create = await request('owner', '/api/characters', 'POST', creation);
    assert.equal(create.status, 409);
    assert.equal(db.raw.prepare('SELECT COUNT(*) total FROM characters').get().total, 3);
    assert.equal(db.raw.prepare('SELECT COUNT(*) total FROM owner_checks').get().total, 0);
  } finally {
    db.close();
  }
});

test('CURRENT learning uses the published pools, preserves learned ordinary spells and prevents cross-school Key learning', async () => {
  const { db, request } = await setup();
  try {
    seed(db);
    db.raw.exec(`
      INSERT INTO ruleset_content VALUES
        ('1.1','class','ranger','{"oria_pool":1,"senan_pool":1}'),
        ('1.1','spell','other-spell','{"pool":"sinan","learning_access":"public_pool","類型":"普通法術"}'),
        ('1.1','spell','tide-key','{"pool":"oria","learning_access":"school_only","類型":"關鍵法術"}');
    `);
    const create = (spell) =>
      request('owner', '/api/characters', 'POST', { ...creation, spells: ['core', spell] });
    assert.equal((await create('other-spell')).status, 201);
    assert.equal((await create('tide-key')).status, 400);
    db.raw.exec(`
      UPDATE ruleset_content SET payload=json_set(payload,'$.learning_access','school_only')
      WHERE content_id='other-spell';
      INSERT INTO character_spells VALUES('hero','other-spell');
    `);
    assert.equal((await create('other-spell')).status, 400);
    const retained = await request('owner', '/api/characters/hero/reselect', 'POST', {
      classId: 'ranger',
      schoolId: 'wind',
      version: 0,
      spells: ['core', 'other-spell'],
    });
    assert.equal(retained.status, 200);
  } finally {
    db.close();
  }
});

test('DM permission admits an individual ordinary spell through reselect while retaining capacity and learned records', async () => {
  const { db, request } = await setup();
  try {
    seed(db);
    db.raw.exec(`
      INSERT INTO ruleset_content VALUES
        ('1.1','class','ranger','{"oria_pool":1,"senan_pool":0}'),
        ('1.1','spell','other-spell','{"學派 ID":"closed-source","pool":"oria","learning_access":"school_only","exception":"dm_individual_permission","類型":"普通法術"}'),
        ('1.1','spell','tide-key','{"學派 ID":"closed-source","pool":"oria","learning_access":"school_only","exception":"not_allowed","類型":"關鍵法術"}');
      UPDATE characters SET sheet=json_set(sheet,'$._spellCapacityAdjustment',0) WHERE id='hero';
      INSERT INTO definitions(kind,id,payload) VALUES
        ('spell','more-wind','{"system_id":"more-wind","School":"wind"}');
    `);
    const url = '/api/characters/hero/spell-learning';
    const grant = {
      spellId: 'other-spell',
      version: 0,
      operationId: 'spell-permission-fixture',
      enabled: true,
    };
    assert.equal((await request('other', url)).status, 403);
    assert.equal((await request('owner', url, 'POST', grant)).status, 403);
    assert.equal((await request('dm', url, 'POST', { ...grant, spellId: 'tide-key' })).status, 409);
    const reselect = (version, spells) =>
      request('owner', '/api/characters/hero/reselect', 'POST', {
        classId: 'ranger',
        schoolId: 'wind',
        version,
        spells,
      });
    assert.equal((await reselect(0, ['core', 'other-spell'])).status, 400);
    assert.equal((await request('dm', url, 'POST', grant)).status, 200);
    assert.equal((await (await request('dm', url, 'POST', grant)).json()).replayed, true);
    assert.deepEqual(await (await request('owner', url)).json(), {
      version: 1,
      allowed: ['other-spell'],
    });
    const learned = () =>
      db.raw
        .prepare(
          "SELECT spell_id FROM character_spells WHERE character_id='hero' ORDER BY spell_id",
        )
        .all()
        .map(({ spell_id }) => spell_id);
    assert.deepEqual(learned(), ['core', 'option']);
    assert.equal((await reselect(0, ['core', 'other-spell'])).status, 409);
    assert.equal(
      (await reselect(1, ['core', 'other-spell', 'option', 'not-learned', 'more-wind'])).status,
      400,
    );
    assert.equal((await reselect(1, ['core', 'other-spell'])).status, 200);
    const revoke = { ...grant, version: 2, operationId: 'spell-permission-revoke', enabled: false };
    assert.equal((await request('dm', url, 'POST', revoke)).status, 200);
    assert.deepEqual(await (await request('owner', url)).json(), { version: 3, allowed: [] });
    assert.deepEqual(learned(), ['core', 'other-spell']);
  } finally {
    db.close();
  }
});
