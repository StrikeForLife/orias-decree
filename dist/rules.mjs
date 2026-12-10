/** Resolve one hit: temporary HP absorbs first; qualifying HP damage defers a rounded-down third. */
export function damage(hp, temp, max, amount, exempt = false) {
  const absorbed = Math.min(temp, amount),
    health = amount - absorbed;
  const deferred = !exempt && health * 5 >= max ? Math.floor(health / 3) : 0;
  return {
    hp: hp - health + deferred,
    temp: temp - absorbed,
    deferred,
    absorbed,
    immediate: health - deferred,
  };
}

/** Inputs are the totals per damage type after adjudicated mitigation. */
export function combinedDamage(parts) {
  if (!Array.isArray(parts) || parts.length < 1 || parts.length > 20) return null;
  const types = new Set();
  let total = 0;
  for (const part of parts) {
    const kind = typeof part?.type === 'string' ? part.type.trim().toLowerCase() : '';
    if (
      !kind ||
      kind.length > 40 ||
      types.has(kind) ||
      !Number.isFinite(part.amount) ||
      part.amount < 0
    )
      return null;
    types.add(kind);
    total += Math.floor(part.amount);
  }
  return total <= 100000 ? total : null;
}

export function deathSaves(state) {
  return state.deathSaves ?? { successes: 0, failures: 0, stable: false };
}

export function resetDeathSaves(state, stable = false) {
  state.deathSaves = { successes: 0, failures: 0, stable };
}

export function applyHealthLoss(state, max, amount, critical = false) {
  if (amount <= 0) return;
  const before = state.hp;
  state.hp -= amount;
  if (isDead(state)) return;
  // An expiring wound is its own damage event, even when the original hit was critical.
  if (amount >= max + Math.max(before, 0)) {
    state.dead = true;
  } else if (before <= 0) {
    if (deathSaves(state).stable) resetDeathSaves(state);
    const saves = deathSaves(state);
    const failures = Math.min(3, saves.failures + (critical ? 2 : 1));
    state.deathSaves = { ...saves, failures, stable: false };
    if (failures >= 3) state.dead = true;
  }
}

export function applyDamage(state, max, amount, exempt = false, critical = false) {
  const hit = damage(state.hp, state.temp, max, amount, exempt);
  state.temp = hit.temp;
  if (state.temp === 0) delete state.tempSource;
  if (hit.deferred) state.wounds.push(hit.deferred);
  applyHealthLoss(state, max, hit.immediate, critical);
}

export function replaceTempHp(state, amount, source) {
  state.temp = amount;
  if (amount === 0 || !source) delete state.tempSource;
  else state.tempSource = source;
}

export function completeWoundCare(state, max) {
  state.wounds = [];
  if (state.hp <= 0) {
    state.hp = Math.ceil(max / 10);
    resetDeathSaves(state);
  }
}

export function recordDeathSave(state, roll) {
  if (roll === 20) {
    state.hp = 1;
    resetDeathSaves(state);
  } else if (roll >= 10) {
    const saves = deathSaves(state);
    if (saves.successes >= 2) resetDeathSaves(state, true);
    else state.deathSaves = { ...saves, successes: saves.successes + 1 };
  } else {
    const saves = deathSaves(state);
    const failures = Math.min(3, saves.failures + (roll === 1 ? 2 : 1));
    state.deathSaves = { ...saves, failures };
    if (failures >= 3) state.dead = true;
  }
}

export function growthBudget(level, extraPoints = 0) {
  return Math.floor(level / 2) + extraPoints;
}

export function isDead(state) {
  return state.dead === true || (state.exhaustion ?? 0) >= 6;
}

export function spellCapacity(sheet, level = Number(sheet.Level), classId = sheet.Class) {
  const base = 4 + Math.floor((level - 1) / 2);
  const classBonus = classId === '0256f63b' ? 1 : classId === '52e1db22' ? (level >= 5 ? 2 : 1) : 0;
  const adjustment = sheet._spellCapacityAdjustment;
  if (Number.isSafeInteger(adjustment) && adjustment >= 0)
    return { base, classBonus, adjustment, total: base + classBonus + adjustment };

  // A legacy total can include house rulings or missed progression.
  const stored = Number(sheet['Available Spell Slots']);
  return {
    base,
    classBonus,
    adjustment: null,
    total: Number.isSafeInteger(stored) && stored >= 1 ? stored : null,
  };
}
export function schoolSelectionOpen(defs, school) {
  return Boolean(
    school &&
      school.selectionEnabled !== false &&
      defs.class.some(
        (entry) => entry.system_id === school.Class && entry.selectionEnabled !== false,
      ),
  );
}

export function pickableSpells(
  defs,
  classId,
  schoolId,
  learned = new Set(),
  retainIdentity = false,
  permitted = new Set(),
) {
  const school = defs.school.find(
    (entry) => entry.system_id === schoolId && entry.Class === classId,
  );
  const cls = defs.class.find((entry) => entry.system_id === classId);
  if (!school || !cls) return [];
  const identityOpen = schoolSelectionOpen(defs, school);
  const groupA = ['游俠', '民俗法使', '正道使', '匠理士'];
  const groupB = ['野戰兵', '特戰兵', '指揮官'];
  const className = cls['Class Name (Chinese)'];
  return defs.spell.filter((spell) => {
    const source = defs.school.find((entry) => entry.system_id === spell.School);
    const known = learned.has(spell.system_id);
    if (!known && (!identityOpen || !schoolSelectionOpen(defs, source))) return false;
    if (spell.learning?.key || source?.['Main Spell'] === spell.system_id)
      return school['Main Spell'] === spell.system_id || (retainIdentity && known);
    if (spell.School === schoolId) return true;
    if (permitted.has(spell.system_id)) return true;
    if (spell.learning && cls.learningPools)
      return (
        (retainIdentity && known) ||
        (spell.learning.access === 'public_pool' && cls.learningPools.includes(spell.learning.pool))
      );
    if (spell.Exclusive) return false;
    const other = defs.class.find((entry) => entry.system_id === source?.Class)?.[
      'Class Name (Chinese)'
    ];
    if (groupA.includes(className)) return groupA.includes(other);
    if (groupB.includes(className)) return groupB.includes(other);
    return className === '法源技士';
  });
}
export const LEGACY_HUMANISM_ID = 'e9ba87fb';
