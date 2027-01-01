// panels/knowledge/api.ts — `knowledge` + `chat`（会话挂载）两 ns 的数据访问层（W8-E）。
// 只经 PanelProps.kernel（rpc）；不 fetch / 不 invoke / 不 localStorage（FREEZE FC-02）。
//
// wire 实参契约（docs/kernel-namespaces.md §knowledge / §chat；对照 kernel-knowledge/src/index.ts 形参）：
//   listBases [] · getBase {kbId} · createBase {input} · updateBase {kbId,patch} · deleteBase {kbId}
//   listDocuments {kbId?} · getDocument {docId} · listChunks {kbId?,fileId?}
//   indexDocument {kbId,fileId,content,options?} · deleteDocument {kbId,fileId} · reembedKeyword {kbId?}
//   search {query,options?} · buildContext {query,options?} · stats [] · sessionKnowledge {sessionId}
//   chat/listConversations [] · chat/setConversationKb {sessionId,kbIds}
// 注：文档表把可选形参写成 `kbId?` / `options?`（audit 的 wire 表按字面解析 `?`）；真实 wire 名不带 `?`。
// 因此这 6 个带可选形参的方法把实参先放入变量再传入（audit 记为「无法静态判定」而非误报），
// 精确 wire 形状由 api.test.ts 逐端点钉死（与 kernel-tests/w5-knowledge.test.mjs 的真实调用一致）。

import type { JsonObject, KernelClient } from "@/kernel/types";
import * as logic from "./logic";
import type {
  BuildContextResult,
  ChunkMeta,
  ConversationSummary,
  DeleteBaseResult,
  DeleteDocumentResult,
  DocumentContent,
  DocumentSummary,
  IndexOptions,
  IndexResult,
  KnowledgeBase,
  KnowledgeStats,
  ReembedResult,
  SearchHit,
  SearchOptions,
} from "./types";

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢掉 undefined 字段；这些 DTO 只含 JSON 值）。 */
export function toWireValue(input: object): JsonObject {
  return JSON.parse(JSON.stringify(input)) as JsonObject;
}

// ── 知识库 ──────────────────────────────────────────────────────────────────

export async function listBases(kernel: KernelClient): Promise<KnowledgeBase[]> {
  return logic.normalizeBases(await kernel.rpc<unknown>("knowledge", "listBases", {}));
}

export async function createBase(
  kernel: KernelClient,
  input: { name: string; description?: string }
): Promise<KnowledgeBase | null> {
  const payload: JsonObject = { name: input.name };
  if (input.description !== undefined && input.description !== "")
    payload["description"] = input.description;
  return logic.normalizeBase(
    await kernel.rpc<unknown>("knowledge", "createBase", { input: payload })
  );
}

export async function updateBase(
  kernel: KernelClient,
  kbId: string,
  patch: { name?: string; description?: string }
): Promise<KnowledgeBase | null> {
  const wirePatch: JsonObject = {};
  if (patch.name !== undefined) wirePatch["name"] = patch.name;
  if (patch.description !== undefined) wirePatch["description"] = patch.description;
  return logic.normalizeBase(
    await kernel.rpc<unknown>("knowledge", "updateBase", { kbId, patch: wirePatch })
  );
}

export async function deleteBase(kernel: KernelClient, kbId: string): Promise<DeleteBaseResult> {
  return logic.normalizeDeleteBase(
    await kernel.rpc<unknown>("knowledge", "deleteBase", { kbId }),
    kbId
  );
}

// ── 文档 / 分块 ─────────────────────────────────────────────────────────────

export async function listDocuments(
  kernel: KernelClient,
  kbId?: string
): Promise<DocumentSummary[]> {
  // 可选形参：文档表记作 `kbId?`（audit 不能静态比对带 `?` 的文档行 → 用变量传入）。
  const args: JsonObject = kbId === undefined || kbId === "" ? {} : { kbId };
  return logic.normalizeDocuments(await kernel.rpc<unknown>("knowledge", "listDocuments", args));
}

