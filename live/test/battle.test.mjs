import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './fixtures/api-fixture.mjs';
import { addBattleActions } from './fixtures/battle-actions.mjs';

const path = '/api/battle';
const post = (request, operationId, fields, actor = 'dm', headers) =>
  request(actor, path, 'POST', { campaignId: 'active', operationId, ...fields }, headers);
const startFields = { action: 'start', dc: 14, participantIds: ['hero', 'otherhero'] };
const transition = (battle, action, extra) => ({
  action,
  battleId: battle.id,
  version: battle.version,
  ...extra,
});

test('battle prayers use an acquired belief, charge once and omit private request text', async () => {
  const { db, request } = await setup();
  try {
    const belief = db.raw.prepare("INSERT INTO definitions(kind,id,payload) VALUES('beliefs',?,?)");
    belief.run('test-faith', JSON.stringify({ Name: '晨光' }));
    belief.run('foreign-faith', JSON.stringify({ Name: '暮色' }));
    db.raw.exec(
      "UPDATE characters SET sheet=json_set(sheet,'$.Beliefs','test-faith') WHERE id IN ('hero','otherhero')",
    );
    let view = await (await post(request, 'test-prayer-start', startFields)).json();
    let seq = 0;
    async function change(action, fields, actor, expected = 200) {
      const response = await post(
        request,
        'test-prayer-' + seq++,
        transition(view.battle, action, fields),
        actor,
      );
      assert.equal(response.status, expected);
      if (expected === 200) view = await response.json();
    }
    await change('initiative', {
      entries: [
        { id: 'hero', total: 14 },
        { id: 'otherhero', total: 14 },
      ],
    });
    await change('advance');
    const pray = {
      characterId: 'hero',
      beliefId: 'test-faith',
      confirmed: true,
    };
    const options = await (await request('owner', '/api/battle/actions?characterId=hero')).json();
    assert.deepEqual(
      options.beliefs.map(({ id }) => id),
      ['test-faith'],
    );
    assert.equal(
      (
        await request('owner', '/api/characters/hero/resource', 'POST', {
          operationId: 'legacy-prayer-bypass',
          command: { kind: 'pray', beliefId: 'test-faith', confirmed: true },
        })
      ).status,
      409,
    );
    await change('pray', { ...pray, beliefId: 'foreign-faith' }, 'owner', 409);
    await change('pray', pray, 'other', 403);
    await change('pray', { ...pray, confirmed: false }, 'owner', 400);
    const submitted = transition(view.battle, 'pray', { ...pray, petition: 'PRIVATE-PRAYER' });
    const attempt = await post(request, 'test-prayer-first', submitted, 'owner');
    assert.equal(attempt.status, 200);
    view = await attempt.json();
    const saved = db.raw
      .prepare("SELECT request,result FROM battle_events WHERE operation_id='test-prayer-first'")
      .get();
    assert.deepEqual(JSON.parse(saved.request), {
      action: 'pray',
      battleId: submitted.battleId,
      version: submitted.version,
      ...pray,
    });
    assert(!JSON.stringify({ saved, view }).includes('PRIVATE-PRAYER'));
    assert.equal(view.participants[0].will, 1);
    assert.equal(view.participants[0].resources.ap, 1);
    assert.equal(view.participants[0].resources.cast, 1);
    assert.equal(view.participants[0].resourceDetails.prayer.remaining, 0);
    assert.equal(
      (await (await post(request, 'test-prayer-first', submitted, 'owner')).json()).replayed,
      true,
    );
    assert.equal((await (await request('other', path)).json()).participants[0].prayer, null);
    await change('pray', { ...pray, characterId: 'otherhero' }, 'other');
    assert.equal(view.participants[1].resources.ap, 1);
    await change('advance');
    await change(
      'prayerResult',
      { characterId: 'otherhero', prayerId: view.participants[1].prayer.id, total: 9 },
      'other',
    );
    await change('advance');
    assert.equal(view.participants[0].prayer.id, 'test-prayer-first');
    await change(
      'prayerResult',
      { characterId: 'hero', prayerId: 'test-prayer-first', total: 8 },
      'owner',
    );
    assert.equal(view.participants[0].prayer.success, false);
    assert.equal(view.participants[0].will, 1);
    await change('pray', pray, 'owner');
    const second = view.participants[0].prayer.id;
    await change('prayerResult', { characterId: 'hero', prayerId: second, total: 9 }, 'owner');
    await change('pray', pray, 'owner', 409);
    assert.equal(view.participants[0].will, 0);
    const timeline = await (
      await request('dm', '/api/battle/history?battleId=' + view.battle.id)
    ).json();
    assert.equal(timeline.events.filter(({ action }) => action === 'pray').length, 3);
    assert.equal(
      timeline.events.find(({ action }) => action === 'prayerResult').prayer.success,
      true,
    );
    assert(!JSON.stringify(timeline).includes('PRIVATE-PRAYER'));
  } finally {
    db.close();
  }
});

