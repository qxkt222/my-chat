// shell/keymapActions.ts — 用户快捷键覆盖的读写入口（FC-14：用户覆盖存 `mychat_shell.keymap`）。
// 设置 › 快捷键页 / 命令面板 / 测试经此修改；底层校验在 keymap.editKeymapOverride，持久化在 prefs。

import {
  editKeymapOverride,
  effectiveBindings,
  findKeymapConflicts,
  type KeyBinding,
  type KeymapConflict,
  type KeymapEditResult,
} from "./keymap";
import {
  clearKeymapOverride,
  loadKeymapOverrides,
  saveKeymapOverrides,
  type StorageLike,
} from "./prefs";

/** 当前用户覆盖（未传 storage 时读写 localStorage）。 */
export function getKeymapOverrides(storage?: StorageLike): Record<string, string> {
  return loadKeymapOverrides(storage);
}

/** 校验并保存一个覆盖（combo 为空串 = 解绑）；失败不改动已保存内容。 */
export function setKeymapBinding(
  bindingId: string,
  combo: string,
  storage?: StorageLike
): KeymapEditResult {
  const current = loadKeymapOverrides(storage);
  const result = editKeymapOverride(current, bindingId, combo);
  if (result.ok) saveKeymapOverrides(result.overrides, storage);
  return result;
}

/** 清除单个覆盖（恢复默认键）；返回新覆盖表。 */
export function resetKeymapBinding(
  bindingId: string,
  storage?: StorageLike
): Record<string, string> {
  return clearKeymapOverride(bindingId, storage);
}

/** 清除全部覆盖（恢复默认全表）。 */
export function resetAllKeymapOverrides(storage?: StorageLike): void {
  saveKeymapOverrides({}, storage);
}

/** 当前生效的全表（默认 + 用户覆盖）。 */
export function currentKeymap(storage?: StorageLike): KeyBinding[] {
  return effectiveBindings(loadKeymapOverrides(storage));
}

/** 当前覆盖下的重复绑定（正常应为空；损坏的存储/手改可导致冲突）。 */
export function currentKeymapConflicts(storage?: StorageLike): KeymapConflict[] {
  return findKeymapConflicts(loadKeymapOverrides(storage));
}
