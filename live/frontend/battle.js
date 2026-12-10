import { api } from './api.js';
import { createBattleHistory } from './battle-history.js';
import { createBattleAnalysis } from './battle-analysis.js';
import { isDead } from './rules.mjs';

const phaseNames = {
  initiative: '先攻核對',
  allies: '己方階段',
  enemies: '敵方階段',
  settlement: '戰後緊急結算',
};

export function createBattleView({ esc, characters, styleMember, stateFor, reloadCharacterState }) {
  let root, snapshot, timer, inFlight, sending, notice, retry;
  let history, analysis, historyCampaign;
  let prayerFocus;

  function prayerControls(view, member) {
    if (!view.canManage && !member.owner) return '';
    const { prayer } = member;
    if (prayer && prayer.total === undefined) {
      return `<details class="battle-resource-details battle-prayer" data-battle-prayer open><summary>祈願 · 等待檢定</summary>
        <form class="battle-named-form" data-prayer-result>
          <p><strong>${esc(prayer.belief)}</strong></p>
          <p class="muted">魅力檢定 DC 9。請輸入含力竭及其他修正的最終總值。</p>
          <label>檢定總值 <input name="total" type="number" min="-1000" max="1000" required></label>
          <button>記錄祈願結果</button>
        </form></details>`;
    }
    if (prayer?.round === view.battle.round)
      return `<details class="battle-resource-details battle-prayer" data-battle-prayer open><summary>祈願 · ${prayer.success ? '成功' : '失敗'}</summary>
        <p>${esc(prayer.belief)} · 魅力檢定 ${esc(prayer.total)}／DC 9</p>
        ${prayer.success ? '' : '<p class="muted">本次成本照常計入。相同請求須待 DM 確認情境實質改變。</p>'}
      </details>`;
    if (view.battle.phase !== 'allies' || member.dead || member.hp <= 0) return '';
    const reason =
      member.resources.ap < 1
        ? 'AP 不足。'
        : member.will < 1
          ? '意志不足。'
          : member.resourceDetails.prayer.remaining < 1
            ? '目前沒有祈願名額。'
            : '';
    return `<details class="battle-resource-details battle-prayer" data-battle-prayer><summary>祈願</summary>
      <p class="muted">消耗 1 AP、1 意志及本輪祈願名額。魅力檢定 DC 9。</p>
      ${
        reason
          ? `<p>${reason}</p>`
          : `<form class="battle-named-form" data-prayer-submit>
        <label>已取得信念 <select name="belief" required disabled></select></label>
        <p role="status" class="muted" data-prayer-status></p>
        <div class="battle-named-confirm"><label><input type="checkbox" name="confirmed" required> DM 已確認可行性與預期效果</label>
        <button data-unavailable disabled>支付並祈願</button></div>
      </form>`
      }
    </details>`;
  }

  function enablePrayer(panel, member) {
    const resolve = panel.querySelector('[data-prayer-result]');
    if (resolve)
      resolve.onsubmit = (event) => {
        event.preventDefault();
        send({
          action: 'prayerResult',
          characterId: member.id,
          prayerId: member.prayer.id,
          total: resolve.elements.total.valueAsNumber,
        });
      };
    const form = panel.querySelector('[data-prayer-submit]');
    if (!form) return;
    const select = form.elements.belief;
    const status = form.querySelector('[data-prayer-status]');
    const button = form.querySelector('button');
    let loaded = false;
    panel.ontoggle = async () => {
      if (!panel.open || loaded) return;
      loaded = true;
      status.textContent = '正在讀取信念…';
      try {
        const { beliefs } = await api(
          '/api/battle/actions?characterId=' + encodeURIComponent(member.id),
        );
        if (!panel.isConnected) return;
        for (const belief of beliefs)
          select.add(
            new Option(
              [belief.name || belief.id, belief.title].filter(Boolean).join(' · '),
              belief.id,
            ),
          );
        status.textContent = beliefs.length ? '' : '角色目前未取得可用於祈願的信念。';
        select.disabled = !beliefs.length;
        button.toggleAttribute('data-unavailable', !beliefs.length);
        button.disabled = Boolean(sending || !beliefs.length);
      } catch (error) {
        status.textContent = error.message;
        loaded = false;
      }
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (select.disabled || !form.elements.confirmed.checked) return;
      send({
        action: 'pray',
        characterId: member.id,
        beliefId: select.value,
        confirmed: true,
      });
    };
  }

  function renderEnchantments(root, view, member, { options, media, resonance, duplex }) {
    const allied = view.battle.phase === 'allies' && member.hp > 0;
    const label = (entry) => (entry.expiresRound == null ? '封裝術式' : '預置附能');
    const nameFor = (id) => view.participants.find((entry) => entry.id === id)?.name ?? id;
    const cost = (entry) =>
      entry.expiresRound != null || entry.actionCost === 'ba' ? '1 BA' : '1 AP · 1 施法名額';
    const recipients = view.participants
      .filter((entry) => !entry.dead && entry.hp > 0)
      .map(({ id, name }) => `<option value="${esc(id)}">${esc(name)}</option>`)
      .join('');
    root.innerHTML =
      media
        .map((entry) => {
          const recipient = entry.recipientId === member.id;
          const canUse = recipient && allied && !entry.expired;
          const canDiscard = entry.sourceId === member.id && member.hp > 0;
          return `<form class="battle-named-form" data-enchantment-id="${esc(entry.id)}">
          <strong>${label(entry)} · ${esc(entry.name)}</strong>
          <p class="muted">${esc(entry.sourceName)} · 智力 ${esc(entry.intelligence)} · 難度 ${esc(entry.dc)} · 接收者 ${esc(nameFor(entry.recipientId))}</p>
          <p class="muted">${cost(entry)}${entry.mode ? ' · ' + esc(entry.mode) : ''}${entry.expiresRound == null ? '' : ` · 第 ${esc(entry.expiresRound)} 輪己方階段結束前`}</p>
          ${canUse || canDiscard ? `<div class="battle-named-confirm"><label><input name="confirmed" type="checkbox" required> 已核對媒介、同意及桌上條件</label>${canUse ? '<button value="activateEnchantment">啟動附能</button>' : ''}${canDiscard ? '<button value="discardEnchantment">放棄媒介</button>' : ''}</div>` : ''}
        </form>`;
        })
        .join('') +
      (allied && options.length
        ? `<form class="battle-named-form" data-enchant-create>
        <label>附能法術<select name="spellId">${options.map(({ id, name }) => `<option value="${esc(id)}">${esc(name)}</option>`).join('')}</select></label>
        <label>接收者<select name="recipientId">${recipients}</select></label>
        <label>類型<select name="type"><option value="sealed">封裝術式</option>${options.some((option) => option.primed) ? '<option value="primed">預置附能</option>' : ''}${options.some((option) => option.duplex) ? '<option value="split">複式附能 · 分流</option><option value="duplex">複式附能 · 延後第二份</option>' : ''}</select></label>
        <label data-second-recipient hidden>第二名受益者<select name="secondRecipientId"><option value="">請選擇</option>${recipients}</select></label>
        <label>已選模式<input name="mode" maxlength="80"></label>
        <p class="muted" data-enchant-cost></p>
        <div class="battle-named-confirm"><label><input name="confirmed" type="checkbox" required> 已核對法術條件及接收者同意</label><button>登記附能</button></div>
      </form>`
        : '') +
      (resonance
        ? resonance.used
          ? '<p class="muted">封裝共鳴 · 本次短休的使用次數已用完。</p>'
          : member.hp > 0 &&
              member.resources.reaction > 0 &&
              ['allies', 'enemies'].includes(view.battle.phase)
            ? `<form class="battle-named-form" data-enchant-resonance>
                <label>共鳴<select name="mode"><option value="assault">強襲共鳴</option><option value="suppression">壓制共鳴</option></select></label>
                <label>共用觸發編號<input name="trigger" type="number" min="1" max="1000000" step="1" required></label>
                <p class="muted">消耗 1 反應。同一事件請使用同一個編號。</p>
                <div class="battle-named-confirm"><label><input name="confirmed" type="checkbox" required> 已核對時機與目標，觸發來源為機體操作或普通攻擊</label><button>記錄共鳴</button></div></form>`
            : '<p class="muted">封裝共鳴 · 需要可用的反應。</p>'
        : '') +
      duplex
        .map((entry) => {
          const first = entry.expiresRound == null;
          const allowed =
            member.hp > 0 && (first ? ['allies', 'enemies'].includes(view.battle.phase) : allied);
          return `<form class="battle-named-form" data-enchantment-id="${esc(entry.id)}" data-duplex>
          <strong>複式附能 · ${esc(entry.name)}</strong>
          <p class="muted">${esc(entry.sourceName)} · 智力 ${esc(entry.intelligence)} · 難度 ${esc(entry.dc)}${entry.mode ? ' · ' + esc(entry.mode) : ''}</p>
          <p class="muted">${first ? '等待第一份消耗或結束' : `1 BA · 第 ${esc(entry.expiresRound)} 輪己方階段結束前`}</p>
          ${allowed ? `<div class="battle-named-confirm"><label><input name="confirmed" type="checkbox" required> ${first ? '第一份已在桌上消耗或結束' : '已核對獨立代價及啟動條件'}</label><button value="${first ? 'endDuplexFirst' : 'activateDuplex'}">${first ? '登記第一份結束' : '啟動第二份'}</button></div>` : ''}
        </form>`;
        })
        .join('');
    const creation = root.querySelector('[data-enchant-create]');
    if (creation) {
      const update = () => {
        const option = options.find(({ id }) => id === creation.elements.spellId.value);
        creation.elements.mode.required = option.modeRequired;
        const type = creation.elements.type.value;
        creation.querySelector('[data-second-recipient]').hidden = type !== 'split';
        creation.elements.secondRecipientId.required = type === 'split';
        creation.querySelector('[data-enchant-cost]').textContent =
          type === 'sealed'
            ? '原匠理士消耗一次封裝術式。啟動時由接收者支付原行動成本。'
            : `原匠理士現在支付 ${option.actionCost === 'ap' ? '1 AP 與 1 施法名額' : '1 BA'}。${type === 'split' ? '兩名受益者同時生效，各付獨立代價。' : type === 'duplex' ? '第一份現在生效。第一份結束後，接收者可付 1 BA 啟動第二份。' : '接收者啟動時支付 1 BA。'}`;
      };
      creation.onchange = update;
      update();
    }
    for (const form of root.querySelectorAll('form'))
      form.onsubmit = (event) => {
        event.preventDefault();
        if (!form.elements.confirmed.checked) return;
        const data = new FormData(form);
        send({
          action:
            form === creation
              ? 'enchant'
              : form.hasAttribute('data-enchant-resonance')
                ? 'resonate'
                : event.submitter.value,
          characterId: member.id,
          ...(form === creation
            ? {
                spellId: data.get('spellId'),
                type: data.get('type'),
                recipientId: data.get('recipientId'),
                secondRecipientId: data.get('secondRecipientId'),
                mode: data.get('mode'),
              }
            : form.hasAttribute('data-enchant-resonance')
              ? { mode: data.get('mode'), trigger: form.elements.trigger.valueAsNumber }
              : { mediumId: form.dataset.enchantmentId }),
          confirmed: true,
        });
      };
  }

  async function loadActions(panel, view, member, selected) {
    const status = panel.querySelector('[data-named-content]');
    status.textContent = '正在讀取具名行動…';
    try {
      const { options, enchantments } = await api(
        '/api/battle/actions?characterId=' + encodeURIComponent(member.id),
      );
      if (!panel.isConnected) return;
      renderEnchantments(
        panel.querySelector('[data-enchantment-content]'),
        view,
        member,
        enchantments,
      );
      if (!options.length) {
        status.textContent = '目前沒有可列出的 v1.1 法術或能力。';
        return;
      }
      options.sort((a, b) => Number(b.automatic) - Number(a.automatic));
      status.innerHTML = `<form class="battle-named-form"><label>法術或能力<select name="namedAction">${options
        .map(
          (option, index) =>
            `<option value="${index}">${esc(option.name)}${option.label ? ' · ' + esc(option.label) : ''}</option>`,
        )
        .join(
          '',
        )}</select></label><p class="muted" data-named-cost></p><p class="muted" data-named-timing hidden></p><p data-named-blocked hidden></p><div class="battle-named-confirm"><label><input type="checkbox" name="confirmed" required> 已核對時機、觸發條件與目標</label><button>記錄具名行動</button></div></form>`;
      const form = status.querySelector('form');
      const select = form.elements.namedAction;
      const checkbox = form.elements.confirmed;
      const pick = () => options[Number(select.value)];
      const previous = options.findIndex(
        ({ kind, contentId, actionKey }) =>
          JSON.stringify([kind, contentId, actionKey]) === selected,
      );
      if (previous >= 0) select.value = previous;

      const blocked = ({ automatic, reactionOnly, restUse, costs, willCost }) => {
        if (!automatic) return '此行動須按條文裁定，可在資源明細逐項記錄。';
        if (member.hp <= 0) return '目前生命不大於零。';
        if (view.battle.phase !== 'allies' && !reactionOnly) return '須於己方階段使用。';
        if (restUse && restUse.used >= restUse.limit) return '休息次數已用盡。';
        if (willCost && willCost > member.will) return '意志不足。';
        const missing = Object.keys(costs).find((key) => costs[key] > member.resources[key]);
        return missing ? `${view.resourceLabels[missing]}不足。` : '';
      };
      const renderChoice = () => {
        const option = pick();
        panel.dataset.selected = JSON.stringify([option.kind, option.contentId, option.actionKey]);
        const { costs, restUse, willCost, timing, target, automatic } = option;
        const parts = Object.entries(costs).map(
          ([key, amount]) => `${view.resourceLabels[key]} ${amount}`,
        );
        if (willCost) parts.push(`意志 ${willCost}`);
        if (restUse?.limit) {
          const scope = restUse.scope === 'per_short_rest' ? '短休' : '長休';
          parts.push(
            automatic
              ? `${scope}剩餘 ${Math.max(0, restUse.limit - restUse.used)}／${restUse.limit}`
              : `每次${scope} ${restUse.limit} 次`,
          );
        }
        form.querySelector('[data-named-cost]').textContent = parts.join(' · ');
        const time = form.querySelector('[data-named-timing]');
        time.textContent = [timing, target].filter(Boolean).join(' · ');
        time.hidden = !time.textContent;
        const reason = form.querySelector('[data-named-blocked]');
        reason.textContent = blocked(option);
        reason.hidden = !reason.textContent;
        form.querySelector('.battle-named-confirm').hidden = !reason.hidden;
        form.querySelector('button').disabled = Boolean(sending);
        checkbox.checked = false;
      };
      select.onchange = renderChoice;
      renderChoice();
      form.onsubmit = (event) => {
        event.preventDefault();
        const option = pick();
        if (blocked(option) || !checkbox.checked) return;
        send({
          action: 'named',
          characterId: member.id,
          kind: option.kind,
          contentId: option.contentId,
          actionKey: option.actionKey,
          confirmed: true,
        });
      };
    } catch (error) {
      status.textContent = error.message;
    }
  }

  function readyControls(view, member) {
    const prepared = member.prepared;
    if (prepared?.executed)
      return `<details class="battle-resource-details" data-battle-ready><summary>準備動作 · 本輪已執行</summary><p>${esc(prepared.name)}</p></details>`;
    if (prepared) {
      const reason =
        member.hp <= 0 ? '目前生命不大於零。' : member.resources.reaction < 1 ? '反應不足。' : '';
      return `<details class="battle-resource-details" data-battle-ready open><summary>準備動作 · 等待觸發</summary>
        <form class="battle-named-form" data-ready-execute>
          <p><strong>${esc(prepared.name)}</strong> · ${esc(prepared.trigger)}</p>
          <p class="muted">執行消耗 1 反應。同輪未執行便失效，預付款項照常計入。</p>
          ${reason ? `<p>${reason}</p>` : '<div class="battle-named-confirm"><label><input type="checkbox" name="confirmed" required> 觸發條件已成立，已重新核對行動資格</label><button>執行準備動作</button></div>'}
        </form></details>`;
    }
    if (view.battle.phase !== 'allies' || member.hp <= 0) return '';
    return `<details class="battle-resource-details" data-battle-ready><summary>準備動作</summary>
      <form class="battle-named-form" data-ready-declare>
        <label>預備的行動<select name="readyChoice"></select></label>
        <p class="muted" data-ready-cost></p>
        <p class="muted" data-ready-target hidden></p>
        <label>觸發條件 <input name="trigger" maxlength="160" required placeholder="例如敵人進入武器射程"></label>
        <p data-ready-status hidden></p>
        <div class="battle-named-confirm"><label><input type="checkbox" name="confirmed" required> 已核對原行動的合法性</label><button>預付並準備</button></div>
      </form></details>`;
  }

  function enableReadyControls(panel, view, member) {
    const execute = panel.querySelector('[data-ready-execute]');
    if (execute) {
      execute.onsubmit = (event) => {
        event.preventDefault();
        if (execute.elements.confirmed?.checked)
          send({
            action: 'executeReady',
            characterId: member.id,
            preparationId: member.prepared.id,
            confirmed: true,
          });
      };
      return;
    }
    const form = panel.querySelector('[data-ready-declare]');
    if (!form) return;
    const options = view.shortcutOptions
      .filter(({ costs }) => costs.ap === 1)
      .map(({ id, label, costs }) => ({ source: { shortcut: id }, label, costs }));
    const choice = form.elements.readyChoice;
    const confirm = form.elements.confirmed;
    const button = form.querySelector('button');
    const status = form.querySelector('[data-ready-status]');
    const target = form.querySelector('[data-ready-target]');
    const cost = form.querySelector('[data-ready-cost]');
    const append = ({ label }, index) => choice.add(new Option(label, index));
    const selected = () => options[Number(choice.value)];
    function showSelection() {
      const option = selected();
      const costs = Object.entries(option.costs);
      cost.textContent =
        '宣告預付 ' +
        costs.map(([key, value]) => `${view.resourceLabels[key]} ${value}`).join(' · ') +
        '。觸發後支付 1 反應。';
      target.textContent = option.target || '';
      target.hidden = !target.textContent;
      const missing = costs.find(([key, value]) => value > member.resourceDetails[key].remaining);
      status.textContent = missing ? `${view.resourceLabels[missing[0]]}不足。` : '';
      status.hidden = !missing;
      button.toggleAttribute('data-unavailable', Boolean(missing));
      button.disabled = Boolean(sending || missing);
      confirm.checked = false;
    }
    options.forEach(append);
    choice.onchange = showSelection;
    form.onsubmit = (event) => {
      event.preventDefault();
      if (confirm.checked && status.hidden)
        send({
          action: 'prepare',
          characterId: member.id,
          source: selected().source,
          trigger: form.elements.trigger.value,
          confirmed: true,
        });
    };
    let requested = false;
    panel.ontoggle = async () => {
      if (!panel.open || requested) return;
      requested = true;
      try {
        const { options: named } = await api(
          '/api/battle/actions?characterId=' + encodeURIComponent(member.id),
        );
        if (!panel.isConnected) return;
        for (const entry of named.filter(({ readyEligible }) => readyEligible)) {
          const { kind, contentId, actionKey, name, costs, target } = entry;
          const index =
            options.push({ source: { kind, contentId, actionKey }, label: name, costs, target }) -
            1;
          append(options[index], index);
        }
      } catch {
        choice.setAttribute('aria-description', '暫時無法載入可準備的法術');
      }
    };
    showSelection();
  }

  function resourceControls(view, member) {
    if (member.dead || !['allies', 'enemies'].includes(view.battle.phase)) return '';
    const editable = view.canManage || member.owner;
    const options = view.shortcutOptions
      .filter(({ id }) => view.battle.phase === 'allies' || id === 'reaction')
      .map(({ id, label, costs }) => {
        const cost = Object.entries(costs)
          .map(([key, value]) => `${view.resourceLabels[key]} ${value}`)
          .join('＋');
        return `<option value="${esc(id)}">${esc(label)} · ${esc(cost)}</option>`;
      })
      .join('');
    const independent = Object.entries(member.resourceDetails)
      .filter(([key]) => key !== 'prayer')
      .map(([key, value]) => {
        const label = view.resourceLabels[key];
        return `<option value="${esc(key)}">${esc(label)} · 剩餘 ${esc(value.remaining)}</option>`;
      })
      .join('');
    const details = Object.entries(member.resourceDetails)
      .map(([key, value]) => {
        const correction = value.correction
          ? ` · 修正 ${value.correction > 0 ? '+' : ''}${value.correction}`
          : '';
        return `<li>${esc(view.resourceLabels[key])} ${esc(value.remaining)}<small>基礎 ${esc(value.base)} · 額外 ${esc(value.extra)} · 已用 ${esc(value.used)}${esc(correction)}</small></li>`;
      })
      .join('');
    const manual = editable
      ? `<form class="battle-resource-form" data-battle-adjust><label>資源<select name="resource">${independent}</select></label><label>操作<select name="mode"><option value="spend">消耗</option><option value="grant">授予</option><option value="refund">退還</option><option value="correct">修正</option></select></label><label>數量<input name="amount" type="number" step="1" value="1" required></label><button>記錄調整</button></form>`
      : '';
    return `${editable && member.hp > 0 ? `<form class="battle-resource-form" data-battle-shortcut><label>快捷行動<select name="shortcut">${options}</select></label><button>記錄行動</button></form>` : ''}${editable ? '<details class="battle-resource-details" data-battle-named><summary>具名行動</summary><div data-named-content></div><div data-enchantment-content></div></details>' + readyControls(view, member) : ''}<details class="battle-resource-details"><summary>${editable ? '資源明細與個別調整' : '資源明細'}</summary><ul>${details}</ul>${manual}</details>`;
  }

  function participantList(view) {
    const { battle } = view;
    return view.participants
      .map((member) => {
        const { ap, ba, reaction, attack, cast, move } = member.resources;
        const opening = member.override ?? (member.total !== null && member.total >= battle.dc);
        const flag = member.total === null ? '待核對' : opening ? '具開場資格' : '首輪僅反應';
        const initiative =
          view.canManage && battle.phase === 'initiative'
            ? `<div class="battle-initiative"><label>先攻總值<input name="total" type="number" step="1" required value="${esc(member.total ?? '')}" ${member.dead ? 'disabled' : ''}></label><label>開場資格<select name="override" ${member.dead ? 'disabled' : ''}><option value="">依 DC</option><option value="yes" ${member.override === true ? 'selected' : ''}>DM 指定通過</option><option value="no" ${member.override === false ? 'selected' : ''}>DM 指定未通過</option></select></label></div>`
            : '';
        const state = member.dead ? '已死亡' : member.urgent ? '待結算' : '';
        const vitals = `<dl class="battle-vitals">
          <div class="battle-hp"><dt>生命</dt><dd>${esc(member.hp)}<small>／${esc(member.maxHp)}</small></dd>
            <progress aria-hidden="true" value="${esc(Math.max(0, member.hp))}" max="${esc(member.maxHp || 1)}"></progress></div>
          <div class="battle-temp"><dt>護盾</dt><dd>${esc(member.temp)}</dd></div>
          <div class="battle-will"><dt>意志</dt><dd>${esc(member.will)}</dd></div>
          <div class="battle-fatigue"><dt>力竭</dt><dd>${esc(member.exhaustion)}</dd></div>
        </dl>`;
        const pool = [
          ['AP', ap],
          ['BA', ba],
          ['反應', reaction],
          ['攻擊', attack],
          ['施法', cast],
          ['移動', move],
        ];
        const actions =
          battle.phase === 'initiative' || member.dead
            ? ''
            : `
          <dl class="battle-resources">${pool.map(([label, value]) => `<div class="${value === 0 ? 'is-empty' : ''}"><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
          <div class="battle-member-actions">${resourceControls(view, member)}</div>`;
        return `<section class="battle-member" data-battle-member="${esc(member.id)}">
          <div class="battle-member-heading"><div><h3>${esc(member.name)}${member.owner ? ' <small class="tag">本人</small>' : ''}</h3>
            <p class="battle-initiative-note">先攻 ${esc(member.total ?? '待核對')}${battle.round === 1 && member.total !== null ? ` · ${flag}` : ''}</p></div>
            ${state ? `<span class="battle-condition">${state}</span>` : ''}</div>
          ${vitals}${initiative}${actions}
          <div class="battle-member-prayer">${prayerControls(view, member)}</div>
        </section>`;
      })
      .join('');
  }

  function paint() {
    if (!root) return;
    const view = snapshot;
    const status = `<p class="battle-notice" role="status">${esc(notice ?? '')}</p>`;
    let content = status;
    if (view && !view.battle) {
      const canStart =
        view.canManage && characters().some((character) => !isDead(stateFor(character.system_id)));
      content += canStart
        ? `<form id="battleStart"><label>共同先攻 DC <input name="dc" type="number" step="1" required></label><fieldset><legend>參戰角色</legend><div class="battle-roster">${characters()
            .map(
              (character) =>
                `<label><input name="participant" type="checkbox" value="${esc(character.system_id)}" ${isDead(stateFor(character.system_id)) ? 'disabled' : 'checked'}>${esc(character['Character Name'])}</label>`,
            )
            .join('')}</div></fieldset><button>開始戰鬥</button></form>`
        : `<p class="empty">${view.canManage ? '目前沒有可參戰的角色。' : '目前沒有進行中的戰鬥。'}</p>`;
    }
    if (view?.battle) {
      const { battle } = view;
      const next = { initiative: '進入己方階段', allies: '進入敵方階段', enemies: '開始下一輪' }[
        battle.phase
      ];
      const urgent = view.participants.some((member) => member.urgent);
      const controls = view.canManage
        ? `<div class="battle-controls">${next ? `<button id="battleAdvance" class="battle-primary">${next}</button>` : ''}<button id="battleEnd">${battle.phase === 'settlement' ? '確認結束' : '結束戰鬥'}</button></div>`
        : '';
      const roster = `<div class="battle-roster">${participantList(view)}</div>`;
      content += `<div class="battle-summary"><div><h3>第 ${esc(battle.round)} 輪 · ${esc(phaseNames[battle.phase])}</h3><small>共同先攻 DC ${esc(battle.dc)} · ${esc(view.participants.length)} 名參戰者</small></div>${controls}</div>${urgent ? '<p class="battle-alert">有傷口或死亡豁免待結算。請在角色資源欄完成。</p>' : ''}${view.canManage && battle.phase === 'initiative' ? `<form id="battleInitiative">${roster}<button class="battle-primary">儲存先攻</button></form>` : roster}`;
    }
    const expanded = new Map();
    const readyExpanded = new Set();
    const prayerExpanded = new Set();
    if (view?.battle?.id === root.querySelector('.battle-workspace')?.dataset.battleId) {
      for (const panel of root.querySelectorAll('[data-battle-named][open]'))
        expanded.set(
          panel.closest('[data-battle-member]').dataset.battleMember,
          panel.dataset.selected,
        );
      for (const panel of root.querySelectorAll('[data-battle-ready][open]'))
        readyExpanded.add(panel.closest('[data-battle-member]').dataset.battleMember);
      for (const panel of root.querySelectorAll('[data-battle-prayer][open]'))
        prayerExpanded.add(panel.closest('[data-battle-member]').dataset.battleMember);
    }
    root.innerHTML = `<section class="battle-workspace" aria-labelledby="title" data-battle-id="${esc(view?.battle?.id ?? '')}"><div class="battle-toolbar"><button id="battleRefresh">重新載入戰況</button></div>${content}</section>`;
    const find = (selector) => root.querySelector(selector);
    for (const card of root.querySelectorAll('[data-battle-member]'))
      styleMember(card, card.dataset.battleMember);
    if (view?.canManage) {
      if (!history || historyCampaign !== view.campaignId) {
        history = createBattleHistory(esc);
        analysis = createBattleAnalysis(esc);
        historyCampaign = view.campaignId;
      }
      find('.battle-workspace').append(history, analysis);
    } else history = analysis = null;
    find('#battleRefresh').onclick = () => refresh(true);
    if (find('#battleStart'))
      find('#battleStart').onsubmit = (event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        send({
          action: 'start',
          dc: Number(fields.get('dc')),
          participantIds: fields.getAll('participant'),
        });
      };
    if (find('#battleInitiative'))
      find('#battleInitiative').onsubmit = (event) => {
        event.preventDefault();
        if (!(view.canManage && view.battle.phase === 'initiative')) return;
        const entries = [...root.querySelectorAll('[data-battle-member]')].flatMap((member) => {
          const input = member.querySelector('[name=total]');
          if (!input || input.disabled) return [];
          const override = member.querySelector('[name=override]').value;
          return [
            {
              id: member.dataset.battleMember,
              total: input.valueAsNumber,
              override: override ? override === 'yes' : null,
            },
          ];
        });
        send({ action: 'initiative', entries });
      };
    if (find('#battleAdvance')) find('#battleAdvance').onclick = () => send({ action: 'advance' });
    if (find('#battleEnd')) find('#battleEnd').onclick = () => send({ action: 'end' });
    for (const panel of root.querySelectorAll('[data-battle-named]')) {
      const id = panel.closest('[data-battle-member]').dataset.battleMember;
      const member = view.participants.find((entry) => entry.id === id);
      panel.ontoggle = () => {
        if (panel.open)
          loadActions(panel, view, member, panel.dataset.selected ?? expanded.get(id));
      };
      panel.open = expanded.has(id);
    }
    for (const panel of root.querySelectorAll('[data-battle-ready]')) {
      const id = panel.closest('[data-battle-member]').dataset.battleMember;
      enableReadyControls(
        panel,
        view,
        view.participants.find((entry) => entry.id === id),
      );
      if (readyExpanded.has(id)) panel.open = true;
    }
    for (const panel of root.querySelectorAll('[data-battle-prayer]')) {
      const id = panel.closest('[data-battle-member]').dataset.battleMember;
      enablePrayer(
        panel,
        view.participants.find((entry) => entry.id === id),
      );
      if (prayerFocus === id || prayerExpanded.has(id)) panel.open = true;
      if (prayerFocus === id) {
        panel.querySelector('summary').focus();
        prayerFocus = null;
      }
    }
    for (const form of root.querySelectorAll('[data-battle-shortcut],[data-battle-adjust]')) {
      form.onsubmit = (event) => {
        event.preventDefault();
        const fields = new FormData(form);
        const characterId = form.closest('[data-battle-member]').dataset.battleMember;
        send(
          form.hasAttribute('data-battle-shortcut')
            ? { action: 'shortcut', characterId, shortcut: fields.get('shortcut') }
            : {
                action: 'adjust',
                characterId,
                resource: fields.get('resource'),
                mode: fields.get('mode'),
                amount: Number(fields.get('amount')),
              },
        );
      };
    }
    if (sending) for (const control of root.querySelectorAll('button')) control.disabled = true;
  }

  async function refresh(force = false) {
    const current = root;
    if (!current || inFlight || sending) return;
    if (
      !force &&
      (document.hidden ||
        (current.contains(document.activeElement) &&
          document.activeElement.matches('input,select')))
    )
      return;
    inFlight = true;
    try {
      const view = await api('/api/battle');
      if (root !== current || sending) return;
      const changed = JSON.stringify(snapshot) !== JSON.stringify(view);
      if (changed || force || notice === '正在讀取戰況…') {
        snapshot = view;
        notice = '';
        paint();
      }
    } catch (error) {
      if (root !== current) return;
      if (error.status === 403) snapshot = null;
      notice = error.message;
      paint();
    } finally {
      inFlight = false;
    }
  }

  async function send(command) {
    const current = root;
    if (!current || sending) return;
    const { campaignId, battle } = snapshot;
    const body = {
      campaignId,
      ...command,
      ...(battle ? { battleId: battle.id, version: battle.version } : {}),
    };
    const key = JSON.stringify([campaignId, battle?.id, command]);
    if (retry?.key !== key) retry = { key, body, id: crypto.randomUUID() };
    sending = true;
    for (const button of current.querySelectorAll('button')) button.disabled = true;
    try {
      const view = await api('/api/battle', {
        method: 'POST',
        body: { ...retry.body, operationId: retry.id },
      });
      retry = null;
      if (root !== current) return;
      snapshot = view;
      notice =
        view.battle?.phase === 'settlement'
          ? '請先處理尚未結算的傷口或死亡豁免。'
          : view.battle
            ? '戰況已更新。'
            : '戰鬥已結束。';
      paint();
      if (['named', 'pray', 'enchant'].includes(command.action))
        await reloadCharacterState().catch(() => {});
    } catch (error) {
      if (error.status >= 400 && error.status < 500) retry = null;
      if (root !== current) return;
      notice = error.message;
      const feedback = root.querySelector('.battle-notice');
      if (feedback) feedback.textContent = notice;
    } finally {
      sending = false;
      if (root === current)
        for (const button of root.querySelectorAll('button'))
          button.disabled = button.hasAttribute('data-unavailable');
    }
  }

  return {
    focusPrayer(id) {
      const panel = root?.querySelector(
        `[data-battle-member="${CSS.escape(id)}"] [data-battle-prayer]`,
      );
      if (panel) {
        panel.open = true;
        panel.querySelector('summary').focus();
      } else prayerFocus = id;
    },
    show(container) {
      if (root === container && root.querySelector('.battle-workspace')) return;
      root = container;
      snapshot = null;
      notice = '正在讀取戰況…';
      paint();
      refresh(true);
      clearInterval(timer);
      timer = setInterval(() => refresh(), 3000);
    },
    hide() {
      root = null;
      prayerFocus = null;
      history = analysis = null;
      clearInterval(timer);
    },
  };
}
