import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './fixtures/api-fixture.mjs';

test('enchantments enforce source and recipient costs, single use, phase expiry and permanent-learning isolation', async () => {
  const { db, request } = await setup();
  try {
    db.raw.exec(`
      UPDATE characters SET sheet=json_set(sheet,'$.Class','e6ce0897','$.School','ember','$.Level',6,'$.Intelligence',3) WHERE id='hero';
      INSERT INTO definitions(kind,id,payload) VALUES('spell','e06b6305','{"system_id":"e06b6305","School":"ember"}');
      INSERT INTO character_spells VALUES('hero','e06b6305');
      INSERT INTO ruleset_releases VALUES('1.1',printf('%064d',9));
      INSERT INTO ruleset_content VALUES('1.1','spell','e06b6305','{"法術名稱":"熾焰附靈術"}'),
        ('1.1','school','ember','{}');
      INSERT INTO ruleset_links VALUES('1.1','school','ember','key_spell','spell','e06b6305');
      INSERT INTO ruleset_actions VALUES('1.1','spell','e06b6305','cast','primary','caster','caster','caster',
        1,0,1,0,0,0,NULL,'per_activation',NULL,'normal_cast','none',NULL,NULL,'{}');
    `);
    let battle,
      seq = 0,
      view;
    const post = async (action, fields = {}, actor = 'dm', status = 200) => {
      const operationId = 'medium-qa-' + ++seq;
      const body = {
        action,
        campaignId: 'active',
        operationId,
        ...(battle && { battleId: battle.id, version: battle.version }),
        ...fields,
      };
      const response = await request(actor, '/api/battle', 'POST', body);
      assert.equal(response.status, status, response.ok ? undefined : await response.text());
      if (response.ok) {
        view = await response.json();
        battle = view.battle;
      }
      return body;
    };
    const opening = async () => {
      await post('start', { dc: 10, participantIds: ['hero', 'otherhero'] });
      await post('initiative', {
        entries: [
          { id: 'hero', total: 10 },
          { id: 'otherhero', total: 12 },
        ],
      });
      await post('advance');
    };
    const info = (role, characterId) =>
      request(role, '/api/battle/actions?characterId=' + characterId);
    const source = {
      characterId: 'hero',
      recipientId: 'otherhero',
      spellId: 'e06b6305',
      confirmed: true,
    };
    const member = (id) => view.participants.find((entry) => entry.id === id);
    await opening();
    await post('enchant', { ...source, type: 'sealed' }, 'other', 403);
    const seal = await post('enchant', { ...source, type: 'sealed' }, 'owner');
    assert.equal(member('hero').resources.ap, 2);
    const spare = await post('enchant', { ...source, type: 'sealed' }, 'owner');
    await post('enchant', { ...source, type: 'sealed' }, 'owner', 409);
    assert.equal((await info('owner', 'otherhero')).status, 403);
    const other = await (await info('other', 'otherhero')).json();
    assert.equal(other.enchantments.media[0].dc, 15);
    assert.equal(
      other.options.some(({ contentId }) => contentId === source.spellId),
      false,
    );
    await post(
      'activateEnchantment',
      { characterId: 'hero', mediumId: seal.operationId, confirmed: true },
      'owner',
      409,
    );
    const use = await post(
      'activateEnchantment',
      { characterId: 'otherhero', mediumId: seal.operationId, confirmed: true },
      'other',
    );
    assert.equal(member('otherhero').resources.ap, 1);
    assert.equal(member('otherhero').resources.cast, 0);
    assert.equal(
      (await (await request('other', '/api/battle', 'POST', use)).json()).replayed,
      true,
    );
    await post(
      'activateEnchantment',
      { characterId: 'otherhero', mediumId: seal.operationId, confirmed: true },
      'other',
      409,
    );
    const first = await post('enchant', { ...source, type: 'primed' }, 'owner');
    assert.equal(member('hero').resources.ap, 1);
    assert.equal(member('hero').resources.cast, 0);
    assert.equal(member('otherhero').resources.ba, 1);
    await post('advance');
    await post('advance');
    await post(
      'activateEnchantment',
      { characterId: 'otherhero', mediumId: first.operationId, confirmed: true },
      'other',
    );
    assert.equal(member('otherhero').resources.ba, 0);
    assert.equal(member('otherhero').resources.cast, 1);
    const second = await post('enchant', { ...source, type: 'primed' }, 'owner');
    for (let i = 0; i < 4; i++) await post('advance');
    await post(
      'activateEnchantment',
      { characterId: 'otherhero', mediumId: second.operationId, confirmed: true },
      'other',
      409,
    );
    const held = db.raw
      .prepare("SELECT count(*) AS n FROM character_spells WHERE character_id='otherhero'")
      .get().n;
    assert.equal(held, 0);
    const log = await (await request('dm', '/api/battle/history?battleId=' + battle.id)).json();
    assert.deepEqual(
      log.events
        .filter(({ action }) => action === 'activateEnchantment')
        .map(({ characterId, enchantment }) => [characterId, enchantment.type, enchantment.dc])
        .sort((a, b) => a[1].localeCompare(b[1])),
      [
        ['otherhero', 'primed', 15],
        ['otherhero', 'sealed', 15],
      ],
    );
    await post('end');
    await opening();
    await post('enchant', { ...source, type: 'sealed' }, 'owner', 409);
    assert.equal(
      (
        await request('dm', '/api/characters/hero/resource', 'POST', {
          operationId: 'medium-short-rest',
          command: { kind: 'rest', duration: 'short' },
        })
      ).status,
      200,
    );
    const retained = await post('enchant', { ...source, type: 'sealed' }, 'owner');
    await post('end');
    await opening();
    await post(
      'activateEnchantment',
      { characterId: 'otherhero', mediumId: retained.operationId, confirmed: true },
      'other',
    );
    db.raw.exec(`
      INSERT INTO definitions(kind,id,payload) VALUES('spell','b1cb79ed','{"system_id":"b1cb79ed","School":"ember"}');
      INSERT INTO character_spells VALUES('hero','b1cb79ed');
      INSERT INTO ruleset_content VALUES('1.1','spell','b1cb79ed','{"法術名稱":"伺服附能"}');
      INSERT INTO ruleset_actions VALUES('1.1','spell','b1cb79ed','cast','primary','caster','caster','original_artificer',
        0,0,0,0,1,0,NULL,'per_activation',NULL,'normal_cast','none',NULL,NULL,'{}');
    `);
    const rest = (id, suffix) =>
      request('dm', '/api/characters/' + id + '/resource', 'POST', {
        operationId: 'resonance-rest-' + suffix,
        command: { kind: 'rest', duration: 'short' },
      });
    const resonate = (id, trigger, actor, status) =>
      post(
        'resonate',
        {
          characterId: id,
          trigger,
          mode: 'assault',
          confirmed: true,
        },
        actor,
        status,
      );
    const servo = (recipientId, type = 'sealed') =>
      post(
        'enchant',
        { ...source, recipientId, type, spellId: 'b1cb79ed', mode: '強襲超頻' },
        'owner',
      );
    const activate = (id, op, actor) =>
      post(
        'activateEnchantment',
        {
          characterId: id,
          mediumId: op.operationId,
          confirmed: true,
        },
        actor,
      );
    await resonate('otherhero', 1, 'other', 409);
    await activate('otherhero', await servo('otherhero', 'primed'), 'other');
    await resonate('otherhero', 1, 'other', 409);
    await post(
      'discardEnchantment',
      { characterId: 'hero', mediumId: spare.operationId, confirmed: true },
      'owner',
    );
    assert.equal((await rest('hero', 'caster')).status, 200);
    const sealedOther = await servo('otherhero');
    const sealedSelf = await servo('hero');
    await post('advance');
    await post('advance');
    await activate('otherhero', sealedOther, 'other');
    await activate('hero', sealedSelf, 'owner');
    await post('advance');
    const useResonance = await resonate('otherhero', 1, 'other');
    assert.equal(member('otherhero').resources.reaction, 0);
    assert.equal(
      (await (await request('other', '/api/battle', 'POST', useResonance)).json()).replayed,
      true,
    );
    await resonate('hero', 1, 'owner', 409);
    assert.equal(member('hero').resources.reaction, 1);
    await resonate('hero', 2, 'owner');
    await post('advance');
    assert.equal((await rest('hero', 'to-reseal')).status, 200);
    await activate('otherhero', await servo('otherhero'), 'other');
    await resonate('otherhero', 3, 'other', 409);
    const current = async () =>
      (await (await info('other', 'otherhero')).json()).enchantments.resonance;
    assert.deepEqual(await current(), { used: true });
    assert.equal((await rest('otherhero', 'recipient')).status, 200);
    assert.equal(await current(), null);
    await resonate('otherhero', 3, 'other', 409);
    const duplex = { ...source, type: 'duplex' };
    await post('enchant', duplex, 'owner', 409);
    db.raw.exec(
      "UPDATE characters SET sheet=json_set(sheet,'$.Level',7),version=version+1 WHERE id='hero'",
    );
    const split = { ...source, type: 'split', secondRecipientId: 'hero' };
    await post('enchant', { ...split, secondRecipientId: 'otherhero' }, 'owner', 400);
    await post('enchant', split, 'owner');
    assert.equal(member('hero').resources.ap, 1);
    assert.equal(member('hero').resources.cast, 0);
    await post('enchant', duplex, 'owner', 409);
    assert.equal((await rest('hero', 'duplex')).status, 200);
    await post('advance');
    await post('advance');
    const staged = await post('enchant', duplex, 'owner');
    const secondActivation = {
      characterId: 'otherhero',
      mediumId: staged.operationId,
      confirmed: true,
    };
    await post('activateDuplex', secondActivation, 'other', 409);
    await post('endDuplexFirst', { ...secondActivation, characterId: 'hero' }, 'owner', 409);
    await post('endDuplexFirst', secondActivation, 'other');
    await post('advance');
    await post('activateDuplex', secondActivation, 'other', 409);
    await post('advance');
    const completed = await post('activateDuplex', secondActivation, 'other');
    const replay = await request('other', '/api/battle', 'POST', completed);
    assert.equal((await replay.json()).replayed, true);
    assert.equal(member('otherhero').resources.ba, 0);
    assert.equal(member('otherhero').resources.cast, 1);
    await post('activateDuplex', secondActivation, 'other', 409);
    const duplexLog = await (
      await request('dm', '/api/battle/history?battleId=' + battle.id)
    ).json();
    assert.equal(
      duplexLog.events.find(({ action }) => action === 'activateDuplex').enchantment.cast,
      false,
    );
    assert.equal((await rest('hero', 'duplex-expiry')).status, 200);
    const pending = await post('enchant', duplex, 'owner');
    const overdue = { ...secondActivation, mediumId: pending.operationId };
    await post('endDuplexFirst', overdue, 'other');
    for (let n = 0; n < 4; n++) await post('advance');
    await post('activateDuplex', overdue, 'other', 409);
  } finally {
    db.close();
  }
});
