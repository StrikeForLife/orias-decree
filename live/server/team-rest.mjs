import { fail } from './auth.mjs';
import { applyResource } from './game.mjs';
import { isDead } from '../../dist/rules.mjs';
const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);

const summary = (count, rested, replayed = false) => ({
  ok: true,
  count,
  rested,
  skippedDead: count - rested,
  ...(replayed ? { replayed: true } : {}),
});

/** One guarded transaction restores the party within D1's per-request budget. */
export async function restParty(db, session, campaignId, operationId, command) {
  const duration = command.duration ?? 'long';
  const receipt = async () => {
    const row = await stmt(
      db,
      'SELECT * FROM party_rest_requests WHERE operation_id=?',
      operationId,
    ).first();
    if (!row) return null;
    if (
      row.campaign_id !== campaignId ||
      row.actor_id !== session.user_id ||
      row.duration !== duration
    )
      fail(409, '休息操作 ID 已被使用');
    return summary(row.member_count, row.rested_count, true);
  };
  const priorReceipt = await receipt();
  if (priorReceipt) return priorReceipt;
  const { results: characters } = await stmt(
    db,
    'SELECT c.id,c.sheet,c.state,c.version FROM normalized_characters c JOIN characters current ON current.id=c.id AND current.is_active=1 WHERE c.campaign_id=?',
    campaignId,
  ).all();
  const ids = characters.map((c) => operationId + ':' + c.id);
  if (ids.some((id) => id.length > 150)) fail(400, '休息操作 ID 過長');
  const existing = ids.length
    ? (
        await stmt(
          db,
          'SELECT * FROM operations WHERE id IN (SELECT value FROM json_each(?))',
          JSON.stringify(ids),
        ).all()
      ).results
    : [];
  const request = JSON.stringify(command),
    updates = [];
  for (const character of characters) {
    const id = operationId + ':' + character.id,
      prior = existing.find((row) => row.id === id);
    if (prior) {
      if (
        prior.actor_id !== session.user_id ||
        prior.character_id !== character.id ||
        prior.request !== request
      )
        fail(409, '休息操作 ID 已被使用');
      continue;
    }
    const before = JSON.parse(character.state),
      rested = !isDead(before);
    updates.push({
      id: character.id,
      operationId: id,
      version: character.version,
      before: character.state,
      rested,
      after: rested
        ? JSON.stringify(applyResource(before, JSON.parse(character.sheet), command))
        : null,
    });
  }
  // Before receipts existed, all party operation rows were committed together.
  // A retry of one of those requests must leave newly joined members alone.
  if (existing.length) return (await receipt()) ?? summary(existing.length, existing.length, true);
  const guard = 'rest:' + crypto.randomUUID(),
    payload = JSON.stringify(updates),
    rested = updates.filter((entry) => entry.rested).length;
  try {
    await db.batch([
      stmt(
        db,
        "INSERT INTO owner_checks(id,ok) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM campaigns p JOIN access_grants a ON a.campaign_id=p.id WHERE p.id=? AND p.active=1 AND a.user_id=? AND a.role='dm') AND (SELECT COUNT(*) FROM characters WHERE campaign_id=? AND is_active=1)=? AND NOT EXISTS(SELECT 1 FROM json_each(?) r LEFT JOIN characters c ON c.id=json_extract(r.value,'$.id') WHERE c.id IS NULL OR c.campaign_id<>? OR c.is_active<>1 OR c.version<>json_extract(r.value,'$.version') OR EXISTS(SELECT 1 FROM operations o WHERE o.id=json_extract(r.value,'$.operationId'))) THEN 1 ELSE 0 END",
        guard,
        campaignId,
        session.user_id,
        campaignId,
        characters.length,
        payload,
        campaignId,
      ),
      stmt(
        db,
        'INSERT INTO party_rest_requests(operation_id,campaign_id,actor_id,duration,member_count,rested_count,created_at) VALUES(?,?,?,?,?,?,?)',
        operationId,
        campaignId,
        session.user_id,
        duration,
        characters.length,
        rested,
        Date.now(),
      ),
      stmt(
        db,
        "INSERT INTO operations(id,actor_id,character_id,request,before_state,after_state,result_version,created_at) SELECT json_extract(value,'$.operationId'),?,json_extract(value,'$.id'),?,json_extract(value,'$.before'),json_extract(value,'$.after'),json_extract(value,'$.version')+1,? FROM json_each(?) WHERE json_extract(value,'$.rested')=1",
        session.user_id,
        request,
        Date.now(),
        payload,
      ),
      stmt(
        db,
        "WITH recovered AS (SELECT json_extract(value,'$.id') id,json_extract(value,'$.after') after_state FROM json_each(?) WHERE json_extract(value,'$.rested')=1) UPDATE characters SET state=(SELECT after_state FROM recovered WHERE recovered.id=characters.id),version=version+1 WHERE id IN (SELECT id FROM recovered)",
        payload,
      ),
      stmt(db, 'DELETE FROM owner_checks WHERE id=?', guard),
    ]);
  } catch (error) {
    const recorded = await receipt();
    if (recorded) return recorded;
    throw error;
  }
  return summary(characters.length, rested);
}
