// panels/knowledge/types.ts — 知识库面板的 DTO 与面板内状态类型（W8-E）。
// 形状对齐 @mychat/kernel-knowledge Remote 契约（docs/kernel-namespaces.md §knowledge）：
// 归一化在 logic.ts 完成（wire 返回按任意 JSON 宽容解析），组件只消费这里的强类型。

/** 归一化的错误信息（带 DSH 风格 code）。 */
export interface KnowledgeErrorInfo {
  code: string;
  message: string;
}

/** 降级类别：kernel（内核未就绪）/ credential（嵌入凭据缺失）/ schemaTooNew（数据由更新版本写入）。 */
export type DegradeKind = "kernel" | "credential" | "schemaTooNew" | null;

/** `knowledge/listBases` 记录（KnowledgeBaseRecord 的面板视图）。 */
export interface KnowledgeBase {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  verified: boolean;
}

/** `knowledge/listDocuments` 摘要（不含 content；含 chunkCount/embeddedChunks/contentChars）。 */
export interface DocumentSummary {
  id: string;
  kbId: string;
  filename: string;
  bytes: number;
  contentChars: number;
  chunkCount: number;
  embeddedChunks: number;
  source: string;
  /** 旧迁移文档的 legacyFileId（分块 fileId 可能等于它而非 filename）。 */
  legacyFileId: string | null;
}

/** `knowledge/getDocument` 的原文（重建索引用）。 */
export interface DocumentContent {
  id: string;
  kbId: string;
  filename: string;
  content: string;
}

/** `knowledge/listChunks` 元数据（不含 embedding 字节）。 */
export interface ChunkMeta {
  id: string;
  kbId: string;
  fileId: string;
  chunkIndex: number;
  content: string;
  hasEmbedding: boolean;
  embeddingDim: number | null;
  embeddingProvider: string | null;
}

/** 检索模式：hybrid（默认，BM25 + 向量 RRF）/ keyword（= bm25）/ vector（余弦）。 */
export type SearchMode = "hybrid" | "keyword" | "vector";

/** 打分类型（wire 原样；`rrf` 为混合模式）。 */
export type ScoreKind = "bm25" | "cosine" | "rrf" | (string & {});

/** `knowledge/search` 命中（SearchResult）。 */
export interface SearchHit {
  chunk_id: string;
  content: string;
  score: number;
  score_kind: ScoreKind;
  kb_name: string;
  kb_id: string;
  file_name: string;
}

/** OpenAI 兼容嵌入端点配置（`embed`）。 */
export interface EmbedConfig {
  baseURL?: string;
  model?: string;
  credentialRef?: string;
}

/** `knowledge/search` / `buildContext` 的 options。 */
export interface SearchOptions {
  kbIds?: string[];
  mode?: SearchMode;
  topK?: number;
  provider?: "keyword" | "openai";
  embed?: EmbedConfig;
}

/** `knowledge/buildContext` 返回（≤8192 UTF-8 字节）。 */
export interface BuildContextResult {
  text: string;
  bytes: number;
  truncated: boolean;
  sources: SearchHit[];
}

/** `knowledge/stats` 返回。 */
export interface KnowledgeStats {
  bases: number;
  documents: number;
  chunks: number;
  embeddedChunks: number;
  chunksByProvider: Record<string, number>;
}

/** `knowledge/indexDocument` 的 options（分块与嵌入）。 */
export interface IndexOptions {
  chunkSize?: number;
  overlap?: number;
  provider?: "keyword" | "openai";
  embed?: EmbedConfig;
}

/** `knowledge/indexDocument` 返回。 */
export interface IndexResult {
  kbId: string;
  fileId: string;
  docId: string;
  chunkCount: number;
  provider: string;
  dim: number;
}

/** `knowledge/deleteBase` 返回。 */
export interface DeleteBaseResult {
  kbId: string;
  deletedBase: boolean;
  deletedDocuments: number;
  deletedChunks: number;
}

/** `knowledge/deleteDocument` 返回。 */
export interface DeleteDocumentResult {
  docId: string;
  deletedDocument: boolean;
  deletedChunks: number;
}

/** `knowledge/reembedKeyword` 返回。 */
export interface ReembedResult {
  updated: number;
  skipped: number;
}

/** `chat/listConversations` 归一后的会话摘要（挂载 tab 用）。 */
export interface ConversationSummary {
  id: string;
  title: string;
}

/** 面板内提示条（成功/信息/错误）。 */
export type Notice = { kind: "ok" | "error" | "info"; text: string } | null;
