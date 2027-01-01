// panels/chat/types.ts — 聊天面板的 UI 领域类型（W8-A）。
// 数据来源：DSH 原生 session / llm / permissionPresets / agentPresets / commands / subagents / $events
// 与 my-chat 内核 chat / providers / translate / mcpPolicy ns（详见 api.ts 与 docs/kernel-namespaces.md）。
// 所有来自 wire 的数据先经 logic.ts 的宽容归一，再进入这些视图类型。

export type JsonRecord = Record<string, unknown>;

/** 会话列表行（session/list × chat 元数据合并前的原始行）。 */
export interface SessionSummaryItem {
  sessionId: string;
  updatedAt: number;
  running: boolean;
  blank: boolean;
  title: string | null;
  agentPreset: string | null;
  origin: string | null;
  cwd: string | null;
  parentSessionId: string | null;
}

/** `mychat_chat.conversations` 记录（chat ns 元数据：置顶/归档/项目/标题）。 */
export interface ChatRecordView {
  id: string;
  title: string;
  pinned: boolean;
  archived: boolean;
  project: string | null;
  agentPreset: string | null;
  workMode: string | null;
  updatedAt: string | null;
  messageCount: number;
}

export interface ProjectView {
  name: string;
  order: number;
  members: string[];
}

export interface ChatGlobalView {
  activeWork: string | null;
  activeChat: string | null;
  pinnedOrder: string[];
  archivedOrder: string[];
}

/** 合并后的会话列表行（session 原生 + chat 元数据）。 */
export interface ConversationRow extends SessionSummaryItem {
  chat: ChatRecordView | null;
  /** 展示标题：chat 记录标题 → session 投影标题 → 未命名。 */
  title: string;
  pinned: boolean;
  archived: boolean;
  project: string | null;
  pinnedIndex: number;
  isLegacy: boolean;
}

export interface ConversationFilter {
  query: string;
  /** "all" | "none" | 项目名。 */
  project: string;
  showArchived: boolean;
}

// ── 消息 / 块 ────────────────────────────────────────────────────────────

export type ChatRole = "user" | "assistant" | "tool" | "system" | "command";

export type ToolStatus = "pending" | "running" | "success" | "error" | "denied";

export interface TextBlockView {
  type: "text";
  text: string;
}

export interface ReasoningBlockView {
  type: "reasoning";
  text: string;
}

export interface ImageBlockView {
  type: "image";
  mediaType: string;
  name: string | null;
  data: string | null;
  attachmentId: string | null;
}

export interface FileBlockView {
  type: "file";
  name: string;
  bytes: number | null;
  attachmentId: string | null;
}

/** 助手消息里的工具调用占位：完整状态在 ConversationState.toolCalls[callId]。 */
export interface ToolCallRefBlock {
  type: "tool-call";
  id: string;
}

export type MessageBlockView =
  TextBlockView | ReasoningBlockView | ImageBlockView | FileBlockView | ToolCallRefBlock;

export interface ChatMessageView {
  id: string;
  role: ChatRole;
  seq: number;
  time: number | null;
  blocks: MessageBlockView[];
  /** 非人类注入（memory/knowledge/runtime-context 等）为 true：默认不进主消息流。 */
  hidden: boolean;
  streaming: boolean;
  interrupted: boolean;
  sourceKind: string | null;
  rpcId: string | null;
  turn: number | null;
  error: string | null;
}

/** 工具调用卡片的完整视图（按 callId 归并 tool-call / assistant 块 / tool/result）。 */
export interface ToolCallView {
  id: string;
  name: string;
  arguments: string;
  status: ToolStatus;
  result: string | null;
  error: string | null;
  seq: number;
  startedAt: number | null;
  durationMs: number | null;
}

export interface CompactionRecord {
  kind: "compaction" | "prune";
  id: string;
  seq: number;
  state: "running" | "done" | "error";
  summary: string;
  shadowedCount: number;
  shadowedTokens: number;
  error: string | null;
  model: string | null;
}

export type SubagentRunState = "running" | "completed" | "failed" | "cancelled" | "unknown";

export interface SubagentRecord {
  childId: string;
  label: string;
  mode: string;
  provider: string | null;
  model: string | null;
  seq: number;
  time: number | null;
  state: SubagentRunState;
}

export interface ApprovalRecord {
  id: string;
  seq: number;
  toolName: string;
  decision: string;
}

export interface InjectionRecord {
  seq: number;
  kind: string;
  summary: string;
}

export interface CommandRecord {
  id: string;
  name: string;
  args: string;
  status: "running" | "success" | "error";
  text: string;
  seq: number;
  time: number | null;
}

// ── 投影（tokenMeter / 权限 / 模型 / 标题）──────────────────────────────────

