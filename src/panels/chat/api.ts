// panels/chat/api.ts — 聊天面板数据访问层（W8-A）。
// 只做内核 RPC/流调用 + 宿主桥调用 + 返回归一；wire 实参顶层键严格按各方法形参名：
//   · DSH 原生 ns：session/* 一律 `{request}`（list 为 `{_request}`）；commands/* 的 agent 形参 wire 名是 `agentId`；
//     permissionPresets/set `{request}`；subagents/interruptByUser `{childSessionId}`；`$events/result` 的 args 即
//     RemoteEventResultPayload 本身（clientId/eventId/outcome）。依据 sidecar/vendor @deepseek-ai 的 TYPERT 描述符。
//   · my-chat ns：chat/*、providers/*、translate/translate、mcpPolicy/* 按 docs/kernel-namespaces.md 方法表。
// 所有 rpc/stream 调用的第三参都是对象字面量（或 `{ request }` 等字面键），供 scripts/audit.mjs 静态核对。

import type { JsonObject, KernelClient } from "@/kernel/types";
import type { PanelHostApi } from "@/host/types";
import { rec, str } from "./conversation";
import type { ComposerAttachment, PromptContentPart, ProviderDefaultsView } from "./types";

// ── session（DSH 原生）───────────────────────────────────────────────────────

export interface SessionCreateResult {
  sessionId: string;
  agentPreset: string | null;
}

export async function listSessions(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("session", "list", { _request: {} });
}

export async function createSession(
  kernel: KernelClient,
  opts: { cwd?: string | null; agentPreset?: string | null } = {}
): Promise<SessionCreateResult> {
  const request: Record<string, string> = {};
  if (opts.cwd !== undefined && opts.cwd !== null && opts.cwd !== "") request["cwd"] = opts.cwd;
  if (opts.agentPreset !== undefined && opts.agentPreset !== null && opts.agentPreset !== "") {
    request["agentPreset"] = opts.agentPreset;
  }
  const raw = await kernel.rpc<unknown>("session", "create", { request });
  const r = rec(raw);
  return { sessionId: str(r["sessionId"]) ?? "", agentPreset: str(r["agentPreset"]) };
}

export async function renameSession(
  kernel: KernelClient,
  sessionId: string,
  title: string
): Promise<{ title: string; seq: number }> {
  const raw = await kernel.rpc<unknown>("session", "rename", { request: { sessionId, title } });
  const r = rec(raw);
  return { title: str(r["title"]) ?? title, seq: typeof r["seq"] === "number" ? r["seq"] : 0 };
}

export async function forkSession(
  kernel: KernelClient,
  sessionId: string,
  atSeq?: number
): Promise<string> {
  const request: Record<string, string | number> = { sessionId };
  if (atSeq !== undefined && Number.isFinite(atSeq) && atSeq >= 0)
    request["atSeq"] = Math.trunc(atSeq);
  const raw = await kernel.rpc<unknown>("session", "fork", { request });
  return str(rec(raw)["sessionId"]) ?? "";
}

export interface SelectModelRequest {
  sessionId: string;
  provider: string;
  model: string;
  reasoningEffort?: string | null;
}

export async function selectSessionModel(
  kernel: KernelClient,
  input: SelectModelRequest
): Promise<{ provider: string; model: string; reasoningEffort: string | null }> {
  const request: Record<string, string> = {
    sessionId: input.sessionId,
    provider: input.provider,
    model: input.model,
  };
  if (
    input.reasoningEffort !== undefined &&
    input.reasoningEffort !== null &&
    input.reasoningEffort !== ""
  ) {
    request["reasoningEffort"] = input.reasoningEffort;
  }
  const raw = await kernel.rpc<unknown>("session", "selectModel", { request });
  const selected = rec(rec(raw)["selected"]);
  return {
    provider: str(selected["provider"]) ?? input.provider,
    model: str(selected["model"]) ?? input.model,
    reasoningEffort: str(selected["reasoningEffort"]) ?? input.reasoningEffort ?? null,
  };
}

export interface PromptRequest {
  requestId: string;
  sessionId: string;
  mode: "queue" | "steer";
  content: PromptContentPart[];
}

function promptContentJson(parts: readonly PromptContentPart[]): Array<Record<string, string>> {
  return parts.map((p) => {
    if (p.type === "text") return { type: "text", text: p.text };
    if (p.type === "image") {
      const out: Record<string, string> = { type: "image", mediaType: p.mediaType, data: p.data };
      if (p.name !== undefined && p.name !== "") out["name"] = p.name;
      return out;
    }
    return { type: "file", receiptId: p.receiptId };
  });
}

