import { PALETTES, BELIEF_KEYS, beliefKey, originKey, tones } from './lore-colours.mjs';
import { infoMarkdown } from './info-markdown.mjs';
import { mountSchoolArtwork } from './school-artwork.mjs';
import {
  LEGACY_HUMANISM_ID,
  applyDamage,
  applyHealthLoss,
  combinedDamage,
  completeWoundCare,
  damage,
  deathSaves,
  growthBudget,
  isDead,
  recordDeathSave,
  replaceTempHp,
  spellCapacity,
} from './rules.mjs';
const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    ),
  ids = (s) =>
    String(s || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
// @live-state:start
const data = await fetch('data.json')
  .then((r) => {
    if (!r.ok) throw Error('資料載入失敗');
    return r.json();
  })
  .catch((e) => {
    $('#content').textContent = e.message;
    throw e;
  });
data.background = await fetch('background.json').then((r) => {
  if (!r.ok) throw Error('出身資料載入失敗');
  return r.json();
});
const find = (table, id) => data[table].find((r) => r.system_id === id) || {},
  campaign = data.campaign.find((r) => r.Status === 'TRUE'),
  characters = data.character.filter((r) => r.Campaign === campaign?.system_id);
let state = { characters: {}, notes: {} },
  page = '角色',
  tab = '冒險裝備',
  selected = characters[0]?.system_id,
  undo = null,
  editing = null;
try {
  state = JSON.parse(localStorage.getItem('oria-playtest-v1')) || state;
} catch {
  toast('無法讀取舊測試紀錄，使用原始資料');
}
function toast(s) {
  $('#toast').textContent = s;
  $('#toast').style.display = 'block';
  setTimeout(() => ($('#toast').style.display = 'none'), 3000);
}
function persist() {
  try {
    localStorage.setItem('oria-playtest-v1', JSON.stringify(state));
    $('#save').textContent = '✓ 本機已儲存';
    return true;
  } catch {
    $('#save').textContent = '儲存失敗：請勿關閉頁面';
    toast('本機儲存失敗，資料只保留於當前頁面');
    return false;
  }
}
function stateFor(id) {
  const r = find('character', id);
  return (state.characters[id] ??= {
    hp: Number(r['Current Health']),
    temp: 0,
    will: Number(r['Current Willpower']),
    wounds: [],
    general: r.Notes || '',
    inventory: r.Inventory || '',
  });
}
function current() {
  return stateFor(selected);
}
function mutate(fn) {
  undo = { selected, value: structuredClone(current()) };
  fn(current());
  persist();
  render();
}
function undoResource() {
  state.characters[selected] = undo.value;
  undo = null;
  persist();
  render();
}
function queuePrivate() {
  persist();
}
function openPrayer() {
  const r = find('character', selected);
  const bs = ids(r.Beliefs).map((id) => find('beliefs', id));
  if (!confirm('消耗 1 點意志進行祈禱？請在 Tabletop Simulator 完成魅力檢定 DC 9。')) return;
  mutate((s) => s.will--, { kind: 'pray' });
  showDetail(
    '祈禱',
    'Prayer',
    bs
      .map((b) => [b.Name, b['Belief Effect 1'], b['Belief Effect 2']].filter(Boolean).join('\n'))
      .join('\n\n') + '\n\n效果欄若未填寫，請依 DM 裁定。',
  );
}
// @live-state:end
function showDetail(title, en, body) {
  $('#detail').classList.remove('lore-coloured');
  $('#detail').innerHTML =
    `<div class="eyebrow">規則與故事</div><h2>${esc(title)}</h2><p class="english">${esc(en)}</p><div class="prose">${esc(body || '資料來源尚未填寫內容。')}</div>`;
}
function status() {
  const r = find('character', selected),
    s = current(),
    cl = find('class', r.Class),
    sc = find('school', r.School),
    dead = isDead(s),
    fatigue = s.exhaustion ?? 0,
    hpMax = Number(r['Max Health']),
    saves = deathSaves(s);
  $('#status').innerHTML =
    `<span class="tag">等級 ${esc(r.Level)}</span><h2>${esc(r['Character Name'])}</h2><p class="muted">${esc(cl['Class Name (Chinese)'])} · ${esc(sc['School Name (Chinese)'])}</p>${combatStats(r)}${dead || fatigue ? `<p class="muted">${dead ? '已死亡 · ' : ''}力竭 ${esc(fatigue)} 層</p>` : ''}<div class="section vitality-chamber"><div class="resource-heading"><span aria-hidden="true">❖</span><small>生命之焰 · HP</small></div><div class="big">${s.hp} <small>/ ${esc(r['Max Health'])}</small></div><div class="bar"><span style="width:${Math.min(100, Math.max(0, (s.hp / hpMax) * 100))}%"></span></div><div class="row"><small>臨時生命 ${s.tempSource ? `· ${esc(s.tempSource)}` : ''}</small><b>${s.temp}</b><button id="temp" aria-controls="tempEditor" aria-expanded="false">調整</button></div><div id="tempEditor" hidden><label>臨時生命數量<input id="tempAmount" type="number" min="0" max="100000" step="1"></label><label>來源（選填）<input id="tempSource" maxlength="120"></label><div class="row"><button id="replaceTemp">取代護盾</button><button id="consumeTemp">扣除護盾</button></div></div><label>結算後傷害<input id="damage" type="number" min="0" max="100000" step="1" placeholder="0"></label><details><summary>輸入多種傷害</summary><label>逐行填寫類型和修正後數值<textarea id="damageParts" rows="2" placeholder="火焰 2.5"></textarea></label><small>同類型先合併，每類向下取整。</small></details><label><input id="exempt" type="checkbox" style="width:auto"> 此次傷害不產生傷口</label><label><input id="critical" type="checkbox" style="width:auto"> 暴擊</label><p id="preview" class="muted">先扣臨時生命，再判定傷口。</p><button id="hit" class="danger">承受傷害</button> <button id="undo" ${undo?.selected === selected ? '' : 'disabled'}>撤銷</button></div><div class="section will-chamber"><div class="resource-heading"><span aria-hidden="true">✧</span><small>意志之泉</small></div><div class="row"><small>意志</small><b>${s.will} / ${esc(r['Max Willpower'])}</b></div><button id="pray" ${s.will < 1 ? 'disabled' : ''} style="width:100%;margin-top:10px">祈禱 · 消耗 1 意志</button><small>魅力檢定 DC 9，失敗亦消耗。</small></div>
    <div class="section wound-chamber"><h3>待結算傷口 <span class="tag">${s.wounds.length}</span></h3>${s.wounds.map((w, i) => `<div class="wound"><div>下次所屬階段結束 · ${esc(w)} 傷害</div><button data-settle="${i}">結算</button></div>`).join('') || '<small>目前沒有待結算傷口</small>'}${dead ? '' : s.hp <= 0 ? '<button id="stabilize">完整止傷 · 清除傷口並恢復 10%</button>' : s.wounds.length ? '<button data-stop>完整止傷 · 清除全部傷口</button>' : ''}</div>
    ${!dead && s.hp <= 0 ? `<section class="section death-chamber" aria-labelledby="deathSaveTitle"><h3 class="resource-heading" id="deathSaveTitle"><span aria-hidden="true">◇</span>死亡豁免</h3>${saves.stable ? '<p class="death-stable">狀態穩定 · 仍然昏迷</p>' : `<div class="row death-success"><small>成功</small><b>${esc(saves.successes)} <small>/ 3</small></b></div><div class="row death-failure"><small>失敗</small><b>${esc(saves.failures)} <small>/ 3</small></b></div><label>所屬階段開始，填寫 d20 結果<input id="deathRoll" type="number" min="1" max="20" step="1" inputmode="numeric"></label><button id="deathSave">記錄死亡豁免</button>`}</section>` : ''}`;

  const readHit = () => {
    const input = $('#damage').value,
      mixed = $('#damageParts').value.trim(),
      command = { kind: 'damage', exempt: $('#exempt').checked, critical: $('#critical').checked };
    if (mixed) {
      if (input !== '') return null;
      const parts = mixed
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => {
          const fields = line.trim().split(/\s+/);
          const value = fields.pop();
          return { type: fields.join(' '), amount: Number(value) };
        });
      const total = combinedDamage(parts);
      return total === null ? null : { command: { ...command, parts }, total };
    }
    const total = Number(input);
    return Number.isSafeInteger(total) && total > 0 && total <= 100000
      ? { command: { ...command, amount: total }, total }
      : null;
  };
  const previewHit = () => {
    const hit = readHit();
    let line = '請輸入單一整數傷害，或每類一筆修正後的數值。';
    if (hit) {
      const d = damage(s.hp, s.temp, hpMax, hit.total, hit.command.exempt);
      line = `臨時生命吸收 ${d.absorbed} · 即時扣血 ${d.immediate} · 傷口 ${d.deferred}`;
    }
    $('#preview').textContent = line;
  };
  for (const id of ['damage', 'damageParts', 'exempt', 'critical']) {
    $('#' + id).oninput = previewHit;
  }
  $('#hit').onclick = () => {
    const hit = readHit();
    if (!hit) return previewHit();
    mutate(
      (value) => applyDamage(value, hpMax, hit.total, hit.command.exempt, hit.command.critical),
      hit.command,
    );
  };
  $('#temp').onclick = () => {
    const editor = $('#tempEditor');
    editor.hidden = !editor.hidden;
    $('#temp').setAttribute('aria-expanded', String(!editor.hidden));
    if (!editor.hidden) $('#tempAmount').focus();
  };
  $('#replaceTemp').onclick = () => {
    const amount = $('#tempAmount').valueAsNumber,
      source = $('#tempSource').value.trim() || '手動記錄';
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100000)
      return toast('請輸入有效的護盾數值');
    mutate((value) => replaceTempHp(value, amount, source), {
      kind: 'temp',
      mode: 'replace',
      amount,
      source,
    });
  };
  $('#consumeTemp').onclick = () => {
    const amount = $('#tempAmount').valueAsNumber;
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100000)
      return toast('請輸入有效的扣除數值');
    mutate((value) => replaceTempHp(value, Math.max(0, value.temp - amount), value.tempSource), {
      kind: 'temp',
      mode: 'consume',
      amount,
    });
  };
  $('#undo').onclick = undoResource;
  $('#pray').onclick = () => openPrayer();
  $$('[data-settle]').forEach((button) => {
    const index = Number(button.dataset.settle);
    button.onclick = () =>
      mutate((value) => applyHealthLoss(value, hpMax, value.wounds.splice(index, 1)[0]), {
        kind: 'settle',
        index,
      });
  });
  if ($('[data-stop]'))
    $('[data-stop]').onclick = () =>
      mutate((value) => completeWoundCare(value, hpMax), { kind: 'stop' });
  if ($('#stabilize'))
    $('#stabilize').onclick = () =>
      mutate((value) => completeWoundCare(value, hpMax), { kind: 'stabilize' });
  if ($('#deathSave'))
    $('#deathSave').onclick = () => {
      const roll = $('#deathRoll').valueAsNumber;
      if (!Number.isInteger(roll) || roll < 1 || roll > 20) return toast('請輸入 1 到 20 的骰值');
      mutate((value) => recordDeathSave(value, roll), { kind: 'deathSave', roll });
    };
}
function $$(s) {
  return [...document.querySelectorAll(s)];
}
// Shared presentation helpers keep editable and read-only character sheets consistent.
const attributesList = [
  ['力量', 'Strength', 'STR', '◆'],
  ['靈巧', 'Dexterity', 'DEX', '➶'],
  ['韌性', 'Constitution', 'CON', '⬡'],
  ['智力', 'Intelligence', 'INT', '✧'],
  ['感知', 'Wisdom', 'WIS', '◉'],
  ['魅力', 'Charisma', 'CHA', '❖'],
];
function attributes(r) {
  return `<div class="attributes">${attributesList.map(([cn, key, en, icon], i) => `<div class="ability ability-${i}"><span class="ability-icon">${icon}</span><small>${cn} <em>${en}</em></small><b>${Number(r[key]) > 0 ? '+' : ''}${esc(r[key])}</b></div>`).join('')}</div>`;
}
function combatStats(r) {
  return `<div class="combat-stats"><div class="defense"><span>⬡</span><b>${esc(r['Armor Class'] || '—')}</b><small>護甲 AC</small></div><div class="spell-dc"><span>✧</span><b>${esc(r['Spell Difficulty'] || '—')}</b><small>法術難度 DC</small></div></div>`;
}
function schoolKey(id) {
  return beliefKey(find('school', id).Belief);
}
function classKeys(id) {
  const i = data.class.findIndex((c) => c.system_id === id);
  return [i < 0 ? 'neutral' : 'class-' + i];
}
function paintLore(el, keys) {
  if (!el) return;
  const list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
  if (!list.length) list.push('neutral');
  const colors = list.map(tones),
    t = colors[0];
  el.classList.add('lore-coloured');
  el.dataset.lore = list.join(' ');
  el.style.setProperty('--lore-accent', t.accent);
  el.style.setProperty('--lore-light', t.light);
  el.style.setProperty('--lore-fill', t.fill);
  el.style.setProperty('--lore-base', t.base);
  const bands = colors.flatMap((c, i) => [
    `${c.accent} ${(i / colors.length) * 100}%`,
    `${c.accent} ${((i + 1) / colors.length) * 100}%`,
  ]);
  el.style.setProperty('--lore-band', `linear-gradient(90deg,${bands.join(',')})`);
}
function applyLoreColours() {
  $$('[data-belief]').forEach((el) => paintLore(el, beliefKey(el.dataset.belief)));
  $$('[data-origin]').forEach((el) =>
    paintLore(el, originKey(find('background', el.dataset.origin)['Main Branch'])),
  );
  $$('[data-school]').forEach((el) => {
    const key = schoolKey(el.dataset.school);
    paintLore(el, key);
    if (el.classList.contains('school-title')) paintLore(el.closest('.school-page'), key);
  });
  $$('[data-class], [data-volume]').forEach((el) =>
    paintLore(el, classKeys(el.dataset.class || el.dataset.volume)),
  );
  $$('.catalog-group').forEach((el) => {
    if (el.querySelector('[data-origin]'))
      paintLore(el, originKey(el.querySelector('h3').textContent));
  });
  $$('.chapter-banner').forEach((el) => {
    const b = el.querySelector('[data-class]');
    if (b) paintLore(el, classKeys(b.dataset.class));
  });
}
function field(label, value) {
  return `<div class="detail-field"><dt>${esc(label)}</dt><dd>${esc(value || '尚未填寫')}</dd></div>`;
}
function detailSection(label, value) {
  return `<section class="detail-section"><h3>${esc(label)}</h3><div class="prose">${esc(value || '資料來源尚未填寫內容。')}</div></section>`;
}
function spellTiming(spell) {
  return String(spell.actionSummary || spell['Action Type'] || '');
}
function detailLayout(title, en, html) {
  $('#detail').classList.remove('lore-coloured');
  $('#detail').innerHTML =
    `<div class="eyebrow">規則與故事</div><h2>${esc(title)}</h2><p class="english">${esc(en || '')}</p>${html}`;
  $('#detail').scrollTop = 0;
}
function identityCards(r) {
  const cl = find('class', r.Class),
    sc = find('school', r.School);
  return `<div class="identity-cards"><button class="identity-card class-identity" data-class="${esc(r.Class)}"><span class="identity-icon">⚔</span><small>職業 Class</small><strong>${esc(cl['Class Name (Chinese)'])}</strong><span>${esc(cl['Short Desc'] || '查看職業介紹')} ↗</span></button><button class="identity-card school-identity" data-school="${esc(r.School)}"><span class="identity-icon">✧</span><small>法源道 School</small><strong>${esc(sc['School Name (Chinese)'])}</strong><span>${esc(sc.Title || '查看法源道介紹')} ↗</span></button></div>`;
}
// Only remove an exact legacy faith heading at the start; never infer or rewrite the character's story.
function storyText(r) {
  let story = r['Background Story'] || '';
  for (const id of ids(r.Beliefs)) {
    const b = find('beliefs', id);
    for (const title of [b.Title, b.Name].filter(Boolean)) {
      if (story.trimStart().startsWith(title)) {
        story = story
          .trimStart()
          .slice(title.length)
          .replace(/^\s*Desc\s*/, '')
          .trimStart();
        if (b.Quote && story.startsWith(b.Quote)) story = story.slice(b.Quote.length).trimStart();
        break;
      }
    }
  }
  return story;
}
function chineseName(name) {
  return String(name || '').split(/\s+(?=[A-Za-z“])/)[0];
}
function beliefDisplay(b) {
  const legacyName = String(b.Name || '');
  const chinese = chineseName(legacyName);
  return {
    name: b['Name (Chinese)'] || chinese,
    english: b['Name (English)'] ?? legacyName.slice(chinese.length).trim(),
    title: b['Title (Chinese)'] ?? chineseName(b.Title),
    englishTitle: b['Title (English)'] ?? '',
    detailTitle: b['Title (Chinese)'] ?? b.Title,
  };
}
function showHeldBelief(id) {
  return id !== LEGACY_HUMANISM_ID || Boolean(find('beliefs', id).system_id);
}
function originDetail(id) {
  const bg = find('background', id);
  detailLayout(
    chineseName(bg.Name),
    bg.Name,
    `<div class="detail-fields">${field('所屬地區／勢力', bg['Main Branch'])}${bg.Personality ? field('地域性格', bg.Personality) : ''}</div>${detailSection('出身介紹', bg.Desc)}${bg['Skill 1'] ? detailSection('背景能力一', bg['Skill 1']) : ''}${bg['Skill 2'] ? detailSection('背景能力二', bg['Skill 2']) : ''}`,
  );
  paintLore($('#detail'), originKey(bg['Main Branch']));
  paintLore($('#detail .detail-field'), originKey(bg['Main Branch']));
}
function beliefDetail(id) {
  const b = find('beliefs', id),
    { name, english, detailTitle, englishTitle } = beliefDisplay(b);
  const related = data.school.filter((school) => school.Belief === id);
  const portrait = BELIEF_KEYS[id]
    ? `<img class="divine-portrait" src="oria/${BELIEF_KEYS[id]}.png" alt="" aria-hidden="true" decoding="async">`
    : '';
  $('#detail').classList.remove('lore-coloured');
  $('#detail').innerHTML =
    `<div class="divine-page">${portrait}<div class="divine-heading"><div class="divine-halo" aria-hidden="true">✺</div><div class="eyebrow">信仰典藏</div><h2>${esc(name)}${english ? `<span>${esc(english)}</span>` : ''}</h2><p class="divine-title">${esc(detailTitle)}${englishTitle ? `<span lang="en">${esc(englishTitle)}</span>` : ''}</p><div class="divine-rule" aria-hidden="true">✦ ─ ✧ ─ ✦</div></div>${b.Quote ? `<blockquote class="belief-quote">${esc(b.Quote)}</blockquote>` : ''}${b.Desc || !b.Manifestation ? detailSection('信仰介紹', b.Desc) : ''}${b.Manifestation ? detailSection('顯化', b.Manifestation) : ''}${b['Belief Effect 1'] ? detailSection('祈禱效果一', b['Belief Effect 1']) : ''}${b['Belief Effect 2'] ? detailSection('祈禱效果二', b['Belief Effect 2']) : ''}</div>`;
  $('#detail').scrollTop = 0;
  const links = related.map(
    (school) =>
      `<button class="chip" data-school="${esc(school.system_id)}">${esc(school['School Name (Chinese)'])} ↗</button>`,
  );
  if (links.length)
    $('#detail .divine-page').insertAdjacentHTML(
      'beforeend',
      `<section class="detail-section"><h3>關聯法源道</h3><div class="chips">${links.join('')}</div></section>`,
    );
  paintLore($('#detail'), beliefKey(id));
  if (links.length) wireDetails();
}
function beliefTile(b) {
  const { name, title } = beliefDisplay(b);
  const portrait = BELIEF_KEYS[b.system_id]
    ? `<img class="monument-portrait" src="oria/${BELIEF_KEYS[b.system_id]}.png" alt="" aria-hidden="true" loading="lazy" decoding="async">`
    : '';
  return `<button class="belief-monument" data-belief="${esc(b.system_id)}">${portrait}<span class="monument-sigil" aria-hidden="true">✺</span><strong>${esc(name)}</strong><span class="monument-title">${esc(title)}</span><span class="monument-rule" aria-hidden="true">✦</span></button>`;
}
function backgroundView(r) {
  const bg = find('background', r.Background);
  return `<div class="background-heading"><span>✥</span><div class="eyebrow">ROOTS · BELIEFS · STORY</div><h2>背景與來歷</h2></div><section class="background-index"><h3>出身 Origin</h3><div class="chips"><button class="chip origin-chip" data-origin="${esc(r.Background)}">⌖ ${esc(chineseName(bg.Name) || '未指定出身')} ↗</button></div><h3>信仰 Belief</h3><div class="chips">${
    ids(r.Beliefs)
      .filter(showHeldBelief)
      .map(
        (id) =>
          `<button class="chip belief-chip" data-belief="${esc(id)}">❖ ${esc(beliefDisplay(find('beliefs', id)).name)} ↗</button>`,
      )
      .join('') || '<small class="muted">尚未指定信仰</small>'
  }</div><small class="muted">點選標籤，在右側閱讀來歷與信仰。</small></section><section class="story-section"><h3 class="chapter-title">角色故事 Story</h3><div class="prose">${esc(storyText(r) || '尚未填寫背景故事')}</div></section>`;
}
function schoolDetail(id) {
  const x = find('school', id),
    cl = find('class', x.Class),
    belief = find('beliefs', x.Belief);
  const beliefField = belief.system_id
    ? `<div class="detail-field"><dt>初始信念</dt><dd><button class="chip" data-belief="${esc(belief.system_id)}">${esc(beliefDisplay(belief).name)} ↗</button></dd></div>`
    : field('初始信念', '');
  detailLayout(
    x['School Name (Chinese)'],
    x['School Name (English)'],
    `<div class="detail-fields">${field('職業 Class', cl['Class Name (Chinese)'])}${beliefField}</div><button id="openSchoolProfile" class="chip">閱讀法源道專頁 ↗</button>${detailSection('理念', x.Title)}${detailSection('法源道介紹', x.Desc)}${x.Passive ? detailSection('被動能力', x.Passive) : ''}`,
  );
  paintLore($('#detail'), schoolKey(id));
  if (belief.system_id) wireDetails();
  $('#openSchoolProfile').onclick = (event) => openSchoolProfile(id, null, event.currentTarget);
}

