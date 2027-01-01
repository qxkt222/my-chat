// panels/skills/logic.ts — 技能面板纯函数（W8-F）：搜索过滤 / SKILL.md 渲染 / 旧字段适配 / 草稿校验 / 错误码映射。
// 不依赖 React / DOM；SKILL.md 渲染与内核 kernel-skills `renderSkillMarkdown` 逐字段对齐（预览即投影内容）。

import type { JsonObject } from "@/kernel/types";
import type { SkillsT } from "./i18n";
import type { LegacyEntry, PanelErrorInfo, SkillDraft, SkillDraftErrors, SkillView } from "./types";

/** 内核连接态是否可用：degraded（慢但可用）仍允许调用，connecting/down 不可用。 */
export function isKernelUsable(state: string): boolean {
  return state === "ready" || state === "degraded";
}

/** 技能列表搜索：名称 / 描述 / slug / 分类 / 标签 / 记忆标签，大小写不敏感。 */
export function filterSkills(skills: readonly SkillView[], query: string): SkillView[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...skills];
  return skills.filter((skill) => {
    const haystack = [
      skill.name,
      skill.description,
      skill.slug,
      skill.category,
      ...skill.tags,
      ...skill.memoryTags,
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * 渲染 SKILL.md 预览（与内核投影字节语义一致）：
 * frontmatter `name` = slug、`description` = 描述（空则名称再空则 slug）的 JSON 字符串、
 * `whenToUse` = category（非空才有）、`metadata.mychat` = {legacyId,tags,liteEnabled,tools,memoryTags}；
 * 正文 = systemPrompt；文件以换行结尾。
 */
export function renderSkillMarkdown(skill: SkillView): string {
  const description =
    skill.description !== "" ? skill.description : skill.name !== "" ? skill.name : skill.slug;
  const lines: string[] = [
    "---",
    `name: ${skill.slug}`,
    `description: ${JSON.stringify(description)}`,
  ];
  if (skill.category !== "") lines.push(`whenToUse: ${JSON.stringify(skill.category)}`);
  lines.push("metadata:");
  lines.push(
    `  mychat: ${JSON.stringify({
      legacyId: skill.id,
      tags: skill.tags,
      liteEnabled: skill.liteEnabled,
      tools: skill.tools,
      memoryTags: skill.memoryTags,
    })}`
  );
  lines.push("---", "", skill.systemPrompt, "");
  return lines.join("\n");
}

/** 旧字段适配展示的固定键顺序（metadata 旧版本原始字段）。 */
export const LEGACY_FIELD_KEYS = [
  "model",
  "temperature",
  "tools_json",
  "memory_tags",
  "lite_enabled",
] as const;

function legacyValueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "null";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 旧字段适配展示：从 `skill.legacy`（迁移保留的旧版本原始记录）中提取 model / temperature /
 * tools_json / memory_tags / lite_enabled。`legacy` 为空或不含这些键时返回空数组（面板隐藏该区块）。
 */
export function legacyEntries(skill: SkillView): LegacyEntry[] {
  const legacy = skill.legacy;
  if (legacy === null) return [];
  const out: LegacyEntry[] = [];
  for (const key of LEGACY_FIELD_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(legacy, key)) continue;
    out.push({ key, value: legacyValueText(legacy[key]) });
  }
  return out;
}

/** 逗号/换行分隔列表 → 去空白、去空项、按出现顺序去重。 */
export function splitList(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(/[,，\n\r]+/)) {
    const item = part.trim();
    if (item === "" || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** 每行一项 → 去空白、去空行（保持顺序，不去重：工具引用按用户所写保留）。 */
export function splitLines(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const item = line.trim();
    if (item !== "") out.push(item);
  }
  return out;
}

export function emptyDraft(): SkillDraft {
  return {
    id: null,
    name: "",
    description: "",
    systemPrompt: "",
    model: "",
    temperature: "",
    category: "",
    tagsText: "",
    toolsText: "",
    memoryTagsText: "",
    liteEnabled: false,
  };
}

/** 从技能视图生成编辑草稿。 */
export function draftFromSkill(skill: SkillView): SkillDraft {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    systemPrompt: skill.systemPrompt,
    model: skill.model,
    temperature: skill.temperature === null ? "" : String(skill.temperature),
    category: skill.category,
    tagsText: skill.tags.join(", "),
    toolsText: skill.tools.join("\n"),
    memoryTagsText: skill.memoryTags.join(", "),
    liteEnabled: skill.liteEnabled,
  };
}

export type TemperatureParse = { ok: true; value: number | null } | { ok: false };

/** 温度文本：留空 → null；否则必须是 0–2 的有限数字。 */
export function parseTemperature(text: string): TemperatureParse {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 2) return { ok: false };
  return { ok: true, value };
}

/** 草稿校验：返回字段 → i18n key（空对象 = 通过）。 */
export function validateDraft(draft: SkillDraft): SkillDraftErrors {
  const errors: SkillDraftErrors = {};
  if (draft.name.trim() === "") errors.name = "panel.skills.editor.errName";
  if (!parseTemperature(draft.temperature).ok) {
    errors.temperature = "panel.skills.editor.errTemperature";
  }
  return errors;
}

/** 草稿 → `skillStore/save {skill}` 的 wire 载荷（字段名 = kernel-skills 新版字段名）。 */
export function draftToSavePayload(draft: SkillDraft): JsonObject {
  const parsed = parseTemperature(draft.temperature);
  if (parsed.ok === false) throw new RangeError("temperature out of range");
  const out: JsonObject = {
    name: draft.name.trim(),
    description: draft.description.trim(),
    systemPrompt: draft.systemPrompt,
    model: draft.model.trim(),
    temperature: parsed.value,
    category: draft.category.trim(),
    tags: splitList(draft.tagsText),
    tools: splitLines(draft.toolsText),
    memoryTags: splitList(draft.memoryTagsText),
    liteEnabled: draft.liteEnabled,
  };
  if (draft.id !== null) out.id = draft.id;
  return out;
}

/** 以已保存视图为底稿构造 save 载荷（如切换 liteEnabled 时保留全部字段）。 */
export function skillPayloadFromView(
  skill: SkillView,
  patch?: { liteEnabled?: boolean }
): JsonObject {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    systemPrompt: skill.systemPrompt,
    model: skill.model,
    temperature: skill.temperature,
    category: skill.category,
    tags: [...skill.tags],
    tools: [...skill.tools],
    memoryTags: [...skill.memoryTags],
    liteEnabled: patch?.liteEnabled ?? skill.liteEnabled,
  };
}

