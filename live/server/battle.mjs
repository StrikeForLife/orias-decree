import { fail } from './auth.mjs';
import { loadNamedActions, parseNamedAction, spendNamedAction } from './battle-actions.mjs';
import { integer } from './game.mjs';
import { parsePrayerChange, prayerBeliefs, resolvePrayer, spendPrayer } from './battle-prayer.mjs';
import { matchesPrayerPayment } from './prayer.mjs';
import { applyReadyChange, parseReadyChange } from './battle-ready.mjs';
import {
  applyEnchantment,
  enchantmentActions,
  enchantmentOptions,
  parseEnchantment,
} from './battle-enchantments.mjs';
import {
  applyBattleResources,
  parseResourceChange,
  readRoundResources,
  resourceLabels,
  resourceWrite,
  shortcutOptions,
} from './battle-resources.mjs';

const stmt = (db, sql, ...params) => db.prepare(sql).bind(...params);
const dmCheck = `EXISTS(
  SELECT 1 FROM campaigns p JOIN access_grants g ON g.campaign_id=p.id
  WHERE p.id=? AND p.active=1 AND g.user_id=? AND g.role='dm'
)`;
const dead = `(COALESCE(json_extract(c.state,'$.dead'),0)=1 OR COALESCE(json_extract(c.state,'$.exhaustion'),0)>=6)`;
const urgent = `(json_array_length(c.state,'$.wounds')>0 OR
  (json_extract(c.state,'$.hp')<=0 AND COALESCE(json_extract(c.state,'$.deathSaves.stable'),0)=0))`;
const readyActions = ['prepare', 'executeReady'];
const prayerActions = ['pray', 'prayerResult'];
const resourceActions = [
  'adjust',
  'shortcut',
  'named',
  ...readyActions,
  ...prayerActions,
  ...enchantmentActions,
];
const openingRoster = `(
  SELECT json_object('participants',json_group_array(json_object(
    'id',c.id,'name',profile.name,'classId',profile.class_id,'className',cls.name_zh,
    'schoolId',profile.school_id,'schoolName',school.name_zh
  ))) FROM battle_participants n JOIN characters c ON c.id=n.character_id
  LEFT JOIN character_profiles profile ON profile.id=c.id
  LEFT JOIN catalog_classes cls ON cls.id=profile.class_id
  LEFT JOIN catalog_schools school ON school.id=profile.school_id WHERE n.battle_id=?
)`;
const openingBudget = `(
  SELECT json_object('budget',json_group_array(json_object(
    'id',c.id,'eligible',(NOT ${dead} AND json_extract(c.state,'$.hp')>0),
    'base',json_array(n.ap,n.ba,n.reaction,n.attack_quota,n.cast_quota,n.move_quota),
    'prayer',n.attack_quota>0
  ))) FROM battle_participants n JOIN characters c ON c.id=n.character_id WHERE n.battle_id=?
)`;

