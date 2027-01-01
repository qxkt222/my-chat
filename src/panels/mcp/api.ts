// panels/mcp/api.ts — `mcpPolicy` ns（含 mcpManager 透传）的数据访问层（W8-F）。
// 只做 RPC 调用 + 宽容归一（wire 返回可能是任意 JSON）；错误都归一成 {code,message}。
// 端点名与 wire 参数名对照 docs/kernel-namespaces.md §mcpPolicy（W5-D）：
//   putServer ['server'] · setServerEnabled ['id','enabled'] · deleteServer ['id'] · listServers []
//   listPolicies [] · setPolicy ['serverId','tool','action'] · listGrants [] · grantTool ['serverId','tool','grantMinutes']
//   grantOnce ['serverId','tool'] · revokeTool ['serverId','tool'] · listLiteTools [] · setLiteTool ['serverId','tool','allowed']
//   listAudit ['limit'] · evaluateTool ['toolName'] · managerList [] · managerRestart ['name'] · managerProbe ['name']

import type { JsonObject, KernelClient } from "@/kernel/types";
import type {
  AuditRecord,
  EvaluateResult,
  GrantRecord,
  LiteEntry,
  LiteLists,
  ManagerListResult,
  ManagerProbeResult,
  ManagerServer,
  ManagerServerStatus,
  McpErrorInfo,
  McpServerRecord,
  PolicyRecord,
  ProbeOutcome,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

// ── 归一器 ─────────────────────────────────────────────────────────────────

export function normalizeServerRecord(raw: unknown): McpServerRecord | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const envRaw = raw["env"];
  const env: Record<string, string> = {};
  if (isRecord(envRaw)) {
    for (const [key, value] of Object.entries(envRaw))
      env[key] = typeof value === "string" ? value : "";
  }
  const legacy = recordOf(raw["legacy"]);
  return {
    id,
    name: str(raw["name"]),
    serverName: str(raw["serverName"]),
    transport: str(raw["transport"], "stdio"),
    command: str(raw["command"]),
    args: strArray(raw["args"]),
    env,
    enabled: raw["enabled"] === true,
    createdAt: str(raw["createdAt"]),
    legacy,
  };
}

export function normalizeServerList(raw: unknown): McpServerRecord[] {
  const out: McpServerRecord[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const record = normalizeServerRecord(item);
    if (record !== null) out.push(record);
  }
  return out;
}

export function normalizePolicyList(raw: unknown): PolicyRecord[] {
  const out: PolicyRecord[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isRecord(item)) continue;
    const serverId = str(item["serverId"]);
    const tool = str(item["tool"]);
    const action = str(item["action"]);
    if (serverId === "" || tool === "" || action === "") continue;
    out.push({ serverId, tool, action });
  }
  return out;
}

export function normalizeGrantList(raw: unknown): GrantRecord[] {
  const out: GrantRecord[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isRecord(item)) continue;
    const serverId = str(item["serverId"]);
    const tool = str(item["tool"]);
    if (serverId === "" || tool === "") continue;
    out.push({
      serverId,
      tool,
      expiresAt: numOrNull(item["expiresAt"]) ?? 0,
      oneTime: item["oneTime"] === true,
    });
  }
  return out;
}

function normalizeLiteEntries(raw: unknown): LiteEntry[] {
  const out: LiteEntry[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isRecord(item)) continue;
    const serverId = str(item["serverId"]);
    const tool = str(item["tool"]);
    if (serverId === "" || tool === "") continue;
    out.push({ serverId, tool });
  }
  return out;
}

export function normalizeLiteLists(raw: unknown): LiteLists {
  const r = isRecord(raw) ? raw : {};
  return {
    allows: normalizeLiteEntries(r["allows"]),
    excludes: normalizeLiteEntries(r["excludes"]),
  };
}

export function normalizeAuditList(raw: unknown): AuditRecord[] {
  const out: AuditRecord[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isRecord(item)) continue;
    out.push({
      ts: numOrNull(item["ts"]) ?? 0,
      serverId: str(item["serverId"]),
      serverName: str(item["serverName"]),
      tool: str(item["tool"]),
      argsPreview: str(item["argsPreview"]),
      ok: item["ok"] === true,
    });
  }
  return out;
}