test('cross-battle analysis distinguishes executed casts and reports only evidenced resource availability', async () => {
  const { db, request } = await setup();
  try {
    addBattleActions(db.raw);
    const analysis = '/api/battle/analysis';
    const resource = (operationId, command) =>
      request('owner', '/api/characters/hero/resource', 'POST', { operationId, command });
    db.raw.exec(
      "INSERT INTO battle_sessions VALUES('old-summary','active','1.1',1,'ended',14,0,1,2),('foreign-summary','old','1.1',1,'ended',14,0,1,2); INSERT INTO battle_participants(battle_id,character_id) VALUES('old-summary','hero')",
    );
    let { battle } = await (await post(request, 'analysis-start', startFields)).json();
    const latest = battle.id;
    let seq = 0;
    async function change(action, extra, actor) {
      const operationId = 'analysis-command-' + seq++;
      const response = await post(request, operationId, transition(battle, action, extra), actor);
      assert.equal(response.status, 200);
      ({ battle } = await response.json());
      return operationId;
    }
    const spell = { kind: 'spell', contentId: 'test-cast', actionKey: 'cast' };
    const adjust = (resource, mode, amount) =>
      change('adjust', { characterId: 'hero', resource, mode, amount }, 'owner');
    await change('initiative', {
      entries: [
        { id: 'hero', total: 14 },
        { id: 'otherhero', total: 1 },
      ],
    });
    await change('advance');
    await change('named', { characterId: 'hero', ...spell, confirmed: true }, 'owner');
    await adjust('cast', 'grant', 1);
    await adjust('cast', 'spend', 1);
    await adjust('cast', 'refund', 1);
    await adjust('ap', 'correct', 1);
    await change('advance');
    await change('shortcut', { characterId: 'otherhero', shortcut: 'reaction' }, 'other');
    await change('advance');
    await change('shortcut', { characterId: 'otherhero', shortcut: 'cast' }, 'other');
    const pending = {
      characterId: 'hero',
      source: spell,
      trigger: 'PRIVATE TRIGGER',
      confirmed: true,
    };
    const preparationId = await change('prepare', pending, 'owner');
    await change('executeReady', { characterId: 'hero', preparationId, confirmed: true }, 'owner');
    await change('advance');
    await change('advance');
    await change('prepare', pending, 'owner');
    const damage = (amount) => ({ kind: 'damage', amount, exempt: true });
    assert.equal((await resource('analytics-damage-reversed', damage(1))).status, 200);
    assert.equal(
      (
        await request('owner', '/api/characters/hero/undo', 'POST', {
          operationId: 'analytics-damage-reversed',
        })
      ).status,
      200,
    );
    assert.equal((await resource('analytics-damage-final', damage(3))).status, 200);
    assert.equal(
      (
        await request('dm', '/api/admin/rest', 'POST', {
          campaignId: 'active',
          operationId: 'analytics-rest',
          duration: 'long',
        })
      ).status,
      200,
    );
    await change('end');
    assert.equal((await post(request, 'analysis-next-open', startFields)).status, 200);
    for (const actor of ['owner', 'other', 'reader'])
      assert.equal((await request(actor, analysis)).status, 403);
    assert.equal((await request('dm', analysis + '?limit=21')).status, 400);
    const summary = await (await request('dm', analysis)).json();
    assert.deepEqual(
      summary.battles.map(({ id }) => id),
      [latest, 'old-summary'],
    );
    assert(!JSON.stringify(summary).match(/PRIVATE|SECRET|@gmail/));
    const first = summary.battles[0];
    const hero = first.members.find(({ id }) => id === 'hero');
    const other = first.members.find(({ id }) => id === 'otherhero');
    assert.equal(hero.totals.named, 2);
    assert.equal(hero.named[0].activations, 2);
    assert.equal(hero.totals.genericCast, 0);
    assert.equal(hero.totals.manualCast, 1);
    assert.equal(other.totals.genericCast, 1);
    assert.equal(other.totals.named, 0);
    assert.equal(hero.totals.hpDamage, 1);
    assert.equal(hero.totals.shieldDamage, 2);
    assert.equal(hero.totals.long, 1);
    assert.deepEqual(hero.resources.cast, { spent: 4, refunded: 1, granted: 1, available: 4 });
    assert.equal(hero.resources.ap.available, null);
    assert.equal(other.resources.ap.available, 4);
    assert.equal(other.resources.reaction.available, 3);
    assert.equal(other.resources.cast.available, 2);
    assert.equal(summary.battles[1].members[0].resources.ap.available, null);
    assert.equal((await (await request('dm', analysis + '?limit=1')).json()).battles.length, 1);
  } finally {
    db.close();
  }
});

