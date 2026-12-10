import { fail } from './auth.mjs';
import { integer } from './game.mjs';

const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
export const acquiredBelief = `FROM character_beliefs f
  JOIN catalog_beliefs b ON b.id=f.belief_id
  JOIN definitions d ON d.kind='beliefs' AND d.id=b.id AND d.archived=0`;
export function parsePrayerPayment(body) {
  const { beliefId, confirmed } = body;
  if (typeof beliefId !== 'string' || !beliefId || beliefId.length > 150 || confirmed !== true)
    fail(400, '請選擇已取得信念並確認 DM 已裁定');
  return { beliefId, confirmed };
}

export function matchesPrayerPayment(stored, payment) {
  const previous = JSON.parse(stored);
  return Object.entries(payment).every(([key, value]) => previous?.[key] === value);
}

export async function pendingPrayer(db, characterId) {
  return stmt(
    db,
    `SELECT o.id,json_extract(o.request,'$.beliefId') beliefId
    FROM operations o WHERE o.character_id=? AND o.undone_by IS NULL
      AND json_extract(o.request,'$.kind')='pray' AND json_extract(o.request,'$.confirmed')=1
      AND NOT EXISTS (SELECT 1 FROM operations r WHERE r.character_id=o.character_id
        AND json_extract(r.request,'$.kind')='prayerResult' AND json_extract(r.request,'$.prayerId')=o.id)
    ORDER BY o.rowid DESC LIMIT 1`,
    characterId,
  ).first();
}

export function parsePrayerResolution(body) {
  if (typeof body.prayerId !== 'string' || !/^[\w:.-]{8,150}$/.test(body.prayerId))
    fail(400, '缺少祈願紀錄');
  return { prayerId: body.prayerId, total: integer(body.total, -1000, 1000) };
}
