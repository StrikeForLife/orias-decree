import { fail } from './auth.mjs';
import { findNamedAction, loadNamedActions, parseNamedAction } from './battle-actions.mjs';
import { shortcutOptions } from './battle-resources.mjs';

const readyShortcuts = shortcutOptions.filter(({ costs }) => costs.ap === 1);

export function parseReadyChange(body) {
  const { characterId, confirmed } = body;
  if (
    typeof characterId !== 'string' ||
    !characterId ||
    characterId.length > 150 ||
    confirmed !== true
  )
    fail(400, '請確認角色與行動條件');
  if (body.action === 'executeReady') {
    const { preparationId } = body;
    if (typeof preparationId !== 'string' || !/^[\w.-]{8,100}$/.test(preparationId))
      fail(400, '缺少準備動作 ID');
    return { characterId, preparationId, confirmed };
  }
  const trigger = typeof body.trigger === 'string' ? body.trigger.trim() : '';
  if (!trigger || trigger.length > 160 || /[\r\n]/.test(trigger))
    fail(400, '請填寫一行觸發條件，最多 160 字');
  let source;
  if (body.source?.kind === 'spell') {
    const { kind, contentId, actionKey } = parseNamedAction({
      ...body.source,
      characterId,
      confirmed,
    });
    source = { kind, contentId, actionKey };
  } else if (readyShortcuts.some(({ id }) => id === body.source?.shortcut)) {
    source = { shortcut: body.source.shortcut };
  } else {
    fail(400, '準備動作須選擇可預付 1 AP 的行動');
  }
  return { characterId, trigger, source, confirmed };
}

export async function applyReadyChange(db, userId, battle, member, change, operationId) {
  if (member.hp <= 0) fail(409, '生命不大於零時無法準備或執行動作');
  const declaring = change.action === 'prepare';
  const pending = member.prepared;
  if (declaring) {
    if (battle.phase !== 'allies') fail(409, '須於己方階段宣告準備動作');
    if (pending) fail(409, '本輪已宣告過準備動作');
  } else if (!pending || pending.executed || pending.id !== change.preparationId) {
    fail(409, '此準備動作已執行或已失效');
  }
  const source = declaring ? change.source : pending.source;
  let characterVersion, costs, name;
  if (source.shortcut) {
    const shortcut = readyShortcuts.find(({ id }) => id === source.shortcut);
    if (!shortcut) fail(409, '此動作須按條文個別裁定');
    ({ costs, label: name } = shortcut);
  } else {
    const available = await loadNamedActions(db, userId, battle.id, member.id);
    characterVersion = available.characterVersion;
    const action = findNamedAction(available.options, source);
    if (!action.readyEligible) fail(409, '此動作須按條文個別裁定');
    ({ costs, name } = action);
  }
  // The AP and original quotas were prepaid. Execution records only the reaction
  // and the actual action event after rechecking the selected action.
  const prepared = declaring
    ? { id: operationId, source, name, trigger: change.trigger, prepaid: costs, executed: false }
    : { ...pending, executed: true };
  return {
    prepared,
    characterVersion,
    costs: declaring ? costs : { reaction: 1 },
    audit: {
      preparationId: prepared.id,
      name: prepared.name,
      source,
      ...(!declaring && {
        event:
          source.shortcut === 'attack'
            ? 'attack'
            : source.kind === 'spell' || source.shortcut === 'cast'
              ? 'cast'
              : 'action',
        ...(source.kind === 'spell' && { castEvent: 'normal_cast' }),
      }),
    },
  };
}
