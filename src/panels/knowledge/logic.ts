// panels/knowledge/logic.ts — 知识库面板纯函数层（无 React / 无内核依赖；单测直接钉行为）。
// 负责：wire 响应宽容归一、错误码归类与降级判定、文件类型判定、分块/检索参数校验、选项构造、格式化。

import type {
  BuildContextResult,
  ChunkMeta,
  ConversationSummary,
  DegradeKind,
  DeleteBaseResult,
  DeleteDocumentResult,
  DocumentContent,
  DocumentSummary,
  EmbedConfig,
  IndexOptions,
  IndexResult,
  KnowledgeBase,
  KnowledgeErrorInfo,
  KnowledgeStats,
  ReembedResult,
  SearchHit,
  SearchMode,
  SearchOptions,
} from "./types";

export const DEFAULT_CHUNK_SIZE = 500;
export const DEFAULT_OVERLAP = 50;
/** 与 kernel-knowledge `chunk.ts` 的 MAX_CHUNK_SIZE 一致（clamp 上界）。 */
export const MAX_CHUNK_SIZE = 20_000;
export const MIN_TOP_K = 1;
export const MAX_TOP_K = 50;

/** 纯文本文件扩展名（host.fs.readText 可直接读取后索引）。 */
export const TEXT_EXTENSIONS: readonly string[] = [
  "md",
  "markdown",
  "txt",
  "text",
  "csv",
  "json",
  "log",
  "yaml",
  "yml",
  "xml",
  "html",
  "htm",
];

/** 走宿主 `host.docs.extractDocumentText(path)`（Rust `extract_document_text`：pdf/docx 解析；其余由宿主判定 unsupported）。 */
export const DOC_EXTRACTION_EXTENSIONS: readonly string[] = ["pdf", "docx", "doc", "rtf", "odt"];

/** 走宿主 `host.docs.ocrImage(path)`（Rust `ocr_image`：本地 tesseract chi_sim；需 tesseract 组件）。 */
export const IMAGE_OCR_EXTENSIONS: readonly string[] = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "bmp",
  "tif",
  "tiff",
];

/** 需要宿主 docs 能力（extractDocumentText / ocrImage）的扩展名（导入对话框过滤器用）。 */
export const HOST_EXTRACTION_EXTENSIONS: readonly string[] = [
  ...DOC_EXTRACTION_EXTENSIONS,
  ...IMAGE_OCR_EXTENSIONS,
];

/** 导入路由：text（host.fs.readText 直读）/ doc（extractDocumentText）/ image（ocrImage）/ unsupported。 */
export type FileKind = "text" | "doc" | "image" | "unsupported";

// ── 基础类型守卫 ─────────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegInt(value: unknown): number {
  const n = num(value, 0);
  return n > 0 ? Math.trunc(n) : 0;
}

function isSearchMode(value: unknown): value is SearchMode {
  return value === "hybrid" || value === "keyword" || value === "vector";
}

function isEmbeddingProvider(value: unknown): value is "keyword" | "openai" {
  return value === "keyword" || value === "openai";
}

// ── wire 响应归一 ────────────────────────────────────────────────────────────

export function normalizeBase(raw: unknown): KnowledgeBase | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]).trim();
  if (id === "") return null;
  const meta = isRecord(raw["meta"]) ? raw["meta"] : {};
  return {
    id,
    name: str(raw["name"]).trim() || id,
    description: str(raw["description"]),
    createdAt: str(raw["createdAt"]),
    verified: meta["verified"] === true,
  };
}

export function normalizeBases(raw: unknown): KnowledgeBase[] {
  if (!Array.isArray(raw)) return [];
  const out: KnowledgeBase[] = [];
  for (const item of raw) {
    const base = normalizeBase(item);
    if (base !== null) out.push(base);
  }
  return out;
}

