// stores/tavern/session.ts — 会话级动作（从 useTavernStore.ts 拆出）
//
// 加载 / 建删存 / 群聊开关 / 绑定项 / 软重置 / 开关持久化 / 冒充与变量附件。
// 发送链路见 ./send.ts 与 ./group-send.ts；滑卡见 ./swipe.ts；续写见 ./continue.ts。
import type { Message, TavernConversation } from "@/types";
import { deleteItem, getAppDir, listDir, readFile, writeFile } from "@/lib/tauri";
import { useCharacterStore } from "../useCharacterStore";
import { useSettingsStore } from "../useSettingsStore";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { AUTO_KEY, AUTOSWIPE_KEY, SUMMARIZE_KEY, TARGET_KEY } from "./constants";
import type { TavernGet, TavernSet, TavernState } from "./types";
import { nowISO, uuid } from "./utils";

/**
 * load() 幂等守卫(SRC-01)。
 *
 * TavernView 用 `useEffect(() => { void tavern.load(); }, [tavern])` 触发加载,
 * 而 zustand 每次 set() 都产生新的 state 对象 → 依赖变化 → effect 重跑 →
 * load() 又 set() → 挂载即无限读盘(审计实测 500ms 内 34 次)。
 *
 * 这里做两层:
 * - `loaded`:成功或失败过一次就不再尝试(界面只有挂载时这一个调用点,
 *   失败也置位是为了在磁盘不可用时避免按帧重试);
 * - `loadInFlight`:并发调用(React StrictMode 双挂载)共享同一次读盘,
 *   否则两个调用都会在 `loaded=false` 时通过守卫。
 * 依赖侧的修法见 TavernView.tsx / SimulationView.tsx(改用稳定动作 `s.load`)。
 */
let loadInFlight: Promise<void> | null = null;

export function createTavernSessionActions(
  set: TavernSet,
  get: TavernGet
): Pick<
  TavernState,
  | "load"
  | "createWithCharacter"
  | "createGroupChat"
  | "setGroupActiveChar"
  | "setAutoRespond"
  | "saveConv"
  | "removeConv"
  | "setActive"
  | "setPersona"
  | "setModel"
  | "setSamplerPreset"
  | "setLorebooks"
  | "setNote"
  | "setPinned"
  | "softReset"
  | "setTranslateTargetLang"
  | "setAutoTranslate"
  | "setAutoSummarize"
  | "setAutoSwipe"
  | "impersonate"
  | "setVariable"
  | "removeVariable"
  | "addAttachment"
  | "removeAttachment"
  | "getActive"
