// panels/team/api.ts — 代理团队面板的内核调用面（W8-D）。
// 只经 PanelProps.kernel（rpc / stream）；不直接用 fetch / invoke / localStorage（FREEZE FC-02）。
//
// wire 实参契约（W7 验收 P0 教训）：`kernel.rpc(ns, method, args)` 的 args 顶层键 ==
// DSH Host 方法形参名（docs/kernel-namespaces.md 各 ns 方法表 / §4）。
//   · my-chat `teams` ns（docs §5 teams，kernel-teams/src/index.ts 实装）：
//       listLegacyTeams() / getLegacyTeam(teamId) / listLegacyMessages(teamId) /
//       listAgentTeams() / getAgentTeam(teamId) / putAgentTeam(team) / deleteAgentTeam(teamId) /
//       listPresets() / getTaskboard(rootSessionId)
//   · my-chat `presets` ns：usage()
//   · DSH 原生（sidecar/vendor/@deepseek-ai/*/lib/typert.remote-client.js 的 TYPERT_REMOTE 实测）：
//       agentPresets/list() / agentPresets/read(agentPreset)
//       agentTeams/setEnabled(agent → wire agentId, enabled)
//       subagents/interruptByUser(childSessionId) / subagents/prompt(request) / subagents/selectModelByUser(request)
//       session/list(_request) / session/create(request) / session/prompt(request) / session/state(request) /
//       session/projections(request) / session/events(request) / session/observeEvent(request)（stream）
// 注意：`agent_teams` 只是 mychat_teams 域的存储表名（DSH 表名小写约束），DSH 原生 ns 仍叫 `agentTeams`，
// 且只暴露 `setEnabled` 一个 Remote 方法；任务板写入是 LLM 工具 team_task_*，不是 Remote 端点。

import type { JsonValue, KernelClient } from "@/kernel/types";
import * as logic from "./logic";
import type {
  AgentTeam,
  AgentTeamDraft,
  LegacyMessage,
  LegacyTeam,
  PresetDocument,
  PresetRow,
  SessionAddress,
  SessionProjectionView,
  SessionRow,
  SessionState,
  Taskboard,
  UsageReport,
} from "./types";

/** JSON 往返后的 wire 值（只允许 JSON；去掉 undefined 字段）。 */
function wire<T>(value: T): JsonValue {
  return JSON.parse(JSON.stringify(value === undefined ? null : value)) as JsonValue;
}

/** 生成 RPC 幂等请求 id（session/prompt、subagents/prompt 持久化在消息上）。 */
export function mintRequestId(prefix = "team"): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c !== undefined && typeof c.randomUUID === "function") return `${prefix}-${c.randomUUID()}`;
  const rand = Math.random().toString(36).slice(2, 12);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

// ── teams ns ────────────────────────────────────────────────────

export async function listAgentTeams(kernel: KernelClient): Promise<AgentTeam[]> {
  return logic.normalizeAgentTeams(await kernel.rpc<unknown>("teams", "listAgentTeams", {}));
}

export async function getAgentTeam(
  kernel: KernelClient,
  teamId: string
): Promise<AgentTeam | null> {
  const raw = await kernel.rpc<unknown>("teams", "getAgentTeam", { teamId });
  if (raw === null || raw === undefined) return null;
  return logic.normalizeAgentTeam(raw, teamId);
}

export async function putAgentTeam(
  kernel: KernelClient,
  team: AgentTeamDraft | AgentTeam
): Promise<AgentTeam> {
  return logic.normalizeAgentTeam(
    await kernel.rpc<unknown>("teams", "putAgentTeam", { team: wire(team) })
  );
}

export async function deleteAgentTeam(kernel: KernelClient, teamId: string): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("teams", "deleteAgentTeam", { teamId });
  return logic.isRecord(raw) && raw["deleted"] === true;
}

export async function listTeamPresets(kernel: KernelClient): Promise<PresetRow[]> {
  return logic.normalizePresetRows(await kernel.rpc<unknown>("teams", "listPresets", {}));
}

export async function getTaskboard(
  kernel: KernelClient,
  rootSessionId: string
): Promise<Taskboard> {
  return logic.normalizeTaskboard(
    await kernel.rpc<unknown>("teams", "getTaskboard", { rootSessionId }),
    rootSessionId
  );
}

export async function listLegacyTeams(kernel: KernelClient): Promise<LegacyTeam[]> {
  return logic.normalizeLegacyTeams(await kernel.rpc<unknown>("teams", "listLegacyTeams", {}));
}

export async function getLegacyTeam(
  kernel: KernelClient,
  teamId: string
): Promise<LegacyTeam | null> {
  const raw = await kernel.rpc<unknown>("teams", "getLegacyTeam", { teamId });
  if (raw === null || raw === undefined) return null;
  return logic.normalizeLegacyTeam(raw);
}

export async function listLegacyMessages(
  kernel: KernelClient,
  teamId: string
): Promise<LegacyMessage[]> {
  return logic.normalizeLegacyMessages(
    await kernel.rpc<unknown>("teams", "listLegacyMessages", { teamId })
  );
}

// ── presets ns（tokenMeter 聚合） ──────────────────────────────

export async function getUsage(kernel: KernelClient): Promise<UsageReport> {
  return logic.normalizeUsageReport(await kernel.rpc<unknown>("presets", "usage", {}));
}

// ── DSH 原生：agentPresets ─────────────────────────────────────

/** `agentPresets/list` → `{presets:[{id, isDefault, name?, description?, order?, broken?}]}`。 */
export async function listAgentPresets(kernel: KernelClient): Promise<PresetRow[]> {
  return logic.normalizePresetRows(await kernel.rpc<unknown>("agentPresets", "list", {}));
}

