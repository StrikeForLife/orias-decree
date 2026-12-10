import { fail } from './auth.mjs';
import { integer } from './game.mjs';
import { resourceLabels } from './battle-resources.mjs';

const stmt = (db, sql, ...params) => db.prepare(sql).bind(...params);
const role = `EXISTS (SELECT 1 FROM access_grants g WHERE g.campaign_id=p.id AND g.user_id=? AND g.role='dm')`;
const keys = Object.keys(resourceLabels);
const counts = () => ({
  named: 0,
  genericCast: 0,
  manualCast: 0,
  short: 0,
  long: 0,
  will: 0,
  prayer: 0,
  hpDamage: 0,
  shieldDamage: 0,
});
const resources = () =>
  Object.fromEntries(keys.map((key) => [key, { spent: 0, refunded: 0, granted: 0, available: 0 }]));
const idKey = (...values) => JSON.stringify(values);

function applyEvent(row, member, named) {
  const request = JSON.parse(row.data);
  const result = JSON.parse(row.result) ?? {};
  const ready = result.readyAction;
  if (request.action === 'pray') member.totals.prayer++;
  const source =
    request.action === 'named'
      ? request
      : request.action === 'executeReady'
        ? ready?.source
        : ['activateEnchantment', 'resonate', 'activateDuplex'].includes(request.action) ||
            (request.action === 'enchant' && result.enchantment?.cast === true)
          ? result.enchantment
          : null;
  if (source?.kind && source.contentId && source.actionKey) {
    member.totals.named++;
    const key = idKey(source.kind, source.contentId, source.actionKey);
    const current = named.get(key) ?? {
      kind: source.kind,
      contentId: source.contentId,
      actionKey: source.actionKey,
      name: result.namedAction?.name ?? ready?.name ?? result.enchantment?.name ?? source.contentId,
      activations: 0,
    };
    current.activations++;
    named.set(key, current);
  }
  if (
    (request.action === 'shortcut' && request.shortcut === 'cast') ||
    (request.action === 'executeReady' && ready?.source?.shortcut === 'cast')
  )
    member.totals.genericCast++;
  if (request.action === 'adjust' && request.mode === 'spend' && request.resource === 'cast')
    member.totals.manualCast += result.changes?.cast
      ? result.changes.cast.after.used - result.changes.cast.before.used
      : 0;
  if (result.namedAction?.will) {
    const { before, after } = result.namedAction.will;
    member.totals.will += Math.max(0, before - after);
  }
  if (!result.changes) member.uncertain = true;
  for (const [key, { before, after }] of Object.entries(result.changes ?? {})) {
    if (!Object.hasOwn(resourceLabels, key)) continue;
    const counter = member.resources[key];
    const used = after.used - before.used;
    counter.spent += Math.max(0, used);
    counter.refunded += Math.max(0, -used);
    counter.granted += Math.max(0, after.extra - before.extra);
    if (after.correction !== before.correction) counter.available = null;
  }
}

function applyVitals(row, member) {
  const {
    kind,
    duration,
    undone,
    hpBefore,
    hpAfter,
    tempBefore,
    tempAfter,
    eligibleBefore,
    eligibleAfter,
  } = JSON.parse(row.data);
  if (eligibleBefore !== eligibleAfter && ['allies', 'enemies'].includes(row.phase))
    member.uncertain = true;
  if (undone) return;
  if (kind === 'rest') member.totals[duration === 'short' ? 'short' : 'long']++;
  if (kind === 'damage' || kind === 'settle') {
    if (Number.isFinite(hpBefore) && Number.isFinite(hpAfter))
      member.totals.hpDamage += Math.max(0, hpBefore - hpAfter);
    if (Number.isFinite(tempBefore) && Number.isFinite(tempAfter))
      member.totals.shieldDamage += Math.max(0, tempBefore - tempAfter);
  }
}

