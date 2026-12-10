import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './fixtures/api-fixture.mjs';
import { addCampaignDefinitions } from './fixtures/campaign-definitions.mjs';
import { addBeliefEvidence } from './fixtures/belief-evidence.mjs';

const path = '/api/characters/hero/beliefs';
const input = {
  action: 'request',
  beliefId: 'other-faith',
  version: 0,
  operationId: 'belief-application',
};

test('permanent ordinary spells across schools qualify for application and DM approval only', async () => {
  const { db, request } = await setup();
  try {
    addCampaignDefinitions(db);
    addBeliefEvidence(db.raw);
    const send = (who, body) => request(who, path, 'POST', body);
    const snapshot = () =>
      db.raw.prepare("SELECT sheet,state,version FROM characters WHERE id='hero'").get();
    const status = (who = 'owner') => request(who, path);
    const before = snapshot();
    assert.equal((await status('other')).status, 403);
    assert.equal((await status('reader')).status, 403);
    const view = await (await status()).json();
    assert.deepEqual(view.options.find(({ id }) => id === 'other-faith').qualifyingSpells, [
      'mist-walk',
      'shore-echo',
    ]);
    assert.equal((await send('owner', { ...input, action: 'grant' })).status, 403);
    assert.equal((await send('owner', { ...input, beliefId: 'locked-faith' })).status, 409);
    assert.equal(
      (
        await request('owner', '/api/characters/hero/loadout', 'PATCH', {
          version: 0,
          beliefs: ['faith', 'other-faith'],
        })
      ).status,
      400,
    );
    db.raw.exec("DELETE FROM character_spells WHERE character_id='hero' AND spell_id='shore-echo'");
    assert.equal((await send('owner', input)).status, 409);
    db.raw.exec("INSERT INTO character_spells VALUES('hero','shore-echo')");
    assert.equal((await send('owner', input)).status, 200);
    assert.equal((await (await send('owner', input)).json()).replayed, true);
    assert.deepEqual(snapshot(), before);
    const approve = {
      ...input,
      action: 'approve',
      operationId: 'belief-approve-request',
      requestId: input.operationId,
    };
    assert.equal((await send('owner', approve)).status, 403);
    db.raw.exec("DELETE FROM character_spells WHERE character_id='hero' AND spell_id='shore-echo'");
    assert.equal((await send('dm', approve)).status, 409);
    db.raw.exec("INSERT INTO character_spells VALUES('hero','shore-echo')");
    assert.equal((await send('dm', approve)).status, 200);
    assert.equal(snapshot().state, before.state);
    assert.deepEqual(
      db.raw
        .prepare(
          "SELECT belief_id FROM character_beliefs WHERE character_id='hero' ORDER BY ordinal",
        )
        .all()
        .map(({ belief_id }) => belief_id),
      ['faith', 'other-faith'],
    );
    db.raw.exec("DELETE FROM character_spells WHERE character_id='hero'");
    assert.equal(
      (
        await request('dm', '/api/characters/hero/loadout', 'PATCH', {
          version: 1,
          beliefs: ['faith'],
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request('owner', '/api/characters/hero/loadout', 'PATCH', {
          version: 1,
          beliefs: ['faith'],
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await send('dm', {
          action: 'grant',
          beliefId: 'other-faith',
          operationId: 'belief-story-grant',
          version: 2,
        })
      ).status,
      200,
    );
    assert.equal((await (await status()).json()).pending.length, 0);
  } finally {
    db.close();
  }
});

test('an evidence change before commit leaves no pending request or receipt', async () => {
  const { db, request } = await setup();
  try {
    addCampaignDefinitions(db);
    addBeliefEvidence(db.raw);
    const batch = db.batch.bind(db);
    db.batch = (statements) => {
      db.raw.exec(
        "DELETE FROM character_spells WHERE character_id='hero' AND spell_id='shore-echo'",
      );
      return batch(statements);
    };
    assert.equal((await request('owner', path, 'POST', input)).status, 409);
    assert.equal(db.raw.prepare('SELECT count(*) n FROM character_belief_requests').get().n, 0);
    assert.equal(db.raw.prepare('SELECT count(*) n FROM operations').get().n, 0);
  } finally {
    db.close();
  }
});

test('staged CURRENT replaces legacy school-to-belief mappings for application evidence', async () => {
  const { db, request } = await setup();
  try {
    addCampaignDefinitions(db);
    addBeliefEvidence(db.raw);
    db.raw.exec(`
      INSERT INTO ruleset_releases VALUES('1.1',printf('%064d',7));
      INSERT INTO ruleset_content VALUES
        ('1.1','school','mist','{}'),('1.1','school','shore','{}'),
        ('1.1','spell','mist-walk','{}'),('1.1','spell','shore-echo','{}'),
        ('1.1','belief','faith','{}'),('1.1','belief','other-faith','{}');
      INSERT INTO ruleset_links VALUES
        ('1.1','spell','mist-walk','school','school','mist'),
        ('1.1','spell','shore-echo','school','school','shore'),
        ('1.1','school','mist','initial_belief','belief','other-faith'),
        ('1.1','school','shore','initial_belief','belief','faith');
    `);
    assert.equal((await request('owner', path, 'POST', input)).status, 409);
    db.raw.exec("UPDATE ruleset_links SET target_id='other-faith' WHERE source_id='shore'");
    assert.equal((await request('owner', path, 'POST', input)).status, 200);
  } finally {
    db.close();
  }
});