function normalizeManagerStatus(raw: unknown): ManagerServerStatus | null {
  if (!isRecord(raw)) return null;
  const state = str(raw["state"]);
  if (state === "") return null;
  return {
    state,
    toolCount: numOrNull(raw["toolCount"]),
    lastError: strOrNull(raw["lastError"]),
    reason: strOrNull(raw["reason"]),
    attempt: numOrNull(raw["attempt"]),
    maxAttempts: numOrNull(raw["maxAttempts"]),
    nextRetryAtMs: numOrNull(raw["nextRetryAtMs"]),
  };
}

function normalizeManagerServer(raw: unknown): ManagerServer | null {
  if (!isRecord(raw)) return null;
  const name = str(raw["name"]);
  if (name === "") return null;
  const authorization = recordOf(raw["authorization"]);
  return {
    name,
    configured: raw["configured"] === true,
    status: normalizeManagerStatus(raw["status"]),
    authPhase: authorization !== null ? strOrNull(authorization["phase"]) : null,
    authError: authorization !== null ? strOrNull(authorization["lastError"]) : null,
  };
}

export function normalizeManagerList(raw: unknown): ManagerListResult {
  const r = isRecord(raw) ? raw : {};
  const servers: ManagerServer[] = [];
  for (const item of Array.isArray(r["servers"]) ? r["servers"] : []) {
    const server = normalizeManagerServer(item);
    if (server !== null) servers.push(server);
  }
  return {
    available: r["available"] === true,
    servers,
    error: strOrNull(r["error"]),
  };
}

/** managerProbe 返回 `{available, result?, error?}` → 归一（available=false 表示 mcpManager 不可用）。 */
export function normalizeManagerProbe(raw: unknown): ManagerProbeResult {
  const r = isRecord(raw) ? raw : {};
  const available = r["available"] === true;
  const error = strOrNull(r["error"]);
  const rawResult = recordOf(r["result"]);
  let outcome: ProbeOutcome | null = null;
  if (rawResult !== null) {
    if (rawResult["ok"] === true) {
      const info = recordOf(rawResult["serverInfo"]);
      outcome = {
        ok: true,
        toolNames: strArray(rawResult["toolNames"]),
        truncated: rawResult["truncated"] === true,
        serverInfo:
          info !== null && typeof info["name"] === "string" && typeof info["version"] === "string"
            ? { name: info["name"], version: info["version"] }
            : null,
        durationMs: numOrNull(rawResult["durationMs"]),
      };
    } else {
      outcome = {
        ok: false,
        stage: str(rawResult["stage"], "connect"),
        message: str(rawResult["message"], error ?? ""),
        durationMs: numOrNull(rawResult["durationMs"]),
      };
    }
  }
  return { available, outcome, error };
}

export function normalizeEvaluate(raw: unknown): EvaluateResult {
  const r = isRecord(raw) ? raw : {};
  return {
    isMcp: r["isMcp"] === true,
    decision: str(r["decision"], "not-mcp"),
    viaGrant: r["viaGrant"] === true,
    serverName: strOrNull(r["serverName"]),
    serverId: strOrNull(r["serverId"]),
    serverNameKnown: r["serverNameKnown"] === true,
    tool: strOrNull(r["tool"]),
  };
}

/** 把内核/RPC 错误归一为 {code,message}（保留错误码，供 UI 映射）。 */
export function describeRpcError(err: unknown): McpErrorInfo {
  if (isRecord(err)) {
    const code = strOrNull(err["code"]) ?? "";
    const message = strOrNull(err["message"]) ?? "";
    if (code !== "" || message !== "") return { code, message };
  }
  if (err instanceof Error) {
    const maybeCode = (err as { code?: unknown }).code;
    return { code: typeof maybeCode === "string" ? maybeCode : "", message: err.message };
  }
  return { code: "", message: String(err) };
}

// ── 服务器 ─────────────────────────────────────────────────────────────────

export async function listServers(kernel: KernelClient): Promise<McpServerRecord[]> {
  return normalizeServerList(await kernel.rpc<unknown>("mcpPolicy", "listServers", {}));
}

export async function putServer(
  kernel: KernelClient,
  server: JsonObject
): Promise<McpServerRecord> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "putServer", { server });
  const record = normalizeServerRecord(raw);
  if (record === null) {
    throw Object.assign(new Error("mcpPolicy/putServer returned no server record"), {
      code: "mcp/invalid-response",
    });
  }
  return record;
}

