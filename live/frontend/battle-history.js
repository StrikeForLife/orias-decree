import { api } from './api.js';

const phases = {
  initiative: '先攻',
  allies: '己方',
  enemies: '敵方',
  settlement: '緊急結算',
  ended: '已結束',
};
const actionLabels = {
  start: '開始戰鬥',
  initiative: '儲存先攻',
  advance: '推進階段',
  end: '結束戰鬥',
  prepare: '宣告準備',
  executeReady: '執行準備動作',
  named: '具名行動',
  shortcut: '快捷行動',
  pray: '祈願',
  prayerResult: '祈願結果',
  enchant: '登記附能',
  activateEnchantment: '啟動附能',
  discardEnchantment: '放棄媒介',
  resonate: '封裝共鳴',
  endDuplexFirst: '複式附能第一份結束',
  activateDuplex: '啟動複式附能第二份',
};
const adjustments = {
  grant: '授予資源',
  spend: '消耗資源',
  refund: '退還資源',
  correct: '修正資源',
};
const resourceActions = {
  damage: '承受傷害',
  temp: '護盾調整',
  settle: '結算傷口',
  stop: '止傷',
  stabilize: '穩定傷勢',
  deathSave: '死亡豁免',
  adjust: '角色資源調整',
  undo: '撤銷資源操作',
};
const dateTime = new Intl.DateTimeFormat('zh-HK', { dateStyle: 'short', timeStyle: 'short' });
const time = new Intl.DateTimeFormat('zh-HK', { timeStyle: 'medium' });
const path = '/api/battle/history';

