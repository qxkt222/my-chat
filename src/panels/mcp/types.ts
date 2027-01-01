// panels/mcp/types.ts — MCP 面板领域类型（W8-F）。
// 形状对照 docs/kernel-namespaces.md §mcpPolicy（W5-D kernel-mcp）与 dsh-mcp-manager 原生透传返回。
// 安全约定：env 只以「凭据引用 + 掩码」形态进入视图；明文密钥永不进入领域类型之外的持久状态。

/** `mcpPolicy/listServers[]` 的服务器记录（env 值只可能是 `@@secret:REF`、`${credential:REF}` 或空串）。 */
export interface McpServerRecord {
  id: string;
  name: string;
  serverName: string;
  transport: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
  createdAt: string;
  legacy: Record<string, unknown> | null;
}

/** env 存储值的展示形态（只暴露引用与掩码，绝不暴露原文）。 */
export interface EnvDisplayEntry {
  kind: "ref" | "empty" | "hidden";
  /** 凭据引用名（kind === "ref" 时非空；如 `MYCHAT_MCP_<ID>_<VAR>`）。 */
  ref: string | null;
}

/** 服务器 env 的一行展示（`key` + 引用/掩码）。 */
export interface EnvDisplayRow {
  key: string;
  display: EnvDisplayEntry;
}

/** mcpManager 透传的运行状态（`mcpPolicy/managerList` → `servers[].status`）。 */
export interface ManagerServerStatus {
  state: string;
  toolCount: number | null;
  lastError: string | null;
  reason: string | null;
  attempt: number | null;
  maxAttempts: number | null;
  nextRetryAtMs: number | null;
}

/** mcpManager 透传的一台服务器（`managerList` → `servers[]`）。 */
export interface ManagerServer {
  name: string;
  configured: boolean;
  status: ManagerServerStatus | null;
  authPhase: string | null;
  authError: string | null;
}

/** `mcpPolicy/managerList` 返回（无服务时 `available:false`）。 */
export interface ManagerListResult {
  available: boolean;
  servers: ManagerServer[];
  error: string | null;
}

/** `managerProbe` 的探测成功结果（`toolNames` 为服务器宣告的原始工具名）。 */
export interface ProbeSuccess {
  ok: true;
  toolNames: string[];
  truncated: boolean;
  serverInfo: { name: string; version: string } | null;
  durationMs: number | null;
}

/** `managerProbe` 的探测失败结果（连不上 / 鉴权失败等）。 */
export interface ProbeFailure {
  ok: false;
  stage: string;
  message: string;
  durationMs: number | null;
}

export type ProbeOutcome = ProbeSuccess | ProbeFailure;

/** 一次 managerProbe 调用的归一结果（`available:false` = mcpManager 服务不可用）。 */
export interface ManagerProbeResult {
  available: boolean;
  outcome: ProbeOutcome | null;
  error: string | null;
}

/** `mcpPolicy/listPolicies[]` 的策略记录。 */
export interface PolicyRecord {
  serverId: string;
  tool: string;
  action: string;
}

/** `mcpPolicy/listGrants[]` 的有效授权记录（`expiresAt` 为 unix 秒；0 = 永久/一次性）。 */
export interface GrantRecord {
  serverId: string;
  tool: string;
  expiresAt: number;
  oneTime: boolean;
}

/** 对话（lite）白名单条目。 */
export interface LiteEntry {
  serverId: string;
  tool: string;
}

/** `mcpPolicy/listLiteTools` / `setLiteTool` 返回。 */
export interface LiteLists {
  allows: LiteEntry[];
  excludes: LiteEntry[];
}

/** `mcpPolicy/listAudit[]` 的审计记录（`ts` 为 unix 秒；`argsPreview` 已由内核脱敏）。 */
export interface AuditRecord {
  ts: number;
  serverId: string;
  serverName: string;
  tool: string;
  argsPreview: string;
  ok: boolean;
}

/** `mcpPolicy/evaluateTool` 的决策预览。 */
export interface EvaluateResult {
  isMcp: boolean;
  decision: string;
  viaGrant: boolean;
  serverName: string | null;
  serverId: string | null;
  serverNameKnown: boolean;
  tool: string | null;
}

/** 归一后的错误信息（code 为空串表示无结构化错误码）。 */
export interface McpErrorInfo {
  code: string;
  message: string;
}

/** 编辑中的 env 行：`stored` 非 null = 已有行（留空 value 表示保持原引用）。 */
export interface EnvRowDraft {
  uid: string;
  key: string;
  stored: string | null;
  value: string;
}

/** 服务器编辑器草稿。 */
export interface ServerDraft {
  id: string | null;
  name: string;
  serverName: string;
  command: string;
  argsText: string;
  envRows: EnvRowDraft[];
  enabled: boolean;
}

/** 编辑器字段错误（错误文案 key + 可选变量）。 */
export interface DraftError {
  key: string;
  vars?: Record<string, string | number>;
}

export interface ServerDraftErrors {
  name?: string;
  command?: string;
  serverName?: string;
  env?: DraftError;
}

/** 面板提示条。 */
export interface McpNotice {
  kind: "ok" | "error" | "info";
  text: string;
}

/** 策略动作（含 clear = 清除该条策略）。 */
export type PolicyAction = "allow" | "ask" | "deny";

/** 单台服务器的探测缓存状态。 */
export interface ProbeCacheEntry {
  status: "probing" | "ok" | "failed" | "unavailable";
  outcome: ProbeOutcome | null;
  error: string | null;
}
