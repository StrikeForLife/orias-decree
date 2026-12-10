import { fail } from './auth.mjs';

const kinds = ['spell', 'class_perk', 'school_perk'];
const restScopes = ['per_short_rest', 'per_long_rest'];
const conditionKeys = new Set([
  'rule_ids',
  'normal_targeting',
  'normal_resource_checks',
  'canonical_rule_ref',
  'wp_cost',
  'wp_owner',
  'wp_timing',
  'wp_refund_on_failure',
  'requires_cha_check',
]);

export function parseNamedAction(body) {
  const { characterId, kind, contentId, actionKey, confirmed } = body;
  if (
    !kinds.includes(kind) ||
    [characterId, contentId, actionKey].some(
      (value) => typeof value !== 'string' || !value || value.length > 150,
    ) ||
    confirmed !== true
  )
    fail(400, '請選擇有效的具名行動並核對使用條件');
  return { characterId, kind, contentId, actionKey, confirmed };
}

export async function loadNamedActions(db, userId, battleId, characterId) {
  const { results: rows } = await db
    .prepare(
      `SELECT c.version character_version,json_extract(c.state,'$.will') will,
        COALESCE(json_extract(c.state,'$.restUses'),'{}') rest_uses,
        a.*,json_extract(d.payload,'$.法術名稱') spell_name,
        json_extract(d.payload,'$.能力名稱') perk_name,
        json_extract(d.payload,'$.距離、目標與範圍') spell_target,
        json_extract(d.payload,'$.觸發、成本及頻率') perk_timing
      FROM battle_sessions b JOIN campaigns p ON p.id=b.campaign_id AND p.active=1
      JOIN battle_participants n ON n.battle_id=b.id
      JOIN characters c ON c.id=n.character_id AND c.campaign_id=p.id
      JOIN character_profiles profile ON profile.id=c.id
      LEFT JOIN ruleset_actions a ON a.ruleset_version=b.ruleset_version AND (
        (a.content_kind='spell' AND EXISTS (
          SELECT 1 FROM character_spells s WHERE s.character_id=c.id AND s.spell_id=a.content_id
        ) AND NOT EXISTS (
          SELECT 1 FROM ruleset_links key WHERE key.ruleset_version=b.ruleset_version
          AND key.source_kind='school' AND key.relation='key_spell'
          AND key.target_id=a.content_id AND key.source_id IS NOT profile.school_id
        )) OR (a.content_kind IN ('class_perk','school_perk') AND EXISTS (
          SELECT 1 FROM ruleset_links link WHERE link.ruleset_version=a.ruleset_version
          AND link.source_kind=a.content_kind AND link.source_id=a.content_id AND (
            (a.content_kind='class_perk' AND link.relation='class' AND link.target_id=profile.class_id)
            OR (a.content_kind='school_perk' AND link.relation='school' AND link.target_id=profile.school_id)
          )
        ))
      )
      LEFT JOIN ruleset_content d ON d.ruleset_version=a.ruleset_version
        AND d.kind=a.content_kind AND d.content_id=a.content_id
      WHERE b.id=? AND b.ended_at IS NULL AND c.id=? AND EXISTS (
        SELECT 1 FROM access_grants g WHERE g.campaign_id=p.id AND g.user_id=?
        AND (g.role='dm' OR (g.role='player' AND c.owner_user_id=g.user_id))
      ) AND (a.content_kind IS NULL OR a.content_kind='spell'
        OR CAST(json_extract(d.payload,'$.等級') AS INTEGER) BETWEEN 1 AND CAST(profile.level AS INTEGER))
      ORDER BY a.content_kind,a.content_id,a.action_key`,
    )
    .bind(battleId, characterId, userId)
    .all();
  const restUses = JSON.parse(rows[0]?.rest_uses ?? '{}') ?? {};
  return {
    characterVersion: rows[0]?.character_version,
    will: rows[0]?.will,
    restUses,
    options: rows.filter((row) => row.content_kind).map((row) => describeAction(row, restUses)),
  };
}