export async function promptSession(
  kernel: KernelClient,
  input: PromptRequest
): Promise<{ accepted: boolean }> {
  const raw = await kernel.rpc<unknown>("session", "prompt", {
    request: {
      requestId: input.requestId,
      sessionId: input.sessionId,
      mode: input.mode,
      content: promptContentJson(input.content),
    },
  });
  return { accepted: rec(raw)["accepted"] !== false };
}

export async function cancelSession(kernel: KernelClient, sessionId: string): Promise<void> {
  await kernel.rpc<unknown>("session", "cancel", { request: { sessionId } });
}

/** follow 流：opening snapshot → 持久事件帧 → assistant-stream 帧（activate=true 会 resume 冷会话）。 */
export function followSession(
  kernel: KernelClient,
  sessionId: string,
  signal: AbortSignal
): AsyncIterable<unknown> {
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

/** 投影变更流（tokenMeter / 权限 / 模型 / 标题；可选，失败忽略）。 */
export function observeProjections(
  kernel: KernelClient,
  sessionId: string,
  signal: AbortSignal
): AsyncIterable<unknown> {
  return kernel.stream("session", "observeProjections", { request: { sessionId } }, { signal });
}

/** 跨会话搜索流（searchStream：matches 批次 + done 帧）。 */
export function searchSessions(
  kernel: KernelClient,
  query: string,
  signal: AbortSignal
): AsyncIterable<unknown> {
  return kernel.stream(
    "session",
    "searchStream",
    { request: { query, archived: "include" } },
    { signal }
  );
}

// ── $events（审批/提问回执）─────────────────────────────────────────────────

/** 回执 waterfall：args = {clientId, eventId, outcome}（RemoteEventResultPayload 本身）。 */
export async function respondEvent(kernel: KernelClient, payload: JsonObject): Promise<void> {
  await kernel.rpc<unknown>("$events", "result", payload);
}

// ── commands / subagents / llm / permissionPresets / agentPresets ───────────

export async function listCommands(kernel: KernelClient, sessionId: string): Promise<unknown> {
  return kernel.rpc<unknown>("commands", "list", { agentId: sessionId });
}

export async function executeCommand(
  kernel: KernelClient,
  sessionId: string,
  line: string
): Promise<unknown> {
  return kernel.rpc<unknown>("commands", "execute", {
    agentId: sessionId,
    line,
    submittedAttachments: [],
  });
}

export async function interruptSubagent(
  kernel: KernelClient,
  childSessionId: string
): Promise<unknown> {
  return kernel.rpc<unknown>("subagents", "interruptByUser", { childSessionId });
}

export async function listLlmProviders(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("llm", "listProviders", {});
}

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

export async function listAgentPresets(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("agentPresets", "list", {});
}

// ── providers（my-chat ns）──────────────────────────────────────────────────

export async function listRoutes(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("providers", "routes.list", {});
}

export async function getProviderDefaults(kernel: KernelClient): Promise<ProviderDefaultsView> {
  const raw = await kernel.rpc<unknown>("providers", "defaults.get", {});
  const d = rec(rec(raw)["defaults"]);
  return {
    defaultRoute: str(d["defaultRoute"]),
    defaultModel: str(d["defaultModel"]),
    reasoningEffort: str(d["reasoningEffort"]),
  };
}

// ── chat（my-chat ns：置顶/归档/项目/书签/元数据）────────────────────────────

export async function listConversations(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "listConversations", {});
}

export async function putConversation(kernel: KernelClient, record: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "putConversation", { record });
}

export async function patchConversation(
  kernel: KernelClient,
  sessionId: string,
  patch: JsonObject
): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "patchConversation", { sessionId, patch });
}

export async function pinConversation(
  kernel: KernelClient,
  sessionId: string,
  pinned: boolean
): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "pinConversation", { sessionId, pinned });
}

export async function archiveConversation(
  kernel: KernelClient,
  sessionId: string,
  archived: boolean
): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "archiveConversation", { sessionId, archived });
}

export async function setConversationProject(
  kernel: KernelClient,
  sessionId: string,
  project: string | null
): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "setConversationProject", { sessionId, project });
}

export async function listProjects(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "listProjects", {});
}

export async function getChatGlobal(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "getGlobal", {});
}

