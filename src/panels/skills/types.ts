// panels/skills/types.ts — 技能面板领域类型（W8-F）。
// 形状对照 docs/kernel-namespaces.md §skillStore（W5-C kernel-skills）与 DSH 原生 skills/list。

/** `skillStore/list`（无 legacy）与 `skillStore/get`（含 legacy）返回的技能视图。 */
export interface SkillView {
  id: string;
  name: string;
  slug: string;
  description: string;
  systemPrompt: string;
  model: string;
  temperature: number | null;
  category: string;
  tags: string[];
  tools: string[];
  memoryTags: string[];
  liteEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  dshSkillFile: string;
  /** 迁移保留的旧版本原始记录（仅 `get` 返回；`list` 无此字段）。 */
  legacy: Record<string, unknown> | null;
  /** 旧版本 JSON 字符串字段解析失败时的原文（若有）。 */
  toolsRaw: string | null;
  memoryTagsRaw: string | null;
  tagsRaw: string | null;
}

/** `skillStore/toolAllowlist` 的一条映射：旧引用 → DSH 工具名。 */
export interface SkillAllowEntry {
  ref: string;
  kind: string;
  tool: string;
}

/** `skillStore/toolAllowlist {id}` 返回。 */
export interface SkillAllowlist {
  skillId: string;
  tools: string[];
  allow: string[];
  mapped: SkillAllowEntry[];
  unmapped: string[];
}

/** `skillStore/projectionStatus` 的条目。 */
export interface ProjectionEntry {
  id: string;
  slug: string;
  file: string;
  exists: boolean;
  bytes: number;
}

/** `skillStore/projectionStatus {}` 返回。 */
export interface ProjectionStatus {
  skillsRoot: string;
  available: boolean;
  manifest: string[];
  entries: ProjectionEntry[];
  lastError: string | null;
}

/** DSH 原生 `skills/list` 的只读目录条目。 */
export interface NativeSkill {
  name: string;
  description: string;
  whenToUse: string | null;
  modelInvocable: boolean;
  path: string | null;
}

/** DSH 原生目录读取结果：不可用时携带原因（无会话 / RPC 失败），面板据此降级。 */
export interface NativeCatalog {
  status: "ready" | "unavailable";
  skills: NativeSkill[];
  reasonCode: "none" | "no-session" | "error";
  reason: string;
}

/** `skillStore/save` 的投影回执（投影失败不回滚域写入）。 */
export interface SaveProjectionResult {
  ok: boolean;
  written: boolean;
  removedPrevious: boolean;
  error: string | null;
}

/** `skillStore/save` 返回。 */
export interface SaveSkillResult {
  skill: SkillView;
  created: boolean;
  projection: SaveProjectionResult;
}

/** 归一后的错误信息（code 为空串表示无结构化错误码）。 */
export interface PanelErrorInfo {
  code: string;
  message: string;
}

/** 技能编辑器草稿（全部为受控文本字段；temperature 保留原始输入文本以做校验）。 */
export interface SkillDraft {
  id: string | null;
  name: string;
  description: string;
  systemPrompt: string;
  model: string;
  temperature: string;
  category: string;
  tagsText: string;
  toolsText: string;
  memoryTagsText: string;
  liteEnabled: boolean;
}

/** 编辑器字段错误（值为 i18n key；空对象表示无错误）。 */
export interface SkillDraftErrors {
  name?: string;
  temperature?: string;
}

/** 旧字段适配展示条目（key 为原始旧字段名，value 为可读文本）。 */
export interface LegacyEntry {
  key: string;
  value: string;
}

/** 面板提示条。 */
export interface SkillNotice {
  kind: "ok" | "error" | "info";
  text: string;
}
