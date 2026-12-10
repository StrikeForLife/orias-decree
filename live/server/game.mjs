import { fail } from './auth.mjs';
import {
  applyDamage,
  applyHealthLoss,
  combinedDamage,
  completeWoundCare,
  deathSaves,
  growthBudget,
  isDead,
  pickableSpells,
  recordDeathSave,
  replaceTempHp,
  resetDeathSaves,
  schoolSelectionOpen,
  spellCapacity,
} from '../../dist/rules.mjs';
export const splitIds = (x) =>
  String(x || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
export const attrs = [
  'Strength',
  'Dexterity',
  'Constitution',
  'Intelligence',
  'Wisdom',
  'Charisma',
];
export function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(400, '數值超出允許範圍');
  return value;
}
export function text(value, max = 30000) {
  if (typeof value !== 'string' || value.length > max) fail(400, '文字格式或長度無效');
  return value;
}
export function restCommand(duration) {
  if (duration === undefined || duration === 'long') return { kind: 'rest' };
  if (duration === 'short') return { kind: 'rest', duration };
  fail(400, '休息種類無效');
}
export function applyResource(state, sheet, command) {
  const s = structuredClone(state);
  switch (command.kind) {
    case 'damage': {
      if (command.parts !== undefined && command.amount !== undefined)
        fail(400, '請選擇單一傷害值或分項傷害');
      const amount =
        command.parts === undefined
          ? integer(command.amount, 1, 100000)
          : combinedDamage(command.parts);
      if (amount === null) fail(400, '傷害分項無效；相同類型只列一次');
      if (typeof command.exempt !== 'boolean') fail(400, '缺少傷口判定設定');
      if (command.critical !== undefined && typeof command.critical !== 'boolean')
        fail(400, '暴擊設定無效');
      applyDamage(
        s,
        integer(Number(sheet['Max Health']), 1, 100000),
        amount,
        command.exempt,
        command.critical,
      );
      break;
    }
    case 'temp': {
      if (command.mode !== undefined && !['replace', 'consume'].includes(command.mode))
        fail(400, '臨時生命操作無效');
      const amount = integer(command.amount, command.mode === undefined ? -100000 : 0, 100000);
      if (command.mode === 'consume' || amount < 0)
        replaceTempHp(s, Math.max(0, s.temp - Math.abs(amount)), s.tempSource);
      else
        replaceTempHp(
          s,
          amount,
          command.source === undefined
            ? '手動記錄'
            : text(command.source, 120).trim() || '手動記錄',
        );
      break;
    }
    case 'pray':
      if (
        typeof command.beliefId !== 'string' ||
        !splitIds(sheet.Beliefs).includes(command.beliefId)
      )
        fail(400, '只能向角色目前的信仰祈禱');
      if (s.will < 1) fail(409, '沒有足夠意志');
      s.will--;
      break;
    case 'prayerResult':
      break;
    case 'settle': {
      const i = integer(command.index, 0, s.wounds.length - 1),
        [w] = s.wounds.splice(i, 1);
      applyHealthLoss(s, integer(Number(sheet['Max Health']), 1, 100000), integer(w, 1, 100000));
      break;
    }
    case 'stop':
    case 'stabilize':
      if (isDead(s)) fail(409, '止傷不能復活死者');
      if (command.kind === 'stabilize' && s.hp > 0) fail(409, '目前角色沒有昏迷');
      completeWoundCare(s, integer(Number(sheet['Max Health']), 1, 100000));
      break;
    case 'deathSave':
      if (isDead(s) || s.hp > 0 || deathSaves(s).stable) fail(409, '角色目前無須進行死亡豁免');
      recordDeathSave(s, integer(command.roll, 1, 20));
      break;
    case 'adjust': {
      const dead = isDead(s);
      if (
        command.hp === undefined &&
        command.will === undefined &&
        command.exhaustion === undefined
      )
        fail(400, '缺少資源調整');
      if (command.hp !== undefined) {
        if (dead && command.hp > 0) fail(409, '不能以資源調整復活死者');
        const down = s.hp <= 0;
        s.hp = integer(command.hp, -100000, resourceMaximum(sheet, 'Max Health'));
        if (down && s.hp > 0) resetDeathSaves(s);
      }
      if (command.will !== undefined)
        s.will = integer(command.will, 0, resourceMaximum(sheet, 'Max Willpower'));
      if (command.exhaustion !== undefined) {
        s.exhaustion = integer(command.exhaustion, 0, 6);
        if (dead || s.exhaustion === 6) s.dead = true;
      }
      break;
    }
    case 'rest': {
      const rest = restCommand(command.duration);
      if (isDead(s)) break;
      s.restUses = { ...s.restUses, per_short_rest: {} };
      if (rest.duration !== 'short') {
        s.restUses.per_long_rest = {};
        s.hp = resourceMaximum(sheet, 'Max Health');
        s.will = resourceMaximum(sheet, 'Max Willpower');
        replaceTempHp(s, 0);
        s.wounds = [];
        s.exhaustion = Math.max(0, (s.exhaustion ?? 0) - 1);
        resetDeathSaves(s);
      }
      break;
    }
    default:
      fail(400, '未知角色操作');
  }
  if (!Number.isSafeInteger(s.hp) || s.wounds.length > 1000) fail(400, '角色狀態超出範圍');
  return s;
}
function resourceMaximum(sheet, key) {
  const value = Number(sheet[key]);
  if (!Number.isSafeInteger(value) || value < 0 || value > 100000)
    fail(400, '角色資源上限無效，請先核對角色資料');
  return value;
}
export function derived(sheet) {
  const level = Number(sheet.Level),
    con = Number(sheet.Constitution);
  return {
    ...sheet,
    'Max Health': String(4 + level * 8 + con * 2),
    'Armor Class': String(12 + Number(sheet.Dexterity) + Math.floor(con / 2)),
    'Spell Difficulty': String(9 + Math.ceil(level / 2) + Number(sheet.Intelligence)),
    'Max Willpower': String(
      Math.ceil(level / 4) + Math.max(Math.floor(Number(sheet.Charisma) / 2), 0),
    ),
  };
}
export function validateStats(base, growth, level, extraPoints = 0) {
  if (!base || !growth) fail(400, '缺少屬性分配');
  let cost = 0,
    gained = 0,
    fours = 0;
  for (const key of attrs) {
    const b = integer(base[key], -3, 4),
      g = integer(growth[key], 0, 8);
    cost += b + 1;
    gained += g;
    if (b === 4) fours++;
    if (b + g > 5) fail(400, '屬性不能超過 +5');
  }
  if (cost !== 14 || fours > 1 || gained > growthBudget(level, extraPoints))
    fail(400, '屬性點數分配不符合規則');
}

