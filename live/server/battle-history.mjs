import { fail } from './auth.mjs';
import { integer } from './game.mjs';
import { resourceLabels, shortcutOptions } from './battle-resources.mjs';

const stmt = (db, sql, ...params) => db.prepare(sql).bind(...params);
const dm = `EXISTS (SELECT 1 FROM access_grants g WHERE g.campaign_id=p.id AND g.user_id=? AND g.role='dm')`;
const overview = `b.id,b.ruleset_version rulesetVersion,b.started_at startedAt,b.ended_at endedAt,
  b.round,b.phase,b.initiative_dc dc`;
const vitals = [
  ['hp', '生命'],
  ['temp', '護盾'],
  ['will', '意志'],
  ['wounds', '傷口'],
  ['exhaustion', '力竭'],
];

function publicVitals(column) {
  const keys = vitals.map(([key]) => {
    const expression = key === 'wounds' ? 'json_array_length' : 'json_extract';
    return `'${key}',${expression}(o.${column},'$.${key}')`;
  });
  return `json_object(${keys.join(',')})`;
}

function eventCursor(value) {
  if (value === null) return [null, null, null];
  if (/^\d+$/.test(value)) return [integer(Number(value), 0, Number.MAX_SAFE_INTEGER), 0, 0];
  let parts;
  try {
    parts = JSON.parse(value);
  } catch {
    fail(400, '戰鬥紀錄查詢無效');
  }
  if (!Array.isArray(parts) || parts.length !== 3 || ![0, 1].includes(parts[1]))
    fail(400, '戰鬥紀錄查詢無效');
  integer(parts[0], 0, Number.MAX_SAFE_INTEGER);
  integer(parts[2], 0, Number.MAX_SAFE_INTEGER);
  return parts;
}

function viewEvent(row) {
  const request = JSON.parse(row.request);
  const result = JSON.parse(row.result) ?? {};
  if (row.stream === 1) {
    return {
      version: row.version,
      round: row.eventRound,
      phase: row.eventPhase,
      at: row.at,
      action: 'characterResource',
      kind: request.kind,
      duration: request.duration,
      characterId: result.characterId,
      undone: Boolean(result.undone),
      changes: vitals.flatMap(([key, label]) =>
        result.before[key] === result.after[key] ||
        result.before[key] === null ||
        result.after[key] === null
          ? []
          : [{ label, before: result.before[key], after: result.after[key] }],
      ),
    };
  }
  const named = result.namedAction;
  const ready = result.readyAction;
  return {
    version: row.version,
    round: row.eventRound,
    phase: row.eventPhase,
    at: row.at,
    action: request.action,
    characterId: result.characterId ?? request.characterId,
    mode: request.action === 'adjust' ? request.mode : undefined,
    shortcut: shortcutOptions.find(({ id }) => id === (request.shortcut ?? ready?.source?.shortcut))
      ?.label,
    named:
      request.action === 'named' || ready?.source?.kind === 'spell'
        ? {
            name: named?.name ?? ready?.name,
            contentId: ready?.source?.contentId ?? request.contentId,
            kind: ready?.source?.kind ?? request.kind,
            actionKey: ready?.source?.actionKey ?? request.actionKey,
          }
        : undefined,
    changes: Object.entries(result.changes ?? {})
      .filter(([key]) => Object.hasOwn(resourceLabels, key))
      .map(([key, { before, after }]) => ({
        label: resourceLabels[key],
        before: before.remaining,
        after: after.remaining,
      })),
    will: named?.will ?? result.prayer?.will,
    prayer: result.prayer && {
      belief: result.prayer.belief,
      total: result.prayer.total,
      success: result.prayer.success,
    },
    rest: named?.rest,
    enchantment: result.enchantment,
  };
}

export async function readBattleHistory(db, userId, params) {
  const permitted = await stmt(
    db,
    `SELECT 1 FROM campaigns p WHERE p.active=1 AND ${dm}`,
    userId,
  ).first();
  if (!permitted) fail(403, '戰鬥紀錄只供戰役 DM 查看');

  const battleId = params.get('battleId');
  const before = params.get('before');
  if (
    (battleId !== null && (!battleId || battleId.length > 150)) ||
    (before !== null && (!before || before.length > 150))
  )
    fail(400, '戰鬥紀錄查詢無效');
  if (!battleId) {
    const { results } = await stmt(
      db,
      `SELECT ${overview} FROM battle_sessions b JOIN campaigns p ON p.id=b.campaign_id AND p.active=1
        WHERE ${dm} AND (? IS NULL OR (b.started_at,b.id) < (
          SELECT prev.started_at,prev.id FROM battle_sessions prev WHERE prev.id=? AND prev.campaign_id=p.id
        ))
        ORDER BY b.started_at DESC,b.id DESC LIMIT 13`,
      userId,
      before,
      before,
    ).all();
    return { battles: results.slice(0, 12), next: results.length > 12 ? results[11].id : null };
  }
  const cursor = eventCursor(before);
  const { results } = await stmt(
    db,
    `WITH scoped AS (
      SELECT ${overview} FROM battle_sessions b JOIN campaigns p ON p.id=b.campaign_id AND p.active=1
      WHERE b.id=? AND ${dm}
    ), timeline AS (
      SELECT e.battle_version version,0 stream,0 sequence,e.round eventRound,
        e.phase eventPhase,e.created_at at,e.request,e.result
      FROM battle_events e JOIN scoped b ON b.id=e.battle_id
      UNION ALL
      SELECT r.battle_version,1,r.sequence,r.round,r.phase,o.created_at,
        json_object('kind',json_extract(o.request,'$.kind'),'duration',json_extract(o.request,'$.duration')),
        json_object('characterId',o.character_id,'undone',o.undone_by IS NOT NULL,
          'before',${publicVitals('before_state')},'after',${publicVitals('after_state')})
      FROM battle_character_operations r JOIN scoped b ON b.id=r.battle_id
      JOIN operations o ON o.id=r.operation_id
    )
    SELECT b.*,
      COALESCE(
        (SELECT json_extract(opened.result,'$.participants') FROM battle_events opened
          WHERE opened.battle_id=b.id AND opened.battle_version=0),
        (SELECT json_group_array(json_object('id',n.character_id)) FROM battle_participants n WHERE n.battle_id=b.id)
      ) roster,
      e.*
      FROM scoped b LEFT JOIN timeline e ON (? IS NULL OR (e.version,e.stream,e.sequence)<(?,?,?))
      ORDER BY e.version DESC,e.stream DESC,e.sequence DESC LIMIT 31`,
    battleId,
    userId,
    cursor[0],
    ...cursor,
  ).all();
  const first = results[0];
  if (!first) fail(404, '找不到此戰鬥紀錄');
  const { id, rulesetVersion, startedAt, endedAt, round, phase, dc, roster } = first;
  return {
    battle: { id, rulesetVersion, startedAt, endedAt, round, phase, dc },
    participants: JSON.parse(roster),
    events: results
      .slice(0, 30)
      .filter(({ version }) => version !== null)
      .map(viewEvent),
    next:
      results.length > 30
        ? JSON.stringify([results[29].version, results[29].stream, results[29].sequence])
        : null,
  };
}
