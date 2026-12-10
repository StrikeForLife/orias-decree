import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './fixtures/api-fixture.mjs';

const rest = '/api/admin/rest',
  resource = '/api/characters/hero/resource',
  undo = '/api/characters/hero/undo';
const row = (db, id = 'hero') => db.raw.prepare('SELECT * FROM characters WHERE id=?').get(id);
const state = (db, id) => JSON.parse(row(db, id).state);
const patch = (db, values, id = 'hero') =>
  db.raw
    .prepare('UPDATE characters SET state=? WHERE id=?')
    .run(JSON.stringify({ ...state(db, id), ...values }), id);
const uses = { per_short_rest: { 'vanguard-swap': 1 }, per_long_rest: { apex: 1 } };

test('DM-only individual rests reset the correct frequency scopes and apply v1.1 long rest once', async () => {
  const { db, request } = await setup();
  try {
    const advances = {
      hp: -3,
      will: 0,
      temp: 4,
      wounds: [2],
      exhaustion: 3,
      deathSaves: { successes: 1, failures: 2, stable: false },
      restUses: uses,
    };
    patch(db, advances);
    const before = state(db);
    const short = {
      operationId: 'short-individual-1',
      command: { kind: 'rest', duration: 'short' },
    };
    assert.equal((await request('owner', resource, 'POST', short)).status, 403);
    assert.equal(
      (
        await request('dm', resource, 'POST', {
          ...short,
          command: { kind: 'rest', duration: 'invalid' },
        })
      ).status,
      400,
    );
    assert.equal((await request('dm', resource, 'POST', short)).status, 200);
    assert.deepEqual(state(db), { ...before, restUses: { ...uses, per_short_rest: {} } });
    const personal = await (await request('owner', '/api/bootstrap')).json();
    const companion = await (await request('other', '/api/bootstrap')).json();
    assert.deepEqual(personal.state.characters.hero.restUses, { ...uses, per_short_rest: {} });
    assert.equal(companion.state.characters.hero.restUses, undefined);

    patch(db, { restUses: uses });
    const long = { operationId: 'long-individual-1', command: { kind: 'rest', duration: 'long' } };
    assert.equal((await request('dm', resource, 'POST', long)).status, 200);
    assert.deepEqual(state(db), {
      ...before,
      hp: 15,
      will: 2,
      temp: 0,
      wounds: [],
      exhaustion: 2,
      deathSaves: { successes: 0, failures: 0, stable: false },
      restUses: { per_short_rest: {}, per_long_rest: {} },
    });
    patch(db, { temp: 2 });
    const replay = await request('dm', resource, 'POST', { ...long, command: { kind: 'rest' } });
    assert.equal((await replay.json()).replayed, true);
    assert.equal(state(db).exhaustion, 2);
    assert.equal(state(db).temp, 2);
  } finally {
    db.close();
  }
});

test('fatigue six records death; a party rest and a lower fatigue correction cannot revive the character', async () => {
  const { db, request } = await setup();
  try {
    patch(db, { exhaustion: 5, hp: -2, will: 0, wounds: [3], restUses: uses });
    const fatigue = { operationId: 'fatal-exhaustion', command: { kind: 'adjust', exhaustion: 6 } };
    assert.equal((await request('owner', resource, 'POST', fatigue)).status, 403);
    assert.equal((await request('dm', resource, 'POST', fatigue)).status, 200);
    assert.equal(state(db).dead, true);
    const before = row(db);
    const team = { campaignId: 'active', operationId: 'long-with-dead-1' };
    const response = await request('dm', rest, 'POST', team);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, count: 2, rested: 1, skippedDead: 1 });
    assert.deepEqual(row(db), before);
    assert.equal(
      (
        await request('dm', resource, 'POST', {
          operationId: 'fatigue-correction',
          command: { kind: 'adjust', exhaustion: 4 },
        })
      ).status,
      200,
    );
    assert.equal(state(db).dead, true);
    assert.equal(
      (
        await request('owner', resource, 'POST', {
          operationId: 'dead-stabilize',
          command: { kind: 'stabilize' },
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await request('dm', resource, 'POST', {
          operationId: 'dead-positive-hp',
          command: { kind: 'adjust', hp: 1 },
        })
      ).status,
      409,
    );
  } finally {
    db.close();
  }
});

test('party short rest preserves vitals, replay excludes a late joiner, and partial party undo is rejected', async () => {
  const { db, request } = await setup();
  try {
    patch(db, { hp: 9, will: 0, temp: 3, wounds: [2], exhaustion: 2, restUses: uses });
    const before = state(db);
    const action = { campaignId: 'active', operationId: 'party-short-fixed', duration: 'short' };
    const completed = await request('dm', rest, 'POST', action);
    assert.equal(completed.status, 200);
    assert.deepEqual(await completed.json(), { ok: true, count: 2, rested: 2, skippedDead: 0 });
    assert.deepEqual(state(db), { ...before, restUses: { ...uses, per_short_rest: {} } });
    db.raw
      .prepare(
        'INSERT INTO characters(id,campaign_id,owner_email,owner_user_id,sheet,state) VALUES(?,?,?,?,?,?)',
      )
      .run(
        'latehero',
        'active',
        'owner@example.invalid',
        'owner',
        row(db).sheet,
        JSON.stringify(before),
      );
    const late = row(db, 'latehero');
    assert.deepEqual(await (await request('dm', rest, 'POST', action)).json(), {
      ok: true,
      count: 2,
      rested: 2,
      skippedDead: 0,
      replayed: true,
    });
    assert.deepEqual(row(db, 'latehero'), late);
    assert.equal((await request('dm', rest, 'POST', { ...action, duration: 'long' })).status, 409);
    assert.equal(
      (await request('dm', undo, 'POST', { operationId: action.operationId + ':hero' })).status,
      409,
    );
  } finally {
    db.close();
  }
});

test('an empty party rest records an empty roster and does not affect a later joiner', async () => {
  const { db, request } = await setup();
  try {
    db.raw.exec("UPDATE characters SET campaign_id='old' WHERE campaign_id='active'");
    const action = { campaignId: 'active', operationId: 'empty-rest-123' };
    const before = await request('dm', rest, 'POST', action);
    assert.deepEqual(await before.json(), { ok: true, count: 0, rested: 0, skippedDead: 0 });
    db.raw.exec("UPDATE characters SET campaign_id='active' WHERE id='hero'");
    const expected = row(db);
    const again = await request('dm', rest, 'POST', action);
    assert.deepEqual(await again.json(), {
      ok: true,
      count: 0,
      rested: 0,
      skippedDead: 0,
      replayed: true,
    });
    assert.deepEqual(row(db), expected);
  } finally {
    db.close();
  }
});
