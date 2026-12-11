import { restParty } from './team-rest.mjs';
import { changeBattle, readBattle, readBattleActions } from './battle.mjs';
import { readBattleHistory } from './battle-history.mjs';
import { readBattleAnalysis } from './battle-analysis.mjs';
import { activeBattleParticipant } from './battle-prayer.mjs';
import {
  acquiredBelief,
  matchesPrayerPayment,
  parsePrayerPayment,
  parsePrayerResolution,
  pendingPrayer,
} from './prayer.mjs';
import { changeCharacterActivation, inactiveCharacters } from './character-activation.mjs';
import { changeCharacterBelief, readCharacterBeliefs } from './character-beliefs.mjs';
import { changeSpellLearning, learningSpellIds, readSpellLearning } from './spell-learning.mjs';
import { enabledAt, selectionKinds } from './catalog-availability.mjs';
import { changeLoadout } from './loadout.mjs';
import { archiveInfo } from './archive-info.mjs';
import { ownerRoutes, isSiteOwner, claimSiteOwner, selectionGuard } from './owner-admin.mjs';
import { LEGACY_HUMANISM_ID, growthBudget, spellCapacity } from '../../dist/rules.mjs';
import { schoolArtworkError } from '../../dist/school-artwork.mjs';
import {
  HttpError,
  fail,
  random,
  hash,
  cookies,
  cookieNames,
  setCookie,
  originCheck,
  verifyGoogleToken,
  session,
  csrfCheck,
} from './auth.mjs';
import {
  applyResource,
  restCommand,
  derived,
  integer,
  text,
  attrs,
  validateStats,
  validateSpells,
  syncSpellCapacity,
  splitIds,
} from './game.mjs';
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    },
  });
const stmt = (db, sql, ...v) => db.prepare(sql).bind(...v);
const all = async (db, sql, ...v) => (await stmt(db, sql, ...v).all()).results;
async function body(req) {
  if (Number(req.headers.get('Content-Length') || 0) > 150000) fail(413, '提交內容過大');
  const raw = await req.text();
  if (raw.length > 150000) fail(413, '提交內容過大');
  try {
    return JSON.parse(raw);
  } catch {
    fail(400, '提交格式無效');
  }
}
async function active(db) {
  return db.prepare('SELECT * FROM campaigns WHERE active=1').first();
}
async function role(db, userId, campaignId) {
  return (
    (
      await stmt(
        db,
        'SELECT role FROM access_grants WHERE user_id=? AND campaign_id=?',
        userId,
        campaignId,
      ).first()
    )?.role || 'reader'
  );
}
async function character(db, id, user) {
  const row = await stmt(
    db,
    'SELECT c.*,p.active FROM normalized_characters c JOIN campaigns p ON p.id=c.campaign_id JOIN characters current ON current.id=c.id AND current.is_active=1 WHERE c.id=?',
    id,
  ).first();
  if (!row) fail(404, '角色不存在');
  const r = await role(db, user.user_id, row.campaign_id);
  if (!row.active && r !== 'dm') fail(404, '角色不在目前戰役');
  return { ...row, role: r };
}
const owns = (c, s) => c.owner_user_id === s.user_id && ['player', 'dm'].includes(c.role);
const edits = (c, s) => c.role === 'dm' || owns(c, s);
async function requireDM(db, s, campaignId) {
  if ((await role(db, s.user_id, campaignId)) !== 'dm') fail(403, '此操作只限 DM');
}
async function definitions(db, { publicText = false } = {}) {
  const out = { class: [], school: [], spell: [], weapon: [], beliefs: [], background: [] };
  for (const r of await all(
    db,
    `SELECT n.kind,n.payload,n.version,${enabledAt('d')} enabled,r.payload current_rules
      FROM normalized_definitions n JOIN definitions d ON d.kind=n.kind AND d.id=n.id
      LEFT JOIN ruleset_content r ON n.kind IN ('class','school','spell') AND r.kind=n.kind
        AND r.ruleset_version='1.1' AND r.content_id=n.id
      WHERE n.archived=0 ORDER BY d.rowid`,
  )) {
    const record = JSON.parse(r.payload);
    if (r.kind === 'school' && schoolArtworkError(record.artwork)) delete record.artwork;
    if (selectionKinds.includes(r.kind)) record.selectionEnabled = Boolean(r.enabled);
    if (r.current_rules) {
      const current = JSON.parse(r.current_rules);
      if (r.kind === 'class' && Number.isInteger(current.oria_pool))
        record.learningPools = ['oria', 'sinan'].filter((pool) =>
          pool === 'oria' ? current.oria_pool === 1 : current.senan_pool === 1,
        );
      else if (r.kind === 'school' && current.school_id === record.system_id)
        record.reference = {
          overview: current['學派描述'],
          passiveName: current.passive_name,
          passiveEnglish: current.passive_en,
          passive: current.passive_text,
        };
      else if (r.kind === 'spell' && current.learning_access) {
        record.learning = {
          key: current['類型'] === '關鍵法術',
          pool: current.pool,
          access: current.learning_access,
        };
      }
      // Use reviewed v1.1 text in the player catalogue. Keep stored definitions
      // intact for owner editing and for relationships and validation on writes.
      if (publicText) {
        const copyText = (field, value) => {
          if (typeof value === 'string' && value.trim()) record[field] = value;
        };
        if (r.kind === 'class') {
          copyText('Class Desc', current['職業描述']);
        } else if (r.kind === 'school' && current.school_id === record.system_id) {
          copyText('Desc', current['學派描述']);
          copyText('Passive', current.passive_text);
        } else if (r.kind === 'spell') {
          copyText('Spell Name (Chinese)', current['法術名稱']);
          copyText('Spell Name (English)', current['英文名稱']);
          copyText('Spell Desc', current['完整效果']);
          copyText('Target', current['距離、目標與範圍']);
          copyText('actionSummary', current['行動成本與名額摘要']);
        }
      }
    }
    Object.defineProperty(record, 'selectionRevision', { value: r.version });
    (out[r.kind] ??= []).push(record);
  }
  out.info = await archiveInfo(db);
  return out;
}