test('history links only committed resources of active participants and retains the undo and round context', async () => {
  const { db, request } = await setup();
  try {
    const resource = (id, operationId, command, who = 'owner') =>
      request(who, `/api/characters/${id}/resource`, 'POST', { operationId, command });
    const damage = { kind: 'damage', amount: 1, exempt: true };
    assert.equal((await resource('hero', 'unlinked-before-start', damage)).status, 200);
    const start = await post(request, 'link-history-start', {
      ...startFields,
      participantIds: ['hero'],
    });
    let { battle } = await start.json();
    const id = battle.id;
    ({ battle } = await (
      await post(
        request,
        'link-history-rolls',
        transition(battle, 'initiative', {
          entries: [{ id: 'hero', total: 14 }],
        }),
      )
    ).json());
    ({ battle } = await (
      await post(request, 'link-history-allies', transition(battle, 'advance'))
    ).json());
    assert.equal((await resource('otherhero', 'not-participating', damage, 'other')).status, 200);
    assert.equal((await resource('hero', 'linked-damage', damage)).status, 200);
    assert.equal((await (await resource('hero', 'linked-damage', damage)).json()).replayed, true);
    assert.equal(
      (
        await request('owner', '/api/characters/hero/undo', 'POST', {
          operationId: 'linked-damage',
        })
      ).status,
      200,
    );
    ({ battle } = await (
      await post(request, 'link-history-enemies', transition(battle, 'advance'))
    ).json());
    assert.equal(
      (await resource('hero', 'linked-health-adjust', { kind: 'adjust', hp: 12 }, 'dm')).status,
      200,
    );
    assert.equal(
      (
        await request('dm', '/api/admin/rest', 'POST', {
          campaignId: 'active',
          operationId: 'linked-rest',
          duration: 'long',
        })
      ).status,
      200,
    );
    await post(request, 'link-history-end', transition(battle, 'end'));
    assert.equal((await resource('hero', 'unlinked-after-end', damage)).status, 200);

    const historyPath = '/api/battle/history?battleId=' + id;
    const history = await (await request('dm', historyPath)).json();
    const resources = history.events.filter(({ action }) => action === 'characterResource');
    assert.deepEqual(
      resources.map(({ kind, phase, characterId }) => [kind, phase, characterId]),
      [
        ['rest', 'enemies', 'hero'],
        ['adjust', 'enemies', 'hero'],
        ['undo', 'allies', 'hero'],
        ['damage', 'allies', 'hero'],
      ],
    );
    assert.equal(resources[3].undone, true);
    assert.deepEqual(resources[3].changes, [{ label: '護盾', before: 1, after: 0 }]);
    assert.deepEqual(
      resources[0].changes.find(({ label }) => label === '生命'),
      {
        label: '生命',
        before: 12,
        after: 15,
      },
    );
    assert(!JSON.stringify(history).match(/PRIVATE|SECRET/));
    // More than one page can share a battle version and clock timestamp.
    for (let i = 0; i < 32; i++) {
      assert.equal(
        (await resource('hero', 'unlinked-legacy-' + i, { kind: 'adjust', hp: 13 }, 'dm')).status,
        200,
      );
      db.raw
        .prepare(
          "INSERT INTO battle_character_operations(operation_id,battle_id,battle_version,round,phase) VALUES(?,?,3,1,'enemies')",
        )
        .run('unlinked-legacy-' + i, id);
    }
    db.raw.exec("UPDATE operations SET created_at=0 WHERE id LIKE 'unlinked-legacy-%'");
    const first = await (await request('dm', historyPath)).json();
    const second = await (
      await request('dm', historyPath + '&before=' + encodeURIComponent(first.next))
    ).json();
    assert.equal(first.events.length, 30);
    assert.equal(first.events.length + second.events.length, history.events.length + 32);
    assert.equal(second.next, null);
  } finally {
    db.close();
  }
});

