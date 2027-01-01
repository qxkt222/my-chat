// panels/skills/api.ts — `skillStore` ns + DSH 原生 `skills` 只读目录的数据访问层（W8-F）。
// 只做 RPC 调用 + 宽容归一（wire 返回可能是任意 JSON）；错误都归一成 {code,message}。
// 端点名与 wire 参数名对照 docs/kernel-namespaces.md §skillStore（W5-C）：
//   list [] · get ['id'] · save ['skill'] · delete ['id'] · regenerate [] · toolAllowlist ['id'] · projectionStatus []
// DSH 原生：session/list ['_request'] → skills/list ['request']（request = {sessionId}；见 dsh-api-session-controller typert）。

import type { JsonObject, KernelClient } from "@/kernel/types";
import type {
  NativeCatalog,
  NativeSkill,
  PanelErrorInfo,
  ProjectionEntry,
  ProjectionStatus,
  SaveProjectionResult,
  SaveSkillResult,
  SkillAllowEntry,
  SkillAllowlist,
  SkillView,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function bool(value: unknown): boolean {
  return value === true;
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/** 把未知 JSON 归一为技能视图（缺字段用空值；绝不因坏数据抛错）。 */
export function normalizeSkillView(raw: unknown): SkillView | null {
  if (!isRecord(raw)) return null;
  const id = str(raw["id"]);
  if (id === "") return null;
  const legacyRaw = raw["legacy"];
  return {
    id,
    name: str(raw["name"]),
    slug: str(raw["slug"]),
    description: str(raw["description"]),
    systemPrompt: str(raw["systemPrompt"]),
    model: str(raw["model"]),
    temperature: numOrNull(raw["temperature"]),
    category: str(raw["category"]),
    tags: strArray(raw["tags"]),
    tools: strArray(raw["tools"]),
    memoryTags: strArray(raw["memoryTags"]),
    liteEnabled: bool(raw["liteEnabled"]),
    createdAt: str(raw["createdAt"]),
    updatedAt: str(raw["updatedAt"]),
    dshSkillFile: str(raw["dshSkillFile"]),
    legacy: isRecord(legacyRaw) ? legacyRaw : null,
    toolsRaw: strOrNull(raw["toolsRaw"]),
    memoryTagsRaw: strOrNull(raw["memoryTagsRaw"]),
    tagsRaw: strOrNull(raw["tagsRaw"]),
  };
}

function normalizeAllowEntry(raw: unknown): SkillAllowEntry | null {
  if (!isRecord(raw)) return null;
  return {
    ref: str(raw["ref"]),
    kind: str(raw["kind"]),
    tool: str(raw["tool"]),
  };
}

export function normalizeAllowlist(raw: unknown): SkillAllowlist {
  const r = isRecord(raw) ? raw : {};
  const mapped: SkillAllowEntry[] = [];
  for (const item of Array.isArray(r["mapped"]) ? r["mapped"] : []) {
    const entry = normalizeAllowEntry(item);
    if (entry !== null) mapped.push(entry);
  }
  return {
    skillId: str(r["skillId"]),
    tools: strArray(r["tools"]),
    allow: strArray(r["allow"]),
    mapped,
    unmapped: strArray(r["unmapped"]),
  };
}

export function normalizeProjectionStatus(raw: unknown): ProjectionStatus {
  const r = isRecord(raw) ? raw : {};
  const entries: ProjectionEntry[] = [];
  for (const item of Array.isArray(r["entries"]) ? r["entries"] : []) {
    if (!isRecord(item)) continue;
    entries.push({
      id: str(item["id"]),
      slug: str(item["slug"]),
      file: str(item["file"]),
      exists: bool(item["exists"]),
      bytes: numOrNull(item["bytes"]) ?? 0,
    });
  }
  return {
    skillsRoot: str(r["skillsRoot"]),
    available: bool(r["available"]),
    manifest: strArray(r["manifest"]),
    entries,
    lastError: strOrNull(r["lastError"]),
  };
}

function normalizeSaveProjection(raw: unknown): SaveProjectionResult {
  const r = isRecord(raw) ? raw : {};
  return {
    ok: bool(r["ok"]),
    written: bool(r["written"]),
    removedPrevious: bool(r["removedPrevious"]),
    error: strOrNull(r["error"]),
  };
}

/** 把内核/RPC 错误归一为 {code,message}（保留错误码，供 UI 映射）。 */
export function describeRpcError(err: unknown): PanelErrorInfo {
  if (isRecord(err)) {
    const code = strOrNull(err["code"]) ?? "";
    const message = strOrNull(err["message"]) ?? "";
    if (code !== "" || message !== "") return { code, message };
  }
  if (err instanceof Error) {
    const maybeCode = (err as { code?: unknown }).code;
    return { code: typeof maybeCode === "string" ? maybeCode : "", message: err.message };
  }
  return { code: "", message: String(err) };
}

// ── skillStore ns ─────────────────────────────────────────────────────────

export async function listSkills(kernel: KernelClient): Promise<SkillView[]> {
  const raw = await kernel.rpc<unknown>("skillStore", "list", {});
  const r = isRecord(raw) ? raw : {};
  const out: SkillView[] = [];
  for (const item of Array.isArray(r["skills"]) ? r["skills"] : []) {
    const view = normalizeSkillView(item);
    if (view !== null) out.push(view);
  }
  return out;
}

export async function getSkill(kernel: KernelClient, id: string): Promise<SkillView | null> {
  const raw = await kernel.rpc<unknown>("skillStore", "get", { id });
  const r = isRecord(raw) ? raw : {};
  return normalizeSkillView(r["skill"]);
}

export async function saveSkill(kernel: KernelClient, skill: JsonObject): Promise<SaveSkillResult> {
  const raw = await kernel.rpc<unknown>("skillStore", "save", { skill });
  const r = isRecord(raw) ? raw : {};
  const view = normalizeSkillView(r["skill"]);
  if (view === null) {
    throw Object.assign(new Error("skillStore/save returned no skill view"), {
      code: "skillStore/invalid-response",
    });
  }
  return {
    skill: view,
    created: bool(r["created"]),
    projection: normalizeSaveProjection(r["projection"]),
  };
}

export async function deleteSkill(
  kernel: KernelClient,
  id: string
): Promise<{ deleted: boolean; projectionRemoved: boolean }> {
  const raw = await kernel.rpc<unknown>("skillStore", "delete", { id });
  const r = isRecord(raw) ? raw : {};
  return { deleted: bool(r["deleted"]), projectionRemoved: bool(r["projectionRemoved"]) };
}

export interface RegenerateResult {
  written: number;
  unchanged: number;
  removed: string[];
  total: number;
}

export async function regenerateSkills(kernel: KernelClient): Promise<RegenerateResult> {
  const raw = await kernel.rpc<unknown>("skillStore", "regenerate", {});
  const r = isRecord(raw) ? raw : {};
  return {
    written: numOrNull(r["written"]) ?? 0,
    unchanged: numOrNull(r["unchanged"]) ?? 0,
    removed: strArray(r["removed"]),
    total: numOrNull(r["total"]) ?? 0,
  };
}

export async function toolAllowlist(kernel: KernelClient, id: string): Promise<SkillAllowlist> {
  return normalizeAllowlist(await kernel.rpc<unknown>("skillStore", "toolAllowlist", { id }));
}

export async function projectionStatus(kernel: KernelClient): Promise<ProjectionStatus> {
  return normalizeProjectionStatus(await kernel.rpc<unknown>("skillStore", "projectionStatus", {}));
}

// ── DSH 原生 skills 只读目录 ────────────────────────────────────────────────

interface SessionRef {
  sessionId: string;
  blank: boolean;
}

/** `session/list {_request:{}}` 返回 `{items:[{sessionId,...}]}`（兼容裸数组与 `id`）。 */
export function normalizeSessionRefs(raw: unknown): SessionRef[] {
  const r = isRecord(raw) ? raw : null;
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : r !== null && Array.isArray(r["items"])
      ? r["items"]
      : [];
  const out: SessionRef[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const sessionId = strOrNull(item["sessionId"]) ?? strOrNull(item["id"]);
    if (sessionId === null || sessionId === "") continue;
    out.push({ sessionId, blank: item["blank"] === true });
  }
  return out;
}

/** 归一原生 `skills/list` 返回：`{skills:[{name,description,whenToUse?,modelInvocable,path?}]}`。 */
export function normalizeNativeSkills(raw: unknown): NativeSkill[] {
  const r = isRecord(raw) ? raw : {};
  const out: NativeSkill[] = [];
  for (const item of Array.isArray(r["skills"]) ? r["skills"] : []) {
    if (!isRecord(item)) continue;
    const name = str(item["name"]);
    if (name === "") continue;
    out.push({
      name,
      description: str(item["description"]),
      whenToUse: strOrNull(item["whenToUse"]),
      modelInvocable: bool(item["modelInvocable"]),
      path: strOrNull(item["path"]),
    });
  }
  return out;
}

/**
 * 读取 DSH 原生 `skills` 只读目录：取一个现有会话（优先非空白会话）→ `skills/list {request:{sessionId}}`。
 * 任何一步不可用都返回 `status:"unavailable"`（不抛），由面板优雅降级为仅显示 skillStore。
 */
export async function listNativeSkills(kernel: KernelClient): Promise<NativeCatalog> {
  let refs: SessionRef[];
  try {
    const raw = await kernel.rpc<unknown>("session", "list", { _request: {} });
    refs = normalizeSessionRefs(raw);
  } catch (err) {
    const info = describeRpcError(err);
    return {
      status: "unavailable",
      skills: [],
      reasonCode: "error",
      reason: info.code !== "" ? `${info.code}: ${info.message}` : info.message,
    };
  }
  const chosen = refs.find((ref) => !ref.blank) ?? refs[0];
  if (chosen === undefined) {
    return { status: "unavailable", skills: [], reasonCode: "no-session", reason: "" };
  }
  try {
    const raw = await kernel.rpc<unknown>("skills", "list", {
      request: { sessionId: chosen.sessionId },
    });
    return {
      status: "ready",
      skills: normalizeNativeSkills(raw),
      reasonCode: "none",
      reason: "",
    };
  } catch (err) {
    const info = describeRpcError(err);
    return {
      status: "unavailable",
      skills: [],
      reasonCode: "error",
      reason: info.code !== "" ? `${info.code}: ${info.message}` : info.message,
    };
  }
}
