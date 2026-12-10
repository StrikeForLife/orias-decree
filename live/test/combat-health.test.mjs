import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './fixtures/api-fixture.mjs';

const resource = '/api/characters/hero/resource';
const row = (db) => db.raw.prepare("SELECT state,version FROM characters WHERE id='hero'").get();
const seed = (db, state) =>
  db.raw
    .prepare("UPDATE characters SET state=? WHERE id='hero'")
    .run(JSON.stringify({ ...JSON.parse(row(db).state), ...state }));
const use = (request, operationId, command, version, actor = 'owner') =>
  request(actor, resource, 'POST', { operationId, command, version });

test('mixed damage rounds each type before absorbing with the single shield and then splits the wound down', async () => {
  const { db, request } = await setup();
  try {
    assert.equal(
      (
        await use(request, 'replace-nine', {
          kind: 'temp',
          amount: 9,
          mode: 'replace',
          source: '先前效果',
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await use(request, 'replace-two', {
          kind: 'temp',
          amount: 2,
          mode: 'replace',
          source: '新護盾',
        })
      ).status,
      200,
    );
    assert.equal(JSON.parse(row(db).state).temp, 2);
    assert.equal(JSON.parse(row(db).state).tempSource, '新護盾');
    const response = await use(request, 'two-damage-types', {
      kind: 'damage',
      parts: [
        { type: '火焰', amount: 3.9 },
        { type: '寒冷', amount: 3.9 },
      ],
      exempt: false,
    });
    assert.equal(response.status, 200);
    const { state } = await response.json();
    assert.equal(state.hp, 12);
    assert.equal(state.temp, 0);
    assert.equal(state.tempSource, undefined);
    assert.deepEqual(state.wounds, [1]);
    const previous = row(db);
    assert.equal(
      (
        await use(request, 'duplicate-damage-type', {
          kind: 'damage',
          parts: [
            { type: '火焰', amount: 4 },
            { type: ' 火焰 ', amount: 5 },
          ],
          exempt: false,
        })
      ).status,
      400,
    );
    assert.deepEqual(row(db), previous);
  } finally {
    db.close();
  }
});

test('instant death compares the immediate loss; settled wounds and critical hits add failures independently', async () => {
  const { db, request } = await setup();
  try {
    seed(db, { hp: 2, temp: 0, wounds: [] });
    const split = await use(request, 'not-instant-death', {
      kind: 'damage',
      amount: 24,
      exempt: false,
    });
    const afterHit = (await split.json()).state;
    assert.equal(afterHit.hp, -14);
    assert.deepEqual(afterHit.wounds, [8]);
    assert.equal(afterHit.dead, undefined);
    const settle = await use(request, 'settle-split-loss', { kind: 'settle', index: 0 }, 1);
    assert.equal((await settle.json()).state.deathSaves.failures, 1);
    const critical = await use(request, 'downed-critical', {
      kind: 'damage',
      amount: 2,
      exempt: true,
      critical: true,
    });
    assert.equal((await critical.json()).state.dead, true);

    seed(db, {
      hp: 2,
      temp: 0,
      wounds: [],
      dead: false,
      deathSaves: { successes: 0, failures: 0, stable: false },
    });
    const fatal = await use(request, 'fatal-exact-overage', {
      kind: 'damage',
      amount: 17,
      exempt: true,
    });
    assert.equal((await fatal.json()).state.dead, true);
  } finally {
    db.close();
  }
});

test('manual death saves respect permissions, replay, version, stability, natural rolls and wound care', async () => {
  const { db, request } = await setup();
  try {
    seed(db, { hp: 0, wounds: [2, 4] });
    const record = (operationId, roll, version, actor) =>
      use(request, operationId, { kind: 'deathSave', roll }, version, actor);
    assert.equal((await record('other-actor-save', 20, 0, 'other')).status, 403);
    assert.equal((await record('missing-save-version', 10)).status, 400);
    const first = await record('first-natural-one', 1, 0);
    assert.equal((await first.json()).state.deathSaves.failures, 2);
    assert.equal((await (await record('first-natural-one', 1, 0)).json()).replayed, true);
    assert.equal((await record('stale-rolled-save', 20, 0)).status, 409);
    for (let version = 1; version <= 3; version++)
      assert.equal((await record('successful-roll-' + version, 12, version)).status, 200);
    const stable = JSON.parse(row(db).state);
    assert.equal(stable.hp, 0);
    assert.deepEqual(stable.deathSaves, { successes: 0, failures: 0, stable: true });
    assert.equal((await record('already-stable', 20, 4)).status, 409);
    await use(request, 'hit-breaks-stability', { kind: 'damage', amount: 3, exempt: true });
    assert.deepEqual(JSON.parse(row(db).state).deathSaves, {
      successes: 0,
      failures: 1,
      stable: false,
    });
    const natural = await record('natural-twenty', 20, 5);
    const revived = (await natural.json()).state;
    assert.equal(revived.hp, 1);
    assert.deepEqual(revived.wounds, [2, 4]);
    assert.deepEqual(revived.deathSaves, { successes: 0, failures: 0, stable: false });

    seed(db, { hp: -3, deathSaves: { successes: 1, failures: 1, stable: false } });
    const stopped = (
      await (await use(request, 'complete-wound-care', { kind: 'stabilize' })).json()
    ).state;
    assert.equal(stopped.hp, 2);
    assert.deepEqual(stopped.wounds, []);
    assert.deepEqual(stopped.deathSaves, { successes: 0, failures: 0, stable: false });
  } finally {
    db.close();
  }
});

test('settling a stale wound selection does not consume a different wound', async () => {
  const { db, request } = await setup();
  try {
    seed(db, { wounds: [2, 4] });
    assert.equal(
      (await use(request, 'settle-first-fresh', { kind: 'settle', index: 0 }, 0)).status,
      200,
    );
    const previous = row(db);
    assert.equal(
      (await use(request, 'settle-first-stale', { kind: 'settle', index: 0 }, 0)).status,
      409,
    );
    assert.deepEqual(row(db), previous);
    assert.deepEqual(JSON.parse(row(db).state).wounds, [4]);
  } finally {
    db.close();
  }
});
