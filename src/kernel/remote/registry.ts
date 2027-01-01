// kernel/remote/registry.ts — 线协议「参数名契约」表 + 命名空间词表。
// 规则（FREEZE §8.3 / §10.2 contract）：
//   · REMOTE_METHODS 的每一项 { ns, method, args } 都必须能在 kernel-tests/w3-protocol-args.test.mjs 的
//     PROTOCOL_CALLS 里找到同 ns/method、且 argNames 逐项相等的真实调用（scripts/audit.mjs 对账）；
//     audit 只解析下面这个数组里的字面量（每项一行一个对象，args 为带引号字符串数组）。
//   · args = 线协议 wire 参数名（= DSH Host 方法形参名，不是逻辑请求对象的字段名），顺序敏感：
//       session/list(_request) → ["_request"]；session/create(request) → ["request"]；
//       agentPresets/read(agentPreset) → ["agentPreset"]；llm/discoverModels(settingsNs, request) → ["settingsNs","request"]。
//   · W3 只有 7 个 DSH 原生方法经实测可调（W3-A kernel-tests 实跑）；my-chat 28 个 ns 在 W3 是空 stub
//     （仅 ping），真实方法在 W5/W6 由对应 owner 同时扩展本表与 PROTOCOL_CALLS。
//   · KERNEL_NAMESPACES / READ_METHOD_PREFIXES 不参与 audit，仅供能力收窄与文档。

/** 线协议参数名表（audit 对账对象；保持「一项一行、字段顺序 ns → method → args」）。 */
export const REMOTE_METHODS = [
  { ns: "permissionPresets", method: "catalog", args: [] },
  { ns: "agentPresets", method: "list", args: [] },
  { ns: "agentPresets", method: "read", args: ["agentPreset"] },
  { ns: "session", method: "list", args: ["_request"] },
  { ns: "session", method: "create", args: ["request"] },
  { ns: "session", method: "rename", args: ["request"] },
  { ns: "schedule", method: "list", args: ["request"] },
] as const;

export type RemoteMethodSpec = (typeof REMOTE_METHODS)[number];

/** 28 个 my-chat Remote 命名空间（FREEZE §5.2 终稿）。 */
export const MYCHAT_NAMESPACES = [
  "chat",
  "presets",
  "skillStore",
  "teams",
  "games",
  "prefs",
  "plugins",
  "market",
  "mcpPolicy",
  "characters",
  "providers",
  "knowledge",
  "memory",
  "workflows",
  "scripts",
  "media",
  "runtimes",
  "translate",
  "searchWeb",
  "extTokens",
  "diagnostics",
  "notes",
  "todo",
  "rss",
  "music",
  "video",
  "gallery",
  "companion",
] as const;

/** 新壳会用到的 DSH 原生 Remote 命名空间子集（03 §3.3-A 列表 + `$events` 保留端点）。 */
export const DSH_NAMESPACES = [
  "session",
  "workspace",
  "job",
  "terminal",
  "goals",
  "commands",
  "subagents",
  "agentTeams",
  "agentPresets",
  "schedule",
  "skills",
  "mcpManager",
  "credentials",
  "settings",
  "models",
  "llm",
  "permissionPresets",
  "pluginInventory",
  "userQuestions",
  "messageFeedback",
  "readAloud",
  "workspaceFiles",
  "fileReferences",
  "directoryPicker",
  "remoteConnection",
] as const;

export const KERNEL_NAMESPACES = [...MYCHAT_NAMESPACES, ...DSH_NAMESPACES] as const;

export type MychatNamespace = (typeof MYCHAT_NAMESPACES)[number];
export type DshNamespace = (typeof DSH_NAMESPACES)[number];
export type KernelNamespace = (typeof KERNEL_NAMESPACES)[number];

const NAMESPACE_SET: ReadonlySet<string> = new Set<string>(KERNEL_NAMESPACES);

export function isKernelNamespace(value: string): value is KernelNamespace {
  return NAMESPACE_SET.has(value);
}

/**
 * 只读方法前缀（`kernel:<ns>.read` 令牌允许的方法名启发式）：
 * 以这些前缀开头的方法视为只读；写/删除/变更方法（put/delete/create/update/remove/set/run/…）一律拒绝。
 */
export const READ_METHOD_PREFIXES = [
  "list",
  "get",
  "read",
  "search",
  "query",
  "find",
  "describe",
  "status",
  "count",
  "catalog",
  "recent",
  "history",
  "preview",
  "ping",
] as const;

export function isReadOnlyMethod(method: string): boolean {
  const head = method.split(/[./]/)[0]?.toLowerCase() ?? "";
  return READ_METHOD_PREFIXES.some((prefix) => head.startsWith(prefix));
}

/** 查参数名契约（命中返回 args 列表；未登记返回 undefined）。 */
export function getRemoteMethod(ns: string, method: string): readonly string[] | undefined {
  const hit = REMOTE_METHODS.find((entry) => entry.ns === ns && entry.method === method);
  return hit?.args;
}
