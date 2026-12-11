// Shared visual controls; the Worker remains authoritative for every allocation.
function modal(title, html, className = '') {
  let d = $('#manageDialog');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'manageDialog';
    document.body.append(d);
  }
  d.className = className;
  d.oncancel = null;
  d.innerHTML = `<form method="dialog" class="ritual-heading"><div><span class="eyebrow">ORIA’S DECREE · 冒險者典章</span><h2>${esc(title)}</h2></div><button aria-label="關閉">✕</button></form>${html}<p id="manageMessage" role="status" aria-live="polite"></p>`;
  if (!d.open) d.showModal();
  return d;
}
const signed = (n) => (Number(n) > 0 ? '+' + n : String(n));
function statSliders(kind, values, maxFor) {
  return `<div class="stat-sliders">${attributesList.map(([cn, key, en, glyph], i) => `<label class="stat-rune ability-${i}"><span>${glyph} ${cn} <small>${en}</small><output for="${kind}-${key}">${signed(values[key])}</output></span><input id="${kind}-${key}" aria-label="${cn}" data-${kind}="${key}" type="range" min="${kind === 'createattr' ? -3 : 0}" max="${maxFor(key)}" step="1" value="${values[key]}"></label>`).join('')}</div>`;
}
function wireSliders(root, update) {
  root.querySelectorAll('input[type="range"]').forEach(
    (n) =>
      (n.oninput = () => {
        n.closest('label').querySelector('output').textContent = signed(n.value);
        update();
      }),
  );
  update();
}
function spellPicker(root, rows, core, initial, slots) {
  const chosen = new Set(initial),
    eligible = new Set(rows.map((sp) => sp.system_id));
  if (rows.some((sp) => sp.system_id === core)) chosen.add(core);
  const paint = () => {
    hideSpellPreview();
    root.innerHTML = `<div class="row"><h3>✧ 法術契印</h3><span class="tag" aria-live="polite">已選 ${chosen.size} / ${slots ?? '待 DM 核對'}</span></div><p class="muted">點選候選法術加入右欄；點選已選法術可移回。核心法術固定佔一個名額。</p><div class="spell-ledger"><section><h4>候選法術</h4><div class="spell-choices">${
      rows
        .filter((sp) => !chosen.has(sp.system_id))
        .map((sp) => tile(sp, false))
        .join('') || '<small>已無其他候選法術</small>'
    }</div></section><section><h4>已選法術</h4><div class="spell-choices">${
      [...chosen].map((id) => tile({ ...find('spell', id), system_id: id }, true)).join('') ||
      '<small>尚未選擇</small>'
    }</div></section></div><p class="picker-error" role="status"></p>`;
    root.querySelectorAll('[data-pick]').forEach((b) => {
      paintLore(b, schoolKey(find('spell', b.dataset.pick).School));
      b.onclick = () => {
        const id = b.dataset.pick;
        if (id === core) return;
        if (chosen.has(id)) chosen.delete(id);
        else if (chosen.size < slots) chosen.add(id);
        else {
          root.querySelector('.picker-error').textContent = '法術名額已滿，請先移除一個已選法術。';
          return;
        }
        paint();
      };
    });
    wireSpellPreview(root);
  };
  function tile(sp, selected) {
    const name = sp['Spell Name (Chinese)'] || sp.system_id,
      label = sp.system_id === core ? '✦ 核心' : selected ? '移除已選' : '加入';
    return `<button type="button" class="spell-choice ${sp.system_id === core ? 'core-spell' : ''}" data-pick="${esc(sp.system_id)}" ${sp.system_id === core ? 'aria-disabled="true"' : ''} aria-pressed="${selected}" aria-label="${sp.system_id === core ? '核心' : selected ? '移除' : '選擇'}${esc(name)}"><strong>${esc(name)}</strong><small>${label}${eligible.has(sp.system_id) ? '' : ' · 既有習得，請核對資格'}</small><span>${esc([spellTiming(sp).split('\n')[0], sp.Target].filter(Boolean).join(' · '))}</span></button>`;
  }
  paint();
  return () => [...chosen];
}
// Native radio groups provide single selection and arrow-key navigation.
function identityPicker(root, kind, rows, selectedId, onChange, disabled = false) {
  const labels = { class: ['職業', '⚔'], school: ['法源道', '✧'], background: ['出身', '⌖'] };
  const [label, glyph] = labels[kind];
  root.innerHTML = `<div class="picker-heading"><h3>${glyph} ${label}</h3><span class="tag">擇一</span></div><div class="identity-options" role="radiogroup" aria-label="${label}">${
    rows
      .map((row) => {
        const id = row.system_id,
          title =
            kind === 'class'
              ? row['Class Name (Chinese)']
              : kind === 'school'
                ? row['School Name (Chinese)']
                : chineseName(row.Name),
          subtitle =
            kind === 'class'
              ? row['Short Desc']
              : kind === 'school'
                ? row.Title
                : row['Main Branch'],
          desc = kind === 'class' ? row['Class Desc'] : row.Desc;
        const retained =
          row.selectionEnabled === false || (kind === 'school' && !schoolSelectionOpen(data, row));
        return `<label class="identity-option"><input class="choice-input" type="radio" name="${root.id}" value="${esc(id)}" ${id === selectedId ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span class="choice-crest" aria-hidden="true">${glyph}</span><span class="choice-copy"><strong>${esc(title)}</strong><small>${esc(subtitle || '')}</small>${retained ? '<small>保留既有資格 · 暫停新習得</small>' : ''}<span>${esc(desc || '從這裡開始你的旅途。')}</span></span><span class="choice-mark" aria-hidden="true">✦</span></label>`;
      })
      .join('') || '<p class="empty">目前沒有可選條目。</p>'
  }</div><div class="identity-reading prose" aria-live="polite"></div>`;
  const reading = root.querySelector('.identity-reading');
  const describe = (id) => {
    const row = rows.find((row) => row.system_id === id);
    reading.textContent = row
      ? (kind === 'class' ? row['Class Desc'] : row.Desc) ||
        (kind === 'school' ? row.Title : '') ||
        ''
      : '';
    reading.hidden = !reading.textContent;
  };
  root.querySelectorAll('.identity-option').forEach((tile) => {
    const input = tile.querySelector('input'),
      id = input.value;
    if (kind === 'school')
      mountSchoolArtwork(tile.querySelector('.choice-crest'), find('school', id).artwork, {
        decorative: true,
      });
    paintLore(
      tile,
      kind === 'class'
        ? classKeys(id)
        : kind === 'school'
          ? schoolKey(id)
          : originKey(find('background', id)['Main Branch']),
    );
    input.onchange = () => {
      describe(id);
      onChange(id);
    };
  });
  describe(selectedId);
  if (kind === 'school' && rows.length) {
    reading.insertAdjacentHTML(
      'afterend',
      '<div class="profile-entry"><button type="button" class="chip" data-open-school-profile>預覽選定法源道 ↗</button></div>',
    );
    const profile = root.querySelector('[data-open-school-profile]');
    profile.onclick = () => {
      const chosen = root.querySelector('input:checked');
      if (chosen) openSchoolProfile(chosen.value, null, profile);
    };
  }
}
function openCharacterForm() {
  const classes = data.class.filter((c) => c.selectionEnabled !== false);
  let classId = classes[0]?.system_id,
    schoolId,
    backgroundId = data.background[0]?.system_id;
  const d = modal(
    '締結冒險者之名',
    `<label>角色名稱<input id="createName" maxlength="100" placeholder="寫下你的名字…"></label><div class="creation-identities"><section id="createClass" class="identity-picker"></section><section id="createSchool" class="identity-picker"></section><section id="createBackground" class="identity-picker"></section></div><section class="allocation-section"><div class="row"><h3>六項天賦</h3><span id="creationBudget" class="tag" aria-live="polite"></span></div><p class="muted">由 −1 開始，共 14 點；降低屬性可換回點數。最低 −3，至多一項 +4，其餘最多 +3。</p>${statSliders('createattr', Object.fromEntries(attributesList.map(([, k]) => [k, -1])), () => 4)}</section><section id="createSpells"></section><label>角色故事<textarea id="createStory" rows="4" placeholder="你的旅途從何處開始…"></textarea></label><button id="createSubmit" class="ritual-submit">✦ 建立角色</button>`,
  );
  let getSpells = () => [];
  const budget = () => {
    const values = $$('[data-createattr]').map((n) => Number(n.value)),
      remaining = 14 - values.reduce((sum, n) => sum + n + 1, 0);
    $('#creationBudget').textContent = `剩餘 ${remaining} / 14 點`;
    $('#createSubmit').disabled =
      !classId ||
      !schoolId ||
      !backgroundId ||
      remaining !== 0 ||
      values.filter((n) => n === 4).length > 1;
  };
  const spells = () => {
    const sc = find('school', schoolId);
    getSpells = spellPicker(
      $('#createSpells'),
      pickableSpells(data, classId, schoolId),
      sc['Main Spell'],
      [],
      spellCapacity({ _spellCapacityAdjustment: 0 }, 1, classId).total,
    );
    budget();
  };
  const schools = () => {
    const rows = data.school.filter((sc) => sc.Class === classId && schoolSelectionOpen(data, sc));
    schoolId = rows[0]?.system_id;
    identityPicker($('#createSchool'), 'school', rows, schoolId, (id) => {
      schoolId = id;
      spells();
    });
    spells();
  };
  identityPicker($('#createClass'), 'class', classes, classId, (id) => {
    classId = id;
    schools();
  });
  identityPicker($('#createBackground'), 'background', data.background, backgroundId, (id) => {
    backgroundId = id;
    budget();
  });
  schools();
  wireSliders(d, budget);
  $('#createSubmit').onclick = async () => {
    $('#createSubmit').disabled = true;
    try {
      const r = await api('/api/characters', {
        method: 'POST',
        body: {
          name: $('#createName').value,
          classId,
          schoolId,
          backgroundId,
          base: Object.fromEntries(
            $$('[data-createattr]').map((n) => [n.dataset.createattr, Number(n.value)]),
          ),
          spells: getSpells(),
          story: $('#createStory').value,
        },
      });
      selected = r.id;
      await reloadLive();
      d.close();
    } catch (e) {
      $('#manageMessage').textContent = e.message;
    } finally {
      budget();
    }
  };
}
async function openReselect() {
  const r = find('character', selected),
    p = perm(),
    id = selected,
    version = p.version;
  let permitted;
  try {
    const learning = await api('/api/characters/' + encodeURIComponent(id) + '/spell-learning');
    if (selected !== id || $('#manageDialog')?.open) return;
    if (learning.version !== version) {
      await reloadLive();
      if (selected === id) toast('角色或法術許可已更新，請重新開啟重選。');
      return;
    }
    permitted = new Set(learning.allowed);
  } catch (error) {
    if (selected === id) toast(error.message);
    return;
  }
  let classId = r.Class,
    schoolId = r.School,
    getSpells;
  const learned = ids(r.Spells);
  const d = modal(
    '重訂職業與法術',
    '<p>DM 已開放一次修改；提交成功後重新鎖定。</p><section id="reClass" class="identity-picker"></section><section id="reSchool" class="identity-picker"></section><section id="reSpells"></section><button id="reSubmit" class="ritual-submit">✦ 提交並鎖定</button>',
  );
  const spells = () => {
    const sc = find('school', schoolId);
    getSpells = spellPicker(
      $('#reSpells'),
      pickableSpells(
        data,
        classId,
        schoolId,
        new Set(learned),
        classId === r.Class && schoolId === r.School,
        permitted,
      ),
      sc['Main Spell'],
      learned,
      spellCapacity(r, Number(r.Level), classId).total,
    );
    $('#reSubmit').disabled = !schoolId;
  };
  const schools = () => {
    const rows = data.school.filter(
      (sc) => sc.Class === classId && (sc.system_id === r.School || schoolSelectionOpen(data, sc)),
    );
    if (!rows.some((sc) => sc.system_id === schoolId)) schoolId = rows[0]?.system_id;
    identityPicker(
      $('#reSchool'),
      'school',
      rows,
      schoolId,
      (value) => {
        schoolId = value;
        spells();
      },
      !p.editClass,
    );
    spells();
  };
  identityPicker(
    $('#reClass'),
    'class',
    data.class.filter((c) => c.system_id === r.Class || c.selectionEnabled !== false),
    classId,
    (value) => {
      classId = value;
      schools();
    },
    !p.editClass,
  );
  schools();
  $('#reSubmit').onclick = async () => {
    const button = $('#reSubmit');
    button.disabled = true;
    try {
      await api(`/api/characters/${id}/reselect`, {
        method: 'POST',
        body: { version, classId, schoolId, spells: getSpells() },
      });
      await reloadLive();
      d.close();
    } catch (e) {
      $('#manageMessage').textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
}
function renderGrowthPanel() {
  if (page !== '角色' || tab === '背景' || !perm().owner) return;
  const r = find('character', selected),
    id = selected,
    version = perm().version,
    base = r._baseStats,
    total = growthBudget(Number(r.Level), r._extraGrowthPoints ?? 0);
  const panel = document.createElement('section');
  panel.id = 'growthPanel';
  panel.className = 'allocation-section';
  panel.innerHTML = `<div class="row"><div><span class="eyebrow">ADVENTURER’S ASCENT</span><h3>✦ 成長點分配</h3></div><span class="tag">等級 ${esc(r.Level)} · 共 ${total} 點</span></div>${base ? `<p class="muted">2／4／6／8 級各獲得一點。滑桿分配成長點，每項總值最多 +5。</p>${statSliders('growth', Object.fromEntries(attributesList.map(([, k]) => [k, r._growth?.[k] || 0])), (k) => 5 - Number(base[k]))}<p id="growthBudget" aria-live="polite"></p><button id="saveGrowth" class="ritual-submit">儲存成長分配</button><p id="growthMessage" role="status"></p>` : '<p class="muted">此舊角色缺少可核對的建角紀錄，暫不開放自動分配。現有屬性保留，請先與 DM 核對來源。</p>'}`;
  $('.attributes').insertAdjacentElement('afterend', panel);
  if (!base) return;
  const update = () => {
    let used = 0;
    panel.querySelectorAll('[data-growth]').forEach((n) => {
      used += Number(n.value);
      n.closest('label').querySelector('output').textContent =
        `${signed(Number(base[n.dataset.growth]) + Number(n.value))}（+${n.value}）`;
    });
    $('#growthBudget').textContent = `已用 ${used} · 剩餘 ${total - used} 點`;
    $('#saveGrowth').disabled = used > total;
  };
  wireSliders(panel, update);
  $('#saveGrowth').onclick = async () => {
    const button = $('#saveGrowth');
    button.disabled = true;
    try {
      await api(`/api/characters/${id}/growth`, {
        method: 'POST',
        body: {
          version,
          growth: Object.fromEntries(
            [...panel.querySelectorAll('[data-growth]')].map((n) => [
              n.dataset.growth,
              Number(n.value),
            ]),
          ),
        },
      });
      await reloadLive();
      saved('✓ 成長點已儲存');
    } catch (e) {
      $('#growthMessage').textContent = e.message;
      update();
    }
  };
}
function openGrowth() {
  page = '角色';
  tab = '冒險裝備';
  render();
  $('#growthPanel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function openPrayer() {
  if (pending || !perm().edit) return;
  const id = selected,
    character = find('character', id);
  const retrying = retryOperation?.id === id && retryOperation.command.kind === 'pray';
  if (!retrying && ['player', 'dm'].includes(live.role)) {
    try {
      const previous = await api('/api/characters/' + encodeURIComponent(id) + '/prayer');
      if (id !== selected || pending) return;
      if (previous.pending) {
        openPrayerResult(id, previous.pending);
        return;
      }
      const tracked = await api('/api/battle');
      if (id !== selected || pending) return;
      if (tracked.battle && tracked.participants.some((member) => member.id === id)) {
        navigate('戰鬥');
        battleView.focusPrayer(id);
        return;
      }
    } catch (error) {
      if (id === selected) toast(error.message);
      return;
    }
  }
  const beliefs = [...new Set(ids(character.Beliefs))]
    .map((key) => find('beliefs', key))
    .filter((belief) => belief.system_id);
  if (!beliefs.length || (!retrying && current().will < 1)) {
    modal(
      '向你的信仰祈禱',
      `<p class="muted">${beliefs.length ? '目前意志不足。' : '角色須先取得可查閱的信念，才可以祈禱。'}</p>`,
      'prayer-dialog',
    );
    return;
  }
  let operation =
    retryOperation?.id === id && retryOperation.command.kind === 'pray' ? retryOperation : null;
  let chosen = operation?.command.beliefId ?? null,
    completed = false;
  const d = modal(
    '向你的信仰祈禱',
    `<div class="prayer-introduction"><span class="ritual-star" aria-hidden="true">✺</span><p>選擇你要呼求的信仰</p><small>消耗 1 點意志 · 魅力檢定 DC 9 · 失敗亦消耗</small></div><div class="prayer-row" role="group" aria-label="選擇祈禱信仰">${beliefs.map((b) => `<button type="button" class="belief-choice prayer-card" data-prayer-belief="${esc(b.system_id)}" aria-pressed="false"><span class="prayer-card-crest">${BELIEF_KEYS[b.system_id] ? `<img src="oria/${BELIEF_KEYS[b.system_id]}.png" alt="">` : '<span aria-hidden="true">✺</span>'}</span><strong>${esc(beliefDisplay(b).name)}</strong><span class="belief-choice-title">${esc(beliefDisplay(b).title)}</span><span class="prayer-quote">${esc(b.Quote || '以你的意志，向信仰請求力量。')}</span><span class="prayer-effect"><b>祈禱效果一</b>${esc(b['Belief Effect 1'] || '效果請依 DM 裁定。')}</span>${b['Belief Effect 2'] ? `<span class="prayer-effect"><b>祈禱效果二</b>${esc(b['Belief Effect 2'])}</span>` : ''}<span class="belief-choice-mark">選擇此信仰</span></button>`).join('')}</div><div class="prayer-actions"><span id="prayerStatus" role="status">尚未選擇信仰</span><button id="confirmPrayer" class="ritual-submit" disabled>祈禱 · 消耗 1 意志</button><button id="prayerDone" hidden>完成祈禱</button></div>`,
    'prayer-dialog',
  );
  const cards = [...d.querySelectorAll('[data-prayer-belief]')];
  d.querySelector('.prayer-introduction').insertAdjacentHTML(
    'afterend',
    '<div class="prayer-request"><label><input id="prayerConfirmed" type="checkbox"> DM 已確認可行性與預期效果</label></div>',
  );
  const updateSubmit = () => {
    $('#confirmPrayer').disabled =
      !operation && (chosen === null || !$('#prayerConfirmed').checked);
  };
  $('#prayerConfirmed').onchange = updateSubmit;
  const choose = (card, motion = true) => {
    chosen = card.dataset.prayerBelief;
    for (const tile of cards) {
      const active = tile === card;
      tile.setAttribute('aria-pressed', active);
      tile.querySelector('.belief-choice-mark').textContent = active ? '✓ 已選信仰' : '選擇此信仰';
    }
    $('#prayerStatus').textContent =
      '向' + beliefDisplay(beliefs.find((b) => b.system_id === chosen)).name + '祈禱';
    updateSubmit();
    if (motion) animateBeliefSelection(card, true);
  };
  cards.forEach((card, index) => {
    paintLore(card, beliefKey(card.dataset.prayerBelief));
    card.onclick = () => {
      if (!operation && !completed) choose(card);
    };
    card.onkeydown = (e) => {
      const next =
        e.key === 'ArrowRight'
          ? (index + 1) % cards.length
          : e.key === 'ArrowLeft'
            ? (index + cards.length - 1) % cards.length
            : null;
      if (next !== null) {
        e.preventDefault();
        cards[next].focus();
        cards[next].click();
      }
    };
  });
  if (operation) {
    choose(cards.find((c) => c.dataset.prayerBelief === (chosen || '')) || cards[0], false);
    cards.forEach((c) => (c.disabled = true));
    $('#prayerConfirmed').checked = true;
    d.querySelectorAll('.prayer-request input').forEach((node) => (node.disabled = true));
    $('#confirmPrayer').textContent = '重試未確認的祈禱';
  }
  animateSurface(
    d.querySelector('.prayer-row'),
    [
      { opacity: 0, transform: 'translateY(14px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 500 },
  );
  const prayerSubmit = $('#confirmPrayer');
  $('#confirmPrayer').onclick = async () => {
    if (completed || pending || chosen === null || (!operation && !$('#prayerConfirmed').checked))
      return;
    if (!operation) {
      if (!perm(id).edit || stateFor(id).will < 1) return;
      operation = {
        id,
        before: structuredClone(stateFor(id)),
        operationId: crypto.randomUUID(),
        command: {
          kind: 'pray',
          beliefId: chosen,
          confirmed: true,
        },
      };
      stateFor(id).will--;
    }
    cards.forEach((c) => (c.disabled = true));
    d.querySelectorAll('.prayer-request input').forEach((node) => (node.disabled = true));
    $('#confirmPrayer').disabled = true;
    pending = true;
    saved('儲存中…');
    render();
    const result = await commitResource(
      id,
      operation.before,
      operation.operationId,
      operation.command,
    );
    if (!d.open || !d.contains(prayerSubmit)) return;
    if (!result) {
      if (retryOperation?.operationId === operation.operationId) {
        $('#prayerStatus').textContent = '祈禱紀錄未確認；重試不會重複扣除意志。';
        $('#confirmPrayer').disabled = false;
        $('#confirmPrayer').textContent = '重試未確認的祈禱';
      } else {
        operation = null;
        cards.forEach((c) => (c.disabled = false));
        d.querySelectorAll('.prayer-request input').forEach((node) => (node.disabled = false));
        $('#prayerStatus').textContent = '祈禱未登記，請核對請求及祈禱資格。';
        $('#confirmPrayer').textContent = '祈禱 · 消耗 1 意志';
        updateSubmit();
      }
      return;
    }
    completed = true;
    const belief = beliefs.find((b) => b.system_id === chosen) || beliefs[0],
      card = cards.find((c) => c.dataset.prayerBelief === chosen) || cards[0];
    $('#prayerStatus').textContent = '祈禱已記錄，請進行魅力檢定 DC 9。';
    $('#confirmPrayer').hidden = true;
    $('#prayerDone').hidden = false;
    $('#prayerDone').textContent = '登記檢定';
    $('#prayerDone').onclick = () =>
      openPrayerResult(id, {
        id: operation.operationId,
        beliefId: chosen,
      });
    showDetail(
      '祈禱 · ' + beliefDisplay(belief).name,
      'Prayer',
      [
        belief.Quote,
        belief['Belief Effect 1'],
        belief['Belief Effect 2'],
        '魅力檢定 DC 9；失敗亦消耗意志。',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    if (!result.replayed) {
      animateBeliefSelection(card, true);
    }
    saved();
  };
}

function openPrayerResult(id, prayer) {
  const belief = find('beliefs', prayer.beliefId);
  const d = modal(
    '登記祈禱檢定',
    `<p><strong>${esc(beliefDisplay(belief).name || prayer.beliefId)}</strong></p>
    <p class="muted">魅力檢定 DC 9。請輸入含力竭及其他修正的最終總值。</p>
    <form data-ritual-result><label>檢定總值<input name="total" type="number" min="-1000" max="1000" required></label>
    <button class="ritual-submit">確認結果</button></form><div data-ritual-outcome role="status"></div>`,
    'prayer-dialog',
  );
  const form = d.querySelector('[data-ritual-result]');
  const button = form.querySelector('button');
  const outcome = d.querySelector('[data-ritual-outcome]');
  let retry;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const total = form.elements.total.valueAsNumber;
    if (retry?.total !== total) retry = { total, operationId: crypto.randomUUID() };
    button.disabled = true;
    try {
      const result = await api('/api/characters/' + encodeURIComponent(id) + '/resource', {
        method: 'POST',
        body: {
          operationId: retry.operationId,
          command: { kind: 'prayerResult', prayerId: prayer.id, total },
        },
      });
      if (result.version >= perm(id).version) {
        live.permissions[id].version = result.version;
        state.characters[id] = result.state;
      }
      if (!d.open || !d.contains(form)) return;
      outcome.textContent =
        total >= 9
          ? '祈禱成功 · 效果由 DM 裁定。'
          : '祈禱失敗。已支付的意志照常計入。相同請求須待 DM 確認情境實質改變。';
      form.hidden = true;
      const close = document.createElement('button');
      close.id = 'prayerClose';
      close.textContent = '完成祈禱';
      close.onclick = () => d.close();
      outcome.after(close);
      close.focus();
    } catch (error) {
      if (d.contains(form)) outcome.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}
function wireBeliefWorkflow(panel, id, dm, afterGrant = async () => {}) {
  const root = panel.querySelector('[data-belief-workflow]');
  const status = panel.querySelector('[data-belief-status]');
  const retries = new Map();
  let busy = false;
  function nameFor(id) {
    const belief = find('beliefs', id);
    return beliefDisplay(belief).name || id;
  }
  const proofNames = (spells) =>
    spells.map((spellId) => find('spell', spellId)['Spell Name (Chinese)'] || spellId).join('、');
  async function refresh() {
    try {
      const { options, pending, version } = await api(
        '/api/characters/' + encodeURIComponent(id) + '/beliefs',
      );
      if (!panel.isConnected) return;
      const pendingIds = new Set(pending.map(({ beliefId }) => beliefId));
      root.innerHTML = pending
        .map(({ id, beliefId }) => {
          const proof = options.find((entry) => entry.id === beliefId)?.qualifyingSpells ?? [];
          const approve =
            dm && proof.length >= 2
              ? `<button data-belief-action="approve" data-request-id="${esc(id)}" data-belief-id="${esc(beliefId)}">核准</button>`
              : '';
          const deny = dm
            ? `<button data-belief-action="deny" data-request-id="${esc(id)}" data-belief-id="${esc(beliefId)}">退回</button>`
            : '';
          return `<div class="belief-workflow-row"><span><strong>${esc(nameFor(beliefId))} · 待 DM 審核</strong>
          ${dm ? `<small>${esc(proof.length >= 2 ? proofNames(proof) : '目前資格不足，可退回申請。')}</small>` : ''}</span>${approve}${deny}</div>`;
        })
        .join('');
      if (dm) {
        root.insertAdjacentHTML(
          'beforeend',
          options.length
            ? `<div class="belief-workflow-row"><label>劇情授予 <select aria-label="劇情授予信念">${options.map(({ id, name }) => `<option value="${esc(id)}">${esc(chineseName(name || id))}</option>`).join('')}</select></label><button data-belief-action="grant">授予信念</button></div>`
            : '<p class="muted">目前沒有可授予的新信念。</p>',
        );
      } else {
        const qualified = options.filter(
          ({ id, qualifyingSpells }) => qualifyingSpells.length >= 2 && !pendingIds.has(id),
        );
        root.insertAdjacentHTML(
          'beforeend',
          qualified
            .map(
              ({ id, name, qualifyingSpells }) =>
                `<div class="belief-workflow-row"><span>${esc(chineseName(name || id))}<small>${esc(proofNames(qualifyingSpells))}</small></span><button data-belief-action="request" data-belief-id="${esc(id)}">提出申請</button></div>`,
            )
            .join('') ||
            '<p class="muted">目前沒有符合條件的新信念。永久習得同一信念旗下兩個不同普通法術後可申請。</p>',
        );
      }
      for (const button of root.querySelectorAll('[data-belief-action]')) {
        button.type = 'button';
        button.onclick = async () => {
          if (busy) return;
          const action = button.dataset.beliefAction;
          const beliefId = button.dataset.beliefId ?? root.querySelector('select').value;
          const fields = { action, beliefId, version, requestId: button.dataset.requestId };
          const key = JSON.stringify(fields);
          const operationId = retries.get(key) ?? crypto.randomUUID();
          retries.set(key, operationId);
          busy = true;
          for (const node of root.querySelectorAll('button,select')) node.disabled = true;
          try {
            await api('/api/characters/' + encodeURIComponent(id) + '/beliefs', {
              method: 'POST',
              body: { ...fields, operationId },
            });
            retries.delete(key);
            if (['approve', 'grant'].includes(action)) await afterGrant();
            status.textContent = {
              request: '申請已送出。',
              approve: '信念已核准。',
              deny: '申請已退回。',
              grant: '信念已授予。',
            }[action];
            await refresh();
          } catch (error) {
            status.textContent = error.message;
            if (error.status >= 400 && error.status < 500) retries.delete(key);
          } finally {
            busy = false;
            for (const node of root.querySelectorAll('button,select')) node.disabled = false;
          }
        };
      }
    } catch (error) {
      status.textContent = error.message;
    }
  }
  panel.ontoggle = () => {
    if (panel.open) refresh();
  };
}

function wireSpellLearning(panel, id) {
  const url = '/api/characters/' + encodeURIComponent(id) + '/spell-learning';
  const root = panel.querySelector('[data-learning-options]');
  const status = panel.querySelector('[data-learning-status]');
  let version, retry, saving;
  async function refresh() {
    const result = await api(url);
    if (!panel.isConnected) return;
    version = result.version;
    const choices = (result.options || []).map(
      ({ id, name }) => `<option value="${esc(id)}">${esc(name)}</option>`,
    );
    root.innerHTML =
      (result.grants || [])
        .map(
          ({ id, name, eligible }) =>
            `<div class="belief-workflow-row"><span>${esc(name)}${eligible ? '' : ' · 目前停用'}</span><button type="button" data-revoke-spell="${esc(id)}">撤回許可</button></div>`,
        )
        .join('') +
      (choices.length
        ? `<div class="belief-workflow-row"><label>可授權法術<select aria-label="可授權法術">${choices.join('')}</select></label><button type="button" data-grant-spell>授予習得許可</button></div>`
        : '<p class="muted">目前沒有其他可個別授權的普通法術。</p>');
  }
  panel.ontoggle = async () => {
    if (!panel.open || saving) return;
    try {
      await refresh();
    } catch (error) {
      status.textContent = error.message;
    }
  };
  root.onclick = async (event) => {
    const button = event.target.closest('[data-grant-spell], [data-revoke-spell]');
    if (!button || saving) return;
    const enabled = button.hasAttribute('data-grant-spell');
    const spellId = enabled ? root.querySelector('select').value : button.dataset.revokeSpell;
    const key = JSON.stringify([spellId, enabled, version]);
    if (retry?.key !== key) retry = { key, operationId: crypto.randomUUID() };
    saving = true;
    root.querySelectorAll('button,select').forEach((element) => (element.disabled = true));
    try {
      await api(url, {
        method: 'POST',
        body: { spellId, enabled, version, operationId: retry.operationId },
      });
      retry = null;
      await reloadLive();
      await refresh();
      status.textContent = enabled ? '已授予習得許可。' : '已撤回習得許可。';
    } catch (error) {
      status.textContent = error.message;
      if (error.status >= 400 && error.status < 500) {
        retry = null;
        await refresh().catch(() => {});
      }
    } finally {
      root.querySelectorAll('button,select').forEach((element) => (element.disabled = false));
      saving = false;
    }
  };
}

const dmCampaignViews = new Map();
const dmNameOrder = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });
const dmResourceKeys = ['hp', 'will', 'exhaustion'];
const dmSettingsKeys = [
  'level',
  'capacityAdjustment',
  'extraGrowthPoints',
  'editClass',
  'editSpells',
];

function openAdmin() {
  const campaignId = campaign?.system_id;
  if (!dmCampaignViews.has(campaignId))
    dmCampaignViews.set(campaignId, {
      memberId: selected,
      query: '',
      filter: '',
      order: 'default',
      drafts: new Map(),
      resourceRetries: new Map(),
      restRetries: new Map(),
      activationRetries: new Map(),
    });
  const roster = dmCampaignViews.get(campaignId);
  const { drafts, resourceRetries, restRetries, activationRetries } = roster;
  let busy = false,
    restTarget = null;
  const d = modal(
    'DM · 戰役典章',
    `<details class="dm-campaign"><summary>戰役航路 · ${esc(campaign?.['Campaign Name (Chinese)'] || '目前未啟用戰役')}</summary>${live.campaigns.map((c) => `<div class="row"><span>${esc(c.name)} <small>${c.active ? '啟用中' : '未啟用'}</small></span><button data-activate="${esc(c.id)}">${c.active ? '停用' : '啟用'}</button></div>`).join('')}</details><section class="dm-rest"><div><h3>✧ 戰役休息</h3><p>短休刷新短休次數；長休另回滿生命與意志、清除護盾和傷口並減少 1 層力竭。</p></div><div class="row"><button id="shortRestAll" data-rest-party="short">全隊短休</button><button id="restAll" data-rest-party="long">全隊長休</button></div><div id="restConfirmation" hidden><p id="restPrompt"></p><button id="confirmRest" class="ritual-submit">確認休息</button><button id="cancelRest">取消</button></div></section><div class="dm-roster-tools"><label>搜尋角色<input id="dmMemberSearch" type="search" placeholder="角色、職業或法源道" value="${esc(roster.query)}"></label><label>狀態<select id="dmMemberFilter"><option value="">全部現役角色</option><option value="urgent">有傷口或死亡豁免</option><option value="dead">已死亡</option><option value="draft">有草稿</option></select></label><label>排序<select id="dmMemberOrder"><option value="default">名單順序</option><option value="name">角色名稱</option><option value="level">等級由高至低</option><option value="hp">生命由低至高</option></select></label><div id="dmMemberCount" role="status"></div></div><nav id="dmMemberTabs" class="dm-member-tabs" role="tablist" aria-label="戰役成員"></nav><section id="dmMemberPanel" role="tabpanel"></section>`,
    'dm-dialog',
  );
  const memberPanel = d.querySelector('#dmMemberPanel'),
    message = d.querySelector('#manageMessage');
  const isDialog = () => d.open && d.contains(memberPanel);
  const isCurrent = () => isDialog() && campaignId === campaign?.system_id && live.isDM;
  d.oncancel = (event) => {
    if (busy) event.preventDefault();
  };
  d.querySelector('.ritual-heading').onsubmit = (event) => {
    if (busy) event.preventDefault();
  };
  const statusFor = (id) => {
    const draft = drafts.get(id);
    return Boolean(draft?.touched.size || draft?.settingsTouched.size);
  };
  const rosterCharacters = () => characters.filter((c) => c.Campaign === campaignId);
  const visibleCharacters = () => {
    const query = roster.query.trim().toLocaleLowerCase();
    const rows = rosterCharacters().filter((c) => {
      const id = c.system_id,
        state = stateFor(id);
      const match = [
        c['Character Name'],
        find('class', c.Class)['Class Name (Chinese)'],
        find('school', c.School)['School Name (Chinese)'],
      ].some((value) =>
        String(value ?? '')
          .toLocaleLowerCase()
          .includes(query),
      );
      return (
        match &&
        (!roster.filter ||
          (roster.filter === 'draft'
            ? statusFor(id)
            : roster.filter === 'dead'
              ? isDead(state)
              : !isDead(state) &&
                (state.wounds.length > 0 || (state.hp <= 0 && !deathSaves(state).stable))))
      );
    });
    if (roster.order !== 'default')
      rows.sort(
        (a, b) =>
          (roster.order === 'level'
            ? Number(b.Level) - Number(a.Level)
            : roster.order === 'hp'
              ? stateFor(a.system_id).hp - stateFor(b.system_id).hp
              : 0) ||
          dmNameOrder.compare(a['Character Name'], b['Character Name']) ||
          dmNameOrder.compare(a.system_id, b.system_id),
      );
    return rows;
  };
  function updateRoster() {
    renderTabs();
    renderMember();
  }
  d.querySelector('#dmMemberSearch').oninput = (event) => {
    roster.query = event.target.value;
    updateRoster();
    if (inactivePanel?.open) renderInactive();
  };
  for (const [selector, key] of [
    ['#dmMemberFilter', 'filter'],
    ['#dmMemberOrder', 'order'],
  ]) {
    const control = d.querySelector(selector);
    control.value = roster[key];
    control.onchange = () => {
      roster[key] = control.value;
      updateRoster();
      if (inactivePanel?.open) renderInactive();
    };
  }
  if (live.role === 'dm')
    memberPanel.insertAdjacentHTML(
      'afterend',
      '<details class="dm-member-status" data-inactive-roster><summary>已停用角色</summary><div data-inactive-list></div></details>',
    );
  const inactivePanel = d.querySelector('[data-inactive-roster]');
  const list = d.querySelector('[data-inactive-list]');
  if (inactivePanel)
    inactivePanel.ontoggle = () => {
      if (inactivePanel.open && !busy) refreshInactive();
    };

  let inactiveRows;
  function renderInactive() {
    if (!inactiveRows || !isCurrent()) return;
    const query = roster.query.trim().toLocaleLowerCase();
    const rows = inactiveRows.filter(({ name, id }) =>
      String(name || id)
        .toLocaleLowerCase()
        .includes(query),
    );
    if (roster.order !== 'default')
      rows.sort((a, b) => dmNameOrder.compare(a.name || a.id, b.name || b.id));
    list.innerHTML = rows.length
      ? rows
          .map(
            ({ id, name, version }) =>
              `<div class="row"><span>${esc(name || id)}</span><button type="button" data-reactivate="${esc(id)}" data-version="${esc(version)}">恢復角色</button></div>`,
          )
          .join('')
      : '<p class="muted">沒有符合搜尋的已停用角色。</p>';
    for (const button of list.querySelectorAll('[data-reactivate]'))
      button.onclick = () =>
        changeActivation(button.dataset.reactivate, Number(button.dataset.version), true);
  }
  async function refreshInactive() {
    if (!inactivePanel?.open) return;
    const campaignId = campaign?.system_id;
    list.textContent = '正在讀取已停用角色…';
    try {
      const { inactive, campaignId: current } = await api('/api/admin/character/status');
      if (!isCurrent() || current !== campaignId || current !== campaign?.system_id) return;
      inactiveRows = inactive;
      renderInactive();
    } catch (error) {
      if (isCurrent()) list.textContent = error.message;
    }
  }

  async function changeActivation(id, version, active) {
    if (busy || live.role !== 'dm' || !campaign) return;
    const campaignId = campaign.system_id;
    const key = JSON.stringify([campaignId, id, version, active]);
    const operationId = activationRetries.get(key) ?? crypto.randomUUID();
    activationRetries.set(key, operationId);
    busy = true;
    d.querySelectorAll(
      '[data-reactivate],[data-adminsave],[data-resource-save],[data-deactivate]',
    ).forEach((button) => (button.disabled = true));
    renderTabs();
    try {
      await api('/api/admin/character/status', {
        method: 'PATCH',
        body: { campaignId, id, version, active, operationId },
      });
      await reloadLive();
      activationRetries.delete(key);
      resourceRetries.delete(id);
      if (!isCurrent()) return;
      roster.memberId = active ? id : rosterCharacters()[0]?.system_id;
      message.textContent = active
        ? '角色已恢復，並重新加入現役名單。'
        : '角色已停用，角色資料仍保留。';
      inactivePanel.open = true;
    } catch (error) {
      if (isCurrent()) message.textContent = error.message;
      if (error.status >= 400 && error.status < 500) activationRetries.delete(key);
    } finally {
      busy = false;
      renderTabs();
      renderMember();
      if (isCurrent()) await refreshInactive();
    }
  }
  function draftFor(c) {
    const id = c.system_id;
    const { hp, will, exhaustion = 0 } = stateFor(id);
    const { version, classUnlocked, spellsUnlocked } = perm(id);
    if (!drafts.has(id)) drafts.set(id, { touched: new Set(), settingsTouched: new Set() });
    const draft = drafts.get(id);
    if (!draft.touched.size)
      Object.assign(draft, { hp, will, exhaustion, resourceVersion: version });
    if (!draft.settingsTouched.size)
      Object.assign(draft, {
        level: Number(c.Level),
        capacityAdjustment: spellCapacity(c).adjustment,
        extraGrowthPoints: c._extraGrowthPoints ?? 0,
        editClass: !!classUnlocked,
        editSpells: !!spellsUnlocked,
        settingsVersion: version,
      });
    return draft;
  }
  function renderTabs() {
    if (!isCurrent()) return;
    const rows = visibleCharacters();
    const selectedVisible = rows.some((c) => c.system_id === roster.memberId);
    if (!selectedVisible && rows.length) roster.memberId = rows[0].system_id;
    $('#dmMemberCount').textContent = `${rows.length} / ${rosterCharacters().length} 位角色`;
    const search = $('#dmMemberSearch');
    for (const control of [search, $('#dmMemberFilter'), $('#dmMemberOrder')])
      control.disabled = busy;
    const tabList = $('#dmMemberTabs');
    const scroll = tabList.scrollLeft;
    tabList.innerHTML = rows
      .map(
        (c) =>
          `<button role="tab" id="dm-tab-${esc(c.system_id)}" aria-controls="dmMemberPanel" aria-selected="${c.system_id === roster.memberId}" tabindex="${c.system_id === roster.memberId ? 0 : -1}" data-dm-member="${esc(c.system_id)}">${esc(c['Character Name'])}<small>生命 ${stateFor(c.system_id).hp} · 意志 ${stateFor(c.system_id).will}<span data-dm-tab-draft ${statusFor(c.system_id) ? '' : 'hidden'}> · 有草稿</span></small></button>`,
      )
      .join('');
    tabList.scrollLeft = scroll;
    const tabs = [...d.querySelectorAll('[data-dm-member]')];
    tabs.forEach((b, i) => {
      b.disabled = busy;
      b.onclick = () => {
        roster.memberId = b.dataset.dmMember;
        renderTabs();
        renderMember();
        d.querySelector(`[data-dm-member="${CSS.escape(roster.memberId)}"]`)?.focus();
      };
      b.onkeydown = (e) => {
        const index =
          e.key === 'ArrowRight'
            ? (i + 1) % tabs.length
            : e.key === 'ArrowLeft'
              ? (i + tabs.length - 1) % tabs.length
              : e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? tabs.length - 1
                  : null;
        if (index !== null) {
          e.preventDefault();
          tabs[index].click();
          d.querySelectorAll('[data-dm-member]')[index].focus();
        }
      };
    });
  }
  function renderMember() {
    if (!isCurrent()) return;
    const c = visibleCharacters().find((c) => c.system_id === roster.memberId),
      panel = $('#dmMemberPanel');
    if (!c) {
      panel.removeAttribute('aria-labelledby');
      panel.innerHTML = '<p class="empty">沒有符合篩選條件的現役角色。</p>';
      return;
    }
    const id = c.system_id,
      draft = draftFor(c),
      dead = isDead(stateFor(id)),
      hpMax = Number(c['Max Health']),
      willMax = Number(c['Max Willpower']),
      validCaps =
        Number.isSafeInteger(hpMax) && hpMax >= 0 && Number.isSafeInteger(willMax) && willMax >= 0;
    panel.setAttribute('aria-labelledby', 'dm-tab-' + id);
    const slider = (key, label, max, min = 0) =>
      `<label class="dm-slider dm-${key}"><span>${label}<output id="dm-${key}-value">${draft[key]} / ${max}</output></span><input aria-label="${label}" data-resource-${key}="${esc(id)}" type="range" min="${min}" max="${max}" step="1" value="${Math.max(min, Math.min(max, draft[key]))}"><small>${draft[key] > max ? '目前超過上限；手動調整時以上限為準。' : ''}</small><button type="button" data-fill-resource="${key}">回滿${label}</button></label>`;
    const capacityNote = () => {
      const { base, classBonus, adjustment, total } = spellCapacity(
        { ...c, _spellCapacityAdjustment: draft.capacityAdjustment },
        draft.level,
      );
      const learned = ids(c.Spells).length;
      const breakdown = `基礎 ${base} · 職業 +${classBonus}`;
      if (adjustment === null) {
        const difference = total === null ? '' : ` · 候選差額 ${signed(total - base - classBonus)}`;
        return `舊容量 ${total ?? '缺記錄'} 待確認 · ${breakdown}${difference}`;
      }
      return `${breakdown} · DM +${adjustment} · 已學 ${learned} / ${total}${learned > total ? ' · 超量，保留已學' : ''}`;
    };
    panel.innerHTML = `<div class="dm-member-heading"><h3>${esc(c['Character Name'])}</h3><span>${esc(find('class', c.Class)['Class Name (Chinese)'])} · ${esc(find('school', c.School)['School Name (Chinese)'])}</span><small>臨時生命 ${stateFor(id).temp} · 待結算傷口 ${stateFor(id).wounds.length}${dead ? ' · 已死亡' : ''}</small></div><div class="dm-editor-grid"><div class="dm-resources-pane"><div class="dm-resource-grid">${slider('hp', '生命', validCaps ? hpMax : 0, Math.min(-Math.max(1, hpMax || 0), draft.hp))}${slider('will', '意志', validCaps ? willMax : 0)}</div><label>力竭層數<input data-exhaustion type="number" min="0" max="6" step="1" value="${esc(draft.exhaustion)}"></label><p class="muted">第 6 層會立即死亡。</p><button id="dmSaveResources" data-resource-save="${esc(id)}" class="ritual-submit">儲存資源</button><div class="row"><button data-rest-member="short">此角色短休</button><button data-rest-member="long">此角色長休</button></div></div><section class="dm-settings"><h3>角色成長與許可</h3><label class="dm-slider"><span>等級<output id="dmLevelValue">${draft.level} · ${growthBudget(draft.level, draft.extraGrowthPoints)} 成長點</output></span><input type="range" min="1" max="8" step="1" aria-label="等級" data-level="${esc(id)}" value="${draft.level}"></label><p class="muted">更改等級後由玩家分配成長點；不直接改寫六項屬性。</p><label>額外屬性點<input data-extra-growth type="number" min="0" step="1" value="${esc(draft.extraGrowthPoints)}"></label><label>DM 額外法術容量<input data-capacity-adjustment type="number" min="0" max="100" step="1" placeholder="待確認" value="${esc(draft.capacityAdjustment ?? '')}"></label><small id="dmCapacity" aria-live="polite">${esc(capacityNote())}</small><label class="dm-permission"><input data-editclass="${esc(id)}" type="checkbox" ${draft.editClass ? 'checked' : ''}> 開放一次職業／法源道修改</label><label class="dm-permission"><input data-editspells="${esc(id)}" type="checkbox" ${draft.editSpells ? 'checked' : ''}> 開放一次重選法術</label><button id="dmSaveSettings" class="ritual-submit" data-adminsave="${esc(id)}">儲存角色設定</button></section></div>`;
    const version = perm(id).version;
    const draftGroups = [
      {
        scope: 'resource',
        touched: draft.touched,
        baseline: draft.resourceVersion,
        save: '#dmSaveResources',
      },
      {
        scope: 'settings',
        touched: draft.settingsTouched,
        baseline: draft.settingsVersion,
        save: '#dmSaveSettings',
      },
    ];
    const resourceStale = draft.touched.size > 0 && draft.resourceVersion !== version;
    const settingsStale = draft.settingsTouched.size > 0 && draft.settingsVersion !== version;
    for (const group of draftGroups) {
      $(group.save).insertAdjacentHTML(
        'afterend',
        `<div class="dm-draft-line"><span data-dm-draft-status="${group.scope}" role="status"></span><button type="button" data-dm-discard="${group.scope}" hidden>放棄草稿</button></div>`,
      );
      panel.querySelector(`[data-dm-discard="${group.scope}"]`).onclick = () => {
        if (!confirm('放棄這一區的草稿？')) return;
        group.touched.clear();
        if (group.scope === 'resource') resourceRetries.delete(id);
        updateRoster();
        (
          $('#dmMemberPanel').querySelector(group.save + ':enabled') ?? $('#dmMemberSearch')
        ).focus();
      };
    }
    function updateDraftStatus() {
      for (const group of draftGroups) {
        const dirty = group.touched.size > 0;
        const status = panel.querySelector(`[data-dm-draft-status="${group.scope}"]`);
        const text = !dirty
          ? ''
          : group.baseline !== version
            ? '伺服器已有新版本。草稿已保留，放棄草稿後可讀取最新數值。'
            : '尚未儲存 · 草稿保留於此分頁';
        if (status.textContent !== text) status.textContent = text;
        panel.querySelector(`[data-dm-discard="${group.scope}"]`).hidden = !dirty;
      }
      d.querySelector(`[data-dm-member="${CSS.escape(id)}"] [data-dm-tab-draft]`).hidden =
        !statusFor(id);
    }
    if (live.role === 'dm')
      panel.insertAdjacentHTML(
        'beforeend',
        '<details class="dm-member-status"><summary>角色行政狀態</summary><p class="muted">停用後會移出日常角色、全隊休息和新戰鬥名單。可在「已停用角色」恢復。</p><button type="button" data-deactivate>確認停用角色</button></details>',
      );
    const editable = live.role === 'dm' && !busy;
    const deactivate = panel.querySelector('[data-deactivate]');
    if (deactivate) deactivate.onclick = () => changeActivation(id, perm(id).version, false);
    panel.querySelectorAll('input,button').forEach((n) => (n.disabled = !editable));
    if (editable) {
      panel.insertAdjacentHTML(
        'beforeend',
        '<details class="dm-member-status" data-dm-beliefs><summary>信念申請與劇情授予</summary><div data-belief-workflow></div><p role="status" data-belief-status></p></details>',
      );
      wireBeliefWorkflow(panel.querySelector('[data-dm-beliefs]'), id, true, reloadLive);
      panel.insertAdjacentHTML(
        'beforeend',
        '<details class="dm-member-status" data-spell-learning><summary>普通法術習得許可</summary><p class="muted">授予後，玩家可在 DM 開放的重選流程中學習，並使用正常習得欄位。</p><div data-learning-options></div><p role="status" data-learning-status></p></details>',
      );
      wireSpellLearning(panel.querySelector('[data-spell-learning]'), id);
    }
    const updateResourceButton = () => {
      const touchesVitals = ['hp', 'will'].some((key) => draft.touched.has(key));
      $('#dmSaveResources').disabled =
        !editable ||
        resourceStale ||
        (touchesVitals && !validCaps) ||
        (draft.touched.has('hp') && (dead || draft.hp > hpMax)) ||
        (draft.touched.has('will') && draft.will > willMax) ||
        !Number.isSafeInteger(draft.exhaustion) ||
        draft.exhaustion < 0 ||
        draft.exhaustion > 6 ||
        draft.touched.size === 0;
      updateDraftStatus();
    };
    for (const key of ['hp', 'will']) {
      const input = panel.querySelector(`[data-resource-${key}]`),
        max = key === 'hp' ? hpMax : willMax;
      input.oninput = () => {
        draft[key] = Number(input.value);
        draft.touched.add(key);
        $('#dm-' + key + '-value').textContent = draft[key] + ' / ' + max;
        resourceRetries.delete(id);
        updateResourceButton();
      };
      panel.querySelector(`[data-fill-resource="${key}"]`).onclick = () => {
        draft[key] = max;
        draft.touched.add(key);
        input.value = max;
        $('#dm-' + key + '-value').textContent = max + ' / ' + max;
        resourceRetries.delete(id);
        updateResourceButton();
      };
    }
    const exhaustion = panel.querySelector('[data-exhaustion]');
    exhaustion.oninput = () => {
      draft.exhaustion = exhaustion.valueAsNumber;
      draft.touched.add('exhaustion');
      resourceRetries.delete(id);
      updateResourceButton();
    };
    for (const button of panel.querySelectorAll('[data-rest-member]')) {
      button.disabled = !editable || dead;
      button.onclick = () => selectRest(button.dataset.restMember, id, c['Character Name']);
    }
    if (dead) {
      panel.querySelector('[data-resource-hp]').disabled = true;
      panel.querySelector('[data-fill-resource="hp"]').disabled = true;
    }
    updateResourceButton();
    const updateGrowthAndCapacity = () => {
      $('#dmLevelValue').textContent =
        draft.level + ' · ' + growthBudget(draft.level, draft.extraGrowthPoints) + ' 成長點';
      $('#dmCapacity').textContent = capacityNote();
      $('#dmSaveSettings').disabled =
        !editable ||
        settingsStale ||
        !draft.settingsTouched.size ||
        !Number.isSafeInteger(draft.extraGrowthPoints) ||
        draft.extraGrowthPoints < 0 ||
        (draft.capacityAdjustment !== null &&
          (!Number.isSafeInteger(draft.capacityAdjustment) ||
            draft.capacityAdjustment < 0 ||
            draft.capacityAdjustment > 100));
      updateDraftStatus();
    };
    const settingsInputs = [
      ['[data-level]', 'level', Number(c.Level)],
      ['[data-extra-growth]', 'extraGrowthPoints', c._extraGrowthPoints ?? 0],
      ['[data-capacity-adjustment]', 'capacityAdjustment', spellCapacity(c).adjustment],
      ['[data-editclass]', 'editClass', !!perm(id).classUnlocked],
      ['[data-editspells]', 'editSpells', !!perm(id).spellsUnlocked],
    ];
    for (const [selector, key, originalValue] of settingsInputs) {
      const input = panel.querySelector(selector);
      input.oninput = () => {
        draft[key] =
          input.type === 'checkbox'
            ? input.checked
            : key === 'capacityAdjustment' && input.value === ''
              ? originalValue
              : input.valueAsNumber;
        if (!settingsStale && draft[key] === originalValue) draft.settingsTouched.delete(key);
        else draft.settingsTouched.add(key);
        updateGrowthAndCapacity();
      };
    }
    updateGrowthAndCapacity();
    $('#dmSaveResources').onclick = async () => {
      const command = {
        kind: 'adjust',
        ...Object.fromEntries(
          dmResourceKeys.filter((k) => draft.touched.has(k)).map((k) => [k, draft[k]]),
        ),
      };
      let operation = resourceRetries.get(id);
      if (!operation || JSON.stringify(operation.command) !== JSON.stringify(command)) {
        operation = { operationId: crypto.randomUUID(), command, version: draft.resourceVersion };
        resourceRetries.set(id, operation);
      }
      busy = true;
      renderTabs();
      renderMember();
      try {
        const result = await api(`/api/characters/${id}/resource`, {
          method: 'POST',
          body: operation,
        });
        state.characters[id] = result.state;
        live.permissions[id].version = result.version;
        resourceRetries.delete(id);
        draft.hp = result.state.hp;
        draft.will = result.state.will;
        draft.exhaustion = result.state.exhaustion ?? 0;
        draft.touched.clear();
        if (draft.settingsVersion === operation.version && result.version === operation.version + 1)
          draft.settingsVersion = result.version;
        undo = null;
        render();
        saved();
        message.textContent = '角色資源已儲存';
      } catch (e) {
        if (e.status === 409) await reloadLive().catch(() => {});
        message.textContent = e.message;
      } finally {
        busy = false;
        renderTabs();
        renderMember();
      }
    };
    $('#dmSaveSettings').onclick = async () => {
      const body = {
        id,
        version: draft.settingsVersion,
        ...Object.fromEntries(
          dmSettingsKeys
            .filter((key) => draft.settingsTouched.has(key))
            .map((key) => [key, draft[key]]),
        ),
      };
      busy = true;
      updateRoster();
      try {
        await api('/api/admin/character', { method: 'PATCH', body });
        draft.settingsTouched.clear();
        try {
          await reloadLive();
          if (draft.resourceVersion === body.version && perm(id).version === body.version + 1)
            draft.resourceVersion = perm(id).version;
          message.textContent = '角色設定已儲存。';
        } catch {
          message.textContent = '角色設定已儲存，請重新載入角色資料。';
        }
      } catch (e) {
        if (e.status === 409) await reloadLive().catch(() => {});
        message.textContent = e.message;
      } finally {
        busy = false;
        updateRoster();
      }
    };
    animateSurface(
      panel,
      [
        { opacity: 0.5, transform: 'translateY(6px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 220 },
    );
  }
  d.querySelectorAll('[data-activate]').forEach(
    (button) =>
      (button.onclick = async () => {
        if (busy) return;
        const camp = live.campaigns.find((c) => c.id === button.dataset.activate);
        button.disabled = true;
        try {
          await api('/api/admin/campaign', {
            method: 'POST',
            body: { id: camp.id, active: !camp.active },
          });
          await reloadLive();
          if (isDialog()) {
            d.close();
            openAdmin();
          }
        } catch (e) {
          message.textContent = e.message;
          button.disabled = false;
        }
      }),
  );
  const partyRestButtons = [...d.querySelectorAll('[data-rest-party]')];
  const confirmRest = d.querySelector('#confirmRest'),
    cancelRest = d.querySelector('#cancelRest'),
    restConfirmation = d.querySelector('#restConfirmation');
  function selectRest(duration, id, name = '全隊') {
    if (!isCurrent() || busy || !campaign || live.role !== 'dm') return;
    const label = duration === 'short' ? '短休' : '長休';
    restTarget = { id, duration, label, campaignId: campaign.system_id };
    d.querySelector('#restPrompt').textContent = `確認讓${name}完成${label}？`;
    confirmRest.textContent = `確認${label}`;
    restConfirmation.hidden = false;
    confirmRest.focus();
  }
  for (const button of partyRestButtons) {
    button.disabled = !campaign || live.role !== 'dm';
    button.onclick = () => selectRest(button.dataset.restParty);
  }
  cancelRest.onclick = () => {
    restTarget = null;
    restConfirmation.hidden = true;
  };
  confirmRest.onclick = async () => {
    if (busy || !restTarget) return;
    const { id, duration, label, campaignId } = restTarget;
    const key = JSON.stringify([campaignId, id, duration]);
    const operationId = restRetries.get(key) ?? crypto.randomUUID();
    restRetries.set(key, operationId);
    busy = true;
    confirmRest.disabled = cancelRest.disabled = true;
    for (const button of partyRestButtons) button.disabled = true;
    renderTabs();
    renderMember();
    try {
      const result = await api(id ? `/api/characters/${id}/resource` : '/api/admin/rest', {
        method: 'POST',
        body: id
          ? { operationId, command: { kind: 'rest', duration } }
          : { campaignId, operationId, duration },
      });
      await reloadLive();
      undo = null;
      restRetries.delete(key);
      restTarget = null;
      if (isCurrent()) restConfirmation.hidden = true;
      const skipped = id ? Number(isDead(result.state)) : result.skippedDead;
      message.textContent =
        id && skipped
          ? '角色已死亡，休息未改變資源。'
          : `${id ? '角色' : '全隊'}${label}已結算。${skipped ? `略過 ${skipped} 名已死亡角色。` : ''}`;
    } catch (e) {
      message.textContent = e.message + `；可重試同一次${label}。`;
    } finally {
      busy = false;
      if (isCurrent()) {
        confirmRest.disabled = cancelRest.disabled = false;
        for (const button of partyRestButtons) button.disabled = !campaign || live.role !== 'dm';
      }
      renderTabs();
      renderMember();
    }
  };
  renderTabs();
  renderMember();
}

let spellPreviewHideTimer;
function hideSpellPreview() {
  clearTimeout(spellPreviewHideTimer);
  const preview = $('#spellPreview');
  if (preview?.matches(':popover-open')) preview.hidePopover();
}
function wireSpellPreview(root) {
  const dialog = root.closest('dialog');
  if (!dialog) return;
  let preview = dialog.querySelector('#spellPreview');
  if (!preview) {
    preview = document.createElement('aside');
    preview.id = 'spellPreview';
    preview.setAttribute('popover', 'manual');
    preview.setAttribute('role', 'tooltip');
    dialog.append(preview);
    dialog.onclose = hideSpellPreview;
    dialog.onkeydown = (e) => {
      if (e.key === 'Escape' && preview.matches(':popover-open')) {
        e.preventDefault();
        hideSpellPreview();
      }
    };
  }
  const hide = () => {
    spellPreviewHideTimer = setTimeout(hideSpellPreview, 100);
  };
  const show = (button) => {
    clearTimeout(spellPreviewHideTimer);
    const spell = find('spell', button.dataset.pick),
      school = find('school', spell.School),
      cl = find('class', school.Class);
    preview.innerHTML = `<h3>${esc(spell['Spell Name (Chinese)'])}</h3><p class="muted">${esc(cl['Class Name (Chinese)'])} · ${esc(school['School Name (Chinese)'])}</p><div class="prose">${esc([spellTiming(spell), spell.Target].filter(Boolean).join('\n'))}</div><div class="prose">${esc(spell['Spell Desc'] || '尚未填寫法術描述')}</div>`;
    paintLore(preview, schoolKey(spell.School));
    if (!preview.matches(':popover-open')) preview.showPopover();
    preview.style.maxHeight = '';
    const anchor = button.getBoundingClientRect(),
      rect = preview.getBoundingClientRect(),
      left = anchor.left - rect.width - 14,
      right = anchor.right + 14;
    if (left >= 12 || right + rect.width <= innerWidth - 12) {
      preview.style.left = (left >= 12 ? left : right) + 'px';
      preview.style.top = Math.max(12, Math.min(innerHeight - rect.height - 12, anchor.top)) + 'px';
      return;
    }
    const above = anchor.top - 26,
      below = innerHeight - anchor.bottom - 26;
    const height = Math.min(rect.height, Math.max(above, below));
    if (height < 72) {
      preview.hidePopover();
      return;
    }
    preview.style.maxHeight = height + 'px';
    preview.style.left = Math.max(12, Math.min(innerWidth - rect.width - 12, anchor.left)) + 'px';
    preview.style.top = (below >= above ? anchor.bottom + 14 : anchor.top - height - 14) + 'px';
  };
  preview.onpointerenter = () => clearTimeout(spellPreviewHideTimer);
  preview.onpointerleave = hide;
  root.querySelectorAll('[data-pick]').forEach((button) => {
    button.setAttribute('aria-describedby', 'spellPreview');
    button.onpointerenter = () => show(button);
    button.onfocus = () => show(button);
    button.onpointerleave = hide;
    button.onblur = hide;
  });
}
function openLoadout() {
  if (!perm().edit) return;
  const id = selected,
    version = perm().version,
    character = find('character', id),
    counts = new Map();
  for (const weapon of ids(character.Weapons)) counts.set(weapon, (counts.get(weapon) || 0) + 1);
  const isAvailable = (value) => ![false, 0, 'FALSE', 'false'].includes(value);
  const weapons = data.weapon.filter((w) => counts.has(w.system_id) || isAvailable(w.Available));
  for (const weapon of counts.keys())
    if (!weapons.some((w) => w.system_id === weapon))
      weapons.push({
        system_id: weapon,
        'Weapon Name': weapon,
        'Weapon Type': '既有裝備',
        Available: false,
      });
  const selectedBeliefs = new Set(ids(character.Beliefs)),
    beliefs = data.beliefs.filter((b) => selectedBeliefs.has(b.system_id));
  for (const belief of selectedBeliefs)
    if (showHeldBelief(belief) && !beliefs.some((b) => b.system_id === belief))
      beliefs.push({ system_id: belief, Name: belief });
  const d = modal(
    '行裝與誓約',
    `<section class="weapon-picker"><div class="picker-heading"><h3>⚔ 兵器契藏</h3><span id="weaponTotal" class="tag" aria-live="polite"></span></div><p class="muted">按分類挑選武器加入行裝；同款可攜帶多把，在右欄調整數量。</p><div id="weaponTypes" class="weapon-type-tabs" role="tablist" aria-label="武器分類"></div><div class="spell-ledger weapon-ledger"><section id="weaponCandidates" role="tabpanel"><h4>可選兵器</h4><div class="spell-choices"></div></section><section><h4>攜帶行裝</h4><div id="carriedWeapons" class="spell-choices"></div></section></div></section><section class="belief-picker"><div class="picker-heading"><h3>✺ 諸神與誓約</h3><span id="beliefTotal" class="tag" aria-live="polite"></span></div><p class="muted">點選已有信念可放棄或取消本次調整，按儲存才會套用。</p><div id="chosenBeliefs" class="chosen-beliefs" aria-live="polite"></div><div class="belief-choice-grid">${beliefs
      .map((b) => {
        const key = BELIEF_KEYS[b.system_id];
        return `<button type="button" class="belief-choice" data-loadout-belief="${esc(b.system_id)}" aria-pressed="${selectedBeliefs.has(b.system_id)}">${key ? `<img class="belief-choice-portrait" src="oria/${esc(key)}.png" alt="" loading="lazy">` : ''}<span class="belief-choice-sigil" aria-hidden="true">✺</span><strong>${esc(beliefDisplay(b).name)}</strong><span class="belief-choice-title">${esc(beliefDisplay(b).title)}</span><span class="belief-choice-mark">${selectedBeliefs.has(b.system_id) ? '✓ 已選信仰' : '＋ 選擇信仰'}</span></button>`;
      })
      .join(
        '',
      )}</div><div id="beliefReading" class="belief-reading prose" aria-live="polite"></div></section><button id="saveLoadout" class="ritual-submit">✦ 儲存行裝與誓約</button>`,
  );
  const groups = [
    ...weaponGroups,
    ...(weapons.some((w) => weaponKind(w)[1] === 'other') ? [['其他', 'other', '◇']] : []),
  ];
  let activeType =
    groups.find(([, key]) => weapons.some((w) => weaponKind(w)[1] === key))?.[1] || 'main';
  const total = () => {
    $('#weaponTotal').textContent = `攜帶 ${[...counts.values()].reduce((n, v) => n + v, 0)} 件`;
  };
  const carried = () => {
    $('#carriedWeapons').innerHTML =
      weapons
        .filter((w) => counts.has(w.system_id))
        .map(
          (w) =>
            `<div class="carried-weapon weapon-${weaponKind(w)[1]}"><span class="weapon-glyph" aria-hidden="true">${weaponKind(w)[2]}</span><div><strong>${esc(w['Weapon Name'])}</strong><small>${esc(weaponKind(w)[0])}</small></div><label>數量<input type="number" min="0" max="1000" step="1" data-weapon-quantity="${esc(w.system_id)}" aria-label="${esc(w['Weapon Name'])}數量" value="${counts.get(w.system_id)}"></label><button type="button" data-remove-weapon="${esc(w.system_id)}" aria-label="移除${esc(w['Weapon Name'])}">✕</button></div>`,
        )
        .join('') || '<p class="empty">行裝尚無武器<br><small>由左欄加入兵器</small></p>';
    d.querySelectorAll('[data-weapon-quantity]').forEach((n) => {
      n.oninput = () => {
        const value = Number(n.value);
        if (!n.value.trim() || !Number.isSafeInteger(value) || value < 0 || value > 1000) {
          n.setAttribute('aria-invalid', 'true');
          return;
        }
        n.removeAttribute('aria-invalid');
        counts.set(n.dataset.weaponQuantity, value);
        total();
      };
      n.onchange = () => {
        if (n.value === '0') {
          counts.delete(n.dataset.weaponQuantity);
          carried();
          candidates();
        }
      };
    });
    d.querySelectorAll('[data-remove-weapon]').forEach(
      (b) =>
        (b.onclick = () => {
          counts.delete(b.dataset.removeWeapon);
          carried();
          candidates();
        }),
    );
    total();
  };
  const candidates = () => {
    const focused = document.activeElement?.dataset.addWeapon;
    $('#weaponCandidates').setAttribute('aria-labelledby', 'weapon-tab-' + activeType);
    $('#weaponCandidates .spell-choices').innerHTML =
      weapons
        .filter((w) => weaponKind(w)[1] === activeType)
        .map(
          (w) =>
            `<button type="button" class="weapon-choice weapon-${activeType}" data-add-weapon="${esc(w.system_id)}"><span class="weapon-glyph" aria-hidden="true">${weaponKind(w)[2]}</span><strong>${esc(w['Weapon Name'])}</strong><small>${counts.get(w.system_id) ? '再加一把 ＋' : '加入行裝 ＋'}</small><span>${esc([w.Damage, w.Effect].filter(Boolean).join(' · ') || '依武器說明使用')}</span></button>`,
        )
        .join('') || '<p class="empty">此分類目前沒有可選兵器。</p>';
    d.querySelectorAll('[data-add-weapon]').forEach(
      (b) =>
        (b.onclick = () => {
          const weapon = b.dataset.addWeapon,
            amount = counts.get(weapon) || 0,
            entry = weapons.find((w) => w.system_id === weapon),
            original = ids(character.Weapons).filter((w) => w === weapon).length;
          if (!isAvailable(entry.Available) && amount >= original) {
            $('#manageMessage').textContent = '此既有武器已停用，可保留、減少或移除。';
            return;
          }
          if ([...counts.values()].reduce((n, v) => n + v, 0) >= 1000) {
            $('#manageMessage').textContent = '武器總數最多 1000';
            return;
          }
          counts.set(weapon, amount + 1);
          carried();
          candidates();
        }),
    );
    d.querySelectorAll('[data-weapon-type]').forEach((b) => {
      const active = b.dataset.weaponType === activeType;
      b.setAttribute('aria-selected', active);
      b.tabIndex = active ? 0 : -1;
    });
    if (focused)
      [...d.querySelectorAll('[data-add-weapon]')]
        .find((b) => b.dataset.addWeapon === focused)
        ?.focus({ preventScroll: true });
  };
  $('#weaponTypes').innerHTML = groups
    .map(
      ([label, key, glyph]) =>
        `<button type="button" role="tab" id="weapon-tab-${key}" aria-controls="weaponCandidates" data-weapon-type="${key}">${glyph} ${label}</button>`,
    )
    .join('');
  const tabs = [...d.querySelectorAll('[data-weapon-type]')];
  tabs.forEach((b, i) => {
    b.onclick = () => {
      activeType = b.dataset.weaponType;
      candidates();
    };
    b.onkeydown = (e) => {
      const next =
        e.key === 'ArrowRight'
          ? (i + 1) % tabs.length
          : e.key === 'ArrowLeft'
            ? (i + tabs.length - 1) % tabs.length
            : e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? tabs.length - 1
                : null;
      if (next !== null) {
        e.preventDefault();
        tabs[next].click();
        tabs[next].focus();
      }
    };
  });
  const beliefSummary = () => {
    const held = beliefs.filter((belief) => selectedBeliefs.has(belief.system_id));
    $('#beliefTotal').textContent = `已締結 ${held.length} 個誓約`;
    $('#chosenBeliefs').innerHTML =
      held
        .map(
          (b) =>
            `<span class="chosen-belief" data-chosen-belief="${esc(b.system_id)}">✦ ${esc(beliefDisplay(b).name)}</span>`,
        )
        .join('') || '<span class="muted">尚未締結信仰</span>';
    d.querySelectorAll('[data-chosen-belief]').forEach((n) =>
      paintLore(n, beliefKey(n.dataset.chosenBelief)),
    );
  };
  d.querySelectorAll('[data-loadout-belief]').forEach((b) => {
    const belief = beliefs.find((row) => row.system_id === b.dataset.loadoutBelief);
    paintLore(b, beliefKey(belief.system_id));
    b.disabled = !perm(id).owner;
    b.onclick = () => {
      if (selectedBeliefs.has(belief.system_id)) selectedBeliefs.delete(belief.system_id);
      else selectedBeliefs.add(belief.system_id);
      b.setAttribute('aria-pressed', selectedBeliefs.has(belief.system_id));
      b.querySelector('.belief-choice-mark').textContent = selectedBeliefs.has(belief.system_id)
        ? '✓ 已選信仰'
        : '＋ 選擇信仰';
      $('#beliefReading').textContent = [
        beliefDisplay(belief).name,
        belief.Desc,
        belief['Belief Effect 1'],
        belief['Belief Effect 2'],
      ]
        .filter(Boolean)
        .join('\n\n');
      paintLore($('#beliefReading'), beliefKey(belief.system_id));
      beliefSummary();
      const chip = [...d.querySelectorAll('[data-chosen-belief]')].find(
        (n) => n.dataset.chosenBelief === belief.system_id,
      );
      animateBeliefSelection(b, selectedBeliefs.has(belief.system_id), chip);
    };
  });
  carried();
  candidates();
  beliefSummary();
  if (perm(id).owner) {
    d.querySelector('.belief-picker').insertAdjacentHTML(
      'beforeend',
      '<details class="dm-member-status" data-player-beliefs><summary>申請新信念</summary><div data-belief-workflow></div><p role="status" data-belief-status></p></details>',
    );
    wireBeliefWorkflow(d.querySelector('[data-player-beliefs]'), id, false);
  }
  animateSurface(
    d.querySelector('.belief-choice-grid'),
    [
      { opacity: 0.4, transform: 'translateY(10px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 400 },
  );
  const button = $('#saveLoadout');
  button.onclick = async () => {
    const inputs = [...d.querySelectorAll('[data-weapon-quantity]')];
    if (inputs.some((n) => !n.value.trim() || n.getAttribute('aria-invalid') === 'true')) {
      $('#manageMessage').textContent = '請填寫有效的武器數量；0 代表移除';
      return;
    }
    const quantities = [...counts]
      .filter(([, quantity]) => quantity > 0)
      .map(([id, quantity]) => ({ id, quantity }));
    if (quantities.reduce((n, w) => n + w.quantity, 0) > 1000) {
      $('#manageMessage').textContent = '武器總數最多 1000';
      return;
    }
    button.disabled = true;
    try {
      await api(`/api/characters/${id}/loadout`, {
        method: 'PATCH',
        body: { version, weapons: quantities, beliefs: [...selectedBeliefs] },
      });
      undo = null;
      await reloadLive();
      d.close();
      saved();
      toast('武器與信仰已更新');
    } catch (e) {
      $('#manageMessage').textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
}
