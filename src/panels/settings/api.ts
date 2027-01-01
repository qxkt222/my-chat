// panels/settings/api.ts — 设置面板的内核调用面（W8-G）。
// 只经 PanelProps.kernel：prefs / extTokens / diagnostics 三个 my-chat 命名空间 + providers（生成默认值）+
// permissionPresets / scripts / mcpPolicy（内核与安全页只读状态）。
// wire 实参顶层键严格对齐 docs/kernel-namespaces.md：`[]` → `{}`；`['request']` → `{ request }`；
// `['patch']` → `{ patch }`；`['id']` / `['name']` → `{ id }` / `{ name }`。不 fetch / 不 invoke。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";

// ── prefs ns（mychat_shell）──────────────────────────────────────────────────

export function prefsGetShell(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("prefs", "getShell", {});
}

export function prefsPatchShell(kernel: KernelClient, patch: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("prefs", "patchShell", { patch });
}

// ── extTokens ns（对外 API /ext/v1）──────────────────────────────────────────

export function extGetState(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("extTokens", "getState", {});
}

export function extSetConfig(kernel: KernelClient, patch: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("extTokens", "setConfig", { patch });
}

export function extCreateToken(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("extTokens", "createToken", { request });
}

export function extListTokens(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("extTokens", "listTokens", {});
}

export function extRevokeToken(kernel: KernelClient, id: string): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("extTokens", "revokeToken", { id });
}

// ── diagnostics ns（状态 / 报告 / 日志 / 面板错误）─────────────────────────────

export function diagKernelStatus(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "kernelStatus", {});
}

export function diagListReports(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "listReports", {});
}

export function diagGetReport(kernel: KernelClient, name: string): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "getReport", { name });
}

export function diagDeleteReport(kernel: KernelClient, name: string): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "deleteReport", { name });
}

export function diagSaveReport(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "saveReport", { request });
}

export function diagListLogFiles(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "listLogFiles", {});
}

export function diagTailLogs(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "tailLogs", { request });
}

export function diagListPanelErrors(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "listPanelErrors", { request });
}

export function diagClearPanelErrors(
  kernel: KernelClient,
  request: JsonObject
): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("diagnostics", "clearPanelErrors", { request });
}

// ── 内核与安全页只读状态 ──────────────────────────────────────────────────────

export function permissionPresetsCatalog(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("permissionPresets", "catalog", {});
}

export function scriptsList(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("scripts", "list", {});
}

export function mcpListServers(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("mcpPolicy", "listServers", {});
}

export function mcpListPolicies(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("mcpPolicy", "listPolicies", {});
}

// ── 生成页（providers/defaults）─────────────────────────────────────────────

export function providersRoutesList(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "routes.list", {});
}

export function providersDefaultsGet(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "defaults.get", {});
}

export function providersDefaultsSet(
  kernel: KernelClient,
  request: JsonObject
): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "defaults.set", { request });
}
