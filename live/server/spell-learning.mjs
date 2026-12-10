import { fail } from './auth.mjs';
import { enabledAt } from './catalog-availability.mjs';
import { integer } from './game.mjs';

const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
const eligible = `SELECT spell.id,spell.name_zh name FROM catalog_spells spell
  JOIN definitions d ON d.kind='spell' AND d.id=spell.id AND d.archived=0
  JOIN definitions school ON school.kind='school' AND school.id=spell.school_id AND school.archived=0
  JOIN catalog_schools s ON s.id=school.id
  JOIN definitions parent ON parent.kind='class' AND parent.id=s.class_id AND parent.archived=0
  JOIN ruleset_content r ON r.ruleset_version='1.1' AND r.kind='spell' AND r.content_id=spell.id
  WHERE json_extract(r.payload,'$.類型')='普通法術'
    AND json_extract(r.payload,'$.learning_access')='school_only'
    AND json_extract(r.payload,'$.exception')='dm_individual_permission'
    AND json_extract(r.payload,'$."學派 ID"')=s.id
    AND ${enabledAt('school')}=1 AND ${enabledAt('parent')}=1
    AND NOT EXISTS (SELECT 1 FROM catalog_schools core WHERE core.main_spell_id=spell.id)
    AND NOT EXISTS (SELECT 1 FROM ruleset_links core WHERE core.ruleset_version='1.1'
      AND core.source_kind='school' AND core.relation='key_spell' AND core.target_id=spell.id)`;

export async function learningSpellIds(db, characterId) {
  const { results } = await stmt(
    db,
    `SELECT e.id FROM (${eligible}) e JOIN character_spell_learning g ON g.spell_id=e.id
      WHERE g.character_id=? ORDER BY e.id`,
    characterId,
  ).all();
  return results.map(({ id }) => id);
}

export async function readSpellLearning(db, character) {
  const { id, version, role } = character;
  if (role !== 'dm') return { version, allowed: await learningSpellIds(db, id) };
  const { results } = await stmt(
    db,
    `WITH eligible AS (${eligible})
      SELECT e.id,e.name,1 eligible,EXISTS(SELECT 1 FROM character_spell_learning g
        WHERE g.character_id=? AND g.spell_id=e.id) granted FROM eligible e
      UNION ALL
      SELECT g.spell_id,COALESCE(s.name_zh,g.spell_id),0,1 FROM character_spell_learning g
      LEFT JOIN catalog_spells s ON s.id=g.spell_id
      WHERE g.character_id=? AND NOT EXISTS(SELECT 1 FROM eligible e WHERE e.id=g.spell_id)
      ORDER BY name,id`,
    id,
    id,
  ).all();
  return {
    version,
    allowed: results.filter((row) => row.eligible && row.granted).map((row) => row.id),
    options: results.filter((row) => !row.granted),
    grants: results.filter((row) => row.granted),
  };
}

export async function changeSpellLearning(db, user, character, body) {
  if (character.role !== 'dm') fail(403, '個別習得許可由 DM 管理');
  const { spellId, enabled, operationId } = body ?? {};
  if (
    typeof spellId !== 'string' ||
    !/^[-\w]{1,100}$/.test(spellId) ||
    typeof enabled !== 'boolean' ||
    typeof operationId !== 'string' ||
    !/^[\w.-]{8,100}$/.test(operationId)
  )
    fail(400, '缺少有效的法術許可操作');
  const { id } = character;
  const version = integer(body.version, 0, Number.MAX_SAFE_INTEGER - 1);
  const request = JSON.stringify({ kind: 'spellLearning', spellId, enabled, version });
  const replay = async () => {
    const prior = await stmt(
      db,
      'SELECT actor_id,character_id,request,result_version FROM operations WHERE id=?',
      operationId,
    ).first();
    if (!prior) return null;
    if (prior.actor_id !== user.user_id || prior.character_id !== id || prior.request !== request)
      fail(409, '法術許可操作 ID 已被使用');
    return { ok: true, version: prior.result_version, replayed: true };
  };
  const prior = await replay();
  if (prior) return prior;
  if (version !== character.version) fail(409, '角色已更新，請重新載入');
  const guard = 'spell-learning:' + crypto.randomUUID();
  const canGrant = enabled ? `AND EXISTS(SELECT 1 FROM (${eligible}) WHERE id=?)` : '';
  try {
    await db.batch([
      stmt(
        db,
        `INSERT INTO owner_checks(id,ok) SELECT ?,CASE WHEN EXISTS (
          SELECT 1 FROM characters c JOIN campaigns p ON p.id=c.campaign_id AND p.active=1
          JOIN access_grants g ON g.campaign_id=p.id AND g.user_id=? AND g.role='dm'
          WHERE c.id=? AND c.version=? AND c.is_active=1
        ) ${canGrant} THEN 1 ELSE 0 END`,
        guard,
        user.user_id,
        id,
        version,
        ...(enabled ? [spellId] : []),
      ),
      stmt(
        db,
        enabled
          ? 'INSERT INTO character_spell_learning VALUES(?,?) ON CONFLICT DO NOTHING'
          : 'DELETE FROM character_spell_learning WHERE character_id=? AND spell_id=?',
        id,
        spellId,
      ),
      stmt(db, 'UPDATE characters SET version=version+1 WHERE id=? AND version=?', id, version),
      stmt(
        db,
        'INSERT INTO operations(id,actor_id,character_id,request,before_state,after_state,result_version,created_at) VALUES(?,?,?,?,?,?,?,?)',
        operationId,
        user.user_id,
        id,
        request,
        character.state,
        character.state,
        version + 1,
        Date.now(),
      ),
      stmt(db, 'DELETE FROM owner_checks WHERE id=?', guard),
    ]);
  } catch (error) {
    const committed = await replay();
    if (committed) return committed;
    if (String(error).includes('CHECK constraint failed'))
      fail(409, '法術不可個別授權，或角色與戰役已更新');
    throw error;
  }
  return { ok: true, version: version + 1 };
}