function describeAction(row, restUses) {
  const source = JSON.parse(row.source_payload);
  const conditions = JSON.parse(row.conditions) ?? {};
  const costs = Object.fromEntries(
    Object.entries({
      ap: row.ap_cost,
      attack: row.attack_quota,
      cast: row.cast_quota,
      move: row.move_quota,
      ba: row.ba_quota,
      reaction: row.reaction_quota,
    }).filter(([, value]) => value > 0),
  );
  const willCost = row.wp_cost ?? 0;
  const scope = row.frequency_scope;
  const rest = restScopes.includes(scope);
  const key = `${row.content_kind}:${row.content_id}`;
  const restUse = rest
    ? { scope, key, limit: row.frequency_limit, used: restUses[scope]?.[key] ?? 0 }
    : null;
  const reactionOnly = costs.reaction > 0 && Object.keys(costs).length === 1;
  // This operation records independent costs only. Linked and conditional effects
  // need their own state before the server can accept them as executable actions.
  const automatic =
    ['primary', 'alternative'].includes(row.action_role) &&
    [row.actor, row.resource_owner, row.statistic_provider].every((value) => value === 'caster') &&
    [null, 'structured_costs_only'].includes(row.implementation_status) &&
    (!costs.reaction || reactionOnly) &&
    (Object.keys(costs).length > 0 || willCost > 0 || rest) &&
    ((scope === 'per_activation' && row.frequency_limit === null) ||
      (rest && Number.isSafeInteger(row.frequency_limit) && row.frequency_limit > 0)) &&
    !source.exclusive_group &&
    [null, 'none', 'normal_cast'].includes(row.cast_event) &&
    [null, 'none'].includes(row.core_event) &&
    Object.keys(conditions).every((key) => conditionKeys.has(key)) &&
    !conditions.requires_cha_check &&
    !conditions.wp_refund_on_failure &&
    (willCost === 0 || (conditions.wp_owner === 'caster' && conditions.wp_timing === 'activation'));
  return {
    kind: row.content_kind,
    contentId: row.content_id,
    actionKey: row.action_key,
    name: row.spell_name || row.perk_name || source.action_name,
    label: source.action_name,
    timing: source.timing || row.perk_timing,
    target: row.spell_target,
    costs,
    willCost,
    restUse,
    reactionOnly,
    automatic,
    readyEligible:
      automatic &&
      row.content_kind === 'spell' &&
      row.action_role === 'primary' &&
      costs.ap === 1 &&
      !costs.ba &&
      !costs.reaction &&
      !willCost &&
      !rest &&
      !source.timing &&
      row.cast_event === 'normal_cast',
  };
}

export function findNamedAction(options, change) {
  const action = options.find(
    (entry) =>
      entry.kind === change.kind &&
      entry.contentId === change.contentId &&
      entry.actionKey === change.actionKey,
  );
  if (!action) fail(409, '角色目前無法使用這項法術或能力');
  return action;
}

export function spendNamedAction({ options, restUses, will }, member, phase, change) {
  const action = findNamedAction(options, change);
  if (!action.automatic) fail(409, '此行動須按條文個別裁定與記錄');
  if (member.hp <= 0) fail(409, '生命不大於零時，例外行動請用個別調整記錄');
  if (phase !== 'allies' && !action.reactionOnly) fail(409, '主動行動須於己方階段使用');
  if (action.willCost > 0 && (!Number.isSafeInteger(will) || will < action.willCost))
    fail(409, '意志不足');
  const use = action.restUse;
  if (use) {
    if (!Number.isSafeInteger(use.used) || use.used < 0 || use.used >= use.limit)
      fail(409, use.scope === 'per_short_rest' ? '短休次數已用盡' : '長休次數已用盡');
    restUses[use.scope] = { ...restUses[use.scope], [use.key]: use.used + 1 };
  }
  return { action, will: action.willCost > 0 ? will - action.willCost : will, restUses };
}