export function normalizeDocument(raw: unknown): DocumentSummary | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]).trim();
  const filename = str(raw["filename"]).trim();
  if (id === "" && filename === "") return null;
  return {
    id: id || filename,
    kbId: str(raw["kbId"]),
    filename: filename || id,
    bytes: nonNegInt(raw["bytes"]),
    contentChars: nonNegInt(raw["contentChars"]),
    chunkCount: nonNegInt(raw["chunkCount"]),
    embeddedChunks: nonNegInt(raw["embeddedChunks"]),
    source: str(raw["source"], "disk"),
    legacyFileId: strOrNull(raw["legacyFileId"]),
  };
}

export function normalizeDocuments(raw: unknown): DocumentSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: DocumentSummary[] = [];
  for (const item of raw) {
    const doc = normalizeDocument(item);
    if (doc !== null) out.push(doc);
  }
  return out;
}

export function normalizeDocumentContent(raw: unknown): DocumentContent | null {
  if (!isRecord(raw)) return null;
  const content = raw["content"];
  if (typeof content !== "string") return null;
  return {
    id: str(raw["id"]),
    kbId: str(raw["kbId"]),
    filename: str(raw["filename"]),
    content,
  };
}

export function normalizeChunk(raw: unknown): ChunkMeta | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]).trim();
  const content = str(raw["content"]);
  if (id === "" && content === "") return null;
  return {
    id: id || str(raw["fileId"]),
    kbId: str(raw["kbId"]),
    fileId: str(raw["fileId"]),
    chunkIndex: nonNegInt(raw["chunkIndex"]),
    content,
    hasEmbedding: raw["hasEmbedding"] === true,
    embeddingDim: numOrNull(raw["embeddingDim"]),
    embeddingProvider: strOrNull(raw["embeddingProvider"]),
  };
}

export function normalizeChunks(raw: unknown): ChunkMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: ChunkMeta[] = [];
  for (const item of raw) {
    const chunk = normalizeChunk(item);
    if (chunk !== null) out.push(chunk);
  }
  return out;
}

export function normalizeSearchHit(raw: unknown): SearchHit | null {
  if (!isRecord(raw)) return null;
  const content = str(raw["content"]);
  const chunkId = str(raw["chunk_id"]).trim();
  if (content === "" && chunkId === "") return null;
  return {
    chunk_id: chunkId,
    content,
    score: num(raw["score"], 0),
    score_kind: str(raw["score_kind"], "rrf"),
    kb_name: str(raw["kb_name"]),
    kb_id: str(raw["kb_id"]),
    file_name: str(raw["file_name"]),
  };
}

export function normalizeSearchHits(raw: unknown): SearchHit[] {
  if (!Array.isArray(raw)) return [];
  const out: SearchHit[] = [];
  for (const item of raw) {
    const hit = normalizeSearchHit(item);
    if (hit !== null) out.push(hit);
  }
  return out;
}

export function normalizeBuildContext(raw: unknown): BuildContextResult {
  if (!isRecord(raw)) return { text: "", bytes: 0, truncated: false, sources: [] };
  const text = str(raw["text"]);
  return {
    text,
    bytes: raw["bytes"] === undefined ? utf8Bytes(text) : nonNegInt(raw["bytes"]),
    truncated: raw["truncated"] === true,
    sources: normalizeSearchHits(raw["sources"]),
  };
}

/** UTF-8 字节数（不回退 TextEncoder 的环境用；浏览器与 Node 均有）。 */
export function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).byteLength;
  return text.length;
}

export function normalizeStats(raw: unknown): KnowledgeStats {
  const r = isRecord(raw) ? raw : {};
  const byProvider: Record<string, number> = {};
  const rawBy = isRecord(r["chunksByProvider"]) ? r["chunksByProvider"] : {};
  for (const [provider, count] of Object.entries(rawBy)) {
    const n = num(count, NaN);
    if (Number.isFinite(n)) byProvider[provider] = Math.max(0, Math.trunc(n));
  }
  return {
    bases: nonNegInt(r["bases"]),
    documents: nonNegInt(r["documents"]),
    chunks: nonNegInt(r["chunks"]),
    embeddedChunks: nonNegInt(r["embeddedChunks"]),
    chunksByProvider: byProvider,
  };
}