/** `agentPresets/read(agentPreset)` → `{agentPreset, content, name?, description?}`（只读 YAML）。 */
export async function readAgentPreset(
  kernel: KernelClient,
  agentPreset: string
): Promise<PresetDocument> {
  return logic.normalizePresetDocument(
    await kernel.rpc<unknown>("agentPresets", "read", { agentPreset }),
    agentPreset
  );
}

// ── DSH 原生：agentTeams ───────────────────────────────────────

/**
 * `agentTeams/setEnabled({agentId, enabled})`：根会话（live root）启用/停用团队模式。
 * 返回 void（undefined）；`agentId` 是 lookup 参数的 wire 名（typert: agent → wire agentId）。
 */
export async function setTeamEnabled(
  kernel: KernelClient,
  agentId: string,
  enabled: boolean
): Promise<void> {
  await kernel.rpc<JsonValue>("agentTeams", "setEnabled", { agentId, enabled });
}

// ── DSH 原生：subagents ────────────────────────────────────────

/** `subagents/interruptByUser({childSessionId})` → `{accepted:true}`。 */
export async function interruptSubagent(
  kernel: KernelClient,
  childSessionId: string
): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("subagents", "interruptByUser", { childSessionId });
  return logic.isRecord(raw) && raw["accepted"] === true;
}

/**
 * `subagents/prompt({request:{requestId, childSessionId, delivery, content}})` → `{messageId}`。
 * 发给成员子代理的 inbox。
 */
export async function promptSubagent(
  kernel: KernelClient,
  payload: logic.SubagentPromptPayload
): Promise<string> {
  const raw = await kernel.rpc<unknown>("subagents", "prompt", { request: wire(payload) });
  return logic.isRecord(raw) && typeof raw["messageId"] === "string" ? raw["messageId"] : "";
}

/** `subagents/selectModelByUser({request:{childSessionId, provider, model, reasoningEffort?}})`。 */
export async function selectSubagentModel(
  kernel: KernelClient,
  request: {
    childSessionId: string;
    provider: string;
    model: string;
    reasoningEffort?: string;
  }
): Promise<{ provider: string; model: string } | null> {
  const raw = await kernel.rpc<unknown>("subagents", "selectModelByUser", {
    request: wire(request),
  });
  if (!logic.isRecord(raw) || !logic.isRecord(raw["selected"])) return null;
  const selected = raw["selected"];
  const provider = logic.str(selected["provider"]);
  const model = logic.str(selected["model"]);
  return provider !== null && model !== null ? { provider, model } : null;
}

// ── DSH 原生：session ──────────────────────────────────────────

/** `session/list({_request:{}})` → `{items:[…]}`。 */
export async function listSessions(kernel: KernelClient): Promise<SessionRow[]> {
  return logic.normalizeSessionRows(await kernel.rpc<unknown>("session", "list", { _request: {} }));
}

/** `session/create({request:{agentPreset?}})` → `{sessionId, agentPreset?}`。 */
export async function createSession(
  kernel: KernelClient,
  request: { agentPreset?: string }
): Promise<{ sessionId: string; agentPreset: string | null }> {
  const raw = await kernel.rpc<unknown>("session", "create", { request: wire(request) });
  const r = logic.isRecord(raw) ? raw : {};
  return { sessionId: logic.str(r["sessionId"]) ?? "", agentPreset: logic.str(r["agentPreset"]) };
}

/** `session/prompt({request:{requestId, sessionId, mode, content}})` → `{accepted:true}`。 */
export async function promptSession(
  kernel: KernelClient,
  payload: logic.SessionPromptPayload
): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("session", "prompt", { request: wire(payload) });
  return logic.isRecord(raw) && raw["accepted"] === true;
}

/** `session/state({request:{sessionId}})` → `{cursor, active, running, queue, pendingInput}`。 */
export async function readSessionState(
  kernel: KernelClient,
  sessionId: string
): Promise<SessionState> {
  return logic.normalizeSessionState(
    await kernel.rpc<unknown>("session", "state", { request: { sessionId } })
  );
}

/** `session/projections({request:{sessionId}})` → `{kind, asOfSeq, values}` | null。 */
export async function readSessionProjections(
  kernel: KernelClient,
  sessionId: string
): Promise<SessionProjectionView | null> {
  return logic.normalizeSessionProjection(
    await kernel.rpc<unknown>("session", "projections", { request: { sessionId } })
  );
}

/** `session/events({request:{address, maxMessages?}})` → `{cursor, records, hasMore}`。 */
export async function readSessionEvents(
  kernel: KernelClient,
  address: SessionAddress,
  options: { maxMessages?: number; beforeSeq?: number } = {}
): Promise<logic.EventsPage> {
  const request: Record<string, unknown> = { address };
  if (options.maxMessages !== undefined) request["maxMessages"] = options.maxMessages;
  if (options.beforeSeq !== undefined) request["beforeSeq"] = options.beforeSeq;
  return logic.normalizeEventsPage(
    await kernel.rpc<unknown>("session", "events", { request: wire(request) })
  );
}

/**
 * `session/observeEvent({request:{address}})`（mux 流）→ 帧 `{type:'ready'}` / `{type:'event', event}`。
 */
export async function* observeSessionEvents(
  kernel: KernelClient,
  address: SessionAddress,
  signal?: AbortSignal
): AsyncGenerator<logic.ObserveFrame, void, undefined> {
  const stream = kernel.stream(
    "session",
    "observeEvent",
    { request: wire({ address }) },
    signal === undefined ? {} : { signal }
  );
  for await (const item of stream) {
    const frame = logic.normalizeObserveFrame(item);
    if (frame !== null) yield frame;
  }
}