export async function readBattle(db, userId) {
  // One read keeps the phase, participant resources and current party vitals on the same snapshot.
  const { results: rows } = await stmt(
    db,
    `SELECT p.id campaign_id,g.role,b.id battle_id,b.round,b.phase,b.initiative_dc,b.version,
      c.id character_id,n.initiative_total,n.opening_override,n.ap,n.ba,n.reaction,
      n.attack_quota,n.cast_quota,n.move_quota,n.round_resources,
      json_extract(c.sheet,'$."Character Name"') character_name,
      json_extract(c.state,'$.hp') hp,json_extract(c.sheet,'$."Max Health"') max_hp,
      json_extract(c.state,'$.temp') temp,json_extract(c.state,'$.will') will,
      json_array_length(c.state,'$.wounds') wounds,
      COALESCE(json_extract(c.state,'$.exhaustion'),0) exhaustion,
      ${dead} dead,(NOT ${dead} AND ${urgent}) urgent,c.owner_user_id= g.user_id owns
    FROM campaigns p
    LEFT JOIN access_grants g ON g.id=(
      SELECT id FROM access_grants WHERE campaign_id=p.id AND user_id=?
      ORDER BY role='dm' DESC,id LIMIT 1
    )
    LEFT JOIN battle_sessions b ON b.campaign_id=p.id AND b.ended_at IS NULL
    LEFT JOIN battle_participants n ON n.battle_id=b.id AND g.role IN ('player','dm')
    LEFT JOIN characters c ON c.id=n.character_id AND c.campaign_id=p.id
    WHERE p.active=1 ORDER BY c.rowid`,
    userId,
  ).all();
  const first = rows[0];
  if (!first) return { campaignId: null, canManage: false, battle: null, participants: [] };
  if (!['dm', 'player'].includes(first.role)) fail(403, '戰鬥追蹤器只供戰役成員使用');
  return {
    campaignId: first.campaign_id,
    canManage: first.role === 'dm',
    resourceLabels,
    shortcutOptions,
    battle: first.battle_id
      ? {
          id: first.battle_id,
          round: first.round,
          phase: first.phase,
          dc: first.initiative_dc,
          version: first.version,
        }
      : null,
    participants: rows
      .filter((row) => row.character_id !== null)
      .map((row) => {
        const saved = JSON.parse(row.round_resources);
        const prayer = saved.battlePrayer;
        return {
          id: row.character_id,
          name: row.character_name || row.character_id,
          total: row.initiative_total,
          override: row.opening_override === null ? null : Boolean(row.opening_override),
          hp: row.hp,
          maxHp: row.max_hp,
          temp: row.temp,
          will: row.will,
          wounds: row.wounds,
          exhaustion: row.exhaustion,
          dead: Boolean(row.dead),
          urgent: Boolean(row.urgent),
          owner: Boolean(row.owns),
          resourceDetails: readRoundResources(row, saved),
          prepared:
            (row.owns || first.role === 'dm') && ['allies', 'enemies'].includes(row.phase)
              ? (saved.prepared ?? null)
              : null,
          prayer:
            row.owns || first.role === 'dm'
              ? prayer && {
                  id: prayer.id,
                  round: prayer.round,
                  belief: prayer.belief,
                  total: prayer.total,
                  success: prayer.success,
                }
              : null,
          resources: {
            ap: row.ap,
            ba: row.ba,
            reaction: row.reaction,
            attack: row.attack_quota,
            cast: row.cast_quota,
            move: row.move_quota,
          },
        };
      }),
  };
}

function editableMember(view, characterId) {
  const member = view.participants.find((entry) => entry.id === characterId);
  if (!member || (!view.canManage && !member.owner)) fail(403, '只能操作自己的參戰角色');
  return member;
}

export async function readBattleActions(db, userId, characterId) {
  const view = await readBattle(db, userId);
  editableMember(view, characterId);
  const [named, beliefs, enchantments] = await Promise.all([
    loadNamedActions(db, userId, view.battle.id, characterId),
    prayerBeliefs(db, userId, view.battle.id, characterId),
    enchantmentOptions(db, view, characterId),
  ]);
  return { options: named.options, beliefs, enchantments };
}

function battleChange(view, body) {
  const action = body.action;
  if (action === 'start') {
    const roster = body.participantIds;
    if (
      !Array.isArray(roster) ||
      roster.length < 1 ||
      roster.length > 100 ||
      new Set(roster).size !== roster.length ||
      roster.some((id) => typeof id !== 'string' || !id || id.length > 150)
    )
      fail(400, '請選擇有效且不同的參戰角色');
    return { action, dc: integer(body.dc, -1000, 1000), roster: [...roster].sort() };
  }
  if (!['initiative', 'advance', 'end', ...resourceActions].includes(action))
    fail(400, '戰鬥操作無效');
  if (typeof body.battleId !== 'string') fail(400, '缺少戰鬥 ID');
  const target = {
    action,
    battleId: body.battleId,
    version: integer(body.version, 0, Number.MAX_SAFE_INTEGER),
  };
  if (action === 'adjust' || action === 'shortcut')
    return { ...target, ...parseResourceChange(body) };
  if (action === 'named') return { ...target, ...parseNamedAction(body) };
  if (readyActions.includes(action)) return { ...target, ...parseReadyChange(body) };
  if (prayerActions.includes(action)) return { ...target, ...parsePrayerChange(body) };
  if (enchantmentActions.includes(action)) return { ...target, ...parseEnchantment(body) };
  if (action !== 'initiative') return target;
  if (!Array.isArray(body.entries) || !body.entries.length || body.entries.length > 100)
    fail(400, '請提供有效的先攻資料');
  const roster = new Set(view.participants.map(({ id }) => id));
  const entries = body.entries.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || entry.id.length > 150) fail(400, '先攻角色無效');
    if (target.battleId === view.battle?.id && !roster.has(entry.id)) fail(400, '該角色並未參戰');
    if (entry.override != null && typeof entry.override !== 'boolean')
      fail(400, '先攻資格必須由判定結果或 DM 指定');
    return {
      id: entry.id,
      total: integer(entry.total, -1000, 1000),
      override: entry.override ?? null,
    };
  });
  if (new Set(entries.map(({ id }) => id)).size !== entries.length) fail(400, '先攻角色重複');
  return { ...target, entries: entries.sort((a, b) => a.id.localeCompare(b.id)) };
}

