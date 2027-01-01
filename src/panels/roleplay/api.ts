// panels/roleplay/api.ts — 角色扮演面板数据访问层（W8-B，0.6.0）。
//
// 只经 PanelProps.kernel（KernelClient）访问内核，不直读任何域文件：
//   · 酒馆域 `mychat_tavern`：`chat` ns 的 `tavern.*` 扩展方法（docs/kernel-namespaces.md §chat；W5-D kernel-chat）；
//   · 角色卡：`characters` ns（list/get；头像字节经 host.fs 读 `v6/files/characters/**`）；
//   · 记忆：`memory` ns（list/search/save/delete）；
//   · 会话正文与生成：DSH 原生 `session` ns（create/prompt/cancel/wait/events + observeEvent 流）。
// wire 实参顶层键 = 方法形参名（docs/kernel-namespaces.md；scripts/audit.mjs 静态核对）。
// 返回原样 `unknown`，归一在 logic.ts。

import type { JsonObject, KernelClient } from "@/kernel/types";

/** 酒馆会话使用的 agent preset（kernel-rp 只在 preset === "mychat-tavern" 时注入）。 */
export const TAVERN_AGENT_PRESET = "mychat-tavern";

// ── chat ns · mychat_tavern（tavern.* 扩展方法）──────────────────────────────

export function listTavernConversations(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.listConversations", {});
}

export function getTavernConversation(kernel: KernelClient, sessionId: string): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.getConversation", { sessionId });
}

export function putTavernConversation(kernel: KernelClient, record: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.putConversation", { record });
}

export function patchTavernConversation(
  kernel: KernelClient,
  sessionId: string,
  patch: JsonObject
): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.patchConversation", { sessionId, patch });
}

export function deleteTavernConversation(
  kernel: KernelClient,
  sessionId: string
): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.deleteConversation", { sessionId });
}

export function listTavernLorebooks(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.listLorebooks", {});
}

export function getTavernGlobal(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.getGlobal", {});
}

export function patchTavernGlobal(kernel: KernelClient, patch: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.patchGlobal", { patch });
}

export function listTavernPersonas(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.listPersonas", {});
}

export function putTavernPersona(kernel: KernelClient, record: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.putPersona", { record });
}

export function deleteTavernPersona(kernel: KernelClient, id: string): Promise<unknown> {
  return kernel.rpc<unknown>("chat", "tavern.deletePersona", { id });
}

// ── characters ns ─────────────────────────────────────────────────────────────

export function listCharacters(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("characters", "list", {});
}

// ── memory ns ────────────────────────────────────────────────────────────────

export function listMemories(kernel: KernelClient): Promise<unknown> {
  return kernel.rpc<unknown>("memory", "list", {});
}

export function searchMemories(
  kernel: KernelClient,
  query: string,
  options: JsonObject
): Promise<unknown> {
  return kernel.rpc<unknown>("memory", "search", { query, options });
}

export function saveMemory(kernel: KernelClient, memory: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("memory", "save", { memory });
}

export function deleteMemory(kernel: KernelClient, id: string): Promise<unknown> {
  return kernel.rpc<unknown>("memory", "delete", { id });
}

// ── DSH 原生 session ns（wire args 键 = 形参名 `request`）─────────────────────

export function createSession(kernel: KernelClient, request: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("session", "create", { request });
}

export function promptSession(kernel: KernelClient, request: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("session", "prompt", { request });
}

export function cancelSession(kernel: KernelClient, sessionId: string): Promise<unknown> {
  return kernel.rpc<unknown>("session", "cancel", { request: { sessionId } });
}

export function waitSession(kernel: KernelClient, request: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("session", "wait", { request });
}

export function listSessionEvents(kernel: KernelClient, request: JsonObject): Promise<unknown> {
  return kernel.rpc<unknown>("session", "events", { request });
}

/** `session/observeEvent`（mux 流，args 键 `request` = `{address}`；产出 `{type:'ready'|'event', event?}` 帧）。 */
export function observeSessionEvents(
  kernel: KernelClient,
  sessionId: string,
  signal: AbortSignal
): AsyncIterable<unknown> {
  return kernel.stream(
    "session",
    "observeEvent",
    { request: { address: { kind: "session", sessionId } } },
    { signal }
  );
}
