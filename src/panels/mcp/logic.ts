// panels/mcp/logic.ts — MCP 面板纯函数（W8-F）：env 掩码展示 / 工具名与策略矩阵 / 授权过期 /
// lite 白名单 / 运行状态文案 / 服务器草稿校验与载荷 / 错误码映射。
// 安全红线：env 记录值只以「凭据引用 + 掩码」形态展示；本模块从不返回 env 明文。

import type { JsonObject } from "@/kernel/types";
import type { McpT } from "./i18n";
import type {
  AuditRecord,
  DraftError,
  EnvDisplayEntry,
  EnvDisplayRow,
  EnvRowDraft,
  EvaluateResult,
  GrantRecord,
  LiteLists,
  ManagerListResult,
  ManagerServer,
  ManagerServerStatus,
  McpErrorInfo,
  McpServerRecord,
  PolicyRecord,
  ProbeOutcome,
  ServerDraft,
  ServerDraftErrors,
} from "./types";

/** 审计滚动窗口上限（与 kernel-mcp AUDIT_RING_LIMIT 一致）。 */
export const AUDIT_LIMIT = 500;

/** 授权有效期上限（分钟；365 天，与 kernel-mcp MAX_GRANT_MINUTES 一致）。 */
export const MAX_GRANT_MINUTES = 525_600;

/** 内核禁止覆盖的高危 env 变量（与 kernel-mcp BLOCKED_ENV_KEYS 一致；大小写不敏感，DYLD_* 前缀）。 */
export const BLOCKED_ENV_KEYS: readonly string[] = [
  "PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONSTARTUP",
  "BASH_ENV",
  "ENV",
  "RUBYOPT",
  "PERL5OPT",
];

const SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function isKernelUsable(state: string): boolean {
  return state === "ready" || state === "degraded";
}

export function isSchemaTooNew(code: string): boolean {
  const normalized = code
    .trim()
    .toLowerCase()
    .replace(/[-/\s]/g, "_");
  return normalized.includes("schema_too_new");
}

// ── env 展示（只暴露引用与掩码） ────────────────────────────────────────────

/**
 * 存储的 env 值 → 展示形态：
 *  - `@@secret:REF`（内核持久化的标记）→ ref = REF；
 *  - `${credential:REF}` 模板 → ref = REF；
 *  - 空串 → empty；
 *  - 其它任何值 → hidden（绝不展示原文）。
 */
export function describeEnvValue(stored: string): EnvDisplayEntry {
  if (stored === "") return { kind: "empty", ref: null };
  if (stored.startsWith("@@secret:")) {
    const ref = stored.slice("@@secret:".length);
    return ref === "" ? { kind: "hidden", ref: null } : { kind: "ref", ref };
  }
  const template = /^\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(stored);
  if (template !== null) {
    const ref = template[1];
    if (ref !== undefined && ref !== "") return { kind: "ref", ref };
  }
  return { kind: "hidden", ref: null };
}

/** 一台服务器的 env 展示行（按变量名排序；值只含引用/掩码标记）。 */
export function envDisplayRows(server: McpServerRecord): EnvDisplayRow[] {
  return Object.keys(server.env)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({ key, display: describeEnvValue(server.env[key] ?? "") }));
}

export function isBlockedEnvKey(name: string): boolean {
  const upper = name.trim().toUpperCase();
  return BLOCKED_ENV_KEYS.includes(upper) || upper.startsWith("DYLD_");
}

// ── 工具名 / 策略矩阵 ───────────────────────────────────────────────────────

/** DSH MCP 工具名：`mcp__<serverName>__<tool>`。 */
export function mcpToolName(serverName: string, tool: string): string {
  return `mcp__${serverName}__${tool}`;
}

/** 工具列展示名：通配符 `*` → `<serverName>/*`，普通工具 → `mcp__<serverName>__<tool>`。 */
export function toolDisplayName(serverName: string, tool: string): string {
  return tool === "*" ? `${serverName}/*` : mcpToolName(serverName, tool);
}

/** 某服务器某工具当前策略（无 → null）。 */
export function policyActionOf(
  policies: readonly PolicyRecord[],
  serverId: string,
  tool: string
): string | null {
  const hit = policies.find((p) => p.serverId === serverId && p.tool === tool);
  return hit === undefined ? null : hit.action;
}

export interface PolicyRow {
  tool: string;
  wildcard: boolean;
  action: string | null;
}

/**
 * 策略矩阵行：首行通配符 `*`（整台服务器），随后按 探测工具 ∪ 已有策略工具（去重排序，
 * 排除 `*`）列出。已有策略但不在探测结果里的工具也会出现（可查看/清除）。
 */
