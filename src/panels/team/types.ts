// panels/team/types.ts — 代理团队面板的数据模型（W8-D）。
// 形状对照：kernel-teams（src/core.ts 的 AgentTeam / 旧 TeamConfig）、DSH 原生的
// subagents.listDescendants 投影（descendants）、agentTeams 任务视图（task board）、
// dsh-token-meter 投影（tokenUsage / contextPressure）与 presets/usage 聚合。

/** 预算：每个字段 null = 不限（与 kernel-teams normalizeBudget 一致）。 */
export interface TeamBudget {
  maxTokens: number | null;
  maxTurns: number | null;
  maxCostUsd: number | null;
}

/** 成员 ↔ preset 映射（kernel-teams AgentTeamMember；prompt/skills/tools/budget 为 UI 配置）。 */
export interface AgentTeamMember {
  id: string;
  name: string;
  preset: string;
  role: string;
  prompt: string;
  enabled: boolean;
  budget: TeamBudget;
  skills: string[];
  tools: string[];
}

/** 0.6.0 AgentTeam（mychat_teams.agent_teams 表；teams ns 的 putAgentTeam 入参/返回）。 */
export interface AgentTeam {
  id: string;
  name: string;
  description: string;
  rootSessionId: string | null;
  rootPreset: string;
  members: AgentTeamMember[];
  budget: TeamBudget;
  launchTemplate: string;
  createdAt: string;
  updatedAt: string;
}

/** 新建草稿（还没有 createdAt/updatedAt；由内核在保存时填）。 */
export interface AgentTeamDraft {
  id: string;
  name: string;
  description: string;
  rootSessionId: string | null;
  rootPreset: string;
  members: AgentTeamMember[];
  budget: TeamBudget;
  launchTemplate: string;
  createdAt?: string;
  updatedAt?: string;
}

/** `teams/listPresets`（投影 agentPresets.list()）与 `agentPresets/list` 归一后的行。 */
export interface PresetRow {
  id: string;
  name: string | null;
  description: string | null;
  order: number | null;
  broken: string | null;
  isDefault: boolean;
}

/** `agentPresets/read` 的只读 YAML 文档。 */
export interface PresetDocument {
  agentPreset: string;
  content: string;
  name: string | null;
  description: string | null;
}

/** 子代理成员（DSH `subagents.listDescendants` 投影行）。 */
export interface DescendantNode {
  kind: "child" | "diagnostic";
  id: string;
  parentId: string | null;
  depth: number | null;
  path: string | null;
  name: string | null;
  label: string | null;
  mode: string | null;
  activity: "running" | "inactive" | string | null;
  hasChildren: boolean;
  reason: string | null;
}

/** 成员树节点（根 + 子代理后代，面板内派生）。 */
export interface MemberTreeNode {
  key: string;
  id: string;
  parentId: string | null;
  depth: number;
  name: string;
  kind: "root" | "child" | "diagnostic";
  mode: string | null;
  label: string | null;
  path: string | null;
  activity: "running" | "inactive" | "unknown";
  hasChildren: boolean;
  reason: string | null;
}

/** DSH agentTeams 任务视图（projectTaskView；getTaskboard 投影的 task）。 */
export interface TeamTask {
  id: string;
  revision: number;
  subject: string;
  description: string;
  status: "pending" | "in_progress" | "completed" | "deleted" | string;
  ownerId: string | null;
  ownerName: string | null;
  owner: string | null;
  blockedBy: string[];
  writeScopes: string[];
  ready: boolean;
  writeScopeWarnings: string[];
}

export interface EffectiveBudget {
  team: TeamBudget;
  members: TeamBudget;
  total: TeamBudget;
}

/** `teams/getTaskboard` 归一后的投影。 */
export interface Taskboard {
  available: boolean;
  reason: string | null;
  sessionId: string;
  enabled: boolean;
  teamId: string | null;
  config: AgentTeam | null;
  budget: EffectiveBudget | null;
  taskCount: number;
  tasks: TeamTask[];
  members: DescendantNode[];
  memberPresets: { memberId: string; name: string; preset: string; enabled: boolean }[];
}

