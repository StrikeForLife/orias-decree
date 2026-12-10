import { fail } from './auth.mjs';
import { beliefName, beliefTitle } from './catalog-availability.mjs';
import {
  acquiredBelief,
  parsePrayerPayment,
  parsePrayerResolution,
  pendingPrayer,
} from './prayer.mjs';

const stmt = (db, sql, ...params) => db.prepare(sql).bind(...params);
export const activeBattleParticipant = `EXISTS (
  SELECT 1 FROM battle_participants n
  JOIN battle_sessions b ON b.id=n.battle_id AND b.ended_at IS NULL
  JOIN campaigns p ON p.id=b.campaign_id AND p.active=1
  WHERE n.character_id=characters.id AND b.campaign_id=characters.campaign_id
)`;

export function parsePrayerChange(body) {
  const { characterId } = body;
  if (typeof characterId !== 'string' || !characterId || characterId.length > 150)
    fail(400, '缺少參戰角色');
  return {
    characterId,
    ...(body.action === 'prayerResult' ? parsePrayerResolution(body) : parsePrayerPayment(body)),
  };
}

export async function prayerBeliefs(db, userId, battleId, characterId) {
  const { results } = await stmt(
    db,
    `SELECT DISTINCT b.id,${beliefName} name,${beliefTitle} title ${acquiredBelief}
      JOIN characters c ON c.id=f.character_id
      JOIN battle_participants n ON n.character_id=c.id
      JOIN battle_sessions s ON s.id=n.battle_id AND s.campaign_id=c.campaign_id AND s.ended_at IS NULL
      JOIN campaigns p ON p.id=s.campaign_id AND p.active=1
      WHERE n.battle_id=? AND c.id=? AND EXISTS (SELECT 1 FROM access_grants g
        WHERE g.campaign_id=p.id AND g.user_id=? AND
          (g.role='dm' OR (g.role='player' AND c.owner_user_id=g.user_id)))
      ORDER BY name,b.id`,
    battleId,
    characterId,
    userId,
  ).all();
  return results;
}

export async function spendPrayer(db, battle, member, change, operationId) {
  if (battle.phase !== 'allies' || member.hp <= 0) fail(409, '須於己方階段且有行動資格才能祈願');
  if (member.prayer && member.prayer.total === undefined) fail(409, '請先登記上一筆祈願結果');
  if (member.prayer?.round === battle.round) fail(409, '本輪已祈願');
  if (await pendingPrayer(db, member.id)) fail(409, '請先在角色頁登記戰鬥外祈禱的結果');
  const belief = await stmt(
    db,
    `SELECT ${beliefName} name,c.version,json_extract(c.state,'$.will') will ${acquiredBelief}
      JOIN characters c ON c.id=f.character_id WHERE c.id=? AND b.id=?`,
    member.id,
    change.beliefId,
  ).first();
  if (!belief) fail(409, '只能向角色已取得的信念祈願');
  if (!Number.isSafeInteger(belief.will) || belief.will < 1) fail(409, '意志不足');
  return {
    prayer: {
      id: operationId,
      round: battle.round,
      belief: belief.name || change.beliefId,
    },
    version: belief.version,
    will: { before: belief.will, after: belief.will - 1 },
  };
}

export function resolvePrayer(member, change) {
  const prayer = member.prayer;
  if (!prayer || prayer.id !== change.prayerId || prayer.total !== undefined)
    fail(409, '這筆祈願已結算或已失效');
  return { ...prayer, total: change.total, success: change.total >= 9 };
}
