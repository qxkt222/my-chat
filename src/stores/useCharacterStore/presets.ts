// stores/useCharacterStore/presets.ts — 预设与名册顺序动作（从 useCharacterStore.ts 拆出）
import type { PresetRosterIndex, PromptPreset } from "@/types";
import { deleteItem, getAppDir, readFile, writeFile } from "@/lib/tauri";
import { parseTavernPresets } from "@/lib/preset-import";
import {
  applyOrder,
  emptyRosterIndex,
  entryOrderOf,
  groupOf,
  moveWithin,
  registerRosterIndex,
} from "@/lib/preset-roster";
import { ROSTER_INDEX_FILE } from "./constants";
import type { CharacterGet, CharacterSet, CharacterState } from "./types";
import { nowISO } from "./utils";

export function createCharacterPresetActions(
  set: CharacterSet,
  get: CharacterGet
): Pick<
  CharacterState,
  | "loadRosterIndex"
  | "togglePresetEnabled"
  | "movePresetInGroup"
  | "importPresets"
  | "savePreset"
  | "removePreset"
  | "getPreset"
> {
  return {
    loadRosterIndex: async () => {
      try {
        const appDir = await getAppDir();
        const raw = await readFile(`${appDir}/presets/${ROSTER_INDEX_FILE}`);
        const parsed = JSON.parse(raw) as Partial<PresetRosterIndex>;
        const rosterIndex: PresetRosterIndex = {
          groupOrder: Array.isArray(parsed.groupOrder) ? parsed.groupOrder : [],
          entryOrder:
            parsed.entryOrder && typeof parsed.entryOrder === "object" ? parsed.entryOrder : {},
          updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : "",
        };
        registerRosterIndex(rosterIndex);
        set({ rosterIndex });
      } catch {
        const rosterIndex = emptyRosterIndex();
        registerRosterIndex(rosterIndex);
        set({ rosterIndex });
      }
    },

    togglePresetEnabled: async (id) => {
      const cur = get().presets.find((p) => p.id === id);
      if (!cur) return;
      // 只认 === true 取反：旧数据没有这个键，`!p.enabled` 也得到 true，与 isEntryEnabled 同口径
      const next: PromptPreset = { ...cur, enabled: cur.enabled !== true };
      const appDir = await getAppDir();
      // 内置预设不入盘（它们在代码里写死），开关状态只留在内存 + 索引文件里；
      // 落盘失败不阻断内存更新，否则界面看起来「点了没反应」。
      if (!cur.is_preset) {
        try {
          await writeFile(`${appDir}/presets/${id}.json`, JSON.stringify(next, null, 2));
        } catch {
          /* 落盘失败：内存仍生效，下次改动会再试 */
        }
      }
      set((s) => ({ presets: s.presets.map((p) => (p.id === id ? next : p)) }));
    },

    movePresetInGroup: async (id, dir) => {
      const s = get();
      const cur = s.presets.find((p) => p.id === id);
      if (!cur) return;
      const group = groupOf(cur);
      const inGroup = s.presets.filter((p) => groupOf(p) === group);
      // 包内当前顺序以**索引**为准（它是全局锚），索引没记录时才回退到 order 字段
      const byOrder = [...inGroup].sort(
        (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
      );
      const ids = entryOrderOf(
        s.rosterIndex,
        group,
        byOrder.map((p) => p.id)
      );
      const nextIds = moveWithin(ids, id, dir);
      if (!nextIds) return; // 已在端点，无需改动（也不落盘）

      const appDir = await getAppDir();
      const reordered = applyOrder(s.presets, nextIds);
      const updated = reordered.filter((p) => !p.is_preset);
      for (const p of updated) {
        try {
          await writeFile(`${appDir}/presets/${p.id}.json`, JSON.stringify(p, null, 2));
        } catch {
          /* 同上：不阻断内存更新 */
        }
      }
      // 顺序写进索引：包内顺序是全局属性，需要一个与角色无关的锚
      const nextIndex: PresetRosterIndex = {
        groupOrder: s.rosterIndex?.groupOrder ?? [],
        entryOrder: { ...(s.rosterIndex?.entryOrder ?? {}), [group]: nextIds },
        updated_at: nowISO(),
      };
      try {
        await writeFile(
          `${appDir}/presets/${ROSTER_INDEX_FILE}`,
          JSON.stringify(nextIndex, null, 2)
        );
      } catch {
        /* ignore */
      }
      registerRosterIndex(nextIndex);
      set({ presets: reordered, rosterIndex: nextIndex });
    },

    importPresets: async (rawJson) => {
      const presets = parseTavernPresets(rawJson);
      if (presets.length === 0) return 0;
      const appDir = await getAppDir();
      for (const p of presets) {
        await writeFile(`${appDir}/presets/${p.id}.json`, JSON.stringify(p, null, 2));
      }
      set((s) => ({ presets: [...s.presets, ...presets] }));
      return presets.length;
    },

    savePreset: async (p) => {
      const appDir = await getAppDir();
      if (!p.is_preset) {
        await writeFile(`${appDir}/presets/${p.id}.json`, JSON.stringify(p, null, 2));
      }
      set((s) => ({
        presets: s.presets.map((x) => (x.id === p.id ? p : x)),
      }));
    },

    removePreset: async (id) => {
      const appDir = await getAppDir();
      try {
        await deleteItem(`${appDir}/presets/${id}.json`);
      } catch {
        /* ignore */
      }
      set((s) => ({ presets: s.presets.filter((p) => p.id !== id) }));
    },

    getPreset: (id) => get().presets.find((p) => p.id === id),
  };
}