test('battle history is DM-scoped, retains opening snapshots and keeps named and generic casts distinct', async () => {
  const { db, request } = await setup();
  try {
    addBattleActions(db.raw);
    const history = (who, query = '') => request(who, '/api/battle/history' + query);
    const start = await post(request, 'history-start', startFields);
    assert.equal(start.status, 200);
    let { battle } = await start.json();
    const id = battle.id;
    async function command(key, action, fields, actor) {
      const response = await post(request, key, transition(battle, action, fields), actor);
      assert.equal(response.status, 200);
      ({ battle } = await response.json());
    }
    await command('history-rolls', 'initiative', {
      entries: [
        { id: 'hero', total: 14 },
        { id: 'otherhero', total: 14 },
      ],
    });
    await command('history-advance', 'advance');
    const named = {
      characterId: 'hero',
      kind: 'spell',
      contentId: 'test-cast',
      actionKey: 'cast',
      confirmed: true,
    };
    await command('history-named', 'named', named, 'owner');
    await command(
      'history-generic',
      'shortcut',
      { characterId: 'otherhero', shortcut: 'cast' },
      'other',
    );
    await command(
      'history-ready',
      'prepare',
      {
        characterId: 'hero',
        source: { shortcut: 'move' },
        trigger: 'PRIVATE TRIGGER',
        confirmed: true,
      },
      'owner',
    );
    await command('history-end', 'end');
    db.raw.exec(
      "UPDATE characters SET sheet=json_set(sheet,'$.\"Character Name\"','Renamed') WHERE id='hero'",
    );
    db.raw.exec("INSERT INTO battle_sessions VALUES('outside','old','1.1',1,'ended',13,0,1,2)");
    for (const actor of ['owner', 'other', 'reader']) {
      assert.equal((await history(actor)).status, 403);
      assert.equal((await history(actor, '?battleId=' + id)).status, 403);
    }
    assert.equal((await history('dm', '?battleId=outside')).status, 404);
    const listing = await (await history('dm')).json();
    assert.deepEqual(
      listing.battles.map(({ id }) => id),
      [id],
    );
    const detail = await (await history('dm', '?battleId=' + id)).json();
    assert.equal(detail.battle.phase, 'ended');
    assert.equal(detail.participants.find((entry) => entry.id === 'hero').name, 'Hero');
    const namedEvent = detail.events.find(({ action }) => action === 'named');
    assert.equal(namedEvent.named.name, '測試風擊');
    assert.equal(namedEvent.named.contentId, 'test-cast');
    const generic = detail.events.find(({ action }) => action === 'shortcut');
    assert.equal(generic.shortcut, '普通施法');
    assert.equal(generic.named, undefined);
    assert.deepEqual(
      generic.changes.find(({ label }) => label === '施法名額'),
      {
        label: '施法名額',
        before: 1,
        after: 0,
      },
    );
    assert(!JSON.stringify(detail).match(/PRIVATE|SECRET|@gmail|Renamed/));
    const older = await (await history('dm', '?battleId=' + id + '&before=2')).json();
    assert.deepEqual(
      older.events.map(({ version }) => version),
      [1, 0],
    );
  } finally {
    db.close();
  }
});

test('ready actions prepay once, revalidate on execution and expire without an action event', async () => {
  const { db, request } = await setup();
  try {
    addBattleActions(db.raw);
    let seq = 0;
    let view = await (await post(request, 'ready-start', startFields)).json();
    const fields = (action, extra) => transition(view.battle, action, extra);
    const tryChange = (action, extra, actor = 'owner', id = `ready-test-${seq++}`) =>
      post(request, id, fields(action, extra), actor);
    async function change(action, extra, actor, id) {
      const result = await tryChange(action, extra, actor, id);
      assert.equal(result.status, 200);
      view = await result.json();
      return view.participants[0];
    }
    const named = {
      characterId: 'hero',
      source: { kind: 'spell', contentId: 'test-cast', actionKey: 'cast' },
      trigger: '敵人進入範圍',
      confirmed: true,
    };
    await change(
      'initiative',
      {
        entries: [
          { id: 'hero', total: 14 },
          { id: 'otherhero', total: 1 },
        ],
      },
      'dm',
    );
    await change('advance', {}, 'dm');
    assert.equal(
      (await tryChange('prepare', { ...named, source: { shortcut: 'dash' } })).status,
      400,
    );
    assert.equal((await tryChange('prepare', { ...named, trigger: ' ' })).status, 400);
    assert.equal((await tryChange('prepare', named, 'other')).status, 403);
    assert.equal(
      (
        await tryChange(
          'prepare',
          { ...named, characterId: 'otherhero', source: { shortcut: 'attack' } },
          'other',
        )
      ).status,
      409,
    );
    const initial = fields('prepare', named);
    const ready = await change('prepare', named, 'owner', 'ready-declare-named');
    assert.equal(ready.resources.ap, 1);
    assert.equal(ready.resources.attack, 0);
    assert.equal(ready.resources.cast, 0);
    assert.equal(ready.resources.reaction, 1);
    assert.equal(ready.prepared.trigger, named.trigger);
    const publicView = await (await request('other', path)).json();
    assert.equal(publicView.participants[0].prepared, null);
    assert(!JSON.stringify(publicView).includes(named.trigger));
    assert.equal(
      (await (await post(request, 'ready-declare-named', initial, 'owner')).json()).replayed,
      true,
    );
    assert.equal(
      (await tryChange('prepare', { ...named, source: { shortcut: 'move' } })).status,
      409,
    );
    await change('adjust', { characterId: 'hero', resource: 'reaction', mode: 'spend', amount: 1 });
    await change('advance', {}, 'dm');
    const run = { characterId: 'hero', preparationId: ready.prepared.id, confirmed: true };
    assert.equal((await tryChange('executeReady', run)).status, 409);
    await change('adjust', {
      characterId: 'hero',
      resource: 'reaction',
      mode: 'refund',
      amount: 1,
    });
    assert.equal((await tryChange('executeReady', { ...run, confirmed: false })).status, 400);
    db.raw.exec("DELETE FROM character_spells WHERE character_id='hero' AND spell_id='test-cast'");
    assert.equal((await tryChange('executeReady', run)).status, 409);
    db.raw.exec("INSERT INTO character_spells VALUES ('hero','test-cast')");
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      db.raw.exec("UPDATE characters SET version=version+1 WHERE id='hero'");
      return batch(statements);
    };
    assert.equal((await tryChange('executeReady', run)).status, 409);
    db.batch = batch;
    const executed = await change('executeReady', run, 'owner', 'ready-execute-named');
    assert.equal(executed.resources.ap, 1);
    assert.equal(executed.resources.cast, 0);
    assert.equal(executed.resources.attack, 0);
    assert.equal(executed.resources.reaction, 0);
    assert.equal(executed.prepared.executed, true);
    assert.equal((await tryChange('executeReady', run)).status, 409);
    const readEvent = db.raw.prepare('SELECT result FROM battle_events WHERE operation_id=?');
    assert.equal(
      JSON.parse(readEvent.get('ready-declare-named').result).readyAction.event,
      undefined,
    );
    assert.equal(
      JSON.parse(readEvent.get('ready-execute-named').result).readyAction.castEvent,
      'normal_cast',
    );
    await change('advance', {}, 'dm');
    const expired = await change(
      'prepare',
      { ...named, source: { shortcut: 'move' } },
      'owner',
      'ready-to-expire',
    );
    assert.equal(expired.resources.ap, 1);
    await change('advance', {}, 'dm');
    assert.equal(view.participants[0].resources.ap, 1);
    assert.equal(
      (await tryChange('prepare', { ...named, source: { shortcut: 'move' } })).status,
      409,
    );
    await change('advance', {}, 'dm');
    assert.equal(view.participants[0].prepared, null);
    assert.equal(
      (await tryChange('executeReady', { ...run, preparationId: expired.prepared.id })).status,
      409,
    );
    assert.equal(JSON.parse(readEvent.get('ready-to-expire').result).readyAction.event, undefined);
  } finally {
    db.close();
  }
});

