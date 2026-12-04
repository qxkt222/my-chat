import type { Message } from "./message";

// ── Conversation ─────────────────────────────────────────
/** 工作区子模式：chat=对话（轻量）/ work=工作（完整能力）。
 *  与 useAppModeStore.WorkSubMode 结构一致；类型层不反向依赖 store。 */
export type WorkSubMode = "chat" | "work";

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  model_name: string;
  messages: Message[];
  system_prompt?: string | undefined;
  /** Bound character card id (角色扮演). Empty for normal chats. */
  character_id?: string | undefined;
  /** Bound persona id (用户扮演). Empty = use the global active persona. */
  persona_id?: string | undefined;
  /** 会话级世界书绑定/摘要(RP 会话,与 tavern 对齐) */
  lorebookIds?: string[] | undefined;
  summary?: string | undefined;
  /** 自动记忆(工作模式):摘要时的消息数记账,距上次总结新增消息数判定 */
  summary_msg_count?: number | undefined;
  /** 会话归属的工作子模式。旧数据/旧导入件没有该字段 → 按 "work" 处理
   *  （后端 serde default + 前端 convWorkMode 双向兜底）。 */
  work_mode?: WorkSubMode | undefined;
}
