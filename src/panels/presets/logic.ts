// panels/presets/logic.ts — presets 面板的纯函数层（无 React / 无内核依赖；单测直接钉行为）。
// 复用已保留的纯函数库：lib/preset-import、lib/regex-import、lib/regex-format、lib/regex-cache。

import type { PromptPreset } from "@/types";
import { BUILTIN_REGEX_RULES, applyRegexRules, type RegexRule } from "@/lib/regex-format";
import {
  looksLikeRegexSuite,
  parseTavernRegexSuite,
  type RegexImportResult,
} from "@/lib/regex-import";
import { parseTavernPresets } from "@/lib/preset-import";
import { compileRegex } from "@/lib/regex-cache";
import type { UsageSessionRow } from "./api";

// ── 通用 ─────────────────────────────────────────────────────────────────────

export function randomId(prefix: string): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c !== undefined && typeof c.randomUUID === "function") return `${prefix}-${c.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── 提示词预设文件 ───────────────────────────────────────────────────────────

/** 与 kernel-presets 一致的文件名白名单：`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$` 且禁路径成分。 */
export function isValidPresetFileName(name: string): boolean {
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/.test(name);
}

/** 由预设名称推导一个合法文件名（新建预设用；不合法字符折叠为 `-`）。 */
export function slugifyPresetName(name: string): string {
  const base = name
    .replace(/\.json$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[-.]+$/, "")
    .slice(0, 80)
    .replace(/[-.]+$/, "");
  // 纯中文/符号名称折叠后为空 → 生成唯一 ASCII 文件名（避免多条预设互相覆盖）。
  const fallback =
    base.length > 0
      ? base
      : `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${fallback}.json`;
}

export interface PresetFields {
  name: string;
  description: string;
  template: string;
  enabled: boolean;
}

function readFields(obj: Record<string, unknown>): PresetFields | null {
  // 名册索引（roster-index.json）或其它结构不是 PromptPreset：回退 JSON 原文编辑。
  if ("groupOrder" in obj || "entryOrder" in obj) return null;
  const hasTemplate = typeof obj["template"] === "string";
  const hasName = typeof obj["name"] === "string";
  if (!hasTemplate && !hasName) return null;
  return {
    name: typeof obj["name"] === "string" ? obj["name"] : "",
    description: typeof obj["description"] === "string" ? obj["description"] : "",
    template: typeof obj["template"] === "string" ? obj["template"] : "",
    enabled: obj["enabled"] === true,
  };
}

/** 解析一份预设文件内容 → 结构化字段；不是 PromptPreset 形状时返回 null。 */
export function presetFieldsFromContent(content: string): PresetFields | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!isRecord(parsed)) return null;
    return readFields(parsed);
  } catch {
    return null;
  }
}

/** 新建一条 PromptPreset 记录。 */
export function createPresetObject(
  fields: PresetFields,
  id: string = randomId("imp")
): PromptPreset {
  return {
    id,
    name: fields.name.trim(),
    description: fields.description.trim(),
    template: fields.template,
    is_preset: false,
    created_at: new Date().toISOString(),
    enabled: fields.enabled,
    group: fields.name.trim() || "未命名预设",
    order: 0,
  };
}

/**
 * 把结构化字段合并回原始 JSON 对象（保留未知字段）并 pretty 序列化。
 * `originalContent` 非法 / 非对象时以 `base` 为底。
 */
export function mergePresetContent(
  originalContent: string | null,
  fields: PresetFields,
  base?: PromptPreset
): string | null {
  let original: Record<string, unknown> = {};
  if (originalContent !== null && originalContent.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(originalContent);
      if (!isRecord(parsed)) return null;
      original = parsed;
    } catch {
      return null;
    }
  } else if (base !== undefined) {
    original = { ...base };
  }
  const merged: Record<string, unknown> = {
    ...original,
    name: fields.name,
    description: fields.description,
    template: fields.template,
    enabled: fields.enabled,
  };
  if (typeof merged["id"] !== "string" || merged["id"] === "") merged["id"] = randomId("imp");
  return JSON.stringify(merged, null, 2);
}

/** 解析一份待导入文本：酒馆预设 / 正则套件 / 不可识别。 */
export type ImportInterpretation =
  { kind: "presets"; presets: PromptPreset[] } | { kind: "regex" } | { kind: "invalid" };

export function interpretImport(raw: string): ImportInterpretation {
  const text = raw.trim();
  if (text === "") return { kind: "invalid" };
  try {
    JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  if (looksLikeRegexSuite(text)) return { kind: "regex" };
  const presets = parseTavernPresets(text);
  if (presets.length > 0) return { kind: "presets", presets };
  return { kind: "invalid" };
}

// ── 正则规则 ─────────────────────────────────────────────────────────────────

export interface RegexRulesParse {
  rules: RegexRule[];
  error: string | null;
}

function normalizeRule(raw: unknown): RegexRule | null {
  if (!isRecord(raw)) return null;
  const pattern = typeof raw["pattern"] === "string" ? raw["pattern"] : "";
  if (pattern === "") return null;
  const placementRaw = raw["placement"];
  let placement: number[] | undefined;
  if (Array.isArray(placementRaw)) {
    const nums = placementRaw.filter(
      (x): x is number => typeof x === "number" && (x === 1 || x === 2)
    );
    placement = nums.length > 0 ? [...new Set(nums)].sort((a, b) => a - b) : undefined;
  }
  const rule: RegexRule = {
    id: typeof raw["id"] === "string" && raw["id"] !== "" ? raw["id"] : randomId("rule"),
    name: typeof raw["name"] === "string" ? raw["name"] : "",
    pattern,
    replacement: typeof raw["replacement"] === "string" ? raw["replacement"] : "",
    enabled: raw["enabled"] === true,
  };
  if (typeof raw["flags"] === "string") rule.flags = raw["flags"];
  if (placement !== undefined) rule.placement = placement;
  if (typeof raw["minDepth"] === "number" || raw["minDepth"] === null) {
    rule.minDepth = raw["minDepth"] as number | null;
  }
  if (typeof raw["maxDepth"] === "number" || raw["maxDepth"] === null) {
    rule.maxDepth = raw["maxDepth"] as number | null;
  }
  return rule;
}

/** 解析 `regex_rules` 设置的 JSON 文本；空串 → 空规则；坏 JSON → `{rules: [], error}`。 */
export function parseRegexRulesDetailed(value: string | null | undefined): RegexRulesParse {
  if (value === null || value === undefined || value.trim() === "") {
    return { rules: [], error: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (err) {
    return { rules: [], error: err instanceof Error ? err.message : String(err) };
  }
  if (!Array.isArray(parsed)) return { rules: [], error: "not an array" };
  const rules: RegexRule[] = [];
  for (const item of parsed) {
    const rule = normalizeRule(item);
    if (rule !== null) rules.push(rule);
  }
  return { rules, error: null };
}

export function serializeRegexRules(rules: RegexRule[]): string {
  return JSON.stringify(rules);
}

/** 合法 flags 过滤；总是含 `g`（渲染期「全部替换」是既定语义）。 */
export function effectiveFlags(flags: string | undefined): string {
  const filtered = (flags ?? "").replace(/[^gimsuy]/g, "");
  const rest = filtered.replace(/g/g, "");
  return `g${[...new Set(rest)].join("")}`;
}

export interface RegexDraft {
  id?: string;
  name: string;
  pattern: string;
  flags: string;
  replacement: string;
  enabled: boolean;
  display: boolean;
  prompt: boolean;
}

export interface RegexDraftValidation {
  pattern: "required" | "invalid" | null;
}

export function validateRegexDraft(
  draft: Pick<RegexDraft, "pattern" | "flags">
): RegexDraftValidation {
  if (draft.pattern.trim() === "") return { pattern: "required" };
  if (compileRegex(draft.pattern, effectiveFlags(draft.flags)) === null) {
    return { pattern: "invalid" };
  }
  return { pattern: null };
}

/** 由草稿（+ 可选原规则，保留 minDepth/maxDepth 等未知扩展字段）构造 RegexRule。 */
export function ruleFromDraft(draft: RegexDraft, existing?: RegexRule): RegexRule {
  const placement: number[] = [];
  if (draft.display) placement.push(1);
  if (draft.prompt) placement.push(2);
  if (placement.length === 0) placement.push(1);
  const base: RegexRule = existing ?? {
    id: draft.id ?? randomId("rule"),
    name: "",
    pattern: "",
    replacement: "",
    enabled: true,
  };
  return {
    ...base,
    id: existing?.id ?? draft.id ?? randomId("rule"),
    name: draft.name.trim() || "regex",
    pattern: draft.pattern,
    replacement: draft.replacement,
    enabled: draft.enabled,
    flags: effectiveFlags(draft.flags),
    placement,
  };
}

export function draftFromRule(rule: RegexRule): RegexDraft {
  const placement = rule.placement;
  const display = placement === undefined ? true : placement.includes(1);
  const prompt = placement !== undefined && placement.includes(2);
  return {
    id: rule.id,
    name: rule.name,
    pattern: rule.pattern,
    flags: rule.flags ?? "g",
    replacement: rule.replacement,
    enabled: rule.enabled,
    display,
    prompt,
  };
}

export function placementOf(rule: Pick<RegexRule, "placement">): {
  display: boolean;
  prompt: boolean;
} {
  const p = rule.placement;
  return {
    display: p === undefined ? true : p.includes(1),
    prompt: p !== undefined && p.includes(2),
  };
}

export function isBuiltinRule(rule: Pick<RegexRule, "id">): boolean {
  return BUILTIN_REGEX_RULES.some((b) => b.id === rule.id);
}

export function toggleRule(rules: RegexRule[], id: string): RegexRule[] {
  return rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
}

export function removeRule(rules: RegexRule[], id: string): RegexRule[] {
  return rules.filter((r) => r.id !== id);
}

/** 按 id 合并（同 id 后者覆盖，新 id 追加）。 */
export function mergeRules(existing: RegexRule[], incoming: RegexRule[]): RegexRule[] {
  const out = [...existing];
  for (const rule of incoming) {
    const idx = out.findIndex((r) => r.id === rule.id);
    if (idx >= 0) out[idx] = rule;
    else out.push(rule);
  }
  return out;
}

export function mergeBuiltinRules(rules: RegexRule[]): { rules: RegexRule[]; added: number } {
  const have = new Set(rules.map((r) => r.id));
  const missing = BUILTIN_REGEX_RULES.filter((b) => !have.has(b.id)).map((b) => ({ ...b }));
  return { rules: [...rules, ...missing], added: missing.length };
}

export function interpretRegexSuite(raw: string): RegexImportResult | null {
  const text = raw.trim();
  if (text === "" || !looksLikeRegexSuite(text)) return null;
  return parseTavernRegexSuite(text);
}

export function previewRegex(text: string, rules: RegexRule[]): string {
  return applyRegexRules(text, rules);
}

// ── 用量格式化 ───────────────────────────────────────────────────────────────

export function formatTokenCount(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  const clamped = Math.min(1, Math.max(0, rate));
  return `${(clamped * 100).toFixed(1)}%`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatDateTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}`;
}

export function formatIsoDateTime(iso: string): string {
  if (iso === "") return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return formatDateTime(ms);
}

export function shortSessionId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 8)}…`;
}

/** 上下文占用百分比（0..100 整数）；缺任一值返回 null。 */
export function pressurePercent(
  row: Pick<UsageSessionRow, "pressureTokens" | "contextWindow">
): number | null {
  if (row.pressureTokens === null || row.contextWindow === null || row.contextWindow <= 0) {
    return null;
  }
  const pct = (row.pressureTokens / row.contextWindow) * 100;
  if (!Number.isFinite(pct)) return null;
  return Math.min(100, Math.max(0, Math.round(pct)));
}

/** 缓存命中率色调（>0.5 好 / >0.2 中 / 其余警告；null 中性）。 */
export function cacheHitTone(rate: number | null): "success" | "warning" | "danger" | "neutral" {
  if (rate === null || !Number.isFinite(rate)) return "neutral";
  if (rate >= 0.5) return "success";
  if (rate >= 0.2) return "warning";
  return "danger";
}
