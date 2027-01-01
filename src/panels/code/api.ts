// panels/code/api.ts — 代码/终端面板数据访问层（W9-D）。
// 只做内核 RPC/流调用 + 宿主桥调用 + 返回归一；wire 实参顶层键严格按各方法形参名：
//   · DSH 原生 ns（对照 vendored sidecar/vendor/@deepseek-ai 的 typert 描述符，见 docs/kernel-namespaces.md §4）：
//     workspace/follow、workspace/create、directoryPicker/pick、workspaceFiles/{list,read,stat,search,changes}、
//     terminal/{list,create,attach,close}、job/{list,follow,kill}、session/{create,prompt,cancel,follow,selectModel}、
//     permissionPresets/{catalog,set}、$events/result、llm/listProviders。
//     workspaceFiles 的 lookup 形参 workspaceFileScope 的 wire 名是 workspaceFileScopeId（= 会话 id）。
//   · my-chat ns：prefs/{getShell,patchShell}、providers/{routes.list,defaults.get}（docs §5 方法表）。
// 所有 rpc/stream 调用的第三参都是对象字面量（字面键），供 scripts/audit.mjs 静态核对。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import { rec, str } from "@/panels/chat/conversation";
import { normalizeNodeType, normalizeTerminalInfo } from "./logic";
import type { TerminalInfoView } from "./types";

// ── workspace（DSH 原生）────────────────────────────────────────────────────

/** 工作区注册表订阅流（baseline → 增量帧；args 无参）。 */
export function followWorkspaces(
  kernel: KernelClient,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream("workspace", "follow", {}, { signal });
}

export interface WorkspaceCreated {
  workspaceId: string;
  path: string;
  title: string;
  created: boolean;
}

export async function createWorkspace(
  kernel: KernelClient,
  path: string
): Promise<WorkspaceCreated> {
  const raw = await kernel.rpc<unknown>("workspace", "create", { request: { path } });
  const workspace = rec(rec(raw)["workspace"]);
  return {
    workspaceId: str(workspace["workspaceId"]) ?? "",
    path: str(workspace["path"]) ?? path,
    title: str(workspace["title"]) ?? path,
    created: rec(raw)["created"] === true,
  };
}

/** 宿主目录选择器（native chooser）；取消返回 null。 */
export async function pickDirectory(kernel: KernelClient): Promise<string | null> {
  const raw = await kernel.rpc<unknown>("directoryPicker", "pick", {});
  return typeof raw === "string" && raw !== "" ? raw : null;
}

// ── workspaceFiles（DSH 原生；scope = 会话 id）────────────────────────────────

export interface RawDirEntry {
  name: string;
  type: "file" | "directory" | "other";
  size: number | null;
}

export interface DirListing {
  /** 列出的目录相对授权根的路径（根自身为空串）。 */
  relativePath: string;
  entries: RawDirEntry[];
  truncated: boolean;
}

export async function listDirectory(
  kernel: KernelClient,
  sessionId: string,
  path: string
): Promise<DirListing> {
  const raw = await kernel.rpc<unknown>("workspaceFiles", "list", {
    workspaceFileScopeId: sessionId,
    location: { path },
  });
  const r = rec(raw);
  const list = Array.isArray(r["entries"]) ? r["entries"] : [];
  const entries: RawDirEntry[] = [];
  for (const item of list) {
    const e = rec(item);
    const name = str(e["name"]);
    if (name === null || name === "") continue;
    const size = typeof e["size"] === "number" && Number.isFinite(e["size"]) ? e["size"] : null;
    entries.push({ name, type: normalizeNodeType(str(e["type"])), size });
  }
  return { relativePath: str(r["path"]) ?? "", entries, truncated: r["truncated"] === true };
}

export interface FileReadResult {
  offset: number;
  text: string;
  lines: number;
  eof: boolean;
  absolutePath: string;
  version: string;
  bytes: number | null;
}

/** 读取一页（range 只给 offset=1，limit 用服务端默认上限）。 */
export async function readFile(
  kernel: KernelClient,
  sessionId: string,
  path: string
): Promise<FileReadResult> {
  const raw = await kernel.rpc<unknown>("workspaceFiles", "read", {
    workspaceFileScopeId: sessionId,
    location: { path },
    range: { offset: 1 },
  });
  const r = rec(raw);
  return {
    offset: typeof r["offset"] === "number" ? r["offset"] : 1,
    text: str(r["text"]) ?? "",
    lines: typeof r["lines"] === "number" ? r["lines"] : 0,
    eof: r["eof"] !== false,
    absolutePath: str(r["absolutePath"]) ?? path,
    version: str(r["version"]) ?? "",
    bytes: typeof r["bytes"] === "number" ? r["bytes"] : null,
  };
}

