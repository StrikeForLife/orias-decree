import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './fixtures/api-fixture.mjs';

const statusPath = '/api/admin/character/status';
const payload = {
  id: 'hero',
  campaignId: 'active',
  active: false,
  version: 0,
  operationId: 'inactive-test-first',
};
const battlePath = '/api/battle';
const start = {
  campaignId: 'active',
  action: 'start',
  dc: 12,
  operationId: 'status-test-battle',
  participantIds: ['hero'],
};

test('DM can deactivate and restore a character while preserving its data and prior battle history', async () => {
  const { db, request } = await setup();
  try {
    db.raw.exec(`
      INSERT INTO site_owner VALUES (1,'owner',1);
      INSERT INTO session_notes(id,character_id,author_id,title,date,body)
        VALUES('note','hero','owner','Fixture','2026-12-09','PRIVATE NOTE');
      INSERT INTO character_weapons(character_id,weapon_id,quantity) VALUES('hero','test-gear',2);
      INSERT INTO character_spells VALUES('hero','test-spell');
      UPDATE characters SET state=json_set(state,'$.hp',7,'$.will',1) WHERE id='hero';
    `);
    const data = () =>
      db.raw
        .prepare(
          "SELECT sheet,state,owner_user_id,edit_spells,edit_class FROM characters WHERE id='hero'",
        )
        .get();
    const before = data();
    for (const actor of ['owner', 'reader', 'other']) {
      assert.equal((await request(actor, statusPath)).status, 403);
      assert.equal((await request(actor, statusPath, 'PATCH', payload)).status, 403);
    }
    assert.equal(
      (await request('dm', statusPath, 'PATCH', { ...payload, id: 'oldhero' })).status,
      404,
    );
    const opened = await request('dm', battlePath, 'POST', start);
    assert.equal(opened.status, 200);
    const { battle } = await opened.json();
    assert.equal((await request('dm', statusPath, 'PATCH', payload)).status, 409);
    assert.equal(
      (
        await request('dm', battlePath, 'POST', {
          campaignId: 'active',
          action: 'end',
          version: battle.version,
          battleId: battle.id,
          operationId: 'status-test-close',
        })
      ).status,
      200,
    );
    const changed = await request('dm', statusPath, 'PATCH', payload);
    assert.equal(changed.status, 200);
    assert.deepEqual(await changed.json(), { id: 'hero', active: false, version: 1 });
    assert.equal((await (await request('dm', statusPath, 'PATCH', payload)).json()).replayed, true);
    assert.equal(
      (await request('dm', statusPath, 'PATCH', { ...payload, active: true })).status,
      409,
    );
    assert.equal(
      (
        await request('dm', statusPath, 'PATCH', {
          ...payload,
          operationId: 'stale-restore',
          active: true,
        })
      ).status,
      409,
    );
    for (const who of ['owner', 'reader', 'dm']) {
      const bootstrap = await (await request(who, '/api/bootstrap')).json();
      assert(!bootstrap.data.character.some((entry) => entry.system_id === 'hero'));
      assert.equal(bootstrap.permissions.hero, undefined);
      assert.equal(bootstrap.state.notes.hero, undefined);
      assert.equal((await request(who, '/api/characters/hero/notes')).status, 404);
    }
    const inactive = await (await request('dm', statusPath)).json();
    assert.deepEqual(inactive.inactive, [{ id: 'hero', name: 'Hero', version: 1 }]);
    assert.equal(
      (await request('dm', battlePath, 'POST', { ...start, operationId: 'inactive-forged-roster' }))
        .status,
      409,
    );
    const rest = await request('dm', '/api/admin/rest', 'POST', {
      campaignId: 'active',
      operationId: 'inactive-rest-test',
    });
    assert.equal(rest.status, 200);
    assert.equal((await rest.json()).count, 1);
    assert.deepEqual(data(), before);
    const history = await (await request('dm', '/api/battle/history?battleId=' + battle.id)).json();
    assert.equal(history.participants[0].id, 'hero');
    const restored = await request('dm', statusPath, 'PATCH', {
      ...payload,
      operationId: 'reactivate-test',
      active: true,
      version: 1,
    });
    assert.equal(restored.status, 200);
    assert.deepEqual(data(), before);
    const recovered = await (await request('owner', '/api/bootstrap')).json();
    assert.equal(recovered.permissions.hero.version, 2);
    assert.equal(recovered.state.notes.hero[0].body, 'PRIVATE NOTE');
    const sheet = recovered.data.character.find((entry) => entry.system_id === 'hero');
    assert.equal(sheet.Weapons, 'test-gear , test-gear');
    assert.equal(sheet.Spells, 'test-spell');
    assert.equal(
      db.raw.prepare('SELECT count(*) total FROM character_activation_events').get().total,
      2,
    );
    assert.equal(
      (await request('dm', battlePath, 'POST', { ...start, operationId: 'restored-in-roster' }))
        .status,
      200,
    );
  } finally {
    db.close();
  }
});

test('deactivation rechecks battle membership and rejects a note write from a stale character page', async () => {
  const { db, request } = await setup();
  try {
    const batch = db.batch.bind(db);
    db.batch = async (writes) => {
      db.raw.exec(
        "INSERT INTO battle_sessions VALUES('raced','active','1.1',1,'initiative',12,0,0,NULL); INSERT INTO battle_participants(battle_id,character_id) VALUES('raced','hero')",
      );
      return batch(writes);
    };
    assert.equal((await request('dm', statusPath, 'PATCH', payload)).status, 409);
    assert.equal(
      db.raw.prepare("SELECT is_active FROM characters WHERE id='hero'").get().is_active,
      1,
    );
    assert.equal(
      db.raw.prepare('SELECT count(*) total FROM character_activation_events').get().total,
      0,
    );
    db.batch = batch;
    const prepare = db.prepare.bind(db);
    db.prepare = (sql) => {
      if (sql.startsWith('INSERT INTO session_notes'))
        db.raw.exec("UPDATE characters SET is_active=0,version=version+1 WHERE id='hero'");
      return prepare(sql);
    };
    const note = await request('owner', '/api/characters/hero/notes', 'POST', {
      id: 'stale-note',
      title: 'Stale',
      date: '2026-12-09',
      body: 'stale',
    });
    assert.equal(note.status, 409);
    assert.equal(db.raw.prepare('SELECT count(*) total FROM session_notes').get().total, 0);
  } finally {
    db.close();
  }
});
