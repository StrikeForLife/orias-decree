import { fail } from './auth.mjs';
import { integer } from './game.mjs';

export const enchantmentActions = [
  'enchant',
  'activateEnchantment',
  'discardEnchantment',
  'resonate',
  'endDuplexFirst',
  'activateDuplex',
];
const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
const artificer = 'e6ce0897';
const sealUse = 'class_perk:e6ce0897:2';
const duplexUse = 'class_perk:e6ce0897:7';
const servo = 'b1cb79ed';
const resonanceGrant = 'sealed-servo-resonance-grant';
const resonanceUse = 'sealed-servo-resonance-use';
// G08-04 is an explicit list, including two temporary Key exceptions.
const eligible = "'e06b6305','6737aeea','b1cb79ed','3f5cc25c','eee8657e'";
const modesRequired = new Set(['b1cb79ed', '3f5cc25c', 'eee8657e']);
const permittedSpells = `SELECT a.content_id id,json_extract(r.payload,'$.法術名稱') name,
    CASE WHEN a.ap_cost=1 THEN 'ap' ELSE 'ba' END cost
  FROM character_spells learned JOIN character_profiles p ON p.id=learned.character_id
  JOIN ruleset_actions a ON a.ruleset_version='1.1' AND a.content_kind='spell'
    AND a.content_id=learned.spell_id AND a.action_role='primary'
  JOIN ruleset_content r ON r.ruleset_version=a.ruleset_version AND r.kind='spell' AND r.content_id=a.content_id
  JOIN definitions d ON d.kind='spell' AND d.id=a.content_id AND d.archived=0
  WHERE learned.character_id=? AND p.class_id='${artificer}' AND a.content_id IN (${eligible})
    AND a.resource_owner='caster' AND a.actor='caster'
    AND a.statistic_provider IN ('caster','original_artificer') AND a.cast_event='normal_cast'
    AND a.attack_quota=0 AND a.move_quota=0 AND a.reaction_quota=0 AND COALESCE(a.wp_cost,0)=0
    AND a.frequency_scope='per_activation' AND a.frequency_limit IS NULL
    AND ((a.ap_cost=1 AND a.cast_quota=1 AND a.ba_quota=0)
      OR (a.ap_cost=0 AND a.cast_quota=0 AND a.ba_quota=1))
    AND NOT EXISTS (SELECT 1 FROM ruleset_links k WHERE k.ruleset_version=a.ruleset_version
      AND k.source_kind='school' AND k.relation='key_spell' AND k.target_id=a.content_id
      AND k.source_id IS NOT p.school_id)`;
const usable = `status='available' AND (expires_round IS NULL OR (battle_id=? AND expires_round>=?))`;
const living = `c.is_active=1 AND json_extract(c.state,'$.hp')>0
  AND COALESCE(json_extract(c.state,'$.dead'),0)=0
  AND COALESCE(json_extract(c.state,'$.exhaustion'),0)<6`;
const cost = (kind) => (kind === 'ap' ? { ap: 1, cast: 1 } : { ba: 1 });
const fields = `id,source_id sourceId,recipient_id recipientId,spell_id spellId,spell_name name,
  source_name sourceName,source_dc dc,source_int intelligence,mode,action_cost actionCost,expires_round expiresRound`;

export function parseEnchantment(body) {
  const id = (key) => {
    if (typeof body[key] !== 'string' || !body[key] || body[key].length > 150)
      fail(400, '缺少有效的法術媒介資料');
    return body[key];
  };
  const characterId = id('characterId');
  if (body.confirmed !== true) fail(400, '請先確認媒介與法術的桌上條件');
  if (body.action === 'resonate') {
    if (!['assault', 'suppression'].includes(body.mode)) fail(400, '請選擇共鳴模式');
    return { characterId, mode: body.mode, trigger: integer(body.trigger, 1, 1000000) };
  }
  if (body.action !== 'enchant') return { characterId, mediumId: id('mediumId') };
  const { type, mode = '' } = body;
  if (
    !['sealed', 'primed', 'split', 'duplex'].includes(type) ||
    typeof mode !== 'string' ||
    mode.length > 80
  )
    fail(400, '請選擇有效的附能類型及模式');
  const spellId = id('spellId');
  if (modesRequired.has(spellId) && !mode.trim()) fail(400, '請記錄已選定的附能模式');
  const recipientId = id('recipientId');
  const secondRecipientId = type === 'split' ? id('secondRecipientId') : undefined;
  if (secondRecipientId === recipientId) fail(400, '分流須選擇兩名不同的受益者');
  return { characterId, recipientId, secondRecipientId, spellId, mode: mode.trim(), type };
}

