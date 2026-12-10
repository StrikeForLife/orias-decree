import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const folder = process.argv[2];
assert(
  folder && process.env.WRANGLER_MODULE_ROOT,
  'Supply snapshot folder and local Wrangler package path.',
);
const require = createRequire(path.join(process.env.WRANGLER_MODULE_ROOT, 'package.json'));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { unstable_splitSqlQuery } = require('./wrangler-dist/cli.js');
const load = async (name) =>
  JSON.parse((await fs.readFile(path.join(folder, name), 'utf8')).replace(/^\uFEFF/, ''));
const packet = await load('current-d1-reviewed-batch.json');
const [classes, , spells, beliefs, info] = (await load('catalog.json')).map(
  (block) => block.results,
);
const [schools] = (await load('guards.json')).map((block) => block.results);
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: 'export default {}',
    compatibilityDate: '2026-10-01',
    d1Databases: ['DB'],
  }),
);
const checks = [];
try {
  const db = await mf.getD1Database('DB');
  const sql = (query, ...params) => db.prepare(query).bind(...params);
  const run = (query, ...params) => sql(query, ...params).run();
  const select = async (query, ...params) => (await sql(query, ...params).all()).results;
  const one = (query, ...params) => sql(query, ...params).first();
  for (const filename of packet.required_migrations) {
    const source = await fs.readFile(
      new URL('../live/migrations/' + filename, import.meta.url),
      'utf8',
    );
    await db.batch(unstable_splitSqlQuery(source).map((query) => sql(query)));
  }
  const insertDefinition = (kind, row, payload) =>
    sql(
      'INSERT INTO definitions(kind,id,payload,version,archived) VALUES(?,?,?,?,?)',
      kind,
      row.id,
      payload,
      row.version,
      row.archived,
    );
  const catalog = [
    ...classes.map((row) =>
      insertDefinition(
        'class',
        row,
        JSON.stringify({
          system_id: row.id,
          'Class Name (Chinese)': row.name_zh,
          'Class Name (English)': row.name_en,
          'Class Desc': row.description,
        }),
      ),
    ),
    ...schools.map((row) => insertDefinition(row.kind, row, row.payload)),
    ...spells.map((row) => insertDefinition('spell', row, row.source_payload)),
    ...beliefs
      .filter((row) => row.id !== packet.old_belief_archived)
      .map((row) =>
        insertDefinition(
          'beliefs',
          row,
          JSON.stringify({ system_id: row.id, Name: row.name, Title: row.title, Quote: row.quote }),
        ),
      ),
  ];
  for (let index = 0; index < catalog.length; index += 40)
    await db.batch(catalog.slice(index, index + 40));
  await db.batch([
    sql('DELETE FROM archive_info'),
    ...info.map((row) =>
      sql(
        'INSERT INTO archive_info VALUES(?,?,?,?,?,?)',
        row.id,
        row.name,
        row.content,
        row.position,
        row.version,
        row.archived,
      ),
    ),
    sql(
      "INSERT INTO users(id,google_sub,email) VALUES('fixture','fixture-sub','fixture@example.invalid')",
    ),
    sql("INSERT INTO site_owner VALUES(1,'fixture',1)"),
    sql("INSERT INTO campaigns(id,name,active) VALUES('fixture-campaign','Synthetic campaign',1)"),
    sql(
      "INSERT INTO access_grants(id,email,user_id,campaign_id,role) VALUES('grant','fixture@example.invalid','fixture','fixture-campaign','player')",
    ),
    sql("INSERT INTO sessions VALUES('fixture-hash','fixture','fixture-csrf',4102444800000)"),
    sql(
      "INSERT INTO characters(id,campaign_id,owner_email,owner_user_id,sheet,state) VALUES('fixture-hero','fixture-campaign','fixture@example.invalid','fixture',?,?)",
      JSON.stringify({
        'Character Name': 'Synthetic hero',
        Beliefs: packet.old_belief_archived,
        School: '7493bdec',
      }),
      JSON.stringify({ hp: 9, will: 2, temp: 1, wounds: [3] }),
    ),
    sql(
      "INSERT INTO session_notes(id,character_id,author_id,title,date,body) VALUES('fixture-note','fixture-hero','fixture','Synthetic note','2026-12-11','Synthetic private text')",
    ),
    sql("INSERT INTO definitions(kind,id,payload) VALUES('weapon','fixture-blade','{}')"),
    sql("INSERT INTO character_weapons VALUES('fixture-hero','fixture-blade',2)"),
    sql('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)'),
    ...packet.required_migrations
      .slice(0, -1)
      .map((filename) => sql('INSERT INTO d1_migrations VALUES(?)', filename)),
  ]);
  const protectedTables = [
    'users',
    'site_owner',
    'sessions',
    'campaigns',
    'access_grants',
    'characters',
    'character_profiles',
    'character_resources',
    'character_wounds',
    'character_beliefs',
    'character_spells',
    'character_weapons',
    'session_notes',
    'operations',
    'owner_audit',
    'catalog_selection_flags',
  ];
  const capture = (tables) =>
    Promise.all(tables.map((table) => select('SELECT * FROM ' + table + ' ORDER BY rowid')));
  const batch = (entries = packet.statements) =>
    db.batch(entries.map((entry) => sql(entry.sql, ...entry.params)));
  const contentTables = [
    'definitions',
    'archive_info',
    'archive_info_ruleset',
    'ruleset_releases',
    ...Object.keys(packet.source_counts),
  ];
  async function rejection(label, statements) {
    const before = await capture([...protectedTables, ...contentTables, 'owner_checks']);
    await assert.rejects(() => batch(statements), /CHECK constraint failed/);
    assert.deepEqual(
      await capture([...protectedTables, ...contentTables, 'owner_checks']),
      before,
      label,
    );
    checks.push(label);
  }
  await rejection('Missing migration blocks the whole batch');
  await run('INSERT INTO d1_migrations VALUES(?)', packet.required_migrations.at(-1));

  const deleted = packet.deleted_spells[0];
  await run("INSERT INTO character_spells VALUES('fixture-hero',?)", deleted);
  await rejection('New learned spell reference blocks both deletions and all changes');
  await run(
    "DELETE FROM character_spells WHERE character_id='fixture-hero' AND spell_id=?",
    deleted,
  );
  await run(
    "UPDATE characters SET sheet=json_set(sheet,'$.School','5f8bf7c6') WHERE id='fixture-hero'",
  );
  await rejection('New Wood school character reference blocks the Core replacement');
  await run(
    "UPDATE characters SET sheet=json_set(sheet,'$.School','7493bdec') WHERE id='fixture-hero'",
  );

  const collision = packet.new_beliefs[0];
  await run("INSERT INTO definitions(kind,id,payload) VALUES('weapon',?,'{}')", collision);
  await rejection('Cross-kind Humanist ID collision blocks the batch');
  await run("DELETE FROM definitions WHERE kind='weapon' AND id=?", collision);

  const oldPage = info[0];
  await run("UPDATE archive_info SET content='Concurrent owner edit' WHERE id=?", oldPage.id);
  await rejection('Owner edit without a revision increment blocks the batch');
  await run('UPDATE archive_info SET content=? WHERE id=?', oldPage.content, oldPage.id);

  await rejection('Failure after writes rolls back the whole transaction', [
    ...packet.statements,
    { sql: "INSERT INTO owner_checks(id,ok) VALUES('simulated-late-failure',0)", params: [] },
  ]);
  const protectedBefore = await capture(protectedTables);
  const applied = await batch();
  assert(applied.every((result) => result.success));
  const after = await capture(contentTables);
  assert.deepEqual(await capture(protectedTables), protectedBefore);
  assert.equal(
    (await one("SELECT count(*) AS n FROM archive_info_ruleset WHERE ruleset_version='1.1'")).n,
    28,
  );
  assert.equal(
    (await one("SELECT main_spell_id FROM catalog_schools WHERE id='5f8bf7c6'")).main_spell_id,
    packet.wood_core.to,
  );
  assert.equal(
    (await one("SELECT belief_id FROM character_beliefs WHERE character_id='fixture-hero'"))
      .belief_id,
    packet.old_belief_archived,
  );
  assert.deepEqual(await select('PRAGMA foreign_key_check'), []);
  assert.equal((await one('PRAGMA quick_check')).quick_check, 'ok');
  await batch();
  assert.deepEqual(await capture(contentTables), after, 'Exact retry must make no content changes');
  assert.deepEqual(await capture(protectedTables), protectedBefore);
  assert.equal((await one('SELECT COUNT(*) AS n FROM owner_checks')).n, 0);
  await run(
    "UPDATE ruleset_content SET payload='{}' WHERE kind='school' AND content_id='5f8bf7c6'",
  );
  await rejection('Re-running detects changed staged payload and leaves database as found');
  console.log(
    JSON.stringify(
      {
        statements: packet.statements.length,
        firstImport: 'passed',
        identicalRetry: 'passed',
        protectedTables: protectedTables.length,
        integrity: 'quick_check ok; no foreign key violations',
        refusalScenarios: checks,
      },
      null,
      2,
    ),
  );
} finally {
  await mf.dispose();
}