test('named actions use learned and unlocked entries and atomically track will, rest and round costs', async () => {
  const { db, request } = await setup();
  try {
    addBattleActions(db.raw);
    const list = (who = 'owner', id = 'hero') => request(who, `${path}/actions?characterId=${id}`);
    let seq = 0;
    const send = (fields, who, key = `named-test-${seq++}`) => post(request, key, fields, who);
    let battle;
    const change = async (action, extra) => {
      const response = await send(transition(battle, action, extra));
      assert.equal(response.status, 200);
      ({ battle } = await response.json());
    };
    async function start() {
      ({ battle } = await (await send(startFields)).json());
      await change('initiative', {
        entries: [
          { id: 'hero', total: 14 },
          { id: 'otherhero', total: 14 },
        ],
      });
      await change('advance');
    }
    const named = (contentId, kind = 'spell', fields) =>
      transition(battle, 'named', {
        characterId: 'hero',
        kind,
        contentId,
        actionKey: kind === 'spell' ? 'cast' : 'activate',
        confirmed: true,
        ...fields,
      });
    const actorState = () =>
      JSON.parse(db.raw.prepare("SELECT state FROM characters WHERE id='hero'").get().state);
    const rest = (duration) =>
      request('dm', '/api/characters/hero/resource', 'POST', {
        operationId: `named-rest-${seq++}`,
        command: { kind: 'rest', duration },
      });
    await start();
    const first = await (await list()).json();
    assert.deepEqual(
      first.options.map(({ contentId }) => contentId),
      ['test-cast', 'test-reaction'],
    );
    assert(!JSON.stringify(first).includes('PRIVATE'));
    for (const who of ['reader', 'other']) assert.equal((await list(who)).status, 403);
    assert.equal((await list('dm')).status, 200);
    assert.equal((await send(named('test-cast'), 'other')).status, 403);
    assert.equal((await send(named('test-unlearned'), 'owner')).status, 409);
    db.raw.exec(`
      INSERT INTO ruleset_content VALUES('1.1','school','foreign-school','{}');
      INSERT INTO ruleset_links VALUES('1.1','school','foreign-school','key_spell','spell','test-unlearned');
      INSERT INTO character_spells VALUES('hero','test-unlearned');
    `);
    assert(
      !(await (await list()).json()).options.some(
        ({ contentId }) => contentId === 'test-unlearned',
      ),
    );
    assert.equal((await send(named('test-unlearned'), 'owner')).status, 409);
    assert.equal((await send(named('wind:8', 'school_perk'), 'owner')).status, 409);
    assert.equal(
      (await send(named('test-cast', 'spell', { confirmed: false }), 'owner')).status,
      400,
    );

    const spell = await send(named('test-cast'), 'owner');
    assert.equal(spell.status, 200);
    let view = await spell.json();
    battle = view.battle;
    assert.deepEqual(view.participants[0].resources, {
      ap: 1,
      attack: 0,
      cast: 0,
      move: 1,
      ba: 1,
      reaction: 1,
    });
    db.raw.exec(
      "UPDATE characters SET sheet=json_set(sheet,'$.Level',8),version=version+1 WHERE id='hero'",
    );
    assert.equal(
      (await send(named('wind:8', 'school_perk', { actionKey: 'follow' }), 'owner')).status,
      409,
    );
    assert.equal((await send(named('wind:8', 'school_perk'), 'owner')).status, 409);
    assert.equal(actorState().will, 2);
    assert.equal(actorState().restUses, undefined);

    const skill = await send(named('wind:4', 'school_perk'), 'owner');
    assert.equal(skill.status, 200);
    ({ battle } = await skill.json());
    await change('advance');
    assert.equal((await send(named('test-cast'), 'owner')).status, 409);
    const reaction = await send(named('test-reaction'), 'owner');
    assert.equal(reaction.status, 200);
    ({ battle } = await reaction.json());
    await change('advance');
    const apex = named('wind:8', 'school_perk');
    const used = await send(apex, 'owner', 'named-apex-use');
    assert.equal(used.status, 200);
    ({ battle } = await used.json());
    assert.equal((await (await send(apex, 'owner', 'named-apex-use')).json()).replayed, true);
    assert.equal(actorState().will, 1);
    assert.equal(actorState().inventory, 'PRIVATE-hero');
    assert.deepEqual(actorState().restUses, {
      per_short_rest: { 'school_perk:wind:4': 1 },
      per_long_rest: { 'school_perk:wind:8': 1 },
    });
    const { result } = db.raw
      .prepare("SELECT result FROM battle_events WHERE operation_id='named-apex-use'")
      .get();
    assert.deepEqual(JSON.parse(result).namedAction, {
      name: '測試奧義',
      will: { before: 2, after: 1 },
      rest: { scope: 'per_long_rest', before: 0, after: 1 },
    });
    await change('end');
    await start();
    assert.equal((await send(named('wind:4', 'school_perk'), 'owner')).status, 409);
    assert.equal((await send(named('wind:8', 'school_perk'), 'owner')).status, 409);
    assert.equal((await rest('short')).status, 200);
    assert.deepEqual(actorState().restUses, {
      per_short_rest: {},
      per_long_rest: { 'school_perk:wind:8': 1 },
    });
    assert.equal((await rest('long')).status, 200);
    assert.deepEqual(actorState().restUses, { per_short_rest: {}, per_long_rest: {} });
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      db.raw.exec(
        "UPDATE characters SET state=json_set(state,'$.will',0),version=version+1 WHERE id='hero'",
      );
      return batch(statements);
    };
    assert.equal((await send(named('wind:8', 'school_perk'), 'owner')).status, 409);
    db.batch = batch;
    assert.equal(actorState().will, 0);
    assert.deepEqual(actorState().restUses, { per_short_rest: {}, per_long_rest: {} });
    assert.equal(
      db.raw
        .prepare(
          "SELECT ap FROM battle_participants n JOIN battle_sessions b ON b.id=n.battle_id WHERE b.ended_at IS NULL AND n.character_id='hero'",
        )
        .get().ap,
      2,
    );
    assert.equal((await rest('long')).status, 200);
    const renewed = await send(named('wind:8', 'school_perk'), 'owner');
    assert.equal(renewed.status, 200);
  } finally {
    db.close();
  }
});