export interface TokenUsageView {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface ContextPressureView {
  pressureTokens: number | null;
  projectedTokens: number | null;
  contextWindow: number | null;
}

export interface ModelSelectionView {
  provider: string;
  model: string;
  reasoningEffort: string | null;
}

export interface ProjectionsView {
  title: string | null;
  permissions: string | null;
  agentPreset: string | null;
  modelSelection: ModelSelectionView | null;
  tokenUsage: TokenUsageView;
  contextPressure: ContextPressureView;
}

export interface ContextUsage {
  pressureTokens: number | null;
  projectedTokens: number | null;
  contextWindow: number | null;
  usedTokens: number | null;
  /** 0..1（窗口未知为 null）。 */
  ratio: number | null;
  /** 0..100（窗口未知为 null）。 */
  percent: number | null;
  totalTokens: number;
  usage: TokenUsageView;
}

// ── 实时助手流（follow 的 assistant-stream 帧）─────────────────────────────

export interface LiveBlockView {
  kind: "text" | "reasoning" | "tool-call" | "other";
  text: string;
  id: string;
  name: string;
  arguments: string;
}

export interface LiveStreamView {
  attemptId: string;
  turn: number;
  step: number;
  startedAfterSeq: number;
  blocks: LiveBlockView[];
  ended: boolean;
}

// ── 会话状态（follow 流归约结果）────────────────────────────────────────────

export interface ConversationState {
  sessionId: string | null;
  cwd: string | null;
  agentPreset: string | null;
  origin: string | null;
  title: string | null;
  messages: ChatMessageView[];
  toolCalls: Record<string, ToolCallView>;
  live: LiveStreamView | null;
  compactions: CompactionRecord[];
  subagents: SubagentRecord[];
  approvals: ApprovalRecord[];
  injections: InjectionRecord[];
  commands: CommandRecord[];
  projections: ProjectionsView;
  lastSeq: number;
  lastTime: number | null;
  running: boolean;
  turnError: { code: string; message: string } | null;
}

// ── 选择器数据 ─────────────────────────────────────────────────────────────

export interface PermissionOptionView {
  value: string;
  name: string;
  description: string;
}

export interface PermissionCatalogView {
  options: PermissionOptionView[];
  defaultPreset: string;
}

export interface AgentPresetView {
  id: string;
  name: string;
  isDefault: boolean;
  description: string;
}

/** 模型选择器选项（providers/routes.list 的路由 × 模型）。 */
export interface ModelChoiceView {
  /** `${provider}::${model}`。 */
  id: string;
  provider: string;
  model: string;
  label: string;
  reasoningEfforts: string[];
  available: boolean;
}

export interface CommandDescriptorView {
  name: string;
  description: string;
  hint: string | null;
  acceptsAttachments: boolean;
}

export interface ProviderDefaultsView {
  defaultRoute: string | null;
  defaultModel: string | null;
  reasoningEffort: string | null;
}

// ── 待处理请求（$events waterfall）──────────────────────────────────────────

export interface PendingApprovalView {
  eventId: string;
  agentId: string;
  toolName: string;
  callId: string | null;
  reason: string | null;
  args: unknown;
  status: "pending" | "busy" | "approved" | "denied";
  error: string | null;
}

export interface PendingQuestionView {
  eventId: string;
  agentId: string;
  questions: import("@/ui/kit").QuestionInput[];
  /** questionId → 答案。 */
  answers: Record<string, import("@/ui/kit").QuestionAnswer>;
  status: "pending" | "busy" | "answered";
  error: string | null;
}

// ── 搜索 ───────────────────────────────────────────────────────────────────

export interface SearchHighlightRange {
  start: number;
  end: number;
}

export interface SearchHitView {
  sessionId: string;
  title: string | null;
  field: string;
  snippet: string;
  highlights: SearchHighlightRange[];
}

export interface SearchState {
  status: "idle" | "searching" | "ready" | "error";
  query: string;
  hits: SearchHitView[];
  hasMore: boolean;
  available: boolean;
  complete: boolean;
  error: string;
}

// ── 错误分类 ───────────────────────────────────────────────────────────────

export type ErrorClassKey =
  | "MISSING_CREDENTIAL"
  | "NO_MODEL"
  | "RATE_LIMIT"
  | "SCHEMA_TOO_NEW"
  | "CONTEXT_WINDOW_EXCEEDED"
  | "PROVIDER_UNAVAILABLE"
  | "STORAGE_READONLY"
  | "UNKNOWN";

export type ErrorAction = "models" | "retry" | "none";

export interface ClassifiedError {
  key: ErrorClassKey;
  /** 原始错误码（无则空串）。 */
  code: string;
  message: string;
  titleKey: string;
  descKey: string;
  action: ErrorAction;
  /** SCHEMA_TOO_NEW：会话只读。 */
  readOnly: boolean;
}

// ── 输入区 ─────────────────────────────────────────────────────────────────

export type AttachmentKind = "image" | "file";

export interface ComposerAttachment {
  id: string;
  name: string;
  path: string;
  kind: AttachmentKind;
  mediaType: string | null;
  size: number | null;
  dataBase64: string | null;
  text: string | null;
  status: "reading" | "ready" | "failed";
}

/** session/prompt 的 content 块（wire 形）。 */
export type PromptContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: string; name?: string }
  | { type: "file"; receiptId: string };

export interface MentionItemView {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  /** 插入输入框的引用文本（如 `@标题`）。 */
  insertText: string;
}

export interface SlashItemView {
  id: string;
  /** 显示标题（如 `/compact` 或 `/settings`）。 */
  title: string;
  description: string;
  /** dsh：会话命令（commands ns）；shell：壳命令（palette provider）。 */
  source: "dsh" | "shell";
  /** dsh 命令是否需要后续输入（插入后等待用户输入）。 */
  needsInput: boolean;
}

export interface TriggerMatch {
  trigger: "@" | "/";
  query: string;
  /** 触发符在文本中的起止下标（[start, end)）。 */
  start: number;
  end: number;
}

// ── 命令执行结果 ───────────────────────────────────────────────────────────

export interface CommandExecuteResult {
  commandId: string;
  kind: "success" | "error";
  text: string;
}
