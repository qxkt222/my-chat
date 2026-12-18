// stores/useConversationStore/session.ts — 会话级动作（从 useConversationStore.ts 拆出）
//
// 负责：加载、子模式切换、建/删/存会话、标签栏、收藏与归档。
// 消息级动作见 ./messages.ts；两者都通过参数接收 set/get，不另开 store。
import type { Conversation, Message } from "@/types";
import {
  dbBatchAddMessages,
  dbBatchDeleteConvs,
  dbCreateConv,
  dbDeleteConv,
  dbLoadAll,
} from "@/lib/tauri";
import { parseErrorKind } from "@/lib/persist-sanitize";
import { useCharacterStore } from "../useCharacterStore";
import {
  ARCHIVED_KEY,
  allOf,
  convWorkMode,
  generateId,
  nowISO,
  persistActive,
  persistWorkSubMode,
  pickActive,
  toMsgDto,
  visibleOf,
  withAll,
} from "./helpers";
import type { ConversationGet, ConversationSet, ConversationState } from "./types";

export function createConversationSessionActions(
  set: ConversationSet,
  get: ConversationGet
): Pick<
  ConversationState,
  | "load"
  | "applyWorkSubMode"
  | "save"
  | "create"
  | "createWithCharacter"
  | "remove"
  | "setActive"
  | "openTab"
  | "closeTab"
  | "removeMany"
  | "toggleArchiveMany"
  | "toggleFavorite"
  | "toggleArchive"
  | "isFavorite"
  | "isArchived"
