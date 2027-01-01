// panels/team/logic.ts — 代理团队面板的纯函数层（W8-D）。
// 归一（wire 返回是任意 JSON）/ 预算计算（镜像 kernel-teams effectiveBudget）/ 成员树 /
// 启动模板 / 任务指令（DSH team_task_* 工具参数）/ 轨迹事件派生 / 用量聚合 / 错误分类。
// 不触碰内核与 DOM，便于单测。

import type {
  AgentTeam,
  AgentTeamDraft,
  AgentTeamMember,
  ContextPressure,
  DescendantNode,
  EffectiveBudget,
  LegacyMessage,
  LegacyTeam,
  LegacyWorker,
  MemberTreeNode,
  PresetDocument,
  PresetRow,
  SessionEventRecord,
  SessionInboxItem,
  SessionProjectionView,
  SessionRow,
  SessionState,
  TaskAction,
  Taskboard,
  TeamBudget,
  TeamErrorKind,
  TeamTask,
  TokenUsageBuckets,
  TrajectoryRow,
  UsageReport,
  UsageSessionRow,
  UsageTotals,
} from "./types";

/** 00-FREEZE §6.1 冻结的 7 个 agent preset（listPresets 不可用时的回退选项）。 */
export const KNOWN_PRESETS = [
  "mychat-work",
  "chat",
  "mychat-code",
  "mychat-tavern",
  "mychat-sim",
  "mychat-companion",
  "minimal",
] as const;

export const DEFAULT_ROOT_PRESET = "mychat-work";

const MAX_TEXT = 8000;

// ── 基础类型守卫 ────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function nonNegInt(value: unknown): number {
  const n = numOrNull(value);
  return n !== null && n > 0 ? Math.trunc(n) : 0;
}

export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim() !== "") out.push(item);
  }
  return out;
}

export function truncateText(text: string, max = MAX_TEXT): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

/** 把任意对象转成 JSON 安全值（wire 实参只允许 JSON）。 */
export function toJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value === undefined ? null : value)) as T;
}

// ── 预算 / 成员 / 团队 归一 ─────────────────────────────────────

export function emptyBudget(): TeamBudget {
  return { maxTokens: null, maxTurns: null, maxCostUsd: null };
}

export function normalizeBudget(raw: unknown): TeamBudget {
  const budget = emptyBudget();
  if (!isRecord(raw)) return budget;
  for (const key of ["maxTokens", "maxTurns", "maxCostUsd"] as const) {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      if ((key === "maxTokens" || key === "maxTurns") && !Number.isInteger(v)) continue;
      budget[key] = v;
    }
  }
  return budget;
}

export function normalizeMember(
  raw: unknown,
  index: number,
  presetFallback = DEFAULT_ROOT_PRESET
): AgentTeamMember {
  const r = isRecord(raw) ? raw : {};
  const id = str(r["id"]) ?? "";
  const name = str(r["name"]) ?? "";
  return {
    id: id === "" ? `member-${index + 1}` : id,
    name: name === "" ? id || `member-${index + 1}` : name,
    preset: str(r["preset"]) ?? presetFallback,
    role: str(r["role"]) ?? "",
    prompt: str(r["prompt"]) ?? "",
    enabled: r["enabled"] !== false,
    budget: normalizeBudget(r["budget"]),
    skills: stringList(r["skills"]),
    tools: stringList(r["tools"]),
  };
}

export function normalizeAgentTeam(raw: unknown, fallbackId = ""): AgentTeam {
  const r = isRecord(raw) ? raw : {};
  const id = str(r["id"]) ?? fallbackId;
  const membersRaw = Array.isArray(r["members"]) ? r["members"] : [];
  const rootSessionRaw = str(r["rootSessionId"]);
  return {
    id,
    name: str(r["name"]) ?? id,
    description: str(r["description"]) ?? "",
    rootSessionId: rootSessionRaw === null || rootSessionRaw === "" ? null : rootSessionRaw,
    rootPreset: str(r["rootPreset"]) ?? DEFAULT_ROOT_PRESET,
    members: membersRaw.map((m, i) => normalizeMember(m, i)),
    budget: normalizeBudget(r["budget"]),
    launchTemplate: str(r["launchTemplate"]) ?? "",
    createdAt: str(r["createdAt"]) ?? "",
    updatedAt: str(r["updatedAt"]) ?? "",
  };
}

export function normalizeAgentTeams(raw: unknown): AgentTeam[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentTeam[] = [];
  for (const item of raw) {
    if (isRecord(item) && typeof item["id"] === "string") out.push(normalizeAgentTeam(item));
  }
  return out;
}

// ── preset 归一 ─────────────────────────────────────────────────

export function normalizePresetRow(raw: unknown): PresetRow | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === null || id === "") return null;
  return {
    id,
    name: str(raw["name"]),
    description: str(raw["description"]),
    order: numOrNull(raw["order"]),
    broken: str(raw["broken"]),
    isDefault: raw["isDefault"] === true,
  };
}

/** `teams/listPresets` 返回数组；`agentPresets/list` 返回 `{presets:[…]}`——两者都接受。 */
export function normalizePresetRows(raw: unknown): PresetRow[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["presets"])
      ? raw["presets"]
      : [];
  const out: PresetRow[] = [];
  for (const item of list) {
    const row = normalizePresetRow(item);
    if (row !== null) out.push(row);
  }
  return out;
}

/** preset 选择器的选项：内核返回列表为空时回退冻结的 7 个 preset id。 */
export function presetOptions(presets: PresetRow[]): PresetRow[] {
  if (presets.length > 0) return presets;
  return KNOWN_PRESETS.map((id) => ({
    id,
    name: null,
    description: null,
    order: null,
    broken: null,
    isDefault: id === DEFAULT_ROOT_PRESET,
  }));
}