export async function setActiveConversation(
  kernel: KernelClient,
  mode: "work" | "chat",
  sessionId: string | null
): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "setActiveConversation", { mode, sessionId });
}

export async function listBookmarksBySession(
  kernel: KernelClient,
  sessionId: string
): Promise<string[]> {
  const raw = await kernel.rpc<unknown>("chat", "listBookmarksBySession", { sessionId });
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

export async function setBookmark(
  kernel: KernelClient,
  messageId: string,
  sessionId: string,
  bookmarked: boolean
): Promise<boolean> {
  const raw = await kernel.rpc<unknown>("chat", "setBookmark", {
    messageId,
    sessionId,
    bookmarked,
  });
  return rec(raw)["bookmarked"] === true;
}

// ── translate / mcpPolicy ───────────────────────────────────────────────────

export async function translateText(
  kernel: KernelClient,
  text: string,
  targetLang: string
): Promise<{ text: string; engine: string | null }> {
  const raw = await kernel.rpc<unknown>("translate", "translate", {
    request: { text, targetLang },
  });
  const r = rec(raw);
  return { text: str(r["text"]) ?? "", engine: str(r["engine"]) };
}

export async function evaluateMcpTool(kernel: KernelClient, toolName: string): Promise<unknown> {
  return kernel.rpc<unknown>("mcpPolicy", "evaluateTool", { toolName });
}

export async function grantMcpTool(
  kernel: KernelClient,
  serverId: string,
  tool: string
): Promise<unknown> {
  return kernel.rpc<unknown>("mcpPolicy", "grantTool", { serverId, tool, grantMinutes: 0 });
}

// ── 宿主桥（host 面）────────────────────────────────────────────────────────

/** 新会话 cwd：`<v6>/workspace`（内核 sidecar 的 cwd，F2）。取不到返回 null（省略 cwd）。 */
export async function resolveWorkspaceCwd(host: PanelHostApi): Promise<string | null> {
  try {
    const root = await host.fs.dataRoot();
    if (typeof root !== "string" || root === "") return null;
    return `${root.replace(/[\\/]+$/, "")}/workspace`;
  } catch {
    return null;
  }
}

export interface HostFileRead {
  kind: "image" | "file";
  mediaType: string | null;
  name: string;
  size: number | null;
  dataBase64: string | null;
  text: string | null;
}

/** 读取附件文件（图片→base64+mediaType；其余当文本读，失败再退回字节解码）。 */
export async function readHostAttachment(
  host: PanelHostApi,
  path: string,
  imageMime: string | null,
  baseName: string,
  toBase64: (bytes: Uint8Array) => string
): Promise<HostFileRead> {
  if (imageMime !== null) {
    const bytes = await host.fs.readBytes(path);
    return {
      kind: "image",
      mediaType: imageMime,
      name: baseName,
      size: bytes.byteLength,
      dataBase64: toBase64(bytes),
      text: null,
    };
  }
  try {
    const text = await host.fs.readText(path);
    return {
      kind: "file",
      mediaType: null,
      name: baseName,
      size: text.length,
      dataBase64: null,
      text,
    };
  } catch {
    const bytes = await host.fs.readBytes(path);
    const text = new TextDecoder().decode(bytes);
    return {
      kind: "file",
      mediaType: null,
      name: baseName,
      size: bytes.byteLength,
      dataBase64: null,
      text,
    };
  }
}

/** 写入导出文件到 `<v6>/files/exports/chat/<name>`，返回绝对路径。 */
export async function writeChatExport(
  host: PanelHostApi,
  fileName: string,
  content: string
): Promise<string> {
  const root = await host.fs.filesRoot();
  const dir = `${root.replace(/[\\/]+$/, "")}/exports/chat`;
  const path = `${dir}/${fileName}`;
  try {
    await host.fs.mkdir(dir);
  } catch {
    // 目录已存在时宿主可能抛错：忽略，交给 writeText 决定。
  }
  await host.fs.writeText(path, content);
  return path;
}

export async function ttsSpeak(host: PanelHostApi, text: string): Promise<void> {
  await host.voice.ttsSpeak(text);
}

export async function writeClipboard(host: PanelHostApi, text: string): Promise<void> {
  await host.clipboard.writeText(text);
}

export function makeAttachment(id: string, path: string, read: HostFileRead): ComposerAttachment {
  return {
    id,
    name: read.name,
    path,
    kind: read.kind,
    mediaType: read.mediaType,
    size: read.size,
    dataBase64: read.dataBase64,
    text: read.text,
    status: "ready",
  };
}