function openSchoolProfile(id, character, opener) {
  const school = find('school', id);
  if (!school.system_id) return;
  const cls = find('class', school.Class);
  const ref = school.reference || {};
  const belief = beliefDisplay(find('beliefs', school.Belief)).name;
  const core = find('spell', school['Main Spell']);
  const spells = data.spell.filter(
    (spell) => spell.School === id && spell.system_id !== core.system_id && !spell.learning?.key,
  );
  const progression = (data.progression || []).filter(
    (entry) => entry.ownerId === (entry.kind === 'class_perk' ? school.Class : id),
  );
  const currentLevel = character ? Number(character.Level) : null;
  const spellCard = (spell) =>
    `<details class="school-profile-spell"><summary>${esc(spell['Spell Name (Chinese)'])}</summary><div class="school-profile-spell-body">
      ${spell['Spell Name (English)'] ? `<small lang="en">${esc(spell['Spell Name (English)'])}</small>` : ''}
      ${spellTiming(spell) ? `<div class="prose">${esc(spellTiming(spell))}</div>` : ''}${spell.Target ? `<p>${esc(spell.Target)}</p>` : ''}
      ${spell['Spell Desc'] ? `<div class="prose">${esc(spell['Spell Desc'])}</div>` : ''}</div></details>`;
  const dialog = document.createElement('dialog');
  dialog.className = 'school-profile-dialog';
  dialog.setAttribute('aria-labelledby', 'schoolProfileTitle');
  dialog.innerHTML = `<form method="dialog" class="school-profile-close"><button aria-label="關閉法源道專頁">✕</button></form>
    ${school.artwork ? `<figure class="school-profile-art" hidden>${school.artwork.caption ? `<figcaption>${esc(school.artwork.caption)}</figcaption>` : ''}</figure>` : ''}
    <header class="school-profile-hero">
    <div class="school-profile-heading"><h2 id="schoolProfileTitle" tabindex="-1">${esc(school['School Name (Chinese)'])}</h2>
    ${school['School Name (English)'] ? `<p lang="en">${esc(school['School Name (English)'])}</p>` : ''}
    <div class="school-profile-identity">${[
      cls['Class Name (Chinese)'],
      belief,
      schoolSelectionOpen(data, school) ? '' : '暫停新選與新習得',
    ]
      .filter(Boolean)
      .map((name) => `<span>${esc(name)}</span>`)
      .join('')}</div>
    ${school.Title ? `<p class="school-profile-motto">${esc(school.Title)}</p>` : ''}</div></header>
    <div class="school-profile-body">
      ${ref.overview || school.Desc ? `<section><h3>法源道概覽</h3><div class="prose">${esc(ref.overview || school.Desc)}</div></section>` : ''}
      ${
        core.system_id || ref.passive || school.Passive
          ? `<div class="school-profile-basics">
      ${core.system_id ? `<section><h3>核心法術</h3>${spellCard(core)}</section>` : ''}
      ${ref.passive || school.Passive ? `<section><h3>學派被動</h3>${ref.passiveName ? `<h4>${esc(ref.passiveName)}</h4>` : ''}${ref.passiveEnglish ? `<small lang="en">${esc(ref.passiveEnglish)}</small>` : ''}<div class="prose">${esc(ref.passive || school.Passive)}</div></section>` : ''}</div>`
          : ''
      }
      <section><div class="school-progression-heading"><h3>Lv.1–8 成長</h3><span>${currentLevel ? `角色目前 Lv.${esc(currentLevel)}` : '通用預覽'}</span></div>
      <div class="school-progression" role="group" aria-label="預覽等級">${Array.from(
        { length: 8 },
        (_, i) => {
          const level = i + 1;
          return `<button type="button" data-profile-level="${level}" class="${currentLevel && level <= currentLevel ? 'is-unlocked' : ''}" aria-pressed="false"><strong>Lv.${level}</strong>${currentLevel ? `<small>${level === currentLevel ? '目前等級' : level < currentLevel ? '已達等級' : '未解鎖'}</small>` : ''}</button>`;
        },
      ).join('')}</div><div class="school-progression-content" aria-live="polite"></div></section>
      ${spells.length ? `<section><h3>普通法術</h3><div class="school-profile-spells">${spells.map(spellCard).join('')}</div></section>` : ''}
    </div>`;
  document.body.append(dialog);
  paintLore(dialog, schoolKey(id));
  const figure = dialog.querySelector('.school-profile-art');
  if (figure)
    mountSchoolArtwork(figure, school.artwork, {
      onStatus: (loaded) => {
        figure.hidden = !loaded;
        dialog.classList.toggle('has-school-artwork', loaded);
      },
    });
  const levels = [...dialog.querySelectorAll('[data-profile-level]')];
  const details = dialog.querySelector('.school-progression-content');
  function selectLevel(level) {
    levels.forEach((button, index) =>
      button.setAttribute('aria-pressed', String(index + 1 === level)),
    );
    const capacity = spellCapacity({ _spellCapacityAdjustment: 0 }, level, school.Class);
    const prior =
      level > 1 ? spellCapacity({ _spellCapacityAdjustment: 0 }, level - 1, school.Class) : null;
    const bonuses = [
      level % 2 === 0 && '取得 1 點屬性成長點',
      prior && capacity.total > prior.total && `習得容量 +${capacity.total - prior.total}`,
    ].filter(Boolean);
    details.innerHTML =
      `<div class="school-level-meta">基礎與職業習得容量 ${esc(capacity.total)}${bonuses.length ? ' · ' + esc(bonuses.join(' · ')) : ''}</div>` +
      (progression
        .filter((entry) => entry.level === level)
        .map(
          (entry) =>
            `<article class="school-level-ability"><h4>${esc(entry.name)}</h4><small>${entry.kind === 'class_perk' ? '職業能力' : level === 4 ? '學派精通' : '學派奧義'}${currentLevel && level > currentLevel ? ' · 未解鎖' : ''}</small>
        ${entry.english ? `<p class="english" lang="en">${esc(entry.english)}</p>` : ''}${entry.timing ? `<p class="muted">${esc(entry.timing)}</p>` : ''}
        <div class="prose">${esc(entry.text)}</div></article>`,
        )
        .join('') ||
        (level === 1 && (core.system_id || ref.passive || school.Passive)
          ? '<p class="muted">核心法術及學派被動見上方。</p>'
          : '<p class="muted">本級尚無可查閱的 CURRENT 能力條文。</p>'));
  }
  levels.forEach((button, index) => {
    button.onclick = () => selectLevel(index + 1);
    button.onkeydown = (event) => {
      const offset = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!offset) return;
      event.preventDefault();
      const next = (index + offset + levels.length) % levels.length;
      levels[next].focus();
      selectLevel(next + 1);
    };
  });
  dialog.onclose = () => {
    dialog.remove();
    if (opener?.isConnected) opener.focus();
  };
  selectLevel(currentLevel >= 1 && currentLevel <= 8 ? currentLevel : 1);
  dialog.showModal();
  dialog.querySelector('h2').focus();
}
function classDetail(id) {
  const x = find('class', id);
  detailLayout(
    x['Class Name (Chinese)'],
    x['Class Name (English)'],
    `${detailSection('職業定位', x['Short Desc'])}${detailSection('職業介紹', x['Class Desc'])}`,
  );
  paintLore($('#detail'), classKeys(id));
}
function spellDetail(x) {
  const school = find('school', x.School),
    cl = find('class', school.Class);
  detailLayout(
    x['Spell Name (Chinese)'],
    x['Spell Name (English)'],
    `<div class="detail-fields">${field('職業 Class', cl['Class Name (Chinese)'])}${field('法源道 School', school['School Name (Chinese)'])}${x.actionSummary ? '' : field('行動類型 Action', spellTiming(x))}${field('目標／範圍 Target', x.Target)}</div>${x.actionSummary ? detailSection('行動成本與名額', spellTiming(x)) : ''}${detailSection('法術效果 Description', x['Spell Desc'])}`,
  );
  paintLore($('#detail'), schoolKey(x.School));
}
function weaponDetail(w) {
  detailLayout(
    w['Weapon Name'],
    '',
    `<div class="detail-fields">${field('武器類型 Type', w['Weapon Type'])}${field('傷害 Damage', w.Damage)}</div>${detailSection('武器效果 Effect', w.Effect)}`,
  );
}
function bindDetails() {
  const focusDetail = () => {
    const heading = $('#detail h2');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  };
  $$('[data-origin]').forEach(
    (b) =>
      (b.onclick = () => {
        activate(b);
        originDetail(b.dataset.origin);
      }),
  );
  $$('[data-belief]').forEach(
    (b) =>
      (b.onclick = () => {
        const fromDetail = b.closest('#detail');
        activate(b);
        beliefDetail(b.dataset.belief);
        if (fromDetail) focusDetail();
      }),
  );
  $$('[data-spell]').forEach(
    (b) =>
      (b.onclick = () => {
        activate(b);
        spellDetail(find('spell', b.dataset.spell));
      }),
  );
  $$('[data-weapon]').forEach(
    (b) =>
      (b.onclick = () => {
        activate(b);
        weaponDetail(find('weapon', b.dataset.weapon));
      }),
  );
  $$('[data-school]').forEach(
    (b) =>
      (b.onclick = () => {
        const fromDetail = b.closest('#detail');
        schoolDetail(b.dataset.school);
        if (fromDetail) focusDetail();
      }),
  );
  $$('[data-class]').forEach((b) => (b.onclick = () => classDetail(b.dataset.class)));
}
function wireDetails() {
  bindDetails();
  applyLoreColours();
}
function activate(b) {
  $$('.chip.selected').forEach((x) => x.classList.remove('selected'));
  b.classList.add('selected');
}
// A character's mandatory spell is determined by their school, while codex entries use each school's definition.
function spellTags(rows, coreId) {
  return (
    rows
      .map((x) => {
        const core =
          x.system_id === (coreId === undefined ? find('school', x.School)['Main Spell'] : coreId);
        return `<button class="chip spell-chip ${core ? 'core-spell' : ''}" data-spell="${esc(x.system_id)}">${core ? '✦' : '✧'} <span>${esc(x['Spell Name (Chinese)'])}</span>${core ? '<small class="core-badge">核心</small>' : ''}</button>`;
      })
      .join('') || '<small class="muted">尚未選擇法術</small>'
  );
}
const weaponGroups = [
  ['主武器', 'main', '⚔'],
  ['重型武器', 'heavy', '⚒'],
  ['副武器', 'sidearm', '➶'],
  ['非武器', 'support', '⬡'],
];
function weaponKind(w) {
  return (
    weaponGroups.find(([label]) => w['Weapon Type']?.startsWith(label)) || ['其他', 'other', '◇']
  );
}
function weaponTag(w, quantity = 1) {
  const [label, key, glyph] = weaponKind(w);
  return `<button class="chip weapon-chip weapon-${key}" data-weapon="${w.system_id}">${glyph} <span>${esc(w['Weapon Name'])}</span>${quantity > 1 ? `<b class="weapon-quantity">× ${quantity}</b>` : ''}<small class="weapon-kind">${label}</small></button>`;
}
function groupedWeapons(rows, equippedIds = []) {
  return (
    weaponGroups
      .map(([label, key, glyph]) => {
        const items = rows.filter((w) => weaponKind(w)[1] === key);
        return items.length
          ? `<section class="equipped-group weapon-group-${key}"><h4>${glyph} ${label}</h4><div class="chips">${items.map((w) => weaponTag(w, equippedIds.filter((id) => id === w.system_id).length || 1)).join('')}</div></section>`
          : '';
      })
      .join('') || '<small class="muted">尚未裝備武器</small>'
  );
}
function dashboard(r, s) {
  const cl = find('class', r.Class),
    school = find('school', r.School),
    learned = ids(r.Spells),
    slots = spellCapacity(r).total,
    spellCount = `已學 ${learned.length} / ${slots ?? '待核對'}${slots !== null && learned.length > slots ? ' · 超量' : ''}`;
  const publishedPerks = (data.progression || []).filter(
    (perk) => perk.kind === 'class_perk' && perk.ownerId === r.Class,
  );
  const perks = publishedPerks.length
    ? publishedPerks
        .filter((perk) => perk.level <= Number(r.Level))
        .sort((a, b) => a.level - b.level)
    : Array.from({ length: Number(r.Level) }, (_, i) => ({
        level: i + 1,
        text: cl[`Level ${i + 1} Perk`],
      })).filter((perk) => perk.text);
  $('#content').innerHTML =
    `<div class="folio-heading"><div><span class="eyebrow">READY FOR ADVENTURE</span><h2>冒險裝備</h2></div><span class="seal">${esc(r.Level)}<small>LEVEL</small></span></div>${identityCards(r)}<h3 class="stat-label">六項屬性</h3>${attributes(r)}<section class="loadout-block"><div class="row"><h3><i class="marker violet"></i>法術 Spell</h3><small>${esc(spellCount)}</small></div><div class="chips">${spellTags(
      data.spell.filter((x) => learned.includes(x.system_id)),
      school['Main Spell'],
    )}</div></section><section class="loadout-block"><h3><i class="marker amber"></i>武器 Weapon</h3>${groupedWeapons(
      data.weapon.filter((w) => ids(r.Weapons).includes(w.system_id)),
      ids(r.Weapons),
    )}</section><section class="loadout-block"><h3><i class="marker teal"></i>職業能力</h3><div class="chips">${
      perks
        .map(
          (x) =>
            `<button class="chip perk-chip" data-perk="${x.level}">❖ ${x.name ? esc(x.name) : `等級 ${x.level} 能力`}</button>`,
        )
        .join('') || '<small class="muted">已達等級的能力資料尚未填寫</small>'
    }</div></section><div class="campaign-tools"><section class="notebook"><h3>▣ 背包</h3><textarea id="inventory" rows="5" aria-label="背包" placeholder="裝備、道具與旅途所得…">${esc(s.inventory)}</textarea></section><section class="notebook"><div class="row"><h3>✎ 一般筆記</h3><button class="text-button" id="journalLink">場次日誌 ↗</button></div><textarea id="general" rows="5" aria-label="一般筆記" placeholder="線索、待辦與長期備忘…">${esc(s.general)}</textarea></section></div><div class="session-strip"><div><small>冒險日誌</small><p>為這次旅程留下一頁。</p></div><button id="newSession">＋ 新增</button><button id="resumeSession">繼續最近筆記</button></div>`;
  wireDetails();
  if (school.system_id) {
    const identity = $('#content .identity-cards');
    identity.insertAdjacentHTML(
      'afterend',
      '<div class="profile-entry"><button type="button" class="chip" id="characterSchoolGrowth">法源道專頁與角色成長 ↗</button></div>',
    );
    $('#characterSchoolGrowth').onclick = (event) =>
      openSchoolProfile(r.School, r, event.currentTarget);
  }
  $$('[data-perk]').forEach((b) => {
    const perk = perks.find((item) => item.level === Number(b.dataset.perk));
    b.onclick = () =>
      showDetail(
        `等級 ${perk.level} · ${perk.name || cl['Class Name (Chinese)']}`,
        perk.english || cl['Class Name (English)'],
        [perk.timing, perk.text].filter(Boolean).join('\n\n'),
      );
  });
  for (const key of ['inventory', 'general'])
    $('#' + key).oninput = (e) => {
      s[key] = e.target.value;
      queuePrivate(selected, key, e.target.value);
    };
  $('#journalLink').onclick = () => navigate('日誌');
  $('#newSession').onclick = () => openNote();
  $('#resumeSession').onclick = () => openNote((state.notes[selected] || []).at(-1)?.id);
}
let teammate = null,
  teamTab = '數值';