export async function enchantmentOptions(db, view, characterId) {
  const { battle, campaignId } = view;
  const [access, media, character, duplex] = await Promise.all([
    stmt(
      db,
      `SELECT e.*,p.level FROM (${permittedSpells}) e
      JOIN character_profiles p ON p.id=? WHERE CAST(p.level AS INTEGER)>=2 ORDER BY name,id`,
      characterId,
      characterId,
    ).all(),
    stmt(
      db,
      `SELECT ${fields} FROM battle_enchantments WHERE campaign_id=?
      AND (source_id=? OR recipient_id=?) AND ${usable} ORDER BY rowid`,
      campaignId,
      characterId,
      characterId,
      battle.id,
      battle.round,
    ).all(),
    stmt(
      db,
      'SELECT state FROM characters WHERE id=? AND campaign_id=?',
      characterId,
      campaignId,
    ).first(),
    stmt(
      db,
      `SELECT id,spell_name name,source_name sourceName,dc,intelligence,mode,expires_round expiresRound
      FROM battle_duplex WHERE battle_id=? AND recipient_id=? AND activated=0
        AND (expires_round IS NULL OR expires_round>=?) ORDER BY rowid`,
      battle.id,
      characterId,
      battle.round,
    ).all(),
  ]);
  const short = JSON.parse(character?.state ?? '{}').restUses?.per_short_rest;
  return {
    options: access.results.map(({ id, name, cost: actionCost, level }) => ({
      id,
      name,
      actionCost,
      primed: Number(level) >= 6,
      duplex: Number(level) >= 7,
      modeRequired: modesRequired.has(id),
    })),
    media: media.results.map((entry) => ({
      ...entry,
      expired: entry.expiresRound === battle.round && battle.phase === 'enemies',
    })),
    resonance: short?.[resonanceGrant] === 1 ? { used: short[resonanceUse] === 1 } : null,
    duplex: duplex.results,
  };
}

function writeRestUse(db, character, characterId, key, value) {
  const rest = JSON.parse(character.state).restUses ?? {};
  rest.per_short_rest = { ...rest.per_short_rest, [key]: value };
  return stmt(
    db,
    "UPDATE characters SET state=json_set(state,'$.restUses',json(?)),version=version+1 WHERE id=?",
    JSON.stringify(rest),
    characterId,
  );
}