export function syncSpellCapacity(sheet) {
  const capacity = spellCapacity(sheet);
  if (capacity.adjustment !== null) sheet['Available Spell Slots'] = String(capacity.total);
  return capacity;
}
export function validateSpells(
  classId,
  schoolId,
  spellIds,
  slots,
  defs,
  learned = new Set(),
  retainIdentity = false,
  permitted = new Set(),
) {
  if (
    !Number.isSafeInteger(slots) ||
    slots < 1 ||
    !Array.isArray(spellIds) ||
    new Set(spellIds).size !== spellIds.length ||
    (spellIds.length > slots && spellIds.some((id) => !learned.has(id)))
  )
    fail(400, '法術名額或選擇無效');
  const school = defs.school.find(
    (entry) => entry.system_id === schoolId && entry.Class === classId,
  );
  if (!school || (!retainIdentity && !schoolSelectionOpen(defs, school)))
    fail(400, '職業或法源道未開放');
  const core = school['Main Spell'];
  const allowed = new Set(
    pickableSpells(defs, classId, schoolId, learned, retainIdentity, permitted).map(
      (entry) => entry.system_id,
    ),
  );
  if (!core || !spellIds.includes(core) || spellIds.some((id) => !allowed.has(id)))
    fail(400, '必須選擇核心法術，並符合職業候選範圍');
}
