import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analysisCsv } from '../frontend/battle-analysis.js';

test('battle CSV keeps stable identifiers, raw counts, unknown values and Chinese encoding', () => {
  const csv = analysisCsv({
    selection: { aim: '角色', id: 'character-01', name: '熒光' },
    battles: [
      {
        id: 'battle-01',
        endedAt: 0,
        rulesetVersion: '1.1',
        members: [{ id: 'character-01', name: '熒光', classId: 'class-01', schoolId: 'school-01' }],
      },
    ],
    callouts: [['具名行動', 1200]],
    abilities: [
      {
        kind: 'class_perk',
        contentId: 'class-01:7',
        name: '復返',
        actionKey: 'duplex_second',
        activations: 1,
      },
    ],
    resources: [
      {
        key: 'ap',
        label: '行動點',
        spent: 2,
        refunded: 0,
        granted: 0,
        available: null,
        utilization: null,
      },
      {
        key: 'ba',
        label: '附贈動作',
        spent: 1,
        refunded: 0,
        granted: 0,
        available: 2,
        utilization: 0.5,
      },
    ],
  });
  assert(csv.startsWith('\uFEFF"分類","名稱"'));
  assert(csv.endsWith('\r\n'));
  assert(
    csv.includes(
      '"battle-01","1970-01-01T00:00:00.000Z","1.1","character-01","class-01","school-01"',
    ),
  );
  assert(csv.includes('"具名行動"') && csv.includes('"1200"'));
  assert(csv.includes('"class-01:7","啟動複式附能第二份","duplex_second","1"'));
  assert(csv.includes('"ap","2","0","0","未知","未知"'));
  assert(csv.includes('"ba","1","0","0","2","0.5"'));
});

test('battle CSV treats names as text and quotes commas, quotes and newlines', () => {
  const csv = analysisCsv({
    selection: { aim: '全隊', name: '  =2+2' },
    battles: [],
    callouts: [['名稱,"第一行"\n第二行', 1]],
    abilities: [{ name: '＠示例', activations: 1 }],
    resources: [],
  });
  assert(csv.includes('"\'  =2+2"'));
  assert(csv.includes('"名稱,""第一行""\n第二行"'));
  assert(csv.includes('"\'＠示例"'));
});
