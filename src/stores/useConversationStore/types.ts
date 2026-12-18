// stores/useConversationStore/types.ts — 会话 store 的状态类型（从 useConversationStore.ts 拆出）
import type { StoreApi } from "zustand";
import type { Conversation, Message, WorkSubMode } from "@/types";

export interface ConversationState {
  /** 全量会话：工作模式下除 RP 外的全部会话（跨越 chat/work 两个子模式） */
  allConversations: Conversation[];
  /** 当前子模式可见的会话（allConversations 的过滤视图） */
  conversations: Conversation[];
  /** 当前工作子模式：对话 / 工作 */
  workSubMode: WorkSubMode;
  /** 每个子模式各自记住的 activeId */
  activeByMode: Record<WorkSubMode, string | null>;
  /** 每个子模式各自的标签集合（切换模式不串台） */
  tabsByMode: Record<WorkSubMode, string[]>;
  activeId: string | null;
  tabIds: string[];
  loaded: boolean;
  load: () => Promise<void>;
  /** 模式切换方调用：重算可见列表 / activeId / tabIds，并恢复该模式上次的会话 */
  applyWorkSubMode: (mode: WorkSubMode) => void;
  save: (conv: Conversation) => Promise<void>;
  create: () => Promise<Conversation>;
  /** 新建绑定角色的角色扮演会话(酒馆风格:标题=角色名,自动写入开场白 first_mes) */
  createWithCharacter: (
    characterId: string,
    opts?: { personaId?: string; title?: string }
  ) => Promise<Conversation>;
  remove: (id: string) => Promise<void>;
  setActive: (id: string) => void;
  openTab: (id: string) => void;
  closeTab: (id: string) => void;
  addMessage: (convId: string, msg: Message) => Promise<void>;
  /** P1 热路径批量化：一次 IPC 插入多条消息并更新会话标题/时间戳 */
  addMessagesBatch: (convId: string, msgs: Message[]) => Promise<void>;
  updateMessage: (convId: string, msgId: string, content: string) => Promise<void>;
  updateMessageReasoning: (convId: string, msgId: string, reasoning: string) => Promise<void>;
  updateMessageError: (
    convId: string,
    msgId: string,
    error: string,
    errorKind?: string
  ) => Promise<void>;
  /** 消息书签:切换单条消息书签状态 */
  toggleBookmark: (convId: string, msgId: string) => Promise<void>;
  /** 批量删除会话(一次 IPC) */
  removeMany: (ids: string[]) => Promise<void>;
  /** 批量归档/取消归档 */
  toggleArchiveMany: (ids: string[], archived: boolean) => Promise<void>;
  removeLastAssistantMessage: (convId: string) => Promise<void>;
  /** 只删除指定消息（重新生成某个旧气泡；其余消息原样保留） */
  removeMessage: (convId: string, msgId: string) => Promise<void>;
  /** 保留到指定消息（含）为止，删除其后的全部消息 —— 编辑重发时截断后续回合 */
  truncateAfter: (convId: string, msgId: string) => Promise<void>;
  /** Context compression: wipe all messages, then seed the summary (Chatbox style).
   *  expectedCount = 压缩开始时的消息数；当前数量不符时不再整段清空：
   *  - 更多 → 把超出基线的消息（压缩期间新增）合并到摘要种子之后；
   *  - 更少 → 放弃替换并返回 false（期间有消息被删，不能拿摘要覆盖幸存消息）。 */
  replaceMessages: (convId: string, seed: Message[], expectedCount?: number) => Promise<boolean>;
  /** 自动记忆:持久化会话摘要 + 摘要时的消息数记账(轻量 IPC,不重写其他字段) */
  updateSummary: (convId: string, summary: string, summaryMsgCount: number) => Promise<void>;
  /** 会话重置:清空当前对话消息、上下文归零、标题回到 "New Chat"(会话保留) */
  clearConversation: (convId: string) => Promise<void>;
  rename: (id: string, title: string) => Promise<void>;
  getActive: () => Conversation | undefined;
  favorites: string[];
  archived: string[];
  toggleFavorite: (id: string) => void;
  toggleArchive: (id: string) => void;
  isFavorite: (id: string) => boolean;
  isArchived: (id: string) => boolean;
}

export type ConversationSet = StoreApi<ConversationState>["setState"];
export type ConversationGet = StoreApi<ConversationState>["getState"];
