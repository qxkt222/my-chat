// panels/memory/api.ts — `memory` ns 的数据访问层（W8-E）。
// 只经 PanelProps.kernel（rpc）；不 fetch / 不 invoke / 不 localStorage（FREEZE FC-02）。
//
// wire 实参契约（docs/kernel-namespaces.md §memory；对照 kernel-memory/src/index.ts 形参）：
//   list [] · get {id} · save {memory} · create {content,tags} · delete {id}
//   search {query,options} · tags [] · reembed []   （RPC 返回永不带 embedding blob）

import type { JsonObject, KernelClient } from "@/kernel/types";
import * as logic from "./logic";
import type {
  MemoryListResult,
  MemoryReembedResult,
  MemorySaveInput,
  MemorySaveResult,
  MemorySearchOptions,
  MemorySearchResult,
  TagCount,
} from "./types";

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢掉 undefined 字段；这些 DTO 只含 JSON 值）。 */
export function toWireValue(input: object): JsonObject {
  return JSON.parse(JSON.stringify(input)) as JsonObject;
}

export async function list(kernel: KernelClient): Promise<MemoryListResult> {
  return logic.normalizeMemoryList(await kernel.rpc<unknown>("memory", "list", {}));
}

export async function save(
  kernel: KernelClient,
  memory: MemorySaveInput
): Promise<MemorySaveResult> {
  return logic.normalizeMemorySave(
    await kernel.rpc<unknown>("memory", "save", { memory: toWireValue(memory) })
  );
}

export async function remove(kernel: KernelClient, id: string): Promise<boolean> {
  return logic.normalizeMemoryDelete(await kernel.rpc<unknown>("memory", "delete", { id }));
}

export async function search(
  kernel: KernelClient,
  query: string,
  options: MemorySearchOptions
): Promise<MemorySearchResult> {
  return logic.normalizeMemorySearch(
    await kernel.rpc<unknown>("memory", "search", { query, options: toWireValue(options) }),
    query
  );
}

export async function tags(kernel: KernelClient): Promise<TagCount[]> {
  return logic.normalizeTagCounts(await kernel.rpc<unknown>("memory", "tags", {}));
}

export async function reembed(kernel: KernelClient): Promise<MemoryReembedResult> {
  return logic.normalizeReembed(await kernel.rpc<unknown>("memory", "reembed", {}));
}
