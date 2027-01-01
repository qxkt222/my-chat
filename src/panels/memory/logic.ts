// panels/memory/logic.ts — 记忆面板纯函数层（无 React / 无内核依赖；单测直接钉行为）。
// 负责：wire 响应宽容归一、错误码归类与降级判定、表单解析（标签/权重/检索参数）、记忆图谱构建与布局。
// 图谱数据层只读复用 src/lib/memory-graph.ts（extractGraph / RelationGraph，不改）。

import { extractGraph } from "@/lib/memory-graph";
import type { GraphEdge, GraphNode, RelationGraph } from "@/lib/memory-graph";
import type {
  DegradeKind,
  MemoryErrorInfo,
  MemoryItem,
  MemoryListResult,
  MemoryReembedResult,
  MemorySaveInput,
  MemorySaveResult,
  MemorySearchHit,
  MemorySearchOptions,
  MemorySearchResult,
  TagCount,
} from "./types";

export const MIN_SEARCH_TOP_K = 1;
export const MAX_SEARCH_TOP_K = 100;
export const MAX_GRAPH_NODES = 30;
export const GRAPH_WIDTH = 640;
export const GRAPH_HEIGHT = 420;

// ── 基础类型守卫 ─────────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nonNegInt(value: unknown): number {
  const n = num(value, 0);
  return n > 0 ? Math.trunc(n) : 0;
}

function normalizeWeight(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** 标签数组归一：仅字符串、trim、去空、按首次出现去重（与 kernel-memory normalizeTags 同口径）。 */
export function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim();
    if (tag === "" || out.includes(tag)) continue;
    out.push(tag);
  }
  return out;
}

// ── wire 响应归一 ────────────────────────────────────────────────────────────

export function normalizeMemory(raw: unknown): MemoryItem | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]).trim();
  if (id === "") return null;
  return {
    id,
    content: str(raw["content"]),
    tags: normalizeTags(raw["tags"]),
    enabled: raw["enabled"] === true,
    weight: normalizeWeight(raw["weight"]),
    createdAt: str(raw["createdAt"]),
    updatedAt: str(raw["updatedAt"]),
    hasEmbedding: raw["hasEmbedding"] === true,
  };
}

export function normalizeMemoryList(raw: unknown): MemoryListResult {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["memories"]) ? r["memories"] : [];
  const memories: MemoryItem[] = [];
  for (const item of list) {
    const memory = normalizeMemory(item);
    if (memory !== null) memories.push(memory);
  }
  const totalRaw = r["total"];
  return {
    memories,
    total:
      typeof totalRaw === "number" && Number.isFinite(totalRaw) && totalRaw >= memories.length
        ? Math.trunc(totalRaw)
        : memories.length,
  };
}

export function normalizeMemorySave(raw: unknown): MemorySaveResult {
  const r = isRecord(raw) ? raw : {};
  return { memory: normalizeMemory(r["memory"]), created: r["created"] === true };
}

export function normalizeMemoryDelete(raw: unknown): boolean {
  return isRecord(raw) && raw["deleted"] === true;
}

export function normalizeSearchHit(raw: unknown): MemorySearchHit | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]).trim();
  const content = str(raw["content"]);
  if (id === "" && content === "") return null;
  return {
    id,
    content,
    tags: normalizeTags(raw["tags"]),
    weight: normalizeWeight(raw["weight"]),
    updatedAt: str(raw["updatedAt"]),
    similarity: num(raw["similarity"], 0),
    score: num(raw["score"], 0),
  };
}

export function normalizeMemorySearch(raw: unknown, fallbackQuery = ""): MemorySearchResult {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["results"]) ? r["results"] : [];
  const results: MemorySearchHit[] = [];
  for (const item of list) {
    const hit = normalizeSearchHit(item);
    if (hit !== null) results.push(hit);
  }
  const totalRaw = r["total"];
  return {
    query: str(r["query"], fallbackQuery),
    results,
    total:
      typeof totalRaw === "number" && Number.isFinite(totalRaw) && totalRaw >= results.length
        ? Math.trunc(totalRaw)
        : results.length,
  };
}