export function normalizeIndexResult(raw: unknown, kbId: string, fileId: string): IndexResult {
  const r = isRecord(raw) ? raw : {};
  const chunkIds = Array.isArray(r["chunkIds"]) ? r["chunkIds"] : [];
  return {
    kbId: str(r["kbId"]) || kbId,
    fileId: str(r["fileId"]) || fileId,
    docId: str(r["docId"]),
    chunkCount: r["chunkCount"] === undefined ? chunkIds.length : nonNegInt(r["chunkCount"]),
    provider: str(r["provider"], "keyword"),
    dim: nonNegInt(r["dim"]),
  };
}

export function normalizeDeleteBase(raw: unknown, fallbackKbId: string): DeleteBaseResult {
  const r = isRecord(raw) ? raw : {};
  return {
    kbId: str(r["kbId"]) || fallbackKbId,
    deletedBase: r["deletedBase"] === true,
    deletedDocuments: nonNegInt(r["deletedDocuments"]),
    deletedChunks: nonNegInt(r["deletedChunks"]),
  };
}

export function normalizeDeleteDocument(raw: unknown, fallbackDocId: string): DeleteDocumentResult {
  const r = isRecord(raw) ? raw : {};
  return {
    docId: str(r["docId"]) || fallbackDocId,
    deletedDocument: r["deletedDocument"] === true,
    deletedChunks: nonNegInt(r["deletedChunks"]),
  };
}

export function normalizeReembed(raw: unknown): ReembedResult {
  const r = isRecord(raw) ? raw : {};
  return { updated: nonNegInt(r["updated"]), skipped: nonNegInt(r["skipped"]) };
}

export function normalizeKbIds(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw["kbIds"])
      ? raw["kbIds"]
      : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (id !== "" && !out.includes(id)) out.push(id);
  }
  return out;
}

export function normalizeConversation(raw: unknown): ConversationSummary | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]).trim() || str(raw["sessionId"]).trim();
  if (id === "") return null;
  return { id, title: str(raw["title"]).trim() || str(raw["name"]).trim() };
}

export function normalizeConversations(raw: unknown): ConversationSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: ConversationSummary[] = [];
  for (const item of raw) {
    const conv = normalizeConversation(item);
    if (conv !== null) out.push(conv);
  }
  return out;
}

// ── 错误与降级 ──────────────────────────────────────────────────────────────

/** 把内核/RPC 错误归一为 `{code, message}`（KernelRpcError 带 code；传输层错误也带 code）。 */
export function toErrorInfo(err: unknown): KnowledgeErrorInfo {
  if (isRecord(err)) {
    const code = str(err["code"]);
    const message = str(err["message"]);
    return { code, message: message !== "" ? message : code };
  }
  if (err instanceof Error) return { code: "", message: err.message };
  return { code: "", message: err === undefined ? "" : String(err) };
}

export function describeError(err: unknown): string {
  const info = toErrorInfo(err);
  if (info.code !== "" && info.message !== "" && info.message !== info.code)
    return `${info.code}: ${info.message}`;
  return info.code !== "" ? info.code : info.message;
}

const KERNEL_DEGRADE_CODES: ReadonlySet<string> = new Set([
  "kernel/starting",
  "kernel/not-ready",
  "kernel/restarting",
  "kernel/unavailable",
  "kernel/transport",
  "kernel/timeout",
  "kernel/mux-closed",
  "kernel/http-error",
  "gateway/unavailable",
]);

const CREDENTIAL_CODES: ReadonlySet<string> = new Set([
  "MISSING_CREDENTIAL",
  "INVALID_CREDENTIAL",
  "NO_CREDENTIAL_STORE",
]);

/** 判断错误是否属于「嵌入凭据未配置」（含 knowledge/embed-failed 的凭据类消息）。 */
export function isCredentialError(code: string, message: string): boolean {
  if (CREDENTIAL_CODES.has(code)) return true;
  if (code === "knowledge/embed-failed" || code === "knowledge/internal") {
    return /credential|not configured|unauthorized|api key|401/i.test(message);
  }
  return false;
}