/** 迁移的旧团队（v0.5.0 TeamConfig，只读）。 */
export interface LegacyTeam {
  id: string;
  name: string;
  description: string;
  manager: {
    model: string;
    systemPrompt: string;
    temperature: number | null;
  };
  workers: LegacyWorker[];
  createdAt: string;
  updatedAt: string;
}

export interface LegacyWorker {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  model: string;
  skills: string[];
  mcpTools: string[];
  canTalkTo: string[];
  budget: {
    tokens: number | null;
    maxTokens: number | null;
    maxSteps: number | null;
    timeoutSecs: number | null;
  };
  persistent: boolean;
  enabled: boolean;
}

export interface LegacyMessage {
  teamId: string;
  seq: number;
  role: string;
  content: string;
  createdAt: string;
}

/** `session/list` 行（归一后只保留面板需要的字段）。 */
export interface SessionRow {
  sessionId: string;
  updatedAt: number | null;
  origin: string | null;
  parentSessionId: string | null;
  running: boolean;
  blank: boolean;
  agentPreset: string | null;
  title: string | null;
}

/** `session/state`（收件箱队列 + 运行态）。 */
export interface SessionInboxItem {
  id: string;
  placement: "queued" | "steering" | "context" | string;
  text: string;
}

export interface SessionState {
  cursor: number;
  active: boolean;
  running: boolean;
  queue: SessionInboxItem[];
  pendingInput: string[];
}

/** session/projections 返回的 values 中面板关心的两项（dsh-token-meter）。 */
export interface TokenUsageBuckets {
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ContextPressure {
  contextWindow: number | null;
  pressureTokens: number | null;
  projectedTokens: number | null;
}

export interface SessionProjectionView {
  kind: string;
  asOfSeq: number | null;
  tokenUsage: TokenUsageBuckets | null;
  contextPressure: ContextPressure | null;
  agentPreset: string | null;
  title: string | null;
}

/** DSH 会话事件（session/events 记录或 observeEvent 帧里的 event）。 */
export interface SessionEventRecord {
  type: string;
  seq: number;
  time: number | null;
  data: unknown;
}

/** 会话地址（session/events / session/observeEvent 的 request.address）。 */
export type SessionAddress =
  | { kind: "session"; sessionId: string }
  | {
      kind: "subagent";
      parentSessionId: string;
      childSessionId: string;
      mode: "unknown" | "one-shot" | "continuable";
    };

/** 消息轨迹行（由会话事件派生）。 */
export interface TrajectoryRow {
  key: string;
  seq: number;
  time: number | null;
  kind: "user" | "assistant" | "reasoning" | "tool-call" | "tool-result" | "event" | "system";
  text: string;
  toolName: string | null;
  status: "ok" | "error" | null;
  eventType: string;
}

/** presets/usage 聚合（与 W7-E api.ts 的 UsageReport 同构，独立声明避免跨面板耦合）。 */
export interface UsageTotals {
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface UsageSessionRow {
  sessionId: string;
  agentPreset: string | null;
  totals: UsageTotals;
  totalTokens: number;
  cacheHitRate: number | null;
  pressureTokens: number | null;
  contextWindow: number | null;
}

export interface UsageReport {
  generatedAt: string;
  sessions: number;
  totals: UsageTotals;
  cacheHitRate: number | null;
  sessionList: UsageSessionRow[];
}

/** 任务板动作（对应 DSH 工具 team_task_update 的 action 词表 + create）。 */
export type TaskAction =
  "claim" | "release" | "complete" | "reopen" | "delete" | "edit" | "reassign" | "create";

/** 错误分类（UI 降级条）。 */
export type TeamErrorKind =
  | "missing-credential"
  | "no-model"
  | "rate-limit"
  | "schema-too-new"
  | "kernel-not-ready"
  | "other";
