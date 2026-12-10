import { fail } from './auth.mjs';
import { integer, text } from './game.mjs';

const stmt = (db, sql, ...params) => db.prepare(sql).bind(...params);
const managed = `EXISTS (
  SELECT 1 FROM campaigns p JOIN access_grants g ON g.campaign_id=p.id
  WHERE p.id=characters.campaign_id AND p.active=1 AND g.user_id=? AND g.role='dm'
)`;
const inBattle = `EXISTS (
  SELECT 1 FROM battle_participants n JOIN battle_sessions b ON b.id=n.battle_id
  WHERE n.character_id=characters.id AND b.ended_at IS NULL
)`;

export async function inactiveCharacters(db, userId, campaignId) {
  const { results } = await stmt(
    db,
    `SELECT characters.id,profile.name,characters.version FROM characters
      LEFT JOIN character_profiles profile ON profile.id=characters.id
      WHERE characters.campaign_id=? AND characters.is_active=0 AND ${managed}
      ORDER BY profile.name,characters.id`,
    campaignId,
    userId,
  ).all();
  return results;
}

export async function changeCharacterActivation(db, userId, campaignId, body) {
  const id = text(body?.id, 150);
  const version = integer(body.version, 0, Number.MAX_SAFE_INTEGER - 1);
  const { operationId, active } = body;
  if (
    !id ||
    typeof operationId !== 'string' ||
    !/^[\w.-]{8,100}$/.test(operationId) ||
    typeof active !== 'boolean'
  )
    fail(400, '角色狀態操作無效');
  const flag = Number(active);
  const replay = async () => {
    const prior = await stmt(
      db,
      'SELECT * FROM character_activation_events WHERE operation_id=?',
      operationId,
    ).first();
    if (!prior) return null;
    if (
      prior.character_id !== id ||
      prior.campaign_id !== campaignId ||
      prior.actor_id !== userId ||
      prior.is_active !== flag ||
      prior.result_version !== version + 1
    )
      fail(409, '角色狀態操作 ID 已使用');
    return { id, active, version: prior.result_version, replayed: true };
  };
  const prior = await replay();
  if (prior) return prior;
  const character = await stmt(
    db,
    `SELECT is_active,version,${inBattle} participating FROM characters WHERE id=? AND campaign_id=? AND ${managed}`,
    id,
    campaignId,
    userId,
  ).first();
  if (!character) fail(404, '找不到此戰役的角色');
  if (!active && character.participating) fail(409, '角色仍在進行中的戰鬥，請在戰鬥結束後停用');
  if (character.version !== version) fail(409, '角色資料已更新，請重新載入');
  if (character.is_active === flag) fail(409, '角色已處於此狀態');
  try {
    const [updated] = await db.batch([
      stmt(
        db,
        `UPDATE characters SET is_active=?,version=version+1 WHERE id=? AND campaign_id=?
          AND version=? AND is_active<>? AND ${managed} AND (?=1 OR NOT ${inBattle})`,
        flag,
        id,
        campaignId,
        version,
        flag,
        userId,
        flag,
      ),
      stmt(
        db,
        `INSERT INTO character_activation_events(operation_id,character_id,campaign_id,actor_id,is_active,result_version,created_at)
          SELECT ?,?,?,?,?,?,? WHERE changes()=1`,
        operationId,
        id,
        campaignId,
        userId,
        flag,
        version + 1,
        Date.now(),
      ),
    ]);
    if (updated.meta.changes > 0) return { id, active, version: version + 1 };
  } catch (error) {
    const concurrent = await replay();
    if (concurrent) return concurrent;
    throw error;
  }
  const concurrent = await replay();
  if (concurrent) return concurrent;
  fail(409, '角色狀態、權限或參戰名單已變更，請重新載入');
}
