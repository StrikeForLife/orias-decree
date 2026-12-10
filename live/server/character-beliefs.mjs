import { fail } from './auth.mjs';
import { beliefName, beliefTitle } from './catalog-availability.mjs';
import { integer, splitIds } from './game.mjs';

const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
const available = `d.archived=0 AND COALESCE(json_extract(d.payload,'$.Enable'),1) NOT IN (0,'FALSE','false')`;
const owner = `EXISTS (SELECT 1 FROM characters c JOIN campaigns p ON p.id=c.campaign_id AND p.active=1
  JOIN access_grants g ON g.campaign_id=p.id AND g.user_id=?
  WHERE c.id=? AND c.version=? AND c.is_active=1 AND c.owner_user_id=g.user_id AND g.role IN ('player','dm'))`;
const dm = `EXISTS (SELECT 1 FROM characters c JOIN campaigns p ON p.id=c.campaign_id AND p.active=1
  JOIN access_grants g ON g.campaign_id=p.id AND g.user_id=? AND g.role='dm'
  WHERE c.id=? AND c.version=? AND c.is_active=1)`;
const targetEnabled = `EXISTS (SELECT 1 FROM definitions d WHERE d.kind='beliefs' AND d.id=? AND ${available})`;
// character_spells records permanent learning. Once CURRENT has been staged,
// require a canonical school/faith relationship; older catalogues use their
// reviewed local relationships and do not depend on spell names.
const evidence = `
  SELECT l.spell_id,COALESCE(rb.target_id,school.belief_id) beliefId
  FROM character_spells l JOIN catalog_spells spell ON spell.id=l.spell_id
  LEFT JOIN catalog_schools school ON school.id=spell.school_id
  LEFT JOIN ruleset_links rs ON rs.ruleset_version='1.1' AND rs.source_kind='spell'
    AND rs.source_id=l.spell_id AND rs.relation='school'
  LEFT JOIN ruleset_links rb ON rb.ruleset_version='1.1' AND rb.source_kind='school'
    AND rb.source_id=rs.target_id AND rb.relation='initial_belief'
  WHERE l.character_id=? AND (rb.target_id IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM ruleset_releases WHERE ruleset_version='1.1'
  )) AND NOT EXISTS (
    SELECT 1 FROM catalog_schools x WHERE x.main_spell_id=l.spell_id
  ) AND NOT EXISTS (
    SELECT 1 FROM ruleset_links k WHERE k.ruleset_version='1.1' AND k.relation='key_spell'
    AND k.target_id=l.spell_id
  )`;
const qualifies = `(SELECT COUNT(DISTINCT spell_id) FROM (${evidence}) WHERE beliefId=?)>=2`;

export async function readCharacterBeliefs(db, c) {
  const [beliefs, proof, requests] = await Promise.all([
    stmt(
      db,
      `SELECT b.id,${beliefName} name,${beliefTitle} title FROM catalog_beliefs b JOIN definitions d ON d.id=b.id AND d.kind='beliefs'
      WHERE ${available} ORDER BY name,b.id`,
    ).all(),
    stmt(db, evidence, c.id).all(),
    stmt(
      db,
      "SELECT id,belief_id beliefId,requested_at at FROM character_belief_requests WHERE character_id=? AND status='pending' ORDER BY requested_at,id",
      c.id,
    ).all(),
  ]);
  const owned = new Set(splitIds(JSON.parse(c.sheet).Beliefs));
  return {
    version: c.version,
    options: beliefs.results
      .filter(({ id }) => !owned.has(id))
      .map((belief) => ({
        ...belief,
        qualifyingSpells: [
          ...new Set(
            proof.results
              .filter(({ beliefId }) => beliefId === belief.id)
              .map(({ spell_id }) => spell_id),
          ),
        ],
      })),
    pending: requests.results,
  };
}