export function normalizeTagCounts(raw: unknown): TagCount[] {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r["tags"]) ? r["tags"] : [];
  const out: TagCount[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const tag = str(item["tag"]).trim();
    if (tag === "") continue;
    out.push({ tag, count: nonNegInt(item["count"]) });
  }
  return out;
}

export function normalizeReembed(raw: unknown): MemoryReembedResult {
  const r = isRecord(raw) ? raw : {};
  return {
    total: nonNegInt(r["total"]),
    updated: nonNegInt(r["updated"]),
    skipped: nonNegInt(r["skipped"]),
  };
}

// ── 错误与降级 ──────────────────────────────────────────────────────────────

/** 把内核/RPC 错误归一为 `{code, message}`（KernelRpcError 带 code；传输层错误也带 code）。 */
export function toErrorInfo(err: unknown): MemoryErrorInfo {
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

const STORE_CODES: ReadonlySet<string> = new Set([
  "memory/store-unavailable",
  "memory/store-corrupt",
]);

/** 判断错误是否属于「记忆存储域不可用」。 */
export function isStoreError(code: string, message: string): boolean {
  if (STORE_CODES.has(code)) return true;
  if (
    code.startsWith("memory/") &&
    /store[-_ ]?unavailable|storage is unavailable|domain did not open/i.test(message)
  ) {
    return true;
  }
  return false;
}

/** 判断错误是否属于「数据由更新版本写入」（schema too new）。 */
export function isSchemaTooNewError(code: string, message: string): boolean {
  if (/SCHEMA_TOO_NEW|schema[-_]too[-_]new/i.test(code)) return true;
  return /schema/i.test(message) && /too new|newer version|unsupported version/i.test(message);
}

/** 把错误归类为面板级降级（kernel / store / schemaTooNew），普通业务错误返回 null。 */
export function classifyDegrade(code: string, message: string): DegradeKind {
  if (KERNEL_DEGRADE_CODES.has(code)) return "kernel";
  if (isStoreError(code, message)) return "store";
  if (isSchemaTooNewError(code, message)) return "schemaTooNew";
  return null;
}

// ── 表单解析 ────────────────────────────────────────────────────────────────

/** 逗号分隔标签输入 → 去重标签数组（英文 `,` 与中文 `，` 都认）。 */
export function parseTagsInput(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[,，]/)) {
    const tag = raw.trim();
    if (tag !== "" && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** 权重输入 → 正数（>0 的有限数）；非法返回 null（内核把非正/非法归一为 1.0）。 */
export function parseWeightInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/** 检索 topK 输入 → 整数 1..100；非法返回 null（内核 clamp 1..100）。 */
export function parseSearchTopK(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < MIN_SEARCH_TOP_K || n > MAX_SEARCH_TOP_K) return null;
  return n;
}

export type SaveInputBuild =
  { ok: true; input: MemorySaveInput } | { ok: false; error: "content" | "weight" };

/** 表单字段 → `memory/save` 的入参（wire `memory` 键）；校验内容非空与权重为正数。 */
export function buildSaveInput(fields: {
  id?: string;
  content: string;
  tagsText: string;
  weightText: string;
  enabled: boolean;
  createdAt?: string;
}): SaveInputBuild {
  const content = fields.content.trim();
  if (content === "") return { ok: false, error: "content" };
  const weight = parseWeightInput(fields.weightText);
  if (weight === null) return { ok: false, error: "weight" };
  const input: MemorySaveInput = {
    content,
    tags: parseTagsInput(fields.tagsText),
    enabled: fields.enabled,
    weight,
  };
  if (fields.id !== undefined && fields.id !== "") input.id = fields.id;
  if (fields.createdAt !== undefined && fields.createdAt !== "") input.createdAt = fields.createdAt;
  return { ok: true, input };
}

/** 启用/停用开关：保留原内容/标签/权重/创建时间，只翻转 enabled（memory/save 为整条 upsert）。 */
export function buildToggleInput(item: MemoryItem): MemorySaveInput {
  return {
    id: item.id,
    content: item.content,
    tags: [...item.tags],
    enabled: !item.enabled,
    weight: item.weight,
    createdAt: item.createdAt,
  };
}

/** 检索 options 归一（topK 缺省不发送；tags 空数组不发送）。 */
export function buildSearchOptions(params: {
  topK?: number;
  tags: string[];
  includeDisabled: boolean;
}): MemorySearchOptions {
  const out: MemorySearchOptions = { includeDisabled: params.includeDisabled };
  if (params.topK !== undefined) out.topK = params.topK;
  if (params.tags.length > 0) out.tags = [...params.tags];
  return out;
}

// ── 列表过滤 ────────────────────────────────────────────────────────────────

/** 记忆列表过滤：标签（携带即命中）+ 文本（内容/标签子串，忽略大小写）。 */
export function filterMemories(
  memories: readonly MemoryItem[],
  query: string,
  activeTag: string | null
): MemoryItem[] {
  const q = query.trim().toLowerCase();
  return memories.filter((m) => {
    if (activeTag !== null && !m.tags.includes(activeTag)) return false;
    if (q === "") return true;
    if (m.content.toLowerCase().includes(q)) return true;
    return m.tags.some((tag) => tag.toLowerCase().includes(q));
  });
}

/** 统计：启用/停用条数与标签数。 */
export function summarizeMemories(
  memories: readonly MemoryItem[],
  total: number,
  tagCount: number
): {
  total: number;
  enabled: number;
  disabled: number;
  tags: number;
} {
  const enabled = memories.filter((m) => m.enabled).length;
  const totalSafe = Math.max(total, memories.length);
  return { total: totalSafe, enabled, disabled: totalSafe - enabled, tags: tagCount };
}

// ── 记忆图谱（只读复用 lib/memory-graph.extractGraph）────────────────────────

/** 从记忆列表构建关系图：每条记忆正文作为消息文本，标签作为共现文本（重复 ≥2 次成为话题节点）。 */
export function buildMemoryGraph(
  memories: readonly MemoryItem[],
  maxNodes = MAX_GRAPH_NODES
): RelationGraph {
  const messages = memories.map((m) => ({ id: m.id, role: "user", content: m.content }));
  const loreText = memories.flatMap((m) => m.tags).join("\n");
  return extractGraph(messages, loreText, maxNodes);
}

export interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
}

