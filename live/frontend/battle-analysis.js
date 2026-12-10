import { api } from './api.js';

const date = new Intl.DateTimeFormat('zh-HK', { dateStyle: 'short', timeStyle: 'short' });
const number = new Intl.NumberFormat('zh-HK');
const rate = new Intl.NumberFormat('zh-HK', { style: 'percent', maximumFractionDigits: 1 });
const groups = [
  ['id', 'name', '角色'],
  ['classId', 'className', '職業'],
  ['schoolId', 'schoolName', '法源道'],
];
const modes = {
  activate: '啟動',
  cast: '施放',
  sealed_activate: '啟動封裝',
  primed_activate: '啟動預置',
  sealed_resonance: '封裝共鳴',
  duplex_cast: '施放複式附能',
  duplex_second: '啟動複式附能第二份',
};
const modeLabel = (key) => (Object.hasOwn(modes, key) ? modes[key] : key);
const csvColumns = {
  section: '分類',
  name: '名稱',
  aim: '分析對象類型',
  filterId: '分析對象 ID',
  battleId: '場次 ID',
  endedAt: '結束時間',
  ruleset: '規則版本',
  characterId: '角色 ID',
  classId: '職業 ID',
  schoolId: '法源道 ID',
  abilityKind: '能力類型',
  abilityId: '能力 ID',
  mode: '操作模式',
  modeKey: '操作模式 ID',
  count: '次數或總量',
  resourceId: '資源 ID',
  spent: '消耗',
  refunded: '退還',
  granted: '授予',
  available: '可用總量',
  utilization: '使用率（0 至 1）',
};