async function publicProgression(db) {
  const rows = await all(
    db,
    `SELECT l.target_id ownerId,r.kind,r.payload
    FROM ruleset_links l JOIN ruleset_content r
      ON r.ruleset_version=l.ruleset_version AND r.kind=l.source_kind AND r.content_id=l.source_id
    JOIN definitions d ON d.kind=l.target_kind AND d.id=l.target_id AND d.archived=0
    WHERE l.ruleset_version='1.1' AND (
      (r.kind='class_perk' AND l.relation='class' AND l.target_kind='class')
      OR (r.kind='school_perk' AND l.relation='school' AND l.target_kind='school')
    ) ORDER BY r.content_id`,
  );
  return rows.flatMap(({ ownerId, kind, payload }) => {
    const p = JSON.parse(payload);
    const level = p['等級'];
    if (!Number.isInteger(level) || level < 1 || level > 8 || !p['能力名稱'] || !p['規則條文'])
      return [];
    return [
      {
        ownerId,
        kind,
        level,
        name: p['能力名稱'],
        english: p['英文名稱'],
        text: p['規則條文'],
        timing: p['觸發、成本及頻率'],
      },
    ];
  });
}

function guardLoadout(db, defs, body, learned, retainIdentity, background) {
  const refs = new Map();
  const add = (kind, id, mustBeOpen = false) => {
    const key = kind + ':' + id;
    const record = defs[kind].find((entry) => entry.system_id === id);
    refs.set(key, [kind, id, record?.selectionRevision, mustBeOpen || refs.get(key)?.[3]]);
  };
  const needsOpenIdentity = !retainIdentity || body.spells.some((id) => !learned.has(id));
  add('class', body.classId, needsOpenIdentity);
  add('school', body.schoolId, needsOpenIdentity);
  if (background) {
    add('background', background);
    const school = defs.school.find((entry) => entry.system_id === body.schoolId);
    const belief = defs.beliefs.find((entry) => entry.system_id === school?.Belief);
    if (school?.Belief === LEGACY_HUMANISM_ID && !belief) fail(409, '此法源道的初始信念仍待確認');
    if (belief) add('beliefs', belief.system_id);
  }
  for (const id of body.spells) {
    add('spell', id);
    const spell = defs.spell.find((entry) => entry.system_id === id);
    const school = defs.school.find((entry) => entry.system_id === spell.School);
    if (school) {
      const newSpell = !learned.has(id);
      add('school', school.system_id, newSpell);
      add('class', school.Class, newSpell);
    }
  }
  return selectionGuard(db, [...refs.values()]);
}
function toSheet(row) {
  const sheet = JSON.parse(row.sheet),
    state = JSON.parse(row.state);
  return {
    ...sheet,
    system_id: row.id,
    Campaign: row.campaign_id,
    'Current Health': String(state.hp),
    'Current Willpower': String(state.will),
  };
}
async function bootstrap(db, s) {
  const campaign = await active(db),
    isDM = !!(await stmt(
      db,
      "SELECT 1 FROM access_grants WHERE user_id=? AND role='dm'",
      s.user_id,
    ).first());
  const defs = await definitions(db, { publicText: true }),
    rows = campaign
      ? await all(
          db,
          'SELECT c.* FROM normalized_characters c JOIN characters current ON current.id=c.id AND current.is_active=1 WHERE c.campaign_id=? ORDER BY current.rowid',
          campaign.id,
        )
      : [];
  const state = {},
    permissions = {},
    sheets = [],
    notes = {};
  const r = campaign ? await role(db, s.user_id, campaign.id) : 'reader';
  const caps = {};
  for (const row of rows) {
    const c = { ...row, role: r },
      owner = owns(c, s),
      dm = r === 'dm',
      sheet = toSheet(row);
    const sp = await all(db, 'SELECT spell_id FROM character_spells WHERE character_id=?', row.id),
      wp = await all(
        db,
        'SELECT weapon_id,quantity FROM character_weapons WHERE character_id=?',
        row.id,
      );
    sheet.Spells = sp.map((x) => x.spell_id).join(' , ');
    sheet.Weapons = wp.flatMap((x) => Array(x.quantity).fill(x.weapon_id)).join(' , ');
    delete sheet.Inventory;
    delete sheet.Notes;
    state[row.id] = JSON.parse(row.state);
    if (!owner && !dm) {
      delete state[row.id].general;
      delete state[row.id].inventory;
      delete state[row.id].restUses;
    }
    permissions[row.id] = {
      edit: edits(c, s),
      private: owner || dm,
      notesWrite: owner,
      classUnlocked: dm && !!row.edit_class,
      spellsUnlocked: dm && !!row.edit_spells,
      editClass: owner && !!row.edit_class,
      editSpells: owner && !!row.edit_spells,
      owner,
      version: row.version,
    };
    if (owner) caps[sheet.Class] = Math.max(caps[sheet.Class] || 0, Number(sheet.Level));
    if (owner || dm)
      notes[row.id] = await all(
        db,
        'SELECT id,title,date,body,version FROM session_notes WHERE character_id=? AND deleted=0 ORDER BY date,id',
        row.id,
      );
    sheets.push(sheet);
  }
  for (const cl of defs.class)
    for (let i = 1; i <= 8; i++)
      if (r !== 'dm' && i > (caps[cl.system_id] || 0)) delete cl[`Level ${i} Perk`];
  return {
    user: { id: s.user_id, name: s.name, email: s.email },
    csrf: s.csrf,
    isDM,
    isOwner: await isSiteOwner(db, s.user_id),
    role: r,
    data: {
      ...defs,
      progression: await publicProgression(db),
      character: sheets,
      campaign: campaign
        ? [
            {
              system_id: campaign.id,
              'Campaign Name (Chinese)': campaign.name,
              'Campaign Name (English)': campaign.name_en,
              Intro: campaign.intro,
              Status: 'TRUE',
            },
          ]
        : [],
    },
    state: { characters: state, notes },
    permissions,
    campaigns: isDM ? await all(db, 'SELECT * FROM campaigns') : [],
  };
}
async function login(req, env, verifier) {
  originCheck(req, env);
  const b = await body(req),
    names = cookieNames(env),
    nonce = cookies(req)[names.nonce];
  if (!nonce || b.nonce !== nonce) fail(403, '登入驗證已過期');
  const claims = await verifier(b.credential, env.GOOGLE_CLIENT_ID, nonce);
  let user = await stmt(env.DB, 'SELECT * FROM users WHERE google_sub=?', claims.sub).first();
  if (!user) {
    const id = crypto.randomUUID();
    await stmt(
      env.DB,
      'INSERT INTO users(id,google_sub,email,name) VALUES(?,?,?,?) ON CONFLICT(google_sub) DO NOTHING',
      id,
      claims.sub,
      claims.email,
      claims.name || claims.email,
    ).run();
    user = await stmt(env.DB, 'SELECT * FROM users WHERE google_sub=?', claims.sub).first();
  }
  // Email is used only to accept pre-existing invitations where Google is authoritative.
  const authoritative = claims.email.endsWith('@gmail.com') || !!claims.hd;
  if (authoritative)
    await env.DB.batch([
      stmt(
        env.DB,
        'UPDATE access_grants SET user_id=?,google_sub=? WHERE email=? AND (user_id IS NULL OR user_id=?) AND (google_sub IS NULL OR google_sub=?)',
        user.id,
        claims.sub,
        claims.email,
        user.id,
        claims.sub,
      ),
      stmt(
        env.DB,
        'UPDATE characters SET owner_user_id=? WHERE owner_email=? AND owner_user_id IS NULL AND EXISTS(SELECT 1 FROM access_grants a WHERE a.user_id=? AND a.campaign_id=characters.campaign_id)',
        user.id,
        claims.email,
        user.id,
      ),
    ]);
  await claimSiteOwner(env.DB, user, claims, env.OWNER_EMAIL);
  const token = random(),
    csrf = random();
  await stmt(
    env.DB,
    'INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES(?,?,?,?)',
    await hash(token),
    user.id,
    csrf,
    Date.now() + 8 * 3600000,
  ).run();
  const response = json({ ok: true });
  response.headers.append('Set-Cookie', setCookie(names.session, token, 28800, env));
  response.headers.append('Set-Cookie', setCookie(names.nonce, '', 0, env));
  return response;
}
/** CAS + transactional operation record: retries cannot apply a resource change twice. */
async function resource(db, s, id, b) {
  if (typeof b?.operationId !== 'string' || !/^[\w:.-]{8,150}$/.test(b.operationId))
    fail(400, '缺少有效操作 ID');
  if (!b.command || typeof b.command !== 'object' || Array.isArray(b.command))
    fail(400, '角色操作格式無效');
  let c = await character(db, id, s);
  if (!edits(c, s)) fail(403, '沒有角色編輯權');
  const praying = b.command.kind === 'pray';
  const settlingPrayer = b.command.kind === 'prayerResult';
  const command =
    b.command.kind === 'rest'
      ? restCommand(b.command.duration)
      : settlingPrayer
        ? { kind: 'prayerResult', ...parsePrayerResolution(b.command) }
        : praying && 'confirmed' in b.command
          ? { kind: 'pray', ...parsePrayerPayment(b.command) }
          : b.command;
  if (b.command?.kind === 'adjust' && c.role !== 'dm') fail(403, '資源調整只限 DM');
  if (command.kind === 'rest' && c.role !== 'dm') fail(403, '休息由 DM 管理');
  const request = JSON.stringify(command);
  const matches = (stored) =>
    stored === request ||
    (praying && command.confirmed === true && matchesPrayerPayment(stored, command));
  const existing = await stmt(db, 'SELECT * FROM operations WHERE id=?', b.operationId).first();
  if (existing) {
    if (
      existing.actor_id !== s.user_id ||
      existing.character_id !== id ||
      !matches(existing.request)
    )
      fail(409, '操作 ID 已被使用');
    return { state: JSON.parse(c.state), version: c.version, replayed: true };
  }
  if (praying && command === b.command) parsePrayerPayment(command);
  const beliefCheck = `EXISTS (SELECT 1 ${acquiredBelief} WHERE f.character_id=characters.id AND f.belief_id=?)`;
  // A wound index, death save, or absolute DM draft can be based on a specific view.
  const expected =
    command.kind === 'deathSave' ||
    (['settle', 'adjust'].includes(command.kind) && b.version !== undefined)
      ? integer(b.version, 0, Number.MAX_SAFE_INTEGER)
      : command.kind === 'settle'
        ? c.version
        : null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (expected !== null && expected !== c.version)
      fail(
        409,
        command.kind === 'adjust' ? '角色已更新，請重新核對資源草稿' : '角色已更新，請重新確認結算',
      );
    if (!edits(c, s) || (['adjust', 'rest'].includes(command.kind) && c.role !== 'dm'))
      fail(403, '沒有角色操作權');
    if ((praying || settlingPrayer) && !c.active) fail(409, '祈禱須在啟用戰役處理');
    if (praying) {
      if (await pendingPrayer(db, id)) fail(409, '請先登記上一筆祈禱的結果');
      if (
        !(await stmt(
          db,
          `SELECT 1 FROM characters WHERE id=? AND ${beliefCheck}`,
          id,
          command.beliefId,
        ).first())
      )
        fail(400, '請選擇角色已取得且可查閱的信念');
    }
    if (settlingPrayer && (await pendingPrayer(db, id))?.id !== command.prayerId)
      fail(409, '這筆祈禱已結算或不屬於此角色');
    if (
      command.kind === 'pray' &&
      (await stmt(
        db,
        `SELECT 1 FROM characters WHERE id=? AND ${activeBattleParticipant}`,
        id,
      ).first())
    )
      fail(409, '參戰角色請在戰鬥追蹤器祈願');
    const before = c.state,
      sheet = toSheet(c),
      next = applyResource(JSON.parse(before), sheet, command),
      after = JSON.stringify(next);
    const result = await db.batch([
      stmt(
        db,
        `UPDATE characters SET state=?,version=version+1 WHERE id=? AND version=? AND is_active=1 AND EXISTS(SELECT 1 FROM access_grants a JOIN campaigns p ON p.id=a.campaign_id WHERE a.user_id=? AND a.campaign_id=characters.campaign_id AND (a.role='dm' OR (?=0 AND a.role='player' AND p.active=1 AND characters.owner_user_id=?)))
          ${praying || settlingPrayer ? 'AND EXISTS (SELECT 1 FROM campaigns WHERE id=characters.campaign_id AND active=1)' : ''}
          ${praying ? `AND NOT ${activeBattleParticipant} AND ${beliefCheck}` : ''}`,
        after,
        id,
        c.version,
        s.user_id,
        ['adjust', 'rest'].includes(command.kind) ? 1 : 0,
        s.user_id,
        ...(praying ? [command.beliefId] : []),
      ),
      stmt(
        db,
        'INSERT INTO operations(id,actor_id,character_id,request,before_state,after_state,result_version,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1',
        b.operationId,
        s.user_id,
        id,
        request,
        before,
        after,
        c.version + 1,
        Date.now(),
      ),
    ]);
    // D1 includes normalization-trigger writes in meta.changes. A successful
    // single-character CAS can therefore report many changes; zero means a miss.
    if (result[0].meta.changes > 0) return { state: next, version: c.version + 1 };
    c = await character(db, id, s);
    const prior = await stmt(db, 'SELECT * FROM operations WHERE id=?', b.operationId).first();
    if (prior) {
      if (prior.actor_id !== s.user_id || prior.character_id !== id || !matches(prior.request))
        fail(409, '操作 ID 衝突');
      return { state: JSON.parse(c.state), version: c.version, replayed: true };
    }
  }
  fail(409, '角色剛被更新，請重新整理後再試');
}
async function routes(req, env, verifier) {
  const url = new URL(req.url),
    db = env.DB,
    path = url.pathname;
  if (path === '/api/auth/config' && req.method === 'GET') {
    if (!env.GOOGLE_CLIENT_ID || !env.APP_ORIGIN)
      return json(
        { configured: false, message: '尚未設定 Google OAuth Client ID；正式登入暫未啟用。' },
        503,
      );
    const nonce = random();
    return json({ configured: true, clientId: env.GOOGLE_CLIENT_ID, nonce }, 200, {
      'Set-Cookie': setCookie(cookieNames(env).nonce, nonce, 600, env),
    });
  }
  if (path === '/api/auth/google' && req.method === 'POST') return login(req, env, verifier);
  const s = await session(req, env);
  if (req.method !== 'GET') csrfCheck(req, s, env);
  if (path.startsWith('/api/owner/'))
    return ownerRoutes(req, env, s, path, req.method === 'GET' ? null : await body(req));
  if (path === '/api/bootstrap' && req.method === 'GET') return json(await bootstrap(db, s));
  if (path === '/api/battle' && req.method === 'GET') return json(await readBattle(db, s.user_id));
  if (path === '/api/battle/actions' && req.method === 'GET')
    return json(await readBattleActions(db, s.user_id, url.searchParams.get('characterId')));
  if (path === '/api/battle/history' && req.method === 'GET')
    return json(await readBattleHistory(db, s.user_id, url.searchParams));
  if (path === '/api/battle/analysis' && req.method === 'GET')
    return json(await readBattleAnalysis(db, s.user_id, url.searchParams));
  if (path === '/api/battle' && req.method === 'POST')
    return json(await changeBattle(db, s, await body(req)));
  if (path === '/api/auth/logout' && req.method === 'POST') {
    await stmt(db, 'DELETE FROM sessions WHERE token_hash=?', s.token_hash).run();
    return json({ ok: true }, 200, {
      'Set-Cookie': setCookie(cookieNames(env).session, '', 0, env),
    });
  }
  let m = path.match(
    /^\/api\/characters\/([^/]+)\/(resource|undo|private|notes|reselect|growth|loadout|beliefs|prayer|spell-learning)$/,
  );
  if (m) {
    const [, id, action] = m,
      c = await character(db, id, s),
      b = req.method === 'GET' ? null : await body(req);
    if (action === 'resource' && req.method === 'POST') return json(await resource(db, s, id, b));
    if (action === 'prayer' && req.method === 'GET') {
      if (!edits(c, s) || !c.active) fail(403, '沒有此角色的祈禱操作權');
      return json({ pending: await pendingPrayer(db, id) });
    }
    if (action === 'beliefs') {
      if (!c.active || !edits(c, s)) fail(403, '沒有此角色的信念操作權');
      if (req.method === 'GET') return json(await readCharacterBeliefs(db, c));
      if (req.method === 'POST') return json(await changeCharacterBelief(db, s, c, b, owns(c, s)));
    }
    if (action === 'spell-learning') {
      if (!c.active || !edits(c, s)) fail(403, '沒有查閱此角色法術許可的權限');
      if (req.method === 'GET') return json(await readSpellLearning(db, c));
      if (req.method === 'POST') return json(await changeSpellLearning(db, s, c, b));
    }
    if (action === 'undo' && req.method === 'POST') {
      if (!edits(c, s)) fail(403, '沒有角色編輯權');
      const op = await stmt(
        db,
        'SELECT * FROM operations WHERE id=? AND actor_id=? AND character_id=?',
        b.operationId,
        s.user_id,
        id,
      ).first();
      if (!op || op.undone_by || c.version !== op.result_version)
        fail(409, '已有後續變更，不能直接撤銷');
      const original = JSON.parse(op.request);
      if (
        original?.kind === 'prayerResult' ||
        (original?.kind === 'pray' && original.confirmed === true)
      )
        fail(409, '祈禱成本在登記時生效');
      if (original?.kind === 'beliefDecision') fail(409, '請使用信念管理處理已取得的信念');
      if (original?.kind === 'spellLearning') fail(409, '請使用法術習得許可管理變更授權');
      if (
        op.id.endsWith(':' + id) &&
        JSON.parse(op.request)?.kind === 'rest' &&
        (await stmt(
          db,
          'SELECT 1 FROM party_rest_requests WHERE campaign_id=? AND operation_id=?',
          c.campaign_id,
          op.id.slice(0, -(id.length + 1)),
        ).first())
      )
        fail(409, '全隊休息不能逐角撤銷');
      const undoId = crypto.randomUUID();
      const r = await db.batch([
        stmt(
          db,
          'UPDATE characters SET state=?,version=version+1 WHERE id=? AND version=? AND is_active=1',
          op.before_state,
          id,
          c.version,
        ),
        stmt(
          db,
          'INSERT INTO operations(id,actor_id,character_id,request,before_state,after_state,result_version,created_at) SELECT ?,?,?,?,?,?,?,? WHERE changes()=1',
          undoId,
          s.user_id,
          id,
          JSON.stringify({ kind: 'undo', of: op.id }),
          c.state,
          op.before_state,
          c.version + 1,
          Date.now(),
        ),
        stmt(
          db,
          'UPDATE operations SET undone_by=? WHERE id=? AND EXISTS(SELECT 1 FROM operations WHERE id=?)',
          undoId,
          op.id,
          undoId,
        ),
      ]);
      if (!r[0].meta.changes) fail(409, '角色已更新，不能撤銷');
      return json({ state: JSON.parse(op.before_state), version: c.version + 1 });
    }
    if (action === 'private' && req.method === 'PATCH') {
      if (!edits(c, s)) fail(403, '沒有編輯權');
      if (!['inventory', 'general'].includes(b.field)) fail(400, '不能修改此欄位');
      const value = text(b.value);
      integer(b.version, 0, Number.MAX_SAFE_INTEGER);
      const st = JSON.parse(c.state);
      st[b.field] = value;
      const result = await stmt(
        db,
        'UPDATE characters SET state=?,version=version+1 WHERE id=? AND version=? AND is_active=1',
        JSON.stringify(st),
        id,
        b.version,
      ).run();
      if (!result.meta.changes) fail(409, '角色資料已更新，請先重新載入');
      return json({ version: b.version + 1, state: st });
    }
    if (action === 'notes') {
      const canWriteNote =
        "EXISTS (SELECT 1 FROM characters owner JOIN campaigns p ON p.id=owner.campaign_id JOIN access_grants g ON g.campaign_id=p.id AND g.user_id=owner.owner_user_id WHERE owner.id=? AND owner.owner_user_id=? AND owner.is_active=1 AND (g.role='dm' OR (g.role='player' AND p.active=1)))";
      if (req.method === 'GET') {
        if (!owns(c, s) && c.role !== 'dm') fail(403, '私人筆記不可閱讀');
        return json(
          await all(
            db,
            'SELECT id,title,date,body,version FROM session_notes WHERE character_id=? AND deleted=0',
            id,
          ),
        );
      }
      if (req.method === 'POST') {
        if (!owns(c, s)) fail(403, '場次筆記只由所屬玩家管理');
        const noteId = text(b.id, 100);
        if (!noteId) fail(400, '缺少筆記 ID');
        const title = text(b.title, 200),
          date = text(b.date, 10),
          content = text(b.body);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, '日期格式無效');
        const old = await stmt(db, 'SELECT * FROM session_notes WHERE id=?', noteId).first();
        if (old) {
          if (old.character_id !== id || old.author_id !== s.user_id || old.deleted)
            fail(403, '沒有筆記修改權');
          const result = await stmt(
            db,
            `UPDATE session_notes SET title=?,date=?,body=?,version=version+1 WHERE id=? AND version=? AND ${canWriteNote}`,
            title,
            date,
            content,
            noteId,
            integer(b.version, 0, Number.MAX_SAFE_INTEGER),
            id,
            s.user_id,
          ).run();
          if (!result.meta.changes) fail(409, '筆記已在其他位置修改');
          return json({ id: noteId, version: b.version + 1 });
        }
        const created = await stmt(
          db,
          `INSERT INTO session_notes(id,character_id,author_id,title,date,body) SELECT ?,?,?,?,?,? WHERE ${canWriteNote}`,
          noteId,
          id,
          s.user_id,
          title,
          date,
          content,
          id,
          s.user_id,
        ).run();
        if (!created.meta.changes) fail(409, '角色狀態或筆記權限已變更');
        return json({ id: noteId, version: 0 }, 201);
      }
      if (req.method === 'DELETE') {
        if (!owns(c, s)) fail(403, '場次筆記只由所屬玩家管理');
        const r = await stmt(
          db,
          `UPDATE session_notes SET deleted=1,version=version+1 WHERE id=? AND character_id=? AND author_id=? AND version=? AND deleted=0 AND ${canWriteNote}`,
          b.id,
          id,
          s.user_id,
          integer(b.version, 0, Number.MAX_SAFE_INTEGER),
          id,
          s.user_id,
        ).run();
        if (!r.meta.changes) fail(409, '筆記已被修改或刪除');
        return json({ ok: true });
      }
    }
    if (action === 'loadout' && req.method === 'PATCH')
      return json(await changeLoadout(db, s, c, b));
    if (action === 'growth' && req.method === 'POST') {
      if (!owns(c, s)) fail(403, '只有角色擁有者可以分配成長點');
      const sh = toSheet(c);
      if (!sh._baseStats) fail(409, '此舊角色需要 DM 先核對建角點數');
      validateStats(sh._baseStats, b.growth, Number(sh.Level), sh._extraGrowthPoints ?? 0);
      sh._growth = Object.fromEntries(attrs.map((key) => [key, b.growth[key]]));
      for (const a of attrs) sh[a] = String(sh._baseStats[a] + b.growth[a]);
      const result = await stmt(
        db,
        "UPDATE characters SET sheet=?,version=version+1 WHERE id=? AND version=? AND is_active=1 AND owner_user_id=? AND EXISTS(SELECT 1 FROM campaigns p JOIN access_grants g ON g.campaign_id=p.id WHERE p.id=characters.campaign_id AND g.user_id=? AND (p.active=1 OR g.role='dm'))",
        JSON.stringify(derived(sh)),
        id,
        integer(b.version, 0, Number.MAX_SAFE_INTEGER),
        s.user_id,
        s.user_id,
      ).run();
      if (!result.meta.changes) fail(409, '角色已更新');
      return json({ ok: true });
    }
    if (action === 'reselect' && req.method === 'POST') {
      if (!owns(c, s)) fail(403, '沒有角色修改權');
      const sh = toSheet(c),
        classChanged = b.classId !== sh.Class || b.schoolId !== sh.School;
      if (classChanged && !c.edit_class) fail(403, 'DM 尚未開放職業修改');
      if (!c.edit_spells && !c.edit_class) fail(403, 'DM 尚未開放重選法術');
      const expected = integer(b.version, 0, Number.MAX_SAFE_INTEGER);
      if (c.version !== expected) fail(409, '角色已更新');
      const defs = await definitions(db);
      const learned = new Set(
        (await all(db, 'SELECT spell_id FROM character_spells WHERE character_id=?', id)).map(
          ({ spell_id }) => spell_id,
        ),
      );
      sh.Class = b.classId;
      sh.School = b.schoolId;
      const capacity = syncSpellCapacity(sh);
      const permitted = new Set(await learningSpellIds(db, id));
      validateSpells(
        b.classId,
        b.schoolId,
        b.spells,
        capacity.total,
        defs,
        learned,
        !classChanged,
        permitted,
      );
      const next = { ...sh, Spells: b.spells.join(' , ') };
      const chosen = guardLoadout(db, defs, b, learned, !classChanged);
      const statements = [
        chosen.statement,
        stmt(
          db,
          "UPDATE owner_checks SET ok=CASE WHEN EXISTS(SELECT 1 FROM characters c JOIN campaigns p ON p.id=c.campaign_id JOIN access_grants g ON g.campaign_id=p.id WHERE c.id=? AND c.version=? AND c.is_active=1 AND c.owner_user_id=? AND g.user_id=? AND (p.active=1 OR g.role='dm')) THEN 1 ELSE 0 END WHERE id=?",
          id,
          expected,
          s.user_id,
          s.user_id,
          chosen.id,
        ),
        stmt(
          db,
          'INSERT INTO operations(id,actor_id,character_id,request,before_state,after_state,result_version,created_at) VALUES(?,?,?,?,?,?,(SELECT CASE WHEN version=? THEN version+1 ELSE NULL END FROM characters WHERE id=?),?)',
          crypto.randomUUID(),
          s.user_id,
          id,
          '{"kind":"reselect"}',
          c.state,
          c.state,
          expected,
          id,
          Date.now(),
        ),
        stmt(
          db,
          'UPDATE characters SET sheet=?,edit_class=0,edit_spells=0,version=version+1 WHERE id=? AND version=?',
          JSON.stringify(next),
          id,
          expected,
        ),
      ];
      const selectedSpells = JSON.stringify(b.spells);
      statements.push(
        stmt(
          db,
          'DELETE FROM character_spells WHERE character_id=? AND spell_id NOT IN (SELECT value FROM json_each(?))',
          id,
          selectedSpells,
        ),
        stmt(
          db,
          'INSERT INTO character_spells(character_id,spell_id) SELECT ?,j.value FROM json_each(?) j WHERE NOT EXISTS(SELECT 1 FROM character_spells WHERE character_id=? AND spell_id=j.value)',
          id,
          selectedSpells,
          id,
        ),
        chosen.cleanup,
      );
      await db.batch(statements);
      return json({ ok: true });
    }
  }
  if (path === '/api/characters' && req.method === 'POST') {
    const camp = await active(db);
    if (!camp) fail(409, '沒有啟用戰役');
    if (!['player', 'dm'].includes(await role(db, s.user_id, camp.id)))
      fail(403, '只讀帳號不能建角');
    const b = await body(req);
    validateStats(b.base, b.growth || Object.fromEntries(attrs.map((k) => [k, 0])), 1);
    const defs = await definitions(db);
    if (!defs.background.some((x) => x.system_id === b.backgroundId)) fail(400, '出身無效');
    const id = crypto.randomUUID(),
      school = defs.school.find((x) => x.system_id === b.schoolId),
      sh = {
        system_id: id,
        Campaign: camp.id,
        'Character Name': text(b.name, 100),
        Level: '1',
        Class: b.classId,
        School: b.schoolId,
        Background: b.backgroundId,
        Beliefs: school?.Belief || '',
        'Background Story': text(b.story || ''),
        _spellCapacityAdjustment: 0,
        _baseStats: b.base,
        _growth: Object.fromEntries(attrs.map((k) => [k, 0])),
      };
    const capacity = syncSpellCapacity(sh);
    validateSpells(b.classId, b.schoolId, b.spells, capacity.total, defs);
    if (!sh['Character Name'].trim()) fail(400, '請填寫角色名稱');
    for (const a of attrs) sh[a] = String(b.base[a]);
    const result = derived(sh),
      st = {
        hp: Number(result['Max Health']),
        temp: 0,
        will: Number(result['Max Willpower']),
        wounds: [],
        general: '',
        inventory: '',
      };
    const chosen = guardLoadout(db, defs, b, new Set(), false, b.backgroundId);
    await db.batch([
      chosen.statement,
      stmt(
        db,
        'INSERT INTO characters(id,campaign_id,owner_email,owner_user_id,sheet,state) VALUES(?,?,?,?,?,?)',
        id,
        camp.id,
        s.email,
        s.user_id,
        JSON.stringify(result),
        JSON.stringify(st),
      ),
      ...b.spells.map((sp) =>
        stmt(db, 'INSERT INTO character_spells(character_id,spell_id) VALUES(?,?)', id, sp),
      ),
      chosen.cleanup,
    ]);
    return json({ id }, 201);
  }
  if (path === '/api/admin/campaign' && req.method === 'POST') {
    const b = await body(req);
    await requireDM(db, s, b.id);
    const target = await stmt(db, 'SELECT * FROM campaigns WHERE id=?', b.id).first();
    if (!target) fail(404, '戰役不存在');
    await db.batch([
      db.prepare('UPDATE campaigns SET active=0,version=version+1'),
      stmt(db, 'UPDATE campaigns SET active=? WHERE id=?', b.active ? 1 : 0, b.id),
    ]);
    return json({ ok: true });
  }
  if (path === '/api/admin/rest' && req.method === 'POST') {
    const b = await body(req),
      camp = await active(db);
    if (!camp || b.campaignId !== camp.id) fail(409, '戰役已切換');
    await requireDM(db, s, camp.id);
    if (typeof b?.operationId !== 'string' || !/^[\w.-]{8,100}$/.test(b.operationId))
      fail(400, '缺少休息操作 ID');
    return json(await restParty(db, s, camp.id, b.operationId, restCommand(b.duration)));
  }
  if (path === '/api/admin/character/status' && ['GET', 'PATCH'].includes(req.method)) {
    const camp = await active(db);
    if (!camp) fail(409, '目前沒有啟用戰役');
    await requireDM(db, s, camp.id);
    if (req.method === 'GET')
      return json({
        campaignId: camp.id,
        inactive: await inactiveCharacters(db, s.user_id, camp.id),
      });
    const b = await body(req);
    if (b?.campaignId !== camp.id) fail(409, '戰役已切換');
    return json(await changeCharacterActivation(db, s.user_id, camp.id, b));
  }
  if (path === '/api/admin/character' && req.method === 'PATCH') {
    const b = await body(req),
      c = await character(db, b.id, s);
    await requireDM(db, s, c.campaign_id);
    if (b.stats !== undefined) fail(403, '屬性由角色擁有者分配成長點，DM 只能調整等級');
    const sh = JSON.parse(c.sheet);
    if (b.extraGrowthPoints !== undefined)
      sh._extraGrowthPoints = integer(b.extraGrowthPoints, 0, Number.MAX_SAFE_INTEGER - 4);
    if (b.level !== undefined) sh.Level = String(integer(b.level, 1, 8));
    if (
      (b.level !== undefined || b.extraGrowthPoints !== undefined) &&
      sh._baseStats &&
      attrs.reduce((sum, key) => sum + Number(sh._growth?.[key] ?? 0), 0) >
        growthBudget(Number(sh.Level), sh._extraGrowthPoints ?? 0)
    )
      fail(409, '成長點不足，請玩家先調整成長分配');
    if (b.capacityAdjustment !== undefined) {
      if (b.slots !== undefined) fail(400, '請選擇一種容量調整方式');
      sh._spellCapacityAdjustment = integer(b.capacityAdjustment, 0, 100);
    } else if (b.slots !== undefined) {
      const slots = integer(b.slots, 1, 100);
      // Older clients may send their unchanged capacity with every settings update.
      if (slots !== Number(sh['Available Spell Slots'])) {
        const current = spellCapacity(sh);
        if (current.adjustment === null) sh['Available Spell Slots'] = String(slots);
        else
          sh._spellCapacityAdjustment = integer(slots - current.base - current.classBonus, 0, 100);
      }
    }
    if (b.level !== undefined || b.capacityAdjustment !== undefined || b.slots !== undefined)
      syncSpellCapacity(sh);
    const result = b.level !== undefined ? derived(sh) : sh;
    const state = JSON.parse(c.state);
    if (b.level !== undefined) {
      // An explicit level change can lower the resource maxima. Unrelated
      // settings edits must not clamp or recalculate legacy character values.
      state.hp = Math.min(state.hp, Number(result['Max Health']));
      state.will = Math.min(state.will, Number(result['Max Willpower']));
    }
    const r = await stmt(
      db,
      "UPDATE characters SET sheet=?,state=?,edit_class=?,edit_spells=?,version=version+1 WHERE id=? AND version=? AND is_active=1 AND EXISTS(SELECT 1 FROM access_grants WHERE user_id=? AND campaign_id=characters.campaign_id AND role='dm')",
      JSON.stringify(result),
      b.level === undefined ? c.state : JSON.stringify(state),
      b.editClass === undefined ? c.edit_class : b.editClass ? 1 : 0,
      b.editSpells === undefined ? c.edit_spells : b.editSpells ? 1 : 0,
      c.id,
      integer(b.version, 0, Number.MAX_SAFE_INTEGER),
      s.user_id,
    ).run();
    if (!r.meta.changes) fail(409, '角色已更新');
    return json({ ok: true });
  }
  fail(404, '找不到此操作');
}
export function createHandler(verifier = verifyGoogleToken) {
  return async function (req, env) {
    try {
      const path = new URL(req.url).pathname;
      if (path.startsWith('/api/')) return await routes(req, env, verifier);
      if (['data.json', 'background.json'].includes(path.split('/').at(-1)))
        return json({ error: '角色資料只透過受保護 API 提供' }, 404);
      const r = await env.ASSETS.fetch(req);
      const response = new Response(r.body, r);
      response.headers.set('X-Content-Type-Options', 'nosniff');
      // Google Identity Services identifies the login document by its origin referrer.
      const isHtml = /^text\/html(?:;|$)/i.test(response.headers.get('Content-Type') ?? '');
      response.headers.set(
        'Referrer-Policy',
        isHtml ? 'strict-origin-when-cross-origin' : 'same-origin',
      );
      response.headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
      response.headers.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' https://accounts.google.com; style-src 'self' 'unsafe-inline' https://accounts.google.com; frame-src https://accounts.google.com; connect-src 'self' https://accounts.google.com; img-src 'self' data: https://*.googleusercontent.com; base-uri 'self'; object-src 'none'; frame-ancestors 'none'",
      );
      return response;
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      if (/CHECK constraint failed: ok=1/i.test(e.message))
        return json({ error: '內容或角色選擇已改變，請重新載入' }, 409);
      console.error('Request failed', e.name);
      return json({ error: '伺服器暫時未能完成操作' }, 500);
    }
  };
}
export default { fetch: createHandler() };
