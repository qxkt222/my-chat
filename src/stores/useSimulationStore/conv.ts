// stores/useSimulationStore/conv.ts — 会话级动作（从 useSimulationStore.ts 拆出）
//
// 加载 / 建删存 / 通用 patch / 时间线 / 双记忆槽 / 回锚 / 模型解析。
// 发送链路见 ./send.ts，回合收尾见 ./after.ts。
import type { SimulationConversation } from "@/types";
import { deleteItem, getAppDir, listDir, readFile, streamChat, writeFile } from "@/lib/tauri";
import { useSettingsStore } from "../useSettingsStore";
import { toModelConfig } from "@/lib/model-config";
import { AUTO_SUMMARIZE_KEY, TYPE_TITLE } from "./constants";
import type { SimulationGet, SimulationSet, SimulationState } from "./types";
import { nowISO, uuid } from "./utils";

/**
 * load() 幂等守卫(SRC-01),与 useTavernStore 同款。
 *
 * SimulationView 的 `useEffect(..., [sim])` 依赖整店对象,而 load() 无条件 set()
 * 每次都会造新对象 → 挂载即无限读盘。这里保证:加载过(成功或失败)就不再重试;
 * 并发调用(StrictMode 双挂载)共享同一次读盘。
 * 依赖侧的修法见 SimulationView.tsx。
 */
let loadInFlight: Promise<void> | null = null;

export function createSimulationConvActions(
  set: SimulationSet,
  get: SimulationGet
): Pick<
  SimulationState,
  | "load"
  | "create"
  | "saveConv"
  | "removeConv"
  | "setActive"
  | "patch"
  | "addTimelineEntry"
  | "removeTimelineEntry"
  | "setNote"
  | "setPinned"
  | "setObserverMode"
  | "anchorNow"
  | "setAutoSummarize"
  | "resolveModel"
  | "getActive"
> {
  return {
    load: async () => {
      if (get().loaded) return;
      if (loadInFlight) return loadInFlight;

      loadInFlight = (async () => {
        try {
          const appDir = await getAppDir();
          const names = await listDir(`${appDir}/simulation`);
          const convs: SimulationConversation[] = [];
          for (const f of names) {
            if (!f.endsWith(".json")) continue;
            try {
              const raw = await readFile(`${appDir}/simulation/${f}`);
              const c = JSON.parse(raw) as SimulationConversation;
              if (c.id) convs.push(c);
            } catch {
              /* 坏文件跳过 */
            }
          }
          convs.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
          set({ conversations: convs, loaded: true });
        } catch {
          set({ loaded: true });
        }
      })();

      try {
        await loadInFlight;
      } finally {
        loadInFlight = null;
      }
    },

    create: async (opts) => {
      const settingsStore = useSettingsStore.getState();
      const n = get().conversations.length + 1;
      const conv: SimulationConversation = {
        id: uuid(),
        title: `${TYPE_TITLE[opts.type]} #${n}`,
        created_at: nowISO(),
        updated_at: nowISO(),
        messages: [],
        type: opts.type,
        stateMode: opts.stateMode,
        pacing: opts.pacing,
        stateUpdate: opts.stateUpdate,
        autoRounds: opts.autoRounds,
        setup: opts.setup,
        worldState: "",
        stateTable: {},
        timeLabel: "",
        timeline: [],
        model_name: settingsStore.activeModel || undefined,
      };
      await get().saveConv(conv);
      set((s) => ({ conversations: [conv, ...s.conversations], activeId: conv.id }));
      return conv;
    },

    saveConv: async (conv) => {
      const appDir = await getAppDir();
      await writeFile(`${appDir}/simulation/${conv.id}.json`, JSON.stringify(conv, null, 2));
      set((s) => ({
        conversations: s.conversations.map((c) => (c.id === conv.id ? conv : c)),
      }));
    },

    removeConv: async (id) => {
      const appDir = await getAppDir();
      try {
        await deleteItem(`${appDir}/simulation/${id}.json`);
      } catch {
        /* ignore */
      }
      set((s) => ({
        conversations: s.conversations.filter((c) => c.id !== id),
        activeId: s.activeId === id ? null : s.activeId,
      }));
    },

    setActive: (id) => set({ activeId: id }),

    patch: async (id, p) => {
      const conv = get().conversations.find((c) => c.id === id);
      if (!conv) return;
      const updated = { ...conv, ...p, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    addTimelineEntry: async (id, time, event) => {
      const conv = get().conversations.find((c) => c.id === id);
      if (!conv || !event.trim()) return;
      const updated = {
        ...conv,
        timeline: [
          ...conv.timeline,
          { time: time.trim() || conv.timeLabel || "当前", event: event.trim() },
        ],
        updated_at: nowISO(),
      };
      await get().saveConv(updated);
    },

    removeTimelineEntry: async (id, idx) => {
      const conv = get().conversations.find((c) => c.id === id);
      if (!conv) return;
      const updated = {
        ...conv,
        timeline: conv.timeline.filter((_, i) => i !== idx),
        updated_at: nowISO(),
      };
      await get().saveConv(updated);
    },

    setNote: async (id, note) => {
      await get().patch(id, { note });
    },

    setPinned: async (id, pinned) => {
      await get().patch(id, { pinned });
    },

    setObserverMode: async (id, on) => {
      await get().patch(id, { observerMode: on });
    },

    /** 漂移回锚(39,对齐 Dunia:AI GM 漂移是头号问题):独立流产出既定事实锚点 */
    anchorNow: async (id) => {
      const conv = get().conversations.find((c) => c.id === id);
      if (!conv || conv.messages.length === 0) return;
      const model = get().resolveModel(conv);
      if (!model) return;
      const transcript = conv.messages
        .slice(-12)
        .map((m) => `${m.role === "user" ? "玩家" : "推演"}：\n${m.content.slice(0, 500)}`)
        .join("\n\n---\n\n")
        .slice(0, 8000);
      const sys =
        "你是推演一致性锚定器。从最近的推演中提取【已经确立、不应被推翻的事实】(已发生事件、人物关系、世界规则、设定承诺),输出精炼的中文清单(300 字内),只输出清单,不要任何前后缀。";
      let acc = "";
      try {
        await new Promise<void>((resolve) => {
          void streamChat(
            {
              model_config: toModelConfig(model),
              messages: [
                { role: "system", content: sys },
                { role: "user", content: transcript },
              ],
              temperature: 0.3,
              thinking_enabled: false,
            },
            uuid(),
            {
              onToken: (d) => {
                acc += d;
              },
              onDone: () => resolve(),
              onError: () => resolve(),
            }
          );
        });
        const anchor = acc.trim();
        if (anchor) {
          await get().patch(id, { anchor, anchor_msg_count: conv.messages.length });
        }
      } catch {
        /* 回锚失败静默 */
      }
    },

    setAutoSummarize: (on) => {
      localStorage.setItem(AUTO_SUMMARIZE_KEY, on ? "1" : "0");
      set({ autoSummarize: on });
    },

    resolveModel: (conv) => {
      const settingsStore = useSettingsStore.getState();
      return (
        settingsStore.models.find((m) => m.name === conv.model_name) ||
        settingsStore.models.find((m) => m.name === settingsStore.activeModel)
      );
    },

    getActive: () => get().conversations.find((c) => c.id === get().activeId),
  };
}
