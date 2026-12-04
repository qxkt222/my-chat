import type { WorkSubMode } from "./conversation";

// ── Tauri IPC DTOs (mirrors the Rust command structs) ────
// The invoke layer returns `any`; typing the DTOs here removes the
// no-explicit-any noise from the stores.

export interface DbConvDto {
  id: string;
  title: string;
  model_name: string;
  system_prompt: string;
  created_at: string;
  updated_at: string;
  character_id?: string;
  persona_id?: string;
  /** 自动记忆摘要(工作/酒馆自动记忆持久化) */
  summary?: string;
  /** 摘要时的消息数记账(距上次总结新增消息数判定) */
  summary_msg_count?: number;
  /** 会话归属的工作子模式；旧库/旧导入件缺字段时后端返回 "work" */
  work_mode?: WorkSubMode;
}

export interface DbMsgDto {
  id: string;
  conv_id: string;
  role: string;
  content: string;
  timestamp: string;
  token_count: number;
  model?: string;
  reasoning?: string;
  seq?: number;
  error?: string;
  /** 错误分类（错误命名化）：rate_limit / timeout / auth / overload / rejected / unknown */
  error_kind?: string;
  /** 消息书签 */
  bookmarked?: boolean;
}

export interface DbModelDto {
  name: string;
  provider: string;
  api_url: string;
  /** Encrypted (ENC:…) or — via list_models_decrypted — plaintext key */
  api_key_encrypted: string;
  model: string;
  params_json: string;
}

export interface DbSkillDto {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  model: string;
  temperature: number | null;
  category: string;
  tags_json: string;
  created_at: string;
  updated_at: string;
  tools_json?: string;
  memory_tags?: string;
  /** 对话模式可用；Rust 侧缺省 false */
  lite_enabled?: boolean;
}

export interface McpServerDto {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  enabled: boolean;
  created_at: string;
}

export interface McpToolDto {
  name: string;
  description: string;
  input_schema: unknown;
}

export interface McpToolResultDto {
  ok: boolean;
  content: string;
  /** MCP Apps 富 UI:工具声明的 ui:// 资源 HTML(沙箱 iframe 渲染) */
  ui_html?: string;
}

export interface BackupInfoDto {
  name: string;
  path: string;
  ts: number;
  size_mb: number;
}