function team() {
  if (!characters.some((c) => c.system_id === teammate)) teammate = characters[0]?.system_id;
  if (!teammate) {
    $('#content').innerHTML = '<p class="empty">目前沒有同行角色。</p>';
    return;
  }
  const c = find('character', teammate),
    st = stateFor(teammate),
    cl = find('class', c.Class);
  $('#content').innerHTML =
    `<div class="eyebrow">PARTY · 唯讀角色卡</div><h2>同行之人</h2><div class="party-picker">${characters.map((x) => `<button class="party-token ${x.system_id === teammate ? 'chosen' : ''}" data-teammate="${x.system_id}"><span>${esc(x['Character Name'].slice(0, 1))}</span><div>${esc(x['Character Name'])}<small>Lv.${esc(x.Level)} · ${esc(find('class', x.Class)['Class Name (Chinese)'])}</small></div></button>`).join('')}</div><section class="team-sheet"><div class="row"><h2>${esc(c['Character Name'])}</h2><span class="tag">唯讀</span></div><div class="tabs"><button id="teamStats" class="${teamTab === '數值' ? 'active' : ''}">角色數值</button><button id="teamBackground" class="${teamTab === '背景' ? 'active' : ''}">背景 Background</button></div>${
      teamTab === '背景'
        ? backgroundView(c)
        : `<div class="team-vitals"><div><span class="vital-sigil" aria-hidden="true">❖</span><small>生命 HP</small><strong>${st.hp} <em>/ ${esc(c['Max Health'])}</em></strong></div><div><span class="vital-sigil" aria-hidden="true">⬡</span><small>臨時生命</small><strong>${st.temp}</strong></div><div><span class="vital-sigil" aria-hidden="true">✧</span><small>意志</small><strong>${st.will} <em>/ ${esc(c['Max Willpower'])}</em></strong></div></div>${combatStats(c)}${attributes(c)}<p class="muted">待結算傷口：${st.wounds.length} 筆${st.wounds.length ? ' · ' + st.wounds.reduce((a, b) => a + b, 0) + ' 傷害' : ''}</p><div class="identity-links"><button data-class="${esc(c.Class)}">${esc(cl['Class Name (Chinese)'])}</button><button data-school="${esc(c.School)}">${esc(find('school', c.School)['School Name (Chinese)'])}</button></div><h3>法術 Spell</h3><div class="chips">${spellTags(
            data.spell.filter((x) => ids(c.Spells).includes(x.system_id)),
            find('school', c.School)['Main Spell'],
          )}</div><h3>武器 Weapon</h3>${groupedWeapons(
            data.weapon.filter((w) => ids(c.Weapons).includes(w.system_id)),
            ids(c.Weapons),
          )}<small class="muted">背包與私人筆記不顯示於隊伍角色卡。</small>`
    }</section>`;
  $$('[data-teammate]').forEach(
    (b) =>
      (b.onclick = () => {
        teammate = b.dataset.teammate;
        team();
      }),
  );
  $('#teamStats').onclick = () => {
    teamTab = '數值';
    team();
  };
  $('#teamBackground').onclick = () => {
    teamTab = '背景';
    team();
  };
  wireDetails();
}
let codexClass = null;
const classGlyphs = ['⚔', '◈', '☼', '⚒', '➶', '◆', '♜', '⚙', '✺'];
function schoolCodex() {
  if (!codexClass) codexClass = find('character', selected).Class;
  $('#content').innerHTML =
    `<div class="codex-cover"><div class="codex-orbit">✺</div><span class="eyebrow">THE ORIAN ARCHIVE</span><h2>萬道典藏</h2><p>同一世界，萬千意志。<br>循職業尋道，從法術窺見信仰。</p><div class="cover-rule">✦ ─── ✧ ─── ✦</div></div><input id="codexSearch" placeholder="搜尋職業、法源道或法術…" aria-label="搜尋典籍"><div id="classShelf"></div><div id="codexGroups"></div>`;
  const paint = () => {
    const q = $('#codexSearch').value.trim().toLowerCase();
    $('#classShelf').innerHTML =
      `<div class="class-shelf archive-monuments">${data.class.map((cl, i) => `<button class="class-volume ${cl.system_id === codexClass ? 'chosen' : ''}" data-volume="${cl.system_id}" style="--volume-tone:${['#b99d73', '#98bfa2', '#c2a1cd', '#d19b78', '#a6b99b', '#91b6c8', '#c69e9e', '#a9a4ce', '#c9ba82'][i]}"><span>${classGlyphs[i]}</span><strong>${esc(cl['Class Name (Chinese)'])}</strong></button>`).join('')}</div>`;
    $('#codexGroups').innerHTML =
      data.class
        .filter((cl) => q || cl.system_id === codexClass)
        .map((cl) => {
          const classMatch = (cl['Class Name (Chinese)'] + cl['Class Name (English)'])
            .toLowerCase()
            .includes(q);
          const schools = data.school
            .filter((sc) => sc.Class === cl.system_id)
            .map((sc) => {
              const schoolMatch = (sc['School Name (Chinese)'] + sc['School Name (English)'])
                .toLowerCase()
                .includes(q);
              const rows = data.spell.filter(
                (sp) =>
                  sp.School === sc.system_id &&
                  (classMatch ||
                    schoolMatch ||
                    (sp['Spell Name (Chinese)'] + sp['Spell Name (English)'] + sp['Spell Desc'])
                      .toLowerCase()
                      .includes(q)),
              );
              return !q || classMatch || schoolMatch || rows.length
                ? `<section class="school-page"><div class="school-crest" aria-hidden="true">${classGlyphs[data.class.indexOf(cl)]}</div><div class="school-page-body"><div class="row"><button class="school-title" data-school="${sc.system_id}">${esc(sc['School Name (Chinese)'])} ↗</button><small>${rows.length} 法術</small></div><p class="school-motto">${esc(sc.Title || '此道的故事，尚待續寫。')}</p><div class="chips">${rows.length ? spellTags(rows) : '<small class="muted">尚未收錄法術</small>'}</div></div></section>`
                : '';
            })
            .join('');
          return schools
            ? `<section class="codex-chapter"><div class="chapter-banner"><span>${classGlyphs[data.class.indexOf(cl)]}</span><div><small>職業 Class</small><h3>${esc(cl['Class Name (Chinese)'])}</h3><p>${esc(cl['Short Desc'] || '')}</p></div><button data-class="${cl.system_id}">職業介紹 ↗</button></div>${schools}</section>`
            : '';
        })
        .join('') || '<div class="empty">找不到符合條件的項目</div>';
    $$('[data-volume]').forEach(
      (b) =>
        (b.onclick = () => {
          codexClass = b.dataset.volume;
          $('#codexSearch').value = '';
          paint();
        }),
    );
    $$('.school-title').forEach((button) =>
      mountSchoolArtwork(
        button.closest('.school-page').querySelector('.school-crest'),
        find('school', button.dataset.school).artwork,
        { decorative: true },
      ),
    );
    wireDetails();
  };
  $('#codexSearch').oninput = paint;
  paint();
}