export interface PositionedEdge {
  edge: GraphEdge;
  from: PositionedNode;
  to: PositionedNode;
}

export interface GraphLayout {
  positions: PositionedNode[];
  links: PositionedEdge[];
}

/** 环形布局（确定性；单节点居中）；边只保留两端都在节点表中的。 */
export function layoutGraph(
  graph: RelationGraph,
  width = GRAPH_WIDTH,
  height = GRAPH_HEIGHT
): GraphLayout {
  const n = graph.nodes.length;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.36;
  const positions: PositionedNode[] = graph.nodes.map((node, i) => {
    if (n <= 1) return { node, x: cx, y: cy };
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return {
      node,
      x: Math.round((cx + radius * Math.cos(angle)) * 100) / 100,
      y: Math.round((cy + radius * Math.sin(angle)) * 100) / 100,
    };
  });
  const byId = new Map<string, PositionedNode>();
  for (const pos of positions) byId.set(pos.node.id, pos);
  const links: PositionedEdge[] = [];
  for (const edge of graph.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from !== undefined && to !== undefined) links.push({ edge, from, to });
  }
  return { positions, links };
}

/** 节点半径：按提及次数（weight）增大，钳制在 10..20。 */
export function nodeRadius(weight: number): number {
  const w = Number.isFinite(weight) ? weight : 1;
  return Math.min(20, Math.max(10, 8 + w * 2));
}

// ── 格式化 ──────────────────────────────────────────────────────────────────

/** 得分/相似度格式化（三位小数）。 */
export function formatScore(score: number): string {
  return Number.isFinite(score) ? score.toFixed(3) : "0.000";
}

/** 权重格式化（整数原样；小数一位）。 */
export function formatWeight(weight: number): string {
  if (!Number.isFinite(weight)) return "1";
  return Number.isInteger(weight) ? String(weight) : weight.toFixed(1);
}

/** ISO 时间 → `YYYY-MM-DD HH:mm`（解析失败原样返回，空串返回空串）。 */
export function formatTime(iso: string): string {
  if (iso === "") return "";
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(iso);
  if (m === null) return iso;
  return `${m[1] ?? ""} ${m[2] ?? ""}`;
}