test('battle start is DM- and campaign-scoped, replay-safe, and exposes only the public participant projection', async () => {
  const { db, request } = await setup();
  try {
    assert.equal((await request('reader', path)).status, 403);
    assert.equal((await post(request, 'owner-battle-start', startFields, 'owner')).status, 403);
    assert.equal(
      (await post(request, 'bad-battle-csrf', startFields, 'dm', { 'X-CSRF-Token': 'wrong' }))
        .status,
      403,
    );
    assert.equal(
      (await post(request, 'inactive-member', { ...startFields, participantIds: ['oldhero'] }))
        .status,
      409,
    );
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM battle_sessions').get().n, 0);
    const started = await post(request, 'first-battle-start', startFields);
    assert.equal(started.status, 200);
    const first = await started.json();
    assert.equal(first.battle.phase, 'initiative');
    assert.equal(first.battle.round, 1);
    const player = await (await request('owner', path)).json();
    assert.equal(player.canManage, false);
    assert.deepEqual(player.battle, first.battle);
    assert.deepEqual(
      player.participants.map(({ id, owner }) => [id, owner]),
      [
        ['hero', true],
        ['otherhero', false],
      ],
    );
    assert(!JSON.stringify(player).includes('SECRET'));
    assert(!JSON.stringify(player).includes('PRIVATE'));
    assert(!JSON.stringify(player).includes('owner@gmail.com'));
    const replay = await post(request, 'first-battle-start', {
      ...startFields,
      participantIds: ['otherhero', 'hero'],
    });
    assert.equal((await replay.json()).replayed, true);
    assert.equal(
      (await post(request, 'first-battle-start', { ...startFields, dc: 15 })).status,
      409,
    );
    assert.equal((await post(request, 'second-battle-start', startFields)).status, 409);
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM battle_events').get().n, 1);
  } finally {
    db.close();
  }
});

