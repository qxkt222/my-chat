// ── Skills / Agent ───────────────────────────────────────
export interface Skill {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  model: string;
  temperature: number | null;
  category: string;
  tags: string[];
  created_at: string;
  updated_at: string;
  /** 绑定的 MCP 工具 JSON 数组字符串（Agent 能力），如 ["server/tool"] */
  tools_json?: string;
  /** 绑定的记忆标签 JSON 数组字符串（Agent 记忆） */
  memory_tags?: string;
  /**
   * 对话模式可用（默认 false）。仅在「工作」子模式的 `chat` 下参与技能过滤；
   * 旧技能升级后没有该字段 → 视为不可用，需显式勾选。
   */
  lite_enabled?: boolean;
}