export function createBattleHistory(esc) {
  const panel = document.createElement('details');
  panel.className = 'battle-history';
  panel.innerHTML = `<summary>戰鬥紀錄</summary>
    <div class="battle-history-toolbar">
      <label>戰鬥 <select aria-label="戰鬥紀錄場次"></select></label>
      <button type="button" data-history-refresh>重新載入紀錄</button>
    </div>
    <p role="status" class="muted" data-history-status></p>
    <div data-history-battles></div>
    <div data-history-events></div>`;
  const select = panel.querySelector('select');
  const status = panel.querySelector('[data-history-status]');
  const battles = panel.querySelector('[data-history-battles]');
  const events = panel.querySelector('[data-history-events]');
  let loaded = false;
  let eventQuery = 0;
  let listQuery = 0;

  function listButton(container, label, loadMore) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = loadMore;
    container.append(button);
    return button;
  }

  function eventMarkup(event, roster) {
    const label =
      event.action === 'characterResource'
        ? event.kind === 'rest'
          ? event.duration === 'short'
            ? '短休'
            : '長休'
          : resourceActions[event.kind]
        : (actionLabels[event.action] ?? adjustments[event.mode] ?? '資源操作');
    const subject = event.named
      ? event.named.name || event.named.contentId
      : (event.shortcut ??
        event.prayer?.belief ??
        (event.action === 'resonate' ? undefined : event.enchantment?.name));
    const actor = roster.get(event.characterId)?.name ?? event.characterId;
    const changes = event.changes.map(
      ({ label, before, after }) => `${label} ${before} → ${after}`,
    );
    if (event.will) changes.push(`意志 ${event.will.before} → ${event.will.after}`);
    if (event.prayer?.total !== undefined)
      changes.push(
        `魅力檢定 ${event.prayer.total}／DC 9 · ${event.prayer.success ? '成功' : '失敗'}`,
      );
    if (event.rest) {
      const duration = event.rest.scope === 'per_short_rest' ? '短休' : '長休';
      changes.push(`${duration}已用 ${event.rest.before} → ${event.rest.after}`);
    }
    if (event.enchantment) {
      const { type, dc, mode, recipientId } = event.enchantment;
      if (event.action === 'resonate')
        changes.push(
          mode === 'assault' ? '強襲共鳴' : '壓制共鳴',
          `觸發編號 ${event.enchantment.trigger}`,
        );
      else {
        changes.push(
          { sealed: '封裝', primed: '預置', split: '分流', duplex: '複式' }[type],
          `原法術難度 ${dc}`,
        );
        if (mode) changes.push(mode);
        if (recipientId) changes.push('接收者 ' + (roster.get(recipientId)?.name ?? recipientId));
        const second = event.enchantment.secondRecipientId;
        if (second) changes.push('第二名受益者 ' + (roster.get(second)?.name ?? second));
      }
    }
    return `<li>
      <div class="battle-history-meta"><span>第 ${esc(event.round)} 輪 · ${esc(phases[event.phase] || event.phase)}</span><time datetime="${new Date(event.at).toISOString()}">${esc(time.format(event.at))}</time></div>
      <strong>${[actor, label, subject, event.undone && '已撤銷'].filter(Boolean).map(esc).join(' · ')}</strong>
      ${changes.length ? `<p>${esc(changes.join(' · '))}</p>` : ''}
    </li>`;
  }

  async function loadEvents(id, before, button) {
    const request = ++eventQuery;
    if (before === undefined) events.replaceChildren();
    else button.disabled = true;
    status.textContent = '正在讀取操作紀錄…';
    try {
      const params = new URLSearchParams({ battleId: id });
      if (before !== undefined) params.set('before', before);
      const detail = await api(path + '?' + params);
      if (request !== eventQuery) return;
      const { battle, participants, events: page, next } = detail;
      const roster = new Map(participants.map((entry) => [entry.id, entry]));
      if (!button) {
        events.innerHTML = `<h3>操作時間軸</h3><p class="muted">規則 v${esc(battle.rulesetVersion)} · ${esc(battle.round)} 輪 · 先攻 DC ${esc(battle.dc)}</p>
          <p class="muted">${battle.endedAt === null ? '進行中' : '結束於 ' + esc(dateTime.format(battle.endedAt))}</p>
          <p class="muted">${esc(participants.map(({ name, id, className, schoolName }) => [name || id, className, schoolName].filter(Boolean).join('／')).join('、'))}</p>
          <ol class="battle-history-events"></ol>`;
      }
      button?.remove();
      events
        .querySelector('ol')
        .insertAdjacentHTML('beforeend', page.map((event) => eventMarkup(event, roster)).join(''));
      if (next !== null)
        listButton(events, '較早的操作', (event) => loadEvents(id, next, event.currentTarget));
      status.textContent = page.length || before !== undefined ? '' : '這場戰鬥尚無操作紀錄。';
    } catch (error) {
      if (request !== eventQuery) return;
      status.textContent = error.message;
      if (button) button.disabled = false;
    }
  }

  async function loadBattles(before, button) {
    const request = ++listQuery;
    const previouslySelected = select.value;
    if (!button) {
      eventQuery++;
      select.replaceChildren();
      battles.replaceChildren();
      events.replaceChildren();
    } else button.disabled = true;
    status.textContent = '正在讀取戰鬥紀錄…';
    try {
      const { battles: page, next } = await api(
        path + (before ? '?' + new URLSearchParams({ before }) : ''),
      );
      if (request !== listQuery) return;
      button?.remove();
      for (const battle of page) {
        const state = battle.endedAt === null ? '進行中' : '已結束';
        select.add(
          new Option(
            `${dateTime.format(battle.startedAt)} · ${state} · ${battle.round} 輪`,
            battle.id,
          ),
        );
      }
      if (next !== null)
        listButton(battles, '較早的戰鬥', (event) => loadBattles(next, event.currentTarget));
      if (!select.options.length) {
        status.textContent = '本戰役尚無戰鬥紀錄。';
        return;
      }
      if (!before && [...select.options].some(({ value }) => value === previouslySelected))
        select.value = previouslySelected;
      if (!before) await loadEvents(select.value);
      else status.textContent = '';
    } catch (error) {
      if (request !== listQuery) return;
      status.textContent = error.message;
      if (button) button.disabled = false;
    }
  }

  select.onchange = () => loadEvents(select.value);
  panel.querySelector('[data-history-refresh]').onclick = () => loadBattles();
  panel.ontoggle = () => {
    if (panel.open && !loaded) {
      loaded = true;
      loadBattles();
    }
  };
  return panel;
}