export function normalizePresetDocument(raw: unknown, fallbackPreset: string): PresetDocument {
  const r = isRecord(raw) ? raw : {};
  return {
    agentPreset: str(r["agentPreset"]) ?? fallbackPreset,
    content: str(r["content"]) ?? "",
    name: str(r["name"]),
    description: str(r["description"]),
  };
}

// ── 草稿 / 校验（新建 / 编辑团队） ──────────────────────────────

export function blankMember(index: number, preset: string = DEFAULT_ROOT_PRESET): AgentTeamMember {
  return {
    id: `member-${index + 1}`,
    name: "",
    preset,
    role: "",
    prompt: "",
    enabled: true,
    budget: emptyBudget(),
    skills: [],
    tools: [],
  };
}

export function blankTeam(id: string): AgentTeamDraft {
  return {
    id,
    name: "",
    description: "",
    rootSessionId: null,
    rootPreset: DEFAULT_ROOT_PRESET,
    members: [],
    budget: emptyBudget(),
    launchTemplate: "",
  };
}

/** 由名称派生团队 id（小写字母/数字/连字符；中文名回退 `team-<stamp>`；与既有 id 冲突则加序号）。 */
export function makeTeamId(
  name: string,
  existingIds: string[],
  stamp: number = Date.now()
): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const base = slug === "" ? `team-${stamp.toString(36)}` : slug;
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${stamp.toString(36)}`;
}

const TEAM_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PRESET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function budgetOk(budget: TeamBudget): boolean {
  for (const key of ["maxTokens", "maxTurns", "maxCostUsd"] as const) {
    const v = budget[key];
    if (v === null) continue;
    if (!Number.isFinite(v) || v < 0) return false;
    if ((key === "maxTokens" || key === "maxTurns") && !Number.isInteger(v)) return false;
  }
  return true;
}

/**
 * 保存前的前端校验（内核 putAgentTeam 仍会再校验一次）。
 * 返回 i18n key 数组（空数组 = 通过）。
 */
export function validateTeamDraft(
  team: AgentTeamDraft,
  opts: { existingIds: string[]; isNew: boolean }
): string[] {
  const errors: string[] = [];
  if (!TEAM_ID_RE.test(team.id.trim())) errors.push("panel.team.teams.validation.id");
  else if (opts.isNew && opts.existingIds.includes(team.id.trim())) {
    errors.push("panel.team.teams.validation.idExists");
  }
  if (team.name.trim() === "") errors.push("panel.team.teams.validation.name");
  if (!PRESET_ID_RE.test(team.rootPreset)) errors.push("panel.team.teams.validation.memberPreset");
  const seen = new Set<string>();
  for (const member of team.members) {
    const id = member.id.trim();
    if (id === "" || seen.has(id)) errors.push("panel.team.teams.validation.memberId");
    seen.add(id);
    if (!PRESET_ID_RE.test(member.preset)) errors.push("panel.team.teams.validation.memberPreset");
    if (!budgetOk(member.budget)) errors.push("panel.team.teams.validation.budget");
  }
  if (!budgetOk(team.budget)) errors.push("panel.team.teams.validation.budget");
  return [...new Set(errors)];
}

// ── 生效预算（镜像 kernel-teams core.ts effectiveBudget） ───────

function addNullable(left: number | null, right: number | null): number | null {
  if (left === null && right === null) return null;
  return (left ?? 0) + (right ?? 0);
}

export function effectiveBudget(team: {
  budget: TeamBudget;
  members: { enabled: boolean; budget: TeamBudget }[];
}): EffectiveBudget {
  const members: TeamBudget = emptyBudget();
  for (const member of team.members) {
    if (!member.enabled) continue;
    members.maxTokens = addNullable(members.maxTokens, member.budget.maxTokens);
    members.maxTurns = addNullable(members.maxTurns, member.budget.maxTurns);
    members.maxCostUsd = addNullable(members.maxCostUsd, member.budget.maxCostUsd);
  }
  const cap = (teamCap: number | null, memberSum: number | null): number | null => {
    if (teamCap === null) return memberSum;
    if (memberSum === null) return teamCap;
    return Math.min(teamCap, memberSum);
  };
  return {
    team: { ...team.budget },
    members,
    total: {
      maxTokens: cap(team.budget.maxTokens, members.maxTokens),
      maxTurns: cap(team.budget.maxTurns, members.maxTurns),
      maxCostUsd: cap(team.budget.maxCostUsd, members.maxCostUsd),
    },
  };
}

// ── 成员树（根 + spawn/fork 后代） ──────────────────────────────

export function normalizeDescendant(raw: unknown): DescendantNode | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === null || id === "") return null;
  const kind = raw["kind"] === "diagnostic" ? "diagnostic" : "child";
  const activityRaw = str(raw["activity"]);
  return {
    kind,
    id,
    parentId: str(raw["parentId"]),
    depth: numOrNull(raw["depth"]),
    path: str(raw["path"]),
    name: str(raw["name"]),
    label: str(raw["label"]),
    mode: str(raw["mode"]),
    activity: activityRaw,
    hasChildren: raw["hasChildren"] === true,
    reason: str(raw["reason"]),
  };
}

export function normalizeDescendants(raw: unknown): DescendantNode[] {
  if (!Array.isArray(raw)) return [];
  const out: DescendantNode[] = [];
  for (const item of raw) {
    const node = normalizeDescendant(item);
    if (node !== null) out.push(node);
  }
  return out;
}

/**
 * 由 `getTaskboard.members`（subagents.listDescendants 投影，pre-order）构建成员树：
 * 根节点在最前，其后的子代理按 depth / parentId 排列；诊断行（kind:'diagnostic'）原样保留。
 */
export function buildMemberTree(
  rootSessionId: string | null,
  descendants: DescendantNode[],
  rootRunning: boolean | null = null
): MemberTreeNode[] {
  const nodes: MemberTreeNode[] = [];
  const rootId = rootSessionId !== null && rootSessionId !== "" ? rootSessionId : null;
  if (rootId !== null) {
    const anyRunning = descendants.some((d) => d.kind === "child" && d.activity === "running");
    const activity: MemberTreeNode["activity"] =
      rootRunning === null
        ? anyRunning
          ? "running"
          : "inactive"
        : rootRunning
          ? "running"
          : "inactive";
    nodes.push({
      key: `root:${rootId}`,
      id: rootId,
      parentId: null,
      depth: 0,
      name: rootId,
      kind: "root",
      mode: null,
      label: null,
      path: null,
      activity,
      hasChildren: descendants.length > 0,
      reason: null,
    });
  }
  const known = new Set<string>(rootId === null ? [] : [rootId]);
  let lastDepth = 0;
  for (const d of descendants) {
    if (known.has(d.id)) continue;
    const depth =
      d.depth !== null && d.depth >= 1
        ? Math.trunc(d.depth)
        : rootId !== null && d.parentId === rootId
          ? 1
          : lastDepth + 1;
    lastDepth = depth;
    const parentId = d.parentId ?? (depth <= 1 ? rootId : null);
    known.add(d.id);
    const activity: MemberTreeNode["activity"] =
      d.kind === "diagnostic"
        ? "unknown"
        : d.activity === "running"
          ? "running"
          : d.activity === "inactive"
            ? "inactive"
            : "unknown";
    nodes.push({
      key: `${d.kind}:${d.id}`,
      id: d.id,
      parentId,
      depth,
      name: d.name ?? d.label ?? d.id,
      kind: d.kind,
      mode: d.mode,
      label: d.label,
      path: d.path,
      activity,
      hasChildren: d.hasChildren,
      reason: d.reason,
    });
  }
  return nodes;
}

/** 成员在某棵树里的地址（session/events / session/observeEvent）。 */
export function addressForMember(
  rootSessionId: string,
  memberId: string,
  nodes: MemberTreeNode[]
):
  | { kind: "session"; sessionId: string }
  | {
      kind: "subagent";
      parentSessionId: string;
      childSessionId: string;
      mode: "unknown" | "one-shot" | "continuable";
    } {
  if (memberId === rootSessionId) return { kind: "session", sessionId: rootSessionId };
  const node = nodes.find((n) => n.id === memberId);
  const mode = node?.mode;
  if (mode === "one-shot" || mode === "continuable" || mode === "unknown") {
    return {
      kind: "subagent",
      parentSessionId: node?.parentId ?? rootSessionId,
      childSessionId: memberId,
      mode,
    };
  }
  // external / diagnostic：没有 subagent 地址枚举，退回普通会话地址。
  return { kind: "session", sessionId: memberId };
}

// ── 任务板归一 / 动作 ──────────────────────────────────────────

export function normalizeTask(raw: unknown): TeamTask | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === null || id === "") return null;
  return {
    id,
    revision: Math.max(1, nonNegInt(raw["revision"]) || 1),
    subject: str(raw["subject"]) ?? "",
    description: str(raw["description"]) ?? "",
    status: str(raw["status"]) ?? "pending",
    ownerId: str(raw["ownerId"]),
    ownerName: str(raw["ownerName"]),
    owner: str(raw["owner"]),
    blockedBy: stringList(raw["blockedBy"]),
    writeScopes: stringList(raw["writeScopes"]),
    ready: raw["ready"] === true,
    writeScopeWarnings: stringList(raw["writeScopeWarnings"]),
  };
}

export function normalizeEffectiveBudget(raw: unknown): EffectiveBudget | null {
  if (!isRecord(raw)) return null;
  return {
    team: normalizeBudget(raw["team"]),
    members: normalizeBudget(raw["members"]),
    total: normalizeBudget(raw["total"]),
  };
}

export function normalizeTaskboard(raw: unknown, fallbackSessionId = ""): Taskboard {
  const r = isRecord(raw) ? raw : {};
  const tasksRaw = Array.isArray(r["tasks"]) ? r["tasks"] : [];
  const tasks: TeamTask[] = [];
  for (const t of tasksRaw) {
    const task = normalizeTask(t);
    if (task !== null) tasks.push(task);
  }
  const memberPresets: Taskboard["memberPresets"] = [];
  if (Array.isArray(r["memberPresets"])) {
    for (const p of r["memberPresets"]) {
      if (!isRecord(p)) continue;
      const memberId = str(p["memberId"]);
      if (memberId === null) continue;
      memberPresets.push({
        memberId,
        name: str(p["name"]) ?? memberId,
        preset: str(p["preset"]) ?? "",
        enabled: p["enabled"] !== false,
      });
    }
  }
  return {
    available: r["available"] === true,
    reason: str(r["reason"]),
    sessionId: str(r["sessionId"]) ?? fallbackSessionId,
    enabled: r["enabled"] === true,
    teamId: str(r["teamId"]),
    config: isRecord(r["config"]) ? normalizeAgentTeam(r["config"]) : null,
    budget: normalizeEffectiveBudget(r["budget"]),
    taskCount: tasks.length > 0 ? tasks.length : nonNegInt(r["taskCount"]),
    tasks,
    members: normalizeDescendants(r["members"]),
    memberPresets,
  };
}

export function taskActionsFor(task: TeamTask): TaskAction[] {
  const actions: TaskAction[] = [];
  if (task.status === "pending") {
    if (task.ready && task.ownerId === null && task.owner === null) actions.push("claim");
    actions.push("edit", "reassign", "delete");
  } else if (task.status === "in_progress") {
    actions.push("complete", "release", "edit", "reassign", "delete");
  } else if (task.status === "completed") {
    actions.push("reopen", "delete");
  }
  return actions;
}

export interface TaskInstructionExtra {
  subject?: string;
  description?: string;
  owner?: string;
  blockedBy?: string[];
  writeScopes?: string[];
}

/**
 * 生成发给根代理的任务指令文本。DSH 只把任务板写入暴露为 LLM 工具
 * （team_task_create / team_task_update），没有 Remote 端点——面板把精确的
 * 工具名 + JSON 参数发给根会话，由根代理调用工具完成流转。
 */
export function buildTaskInstruction(
  action: TaskAction,
  task: TeamTask | null,
  extra: TaskInstructionExtra = {}
): string {
  if (action === "create") {
    const args: Record<string, unknown> = {
      subject: extra.subject ?? "",
      description: extra.description ?? "",
    };
    if (extra.blockedBy !== undefined && extra.blockedBy.length > 0)
      args["blocked_by"] = extra.blockedBy;
    if (extra.writeScopes !== undefined && extra.writeScopes.length > 0) {
      args["write_scopes"] = extra.writeScopes;
    }
    return `team_task_create ${JSON.stringify(args)}`;
  }
  const args: Record<string, unknown> = {
    task_id: task?.id ?? "",
    expected_revision: task?.revision ?? 1,
    action,
  };
  if (action === "edit") {
    if (extra.subject !== undefined && extra.subject !== "") args["subject"] = extra.subject;
    if (extra.description !== undefined && extra.description !== "") {
      args["description"] = extra.description;
    }
  }
  if (action === "reassign") args["owner"] = extra.owner ?? "";
  if (extra.blockedBy !== undefined) args["blocked_by"] = extra.blockedBy;
  if (extra.writeScopes !== undefined) args["write_scopes"] = extra.writeScopes;
  return `team_task_update ${JSON.stringify(args)}`;
}

export function taskStatusKey(status: string): string {
  if (
    status === "pending" ||
    status === "in_progress" ||
    status === "completed" ||
    status === "deleted"
  ) {
    return `panel.team.task.status.${status}`;
  }
  return "panel.team.task.status.unknown";
}

/** 把任务板不可用原因映射为 i18n key（未知原因返回 null，由调用方拼 `{reason}`）。 */
export function taskboardReasonKey(reason: string | null): string | null {
  if (reason === null) return null;
  if (reason === "session-not-live") return "panel.team.runtime.reason.sessionNotLive";
  if (reason === "agentTeams-unavailable") return "panel.team.runtime.reason.agentTeamsUnavailable";
  if (reason === "teams/invalid-session-id") return "panel.team.runtime.reason.invalidSession";
  return null;
}

// ── 启动指令模板 ────────────────────────────────────────────────

export interface LaunchVars {
  teamName: string;
  members: string;
  goal: string;
}

export function formatMemberList(
  members: { id: string; name: string; preset: string; enabled: boolean }[]
): string {
  const enabled = members.filter((m) => m.enabled);
  if (enabled.length === 0) return "—";
  return enabled.map((m) => `${m.name !== "" ? m.name : m.id}(${m.preset})`).join(", ");
}

export function renderLaunchTemplate(template: string, vars: LaunchVars): string {
  return template
    .replace(/\{\{\s*teamName\s*\}\}/g, () => vars.teamName)
    .replace(/\{\{\s*members\s*\}\}/g, () => vars.members)
    .replace(/\{\{\s*goal\s*\}\}/g, () => vars.goal);
}

// ── 轨迹（会话事件 → 展示行） ───────────────────────────────────

export function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    if (!isRecord(block)) continue;
    const type = str(block["type"]);
    if (type === "text" && typeof block["text"] === "string") parts.push(block["text"]);
    else if (type === "image") parts.push("[image]");
    else if (type === "file") parts.push("[file]");
    else if (type === "reasoning" && typeof block["text"] === "string") parts.push(block["text"]);
    else if (type !== null) parts.push(`[${type}]`);
  }
  return parts.join("\n");
}

export function normalizeSessionEvent(raw: unknown): SessionEventRecord | null {
  if (!isRecord(raw)) return null;
  const type = str(raw["type"]);
  if (type === null || type === "") return null;
  return {
    type,
    seq: numOrNull(raw["seq"]) ?? 0,
    time: numOrNull(raw["time"]),
    data: raw["data"],
  };
}

function row(
  event: SessionEventRecord,
  suffix: string,
  kind: TrajectoryRow["kind"],
  text: string,
  extras: { toolName?: string | null; status?: "ok" | "error" | null } = {}
): TrajectoryRow {
  return {
    key: `${event.type}:${event.seq}:${suffix}`,
    seq: event.seq,
    time: event.time,
    kind,
    text: truncateText(text),
    toolName: extras.toolName ?? null,
    status: extras.status ?? null,
    eventType: event.type,
  };
}

/**
 * 把一条 DSH 会话事件转成 0..n 条轨迹行（无法展示的事件返回空数组）。
 * 形状来自 vendored dsh-session / dsh-agent-loop / dsh-llm：
 *   user/message      data = 消息本身（role:'user', content:[…], source）
 *   assistant/message data = {turn, step, message:{content:[text|reasoning|tool-call]}, usage?, …}
 *   tool/result       data = {turn, step, message:{role:'tool', toolCallId, content, isError}}
 */
export function trajectoryRowsFromEvent(event: SessionEventRecord): TrajectoryRow[] {
  const data = event.data;
  switch (event.type) {
    case "user/message": {
      const msg = isRecord(data) && isRecord(data["message"]) ? data["message"] : data;
      if (!isRecord(msg)) return [];
      const source = isRecord(msg["source"]) ? msg["source"] : {};
      const content = msg["content"];
      const text = textFromContent(content);
      if (source["kind"] === "user" || source["kind"] === undefined) {
        if (text.trim() === "") return [];
        return [row(event, "user", "user", text)];
      }
      // 非人类来源（knowledge / mychat-memory / snapshot 注入等）：只显示一行概要，避免长快照淹没轨迹。
      const kind = str(source["kind"]) ?? "context";
      return [row(event, "ctx", "system", `[${kind}] ${text.slice(0, 240)}`)];
    }
    case "assistant/message": {
      const msg = isRecord(data) && isRecord(data["message"]) ? data["message"] : null;
      if (msg === null) return [];
      const content = Array.isArray(msg["content"]) ? msg["content"] : [];
      const rows: TrajectoryRow[] = [];
      let index = 0;
      for (const block of content) {
        if (!isRecord(block)) continue;
        const type = str(block["type"]);
        if (type === "text") {
          const text = str(block["text"]) ?? "";
          if (text.trim() !== "") rows.push(row(event, `text-${index}`, "assistant", text));
        } else if (type === "reasoning") {
          const text = str(block["text"]) ?? "";
          if (text.trim() !== "") rows.push(row(event, `reasoning-${index}`, "reasoning", text));
        } else if (type === "tool-call") {
          const name = str(block["name"]) ?? "tool";
          let args = "";
          try {
            args = JSON.stringify(block["arguments"] ?? {});
          } catch {
            args = String(block["arguments"] ?? "");
          }
          rows.push(
            row(event, `tool-${index}`, "tool-call", truncateText(args, 2000), { toolName: name })
          );
        }
        index += 1;
      }
      return rows;
    }
    case "tool/result": {
      const msg = isRecord(data) && isRecord(data["message"]) ? data["message"] : null;
      if (msg === null) return [];
      const text = textFromContent(msg["content"]);
      return [
        row(event, "tool-result", "tool-result", text, {
          toolName: str(msg["toolCallId"]),
          status: msg["isError"] === true ? "error" : "ok",
        }),
      ];
    }
    case "system/message":
    case "developer/message": {
      const msg = isRecord(data) && isRecord(data["message"]) ? data["message"] : data;
      const text = isRecord(msg) ? textFromContent(msg["content"]) : "";
      if (text.trim() === "") return [];
      return [row(event, "system", "system", text)];
    }
    case "turn/start":
    case "turn/end": {
      const d = isRecord(data) ? data : {};
      const turn = numOrNull(d["turn"]);
      const reason =
        event.type === "turn/end" && isRecord(d["reason"]) ? str(d["reason"]["kind"]) : null;
      const parts: string[] = [event.type];
      if (turn !== null) parts.push(`turn ${turn}`);
      if (reason !== null) parts.push(reason);
      return [row(event, "turn", "event", parts.join(" · "))];
    }
    case "team/mode": {
      const enabled = isRecord(data) && data["enabled"] === true;
      return [row(event, "mode", "event", `team/mode enabled=${String(enabled)}`)];
    }
    case "team/task": {
      const task = isRecord(data) && isRecord(data["task"]) ? data["task"] : null;
      if (task === null) return [];
      const id = str(task["id"]) ?? "?";
      const status = str(task["status"]) ?? "?";
      const revision = numOrNull(task["revision"]);
      const subject = str(task["subject"]);
      const parts = [`team/task ${id} → ${status}`];
      if (revision !== null) parts.push(`rev ${revision}`);
      if (subject !== null && subject !== "") parts.push(`"${subject}"`);
      return [row(event, "task", "event", parts.join(" · "))];
    }
    case "subagent/catalog": {
      const d = isRecord(data) ? data : {};
      const name = str(d["name"]) ?? str(d["label"]) ?? str(d["childId"]) ?? "?";
      const mode = str(d["mode"]) ?? "?";
      return [row(event, "catalog", "event", `subagent/catalog ${name} (${mode})`)];
    }
    default:
      return [];
  }
}

/** 合并事件并去重（按行 key），保持 seq 升序（事件流增量追加 + 历史回填共用）。 */
export function mergeTrajectoryRows(
  existing: TrajectoryRow[],
  incoming: TrajectoryRow[]
): TrajectoryRow[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((r) => r.key));
  const merged = [...existing];
  let changed = false;
  for (const r of incoming) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    merged.push(r);
    changed = true;
  }
  if (!changed) return existing;
  merged.sort((a, b) => a.seq - b.seq || a.key.localeCompare(b.key));
  return merged;
}

export function trajectoryRowsFromEvents(events: SessionEventRecord[]): TrajectoryRow[] {
  let rows: TrajectoryRow[] = [];
  for (const event of events) rows = mergeTrajectoryRows(rows, trajectoryRowsFromEvent(event));
  return rows;
}

// ── 会话列表 / 状态 / 投影 归一 ────────────────────────────────

export function normalizeSessionRow(raw: unknown): SessionRow | null {
  if (!isRecord(raw)) return null;
  const sessionId = str(raw["sessionId"]);
  if (sessionId === null || sessionId === "") return null;
  const projections =
    isRecord(raw["projections"]) && isRecord(raw["projections"]["values"])
      ? raw["projections"]["values"]
      : null;
  const agentPreset = projections !== null ? str(projections["agentPreset"]) : null;
  const title = projections !== null ? str(projections["title"]) : null;
  return {
    sessionId,
    updatedAt: numOrNull(raw["updatedAt"]),
    origin: str(raw["origin"]),
    parentSessionId: str(raw["parentSessionId"]),
    running: raw["running"] === true,
    blank: raw["blank"] === true,
    agentPreset,
    title,
  };
}

export function normalizeSessionRows(raw: unknown): SessionRow[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["items"])
      ? raw["items"]
      : [];
  const out: SessionRow[] = [];
  for (const item of list) {
    const row = normalizeSessionRow(item);
    if (row !== null) out.push(row);
  }
  return out;
}

export function normalizeSessionState(raw: unknown): SessionState {
  const r = isRecord(raw) ? raw : {};
  const queue: SessionInboxItem[] = [];
  if (Array.isArray(r["queue"])) {
    for (const item of r["queue"]) {
      if (!isRecord(item)) continue;
      const id = str(item["id"]) ?? `q-${queue.length}`;
      queue.push({
        id,
        placement: str(item["placement"]) ?? "queued",
        text: textFromContent(item["content"]),
      });
    }
  }
  return {
    cursor: nonNegInt(r["cursor"]),
    active: r["active"] === true,
    running: r["running"] === true,
    queue,
    pendingInput: stringList(r["pendingInput"]),
  };
}

export function normalizeTokenUsage(raw: unknown): TokenUsageBuckets | null {
  if (!isRecord(raw)) return null;
  return {
    uncachedInputTokens: nonNegInt(raw["uncachedInputTokens"]),
    outputTokens: nonNegInt(raw["outputTokens"]),
    cacheReadTokens: nonNegInt(raw["cacheReadTokens"]),
    cacheWriteTokens: nonNegInt(raw["cacheWriteTokens"]),
  };
}

export function normalizeContextPressure(raw: unknown): ContextPressure | null {
  if (!isRecord(raw)) return null;
  const contextWindow = numOrNull(raw["contextWindow"]);
  const pressureTokens = numOrNull(raw["pressureTokens"]);
  const projectedTokens = numOrNull(raw["projectedTokens"]);
  if (contextWindow === null && pressureTokens === null && projectedTokens === null) return null;
  return { contextWindow, pressureTokens, projectedTokens };
}

/** `session/projections` 返回 `{kind, asOfSeq?, values:{tokenUsage, contextPressure, …}}` 或 null。 */
export function normalizeSessionProjection(raw: unknown): SessionProjectionView | null {
  if (!isRecord(raw)) return null;
  const values = isRecord(raw["values"]) ? raw["values"] : {};
  return {
    kind: str(raw["kind"]) ?? "sequenced",
    asOfSeq: numOrNull(raw["asOfSeq"]),
    tokenUsage: normalizeTokenUsage(values["tokenUsage"]),
    contextPressure: normalizeContextPressure(values["contextPressure"]),
    agentPreset: str(values["agentPreset"]),
    title: str(values["title"]),
  };
}

export interface EventsPage {
  cursor: number;
  records: SessionEventRecord[];
  hasMore: boolean;
}

export function normalizeEventsPage(raw: unknown): EventsPage {
  const r = isRecord(raw) ? raw : {};
  const records: SessionEventRecord[] = [];
  if (Array.isArray(r["records"])) {
    for (const rec of r["records"]) {
      if (!isRecord(rec)) continue;
      const event = normalizeSessionEvent(rec["event"]);
      if (event !== null) records.push(event);
    }
  }
  return { cursor: nonNegInt(r["cursor"]), records, hasMore: r["hasMore"] === true };
}

/** `session/observeEvent` 帧：`{type:'ready'}` 或 `{type:'event', event:{…}}`。 */
export type ObserveFrame = { ready: true } | { event: SessionEventRecord };

export function normalizeObserveFrame(raw: unknown): ObserveFrame | null {
  if (!isRecord(raw)) return null;
  if (raw["type"] === "ready") return { ready: true };
  if (raw["type"] === "event") {
    const event = normalizeSessionEvent(raw["event"]);
    return event === null ? null : { event };
  }
  return null;
}

/** 子代理 inbox 投递内容（subagents/prompt 的 wire 载荷）。 */
export interface SubagentPromptPayload {
  requestId: string;
  childSessionId: string;
  delivery: "queue" | "steer";
  content: { type: "text"; text: string }[];
}

export function subagentPromptPayload(
  childSessionId: string,
  text: string,
  delivery: "queue" | "steer",
  requestId: string
): SubagentPromptPayload {
  return { requestId, childSessionId, delivery, content: [{ type: "text", text }] };
}

/** 根会话 prompt 载荷（session/prompt 的 wire request）。 */
export interface SessionPromptPayload {
  requestId: string;
  sessionId: string;
  mode: "queue" | "steer";
  content: { type: "text"; text: string }[];
}

export function sessionPromptPayload(
  sessionId: string,
  text: string,
  requestId: string,
  mode: "queue" | "steer" = "queue"
): SessionPromptPayload {
  return { requestId, sessionId, mode, content: [{ type: "text", text }] };
}

// ── 旧团队（迁移数据，只读） ────────────────────────────────────

export function normalizeLegacyWorker(raw: unknown, index: number): LegacyWorker {
  const r = isRecord(raw) ? raw : {};
  const budgetRaw = isRecord(r["budget"]) ? r["budget"] : {};
  const id = str(r["id"]) ?? `worker-${index + 1}`;
  return {
    id,
    name: str(r["name"]) ?? id,
    description: str(r["description"]) ?? "",
    systemPrompt: str(r["system_prompt"]) ?? "",
    model: str(r["model"]) ?? "",
    skills: stringList(r["skills"]),
    mcpTools: stringList(r["mcp_tools"]),
    canTalkTo: stringList(r["can_talk_to"]),
    budget: {
      tokens: numOrNull(budgetRaw["tokens"]),
      maxTokens: numOrNull(budgetRaw["max_tokens"]),
      maxSteps: numOrNull(budgetRaw["max_steps"]),
      timeoutSecs: numOrNull(budgetRaw["timeout_secs"]),
    },
    persistent: r["persistent"] === true,
    enabled: r["enabled"] !== false,
  };
}

export function normalizeLegacyTeam(raw: unknown): LegacyTeam | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === null || id === "") return null;
  const managerRaw = isRecord(raw["manager"]) ? raw["manager"] : {};
  const workersRaw = Array.isArray(raw["workers"]) ? raw["workers"] : [];
  return {
    id,
    name: str(raw["name"]) ?? id,
    description: str(raw["description"]) ?? "",
    manager: {
      model: str(managerRaw["model"]) ?? "",
      systemPrompt: str(managerRaw["system_prompt"]) ?? "",
      temperature: numOrNull(managerRaw["temperature"]),
    },
    workers: workersRaw.map((w, i) => normalizeLegacyWorker(w, i)),
    createdAt: str(raw["created_at"]) ?? "",
    updatedAt: str(raw["updated_at"]) ?? "",
  };
}

export function normalizeLegacyTeams(raw: unknown): LegacyTeam[] {
  if (!Array.isArray(raw)) return [];
  const out: LegacyTeam[] = [];
  for (const item of raw) {
    const team = normalizeLegacyTeam(item);
    if (team !== null) out.push(team);
  }
  return out;
}

export function normalizeLegacyMessages(raw: unknown): LegacyMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: LegacyMessage[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const content = str(item["content"]);
    if (content === null) continue;
    out.push({
      teamId: str(item["teamId"]) ?? "",
      seq: numOrNull(item["seq"]) ?? 0,
      role: str(item["role"]) ?? "",
      content,
      createdAt: str(item["createdAt"]) ?? "",
    });
  }
  out.sort((a, b) => a.seq - b.seq);
  return out;
}

/** 旧团队预算摘要文本（tokens / max_tokens / max_steps / timeout_secs，缺省返回空串）。 */
export function legacyBudgetText(worker: LegacyWorker): string {
  const parts: string[] = [];
  if (worker.budget.tokens !== null) parts.push(`tokens ${worker.budget.tokens}`);
  if (worker.budget.maxTokens !== null) parts.push(`max_tokens ${worker.budget.maxTokens}`);
  if (worker.budget.maxSteps !== null) parts.push(`max_steps ${worker.budget.maxSteps}`);
  if (worker.budget.timeoutSecs !== null) parts.push(`timeout ${worker.budget.timeoutSecs}s`);
  return parts.join(" · ");
}

// ── presets/usage（tokenMeter 聚合） ────────────────────────────

function normalizeUsageTotals(raw: unknown): UsageTotals {
  const r = isRecord(raw) ? raw : {};
  const uncachedInputTokens = nonNegInt(r["uncachedInputTokens"]);
  const outputTokens = nonNegInt(r["outputTokens"]);
  const cacheReadTokens = nonNegInt(r["cacheReadTokens"]);
  const cacheWriteTokens = nonNegInt(r["cacheWriteTokens"]);
  const sum = uncachedInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const total = nonNegInt(r["totalTokens"]);
  return {
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: total > 0 ? total : sum,
  };
}

export function normalizeUsageReport(raw: unknown): UsageReport {
  const r = isRecord(raw) ? raw : {};
  const rows: UsageSessionRow[] = [];
  if (Array.isArray(r["sessionList"])) {
    for (const item of r["sessionList"]) {
      if (!isRecord(item)) continue;
      const sessionId = str(item["sessionId"]);
      if (sessionId === null || sessionId === "") continue;
      const totals = normalizeUsageTotals(item["totals"]);
      rows.push({
        sessionId,
        agentPreset: str(item["agentPreset"]),
        totals,
        totalTokens: numOrNull(item["totalTokens"]) ?? totals.totalTokens,
        cacheHitRate: numOrNull(item["cacheHitRate"]),
        pressureTokens: numOrNull(item["pressureTokens"]),
        contextWindow: numOrNull(item["contextWindow"]),
      });
    }
  }
  const rate = numOrNull(r["cacheHitRate"]);
  return {
    generatedAt: str(r["generatedAt"]) ?? "",
    sessions: nonNegInt(r["sessions"]),
    totals: normalizeUsageTotals(r["totals"]),
    cacheHitRate: rate === null ? null : Math.min(1, Math.max(0, rate)),
    sessionList: rows,
  };
}

export interface TeamUsageSummary {
  rows: UsageSessionRow[];
  totals: UsageTotals;
  cacheHitRate: number | null;
  pressureTokens: number | null;
  contextWindow: number | null;
}

function emptyTotals(): UsageTotals {
  return {
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };
}

/** 汇总团队（根会话 + 成员子代理会话）在 presets/usage 里的 token 用量。 */
export function aggregateTeamUsage(report: UsageReport, sessionIds: string[]): TeamUsageSummary {
  const wanted = new Set(sessionIds.filter((id) => id !== ""));
  const rows = report.sessionList.filter((r) => wanted.has(r.sessionId));
  const totals = emptyTotals();
  let pressureTokens: number | null = null;
  let contextWindow: number | null = null;
  for (const r of rows) {
    totals.uncachedInputTokens += r.totals.uncachedInputTokens;
    totals.outputTokens += r.totals.outputTokens;
    totals.cacheReadTokens += r.totals.cacheReadTokens;
    totals.cacheWriteTokens += r.totals.cacheWriteTokens;
    totals.totalTokens += r.totalTokens;
    if (r.pressureTokens !== null) pressureTokens = r.pressureTokens;
    if (r.contextWindow !== null) contextWindow = r.contextWindow;
  }
  const denom = totals.cacheReadTokens + totals.uncachedInputTokens;
  const cacheHitRate =
    denom > 0 ? Math.round((totals.cacheReadTokens / denom) * 10000) / 10000 : null;
  return { rows, totals, cacheHitRate, pressureTokens, contextWindow };
}

/** 预算使用比例（0..∞）；无上限返回 null。 */
export function budgetRatio(used: number, cap: number | null): number | null {
  if (cap === null || cap <= 0) return null;
  return used / cap;
}

// ── 格式化 ──────────────────────────────────────────────────────

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const n = Math.max(0, Math.round(value));
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${n < 10_000 ? k.toFixed(1) : Math.round(k).toString()}k`;
  }
  const m = n / 1_000_000;
  return `${m.toFixed(m < 10 ? 2 : 1)}M`;
}

