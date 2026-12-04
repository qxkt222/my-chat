// ── Message ──────────────────────────────────────────────
/** 错误分类（错误命名化）：与 lib/tauri.ts 的 classifyError 产出一一对应。
 *  持久化边界读到陌生字符串时由 parseErrorKind 丢弃，不要用 `as` 硬塞。 */
export type ErrorKind = "rate_limit" | "timeout" | "rejected" | "auth" | "overload" | "unknown";

export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  /** Model name that produced this message (empty for user/system) — used for multi-model comparison */
  model?: string | undefined;
  /** Thinking/reasoning text from reasoning models (e.g. DeepSeek v4) */
  reasoning?: string | undefined;
  /** Monotonic per-conversation insertion order — stabilizes ordering of same-ms messages */
  seq?: number | undefined;
  /** Stream/request error of a failed assistant message — rendered as a banner,
   *  kept separate from `content` so failures don't pollute the body */
  error?: string | undefined;
  /** 错误分类（错误命名化）：rate_limit / timeout / auth / overload / rejected / unknown */
  errorKind?: ErrorKind | undefined;
  /** 消息书签：长会话内标记关键消息，侧栏「书签」面板一键跳回 */
  bookmarked?: boolean | undefined;
  /** 酒馆模式内置翻译:AI 回复的中文/目标语言译文(独立于原文保存) */
  translation?: string | undefined;
  /** Swipe 滑卡:该回复的历史版本(第一版 = 首次生成;开场白含 alternate_greetings) */
  variants?: string[] | undefined;
  /** 当前显示的版本下标(默认 0) */
  variantIndex?: number | undefined;
}