export async function applyEnchantment(db, view, change, operationId) {
  const { campaignId, battle } = view;
  const { characterId } = change;
  if (['endDuplexFirst', 'activateDuplex'].includes(change.action)) {
    const activate = change.action === 'activateDuplex';
    if (activate && battle.phase !== 'allies') fail(409, '須在己方階段啟動第二份附能');
    const filter = `id=? AND battle_id=? AND recipient_id=? AND activated=0
      AND ${activate ? 'expires_round>=?' : 'expires_round IS NULL'}`;
    const args = [change.mediumId, battle.id, characterId, ...(activate ? [battle.round] : [])];
    const entry = await stmt(
      db,
      `SELECT spell_name,dc,mode FROM battle_duplex WHERE ${filter}`,
      ...args,
    ).first();
    if (!entry) fail(409, '附能尚未開放、已啟動、已過期或不屬於本角色');
    return {
      cost: activate ? { ba: 1 } : {},
      condition: `EXISTS (SELECT 1 FROM battle_duplex WHERE ${filter})`,
      args,
      writes: [
        activate
          ? stmt(db, 'UPDATE battle_duplex SET activated=1 WHERE id=?', change.mediumId)
          : stmt(
              db,
              'UPDATE battle_duplex SET expires_round=? WHERE id=?',
              battle.round + 1,
              change.mediumId,
            ),
      ],
      audit: {
        type: 'duplex',
        kind: 'class_perk',
        contentId: 'e6ce0897:7',
        actionKey: activate ? 'duplex_second' : 'duplex_first_end',
        name: entry.spell_name,
        dc: entry.dc,
        mode: entry.mode,
        cast: false,
      },
    };
  }
  if (change.action === 'resonate') {
    const character = await stmt(
      db,
      'SELECT state,version FROM characters WHERE id=? AND campaign_id=?',
      characterId,
      campaignId,
    ).first();
    const short = JSON.parse(character?.state ?? '{}').restUses?.per_short_rest;
    if (short?.[resonanceGrant] !== 1 || short[resonanceUse] === 1)
      fail(409, '沒有有效的封裝共鳴資格，或本次短休次數已用完');
    const recorded = `SELECT 1 FROM battle_events WHERE battle_id=?
      AND json_extract(request,'$.action')='resonate' AND json_extract(request,'$.trigger')=?`;
    const args = [battle.id, change.trigger];
    if (await stmt(db, recorded, ...args).first()) fail(409, '此觸發事件已記錄共鳴');
    return {
      cost: { reaction: 1 },
      condition: `NOT EXISTS (${recorded})`,
      args,
      writes: [writeRestUse(db, character, characterId, resonanceUse, 1)],
      characterVersion: character.version,
      audit: {
        kind: 'spell',
        contentId: '735c7d3e',
        actionKey: 'sealed_resonance',
        name: '封裝共鳴',
        mode: change.mode,
        trigger: change.trigger,
      },
    };
  }
  if (change.action === 'enchant') {
    if (battle.phase !== 'allies') fail(409, '須在己方階段登記附能');
    const sealed = change.type === 'sealed';
    const double = change.type === 'split' || change.type === 'duplex';
    const source = await stmt(
      db,
      `SELECT c.version,c.state,c.sheet,p.name,p.level,e.name spell_name,e.cost
      FROM (${permittedSpells}) e JOIN characters c ON c.id=?
      JOIN character_profiles p ON p.id=c.id WHERE e.id=?`,
      characterId,
      characterId,
      change.spellId,
    ).first();
    const level = Number(source?.level);
    if (!source || !Number.isSafeInteger(level) || level < (double ? 7 : sealed ? 2 : 6))
      fail(409, '須由已解鎖能力且永久習得該法術的匠理士提供');
    const stats = JSON.parse(source.sheet);
    const intelligence = Number(stats.Intelligence);
    if (
      stats.Intelligence == null ||
      stats.Intelligence === '' ||
      !Number.isSafeInteger(intelligence)
    )
      fail(409, '原匠理士的施法數值不足，請先核對角色資料');
    const dc = 9 + Math.ceil(level / 2) + intelligence;
    if (double) {
      if ((JSON.parse(source.state).restUses?.per_short_rest?.[duplexUse] ?? 0) !== 0)
        fail(409, '複式附能的短休次數已用盡');
      const ids = [
        change.recipientId,
        ...(change.secondRecipientId ? [change.secondRecipientId] : []),
      ];
      const writes = [writeRestUse(db, source, characterId, duplexUse, 1)];
      if (change.type === 'duplex')
        writes.push(
          stmt(
            db,
            `INSERT INTO battle_duplex(id,battle_id,recipient_id,spell_name,source_name,dc,intelligence,mode)
          VALUES(?,?,?,?,?,?,?,?)`,
            operationId,
            battle.id,
            change.recipientId,
            source.spell_name,
            source.name,
            dc,
            intelligence,
            change.mode,
          ),
        );
      return {
        cost: cost(source.cost),
        condition: `(SELECT COUNT(*) FROM battle_participants n JOIN characters c ON c.id=n.character_id
          WHERE n.battle_id=? AND c.campaign_id=? AND ${living} AND c.id IN (SELECT value FROM json_each(?)))=?`,
        args: [battle.id, campaignId, JSON.stringify(ids), ids.length],
        writes,
        characterVersion: source.version,
        audit: {
          type: change.type,
          kind: 'spell',
          contentId: change.spellId,
          actionKey: 'duplex_cast',
          name: source.spell_name,
          dc,
          mode: change.mode,
          recipientId: change.recipientId,
          secondRecipientId: change.secondRecipientId,
          cast: true,
        },
      };
    }
    const ownsMedium = sealed
      ? 'expires_round IS NULL'
      : 'expires_round IS NOT NULL AND battle_id=? AND expires_round>=?';
    const ownershipArgs = sealed ? [] : [battle.id, battle.round];
    const limit = sealed && level >= 5 ? 2 : 1;
    const active = await stmt(
      db,
      `SELECT COUNT(*) n FROM battle_enchantments WHERE
        campaign_id=? AND source_id=? AND status='available' AND ${ownsMedium}`,
      campaignId,
      characterId,
      ...ownershipArgs,
    ).first();
    if (active.n >= limit) fail(409, '原匠理士已達同類附能的同時維持上限');
    const writes = [];
    if (sealed) {
      const used = JSON.parse(source.state).restUses?.per_short_rest?.[sealUse] ?? 0;
      if (!Number.isSafeInteger(used) || used < 0 || used >= limit)
        fail(409, '封裝術式的短休次數已用盡');
      writes.push(writeRestUse(db, source, characterId, sealUse, used + 1));
    }
    writes.push(
      stmt(
        db,
        `INSERT INTO battle_enchantments(id,campaign_id,battle_id,source_id,recipient_id,
      spell_id,spell_name,source_name,source_dc,source_int,mode,action_cost,expires_round)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        operationId,
        campaignId,
        battle.id,
        characterId,
        change.recipientId,
        change.spellId,
        source.spell_name,
        source.name,
        dc,
        intelligence,
        change.mode,
        source.cost,
        sealed ? null : battle.round + 1,
      ),
    );
    return {
      cost: sealed ? {} : cost(source.cost),
      condition: `EXISTS (SELECT 1 FROM battle_participants n JOIN characters c ON c.id=n.character_id
        WHERE n.battle_id=? AND c.id=? AND c.campaign_id=? AND ${living})`,
      args: [battle.id, change.recipientId, campaignId],
      writes,
      characterVersion: source.version,
      audit: {
        kind: 'spell',
        contentId: change.spellId,
        name: source.spell_name,
        type: change.type,
        recipientId: change.recipientId,
        dc,
        mode: change.mode,
      },
    };
  }

  const activating = change.action === 'activateEnchantment';
  if (activating && battle.phase !== 'allies') fail(409, '須在己方階段啟動附能');
  const holder = activating ? 'recipient_id' : 'source_id';
  const select = `campaign_id=? AND id=? AND ${holder}=? AND ${usable}`;
  const args = [campaignId, change.mediumId, characterId, battle.id, battle.round];
  const medium = await stmt(
    db,
    `SELECT ${fields} FROM battle_enchantments WHERE ${select}`,
    ...args,
  ).first();
  if (!medium) fail(409, '此媒介已用完、過期或不屬於該角色');
  const sealed = medium.expiresRound === null;
  const recipient =
    activating && sealed && medium.spellId === servo
      ? await stmt(
          db,
          'SELECT state,version FROM characters WHERE id=? AND campaign_id=?',
          characterId,
          campaignId,
        ).first()
      : null;
  return {
    cost: activating ? cost(sealed ? medium.actionCost : 'ba') : {},
    condition: `EXISTS (SELECT 1 FROM battle_enchantments WHERE ${select})`,
    args,
    characterVersion: recipient?.version,
    writes: [
      stmt(
        db,
        'UPDATE battle_enchantments SET status=? WHERE id=?',
        activating ? 'used' : 'discarded',
        medium.id,
      ),
      ...(recipient ? [writeRestUse(db, recipient, characterId, resonanceGrant, 1)] : []),
    ],
    audit: {
      kind: 'spell',
      contentId: medium.spellId,
      name: medium.name,
      type: sealed ? 'sealed' : 'primed',
      actionKey: sealed ? 'sealed_activate' : 'primed_activate',
      dc: medium.dc,
      mode: medium.mode,
    },
  };
}
