// panels/memory/types.ts — 记忆面板的 DTO 与面板内状态类型（W8-E）。
// 形状对齐 @mychat/kernel-memory Remote 契约（docs/kernel-namespaces.md §memory）：
// 归一化在 logic.ts 完成（wire 返回按任意 JSON 宽容解析），组件只消费这里的强类型。

/** 归一化的错误信息（带 DSH 风格 code）。 */
export interface MemoryErrorInfo {
  code: string;
  message: string;
}

/** 降级类别：kernel（内核未就绪）/ store（mychat_memory 存储域不可用）/ schemaTooNew（数据由更新版本写入）。 */
export type DegradeKind = "kernel" | "store" | "schemaTooNew" | null;

/** `memory/list` 的 MemoryView（永不带 embedding blob；hasEmbedding 表示已有 256 维 keyword 向量）。 */
export interface MemoryItem {
  id: string;
  content: string;
  tags: string[];
  enabled: boolean;
  weight: number;
  createdAt: string;
  updatedAt: string;
  hasEmbedding: boolean;
}

/** `memory/list` 返回。 */
export interface MemoryListResult {
  memories: MemoryItem[];
  total: number;
}

/** `memory/save` 的入参（wire `memory` 键；id 缺省 = 新建）。 */
export interface MemorySaveInput {
  id?: string;
  content: string;
  tags?: string[];
  enabled?: boolean;
  weight?: number;
  createdAt?: string;
}

/** `memory/save` 返回。 */
export interface MemorySaveResult {
  memory: MemoryItem | null;
  created: boolean;
}

/** `memory/search` 命中（ScoredMemory）。 */
export interface MemorySearchHit {
  id: string;
  content: string;
  tags: string[];
  weight: number;
  updatedAt: string;
  similarity: number;
  score: number;
}

/** `memory/search` 的 options（wire `options` 键）。 */
export interface MemorySearchOptions {
  topK?: number;
  tags?: string[];
  includeDisabled?: boolean;
}

/** `memory/search` 返回。 */
export interface MemorySearchResult {
  query: string;
  results: MemorySearchHit[];
  total: number;
}

/** `memory/tags` 的标签计数。 */
export interface TagCount {
  tag: string;
  count: number;
}

/** `memory/reembed` 返回。 */
export interface MemoryReembedResult {
  total: number;
  updated: number;
  skipped: number;
}

/** 面板内提示条（成功/信息/错误）。 */
export type Notice = { kind: "ok" | "error" | "info"; text: string } | null;