/** 判断错误是否属于「数据由更新版本写入」（schema too new）。 */
export function isSchemaTooNewError(code: string, message: string): boolean {
  if (/SCHEMA_TOO_NEW|schema[-_]too[-_]new/i.test(code)) return true;
  return /schema/i.test(message) && /too new|newer version|unsupported version/i.test(message);
}

/** 把错误归类为面板级降级（kernel / credential / schemaTooNew），普通业务错误返回 null。 */
export function classifyDegrade(code: string, message: string): DegradeKind {
  if (KERNEL_DEGRADE_CODES.has(code)) return "kernel";
  if (isCredentialError(code, message)) return "credential";
  if (isSchemaTooNewError(code, message)) return "schemaTooNew";
  return null;
}

// ── 文件类型与导入 ───────────────────────────────────────────────────────────

/** 路径的最后一段文件名（`/` 与 `\` 都认；空路径返回空串）。 */
export function fileNameFromPath(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (trimmed === "") return "";
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
}

/** 小写扩展名（不含点）；无扩展名返回空串。 */
export function fileExtension(path: string): string {
  const name = fileNameFromPath(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

/** 判定扩展名的导入路径：text（host.fs 读文本）/ doc（host.docs.extractDocumentText）/ image（host.docs.ocrImage）/ unsupported。 */
export function classifyExtension(ext: string): FileKind {
  const lower = ext.trim().toLowerCase().replace(/^\./, "");
  if (TEXT_EXTENSIONS.includes(lower)) return "text";
  if (DOC_EXTRACTION_EXTENSIONS.includes(lower)) return "doc";
  if (IMAGE_OCR_EXTENSIONS.includes(lower)) return "image";
  return "unsupported";
}

export function classifyFilePath(path: string): FileKind {
  return classifyExtension(fileExtension(path));
}

export type HostDocsErrorKind = "unsupported" | "denied" | "unavailable" | "other";

export interface HostDocsErrorInfo {
  code: string;
  kind: HostDocsErrorKind;
  message: string;
}

/**
 * 归类 `host.docs.extractDocumentText` / `ocrImage` 的错误（src/host/index.ts `normalizeHostError` 语义）：
 * - `host/unsupported`：Rust 侧「暂不支持的文件类型」（如 .doc/.rtf/.odt）→ 友好降级提示；
 * - `host/denied`：读侧准入拒绝（未经 openFile 授权 / 越权路径）→ 授权提示；
 * - `host/unavailable`（tesseract 未装、解析失败、文件过大、OCR 空结果…）/ `host/not-tauri` → 提取失败提示；
 * - 其余 → other（同样按提取失败提示，保留 code: message）。
 */
export function classifyHostDocsError(err: unknown): HostDocsErrorInfo {
  const info = toErrorInfo(err);
  let kind: HostDocsErrorKind = "other";
  if (info.code === "host/unsupported") kind = "unsupported";
  else if (info.code === "host/denied") kind = "denied";
  else if (info.code === "host/unavailable" || info.code === "host/not-tauri") kind = "unavailable";
  return { code: info.code, kind, message: info.message };
}

/** 支持导入的文本扩展名提示串（如 `.csv, .htm, …`）。 */
export function supportedTextList(): string {
  return TEXT_EXTENSIONS.map((ext) => `.${ext}`).join(" / ");
}

/** 导入对话框的扩展名过滤（纯文本；无点号）。 */
export function textExtensionFilters(): string[] {
  return [...TEXT_EXTENSIONS];
}

// ── 参数校验与选项构造 ───────────────────────────────────────────────────────

export type ChunkValidation =
  { ok: true; chunkSize: number; overlap: number } | { ok: false; reason: "chunkSize" | "overlap" };

function parseIntStrict(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

/** 校验分块参数：chunkSize ∈ [1, 20000]，overlap ∈ [0, chunkSize - 1]（与内核 clamp 口径一致）。 */
export function validateChunkOptions(chunkSizeRaw: string, overlapRaw: string): ChunkValidation {
  const chunkSize = parseIntStrict(chunkSizeRaw);
  if (chunkSize === null || chunkSize < 1 || chunkSize > MAX_CHUNK_SIZE)
    return { ok: false, reason: "chunkSize" };
  const overlap = parseIntStrict(overlapRaw);
  if (overlap === null || overlap < 0 || overlap >= chunkSize)
    return { ok: false, reason: "overlap" };
  return { ok: true, chunkSize, overlap };
}

/** 校验 Top K：整数 1..50；非法返回 null。 */
export function parseTopK(raw: string): number | null {
  const n = parseIntStrict(raw);
  if (n === null || n < MIN_TOP_K || n > MAX_TOP_K) return null;
  return n;
}

/** 把 OpenAI 兼容嵌入输入框归一为 embed 配置（全空 → undefined）。 */
export function buildEmbedConfig(input: {
  baseURL: string;
  model: string;
  credentialRef?: string;
}): EmbedConfig | undefined {
  const out: EmbedConfig = {};
  const baseURL = input.baseURL.trim();
  const model = input.model.trim();
  const credentialRef = (input.credentialRef ?? "").trim();
  if (baseURL !== "") out.baseURL = baseURL;
  if (model !== "") out.model = model;
  if (credentialRef !== "") out.credentialRef = credentialRef;
  return Object.keys(out).length === 0 ? undefined : out;
}

/** 构造 `knowledge/indexDocument` 的 options（始终带 chunkSize/overlap/provider；openai 才带 embed）。 */
export function buildIndexOptions(
  chunkSize: number,
  overlap: number,
  provider: "keyword" | "openai",
  embed?: EmbedConfig
): IndexOptions {
  const out: IndexOptions = { chunkSize, overlap, provider };
  if (provider === "openai" && embed !== undefined) out.embed = embed;
  return out;
}

export interface SearchParams {
  kbIds: string[];
  mode: SearchMode;
  topK: number;
  provider: "keyword" | "openai";
  embed?: EmbedConfig;
}

/** 构造 `knowledge/search` / `buildContext` 的 options（空 kbIds 不发送 = 全部库）。 */
export function buildSearchOptions(params: SearchParams): SearchOptions {
  const out: SearchOptions = { mode: params.mode, topK: params.topK, provider: params.provider };
  if (params.kbIds.length > 0) out.kbIds = [...params.kbIds];
  if (params.provider === "openai" && params.embed !== undefined) out.embed = params.embed;
  return out;
}

export function normalizeMode(value: unknown): SearchMode {
  return isSearchMode(value) ? value : "hybrid";
}

export function normalizeProvider(value: unknown): "keyword" | "openai" {
  return isEmbeddingProvider(value) ? value : "keyword";
}

// ── 格式化 ──────────────────────────────────────────────────────────────────

/** 分数格式化（0..1，三位小数）。 */
export function formatScore(score: number): string {
  return Number.isFinite(score) ? score.toFixed(3) : "0.000";
}

/** 字节数格式化（B / KB / MB）。 */
export function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n < 1024) return `${Math.trunc(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/** ISO 时间 → `YYYY-MM-DD HH:mm`（解析失败原样返回，空串返回空串）。 */
export function formatTime(iso: string): string {
  if (iso === "") return "";
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(iso);
  if (m === null) return iso;
  return `${m[1] ?? ""} ${m[2] ?? ""}`;
}

/** 文档来源 → i18n key 后缀（disk / sled / both；未知回退 disk）。 */
export function sourceKey(source: string): "disk" | "sled" | "both" {
  return source === "sled" || source === "both" ? source : "disk";
}

/** 评分类型文案 key 后缀（bm25 / cosine / rrf；未知原样以字符串显示）。 */
export function scoreKindKey(kind: string): "bm25" | "cosine" | "rrf" | null {
  return kind === "bm25" || kind === "cosine" || kind === "rrf" ? kind : null;
}

/** 切换一个 id 在集合中的选中状态（返回新数组，保持原顺序 + 追加）。 */
export function toggleId(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}