// All archive categories use the shared inspector; tabs only select a catalogue.
let archiveTab = '職業與法源道';
function infoCatalogue() {
  const search = $('#infoSearch'),
    category = $('#infoCategory'),
    articles = $('#infoArticles');
  const titles = {
    character: '角色與成長',
    combat: '戰鬥',
    checks: '檢定',
    health: '生命與狀態',
    magic: '法術與信念',
    lore: '世界資訊',
    other: '其他資訊',
  };
  const pages = data.info || [];
  const byId = new Map(pages.map((page) => [page.system_id, page]));
  const categories = new Set(pages.map((page) => page.category || 'other'));
  category.innerHTML =
    '<option value="">全部分類</option>' +
    Object.entries(titles)
      .filter(([key]) => categories.has(key))
      .map(([key, label]) => `<option value="${key}">${label}</option>`)
      .join('');
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    articles.innerHTML =
      pages
        .filter(
          (page) =>
            (!category.value || (page.category || 'other') === category.value) &&
            [page.Name, page.Content, ...(page.keywords || [])].join(' ').toLowerCase().includes(q),
        )
        .map((page) => {
          const related = (page.related_info_ids || []).map((id) => byId.get(id)).filter(Boolean);
          return `<details class="info-article" data-info-page="${esc(page.system_id)}"><summary>${esc(page.Name)}${page.category ? `<small>${esc(titles[page.category])}</small>` : ''}</summary><div class="prose">${page.ruleset_version ? infoMarkdown(page.Content, esc) : esc(page.Content)}${related.length ? `<nav class="info-related" aria-label="延伸閱讀"><span>延伸閱讀</span><div class="chips">${related.map((entry) => `<button class="chip" data-info-link="${esc(entry.system_id)}">${esc(entry.Name)} ↗</button>`).join('')}</div></nav>` : ''}</div></details>`;
        })
        .join('') || '<p class="empty">沒有符合的資訊。</p>';
  };
  search.oninput = category.onchange = paint;
  articles.onclick = (event) => {
    const button = event.target.closest('[data-info-link]');
    if (!button) return;
    const selector = `[data-info-page="${CSS.escape(button.dataset.infoLink)}"]`;
    let target = articles.querySelector(selector);
    if (!target) {
      search.value = category.value = '';
      paint();
      target = articles.querySelector(selector);
    }
    target.open = true;
    target.querySelector('summary').focus();
  };
  paint();
}