export interface FileStatResult {
  absolutePath: string;
  version: string;
  bytes: number | null;
}

export async function statFile(
  kernel: KernelClient,
  sessionId: string,
  path: string
): Promise<FileStatResult> {
  const raw = await kernel.rpc<unknown>("workspaceFiles", "stat", {
    workspaceFileScopeId: sessionId,
    location: { path },
  });
  const r = rec(raw);
  return {
    absolutePath: str(r["absolutePath"]) ?? path,
    version: str(r["version"]) ?? "",
    bytes: typeof r["bytes"] === "number" ? r["bytes"] : null,
  };
}

export interface SearchMatch {
  path: string;
  type: "file" | "directory" | "other";
}

export interface SearchResult {
  matches: SearchMatch[];
  truncated: boolean;
  incomplete: boolean;
}

export async function searchFiles(
  kernel: KernelClient,
  sessionId: string,
  path: string,
  query: string
): Promise<SearchResult> {
  const raw = await kernel.rpc<unknown>("workspaceFiles", "search", {
    workspaceFileScopeId: sessionId,
    location: { path },
    request: { query, excludedPaths: [], includeHidden: false, respectGitignore: true },
  });
  const r = rec(raw);
  const list = Array.isArray(r["matches"]) ? r["matches"] : [];
  const matches: SearchMatch[] = [];
  for (const item of list) {
    const m = rec(item);
    const p = str(m["path"]);
    if (p === null || p === "") continue;
    matches.push({ path: p, type: normalizeNodeType(str(m["type"])) });
  }
  return { matches, truncated: r["truncated"] === true, incomplete: r["incomplete"] === true };
}

/** 监视一个文件或目录（目录 = 其直接条目）；流帧 `{kind:'ready'}` / `{kind:'change', change}`。 */
export function watchChanges(
  kernel: KernelClient,
  sessionId: string,
  path: string,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream(
    "workspaceFiles",
    "changes",
    { workspaceFileScopeId: sessionId, location: { path } },
    { signal }
  );
}

// ── session（DSH 原生）──────────────────────────────────────────────────────

export interface SessionCreateResult {
  sessionId: string;
  agentPreset: string | null;
}

export async function createSession(
  kernel: KernelClient,
  opts: { cwd: string; agentPreset: string }
): Promise<SessionCreateResult> {
  const raw = await kernel.rpc<unknown>("session", "create", {
    request: { cwd: opts.cwd, agentPreset: opts.agentPreset },
  });
  const r = rec(raw);
  return { sessionId: str(r["sessionId"]) ?? "", agentPreset: str(r["agentPreset"]) };
}

export interface PromptInput {
  requestId: string;
  sessionId: string;
  text: string;
}

export async function promptSession(kernel: KernelClient, input: PromptInput): Promise<boolean> {
  const content: JsonValue[] = [{ type: "text", text: input.text }];
  const raw = await kernel.rpc<unknown>("session", "prompt", {
    request: {
      requestId: input.requestId,
      sessionId: input.sessionId,
      mode: "queue",
      content,
    },
  });
  return rec(raw)["accepted"] !== false;
}

export async function cancelSession(kernel: KernelClient, sessionId: string): Promise<void> {
  await kernel.rpc<unknown>("session", "cancel", { request: { sessionId } });
}

/** follow 流：opening snapshot → 持久事件帧 → assistant-stream 帧（activate=true 会 resume 冷会话）。 */
export function followSession(
  kernel: KernelClient,
  sessionId: string,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream(
    "session",
    "follow",
    {
      request: {
        address: { kind: "session", sessionId },
        assistantStream: true,
        activate: true,
      },
    },
    { signal }
  );
}

export interface SelectedModel {
  provider: string;
  model: string;
  reasoningEffort: string | null;
}

export async function selectSessionModel(
  kernel: KernelClient,
  input: { sessionId: string; provider: string; model: string }
): Promise<SelectedModel> {
  const raw = await kernel.rpc<unknown>("session", "selectModel", {
    request: { sessionId: input.sessionId, provider: input.provider, model: input.model },
  });
  const selected = rec(rec(raw)["selected"]);
  return {
    provider: str(selected["provider"]) ?? input.provider,
    model: str(selected["model"]) ?? input.model,
    reasoningEffort: str(selected["reasoningEffort"]),
  };
}

