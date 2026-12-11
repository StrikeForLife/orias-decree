/** Owner-only graphical editor. All permissions and references are rechecked by API. */
import { mountSchoolArtwork, schoolArtworkPath } from './school-artwork.mjs';

const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const kinds = {
  spell: ['法術', '✧'],
  school: ['法源道', '◈'],
  class: ['職業', '♜'],
  weapon: ['武器', '⚔'],
  beliefs: ['信仰', '❖'],
  background: ['出身', '⌖'],
  info: ['冒險須知', '☷'],
};
const title = (p) =>
  p['Spell Name (Chinese)'] ||
  p['School Name (Chinese)'] ||
  p['Class Name (Chinese)'] ||
  p['Name (Chinese)'] ||
  p['Weapon Name'] ||
  p.Name ||
  '未命名';
const short = (p) => title(p).split(/\s+[A-Za-z]/)[0];
const beliefLabels = [
  ['name_zh', 'Name (Chinese)', '中文名稱'],
  ['name_en', 'Name (English)', '英文名稱'],
  ['title_zh', 'Title (Chinese)', '中文尊稱'],
  ['title_en', 'Title (English)', '英文尊稱'],
];
// Entry IDs are public identifiers. getRandomValues also supports local HTTP QA.
const newId = () =>
  crypto.randomUUID?.() ||
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');
const schemas = {
  info: [
    ['Name', '標題'],
    ['Content', '內容', 'area'],
  ],
  spell: [
    ['Spell Name (Chinese)', '中文名稱'],
    ['Spell Name (English)', '英文名稱'],
    ['School', '所屬法源道', 'ref', 'school'],
    ['Action Type', '動作類型'],
    ['Target', '目標／範圍'],
    ['Exclusive', '專屬限制', 'exclusive'],
    ['Spell Desc', '法術描述', 'area'],
  ],
  school: [
    ['School Name (Chinese)', '中文名稱'],
    ['School Name (English)', '英文名稱'],
    ['Class', '所屬職業', 'ref', 'class'],
    ['Belief', '信仰', 'ref', 'beliefs'],
    ['Main Spell', '核心法術', 'ref', 'spell'],
    ['Title', '理念／稱號'],
    ['Passive', '被動能力', 'area'],
    ['Desc', '法源道介紹', 'area'],
  ],
  class: [
    ['Class Name (Chinese)', '中文名稱'],
    ['Class Name (English)', '英文名稱'],
    ['Short Desc', '職業定位'],
    ['Faction', '所屬陣營'],
    ['Speed', '速度'],
    ['Class Desc', '職業介紹', 'area'],
    ...Array.from({ length: 8 }, (_, i) => [`Level ${i + 1} Perk`, `${i + 1} 級能力`, 'area']),
  ],
  weapon: [
    ['Weapon Name', '武器名稱'],
    ['Weapon Type', '武器類型', 'weaponType'],
    ['Damage', '傷害骰／數值'],
    ['Effect', '效果', 'area'],
    ['Reveal Effect', '公開效果', 'boolean'],
    ['Available', '可選用', 'boolean'],
  ],
  beliefs: [
    ...beliefLabels.map(([, key, label]) => [key, label]),
    ['Name', '原有名稱'],
    ['Title', '原有尊稱'],
    ['Quote', '箴言', 'area'],
    ['Desc', '信仰介紹', 'area'],
    ['Enable', '可選用', 'boolean'],
    ['Belief Effect 1', '祈禱效果一', 'area'],
    ['Belief Effect 2', '祈禱效果二', 'area'],
  ],
  background: [
    ['Name', '出身名稱（可含英文）'],
    ['Main Branch', '地區／勢力'],
    ['Personality', '性格／特色'],
    ['Desc', '出身介紹', 'area'],
    ['Skill 1', '能力一', 'area'],
    ['Skill 2', '能力二', 'area'],
  ],
};
const actions = {
  'content.create': '新增內容',
  'content.update': '修改內容',
  'content.archive': '刪除內容',
  'content.restore': '復原內容',
  'member.player': '設定玩家',
  'member.dm': '設定 DM',
  'member.reader': '撤銷權限',
  'campaign.create': '新增戰役',
  'campaign.update': '修改戰役',
};

const nameOrder = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });
const recordKey = (item) => `${item.kind}:${item.id}`;
let reopenOwnerConsole;