function codex() {
  schoolCodex();
  const labels = ['職業與法源道', '出身', '信仰', '武器', '冒險須知'];
  const tabs = `<div class="archive-tabs" role="tablist" aria-label="典籍分類">${labels.map((label) => `<button role="tab" aria-selected="${label === archiveTab}" data-archive="${label}" class="${label === archiveTab ? 'active' : ''}">${label}</button>`).join('')}</div>`;
  if (archiveTab === '職業與法源道') $('.codex-cover').insertAdjacentHTML('afterend', tabs);
  else if (archiveTab === '冒險須知') {
    const cover = $('.codex-cover').outerHTML;
    $('#content').innerHTML =
      cover +
      tabs +
      '<div class="catalog-heading"><h3>冒險須知</h3><small>規則、玩法與世界資訊</small></div><div class="info-filters"><input id="infoSearch" aria-label="搜尋冒險須知" placeholder="搜尋玩法與資訊…"><select id="infoCategory" aria-label="資訊分類"></select></div><div id="infoArticles"></div>';
    infoCatalogue();
  } else {
    const cover = $('.codex-cover').outerHTML;
    $('#content').innerHTML =
      cover +
      tabs +
      `<div class="catalog-heading"><h3>${archiveTab === '出身' ? '大陸來歷' : archiveTab === '信仰' ? '諸般信仰' : '兵器錄'}</h3><small>點選條目閱讀詳情</small></div><input id="catalogSearch" aria-label="搜尋${archiveTab}" placeholder="搜尋${archiveTab}…"><div id="catalogItems"></div>`;
    const paint = () => {
      const q = $('#catalogSearch').value.trim().toLowerCase();
      const records =
        archiveTab === '出身'
          ? data.background
          : archiveTab === '信仰'
            ? data.beliefs
            : data.weapon;
      const groups = new Map();
      records
        .filter((r) => JSON.stringify(r).toLowerCase().includes(q))
        .forEach((r) => {
          const group =
            archiveTab === '出身'
              ? r['Main Branch']
              : archiveTab === '武器'
                ? weaponKind(r)[0]
                : '信仰 Belief';
          if (!groups.has(group)) groups.set(group, []);
          groups.get(group).push(r);
        });
      $('#catalogItems').innerHTML =
        [...groups]
          .map(
            ([group, rows]) =>
              `<section class="catalog-group ${archiveTab === '信仰' ? 'belief-gallery' : archiveTab === '武器' ? 'weapon-catalog weapon-group-' + weaponKind(rows[0])[1] : ''}"><h3>${esc(group || '其他')}</h3><div class="${archiveTab === '信仰' ? 'belief-grid' : archiveTab === '武器' ? 'chips' : 'archive-grid'}">${rows.map((r) => (archiveTab === '出身' ? `<button class="archive-tablet origin-tablet" data-origin="${r.system_id}"><span class="tablet-sigil">⌖</span><strong>${esc(chineseName(r.Name))}</strong><small>${esc(chineseName(r['Main Branch'] || '來歷未記'))}</small><span class="tablet-rule">✦ ── ✦</span></button>` : archiveTab === '信仰' ? beliefTile(r) : weaponTag(r))).join('')}</div></section>`,
          )
          .join('') || '<div class="empty">沒有符合的條目</div>';
      wireDetails();
    };
    $('#catalogSearch').oninput = paint;
    paint();
  }
  $$('[data-archive]').forEach(
    (b) =>
      (b.onclick = () => {
        archiveTab = b.dataset.archive;
        codex();
      }),
  );
}
function journal() {
  const notes = state.notes[selected] || [];
  $('#content').innerHTML =
    `<div class="row"><div><span class="eyebrow">YOUR CHRONICLE</span><h2>冒險日誌</h2></div><button id="newnote">＋ 新增筆記</button></div><input id="noteSearch" placeholder="搜尋場次筆記" aria-label="搜尋場次筆記"><div id="noteList"></div>`;
  const paint = () => {
    $('#noteList').innerHTML =
      notes
        .filter((n) => (n.title + n.body + n.date).includes($('#noteSearch').value))
        .slice()
        .reverse()
        .map(
          (n) =>
            `<button class="journal-card" data-note="${n.id}"><small>${esc(n.date)}</small><h3>${esc(n.title || '未命名場次')}</h3><div class="summary">${esc(n.body || '尚未寫下內容')}</div></button>`,
        )
        .join('') ||
      '<div class="empty">每次冒險，都值得留下紀錄。<br>新增你的第一篇場次筆記。</div>';
    $$('[data-note]').forEach((b) => (b.onclick = () => openNote(b.dataset.note)));
  };
  $('#noteSearch').oninput = paint;
  $('#newnote').onclick = () => openNote();
  paint();
}
function navigate(next) {
  page = next;
  $$('[data-page]').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  render();
}
function render() {
  if (!selected) {
    $('#content').textContent = '目前沒有角色';
    return;
  }
  status();
  $('#title').textContent =
    page === '角色'
      ? '冒險者手札'
      : page === '日誌'
        ? '旅途紀錄'
        : page === '隊伍'
          ? '隊伍角色卡'
          : '世界典籍';
  $('#tabs').innerHTML = '';
  const r = find('character', selected),
    s = current();
  if (page === '角色') {
    $('#tabs').innerHTML =
      `<button data-view="冒險裝備" class="${tab === '冒險裝備' ? 'active' : ''}">冒險裝備</button><button data-view="背景" class="${tab === '背景' ? 'active' : ''}">背景 Background</button>`;
    $$('[data-view]').forEach(
      (b) =>
        (b.onclick = () => {
          tab = b.dataset.view;
          render();
        }),
    );
    if (tab === '背景') $('#content').innerHTML = backgroundView(r);
    else dashboard(r, s);
  }
  if (page === '典籍') codex();
  if (page === '隊伍') team();
  if (page === '日誌') journal();
  wireDetails();
}
// @live-notes:start
function openNote(id) {
  const list = (state.notes[selected] ??= []);
  editing = list.find((n) => n.id === id);
  if (!editing) {
    editing = {
      id: crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2),
      title: '',
      body: '',
      date:
        new Date().getFullYear() +
        '-' +
        String(new Date().getMonth() + 1).padStart(2, '0') +
        '-' +
        String(new Date().getDate()).padStart(2, '0'),
    };
    list.push(editing);
    persist();
  }
  $('#noteTitle').value = editing.title;
  $('#noteBody').value = editing.body;
  $('#noteDate').value = editing.date;
  $('#editor').showModal();
}
for (const [sel, key] of [
  ['#noteTitle', 'title'],
  ['#noteBody', 'body'],
  ['#noteDate', 'date'],
])
  $(sel).oninput = (e) => {
    editing[key] = e.target.value;
    $('#noteSave').textContent = persist() ? '✓ 本機已儲存' : '儲存失敗，請勿關閉頁面';
  };