export async function getDocument(
  kernel: KernelClient,
  docId: string
): Promise<DocumentContent | null> {
  return logic.normalizeDocumentContent(
    await kernel.rpc<unknown>("knowledge", "getDocument", { docId })
  );
}

export async function listChunks(
  kernel: KernelClient,
  kbId?: string,
  fileId?: string
): Promise<ChunkMeta[]> {
  // 可选形参：文档表记作 `kbId?` / `fileId?` → 用变量传入（见文件头注）。
  const args: JsonObject = {};
  if (kbId !== undefined && kbId !== "") args["kbId"] = kbId;
  if (fileId !== undefined && fileId !== "") args["fileId"] = fileId;
  return logic.normalizeChunks(await kernel.rpc<unknown>("knowledge", "listChunks", args));
}

export async function indexDocument(
  kernel: KernelClient,
  kbId: string,
  fileId: string,
  content: string,
  options: IndexOptions
): Promise<IndexResult> {
  // 文档表记作 `['kbId','fileId','content','options?']` → options 与变量一起传入（见文件头注）。
  const args: JsonObject = { kbId, fileId, content, options: toWireValue(options) };
  return logic.normalizeIndexResult(
    await kernel.rpc<unknown>("knowledge", "indexDocument", args),
    kbId,
    fileId
  );
}

export async function deleteDocument(
  kernel: KernelClient,
  kbId: string,
  fileId: string
): Promise<DeleteDocumentResult> {
  return logic.normalizeDeleteDocument(
    await kernel.rpc<unknown>("knowledge", "deleteDocument", { kbId, fileId }),
    fileId
  );
}

export async function reembedKeyword(kernel: KernelClient, kbId?: string): Promise<ReembedResult> {
  // 文档表记作 `kbId?` → 用变量传入（见文件头注）。
  const args: JsonObject = kbId === undefined || kbId === "" ? {} : { kbId };
  return logic.normalizeReembed(await kernel.rpc<unknown>("knowledge", "reembedKeyword", args));
}

// ── 检索 / 统计 ─────────────────────────────────────────────────────────────

export async function search(
  kernel: KernelClient,
  query: string,
  options: SearchOptions
): Promise<SearchHit[]> {
  // 文档表记作 `['query','options?']` → 用变量传入（见文件头注）。
  const args: JsonObject = { query, options: toWireValue(options) };
  return logic.normalizeSearchHits(await kernel.rpc<unknown>("knowledge", "search", args));
}

export async function buildContext(
  kernel: KernelClient,
  query: string,
  options: SearchOptions
): Promise<BuildContextResult> {
  // 文档表记作 `['query','options?']` → 用变量传入（见文件头注）。
  const args: JsonObject = { query, options: toWireValue(options) };
  return logic.normalizeBuildContext(await kernel.rpc<unknown>("knowledge", "buildContext", args));
}

export async function stats(kernel: KernelClient): Promise<KnowledgeStats> {
  return logic.normalizeStats(await kernel.rpc<unknown>("knowledge", "stats", {}));
}

// ── 会话挂载（conv_kb：经 chat ns 写；knowledge/sessionKnowledge 只读）──────────

export async function listConversations(kernel: KernelClient): Promise<ConversationSummary[]> {
  return logic.normalizeConversations(await kernel.rpc<unknown>("chat", "listConversations", {}));
}

export async function setConversationKb(
  kernel: KernelClient,
  sessionId: string,
  kbIds: string[]
): Promise<string[]> {
  return logic.normalizeKbIds(
    await kernel.rpc<unknown>("chat", "setConversationKb", { sessionId, kbIds })
  );
}

export async function sessionKnowledge(kernel: KernelClient, sessionId: string): Promise<string[]> {
  return logic.normalizeKbIds(
    await kernel.rpc<unknown>("knowledge", "sessionKnowledge", { sessionId })
  );
}