> {
  return {
    load: async () => {
      try {
        // P1-3: 单次 IPC 批量加载全部会话 + 消息（替代 N+1 次 list_msgs）
        const { conversations: convs, messages: msgsMap } = await dbLoadAll();
        const result: Conversation[] = convs
          // 酒馆模式隔离:工作模式只显示普通会话,RP 会话(character_id 非空)
          // 完全留给酒馆模式,永不交叉
          .filter((c) => !c.character_id)
          .map((c) => ({
            id: c.id,
            title: c.title,
            created_at: c.created_at,
            updated_at: c.updated_at,
            model_name: c.model_name,
            system_prompt: c.system_prompt || "",
            character_id: c.character_id || "",
            persona_id: c.persona_id || "",
            // 旧库/旧导入件无 work_mode → 归到「工作」，升级后会话不消失
            work_mode: convWorkMode(c),
            // 自动记忆(RP 会话在工作模式的扩展):摘要从 sled 恢复
            summary: c.summary || "",
            summary_msg_count: c.summary_msg_count ?? 0,
            messages: (msgsMap[c.id] || []).map((m) => ({
              id: m.id,
              role: m.role as Message["role"],
              content: m.content,
              timestamp: m.timestamp,
              model: m.model || "",
              reasoning: m.reasoning || "",
              seq: m.seq ?? 0,
              error: m.error || "",
              // 后端/旧库里的陌生字符串不能 `as ErrorKind` 硬塞，否则渲染层按枚举分支会失准
              errorKind: parseErrorKind(m.error_kind),
              bookmarked: m.bookmarked || false,
            })),
          }));
        result.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

        const s = get();
        const mode = s.workSubMode;
        const visible = visibleOf(result, mode);
        const visibleIds = new Set(visible.map((c) => c.id));
        // 启动时只恢复「该模式记住的」会话；没有记忆则保持空态（不擅自打开旧会话）
        const remembered = s.activeByMode[mode];
        const activeId = remembered && visibleIds.has(remembered) ? remembered : null;
        let tabIds = s.tabsByMode[mode].filter((id) => visibleIds.has(id));
        if (activeId && !tabIds.includes(activeId)) tabIds = [...tabIds, activeId];

        set({
          allConversations: result,
          conversations: visible,
          activeId,
          tabIds,
          activeByMode: { ...s.activeByMode, [mode]: activeId },
          tabsByMode: { ...s.tabsByMode, [mode]: tabIds },
          loaded: true,
        });
      } catch {
        set({ loaded: true });
      }
    },

    applyWorkSubMode: (mode) => {
      const s = get();
      const all = allOf(s);
      const visible = visibleOf(all, mode);
      const activeId = pickActive(visible, s.activeByMode[mode]);
      const visibleIds = new Set(visible.map((c) => c.id));
      let tabIds = s.tabsByMode[mode].filter((id) => visibleIds.has(id));
      // 恢复的会话也要出现在标签栏，行为与 create/openTab 一致
      if (activeId && !tabIds.includes(activeId)) tabIds = [...tabIds, activeId];

      persistActive(mode, activeId);
      // 子模式是会话列表与设置 scope 的共同来源，切换后落盘供下次启动恢复
      persistWorkSubMode(mode);
      set({
        workSubMode: mode,
        conversations: visible,
        activeId,
        tabIds,
        activeByMode: { ...s.activeByMode, [mode]: activeId },
        tabsByMode: { ...s.tabsByMode, [mode]: tabIds },
      });
    },

    save: async (conv) => {
      const updatedAt = nowISO();
      const workMode = convWorkMode(conv);
      await dbCreateConv({
        id: conv.id,
        title: conv.title,
        model_name: conv.model_name || "",
        system_prompt: conv.system_prompt || "",
        created_at: conv.created_at,
        updated_at: updatedAt,
        character_id: conv.character_id || "",
        persona_id: conv.persona_id || "",
        // 自动记忆(RP 会话在工作模式的扩展):摘要持久化,重启保留
        summary: conv.summary || "",
        summary_msg_count: conv.summary_msg_count ?? 0,
        work_mode: workMode,
      });
      const saved: Conversation = { ...conv, updated_at: updatedAt, work_mode: workMode };
      set((s) => {
        const all = allOf(s).map((c) => (c.id === conv.id ? saved : c));
        return withAll(s, all);
      });
    },

    create: async () => {
      const mode = get().workSubMode;
      const conv: Conversation = {
        id: generateId(),
        title: "New Chat",
        created_at: nowISO(),
        updated_at: nowISO(),
        model_name: "",
        messages: [],
        work_mode: mode,
      };
      await dbCreateConv({
        id: conv.id,
        title: conv.title,
        model_name: "",
        system_prompt: "",
        created_at: conv.created_at,
        updated_at: conv.updated_at,
        work_mode: mode,
      });
      const s = get();
      const all = [conv, ...allOf(s)];
      const tabIds = [...s.tabIds.filter((id) => id !== conv.id), conv.id];
      persistActive(mode, conv.id);
      set({
        // 新建即建立全量源（即使此前是零会话），避免后续 applyWorkSubMode 丢失它
        allConversations: all,
        conversations: visibleOf(all, mode),
        activeId: conv.id,
        tabIds,
        activeByMode: { ...s.activeByMode, [mode]: conv.id },
        tabsByMode: { ...s.tabsByMode, [mode]: tabIds },
      });
      return conv;
    },

    createWithCharacter: async (characterId, opts) => {
      const charStore = useCharacterStore.getState();
      const card = charStore.characters.find((c) => c.id === characterId);
      if (!card) return get().create();
      const mode = get().workSubMode;
      const personaId = opts?.personaId ?? charStore.activePersonaId;
      const conv: Conversation = {
        id: generateId(),
        title: opts?.title || card.name || "New Chat",
        created_at: nowISO(),
        updated_at: nowISO(),
        model_name: "",
        messages: [],
        character_id: characterId,
        persona_id: personaId || undefined,
        work_mode: mode,
      };
      await dbCreateConv({
        id: conv.id,
        title: conv.title,
        model_name: "",
        system_prompt: "",
        created_at: conv.created_at,
        updated_at: conv.updated_at,
        character_id: characterId,
        persona_id: personaId || "",
        work_mode: mode,
      });

      // 开场白:first_mes({{user}}/{{char}} 替换后)作为首条 assistant 消息
      if (card.first_mes?.trim()) {
        const persona = charStore.personas.find((p) => p.id === personaId);
        const userName = persona?.name || "User";
        const content = card.first_mes
          .split("{{user}}")
          .join(userName)
          .split("{{char}}")
          .join(card.name);
        const opening: Message = {
          id: generateId(),
          role: "assistant",
          content,
          timestamp: nowISO(),
          model: card.name,
          seq: 1,
        };
        conv.messages.push(opening);
        await dbBatchAddMessages(
          conv.id,
          [toMsgDto(opening, conv.id, 1)],
          conv.title,
          conv.updated_at
        );
      }

      const s = get();
      const all = [conv, ...allOf(s)];
      const tabIds = [...s.tabIds.filter((id) => id !== conv.id), conv.id];
      persistActive(mode, conv.id);
      set({
        allConversations: all,
        conversations: visibleOf(all, mode),
        activeId: conv.id,
        tabIds,
        activeByMode: { ...s.activeByMode, [mode]: conv.id },
        tabsByMode: { ...s.tabsByMode, [mode]: tabIds },
      });
      return conv;
    },

    remove: async (id) => {
      const s = get();
      await dbDeleteConv(id);
      const all = allOf(s).filter((c) => c.id !== id);
      const tabIds = s.tabIds.filter((tid) => tid !== id);
      const activeId = s.activeId === id ? tabIds[0] || null : s.activeId;
      persistActive(s.workSubMode, activeId);
      set({
        ...withAll(s, all),
        tabIds,
        activeId,
        activeByMode: { ...s.activeByMode, [s.workSubMode]: activeId },
        tabsByMode: { ...s.tabsByMode, [s.workSubMode]: tabIds },
      });
    },

    setActive: (id) => {
      const s = get();
      persistActive(s.workSubMode, id);
      set({
        activeId: id,
        activeByMode: { ...s.activeByMode, [s.workSubMode]: id },
      });
    },

    openTab: (id) => {
      const s = get();
      const tabIds = s.tabIds.includes(id) ? s.tabIds : [...s.tabIds, id];
      persistActive(s.workSubMode, id);
      set({
        tabIds,
        activeId: id,
        activeByMode: { ...s.activeByMode, [s.workSubMode]: id },
        tabsByMode: { ...s.tabsByMode, [s.workSubMode]: tabIds },
      });
    },

    closeTab: (id) => {
      const s = get();
      const tabIds = s.tabIds.filter((tid) => tid !== id);
      const activeId = s.activeId === id ? tabIds[tabIds.length - 1] || null : s.activeId;
      persistActive(s.workSubMode, activeId);
      set({
        tabIds,
        activeId,
        activeByMode: { ...s.activeByMode, [s.workSubMode]: activeId },
        tabsByMode: { ...s.tabsByMode, [s.workSubMode]: tabIds },
      });
    },

    /** 批量删除会话:一次 IPC 删除多个会话(替代 N 次单删往返) */
    removeMany: async (ids) => {
      if (ids.length === 0) return;
      const s = get();
      await dbBatchDeleteConvs(ids);
      const all = allOf(s).filter((c) => !ids.includes(c.id));
      const tabIds = s.tabIds.filter((id) => !ids.includes(id));
      const activeId = s.activeId && ids.includes(s.activeId) ? null : s.activeId;
      persistActive(s.workSubMode, activeId);
      set({
        ...withAll(s, all),
        tabIds,
        activeId,
        activeByMode: { ...s.activeByMode, [s.workSubMode]: activeId },
        tabsByMode: { ...s.tabsByMode, [s.workSubMode]: tabIds },
      });
    },

    /** 批量归档/取消归档:切换多个会话的归档状态(localStorage,与单条一致) */
    toggleArchiveMany: async (ids, archived) => {
      const cur = new Set(get().archived);
      for (const id of ids) {
        if (archived) cur.add(id);
        else cur.delete(id);
      }
      const next = [...cur];
      localStorage.setItem(ARCHIVED_KEY, JSON.stringify(next));
      set({ archived: next });
    },

    toggleFavorite: (id) =>
      set((s) => {
        const favs = s.favorites.includes(id)
          ? s.favorites.filter((f) => f !== id)
          : [...s.favorites, id];
        localStorage.setItem("fav_convs", JSON.stringify(favs));
        return { favorites: favs };
      }),
    toggleArchive: (id) =>
      set((s) => {
        const arch = s.archived.includes(id)
          ? s.archived.filter((a) => a !== id)
          : [...s.archived, id];
        localStorage.setItem(ARCHIVED_KEY, JSON.stringify(arch));
        return { archived: arch };
      }),
    isFavorite: (id) => get().favorites.includes(id),
    isArchived: (id) => get().archived.includes(id),
  };
}
