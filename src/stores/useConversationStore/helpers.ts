// stores/useConversationStore/helpers.ts — 会话 store 的纯工具（从 useConversationStore.ts 拆出）
//
// 全部与 zustand 无关：id/时间戳、localStorage 读写、可见列表过滤、消息 DTO 组装。
import type { Conversation, Message, WorkSubMode } from "@/types";
import type { ConversationState } from "./types";

export function generateId(): string {
  return crypto.randomUUID();
}
export function nowISO(): string {
  return new Date().toISOString();
}

/** 归档会话的 localStorage key(与 toggleArchive 共用) */
export const ARCHIVED_KEY = "arc_convs";

/** 每个子模式各自记住的 activeId（刷新/重启后恢复） */
export const ACTIVE_KEY = (mode: WorkSubMode) => `conv_active_${mode}`;

/** 工作子模式持久化键。设置 store 的 readInitialScope 读同一个 key，
 *  保证「会话列表的 scope」与「设置值的 scope」同步。 */
export const WORK_SUB_MODE_KEY = "work_sub_mode";

/** 读取工作子模式（对话 / 工作）。缺失/非法值按 "work" 兜底，
 *  保证升级前建的会话仍落在「工作」列表里。 */
export function readWorkSubMode(): WorkSubMode {
  try {
    return localStorage.getItem(WORK_SUB_MODE_KEY) === "chat" ? "chat" : "work";
  } catch {
    // localStorage 不可用（隐私模式等）：按默认「工作」处理
    return "work";
  }
}

/** 切换子模式时落盘，供下次启动恢复（设置 scope 也据此初始化）。 */
export function persistWorkSubMode(mode: WorkSubMode) {
  try {
    localStorage.setItem(WORK_SUB_MODE_KEY, mode);
  } catch {
    // localStorage 不可用：仅失去跨重启记忆，不影响本次会话
  }
}

/** 前端兜底：旧数据没有 work_mode（或值陌生）一律归到「工作」 */
export function convWorkMode(c: Pick<Conversation, "work_mode">): WorkSubMode {
  return c.work_mode === "chat" ? "chat" : "work";
}

export function readActive(mode: WorkSubMode): string | null {
  try {
    return localStorage.getItem(ACTIVE_KEY(mode));
  } catch {
    return null;
  }
}

export function persistActive(mode: WorkSubMode, id: string | null) {
  try {
    if (id) localStorage.setItem(ACTIVE_KEY(mode), id);
    else localStorage.removeItem(ACTIVE_KEY(mode));
  } catch {
    // localStorage 不可用(隐私模式等)：仅失去跨重启记忆，不影响本次会话
  }
}

export function visibleOf(all: Conversation[], mode: WorkSubMode): Conversation[] {
  return all.filter((c) => convWorkMode(c) === mode);
}

/** 选择要恢复的 activeId：优先该模式记住的；否则取最近更新的；没有则 null。 */
export function pickActive(visible: Conversation[], remembered: string | null): string | null {
  if (remembered && visible.some((c) => c.id === remembered)) return remembered;
  if (visible.length === 0) return null;
  return (
    [...visible].sort(
      (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    )[0]?.id ?? null
  );
}

/** Build the partial DTO shape the Rust side expects for a stored message */
export function toMsgDto(msg: Message, convId: string, seq: number) {
  return {
    id: msg.id,
    conv_id: convId,
    role: msg.role,
    content: msg.content,
    timestamp: msg.timestamp,
    token_count: 0,
    model: msg.model || "",
    reasoning: msg.reasoning || "",
    seq,
    error: msg.error || "",
    error_kind: msg.errorKind || "",
    bookmarked: msg.bookmarked || false,
  };
}

/** 全量列表读取：优先 allConversations；为空时回退到 conversations，
 *  兼容测试/旧调用方直接 `setState({ conversations })` 的写法。 */
export function allOf(
  s: Pick<ConversationState, "allConversations" | "conversations">
): Conversation[] {
  return s.allConversations.length > 0 ? s.allConversations : s.conversations;
}

/** 把「全量列表 + 当前子模式」同步成可见列表。
 *  fallback 模式下（allConversations 为空、数据由 `setState({conversations})` 注入）
 *  不回写 allConversations —— 否则注入的数据会被固化成"全量源"，跨用例/跨调用残留。 */
export function withAll(s: ConversationState, all: Conversation[]) {
  if (s.allConversations.length === 0) {
    return { conversations: visibleOf(all, s.workSubMode) };
  }
  return { allConversations: all, conversations: visibleOf(all, s.workSubMode) };
}