// ── $events（审批 / 提问回执；args = RemoteEventResultPayload 本身）───────────────

export interface EventOutcomePayload {
  clientId: string;
  eventId: string;
  outcome: JsonObject;
}

export async function respondEvent(
  kernel: KernelClient,
  payload: EventOutcomePayload
): Promise<void> {
  await kernel.rpc<unknown>("$events", "result", {
    clientId: payload.clientId,
    eventId: payload.eventId,
    outcome: payload.outcome,
  });
}

// ── permissionPresets / llm（DSH 原生）────────────────────────────────────────

export async function permissionCatalog(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("permissionPresets", "catalog", {});
}

export async function setPermissionPreset(
  kernel: KernelClient,
  sessionId: string,
  preset: string
): Promise<string | null> {
  const raw = await kernel.rpc<unknown>("permissionPresets", "set", {
    request: { sessionId, preset },
  });
  return str(rec(raw)["currentValue"]);
}

export async function listLlmProviders(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("llm", "listProviders", {});
}

// ── terminal（DSH 原生）─────────────────────────────────────────────────────

export async function listTerminals(
  kernel: KernelClient,
  sessionId: string
): Promise<TerminalInfoView[]> {
  const raw = await kernel.rpc<unknown>("terminal", "list", { sessionId });
  const list = Array.isArray(raw) ? raw : [];
  const out: TerminalInfoView[] = [];
  for (const item of list) {
    const info = normalizeTerminalInfo(item);
    if (info !== null) out.push(info);
  }
  return out;
}

export async function createTerminal(
  kernel: KernelClient,
  agentId: string,
  request: { id: string; cols: number; rows: number }
): Promise<TerminalInfoView | null> {
  const raw = await kernel.rpc<unknown>("terminal", "create", {
    agentId,
    request: { id: request.id, cols: request.cols, rows: request.rows },
  });
  return normalizeTerminalInfo(raw);
}

/** attach 流（输出只读；帧：snapshot / output / state / ack）。上行输入需 mux item 帧，当前 KernelClient 未暴露。 */
export function attachTerminal(
  kernel: KernelClient,
  agentId: string,
  id: string,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream("terminal", "attach", { agentId, id }, { signal });
}

export async function closeTerminal(
  kernel: KernelClient,
  agentId: string,
  id: string
): Promise<void> {
  await kernel.rpc<unknown>("terminal", "close", { agentId, id });
}

// ── job（DSH 原生）───────────────────────────────────────────────────────────

/** 作业列表流（整集帧 `{type:'rows', jobs}`；无自然结束，取消即关闭）。 */
export function followJobs(
  kernel: KernelClient,
  sessionId: string,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream("job", "list", { request: { sessionId } }, { signal });
}

/** 单个作业的输出流（opened → output → status，随后自然结束）。 */
export function followJob(
  kernel: KernelClient,
  sessionId: string,
  jobId: string,
  signal: AbortSignal
): AsyncIterable<JsonValue> {
  return kernel.stream("job", "follow", { request: { sessionId, jobId } }, { signal });
}

export async function killJob(
  kernel: KernelClient,
  sessionId: string,
  jobId: string
): Promise<string> {
  const raw = await kernel.rpc<unknown>("job", "kill", { request: { sessionId, jobId } });
  const outcome = str(rec(raw)["outcome"]);
  return outcome ?? "requested";
}

// ── my-chat ns：prefs / providers ────────────────────────────────────────────

/** shell 偏好记录（含 `codePrefs` 自由对象；读失败由调用方忽略）。 */
export async function getShellPrefs(kernel: KernelClient): Promise<Record<string, unknown>> {
  const raw = await kernel.rpc<unknown>("prefs", "getShell", {});
  return rec(raw);
}

/** 持久化 codePrefs（最近工作区等）。 */
export async function patchCodePrefs(kernel: KernelClient, codePrefs: JsonObject): Promise<void> {
  await kernel.rpc<unknown>("prefs", "patchShell", { patch: { codePrefs } });
}

export async function listRoutes(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("providers", "routes.list", {});
}

export async function getProviderDefaults(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("providers", "defaults.get", {});
}