export async function changeCharacterBelief(db, user, c, b, ownsCharacter) {
  const { action, beliefId, operationId, requestId } = b ?? {};
  if (
    !['request', 'approve', 'deny', 'grant'].includes(action) ||
    typeof beliefId !== 'string' ||
    !/^[-\w]{1,100}$/.test(beliefId) ||
    typeof operationId !== 'string' ||
    !/^[\w.-]{8,100}$/.test(operationId)
  )
    fail(400, '信念操作無效');
  const requesting = action === 'request';
  const deciding = action === 'approve' || action === 'deny';
  if (requesting ? !ownsCharacter : c.role !== 'dm') fail(403, '沒有此信念操作權');
  if (deciding && (typeof requestId !== 'string' || !/^[\w.-]{8,100}$/.test(requestId)))
    fail(400, '缺少待處理申請');
  const version = integer(b.version, 0, Number.MAX_SAFE_INTEGER - 1);
  const request = JSON.stringify({
    kind: 'beliefDecision',
    action,
    beliefId,
    requestId: deciding ? requestId : undefined,
    version,
  });
  const replay = async () => {
    const prior = await stmt(
      db,
      'SELECT actor_id,character_id,request,result_version FROM operations WHERE id=?',
      operationId,
    ).first();
    if (!prior) return null;
    if (prior.actor_id !== user.user_id || prior.character_id !== c.id || prior.request !== request)
      fail(409, '信念操作 ID 已被使用');
    return { ok: true, version: prior.result_version, replayed: true };
  };
  const prior = await replay();
  if (prior) return prior;
  if (version !== c.version) fail(409, '角色已更新，請重新載入');
  const known = splitIds(JSON.parse(c.sheet).Beliefs);
  if (action !== 'deny' && known.includes(beliefId)) fail(409, '角色已取得這項信念');
  if (
    action !== 'deny' &&
    !(await stmt(db, `SELECT ${targetEnabled} enabled`, beliefId).first())?.enabled
  )
    fail(409, '這項信念目前未開放取得');
  if (
    (requesting || action === 'approve') &&
    !(await stmt(db, `SELECT ${qualifies} eligible`, c.id, beliefId).first())?.eligible
  )
    fail(409, '須永久習得同一信念旗下兩個不同普通法術');
  const pending = await stmt(
    db,
    "SELECT id FROM character_belief_requests WHERE character_id=? AND belief_id=? AND status='pending'",
    c.id,
    beliefId,
  ).first();
  if (requesting && pending) fail(409, '這項信念已有待審申請');
  if (deciding && pending?.id !== requestId) fail(409, '這份申請已處理或不存在');

  const guard = 'belief:' + crypto.randomUUID();
  const now = Date.now();
  const granting = action === 'approve' || action === 'grant';
  const checks = [requesting ? owner : dm];
  const args = [user.user_id, c.id, version];
  if (action !== 'deny') {
    checks.push(targetEnabled);
    args.push(beliefId);
  }
  if (requesting || action === 'approve') {
    checks.push(qualifies);
    args.push(c.id, beliefId);
  }
  if (deciding) {
    checks.push(
      "EXISTS (SELECT 1 FROM character_belief_requests WHERE id=? AND character_id=? AND belief_id=? AND status='pending')",
    );
    args.push(requestId, c.id, beliefId);
  }
  const writes = [
    stmt(
      db,
      `INSERT INTO owner_checks(id,ok) SELECT ?,CASE WHEN ${checks.join(' AND ')} THEN 1 ELSE 0 END`,
      guard,
      ...args,
    ),
  ];
  if (requesting)
    writes.push(
      stmt(
        db,
        'INSERT INTO character_belief_requests(id,character_id,belief_id,requested_by,requested_at) VALUES(?,?,?,?,?)',
        operationId,
        c.id,
        beliefId,
        user.user_id,
        now,
      ),
    );
  else
    writes.push(
      stmt(
        db,
        "UPDATE character_belief_requests SET status=?,decided_by=?,decided_at=? WHERE character_id=? AND belief_id=? AND status='pending'",
        action === 'deny' ? 'denied' : 'approved',
        user.user_id,
        now,
        c.id,
        beliefId,
      ),
    );
  if (granting)
    writes.push(
      stmt(
        db,
        "UPDATE characters SET sheet=json_set(sheet,'$.Beliefs',?),version=version+1 WHERE id=? AND version=?",
        [...known, beliefId].join(' , '),
        c.id,
        version,
      ),
    );
  const resultVersion = version + Number(granting);
  writes.push(
    stmt(
      db,
      'INSERT INTO operations(id,actor_id,character_id,request,before_state,after_state,result_version,created_at) VALUES(?,?,?,?,?,?,?,?)',
      operationId,
      user.user_id,
      c.id,
      request,
      c.state,
      c.state,
      resultVersion,
      now,
    ),
    stmt(db, 'DELETE FROM owner_checks WHERE id=?', guard),
  );
  try {
    await db.batch(writes);
  } catch (error) {
    const committed = await replay();
    if (committed) return committed;
    throw error;
  }
  return { ok: true, version: resultVersion };
}
