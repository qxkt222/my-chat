// ── Model / API ──────────────────────────────────────────
export interface ModelConfig {
  name: string;
  provider: string; // adapter id
  api_url: string;
  api_key: string;
  model: string;
  parameters?: ModelParameters;
}

export interface ModelParameters {
  temperature?: number;
  max_tokens?: number;
  /** 模型上下文窗口(token 预算系统:总量 = context_window × usage_pct;缺省保守 8192) */
  context_window?: number;
  top_p?: number;
  top_k?: number;
  /** 本地后端(vLLM/llama.cpp)扩展采样器 */
  repetition_penalty?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  min_p?: number;
  /** DRY / Mirostat (llama.cpp 本地端点) */
  mirostat?: number; // 0=关 1/2=开
  mirostat_tau?: number; // 默认 5.0
  mirostat_eta?: number; // 默认 0.1
  dry_multiplier?: number; // 默认 0.8
  dry_base?: number; // 默认 1.75
  dry_allowed_length?: number; // 默认 2
  dry_penalty_last_n?: number; // 默认 -1(全部)
}

/** 采样器预设(酒馆 API 响应配置存档):温度/top_p/top_k/重复惩罚等 */
export interface SamplerPreset {
  id: string;
  name: string;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  repetition_penalty?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  min_p?: number;
  mirostat?: number;
  mirostat_tau?: number;
  mirostat_eta?: number;
  dry_multiplier?: number;
  dry_base?: number;
  dry_allowed_length?: number;
  dry_penalty_last_n?: number;
}

/** 模型包装器预设:模型 + 知识库 + 工具集 + 人设 打包成可切换预设(Open WebUI 式) */
export interface ModelWrapper {
  id: string;
  name: string;
  description: string;
  modelName: string;
  kbId?: string;
  systemPrompt?: string;
  created_at: string;
}

/** 三层指令作用域:项目级指令(全局 < 项目/知识库 < 会话) */
export interface ProjectInstruction {
  id: string;
  name: string;
  kbId?: string;
  instruction: string;
  created_at: string;
}

/** Token 预算系统配置:监控 + 手动/自动双模式(默认自动) */
export interface BudgetConfig {
  /** auto = 发送前按优先级自动收缩;manual = 只监控提示不自动砍 */
  mode: "auto" | "manual";
  /** 上下文窗口使用率(%)——总量 = context_window × usage_pct / 100 */
  usage_pct: number;
  /** 缺省上下文窗口(模型未配置 context_window 时用) */
  default_context_window: number;
}

/** 连接配置档案(酒馆 Connection Profiles):一套 API 连接信息,一键应用到当前模型 */
export interface ConnectionProfile {
  id: string;
  name: string;
  api_url: string;
  api_key: string;
  model: string;
  created_at: string;
}