export async function setServerEnabled(
  kernel: KernelClient,
  id: string,
  enabled: boolean
): Promise<McpServerRecord> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "setServerEnabled", { id, enabled });
  const record = normalizeServerRecord(raw);
  if (record === null) {
    throw Object.assign(new Error("mcpPolicy/setServerEnabled returned no server record"), {
      code: "mcp/invalid-response",
    });
  }
  return record;
}

export async function deleteServer(kernel: KernelClient, id: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "deleteServer", { id });
  return isRecord(raw) && raw["deleted"] === true;
}

// ── 策略 ───────────────────────────────────────────────────────────────────

export async function listPolicies(kernel: KernelClient): Promise<PolicyRecord[]> {
  return normalizePolicyList(await kernel.rpc<unknown>("mcpPolicy", "listPolicies", {}));
}

/** action: allow / ask / deny / clear（clear 删除该条策略并返回 null）。 */
export async function setPolicy(
  kernel: KernelClient,
  serverId: string,
  tool: string,
  action: "allow" | "ask" | "deny" | "clear"
): Promise<PolicyRecord | null> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "setPolicy", { serverId, tool, action });
  if (!isRecord(raw)) return null;
  const record = normalizePolicyList([raw])[0];
  return record ?? null;
}

// ── 授权（grants） ──────────────────────────────────────────────────────────

export async function listGrants(kernel: KernelClient): Promise<GrantRecord[]> {
  return normalizeGrantList(await kernel.rpc<unknown>("mcpPolicy", "listGrants", {}));
}

export async function grantTool(
  kernel: KernelClient,
  serverId: string,
  tool: string,
  grantMinutes: number
): Promise<GrantRecord | null> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "grantTool", { serverId, tool, grantMinutes });
  return normalizeGrantList([raw])[0] ?? null;
}

export async function grantOnce(
  kernel: KernelClient,
  serverId: string,
  tool: string
): Promise<GrantRecord | null> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "grantOnce", { serverId, tool });
  return normalizeGrantList([raw])[0] ?? null;
}

export async function revokeTool(
  kernel: KernelClient,
  serverId: string,
  tool: string
): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "revokeTool", { serverId, tool });
  return isRecord(raw) && raw["revoked"] === true;
}

// ── 对话（lite）白名单 ──────────────────────────────────────────────────────

export async function listLiteTools(kernel: KernelClient): Promise<LiteLists> {
  return normalizeLiteLists(await kernel.rpc<unknown>("mcpPolicy", "listLiteTools", {}));
}

export async function setLiteTool(
  kernel: KernelClient,
  serverId: string,
  tool: string,
  allowed: boolean
): Promise<LiteLists> {
  return normalizeLiteLists(
    await kernel.rpc<unknown>("mcpPolicy", "setLiteTool", { serverId, tool, allowed })
  );
}

// ── 审计 ───────────────────────────────────────────────────────────────────

export async function listAudit(kernel: KernelClient, limit: number): Promise<AuditRecord[]> {
  return normalizeAuditList(await kernel.rpc<unknown>("mcpPolicy", "listAudit", { limit }));
}

// ── 决策预览 / mcpManager 透传 ──────────────────────────────────────────────

export async function evaluateTool(
  kernel: KernelClient,
  toolName: string
): Promise<EvaluateResult> {
  return normalizeEvaluate(await kernel.rpc<unknown>("mcpPolicy", "evaluateTool", { toolName }));
}

export async function managerList(kernel: KernelClient): Promise<ManagerListResult> {
  return normalizeManagerList(await kernel.rpc<unknown>("mcpPolicy", "managerList", {}));
}

export async function managerRestart(
  kernel: KernelClient,
  name: string
): Promise<{ available: boolean; ok: boolean; error: string | null }> {
  const raw = await kernel.rpc<unknown>("mcpPolicy", "managerRestart", { name });
  const r = isRecord(raw) ? raw : {};
  return { available: r["available"] === true, ok: r["ok"] === true, error: strOrNull(r["error"]) };
}

export async function managerProbe(
  kernel: KernelClient,
  name: string
): Promise<ManagerProbeResult> {
  return normalizeManagerProbe(await kernel.rpc<unknown>("mcpPolicy", "managerProbe", { name }));
}