export async function openOwnerConsole({ api, onChange = async () => {} }) {
  let dialog = document.querySelector('#ownerConsole');
  if (dialog?.open) return;
  if (reopenOwnerConsole) return reopenOwnerConsole();
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'ownerConsole';
    document.body.append(dialog);
  }
  const catalogueViews = new Map(),
    drafts = new Map(),
    campaignDrafts = new Map();
  let model,
    view = 'catalog',
    kind = 'spell',
    campaignDraft = null,
    busy = false,
    campaignId = null;
  const $ = (s) => dialog.querySelector(s),
    $$ = (s) => [...dialog.querySelectorAll(s)];
  const changed = (item) => {
    drafts.set(recordKey(item), item);
    if ($('#ownerDirty')) $('#ownerDirty').textContent = '尚未儲存';
    if ($('#ownerDiscardDraft')) $('#ownerDiscardDraft').hidden = false;
    renderCatalogRecords();
  };
  const catalogView = () => {
    if (!catalogueViews.has(kind))
      catalogueViews.set(kind, {
        selected: null,
        query: '',
        archived: false,
        status: '',
        order: 'default',
      });
    return catalogueViews.get(kind);
  };
  const error = (e) => {
    const n = $('#ownerMessage');
    if (n) {
      n.textContent = e.message || String(e);
      n.className = 'owner-message error';
    } else alert(e.message || String(e));
  };
  const notify = (message) => {
    if ($('#ownerMessage')) {
      $('#ownerMessage').textContent = message;
      $('#ownerMessage').className = 'owner-message success';
    }
  };
  const load = async () => {
    model = await api('/api/owner/bootstrap');
    campaignId = model.campaigns.some((c) => c.id === campaignId)
      ? campaignId
      : model.campaigns.find((c) => c.active)?.id || model.campaigns[0]?.id;
  };
  async function write(path, body, message, onSaved = () => {}) {
    if (busy) return false;
    busy = true;
    const locked = $$(
      '#ownerBody :is(button, input, select, textarea), [data-owner-tab], #ownerClose',
    ).filter((element) => !element.disabled);
    locked.forEach((element) => (element.disabled = true));
    try {
      const r = await api(path, { method: 'POST', body });
      onSaved(r);
      if (r.signInAgain) {
        alert('權限已更新，請重新登入。');
        location.reload();
        return true;
      }
      try {
        await load();
        paint();
        notify(message);
      } catch (e) {
        if (e.status === 401 || e.status === 403) return showLoadError(e);
        paint();
        error(new Error(`${message} 未能重新讀取管理資料，請關閉並重新開啟管理室。`));
        return true;
      }
      try {
        await onChange();
      } catch {
        error(new Error(`${message} 玩家介面未能重新載入。`));
      }
      return true;
    } catch (e) {
      if ([401, 403, 409].includes(e.status)) {
        try {
          await load();
          paint();
        } catch (refreshError) {
          if ([401, 403].includes(refreshError.status)) return showLoadError(refreshError);
        }
      }
      error(e);
      return false;
    } finally {
      busy = false;
      locked.forEach((element) => (element.disabled = false));
    }
  }
  function saveCatalogItem(item) {
    const key = recordKey(item);
    const index = model.catalog.findIndex((entry) => recordKey(entry) === key);
    if (index === -1) model.catalog.push(item);
    else model.catalog[index] = item;
    drafts.delete(key);
  }
  function selectionStatus(item) {
    if (!['class', 'school'].includes(item.kind) || item.archived) return '';
    if (item.enabled === false) return '已停用';
    if (
      item.kind === 'school' &&
      !model.catalog.some(
        (entry) =>
          entry.kind === 'class' &&
          entry.id === item.payload.Class &&
          !entry.archived &&
          entry.enabled !== false,
      )
    )
      return '自身已開放 · 所屬職業未開放';
    return '開放新選';
  }
  function shell() {
    dialog.innerHTML = `<div class="owner-shell"><header class="owner-header"><div class="owner-seal">✺</div><div><p class="owner-eyebrow">THE KEEPER’S DESK</p><h1>典藏管理室</h1><p>網站擁有者專用 · ${escape(model.owner.email)}</p></div><button id="ownerClose" aria-label="關閉管理室">關閉 ✕</button></header><nav class="owner-tabs" aria-label="管理分類">${[
      ['catalog', '典籍內容'],
      ['members', '玩家與權限'],
      ['campaigns', '戰役'],
      ['audit', '變更紀錄'],
    ]
      .map(
        ([id, label]) =>
          `<button data-owner-tab="${id}" aria-pressed="${view === id}" class="${view === id ? 'active' : ''}">${label}</button>`,
      )
      .join(
        '',
      )}</nav><div id="ownerMessage" class="owner-message" role="status" aria-live="polite"></div><section id="ownerBody"></section><footer class="owner-footer"><span>修改直接寫入 D1 · 保留變更紀錄</span><span>網站擁有權獨立於 DM 權限</span></footer></div>`;
    $('#ownerClose').onclick = () => {
      if (!busy) dialog.close();
    };
    $$('[data-owner-tab]').forEach(
      (b) =>
        (b.onclick = () => {
          if (busy) return;
          view = b.dataset.ownerTab;
          paint();
        }),
    );
  }
  function paint() {
    shell();
    ({
      catalog: paintCatalog,
      members: paintMembers,
      campaigns: paintCampaigns,
      audit: paintAudit,
    })[view]();
  }
  function field([key, label, type, reference], payload) {
    const val = payload[key] ?? '';
    let input;
    if (type === 'area')
      input = `<textarea data-owner-field="${escape(key)}" rows="${key === 'Content' ? 14 : key.includes('Desc') || key === 'Desc' ? 7 : 3}" maxlength="80000">${escape(val)}</textarea>`;
    else if (type === 'ref') {
      let options = model.catalog.filter((x) => x.kind === reference && !x.archived);
      if (key === 'Main Spell')
        options = options.filter((x) => x.payload.School === payload.system_id);
      input = `<select data-owner-field="${escape(key)}"><option value="">— 尚未指定 —</option>${options.map((x) => `<option value="${escape(x.id)}" ${x.id === val ? 'selected' : ''}>${escape(short(x.payload))}</option>`).join('')}</select>`;
    } else if (type === 'boolean')
      input = `<select data-owner-field="${escape(key)}"><option value="TRUE" ${val === 'TRUE' ? 'selected' : ''}>是</option><option value="FALSE" ${val !== 'TRUE' ? 'selected' : ''}>否</option></select>`;
    else if (type === 'exclusive')
      input = `<select data-owner-field="${escape(key)}"><option value="" ${!val ? 'selected' : ''}>非專屬</option><option value="${escape(val || 'Exclusive')}" ${val ? 'selected' : ''}>專屬</option></select>`;
    else if (type === 'weaponType')
      input = `<select data-owner-field="${escape(key)}">${['主武器 Main Weapon', '重型武器 Heavy Weapon', '副武器 Sidearm', '非武器 Non-weapon'].map((x) => `<option ${x === val ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
    else
      input = `<input data-owner-field="${escape(key)}" value="${escape(val)}" maxlength="${key === 'Speed' ? 20 : 1000}">`;
    return `<label class="${type === 'area' ? 'wide' : ''}"><span>${escape(label)}</span>${input}</label>`;
  }
  function editSchoolArtwork(current) {
    const art = current.payload.artwork || {};
    $('#ownerContentForm fieldset').insertAdjacentHTML(
      'beforeend',
      `<fieldset class="owner-school-art"><legend>法源道插畫</legend>
      <p class="owner-help">使用已收錄的橫向 PNG 檔名。清空檔名後會顯示勢力背景圖樣。裁切焦點以左上角為 0%，中央為 50%。</p>
      <div class="owner-fields">
        <label class="wide"><span>插畫檔名</span><input data-artwork="image_ref" placeholder="school-name.png" maxlength="84" value="${escape(art.image_ref)}"></label>
        <label class="wide"><span>替代文字</span><input data-artwork="alt" maxlength="160" value="${escape(art.alt)}"></label>
        <label class="wide"><span>圖說（選填）</span><input data-artwork="caption" maxlength="240" value="${escape(art.caption)}"></label>
        ${[
          ['focal_x', '水平焦點（%）'],
          ['focal_y', '垂直焦點（%）'],
        ]
          .map(
            ([key, label]) =>
              `<label><span>${label}</span><input data-artwork="${key}" type="number" min="0" max="100" step="1" placeholder="50" value="${escape(art[key])}"></label>`,
          )
          .join('')}
      </div><div class="owner-art-preview" role="status"></div></fieldset>`,
    );
    const preview = $('.owner-art-preview');
    const renderPreview = () => {
      const imageArea = document.createElement('div');
      imageArea.className = 'owner-art-frame';
      const status = document.createElement('p');
      status.textContent = !art.image_ref
        ? '使用勢力背景圖樣'
        : schoolArtworkPath(art.image_ref)
          ? '正在載入插畫'
          : '請輸入橫向 PNG 的檔名';
      preview.replaceChildren(imageArea, status);
      mountSchoolArtwork(imageArea, art, {
        onStatus: (loaded) => {
          status.textContent = loaded ? '裁切預覽' : '找不到插畫，將顯示勢力背景圖樣';
        },
      });
    };
    $$('[data-artwork]').forEach((input) => {
      input.oninput = () => {
        const key = input.dataset.artwork;
        const value = input.value.trim();
        if (input.type === 'number' && value === '') delete art[key];
        else art[key] = input.type === 'number' ? input.valueAsNumber : value;
        current.payload.artwork = art;
        changed(current);
        renderPreview();
      };
    });
    renderPreview();
  }
  function renderCatalogRecords() {
    const container = $('.owner-records');
    if (!container) return;
    const { query, archived, status, order, selected } = catalogView();
    const search = query.trim().toLocaleLowerCase();
    const originals = model.catalog.filter((item) => item.kind === kind);
    const existing = new Set(originals.map(recordKey));
    const list = [
      ...originals,
      ...[...drafts.values()].filter(
        (item) => item.kind === kind && !existing.has(recordKey(item)),
      ),
    ].filter((item) => {
      const draft = drafts.get(recordKey(item));
      const payload = draft?.payload ?? item.payload;
      const availability = selectionStatus(item);
      return (
        Boolean(item.archived) === archived &&
        (!status ||
          (status === 'draft'
            ? draft
            : status === 'open'
              ? availability === '開放新選'
              : availability && availability !== '開放新選')) &&
        (!search ||
          item.id.toLocaleLowerCase().includes(search) ||
          JSON.stringify(payload).toLocaleLowerCase().includes(search))
      );
    });
    if (order !== 'default')
      list.sort((a, b) => {
        const byName = nameOrder.compare(
          short((drafts.get(recordKey(a)) ?? a).payload),
          short((drafts.get(recordKey(b)) ?? b).payload),
        );
        return (order === 'desc' ? -byName : byName) || nameOrder.compare(a.id, b.id);
      });
    const scrollTop = container.scrollTop;
    container.innerHTML =
      list
        .map((item) => {
          const draft = drafts.get(recordKey(item));
          const payload = draft?.payload ?? item.payload;
          const status =
            selectionStatus(item) ||
            payload['Action Type'] ||
            payload.Title ||
            payload['Weapon Type'] ||
            kinds[kind][0];
          return `<button type="button" data-owner-record="${escape(item.id)}" class="owner-record ${selected === item.id ? 'active' : ''}" aria-pressed="${selected === item.id}"><span class="owner-record-icon" aria-hidden="true">${kinds[kind][1]}</span><span><strong>${escape(short(payload))}</strong><small>${escape(status)}${draft ? ' · 尚未儲存' : ''}</small></span></button>`;
        })
        .join('') || '<p class="owner-empty">沒有符合的條目</p>';
    container.scrollTop = scrollTop;
    $('#ownerResultCount').textContent = list.length + ' 項';
    $$('[data-owner-record]').forEach((button) => {
      button.onclick = () => {
        if (busy) return;
        catalogView().selected = button.dataset.ownerRecord;
        renderCatalogEditor();
        renderCatalogRecords();
        $(`[data-owner-record="${CSS.escape(button.dataset.ownerRecord)}"]`)?.focus();
      };
    });
  }
  function paintCatalog() {
    const filters = catalogView();
    $('#ownerBody').innerHTML =
      `<div class="owner-catalog-bar"><div class="owner-kinds">${Object.entries(kinds)
        .map(
          ([k, [name, icon]]) =>
            `<button data-owner-kind="${k}" class="${k === kind ? 'active' : ''}" aria-pressed="${k === kind}">${icon} ${name}</button>`,
        )
        .join(
          '',
        )}</div><button id="ownerExport">匯出典籍 JSON</button></div><div class="owner-workspace"><aside class="owner-index"><div class="owner-index-tools">
      <label>搜尋典籍<input id="ownerSearch" type="search" placeholder="名稱、內容或 ID" value="${escape(filters.query)}"></label>
      <div class="owner-filter-grid"><label>狀態<select id="ownerCatalogStatus"><option value="">全部</option><option value="draft">有草稿</option>${['class', 'school'].includes(kind) ? '<option value="open">開放新選</option><option value="closed">暫停新選</option>' : ''}</select></label>
      <label>排序<select id="ownerCatalogOrder"><option value="default">典籍順序</option><option value="asc">名稱升序</option><option value="desc">名稱降序</option></select></label></div>
      <div class="owner-index-meta"><label><input id="ownerArchived" type="checkbox" ${filters.archived ? 'checked' : ''}> 已刪除</label><span id="ownerResultCount" role="status"></span></div><button id="ownerNew" class="owner-add">＋ 新增${kinds[kind][0]}</button></div><div class="owner-records"></div></aside><div id="ownerEditor" class="owner-editor"></div></div>`;
    for (const button of $$('[data-owner-kind]')) {
      button.onclick = () => {
        kind = button.dataset.ownerKind;
        paintCatalog();
        $(`[data-owner-kind="${kind}"]`).focus();
      };
    }
    $('#ownerSearch').oninput = (event) => {
      filters.query = event.target.value;
      renderCatalogRecords();
    };
    for (const [id, key] of [
      ['#ownerCatalogOrder', 'order'],
      ['#ownerCatalogStatus', 'status'],
    ]) {
      $(id).value = filters[key];
      $(id).onchange = (event) => {
        filters[key] = event.target.value;
        renderCatalogRecords();
      };
    }
    $('#ownerArchived').onchange = (event) => {
      filters.archived = event.target.checked;
      if (filters.archived && filters.status !== '')
        filters.status = $('#ownerCatalogStatus').value = '';
      renderCatalogRecords();
    };
    $('#ownerNew').onclick = () => {
      const payload = { system_id: kind + '_' + newId() };
      for (const [key, , type] of schemas[kind])
        payload[key] =
          type === 'boolean' ? 'TRUE' : type === 'weaponType' ? '主武器 Main Weapon' : '';
      const item = { kind, id: payload.system_id, payload, version: null, archived: 0 };
      filters.selected = item.id;
      filters.archived = $('#ownerArchived').checked = false;
      drafts.set(recordKey(item), item);
      renderCatalogRecords();
      renderCatalogEditor();
      $('#ownerEditor [data-owner-field]')?.focus();
    };
    $('#ownerExport').onclick = () => {
      const content = {
        format: 'oria-owner-catalog-v1',
        exportedAt: new Date().toISOString(),
        items: model.catalog,
      };
      const blob = new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }),
        url = URL.createObjectURL(blob),
        a = document.createElement('a');
      a.href = url;
      a.download = 'oria-catalog-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify('已匯出典籍。這份 JSON 不包含角色及筆記；完整 D1 備份仍使用維護工具。');
    };
    renderCatalogRecords();
    renderCatalogEditor();
  }
  function renderCatalogEditor() {
    const filters = catalogView();
    const key = kind + ':' + filters.selected;
    const original = model.catalog.find((item) => recordKey(item) === key);
    const draft = drafts.get(key);
    const dirty = Boolean(draft);
    const current = draft ?? (original && structuredClone(original));
    const stale = dirty && (original?.version ?? null) !== current.version;
    if (!current) {
      $('#ownerEditor').innerHTML =
        `<div class="owner-editor-empty"><span>${kinds[kind][1]}</span><h2>選擇一項${kinds[kind][0]}</h2><p>在左側選取內容，或建立新的條目。</p><p>已被使用的關聯受到保護；刪除可復原。</p></div>`;
      return;
    }
    $('#ownerEditor').innerHTML =
      `<form id="ownerContentForm"><div class="owner-editor-heading"><div><p class="owner-eyebrow">${current.version === null ? 'NEW ENTRY' : 'EDIT ARCHIVE'}</p><h2>${escape(short(current.payload))}</h2></div><span id="ownerDirty" class="owner-save-status">${dirty ? '尚未儲存' : current.archived ? '已刪除' : '已儲存'}</span></div><div class="owner-id">固定 ID · ${escape(current.id)}</div>${stale ? '<p class="owner-notice">伺服器已有新版本。這份草稿已保留，可以核對內容或放棄草稿後讀取最新版本。</p>' : ''}${current.archived ? '<div class="owner-notice">此內容已從典籍隱藏，可在下方復原。</div>' : '<p class="owner-help">名稱與效果文字可直接修改；已被引用的職業、法源道及核心法術關聯需另行遷移。效果文字不會自動重算角色數值。</p>'}<fieldset ${current.archived ? 'disabled' : ''}><div class="owner-fields">${schemas[kind].map((f) => field(f, current.payload)).join('')}</div></fieldset><div class="owner-actions">${current.archived ? '<button type="button" id="ownerRestore" data-owner-write>復原內容</button>' : '<button type="submit" class="owner-primary">儲存變更</button>'}${current.version !== null && !current.archived ? '<button type="button" id="ownerArchive" class="owner-danger" data-owner-write>刪除內容</button>' : ''}<button type="button" id="ownerDiscardDraft" ${dirty ? '' : 'hidden'}>放棄草稿</button><small>草稿保留於此分頁，重新整理會清除。</small></div></form>`;
    if (current.currentDisplay && !current.archived) {
      const fields = {
        class: '職業介紹與已解鎖能力條文',
        school: '法源道介紹與被動能力條文',
        spell: '名稱、行動成本、目標與法術條文',
      }[kind];
      $('#ownerContentForm fieldset').insertAdjacentHTML(
        'beforebegin',
        `<p class="owner-notice">玩家介面的${fields}以 CURRENT v${escape(current.currentDisplay)} 為準。此處保留典籍原欄位供管理及校對。</p>`,
      );
    }
    if (current.version !== null && selectionStatus(current)) {
      const enabled = current.enabled !== false;
      $('#ownerContentForm fieldset').insertAdjacentHTML(
        'beforebegin',
        `<section class="owner-availability"><div><strong>開放狀態</strong><p>${escape(selectionStatus(current))}</p></div><button type="button" id="ownerAvailability" data-owner-write>${enabled ? '停用新選與新習得' : '重新開放'}</button></section>`,
      );
      $('#ownerAvailability').onclick = () => {
        if (drafts.has(key)) return error(new Error('請先儲存或放棄這筆草稿，再調整開放狀態。'));
        return write(
          '/api/owner/content/availability',
          { kind, id: current.id, version: current.version, enabled: !enabled },
          enabled ? '已停用新選與新習得。' : '已更新此條目的開放狀態。',
          ({ version }) => saveCatalogItem({ ...current, enabled: !enabled, version }),
        );
      };
    }
    if (kind === 'beliefs' && current.currentLabels && !current.archived) {
      const labels = current.currentLabels;
      $('#ownerContentForm fieldset').insertAdjacentHTML(
        'beforebegin',
        `<section class="owner-availability owner-belief-source"><div><strong>v1.1 規則表</strong><dl>${beliefLabels.map(([source, , label]) => `<div><dt>${label}</dt><dd>${escape(labels[source] || '—')}</dd></div>`).join('')}</dl></div><button type="button" id="ownerCopyBeliefLabels">帶入 v1.1 名稱與尊稱</button></section>`,
      );
      $('#ownerCopyBeliefLabels').onclick = () => {
        for (const [source, key] of beliefLabels) {
          const input = $(`[data-owner-field="${key}"]`);
          input.value = labels[source] ?? '';
          current.payload[key] = input.value;
        }
        changed(current);
      };
    }
    if (kind === 'school') editSchoolArtwork(current);
    $$('[data-owner-field]').forEach(
      (el) =>
        (el.oninput = () => {
          current.payload[el.dataset.ownerField] = el.value;
          changed(current);
        }),
    );
    $('#ownerDiscardDraft').onclick = () => {
      if (!confirm('放棄這筆草稿？')) return;
      drafts.delete(key);
      if (!original) filters.selected = null;
      renderCatalogRecords();
      renderCatalogEditor();
      ($('#ownerEditor [data-owner-field]') ?? $('#ownerNew')).focus();
    };
    const submit = $('#ownerContentForm button[type="submit"]');
    if (submit) submit.disabled = stale;
    $('#ownerContentForm').onsubmit = (e) => {
      e.preventDefault();
      if (stale) return;
      const payload = { ...current.payload };
      if (kind === 'school' && !payload.artwork?.image_ref) delete payload.artwork;
      return write(
        '/api/owner/content',
        { kind, id: current.id, version: current.version, payload },
        '內容已儲存；玩家重新整理後即可看到。',
        ({ version }) => saveCatalogItem({ ...current, payload, version }),
      );
    };
    const archive = (flag) => {
      if (drafts.has(key)) return error(new Error('請先儲存或放棄這筆草稿，再變更封存狀態。'));
      if (flag && !confirm('刪除「' + short(current.payload) + '」？可從已刪除區復原。')) return;
      return write(
        '/api/owner/content/archive',
        { kind, id: current.id, version: current.version, archived: flag },
        flag ? '已移到已刪除區' : '內容已復原',
        ({ version }) => {
          saveCatalogItem({ ...current, version, archived: flag });
          filters.selected = null;
        },
      );
    };
    if ($('#ownerArchive')) $('#ownerArchive').onclick = () => archive(true);
    if ($('#ownerRestore')) $('#ownerRestore').onclick = () => archive(false);
  }
  function campaignOptions() {
    return model.campaigns
      .map(
        (c) =>
          `<option value="${escape(c.id)}" ${campaignId === c.id ? 'selected' : ''}>${escape(c.name)}${c.active ? '（啟用中）' : ''}</option>`,
      )
      .join('');
  }
  const memberViews = new Map();
  function paintMembers() {
    if (!memberViews.has(campaignId))
      memberViews.set(campaignId, {
        query: '',
        role: '',
        order: 'email',
        edits: new Map(),
        email: '',
        inviteRole: 'player',
      });
    const filters = memberViews.get(campaignId);
    $('#ownerBody').innerHTML =
      `<div class="owner-section-title"><p class="owner-eyebrow">KEEPERS & COMPANIONS</p><h2>玩家與權限</h2><p>每個戰役獨立授權。DM 不會自動取得這個管理後台。</p></div><label class="owner-campaign-filter">管理戰役<select id="ownerMemberCampaign">${campaignOptions()}</select></label><form id="ownerInvite" class="owner-invite"><label>Google 帳號電郵<input id="ownerInviteEmail" type="email" required placeholder="player@gmail.com" maxlength="254" value="${escape(filters.email)}"></label><label>權限<select id="ownerInviteRole"><option value="player">玩家</option><option value="dm">DM</option></select></label><button type="submit" class="owner-primary" ${!campaignId ? 'disabled' : ''}>新增授權</button></form><div class="owner-notice">新增授權後，請對方重新登入認領；不會自動寄信。若 Google OAuth 仍在測試中，也需加入 Test users。撤銷權限後仍可唯讀查看公開角色卡，角色與筆記會保留。</div>
      <div class="owner-member-filters"><label>搜尋電郵<input id="ownerMemberSearch" type="search" value="${escape(filters.query)}"></label><label>權限篩選<select id="ownerMemberRoleFilter"><option value="">全部</option><option value="player">玩家</option><option value="dm">DM</option><option value="draft">有草稿</option></select></label><label>排序<select id="ownerMemberOrder"><option value="email">電郵升序</option><option value="reverse">電郵降序</option><option value="pending">未認領優先</option></select></label><span id="ownerMemberCount" role="status"></span></div><div class="owner-member-list"></div>`;
    $('#ownerMemberCampaign').onchange = (e) => {
      campaignId = e.target.value;
      paintMembers();
      $('#ownerMemberCampaign').focus();
    };
    $('#ownerInviteEmail').oninput = (event) => {
      filters.email = event.target.value;
    };
    $('#ownerInviteRole').value = filters.inviteRole;
    $('#ownerInviteRole').onchange = (event) => {
      filters.inviteRole = event.target.value;
    };
    $('#ownerInvite').onsubmit = (e) => {
      e.preventDefault();
      const email = filters.email.trim().toLowerCase();
      if (model.members.some((m) => m.campaign_id === campaignId && m.email === email))
        return error(new Error('此帳號已有權限，請在下方修改。'));
      return write(
        '/api/owner/member',
        { campaignId, email, role: filters.inviteRole, id: null, version: null },
        '已新增授權，請玩家重新登入。',
        () => {
          filters.email = '';
        },
      );
    };
    function renderMembers() {
      const query = filters.query.trim().toLowerCase();
      const members = model.members.filter(
        (m) =>
          m.campaign_id === campaignId &&
          m.email.toLowerCase().includes(query) &&
          (!filters.role ||
            (filters.role === 'draft' ? filters.edits.has(m.id) : m.role === filters.role)),
      );
      members.sort(
        (a, b) =>
          (filters.order === 'pending' ? Number(a.claimed) - Number(b.claimed) : 0) ||
          (filters.order === 'reverse' ? -1 : 1) * nameOrder.compare(a.email, b.email),
      );
      $('#ownerMemberCount').textContent = members.length + ' 項';
      $('.owner-member-list').innerHTML =
        members
          .map((m, i) => {
            const change = filters.edits.get(m.id);
            const role = change?.role ?? m.role;
            const stale = change && change.version !== m.version;
            return `<section class="owner-member"><div class="owner-avatar" aria-hidden="true">${m.role === 'dm' ? '♜' : '◈'}</div><div class="owner-member-info"><strong>${escape(m.email)}</strong><small>${m.claimed ? '已登入認領' : '等待首次登入'}<span data-member-dirty="${i}">${stale ? ' · 版本已更新，請放棄草稿後重選' : change ? ' · 尚未儲存' : ''}</span></small></div><label class="owner-role-label"><span class="sr-only">${escape(m.email)} 的權限</span><select data-owner-role="${i}"><option value="player" ${role === 'player' ? 'selected' : ''}>玩家</option><option value="dm" ${role === 'dm' ? 'selected' : ''}>DM</option></select></label><button data-member-save="${i}" data-owner-write ${!change || stale ? 'disabled' : ''}>儲存</button><button data-member-discard="${i}" ${change ? '' : 'hidden'}>放棄草稿</button><button data-member-remove="${i}" class="owner-danger" data-owner-write>撤銷權限</button></section>`;
          })
          .join('') || '<p class="owner-empty">沒有符合的授權名單。</p>';
      members.forEach((m, i) => {
        const select = $(`[data-owner-role="${i}"]`),
          save = $(`[data-member-save="${i}"]`),
          discard = $(`[data-member-discard="${i}"]`),
          status = $(`[data-member-dirty="${i}"]`);
        select.onchange = () => {
          const version = filters.edits.get(m.id)?.version ?? m.version;
          if (version === m.version && select.value === m.role) filters.edits.delete(m.id);
          else filters.edits.set(m.id, { role: select.value, version });
          const dirty = filters.edits.has(m.id);
          const stale = dirty && version !== m.version;
          save.disabled = !dirty || stale;
          discard.hidden = !dirty;
          status.textContent = stale
            ? ' · 版本已更新，請放棄草稿後重選'
            : dirty
              ? ' · 尚未儲存'
              : '';
          if (!dirty && filters.role === 'draft') renderMembers();
        };
        save.onclick = () => {
          const change = filters.edits.get(m.id);
          if (!change) return;
          return write(
            '/api/owner/member',
            { campaignId, email: m.email, id: m.id, ...change },
            '權限已更新，該帳號需要重新登入。',
            () => {
              filters.edits.delete(m.id);
            },
          );
        };
        discard.onclick = () => {
          filters.edits.delete(m.id);
          renderMembers();
        };
        $(`[data-member-remove="${i}"]`).onclick = () => {
          if (confirm('撤銷 ' + m.email + ' 在此戰役的權限？角色及私人筆記會保留。'))
            return write(
              '/api/owner/member',
              { campaignId, email: m.email, id: m.id, version: m.version, role: 'reader' },
              '已撤銷授權，保留唯讀公開卡權限。',
              () => {
                filters.edits.delete(m.id);
              },
            );
        };
      });
    }
    $('#ownerMemberSearch').oninput = (e) => {
      filters.query = e.target.value;
      renderMembers();
    };
    for (const [id, key] of [
      ['#ownerMemberRoleFilter', 'role'],
      ['#ownerMemberOrder', 'order'],
    ]) {
      $(id).value = filters[key];
      $(id).onchange = (e) => {
        filters[key] = e.target.value;
        renderMembers();
      };
    }
    renderMembers();
  }
  function paintCampaigns() {
    const campaigns = [
      ...model.campaigns,
      ...[...campaignDrafts.values()].filter((c) => c.version === null),
    ];
    $('#ownerBody').innerHTML =
      `<div class="owner-section-title"><p class="owner-eyebrow">WORLDS IN MOTION</p><h2>戰役典藏</h2><p>編輯戰役名稱與介紹。啟用／停用仍在 DM 管理中操作。</p></div><div class="owner-campaign-list">${campaigns.map((c) => `<button data-owner-campaign="${escape(c.id)}" aria-pressed="${c.id === campaignDraft}"><strong>${escape(campaignDrafts.get(c.id)?.name || c.name || '新戰役')}</strong><small>${campaignDrafts.has(c.id) ? '尚未儲存' : c.active ? '啟用中' : '未啟用'}</small></button>`).join('')}<button id="ownerNewCampaign">＋ 新增戰役</button></div><div id="ownerCampaignEditor"></div>`;
    for (const button of $$('[data-owner-campaign]')) {
      button.onclick = () => {
        campaignDraft = button.dataset.ownerCampaign;
        paintCampaigns();
      };
    }
    $('#ownerNewCampaign').onclick = () => {
      campaignDraft = 'campaign_' + newId();
      campaignDrafts.set(campaignDraft, {
        id: campaignDraft,
        name: '',
        name_en: '',
        intro: '',
        version: null,
      });
      paintCampaigns();
      $('#ownerCampaignName').focus();
    };
    const original = model.campaigns.find((entry) => entry.id === campaignDraft);
    const draft = campaignDrafts.get(campaignDraft);
    const current = draft ?? (original && { ...original });
    if (!current) return;
    const stale = draft && (original?.version ?? null) !== current.version;
    $('#ownerCampaignEditor').innerHTML =
      `<form id="ownerCampaignForm" class="owner-editor">${stale ? '<p class="owner-notice">伺服器已有較新版本。草稿仍保留，可核對或放棄草稿。</p>' : ''}<div class="owner-fields"><label>中文名稱<input id="ownerCampaignName" data-campaign-field="name" required maxlength="150" value="${escape(current.name)}"></label><label>英文名稱<input id="ownerCampaignEnglish" data-campaign-field="name_en" maxlength="200" value="${escape(current.name_en)}"></label><label class="wide">戰役介紹<textarea id="ownerCampaignIntro" data-campaign-field="intro" rows="10" maxlength="50000">${escape(current.intro)}</textarea></label></div><div class="owner-actions"><button type="submit" class="owner-primary" ${stale ? 'disabled' : ''}>儲存戰役</button><button type="button" id="ownerDiscardCampaign" ${draft ? '' : 'hidden'}>放棄草稿</button><small id="ownerCampaignDraftStatus" role="status">${draft ? '尚未儲存' : '已儲存'}</small></div></form>`;
    for (const field of $$('[data-campaign-field]')) {
      field.oninput = () => {
        current[field.dataset.campaignField] = field.value;
        campaignDrafts.set(current.id, current);
        $('#ownerDiscardCampaign').hidden = false;
        $('#ownerCampaignDraftStatus').textContent = '尚未儲存';
        $(`[data-owner-campaign="${CSS.escape(current.id)}"] small`).textContent = '尚未儲存';
      };
    }
    $('#ownerDiscardCampaign').onclick = () => {
      if (!confirm('放棄這份戰役草稿？')) return;
      campaignDrafts.delete(current.id);
      paintCampaigns();
    };
    $('#ownerCampaignForm').onsubmit = (event) => {
      event.preventDefault();
      if (stale) return;
      const { id, version, name, name_en, intro } = current;
      return write(
        '/api/owner/campaign',
        { id, version, name, name_en, intro },
        '戰役已儲存。',
        () => {
          campaignDrafts.delete(id);
        },
      );
    };
  }
  function paintAudit() {
    $('#ownerBody').innerHTML =
      `<div class="owner-section-title"><p class="owner-eyebrow">THE RECORD REMAINS</p><h2>變更紀錄</h2><p>最近 100 次管理操作。保留修改前後內容，方便核對及復原。</p></div><div class="owner-notice">典籍刪除可從「已刪除」區復原。此處是操作紀錄；完整角色、筆記及資料庫備份仍使用既有維護工具。</div><div class="owner-audit-list">${model.audit.map((a) => `<details class="owner-audit"><summary><span>${escape(actions[a.action] || a.action)}</span><strong>${escape(a.target)}</strong><time>${escape(new Date(a.created_at).toLocaleString('zh-HK', { timeZone: 'Asia/Hong_Kong' }))}</time></summary><div class="owner-diff"><section><h3>修改前</h3><pre>${escape(a.before_json ? JSON.stringify(JSON.parse(a.before_json), null, 2) : '—')}</pre></section><section><h3>修改後</h3><pre>${escape(a.after_json ? JSON.stringify(JSON.parse(a.after_json), null, 2) : '—')}</pre></section></div></details>`).join('') || '<p class="owner-empty">尚未有後台變更。</p>'}</div>`;
  }
  function showLoadError(e) {
    if ([401, 403].includes(e.status)) {
      reopenOwnerConsole = null;
      drafts.clear();
      campaignDrafts.clear();
      memberViews.clear();
    }
    dialog.innerHTML = `<div class="owner-empty"><h2>無法開啟管理室</h2><p>${escape(e.message)}</p><button id="ownerErrorClose">關閉</button></div>`;
    $('#ownerErrorClose').onclick = () => dialog.close();
    return false;
  }
  reopenOwnerConsole = async () => {
    dialog.innerHTML = '<p class="owner-empty">正在開啟典藏管理室…</p>';
    dialog.showModal();
    dialog.oncancel = (e) => {
      if (busy) e.preventDefault();
    };
    try {
      await load();
      if (dialog.open) paint();
    } catch (e) {
      showLoadError(e);
    }
  };
  return reopenOwnerConsole();
}