export function formatBudgetValue(value: number | null): string {
  return value === null ? "—" : formatTokenCount(value);
}

export function formatPercent(rate: number | null): string {
  if (rate === null) return "—";
  return `${Math.round(rate * 100)}%`;
}

/** 事件时间（epoch ms）→ UTC HH:MM:SS；缺失返回空串。 */
export function formatClock(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toISOString().slice(11, 19);
  } catch {
    return "";
  }
}

export function formatNumberInput(value: number | null): string {
  return value === null ? "" : String(value);
}

export type NumberParse = { ok: true; value: number | null } | { ok: false; value: null };

export function parseNullableNumber(text: string): NumberParse {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return { ok: false, value: null };
  return { ok: true, value: n };
}

export function parseNullableInt(text: string): NumberParse {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return { ok: false, value: null };
  return { ok: true, value: n };
}

/** 列表输入（逗号 / 中文逗号 / 换行分隔）→ 去重后的字符串数组。 */
export function splitList(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(/[,，\n]/)) {
    const item = part.trim();
    if (item === "" || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function joinList(list: string[]): string {
  return list.join(", ");
}

// ── 错误分类（UI 降级条） ───────────────────────────────────────

export function extractErrorCode(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) {
    const code = (err as Error & { code?: unknown }).code;
    if (typeof code === "string") return code;
    return "";
  }
  if (isRecord(err)) {
    const code = err["code"];
    if (typeof code === "string") return code;
  }
  return "";
}

export function errorMessageOf(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (isRecord(err)) {
    const message = err["message"];
    if (typeof message === "string") return message;
  }
  return String(err);
}

/**
 * 把内核错误码 / 消息归类为面板的降级类别（03 §3.4 降级矩阵：MISSING_CREDENTIAL / NO_MODEL /
 * RATE_LIMIT / SCHEMA_TOO_NEW + 内核未就绪）。
 */
export function classifyErrorCode(code: string, message = ""): TeamErrorKind {
  const hay = `${code} ${message}`;
  if (/SCHEMA_TOO_NEW|schema[-_ ]?too[-_ ]?new/i.test(hay)) return "schema-too-new";
  if (/MISSING_CREDENTIAL|missing[-_ ]?credential/i.test(hay)) return "missing-credential";
  if (/NO_MODEL|\bno[-_ ]?model\b|MODEL_UNAVAILABLE|model[-_ ]?unavailable/i.test(hay))
    return "no-model";
  if (/RATE_LIMIT|rate[-_ ]?limit/i.test(hay)) return "rate-limit";
  if (
    /kernel\/(starting|not-ready|timeout|transport|mux-closed|http-error|bad-envelope)/i.test(code)
  ) {
    return "kernel-not-ready";
  }
  return "other";
}

export const ERROR_UI_KEYS: Record<TeamErrorKind, { title: string; hint: string }> = {
  "missing-credential": {
    title: "panel.team.error.missingCredential",
    hint: "panel.team.error.missingCredentialHint",
  },
  "no-model": { title: "panel.team.error.noModel", hint: "panel.team.error.noModelHint" },
  "rate-limit": { title: "panel.team.error.rateLimit", hint: "panel.team.error.rateLimitHint" },
  "schema-too-new": {
    title: "panel.team.error.schemaTooNew",
    hint: "panel.team.error.schemaTooNewHint",
  },
  "kernel-not-ready": {
    title: "panel.team.error.kernelNotReady",
    hint: "panel.team.error.kernelNotReadyHint",
  },
  other: { title: "panel.team.error.title", hint: "" },
};

/** 需要 CTA（去模型与服务商）的错误类别。 */
export function errorNeedsModelsCta(kind: TeamErrorKind): boolean {
  return kind === "missing-credential" || kind === "no-model";
}

/** 只读横幅类别（数据由更新版本写入）。 */
export function errorIsReadOnly(kind: TeamErrorKind): boolean {
  return kind === "schema-too-new";
}

export function isPresetId(id: string): boolean {
  return PRESET_ID_RE.test(id);
}
