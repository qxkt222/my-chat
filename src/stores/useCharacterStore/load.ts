// stores/useCharacterStore/load.ts — 启动加载（从 useCharacterStore.ts 拆出）
//
// 一次读盘：角色卡、提示词预设、名册索引、Persona、全局/独立世界书。
// 这是 store 里最长的一段；其余动作按角色/Persona/预设分组放在同目录其它文件。
import type {
  CharacterBook,
  CharacterCard,
  Persona,
  PresetRosterIndex,
  PromptPreset,
} from "@/types";
import { getAppDir, listDir, logDiag, readFile, writeFile } from "@/lib/tauri";
import {
  sanitizeCharacterBook,
  sanitizeCharacterCard,
  sanitizePersonas,
  sanitizeStringArray,
} from "@/lib/persist-sanitize";
import { dbGetSetting } from "@/lib/tauri";
import {
  emptyRosterIndex,
  groupOf,
  migrateLegacyEntries,
  registerRosterIndex,
} from "@/lib/preset-roster";
import { BUILTIN_PRESETS, ROSTER_INDEX_FILE } from "./constants";
import type { CharacterSet, CharacterState } from "./types";
import { nowISO } from "./utils";

export function createCharacterLoadActions(set: CharacterSet): Pick<CharacterState, "load"> {
  return {
    load: async () => {
      try {
        const appDir = await getAppDir();
        const [charNames, presetNames] = await Promise.all([
          listDir(`${appDir}/characters`),
          listDir(`${appDir}/presets`),
        ]);
        const characters: CharacterCard[] = [];
        for (const f of charNames) {
          if (!f.endsWith(".json")) continue;
          try {
            const raw = await readFile(`${appDir}/characters/${f}`);
            // 运行时校验：旧版本/手改文件缺字段时补默认值，坏字段丢弃而不是带到渲染层
            const card = sanitizeCharacterCard(JSON.parse(raw));
            if (card.id) characters.push(card);
            else logDiag(`character file has no usable id: ${f}`);
          } catch {
            /* 坏文件跳过 */
          }
        }
        const presets: PromptPreset[] = [...BUILTIN_PRESETS];
        for (const f of presetNames) {
          if (!f.endsWith(".json")) continue;
          // ⚠️ 名册索引也住在 presets/ 下，它不是预设，必须跳过
          if (f === ROSTER_INDEX_FILE) continue;
          try {
            const raw = await readFile(`${appDir}/presets/${f}`);
            presets.push(JSON.parse(raw) as PromptPreset);
          } catch {
            /* skip */
          }
        }
        // 名册索引（包顺序 + 包内顺序）。缺失/损坏一律退回空索引，不让它挡住启动。
        let rosterIndex: PresetRosterIndex = emptyRosterIndex();
        try {
          const rawIdx = await readFile(`${appDir}/presets/${ROSTER_INDEX_FILE}`);
          const parsed = JSON.parse(rawIdx) as Partial<PresetRosterIndex>;
          rosterIndex = {
            groupOrder: Array.isArray(parsed.groupOrder) ? parsed.groupOrder : [],
            entryOrder:
              parsed.entryOrder && typeof parsed.entryOrder === "object" ? parsed.entryOrder : {},
            updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : "",
          };
        } catch {
          /* 首次运行没有这个文件，正常 */
        }

        // 索引重建：索引是「包顺序 + 包内顺序」的全局锚，缺了 UI 就没有稳定排序。
        // 迁移过、或索引文件缺失时都重建一次（幂等：只按当前 presets 推导，不凭空造顺序）。
        const buildIndexFrom = (
          list: PromptPreset[],
          prev: PresetRosterIndex
        ): PresetRosterIndex => {
          const groupsSeen: string[] = [];
          const entryOrder: Record<string, string[]> = {};
          for (const p of list) {
            if (!p.id.startsWith("imp-")) continue; // 内置/自定义不入索引
            const g = groupOf(p);
            if (!groupsSeen.includes(g)) groupsSeen.push(g);
            (entryOrder[g] ??= []).push(p.id);
          }
          // 包内按 order 排好再入索引
          for (const g of Object.keys(entryOrder)) {
            const ids = entryOrder[g] ?? [];
            ids.sort((a, b) => {
              const pa = list.find((x) => x.id === a);
              const pb = list.find((x) => x.id === b);
              return (
                (pa?.order ?? Number.MAX_SAFE_INTEGER) - (pb?.order ?? Number.MAX_SAFE_INTEGER)
              );
            });
            entryOrder[g] = ids;
          }
          return {
            groupOrder: prev.groupOrder.length > 0 ? prev.groupOrder : groupsSeen,
            entryOrder,
            updated_at: nowISO(),
          };
        };

        // 旧数据迁移：给没有 group/order 的导入条目补上（本机实测有 34 条这样的旧数据）。
        // 补完落盘，否则每次启动都要重算，而且 UI 的排序没有稳定锚点。
        // ⚠️ 迁移**不会**把任何条目变成已启用 —— 旧数据里没有当年的启用标记，
        //    宁可全关也不能误开（「（默认组合）」那条 6.5 万字）。
        try {
          const migrated = migrateLegacyEntries(presets, "导入预设");
          if (migrated.changed > 0) {
            for (const p of migrated.presets) {
              if (p.id.startsWith("imp-")) {
                await writeFile(`${appDir}/presets/${p.id}.json`, JSON.stringify(p, null, 2));
              }
            }
            presets.length = 0;
            presets.push(...migrated.presets);
          }
        } catch {
          /* 迁移失败不该挡住启动：内存里已是迁移后的结构，下次再试落盘 */
        }

        // 索引落盘：迁移过（changed>0）或索引文件本来就缺失时重建一次。
        // 这样「包内排序」这条能力从首次启动起就有一个真实存在的锚，而不是
        // 等用户第一次点上下移才凭空出现一个文件。
        try {
          const needsRebuild =
            rosterIndex.entryOrder === undefined ||
            Object.keys(rosterIndex.entryOrder).length === 0;
          if (needsRebuild) {
            rosterIndex = buildIndexFrom(presets, rosterIndex);
            await writeFile(
              `${appDir}/presets/${ROSTER_INDEX_FILE}`,
              JSON.stringify(rosterIndex, null, 2)
            );
          }
        } catch {
          /* 索引写不进去不影响这一轮使用：内存里已经有可用顺序 */
        }
        // Persona 存 settings 树(JSON 数组)+ 全局激活 id;旧单值 lorebookId 迁移到数组
        let personas: Persona[] = [];
        let activePersonaId = "";
        try {
          const raw = await dbGetSetting("personas");
          // 逐字段校验 + 旧单值 lorebookId → 数组迁移（在 sanitizer 内完成）
          if (raw) personas = sanitizePersonas(JSON.parse(raw));
          const act = await dbGetSetting("active_persona_id");
          activePersonaId = act || "";
          if (activePersonaId && !personas.some((p) => p.id === activePersonaId))
            activePersonaId = "";
        } catch {
          /* ignore */
        }
        // 全局世界书(单一,兼容旧) + 多本世界书(按 id,Persona 可绑定)
        let globalLorebook: CharacterBook = { entries: [] };
        const lorebooks: Record<string, CharacterBook> = {};
        try {
          const raw = await readFile(`${appDir}/lorebook.json`);
          globalLorebook = sanitizeCharacterBook(JSON.parse(raw));
        } catch {
          /* 首次无文件 */
        }
        const loreNames = await listDir(`${appDir}/lorebooks`).catch(() => [] as string[]);
        for (const f of loreNames) {
          if (!f.endsWith(".json")) continue;
          try {
            const id = f.replace(/\.json$/, "");
            const raw = await readFile(`${appDir}/lorebooks/${f}`);
            lorebooks[id] = sanitizeCharacterBook(JSON.parse(raw));
          } catch {
            /* skip */
          }
        }
        // 已启用的独立世界书(settings 持久化,可多本同时生效)
        let enabledLorebookIds: string[] = [];
        try {
          const raw = await dbGetSetting("enabled_lorebooks");
          if (raw) enabledLorebookIds = sanitizeStringArray(JSON.parse(raw));
        } catch {
          /* ignore */
        }
        // 把索引登记给拼装层：groupOrder 必须参与 assembleRoster，否则跨包顺序
        // 会退回包名字典序、UI 的包排序形同虚设（T-031）
        registerRosterIndex(rosterIndex);
        set({
          characters,
          personas,
          activePersonaId,
          globalLorebook,
          lorebooks,
          enabledLorebookIds,
          presets,
          rosterIndex,
          loaded: true,
        });
      } catch {
        set({ loaded: true });
      }
    },
  };
}