$('#editor').onclose = () => render();
$('#deleteNote').onclick = () => {
  if (!confirm('刪除此篇場次筆記？')) return;
  state.notes[selected] = state.notes[selected].filter((n) => n.id !== editing.id);
  persist();
  $('#editor').close();
};
$('#quicknote').onclick = () => openNote();
// @live-notes:end
$('#character').innerHTML = characters
  .map((c) => `<option value="${esc(c.system_id)}">${esc(c['Character Name'])}</option>`)
  .join('');
$('#character').onchange = (e) => {
  selected = e.target.value;
  undo = null;
  render();
  showDetail('角色已切換', '', '點選法術、武器、職業或法源道，完整內容會固定在這裡。');
};
$('#campaign').textContent = campaign?.['Campaign Name (Chinese)'] || '沒有啟用戰役';
$$('[data-page]').forEach(
  (b) =>
    (b.onclick = () => {
      navigate(b.dataset.page);
    }),
);
const themes = {
  blue: ['#14191d', '#202a2e', '#293439', '#46504b', '#d9bd7b', '#29433d'],
  sand: ['#191614', '#231f1a', '#30291f', '#494031', '#d6b78b', '#493821'],
  forest: ['#101916', '#18241e', '#203329', '#354b3d', '#93c6ab', '#204533'],
  ice: ['#10191e', '#17252d', '#20323d', '#344e5b', '#9bd4e6', '#214654'],
  star: ['#15121f', '#211c30', '#2c253e', '#443655', '#b9a1ed', '#3b285c'],
};
$('#theme').onchange = () => {
  document.documentElement.dataset.theme = $('#theme').value;
  const a = themes[$('#theme').value];
  ['--bg', '--panel', '--card', '--line', '--accent', '--glow'].forEach((k, i) =>
    document.documentElement.style.setProperty(k, a[i]),
  );
  try {
    localStorage.setItem('oria-theme', $('#theme').value);
  } catch {}
};
try {
  $('#theme').value = localStorage.getItem('oria-theme') || 'blue';
} catch {}
$('#theme').onchange();
render();