> {
  return {
    load: async () => {
      if (get().loaded) return;
      if (loadInFlight) return loadInFlight;

      loadInFlight = (async () => {
        try {
          const appDir = await getAppDir();
          const names = await listDir(`${appDir}/tavern`);
          const convs: TavernConversation[] = [];
          for (const f of names) {
            if (!f.endsWith(".json")) continue;
            try {
              const raw = await readFile(`${appDir}/tavern/${f}`);
              const c = JSON.parse(raw) as TavernConversation;
              if (c.id && c.character_id) convs.push(c);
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

    createWithCharacter: async (characterId, opts) => {
      const charStore = useCharacterStore.getState();
      const card = charStore.characters.find((c) => c.id === characterId);
      if (!card) throw new Error("角色不存在");
      const personaId = (opts?.personaId ?? charStore.activePersonaId) || undefined;
      // 新会话默认用全局 activeModel(可在会话内随时切换)
      const settingsStore = useSettingsStore.getState();
      const n = get().conversations.filter((c) => c.character_id === characterId).length + 1;
      const conv: TavernConversation = {
        id: uuid(),
        character_id: characterId,
        character_name: card.name,
        persona_id: personaId,
        model_name: settingsStore.activeModel || undefined,
        title: `${card.name} #${n}`,
        created_at: nowISO(),
        updated_at: nowISO(),
        messages: [],
      };
      // 开场白多版(酒馆 Swipe):first_mes + alternate_greetings 全部存 variants,
      // 第一版 = first_mes,swipe 可切换不同开场白({{user}}/{{char}} 宏替换)
      if (card.first_mes?.trim()) {
        const persona = charStore.personas.find((p) => p.id === personaId);
        const userName = persona?.name || "User";
        const render = (tpl: string) =>
          tpl.split("{{user}}").join(userName).split("{{char}}").join(card.name);
        const variants = [
          render(card.first_mes),
          ...(card.alternate_greetings || []).map(render).filter(Boolean),
        ];
        const first = variants[0] ?? "";
        conv.messages.push({
          id: uuid(),
          role: "assistant",
          content: first,
          timestamp: nowISO(),
          model: card.name,
          variants,
        });
      }
      await get().saveConv(conv);
      set((s) => ({ conversations: [conv, ...s.conversations], activeId: conv.id }));
      return conv;
    },

    createGroupChat: async (charIds, opts) => {
      const charStore = useCharacterStore.getState();
      const cards = charIds
        .map((id) => charStore.characters.find((c) => c.id === id))
        .filter((c): c is NonNullable<typeof c> => !!c);
      if (cards.length < 2) throw new Error("群聊至少需要 2 个角色");
      const firstCard = cards[0];
      if (!firstCard) throw new Error("群聊至少需要 2 个角色");
      const personaId = (opts?.personaId ?? charStore.activePersonaId) || undefined;
      const settingsStore = useSettingsStore.getState();
      const names = cards.map((c) => c.name).join("、");
      const conv: TavernConversation = {
        id: uuid(),
        character_id: firstCard.id,
        character_name: names,
        groupCharIds: cards.map((c) => c.id),
        activeCharId: firstCard.id,
        autoRespond: false,
        persona_id: personaId,
        model_name: settingsStore.activeModel || undefined,
        title: `👥 ${names}`,
        created_at: nowISO(),
        updated_at: nowISO(),
        messages: [],
      };
      // 开场白:每个角色的 first_mes 依次写入(assistant 消息 model=角色名)
      const persona = charStore.personas.find((p) => p.id === personaId);
      const userName = persona?.name || "User";
      for (const card of cards) {
        if (!card.first_mes?.trim()) continue;
        const content = card.first_mes
          .split("{{user}}")
          .join(userName)
          .split("{{char}}")
          .join(card.name);
        conv.messages.push({
          id: uuid(),
          role: "assistant",
          content,
          timestamp: nowISO(),
          model: card.name,
        });
      }
      await get().saveConv(conv);
      set((s) => ({ conversations: [conv, ...s.conversations], activeId: conv.id }));
      return conv;
    },

    setGroupActiveChar: async (convId, charId) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, activeCharId: charId, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    setAutoRespond: async (convId, on) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, autoRespond: on, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    saveConv: async (conv) => {
      const appDir = await getAppDir();
      await writeFile(`${appDir}/tavern/${conv.id}.json`, JSON.stringify(conv, null, 2));
      set((s) => ({
        conversations: s.conversations.map((c) => (c.id === conv.id ? conv : c)),
      }));
    },

    removeConv: async (id) => {
      const appDir = await getAppDir();
      try {
        await deleteItem(`${appDir}/tavern/${id}.json`);
      } catch {
        /* ignore */
      }
      set((s) => ({
        conversations: s.conversations.filter((c) => c.id !== id),
        activeId: s.activeId === id ? null : s.activeId,
      }));
    },

    setActive: (id) => set({ activeId: id }),

    setPersona: async (convId, personaId) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, persona_id: personaId || undefined, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    setModel: async (convId, modelName) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, model_name: modelName || undefined, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    setSamplerPreset: async (convId, presetId) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, samplerPresetId: presetId || undefined, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    setLorebooks: async (convId, lorebookIds) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, lorebookIds, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    setNote: async (convId, note) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, note, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    setPinned: async (convId, pinned) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const updated = { ...conv, pinned, updated_at: nowISO() };
      await get().saveConv(updated);
    },

    /** Chat Break 软重置(29,对齐 Kindroid):清短程历史,保留摘要/世界书/Persona/时间线 */
    softReset: async (convId) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      if (!(await askConfirm("软重置:清空对话历史,但保留摘要/世界书/人设/时间线,开始新章节?")))
        return;
      const updated = {
        ...conv,
        messages: [],
        updated_at: nowISO(),
        // 保留 summary/summary_msg_count/note/pinned/lorebookIds/persona/模型配置
      };
      await get().saveConv(updated);
    },

    setTranslateTargetLang: (lang) => {
      localStorage.setItem(TARGET_KEY, lang);
      set({ translateTargetLang: lang });
    },

    setAutoTranslate: (on) => {
      localStorage.setItem(AUTO_KEY, on ? "1" : "0");
      set({ autoTranslate: on });
    },

    setAutoSummarize: (on) => {
      localStorage.setItem(SUMMARIZE_KEY, on ? "1" : "0");
      set({ autoSummarize: on });
    },

    setAutoSwipe: (on) => {
      localStorage.setItem(AUTOSWIPE_KEY, on ? "1" : "0");
      set({ autoSwipe: on });
    },

    impersonate: async (content) => {
      const conv = get().getActive();
      if (!conv || !content.trim()) return;
      const name = conv.character_name;
      const asmMsg: Message = {
        id: uuid(),
        role: "assistant",
        content,
        timestamp: nowISO(),
        model: name,
      };
      const updated = {
        ...conv,
        messages: [...conv.messages, asmMsg],
        updated_at: nowISO(),
      };
      await get().saveConv(updated);
    },

    setVariable: async (convId, name, value) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv || !name.trim()) return;
      const variables = { ...(conv.variables || {}), [name.trim()]: value };
      await get().saveConv({ ...conv, variables, updated_at: nowISO() });
    },

    removeVariable: async (convId, name) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const variables = { ...(conv.variables || {}) };
      delete variables[name];
      await get().saveConv({ ...conv, variables, updated_at: nowISO() });
    },

    addAttachment: async (convId, name, content) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv || !name.trim()) return;
      const attachments = [
        ...(conv.attachments || []),
        { id: uuid(), name: name.trim(), content, created_at: nowISO() },
      ];
      await get().saveConv({ ...conv, attachments, updated_at: nowISO() });
    },

    removeAttachment: async (convId, attachmentId) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      const attachments = (conv.attachments || []).filter((a) => a.id !== attachmentId);
      await get().saveConv({ ...conv, attachments, updated_at: nowISO() });
    },

    getActive: () => get().conversations.find((c) => c.id === get().activeId),
  };
}
