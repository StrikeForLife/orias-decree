import { fail } from './auth.mjs';
import { integer } from './game.mjs';

const core = {
  ap: 'ap',
  ba: 'ba',
  reaction: 'reaction',
  attack: 'attack_quota',
  cast: 'cast_quota',
  move: 'move_quota',
};
const utility = {
  shove: '推撞',
  grapple: '擒抱',
  disengage: '撤離',
  dodge: '迴避',
  help: '協助',
  hide: '躲藏',
  search: '搜尋',
  escape: '掙脫',
};
export const resourceLabels = {
  ap: 'AP',
  ba: 'BA',
  reaction: '反應',
  attack: '攻擊名額',
  cast: '施法名額',
  move: '移動名額',
  ...utility,
  prayer: '祈願名額',
};
const shortcuts = {
  attack: ['普通攻擊', { ap: 1, attack: 1 }],
  cast: ['普通施法', { ap: 1, cast: 1 }],
  move: ['移動', { ap: 1, move: 1 }],
  dash: ['疾跑', { ap: 2, move: 1 }],
  ba: ['一般 BA', { ba: 1 }],
  reaction: ['一般反應', { reaction: 1 }],
  ...Object.fromEntries(
    Object.entries(utility).map(([key, label]) => [key, [label, { ap: 1, [key]: 1 }]]),
  ),
};
export const shortcutOptions = Object.entries(shortcuts).map(([id, [label, costs]]) => ({
  id,
  label,
  costs,
}));

export function readRoundResources(row, saved) {
  const qualified =
    row.round > 1 ||
    Boolean(
      row.opening_override ??
        (row.initiative_total !== null && row.initiative_total >= row.initiative_dc),
    );
  return Object.fromEntries(
    Object.keys(resourceLabels).map((key) => {
      const base =
        key === 'reaction'
          ? 1
          : row.phase === 'initiative'
            ? 0
            : key === 'ap'
              ? qualified
                ? 2
                : 0
              : Number(qualified);
      const { extra = 0, used = 0, correction = 0 } = saved[key] ?? {};
      const remaining = core[key] ? row[core[key]] : base + extra - used + correction;
      return [key, { base, extra, used, correction: remaining - base - extra + used, remaining }];
    }),
  );
}

export function parseResourceChange(body) {
  if (typeof body.characterId !== 'string' || !body.characterId || body.characterId.length > 150)
    fail(400, '缺少參戰角色');
  if (body.action === 'shortcut') {
    if (!Object.hasOwn(shortcuts, body.shortcut)) fail(400, '快捷行動無效');
    return { characterId: body.characterId, shortcut: body.shortcut };
  }
  if (
    !Object.hasOwn(resourceLabels, body.resource) ||
    body.resource === 'prayer' ||
    !['grant', 'spend', 'refund', 'correct'].includes(body.mode)
  )
    fail(400, '資源操作無效');
  const amount = integer(body.amount, body.mode === 'correct' ? -100000 : 1, 100000);
  if (!amount) fail(400, '資源調整不能為零');
  return { characterId: body.characterId, resource: body.resource, mode: body.mode, amount };
}

export function applyBattleResources(member, phase, change) {
  const next = structuredClone(member.resourceDetails);
  const adjust = (key, mode, amount) => {
    const value = next[key];
    if (mode === 'spend' && amount > value.remaining) fail(409, `${resourceLabels[key]} 不足`);
    if (mode === 'refund' && amount > value.used)
      fail(409, `${resourceLabels[key]} 退還不能超過已用數量`);
    if (mode === 'grant') value.extra += amount;
    if (mode === 'spend') value.used += amount;
    if (mode === 'refund') value.used -= amount;
    if (mode === 'correct') value.correction += amount;
    value.remaining = value.base + value.extra - value.used + value.correction;
    if (
      ![value.extra, value.used, value.correction, value.remaining].every(Number.isSafeInteger) ||
      value.remaining < 0 ||
      value.remaining > 100000
    )
      fail(409, '調整後的剩餘資源超出範圍');
  };
  if (change.costs) {
    for (const [key, amount] of Object.entries(change.costs)) adjust(key, 'spend', amount);
    return next;
  }
  if (change.action === 'shortcut') {
    if (member.hp <= 0) fail(409, '生命不大於零時，例外行動請用個別調整記錄');
    if (phase !== 'allies' && change.shortcut !== 'reaction')
      fail(409, '一般主動行動須於己方階段使用');
    for (const [key, amount] of Object.entries(shortcuts[change.shortcut][1]))
      adjust(key, 'spend', amount);
    return next;
  }
  adjust(change.resource, change.mode, change.amount);
  return next;
}

export function resourceWrite(next, prepared, prayer) {
  return {
    balances: Object.keys(core).map((key) => next[key].remaining),
    log: JSON.stringify({
      ...Object.fromEntries(
        Object.entries(next).map(([key, value]) => [
          key,
          { extra: value.extra, used: value.used, correction: value.correction },
        ]),
      ),
      ...(prepared && { prepared }),
      ...(prayer && { battlePrayer: prayer }),
    }),
  };
}