function summarize(rows) {
  const battles = new Map();
  for (const row of rows.filter(({ kind }) => kind === 'battle')) {
    const { round, roster, endedAt, rulesetVersion } = JSON.parse(row.data);
    const members = new Map(
      roster.map((profile) => [
        profile.id,
        {
          profile,
          uncertain: false,
          budget: new Map(),
          totals: counts(),
          resources: resources(),
          named: new Map(),
        },
      ]),
    );
    battles.set(row.battleId, { round, endedAt, rulesetVersion, members });
  }
  for (const row of rows) {
    const battle = battles.get(row.battleId);
    if (row.kind === 'budget') {
      for (const entry of JSON.parse(row.data))
        battle.members.get(entry.id)?.budget.set(row.round, entry);
      continue;
    }
    const member = battle?.members.get(row.characterId);
    if (!member) continue;
    if (row.kind === 'action') applyEvent(row, member, member.named);
    if (row.kind === 'vitals') applyVitals(row, member);
  }
  // Tracked rosters are fixed at opening. Missing phase snapshots, HP eligibility
  // changes and corrections make the available denominator uncertain.
  return [...battles.entries()]
    .sort(([, a], [, b]) => b.endedAt - a.endedAt)
    .map(([id, battle]) => ({
      id,
      endedAt: battle.endedAt,
      rulesetVersion: battle.rulesetVersion,
      members: [...battle.members.values()].map((member) => {
        const bases = [...member.budget.values()];
        const complete =
          !member.uncertain &&
          bases.length === battle.round &&
          bases.every(({ eligible }) => eligible === 1);
        for (const [index, key] of keys.entries()) {
          const info = member.resources[key];
          const hasBudget =
            key !== 'prayer' || bases.every((entry) => Number.isInteger(entry.prayer));
          if (complete && hasBudget && info.available !== null)
            info.available =
              info.granted +
              bases.reduce(
                (sum, { base, prayer }) =>
                  sum +
                  (key === 'prayer'
                    ? prayer
                    : index < base.length
                      ? base[index]
                      : Number(base[3] > 0)),
                0,
              );
          else info.available = null;
        }
        return {
          ...member.profile,
          totals: member.totals,
          resources: member.resources,
          named: [...member.named.values()],
        };
      }),
    }));
}

export async function readBattleAnalysis(db, userId, params) {
  const value = params.get('limit') ?? '10';
  if (!/^\d{1,2}$/.test(value)) fail(400, '分析場次範圍無效');
  const limit = integer(Number(value), 1, 20);
  const { results } = await stmt(
    db,
    `WITH permitted AS (SELECT p.id FROM campaigns p WHERE p.active=1 AND ${role}),
    scope AS (
      SELECT b.* FROM battle_sessions b JOIN permitted p ON b.campaign_id=p.id
      WHERE b.ended_at IS NOT NULL ORDER BY b.ended_at DESC,b.id DESC LIMIT ?
    )
    SELECT 'scope' kind,NULL battleId,NULL characterId,NULL round,NULL phase,NULL data,NULL result FROM permitted
    UNION ALL
    SELECT 'battle',b.id,NULL,NULL,NULL,json_object('round',b.round,'endedAt',b.ended_at,
      'rulesetVersion',b.ruleset_version,'roster',json(COALESCE(
        (SELECT json_extract(e.result,'$.participants') FROM battle_events e WHERE e.battle_id=b.id AND e.battle_version=0),
        (SELECT json_group_array(json_object('id',n.character_id)) FROM battle_participants n WHERE n.battle_id=b.id)
      ))),NULL FROM scope b
    UNION ALL
    SELECT 'budget',e.battle_id,NULL,e.round,e.phase,json_extract(e.result,'$.budget'),NULL
      FROM scope b JOIN battle_events e ON e.battle_id=b.id WHERE json_type(e.result,'$.budget')='array'
    UNION ALL
    SELECT 'action',e.battle_id,json_extract(e.request,'$.characterId'),e.round,e.phase,
      json_object('action',json_extract(e.request,'$.action'),'shortcut',json_extract(e.request,'$.shortcut'),
        'mode',json_extract(e.request,'$.mode'),'resource',json_extract(e.request,'$.resource'),
        'kind',json_extract(e.request,'$.kind'),'contentId',json_extract(e.request,'$.contentId'),
        'actionKey',json_extract(e.request,'$.actionKey')),e.result
      FROM scope b JOIN battle_events e ON e.battle_id=b.id WHERE json_type(e.request,'$.characterId')='text'
    UNION ALL
    SELECT 'vitals',r.battle_id,o.character_id,r.round,r.phase,json_object(
      'kind',json_extract(o.request,'$.kind'),'duration',json_extract(o.request,'$.duration'),'undone',o.undone_by IS NOT NULL,
      'hpBefore',json_extract(o.before_state,'$.hp'),'hpAfter',json_extract(o.after_state,'$.hp'),
      'tempBefore',json_extract(o.before_state,'$.temp'),'tempAfter',json_extract(o.after_state,'$.temp'),
      'eligibleBefore',json_extract(o.before_state,'$.hp')>0 AND COALESCE(json_extract(o.before_state,'$.dead'),0)=0 AND COALESCE(json_extract(o.before_state,'$.exhaustion'),0)<6,
      'eligibleAfter',json_extract(o.after_state,'$.hp')>0 AND COALESCE(json_extract(o.after_state,'$.dead'),0)=0 AND COALESCE(json_extract(o.after_state,'$.exhaustion'),0)<6
    ),NULL FROM scope b JOIN battle_character_operations r ON r.battle_id=b.id JOIN operations o ON o.id=r.operation_id
    LIMIT 4501`,
    userId,
    limit,
  ).all();
  if (!results.some(({ kind }) => kind === 'scope')) fail(403, '戰鬥分析只供戰役 DM 查看');
  if (results.length > 4500) fail(409, '這個範圍的操作較多，請選更少場次');
  return { battles: summarize(results), resourceLabels };
}