export function policyRows(
  serverId: string,
  probedTools: readonly string[],
  policies: readonly PolicyRecord[]
): PolicyRow[] {
  const tools = new Set<string>();
  for (const tool of probedTools) {
    const t = tool.trim();
    if (t !== "" && t !== "*") tools.add(t);
  }
  for (const policy of policies) {
    if (policy.serverId !== serverId) continue;
    const t = policy.tool.trim();
    if (t !== "" && t !== "*") tools.add(t);
  }
  const rows: PolicyRow[] = [
    { tool: "*", wildcard: true, action: policyActionOf(policies, serverId, "*") },
  ];
  for (const tool of [...tools].sort((a, b) => a.localeCompare(b))) {
    rows.push({ tool, wildcard: false, action: policyActionOf(policies, serverId, tool) });
  }
  return rows;
}

// ── 授权（grants） ──────────────────────────────────────────────────────────

export type GrantStateKind = "oneTime" | "permanent" | "expired" | "temporary";

export interface GrantState {
  kind: GrantStateKind;
  /** 过期时间（毫秒；仅 temporary 非 null）。 */
  expiresAtMs: number | null;
  /** 剩余分钟（向上取整；仅 temporary 非 null）。 */
  remainingMinutes: number | null;
}

export function grantState(grant: GrantRecord, nowSecs: number): GrantState {
  if (grant.expiresAt === 0) {
    return {
      kind: grant.oneTime ? "oneTime" : "permanent",
      expiresAtMs: null,
      remainingMinutes: null,
    };
  }
  if (grant.expiresAt <= nowSecs) {
    return { kind: "expired", expiresAtMs: grant.expiresAt * 1000, remainingMinutes: 0 };
  }
  return {
    kind: "temporary",
    expiresAtMs: grant.expiresAt * 1000,
    remainingMinutes: Math.ceil((grant.expiresAt - nowSecs) / 60),
  };
}

