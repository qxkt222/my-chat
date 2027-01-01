// panels/models/api.ts — 模型与服务商面板的内核调用面（W8-G）。
// 只经 PanelProps.kernel：`providers` / `runtimes` 两个 my-chat 命名空间 + DSH 原生 `llm`（listProviders）。
// wire 实参顶层键严格对齐 docs/kernel-namespaces.md（providers/runtimes 方法表 + §4 DSH 原生）：
//   · 零参方法 → `{}`；`['request']` → `{ request: {...} }`（对象字面量，audit 静态可判）。
// 不 fetch / 不 invoke / 不读写 localStorage；凭据值只经 providers/credentials.set 原样转交，绝不回显/记录。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";

// ── providers ns ──────────────────────────────────────────────────────────────

export function providersPresets(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "presets", {});
}

export function routesList(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "routes.list", {});
}

export function routesPut(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "routes.put", { request });
}

export function routesDelete(kernel: KernelClient, routeId: string): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "routes.delete", { request: { routeId } });
}

export function routesImportLegacy(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "routes.importLegacy", { request });
}

export function legacyList(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "legacy.list", {});
}

export function defaultsGet(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "defaults.get", {});
}

export function defaultsSet(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "defaults.set", { request });
}

export function auxiliaryGet(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "auxiliary.get", {});
}

export function auxiliarySet(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "auxiliary.set", { request });
}

export function auxiliaryClear(kernel: KernelClient, slot: string): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "auxiliary.clear", { request: { slot } });
}

export function runtimeGet(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "runtime.get", {});
}

export function runtimeSet(
  kernel: KernelClient,
  llamaPort: number | undefined
): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "runtime.set", {
    request: llamaPort === undefined ? {} : { llamaPort },
  });
}

export function credentialsDescribe(kernel: KernelClient, routeId: string): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "credentials.describe", { request: { routeId } });
}

/** 明文 value 只放进 wire 请求体原样转交内核凭据库；调用方不得记录/回显。 */
export function credentialsSet(
  kernel: KernelClient,
  routeId: string,
  value: string
): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "credentials.set", { request: { routeId, value } });
}

export function credentialsUnset(kernel: KernelClient, routeId: string): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "credentials.unset", { request: { routeId } });
}

export function discoverModels(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "discoverModels", { request });
}

export function testConnection(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("providers", "testConnection", { request });
}

// ── runtimes ns（kernel-media；host.call 薄代理）──────────────────────────────

export function componentsStatus(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("runtimes", "componentsStatus", {});
}

export function componentsStart(kernel: KernelClient, request: JsonObject): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("runtimes", "componentsStart", { request });
}

export function componentsStop(
  kernel: KernelClient,
  component: "llama" | "sdcpp" | "whisper"
): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("runtimes", "componentsStop", { request: { component } });
}

export function llamaStatus(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("runtimes", "llamaStatus", {});
}

export function sdStatus(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("runtimes", "sdStatus", {});
}

// ── DSH 原生 llm（@deepseek-ai/dsh-llm 的 @Remote 方法；零参）────────────────────

export function llmListProviders(kernel: KernelClient): Promise<JsonValue> {
  return kernel.rpc<JsonValue>("llm", "listProviders", {});
}