/** 错误码 → 文案 key（未知码落 generic）。 */
export function errorMessageKey(code: string): string {
  const c = code.trim().toLowerCase();
  if (isSchemaTooNew(code)) return "panel.skills.err.schemaTooNew";
  switch (c) {
    case "skillstore/invalid-argument":
      return "panel.skills.err.invalidArgument";
    case "skillstore/not-found":
      return "panel.skills.err.notFound";
    case "skillstore/skills-home-unavailable":
      return "panel.skills.err.skillsHomeUnavailable";
    case "skillstore/store-unavailable":
      return "panel.skills.err.storeUnavailable";
    case "kernel/not-ready":
    case "kernel/starting":
    case "kernel/timeout":
    case "kernel/transport":
    case "kernel/http-error":
    case "kernel/unauthorized":
    case "kernel/forbidden":
    case "kernel/aborted":
    case "kernel/mux-closed":
      return "panel.skills.err.kernelUnavailable";
    default:
      return "panel.skills.err.generic";
  }
}

/** 是否通用的「操作失败：{message}」类文案（需要展示原始消息）。 */
export function isGenericErrorKey(key: string): boolean {
  return (
    key === "panel.skills.err.generic" ||
    key === "panel.skills.err.kernelUnavailable" ||
    key === "panel.skills.err.invalidArgument"
  );
}

/** 错误码是否表示「数据由更新版本写入」→ 只读降级。 */
export function isSchemaTooNew(code: string): boolean {
  const normalized = code
    .trim()
    .toLowerCase()
    .replace(/[-/\s]/g, "_");
  return normalized.includes("schema_too_new") || normalized === "schema_too_new";
}

/** 把结构化错误归一为可展示文本（保留错误码语义）。 */
export function describeSkillError(t: SkillsT, info: PanelErrorInfo): string {
  const key = errorMessageKey(info.code);
  const message = info.message !== "" ? info.message : info.code;
  return t(key, { message });
}

/** 工具引用类型 → 文案 key。 */
export function toolKindLabelKey(kind: string): string {
  switch (kind) {
    case "mcp":
      return "panel.skills.tools.kind.mcp";
    case "mcp-dsh":
      return "panel.skills.tools.kind.mcp-dsh";
    case "plugin":
      return "panel.skills.tools.kind.plugin";
    default:
      return "panel.skills.tools.kind.other";
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** ISO 时间 → 本地 `YYYY-MM-DD HH:mm`（空串/非法值原样返回）。 */
export function formatIsoTime(iso: string): string {
  if (iso.trim() === "") return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 调用预览：`/slug` 调用行。 */
export function invocationCommand(slug: string): string {
  return `/${slug}`;
}