export function isValidGrantMinutes(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_GRANT_MINUTES;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 毫秒时间戳 → 本地 `YYYY-MM-DD HH:mm`。 */
export function formatDateTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 审计 `ts`（unix 秒）→ 本地 `YYYY-MM-DD HH:mm:ss`。 */
export function formatAuditTime(tsSecs: number): string {
  if (!Number.isFinite(tsSecs) || tsSecs <= 0) return "";
  const d = new Date(tsSecs * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return `${formatDateTime(tsSecs * 1000)}:${pad2(d.getSeconds())}`;
}

/** 授权/白名单里的工具展示：`*` → 全部工具，否则原样。 */
export function grantToolLabel(tool: string): string {
  return tool === "*" ? "*" : tool;
}

// ── 对话（lite）白名单 ──────────────────────────────────────────────────────

export type LiteCellState = "allow" | "exclude" | "unset";

function hasEntry(
  entries: readonly { serverId: string; tool: string }[],
  serverId: string,
  tool: string
): boolean {
  return entries.some((e) => e.serverId === serverId && e.tool === tool);
}

/** 某 (serverId, tool) 在白名单里的显式状态（allow / exclude 墓碑 / unset）。 */
export function liteCellState(lists: LiteLists, serverId: string, tool: string): LiteCellState {
  if (hasEntry(lists.excludes, serverId, tool)) return "exclude";
  if (hasEntry(lists.allows, serverId, tool)) return "allow";
  return "unset";
}

/** 镜像内核 `isLiteAllowed`：显式排除（工具或 *）优先；否则工具或 * 任一允许即放行。 */
export function liteEffective(lists: LiteLists, serverId: string, tool: string): boolean {
  const match = (entries: readonly { serverId: string; tool: string }[]): boolean =>
    entries.some((e) => e.serverId === serverId && (e.tool === tool || e.tool === "*"));
  if (match(lists.excludes)) return false;
  return match(lists.allows);
}

export interface LiteRow {
  tool: string;
  wildcard: boolean;
  state: LiteCellState;
  effective: boolean;
}

/** 对话白名单行：首行 `*`，随后 探测工具 ∪ 白名单已有工具（去重排序，排除 `*`）。 */
export function liteRows(
  serverId: string,
  probedTools: readonly string[],
  lists: LiteLists
): LiteRow[] {
  const tools = new Set<string>();
  for (const tool of probedTools) {
    const t = tool.trim();
    if (t !== "" && t !== "*") tools.add(t);
  }
  for (const entry of [...lists.allows, ...lists.excludes]) {
    if (entry.serverId !== serverId) continue;
    const t = entry.tool.trim();
    if (t !== "" && t !== "*") tools.add(t);
  }
  const rows: LiteRow[] = [
    {
      tool: "*",
      wildcard: true,
      state: liteCellState(lists, serverId, "*"),
      effective: liteEffective(lists, serverId, "*"),
    },
  ];
  for (const tool of [...tools].sort((a, b) => a.localeCompare(b))) {
    rows.push({
      tool,
      wildcard: false,
      state: liteCellState(lists, serverId, tool),
      effective: liteEffective(lists, serverId, tool),
    });
  }
  return rows;
}

// ── mcpManager 透传运行状态 ──────────────────────────────────────────────────

export interface ManagerStatusView {
  label: string;
  tone: "success" | "warning" | "danger" | "neutral";
  lastError: string | null;
}

export function findManagerServer(
  list: ManagerListResult | null,
  serverName: string
): ManagerServer | null {
  if (list === null) return null;
  return list.servers.find((server) => server.name === serverName) ?? null;
}

/** 运行状态 → 文案 + 色调 + 最近错误（服务器连不上/鉴权失败等 lastError 原样展示，DSH 已脱敏）。 */
export function describeManagerStatus(
  status: ManagerServerStatus | null,
  t: McpT
): ManagerStatusView {
  if (status === null) {
    return {
      label: t("panel.mcp.status.unknown", { state: "—" }),
      tone: "neutral",
      lastError: null,
    };
  }
  const lastError = status.lastError !== null && status.lastError !== "" ? status.lastError : null;
  switch (status.state) {
    case "connected":
      return {
        label: t("panel.mcp.status.connected", { n: status.toolCount ?? 0 }),
        tone: "success",
        lastError,
      };
    case "connecting":
      return { label: t("panel.mcp.status.connecting"), tone: "warning", lastError };
    case "reconnecting":
      return {
        label: t("panel.mcp.status.reconnecting", { attempt: status.attempt ?? 0 }),
        tone: "warning",
        lastError,
      };
    case "failed":
      return { label: t("panel.mcp.status.failed"), tone: "danger", lastError };
    case "waiting-credentials":
      return { label: t("panel.mcp.status.waitingCredentials"), tone: "warning", lastError };
    case "waiting-authorization":
      return { label: t("panel.mcp.status.waitingAuthorization"), tone: "warning", lastError };
    case "disabled":
      return { label: t("panel.mcp.status.disabled"), tone: "neutral", lastError };
    case "closed":
      return { label: t("panel.mcp.status.closed"), tone: "neutral", lastError };
    default:
      return {
        label: t("panel.mcp.status.unknown", { state: status.state }),
        tone: "neutral",
        lastError,
      };
  }
}

/** 探测结果里的工具名列表（失败/无结果 → []）。 */
export function probeToolNames(outcome: ProbeOutcome | null): string[] {
  if (outcome === null || outcome.ok === false) return [];
  return outcome.toolNames;
}

// ── 决策预览展示 ────────────────────────────────────────────────────────────

export function describeEvaluate(t: McpT, result: EvaluateResult): string {
  if (result.isMcp === false) return t("panel.mcp.tools.evalNotMcp");
  const source = result.viaGrant
    ? t("panel.mcp.tools.evalViaGrant")
    : t("panel.mcp.tools.evalViaPolicy");
  const base = t("panel.mcp.tools.evalResult", { decision: result.decision, source });
  return result.serverNameKnown ? base : `${base} ${t("panel.mcp.tools.evalUnknownServer")}`;
}

// ── 审计归一辅助 ────────────────────────────────────────────────────────────

export function auditServerLabel(record: AuditRecord): string {
  return record.serverName !== "" ? record.serverName : record.serverId;
}

// ── 服务器草稿（编辑 / 新建） ────────────────────────────────────────────────

let envUidCounter = 0;

function nextEnvUid(): string {
  envUidCounter += 1;
  return `env-row-${envUidCounter}`;
}

export function newEnvRow(key = "", stored: string | null = null, value = ""): EnvRowDraft {
  return { uid: nextEnvUid(), key, stored, value };
}

export function emptyServerDraft(): ServerDraft {
  return {
    id: null,
    name: "",
    serverName: "",
    command: "",
    argsText: "",
    envRows: [],
    enabled: true,
  };
}

/**
 * 从服务器记录生成编辑草稿：已有 env 只携带存储标记（`@@secret:REF` / 空串）与变量名，
 * 新值输入框一律留空（明文永不回填 DOM）。
 */
export function draftFromServer(server: McpServerRecord): ServerDraft {
  const envRows: EnvRowDraft[] = Object.keys(server.env)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => newEnvRow(key, server.env[key] ?? "", ""));
  return {
    id: server.id,
    name: server.name,
    serverName: server.serverName,
    command: server.command,
    argsText: server.args.join("\n"),
    envRows,
    enabled: server.enabled,
  };
}

/** 草稿 env 行 → wire env 对象：已有行留空 = 保持原存储标记；填新值 = 覆盖；新行空值忽略。 */
export function buildEnvPayload(rows: readonly EnvRowDraft[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key === "") continue;
    if (row.stored !== null) {
      env[key] = row.value === "" ? row.stored : row.value;
    } else if (row.value !== "") {
      env[key] = row.value;
    }
  }
  return env;
}

