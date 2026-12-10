/** Two ordinary spells under the same faith, from distinct synthetic schools. */
export function addBeliefEvidence(db) {
  const insert = db.prepare('INSERT INTO definitions(kind,id,payload) VALUES(?,?,?)');
  for (const [kind, id, payload] of [
    [
      'school',
      'mist',
      {
        'School Name (Chinese)': '霧道',
        Class: 'ranger',
        Belief: 'other-faith',
        'Main Spell': 'mist-key',
      },
    ],
    [
      'school',
      'shore',
      { 'School Name (Chinese)': '岸道', Class: 'ranger', Belief: 'other-faith' },
    ],
    ['spell', 'mist-key', { 'Spell Name (Chinese)': '霧之鑰', School: 'mist' }],
    ['spell', 'mist-walk', { 'Spell Name (Chinese)': '霧行', School: 'mist' }],
    ['spell', 'shore-echo', { 'Spell Name (Chinese)': '岸語', School: 'shore' }],
  ])
    insert.run(kind, id, JSON.stringify({ system_id: id, ...payload }));
  db.exec(
    "UPDATE characters SET sheet=json_set(sheet,'$.Beliefs','faith') WHERE id='hero'; INSERT INTO character_spells VALUES ('hero','mist-key'),('hero','mist-walk'),('hero','shore-echo')",
  );
}