function csvCell(value) {
  const original = String(value ?? '');
  // Quoting alone does not stop spreadsheet applications from evaluating formulas.
  const text =
    typeof value === 'string' && (/^\s*[=+\-@＝＋－＠]/.test(value) || /^[\t\r\n]/.test(value))
      ? "'" + original
      : original;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function analysisCsv({ battles, callouts, abilities, resources, selection }) {
  const rows = [
    {
      section: '範圍',
      name: selection.name,
      aim: selection.aim,
      filterId: selection.id,
      count: battles.length,
    },
    ...battles.flatMap(({ id, endedAt, rulesetVersion, members }) => {
      const fields = {
        battleId: id,
        endedAt: new Date(endedAt).toISOString(),
        ruleset: rulesetVersion,
      };
      return [
        { section: '場次', ...fields },
        ...members.map(({ id: characterId, name, classId, schoolId }) => ({
          section: '參戰角色',
          ...fields,
          name: name || characterId,
          characterId,
          classId,
          schoolId,
        })),
      ];
    }),
    ...callouts.map(([name, count]) => ({ section: '摘要', name, count })),
    ...abilities.map(({ kind, name, contentId, actionKey, activations }) => ({
      section: '具名能力',
      name,
      abilityKind: kind,
      abilityId: contentId,
      mode: modeLabel(actionKey),
      modeKey: actionKey,
      count: activations,
    })),
    ...resources.map(({ key, label, spent, refunded, granted, available, utilization }) => ({
      section: '行動資源',
      name: label,
      resourceId: key,
      spent,
      refunded,
      granted,
      available: available ?? '未知',
      utilization: utilization ?? '未知',
    })),
  ];
  const columns = Object.keys(csvColumns);
  return (
    '\uFEFF' +
    [
      Object.values(csvColumns).map(csvCell).join(','),
      ...rows.map((row) => columns.map((key) => csvCell(row[key])).join(',')),
    ].join('\r\n') +
    '\r\n'
  );
}

export function createBattleAnalysis(esc) {
  const panel = document.createElement('details');
  panel.className = 'battle-history battle-analysis';
  panel.innerHTML = `<summary>戰鬥分析</summary>
    <div class="battle-history-toolbar">
      <label>歷史範圍 <select data-analysis-limit><option value="1">最近 1 場</option><option value="5">最近 5 場</option><option value="10" selected>最近 10 場</option><option value="20">最近 20 場</option></select></label>
      <label>場次 <select data-analysis-battle></select></label>
      <label>對象 <select data-analysis-group></select></label>
      <button type="button" data-analysis-refresh>重新載入分析</button>
      <button type="button" data-analysis-export disabled>下載 CSV</button>
    </div>
    <p role="status" class="muted" data-analysis-status></p>
    <div data-analysis-results></div>`;
  const limit = panel.querySelector('[data-analysis-limit]');
  const battle = panel.querySelector('[data-analysis-battle]');
  const group = panel.querySelector('[data-analysis-group]');
  const status = panel.querySelector('[data-analysis-status]');
  const results = panel.querySelector('[data-analysis-results]');
  const download = panel.querySelector('[data-analysis-export]');
  let dataset;
  let report;
  let revision = 0;

  const selectedBattles = () =>
    dataset.battles.filter(({ id }) => !battle.value || battle.value === id);
  const keyFor = (key, member) => JSON.stringify([key, member[key] || null]);
  function groupOptions() {
    const previouslySelected = group.value;
    group.replaceChildren(new Option('全隊', ''));
    const members = selectedBattles().flatMap((entry) => entry.members);
    for (const [key, labelKey, title] of groups) {
      const optgroup = document.createElement('optgroup');
      optgroup.label = title;
      const labels = new Map();
      for (const member of members) {
        const value = keyFor(key, member);
        if (!labels.has(value)) labels.set(value, member[labelKey] || member[key] || '未記錄');
      }
      for (const [value, label] of labels) optgroup.append(new Option(label, value));
      if (optgroup.children.length) group.append(optgroup);
    }
    if ([...group.options].some(({ value }) => value === previouslySelected))
      group.value = previouslySelected;
  }
  function table(headers, rows, headingId) {
    return `<div class="battle-analysis-table" role="region" aria-labelledby="${headingId}" tabindex="0"><table>
      <thead><tr>${headers.map((name) => `<th scope="col">${esc(name)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(([label, ...cells]) => `<tr><th scope="row">${esc(label)}</th>${cells.map((value) => `<td>${esc(value)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }
  function render() {
    if (!dataset?.battles.length) return;
    const filter = group.value ? JSON.parse(group.value) : null;
    const battles = selectedBattles()
      .map((entry) => ({
        ...entry,
        members: entry.members.filter(
          (member) => !filter || keyFor(filter[0], member) === group.value,
        ),
      }))
      .filter((entry) => entry.members.length);
    const members = battles.flatMap((entry) => entry.members);
    const tally = (key) => members.reduce((sum, member) => sum + member.totals[key], 0);
    const abilities = new Map();
    for (const member of members) {
      for (const ability of member.named) {
        const key = JSON.stringify([ability.kind, ability.contentId, ability.actionKey]);
        const item = abilities.get(key) ?? { ...ability, activations: 0 };
        item.activations += ability.activations;
        abilities.set(key, item);
      }
    }
    const orderedAbilities = [...abilities.values()].sort(
      (a, b) => b.activations - a.activations || a.name.localeCompare(b.name, 'zh-HK'),
    );
    const abilityRows = orderedAbilities.map(({ name, actionKey, activations }) => [
      name,
      modeLabel(actionKey),
      number.format(activations),
    ]);
    const resources = Object.entries(dataset.resourceLabels).map(([key, label]) => {
      const tallies = members.map((member) => member.resources[key]);
      const sum = (field) => tallies.reduce((total, item) => total + item[field], 0);
      const net = sum('spent') - sum('refunded');
      const available =
        tallies.length && tallies.every((entry) => entry.available !== null)
          ? sum('available')
          : null;
      return {
        key,
        label,
        spent: sum('spent'),
        refunded: sum('refunded'),
        granted: sum('granted'),
        available,
        utilization:
          available === null || net > available ? null : available === 0 ? '—' : net / available,
      };
    });
    const resourceRows = resources.map(
      ({ label, spent, refunded, granted, available, utilization }) => [
        label,
        number.format(spent),
        number.format(refunded),
        number.format(granted),
        available === null ? '未知' : number.format(available),
        typeof utilization === 'number' ? rate.format(utilization) : (utilization ?? '未知'),
      ],
    );
    const callouts = [
      ['具名行動', tally('named')],
      ['普通施法', tally('genericCast')],
      ['手動施法名額消耗', tally('manualCast')],
      ['具名行動耗用意志', tally('will')],
      ['戰鬥祈願', tally('prayer')],
      ['短休', tally('short')],
      ['長休', tally('long')],
      ['傷害與傷口造成的生命損失', tally('hpDamage')],
      ['受傷消耗的護盾', tally('shieldDamage')],
    ];
    report = {
      battles,
      callouts,
      abilities: orderedAbilities,
      resources,
      selection: {
        name: group.selectedOptions[0]?.text,
        aim: groups.find(([key]) => key === filter?.[0])?.[2] ?? '全隊',
        id: filter?.[1],
      },
    };
    download.disabled = !battles.length;
    results.innerHTML = `<p class="muted">${esc(battles.length)} 場已結束戰鬥 · 規則 ${esc([...new Set(battles.map(({ rulesetVersion }) => 'v' + rulesetVersion))].join('、'))}</p>
      <dl class="battle-analysis-totals">${callouts.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(number.format(value))}</dd></div>`).join('')}</dl>
      <h3 id="battle-analysis-abilities">具名能力</h3>
      ${abilityRows.length ? table(['能力', '操作模式', '使用次數'], abilityRows, 'battle-analysis-abilities') : '<p class="muted">這個範圍沒有具名能力紀錄。</p>'}
      <h3 id="battle-analysis-resources">行動資源</h3>
      <p class="muted">使用率按扣除退還後的消耗與已記錄的可用總量計算。缺少開場資料、資格中途有變或餘額曾被修正時，相關使用率顯示為未知。</p>
      ${table(['資源', '消耗', '退還', '授予', '可用總量', '使用率'], resourceRows, 'battle-analysis-resources')}
      <p class="muted">摘要依實際留下的紀錄計算。傷害、護盾與休息只計已連結的角色操作。</p>`;
  }
  async function load() {
    const request = ++revision;
    const previousBattle = battle.value;
    status.textContent = '正在讀取戰鬥分析…';
    battle.disabled = group.disabled = true;
    download.disabled = true;
    report = undefined;
    results.replaceChildren();
    try {
      const value = await api(
        '/api/battle/analysis?' + new URLSearchParams({ limit: limit.value }),
      );
      if (request !== revision) return;
      dataset = value;
      battle.replaceChildren(new Option('所有符合場次', ''));
      for (const entry of value.battles)
        battle.add(new Option(date.format(entry.endedAt), entry.id));
      if ([...battle.options].some((option) => option.value === previousBattle))
        battle.value = previousBattle;
      groupOptions();
      render();
      status.textContent = value.battles.length ? '' : '本戰役尚無已結束的戰鬥。';
      battle.disabled = group.disabled = !value.battles.length;
    } catch (error) {
      if (request === revision) status.textContent = error.message;
    }
  }
  battle.onchange = () => {
    groupOptions();
    render();
  };
  group.onchange = render;
  limit.onchange = load;
  panel.querySelector('[data-analysis-refresh]').onclick = load;
  download.onclick = () => {
    if (!report?.battles.length) return;
    const url = URL.createObjectURL(
      new Blob([analysisCsv(report)], { type: 'text/csv;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'oria-battle-analysis.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  panel.ontoggle = () => {
    if (panel.open && !revision) load();
  };
  return panel;
}
