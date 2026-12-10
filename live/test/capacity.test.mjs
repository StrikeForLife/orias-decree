import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spellCapacity } from '../../dist/rules.mjs';
import { setup } from './fixtures/api-fixture.mjs';

const field = 'Available Spell Slots',
  soldier = '0256f63b',
  folklorist = '52e1db22',
  settings = '/api/admin/character';
const base = {
  Strength: 4,
  Dexterity: 3,
  Constitution: -3,
  Intelligence: 2,
  Wisdom: 1,
  Charisma: 1,
};
const growth = Object.fromEntries(Object.keys(base).map((key) => [key, 0]));
const ids = (prefix, count) => Array.from({ length: count }, (_, index) => prefix + index);
const sheet = (db, id) =>
  JSON.parse(db.raw.prepare('SELECT sheet FROM characters WHERE id=?').get(id).sheet);
const learned = (db, id) =>
  db.raw
    .prepare('SELECT spell_id FROM character_spells WHERE character_id=? ORDER BY spell_id')
    .all(id)
    .map(({ spell_id }) => spell_id);

function addClasses(db) {
  const insert = db.raw.prepare('INSERT INTO definitions(kind,id,payload) VALUES(?,?,?)'),
    add = (kind, id, fields) => insert.run(kind, id, JSON.stringify({ system_id: id, ...fields }));
  add('background', 'origin', { Name: '測試出身' });
  for (const [id, name, school] of [
    [soldier, '野戰兵', 'soldier-school'],
    [folklorist, '民俗法使', 'folklorist-school'],
  ]) {
    add('class', id, { 'Class Name (Chinese)': name });
    add('school', school, {
      'School Name (Chinese)': school,
      Class: id,
      'Main Spell': school + '0',
    });
    for (const key of ids(school, 8))
      add('spell', key, { 'Spell Name (Chinese)': key, School: school });
  }
}

test('v1.1 spell capacity follows the verified class and level progression', () => {
  const totals = (classId) =>
    Array.from(
      { length: 8 },
      (_, i) => spellCapacity({ _spellCapacityAdjustment: 0 }, i + 1, classId).total,
    );
  assert.deepEqual(totals('ranger'), [4, 4, 5, 5, 6, 6, 7, 7]);
  assert.deepEqual(totals(soldier), [5, 5, 6, 6, 7, 7, 8, 8]);
  assert.deepEqual(totals(folklorist), [5, 5, 6, 6, 8, 8, 9, 9]);
});

test('new characters use their class bonus and keep DM adjustment across level and class changes', async () => {
  const { db, request } = await setup();
  try {
    addClasses(db);
    const create = {
      name: '測試角色',
      classId: folklorist,
      schoolId: 'folklorist-school',
      backgroundId: 'origin',
      base,
      spells: ids('folklorist-school', 5),
    };
    assert.equal(
      (
        await request('owner', '/api/characters', 'POST', {
          ...create,
          spells: ids('folklorist-school', 6),
        })
      ).status,
      400,
    );
    const created = await request('owner', '/api/characters', 'POST', create);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.equal(sheet(db, id)[field], '5');
    assert.equal(
      (
        await request('dm', settings, 'PATCH', {
          id,
          version: 0,
          level: 5,
          capacityAdjustment: 2,
          editClass: true,
        })
      ).status,
      200,
    );
    assert.equal(sheet(db, id)[field], '10');
    assert.equal(
      (
        await request('owner', `/api/characters/${id}/reselect`, 'POST', {
          version: 1,
          classId: soldier,
          schoolId: 'soldier-school',
          spells: ['soldier-school0'],
        })
      ).status,
      200,
    );
    assert.equal(sheet(db, id)[field], '9');
    assert.equal(sheet(db, id)._spellCapacityAdjustment, 2);
  } finally {
    db.close();
  }
});

test('legacy totals stay pending and an explicit reduction keeps learned spells without allowing new overage', async () => {
  const { db, request } = await setup();
  try {
    addClasses(db);
    db.raw.exec(
      "UPDATE characters SET sheet=json_set(sheet,'$.Class','0256f63b','$.School','soldier-school') WHERE id='hero'",
    );
    const original = ids('soldier-school', 6);
    const insert = db.raw.prepare("INSERT INTO character_spells VALUES('hero',?)");
    for (const id of original) insert.run(id);
    assert.equal(
      (await request('dm', settings, 'PATCH', { id: 'hero', version: 0, level: 5, slots: 4 }))
        .status,
      200,
    );
    assert.equal(sheet(db, 'hero')[field], '4');
    assert.equal(sheet(db, 'hero')._spellCapacityAdjustment, undefined);
    assert.equal(
      (
        await request('dm', settings, 'PATCH', {
          id: 'hero',
          version: 1,
          level: 1,
          capacityAdjustment: 0,
          editSpells: true,
        })
      ).status,
      200,
    );
    assert.equal(sheet(db, 'hero')[field], '5');
    assert.deepEqual(learned(db, 'hero'), original);
    const proposal = { version: 2, classId: soldier, schoolId: 'soldier-school' };
    assert.equal(
      (
        await request('owner', '/api/characters/hero/reselect', 'POST', {
          ...proposal,
          spells: [...original.slice(0, 5), 'soldier-school7'],
        })
      ).status,
      400,
    );
    assert.deepEqual(learned(db, 'hero'), original);
    assert.equal(
      (
        await request('owner', '/api/characters/hero/reselect', 'POST', {
          ...proposal,
          spells: original,
        })
      ).status,
      200,
    );
    assert.deepEqual(learned(db, 'hero'), original);
  } finally {
    db.close();
  }
});

test('only the DM can award growth points, only the player can spend them, and removing spent points fails atomically', async () => {
  const { db, request } = await setup();
  try {
    const raw = db.raw.prepare("UPDATE characters SET sheet=? WHERE id='hero'");
    raw.run(JSON.stringify({ ...sheet(db, 'hero'), _baseStats: base, _growth: growth }));
    const award = { id: 'hero', version: 0, extraGrowthPoints: 8 };
    assert.equal((await request('owner', settings, 'PATCH', award)).status, 403);
    assert.equal((await request('dm', settings, 'PATCH', award)).status, 200);
    const spend = { version: 1, growth: { ...growth, Constitution: 8 } };
    assert.equal((await request('dm', '/api/characters/hero/growth', 'POST', spend)).status, 403);
    assert.equal(
      (await request('owner', '/api/characters/hero/growth', 'POST', spend)).status,
      200,
    );
    assert.equal(sheet(db, 'hero').Constitution, '5');
    assert.equal(
      (
        await request('dm', settings, 'PATCH', {
          id: 'hero',
          version: 2,
          extraGrowthPoints: 7,
          editSpells: true,
        })
      ).status,
      409,
    );
    assert.equal(sheet(db, 'hero')._extraGrowthPoints, 8);
    assert.equal(
      db.raw.prepare("SELECT edit_spells FROM characters WHERE id='hero'").get().edit_spells,
      0,
    );
  } finally {
    db.close();
  }
});