test('initiative equality opens AP and BA, everyone keeps a reaction, and resources only reset for the new round', async () => {
  const { db, request } = await setup();
  try {
    let { battle } = await (await post(request, 'start-initiative', startFields)).json();
    assert.equal((await post(request, 'no-totals-yet', transition(battle, 'advance'))).status, 409);
    ({ battle } = await (
      await post(
        request,
        'record-first-totals',
        transition(battle, 'initiative', {
          entries: [
            { id: 'hero', total: 14 },
            { id: 'otherhero', total: 13 },
          ],
        }),
      )
    ).json());
    const opening = await post(request, 'open-round-one', transition(battle, 'advance'));
    assert.equal(opening.status, 200);
    const allies = await opening.json();
    assert.equal(allies.battle.phase, 'allies');
    assert.deepEqual(
      allies.participants.map(({ resources: { ap, ba, reaction } }) => [ap, ba, reaction]),
      [
        [2, 1, 1],
        [0, 0, 1],
      ],
    );
    assert.equal(
      (await post(request, 'stale-phase-attempt', transition(battle, 'advance'))).status,
      409,
    );
    db.raw.exec("UPDATE battle_participants SET reaction=0,cast_quota=0 WHERE character_id='hero'");
    const enemies = await (
      await post(request, 'open-enemy-phase', transition(allies.battle, 'advance'))
    ).json();
    assert.equal(enemies.battle.round, 1);
    assert.equal(enemies.battle.phase, 'enemies');
    assert.equal(enemies.participants[0].resources.reaction, 0);
    assert.equal(enemies.participants[0].resources.cast, 0);
    const next = await (
      await post(request, 'open-round-two', transition(enemies.battle, 'advance'))
    ).json();
    assert.equal(next.battle.round, 2);
    assert.equal(next.battle.phase, 'allies');
    assert.deepEqual(
      next.participants.map(({ resources }) => resources),
      Array(2).fill({
        ap: 2,
        ba: 1,
        reaction: 1,
        attack: 1,
        cast: 1,
        move: 1,
      }),
    );
  } finally {
    db.close();
  }
});

test('DM overrides are honored and urgent health keeps the battle open without refreshing rest uses', async () => {
  const { db, request } = await setup();
  try {
    const { battle } = await (await post(request, 'start-for-closure', startFields)).json();
    const set = await (
      await post(
        request,
        'override-first-totals',
        transition(battle, 'initiative', {
          entries: [
            { id: 'hero', total: 2, override: true },
            { id: 'otherhero', total: 20, override: false },
          ],
        }),
      )
    ).json();
    const allies = await (
      await post(request, 'advance-overrides', transition(set.battle, 'advance'))
    ).json();
    assert.deepEqual(
      allies.participants.map(({ resources }) => resources.ap),
      [2, 0],
    );
    db.raw.exec(`UPDATE characters SET state=json_set(state,'$.hp',0,'$.wounds',json('[2]'),
      '$.restUses',json('{"per_short_rest":{"test":1}}')) WHERE id='hero'`);
    const held = await (
      await post(request, 'close-with-wounds', transition(allies.battle, 'end'))
    ).json();
    assert.equal(held.battle.phase, 'settlement');
    assert.equal(held.participants[0].urgent, true);
    assert.equal(
      (await post(request, 'cannot-close-yet', transition(held.battle, 'end'))).status,
      409,
    );
    assert.equal(
      (
        await request('owner', '/api/characters/hero/resource', 'POST', {
          operationId: 'health-before-closing',
          command: { kind: 'stabilize' },
        })
      ).status,
      200,
    );
    const closed = await (
      await post(request, 'close-after-care', transition(held.battle, 'end'))
    ).json();
    assert.equal(closed.battle, null);
    assert.equal(db.raw.prepare('SELECT phase FROM battle_sessions').get().phase, 'ended');
    assert.deepEqual(
      JSON.parse(db.raw.prepare("SELECT state FROM characters WHERE id='hero'").get().state)
        .restUses,
      { per_short_rest: { test: 1 } },
    );
  } finally {
    db.close();
  }
});

test('losing campaign DM permission between validation and commit leaves no battle or events', async () => {
  const { db, request } = await setup();
  try {
    const batch = db.batch;
    db.batch = async (statements) => {
      db.raw.exec("DELETE FROM access_grants WHERE campaign_id='active' AND user_id='dm'");
      return batch(statements);
    };
    assert.equal((await post(request, 'race-revoked-battle-start', startFields)).status, 409);
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM battle_sessions').get().n, 0);
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM battle_events').get().n, 0);
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM owner_checks').get().n, 0);
  } finally {
    db.close();
  }
});