export async function changeBattle(db, user, body) {
  const view = await readBattle(db, user.user_id);
  const resourceAction = resourceActions.includes(body?.action);
  if (!view.canManage && !resourceAction) fail(403, '戰鬥生命週期只限 DM 操作');
  if (body?.campaignId !== view.campaignId) fail(409, '戰役已切換');
  const op = body.operationId;
  if (typeof op !== 'string' || !/^[\w.-]{8,100}$/.test(op)) fail(400, '缺少戰鬥操作 ID');
  const change = battleChange(view, body),
    request = JSON.stringify(change),
    { campaignId, battle, participants } = view;
  const replay = async () => {
    const event = await stmt(
      db,
      'SELECT e.actor_id,e.request,b.campaign_id FROM battle_events e JOIN battle_sessions b ON b.id=e.battle_id WHERE e.operation_id=?',
      op,
    ).first();
    if (!event) return null;
    if (
      event.actor_id !== user.user_id ||
      (event.request !== request &&
        !(change.action === 'pray' && matchesPrayerPayment(event.request, change))) ||
      event.campaign_id !== campaignId
    )
      fail(409, '戰鬥操作 ID 已被使用');
    return { ...(await readBattle(db, user.user_id)), replayed: true };
  };
  const prior = await replay();
  if (prior) return prior;

  const guard = 'battle:' + crypto.randomUUID(),
    now = Date.now(),
    writes = [];
  let id,
    round,
    phase,
    version,
    condition,
    checks,
    result = null;
  let permission = dmCheck;
  if (change.action === 'start') {
    if (battle) fail(409, '此戰役已有進行中的戰鬥');
    id = crypto.randomUUID();
    round = 1;
    phase = 'initiative';
    version = 0;
    const ids = JSON.stringify(change.roster);
    condition = `NOT EXISTS (SELECT 1 FROM battle_sessions WHERE campaign_id=? AND ended_at IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM json_each(?) j LEFT JOIN characters c ON c.id=j.value
        WHERE c.id IS NULL OR c.campaign_id<>? OR c.is_active<>1 OR ${dead}
      )`;
    checks = [campaignId, ids, campaignId];
    writes.push(
      stmt(
        db,
        "INSERT INTO battle_sessions(id,campaign_id,ruleset_version,round,phase,initiative_dc,version,started_at) VALUES(?,?,'1.1',1,'initiative',?,0,?)",
        id,
        campaignId,
        change.dc,
        now,
      ),
      stmt(
        db,
        'INSERT INTO battle_participants(battle_id,character_id) SELECT ?,value FROM json_each(?)',
        id,
        ids,
      ),
    );
  } else {
    if (!battle || battle.id !== change.battleId || battle.version !== change.version)
      fail(409, '戰鬥狀態已變更，請重新確認');
    ({ id, round, phase } = battle);
    version = battle.version + 1;
    condition =
      'EXISTS (SELECT 1 FROM battle_sessions WHERE id=? AND campaign_id=? AND ended_at IS NULL AND version=?)';
    checks = [id, campaignId, battle.version];
    if (resourceAction) {
      const member = editableMember(view, change.characterId);
      const resolvingPrayer = change.action === 'prayerResult';
      if (!resolvingPrayer && (member.dead || !['allies', 'enemies'].includes(phase)))
        fail(409, '目前不能調整戰鬥資源');
      let namedAudit, readyAudit, prayerAudit, enchantmentAudit, costs, characterVersion;
      let prepared = member.prepared;
      let prayer = member.prayer;
      if (enchantmentActions.includes(change.action)) {
        const outcome = await applyEnchantment(db, view, change, op);
        costs = outcome.cost;
        characterVersion = outcome.characterVersion;
        enchantmentAudit = outcome.audit;
        condition += ' AND (' + outcome.condition + ')';
        checks.push(...outcome.args);
        writes.push(...outcome.writes);
      }
      if (change.action === 'named') {
        const available = await loadNamedActions(db, user.user_id, id, member.id);
        const { action, will, restUses } = spendNamedAction(available, member, phase, change);
        costs = action.costs;
        characterVersion = available.characterVersion;
        if (action.willCost || action.restUse) {
          writes.push(
            stmt(
              db,
              "UPDATE characters SET state=json_set(state,'$.will',?,'$.restUses',json(?)),version=version+1 WHERE id=?",
              will,
              JSON.stringify(restUses),
              member.id,
            ),
          );
        }
        const use = action.restUse;
        namedAudit = {
          name: action.name,
          will: action.willCost ? { before: available.will, after: will } : undefined,
          rest: use ? { scope: use.scope, before: use.used, after: use.used + 1 } : undefined,
        };
      }
      if (readyActions.includes(change.action)) {
        ({
          prepared,
          costs,
          characterVersion,
          audit: readyAudit,
        } = await applyReadyChange(db, user.user_id, battle, member, change, op));
      }
      if (change.action === 'pray') {
        const spent = await spendPrayer(db, battle, member, change, op);
        prayer = spent.prayer;
        characterVersion = spent.version;
        costs = { ap: 1, prayer: 1 };
        writes.push(
          stmt(
            db,
            "UPDATE characters SET state=json_set(state,'$.will',?),version=version+1 WHERE id=?",
            spent.will.after,
            member.id,
          ),
        );
        prayerAudit = { belief: prayer.belief, will: spent.will };
      }
      if (resolvingPrayer) {
        prayer = resolvePrayer(member, change);
        costs = {};
        prayerAudit = {
          belief: prayer.belief,
          total: prayer.total,
          success: prayer.success,
        };
      }
      if (characterVersion !== undefined) {
        condition += ' AND EXISTS (SELECT 1 FROM characters WHERE id=? AND version=?)';
        checks.push(member.id, characterVersion);
      }
      const next = applyBattleResources(member, phase, { ...change, costs });
      const written = resourceWrite(
        next,
        prepared,
        prayer && {
          id: prayer.id,
          round: prayer.round,
          belief: prayer.belief,
          total: prayer.total,
          success: prayer.success,
        },
      );
      permission = `EXISTS (
        SELECT 1 FROM campaigns p JOIN access_grants g ON g.campaign_id=p.id
        JOIN characters c ON c.campaign_id=p.id JOIN battle_participants n ON n.character_id=c.id
        WHERE p.id=? AND p.active=1 AND g.user_id=? AND n.battle_id=? AND c.id=?
        AND c.is_active=1
        AND (g.role='dm' OR (g.role='player' AND c.owner_user_id=g.user_id))
        ${resolvingPrayer ? '' : `AND NOT ${dead}`}
        ${change.action !== 'adjust' && !resolvingPrayer ? "AND json_extract(c.state,'$.hp')>0" : ''}
      )`;
      checks.unshift(id, member.id);
      result = JSON.stringify({
        characterId: member.id,
        namedAction: namedAudit,
        readyAction: readyAudit,
        prayer: prayerAudit,
        enchantment: enchantmentAudit,
        changes: Object.fromEntries(
          Object.entries(next)
            .filter(
              ([key, value]) =>
                JSON.stringify(value) !== JSON.stringify(member.resourceDetails[key]),
            )
            .map(([key, value]) => [key, { before: member.resourceDetails[key], after: value }]),
        ),
      });
      writes.push(
        stmt(
          db,
          'UPDATE battle_participants SET ap=?,ba=?,reaction=?,attack_quota=?,cast_quota=?,move_quota=?,round_resources=? WHERE battle_id=? AND character_id=?',
          ...written.balances,
          written.log,
          id,
          member.id,
        ),
      );
    } else if (change.action === 'initiative') {
      if (phase !== 'initiative') fail(409, '先攻已結算');
      const entries = JSON.stringify(change.entries);
      writes.push(
        stmt(
          db,
          `WITH entries AS (
        SELECT json_extract(value,'$.id') id,json_extract(value,'$.total') total,
          json_extract(value,'$.override') override FROM json_each(?)
      ) UPDATE battle_participants SET initiative_total=(SELECT total FROM entries WHERE id=character_id),
        opening_override=(SELECT override FROM entries WHERE id=character_id)
        WHERE battle_id=? AND character_id IN (SELECT id FROM entries)`,
          entries,
          id,
        ),
      );
    } else if (change.action === 'end') {
      const hasUrgent = participants.some((participant) => participant.urgent);
      if (hasUrgent && phase === 'settlement') fail(409, '仍有傷口或死亡豁免待結算');
      phase = hasUrgent ? 'settlement' : 'ended';
      if (phase === 'ended') {
        condition += ` AND NOT EXISTS (
          SELECT 1 FROM battle_participants n JOIN characters c ON c.id=n.character_id
          WHERE n.battle_id=? AND NOT ${dead} AND ${urgent}
        )`;
        checks.push(id);
      }
    } else if (phase === 'initiative') {
      if (participants.some((participant) => participant.total === null && !participant.dead))
        fail(409, '請先為所有存活參戰者記錄先攻');
      phase = 'allies';
      writes.push(
        stmt(
          db,
          `WITH opening AS (
        SELECT character_id, COALESCE(opening_override,initiative_total>=?,0) qualified
        FROM battle_participants WHERE battle_id=?
      ) UPDATE battle_participants SET
        ap=2*(SELECT qualified FROM opening WHERE opening.character_id=battle_participants.character_id),
        ba=(SELECT qualified FROM opening WHERE opening.character_id=battle_participants.character_id),
        attack_quota=(SELECT qualified FROM opening WHERE opening.character_id=battle_participants.character_id),
        cast_quota=(SELECT qualified FROM opening WHERE opening.character_id=battle_participants.character_id),
        move_quota=(SELECT qualified FROM opening WHERE opening.character_id=battle_participants.character_id),
        round_resources='{}' WHERE battle_id=?`,
          battle.dc,
          id,
          id,
        ),
      );
    } else if (phase === 'allies') {
      phase = 'enemies';
    } else if (phase === 'enemies') {
      phase = 'allies';
      round++;
      writes.push(
        stmt(
          db,
          "UPDATE battle_participants SET ap=2,ba=1,reaction=1,attack_quota=1,cast_quota=1,move_quota=1,round_resources=json_object('battlePrayer',json_extract(round_resources,'$.battlePrayer')) WHERE battle_id=?",
          id,
        ),
      );
    } else {
      fail(409, '請完成緊急結算後結束戰鬥');
    }
    writes.push(
      stmt(
        db,
        'UPDATE battle_sessions SET round=?,phase=?,version=?,ended_at=? WHERE id=?',
        round,
        phase,
        version,
        phase === 'ended' ? now : null,
        id,
      ),
    );
  }
  const recordBudget = change.action === 'advance' && phase === 'allies';
  const eventResult =
    change.action === 'start' ? openingRoster : recordBudget ? openingBudget : '?';
  try {
    await db.batch([
      stmt(
        db,
        `INSERT INTO owner_checks(id,ok) SELECT ?,CASE WHEN (${permission}) AND (${condition}) THEN 1 ELSE 0 END`,
        guard,
        campaignId,
        user.user_id,
        ...checks,
      ),
      ...writes,
      stmt(
        db,
        `INSERT INTO battle_events(operation_id,battle_id,actor_id,round,phase,battle_version,request,created_at,result)
          VALUES(?,?,?,?,?,?,?,?,${eventResult})`,
        op,
        id,
        user.user_id,
        round,
        phase,
        version,
        request,
        now,
        eventResult === '?' ? result : id,
      ),
      stmt(db, 'DELETE FROM owner_checks WHERE id=?', guard),
    ]);
  } catch (error) {
    const committed = await replay();
    if (committed) return committed;
    throw error;
  }
  return readBattle(db, user.user_id);
}
