// 多智能体团队：与 Rust `db::teams` / `commands::team` 的 DTO 对应。
//
// 字段名与后端 serde 输出一致（后端字段全为 snake_case，没有 camelCase
// 转换，因为 TeamConfig 直接走 serde 而没经过 Tauri 的参数映射）。

export interface WorkerBudget {
  max_tokens: number;
  max_steps: number;
  timeout_secs: number;
}

export interface WorkerSpec {
  id: string;
  name: string;
  /** 一句话能力描述，经理据此决定派什么活 */
  description: string;
  system_prompt: string;
  /** 空 = 跟随经理模型 */
  model: string;
  skills: string[];
  /** `server_id/tool_name` 形式的 MCP 白名单 */
  mcp_tools: string[];
  /** 经理授予的横向通信权限，空 = 只能对经理汇报 */
  can_talk_to: string[];
  budget: WorkerBudget;
  persistent: boolean;
  /** 是否参与派活。禁用后经理看不到，但配置保留。 */
  enabled: boolean;
}

export interface ManagerSpec {
  model: string;
  system_prompt: string;
  temperature: number | null;
}

export interface TeamConfig {
  id: string;
  name: string;
  manager: ManagerSpec;
  workers: WorkerSpec[];
  created_at: string;
  updated_at: string;
}

// ── 运行期事件 ────────────────────────────────────────────

export type WorkerStatus =
  | { kind: "success" }
  | { kind: "partial"; missing: string[] }
  | { kind: "failed"; error: string; retryable: boolean };

export type StopReason =
  "completed" | "max_steps" | "token_budget" | "deadline" | "loop_capped" | "error" | "cancelled";

export interface TeamRunRequest {
  team_id: string;
  message: string;
  request_id: string;
  history: Array<{ role: string; content: string }>;
}

/** `team-stream` 事件的统一形状。`kind` 决定其余字段。 */
export type TeamStreamEvent =
  | { request_id: string; kind: "manager_message"; text: string }
  | {
      request_id: string;
      kind: "worker_start";
      worker_id: string;
      /** 后端每次派活生成的运行 id；旧后端可能不带，前端需要兜底生成 */
      run_id?: string;
      name: string;
      task: string;
    }
  | {
      request_id: string;
      kind: "worker_done";
      worker_id: string;
      run_id?: string;
      status: WorkerStatus;
      summary: string;
      steps: number;
      stop_reason: StopReason;
      tokens: number;
    }
  | {
      request_id: string;
      kind: "worker_tool";
      worker_id: string;
      run_id: string;
      phase: "start" | "end";
      /** 可读工具名（后端已去掉 UUID 前缀），如 `echo` */
      tool: string;
      /** MCP 工具所属 server；内部工具（ask_worker）不带此字段 */
      server_id?: string;
      /** start 时给 */
      args_preview?: string;
      /** end 时给 */
      result_preview?: string;
      /** end 时给 */
      duration_ms?: number;
      /** end 时给 */
      ok?: boolean;
    }
  | { request_id: string; kind: "persist_proposal"; worker_id: string; reason: string }
  | { request_id: string; kind: "done"; stop_reason: StopReason; text: string }
  | { request_id: string; kind: "error"; message: string };

/** 子体一次工具调用的展示记录（由 `worker_tool` 事件的 start/end 拼成）。 */
export interface ToolLogEntry {
  /** 唯一键，用于 React key */
  id: string;
  tool: string;
  argsPreview?: string;
  resultPreview?: string;
  durationMs?: number;
  ok?: boolean;
  /** 开始时间（毫秒时间戳），用于展示顺序 */
  startedAt: number;
}

/** 经理对话里的一条消息。子体活动的展开数据挂在对应的 delegate 上。 */
export interface TeamMessage {
  id: string;
  /** `system` 是运行时提示（如步数/预算/超时中止），由 store 生成，不参与 history。 */
  role: "user" | "manager" | "system";
  text: string;
  createdAt: number;
  /** 这一轮里经理派出去的子体运行记录 */
  workers?: WorkerRunRecord[];
}

export interface WorkerRunRecord {
  /** 一次派活的唯一标识；同一子体跨轮运行靠它区分，避免新结果盖到旧卡片。 */
  runId: string;
  workerId: string;
  name: string;
  task: string;
  status?: WorkerStatus;
  summary?: string;
  steps?: number;
  stopReason?: StopReason;
  tokens?: number;
  /** 本次运行的逐条工具调用日志（按发生顺序） */
  tools?: ToolLogEntry[];
  /** 运行中 / 已完成 */
  phase: "running" | "done";
}