test('player shortcuts and manual grants are atomic, personal and scoped to the current round', async () => {
  const { db, request } = await setup();
  try {
    let { battle } = await (await post(request, 'resources-open', startFields)).json();
    ({ battle } = await (
      await post(
        request,
        'resources-initiative',
        transition(battle, 'initiative', {
          entries: [
            { id: 'hero', total: 14 },
            { id: 'otherhero', total: 13 },
          ],
        }),
      )
    ).json());
    let view = await (
      await post(request, 'resources-allies', transition(battle, 'advance'))
    ).json();
    const update = (id, action, fields, actor = 'owner') =>
      post(request, id, transition(view.battle, action, { characterId: 'hero', ...fields }), actor);
    assert.equal(
      (
        await update('resources-forged-player', 'adjust', {
          characterId: 'otherhero',
          resource: 'ap',
          mode: 'grant',
          amount: 1,
        })
      ).status,
      403,
    );
    assert.equal(view.participants[1].resources.attack, 0);
    assert.equal(view.participants[1].resourceDetails.shove.remaining, 0);
    const attack = transition(view.battle, 'shortcut', { characterId: 'hero', shortcut: 'attack' });
    view = await (await post(request, 'resources-first-attack', attack, 'owner')).json();
    let member = view.participants[0];
    assert.deepEqual([member.resources.ap, member.resources.attack], [1, 0]);
    assert.equal(member.resourceDetails.ap.used, 1);
    assert.equal(
      (await (await post(request, 'resources-first-attack', attack, 'owner')).json()).replayed,
      true,
    );
    assert.equal(
      (await update('resources-quota-spent', 'shortcut', { shortcut: 'attack' })).status,
      409,
    );
    assert.equal(
      (
        await update('resources-invalid-refund', 'adjust', {
          resource: 'cast',
          mode: 'refund',
          amount: 1,
        })
      ).status,
      409,
    );
    view = await (
      await update('resources-grant-cast', 'adjust', {
        resource: 'cast',
        mode: 'grant',
        amount: 2,
      })
    ).json();
    member = view.participants[0];
    assert.equal(member.resources.ap, 1);
    assert.equal(member.resources.cast, 3);
    assert.equal(member.resourceDetails.cast.extra, 2);
    view = await (await update('resources-use-shove', 'shortcut', { shortcut: 'shove' })).json();
    assert.equal(view.participants[0].resources.ap, 0);
    assert.equal(view.participants[0].resourceDetails.shove.remaining, 0);
    assert.equal(view.participants[0].resourceDetails.grapple.remaining, 1);
    const audit = JSON.parse(
      db.raw
        .prepare("SELECT result FROM battle_events WHERE operation_id='resources-use-shove'")
        .get().result,
    );
    assert.equal(audit.changes.shove.after.used, 1);
    assert.equal(audit.changes.ap.after.remaining, 0);
    view = await (
      await post(request, 'resources-enemy-phase', transition(view.battle, 'advance'))
    ).json();
    assert.equal(
      (await update('resources-enemy-cast', 'shortcut', { shortcut: 'cast' })).status,
      409,
    );
    view = await (
      await update('resources-enemy-reaction', 'shortcut', { shortcut: 'reaction' })
    ).json();
    assert.equal(view.participants[0].resources.reaction, 0);
    assert.equal(view.participants[0].resources.cast, 3);
    view = await (
      await post(request, 'resources-round-reset', transition(view.battle, 'advance'))
    ).json();
    assert.equal(view.participants[0].resources.ap, 2);
    assert.equal(view.participants[0].resourceDetails.shove.remaining, 1);
    assert.equal(view.participants[0].resourceDetails.cast.extra, 0);
  } finally {
    db.close();
  }
});

test('a resource action rechecks ownership and battle version inside the write transaction', async () => {
  const { db, request } = await setup();
  try {
    let { battle } = await (await post(request, 'resource-cas-start', startFields)).json();
    ({ battle } = await (
      await post(
        request,
        'resource-cas-initiative',
        transition(battle, 'initiative', {
          entries: [
            { id: 'hero', total: 14 },
            { id: 'otherhero', total: 15 },
          ],
        }),
      )
    ).json());
    ({ battle } = await (
      await post(request, 'resource-cas-advance', transition(battle, 'advance'))
    ).json());
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      db.raw.exec("UPDATE characters SET owner_user_id='other' WHERE id='hero'");
      return batch(statements);
    };
    const response = await post(
      request,
      'resource-cas-ownership',
      transition(battle, 'shortcut', {
        characterId: 'hero',
        shortcut: 'attack',
      }),
      'owner',
    );
    assert.equal(response.status, 409);
    assert.equal(
      db.raw.prepare("SELECT ap FROM battle_participants WHERE character_id='hero'").get().ap,
      2,
    );
    assert.equal(
      db.raw
        .prepare(
          "SELECT COUNT(*) AS n FROM battle_events WHERE operation_id='resource-cas-ownership'",
        )
        .get().n,
      0,
    );
  } finally {
    db.close();
  }
});