/** 解析 args 文本（每行一个参数；去空白、去空行）。 */
export function parseArgsText(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const arg = line.trim();
    if (arg !== "") out.push(arg);
  }
  return out;
}

/** 校验服务器草稿：必填项 / serverName 语法 / env 空键、重复、高危变量。 */
export function validateServerDraft(draft: ServerDraft): ServerDraftErrors {
  const errors: ServerDraftErrors = {};
  if (draft.name.trim() === "") errors.name = "panel.mcp.servers.form.errName";
  if (draft.command.trim() === "") errors.command = "panel.mcp.servers.form.errCommand";
  const serverName = draft.serverName.trim();
  if (serverName !== "" && !SERVER_NAME_RE.test(serverName)) {
    errors.serverName = "panel.mcp.servers.form.errServerName";
  }
  const seen = new Set<string>();
  for (const row of draft.envRows) {
    const key = row.key.trim();
    const contributes = row.stored !== null || row.value !== "";
    if (!contributes) continue;
    if (key === "") {
      errors.env = { key: "panel.mcp.servers.form.errEnvKey" };
      break;
    }
    if (seen.has(key)) {
      errors.env = { key: "panel.mcp.servers.form.errEnvDup", vars: { name: key } };
      break;
    }
    seen.add(key);
    if (isBlockedEnvKey(key)) {
      errors.env = { key: "panel.mcp.servers.form.errEnvBlocked", vars: { name: key } };
      break;
    }
  }
  return errors;
}

export function draftErrorText(t: McpT, error: DraftError): string {
  return t(error.key, error.vars);
}

/**
 * 草稿 → `mcpPolicy/putServer {server}` 的 wire 载荷。
 * env：已有行留空 = 原 `@@secret:REF` 标记回传（内核透传）；新值原样提交，由内核写入凭据库并只保存 `@@secret:REF`。
 */
export function draftToServerPayload(draft: ServerDraft): JsonObject {
  const server: JsonObject = {
    name: draft.name.trim(),
    command: draft.command.trim(),
    args: parseArgsText(draft.argsText),
    env: buildEnvPayload(draft.envRows),
    enabled: draft.enabled,
  };
  if (draft.id !== null) server.id = draft.id;
  const serverName = draft.serverName.trim();
  if (serverName !== "") server.serverName = serverName;
  return server;
}

// ── 错误码映射 ──────────────────────────────────────────────────────────────

export function errorMessageKey(code: string): string {
  const c = code.trim().toLowerCase();
  if (isSchemaTooNew(code)) return "panel.mcp.err.schemaTooNew";
  switch (c) {
    case "mcp/invalid-argument":
      return "panel.mcp.err.invalidArgument";
    case "mcp/conflict":
      return "panel.mcp.err.conflict";
    case "mcp/not-found":
      return "panel.mcp.err.notFound";
    case "mcp/credentials-unavailable":
      return "panel.mcp.err.credentialsUnavailable";
    case "mcp/storage-unavailable":
      return "panel.mcp.err.storageUnavailable";
    case "kernel/not-ready":
    case "kernel/starting":
    case "kernel/timeout":
    case "kernel/transport":
    case "kernel/http-error":
    case "kernel/unauthorized":
    case "kernel/forbidden":
    case "kernel/aborted":
    case "kernel/mux-closed":
      return "panel.mcp.err.kernelUnavailable";
    default:
      return "panel.mcp.err.generic";
  }
}

export function isGenericErrorKey(key: string): boolean {
  return key === "panel.mcp.err.generic" || key === "panel.mcp.err.kernelUnavailable";
}

export function describeMcpError(t: McpT, info: McpErrorInfo): string {
  const key = errorMessageKey(info.code);
  const message = info.message !== "" ? info.message : info.code;
  return t(key, { message });
}
