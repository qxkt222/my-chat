// panels/notes/api.ts — `notes`（+ `todo/create`）数据访问层（W9-A）。
// 数据面只经 PanelProps.kernel（rpc）；不 fetch / 不 invoke / 不读域文件（FREEZE FC-02）。
//
// wire 实参契约（docs/kernel-namespaces.md §notes / §todo；对照 sidecar/plugins/kernel-notes/src/index.ts 形参）：
//   list {options} · get {id} · create {input} · update {id,patch} · delete {id,permanent}
//   append {noteId,text,options} · search {query,options} · backlinks {id} · export {options} · import {input}
//   revisions {noteId,options} · restore {noteId,revisionId} · aiAction {request}
//   listFolders {} · createFolder {input} · updateFolder {id,patch} · deleteFolder {id,options}
//   dailyNote {date} · getSettings {} · setGlobal {patch} · stats {}
//   todo/create {input}
// 顶层键必须与文档逐字相同（gateway 校验 gateway/arguments-invalid）；api.test.ts 逐端点钉死。

import type { JsonObject, KernelClient } from "@/kernel/types";
import { normalizeAiTodos } from "./logic";
import type {
  AiResult,
  AiRoute,
  ExportResult,
  ImportResult,
  NoteDetail,
  NoteFolder,
  NoteRecord,
  NotesSettings,
  NotesStats,
  RevisionSummary,
  SearchResponse,
  TagCount,
} from "./types";

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢掉 undefined）。 */
export function toWireValue(input: object): JsonObject {
  return JSON.parse(JSON.stringify(input)) as JsonObject;
}

// ── 防御性归一 ──────────────────────────────────────────────────────────────

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : {};
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

function normalizeNoteRecord(raw: unknown): NoteRecord {
  const r = asRec(raw);
  return {
    id: str(r["id"]),
    title: str(r["title"], "未命名笔记"),
    folderId: typeof r["folderId"] === "string" ? r["folderId"] : null,
    tags: strList(r["tags"]),
    pinned: bool(r["pinned"]),
    favorite: bool(r["favorite"]),
    links: strList(r["links"]),
    createdAt: str(r["createdAt"]),
    updatedAt: str(r["updatedAt"]),
    deletedAt: typeof r["deletedAt"] === "string" ? r["deletedAt"] : null,
    excerpt: str(r["excerpt"]),
    size: num(r["size"], str(r["contentMd"]).length),
    contentMd: str(r["contentMd"]),
  };
}

function normalizeNotes(raw: unknown): NoteRecord[] {
  return Array.isArray(raw) ? raw.map(normalizeNoteRecord) : [];
}

function normalizeFolder(raw: unknown): NoteFolder {
  const r = asRec(raw);
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    parentId: typeof r["parentId"] === "string" ? r["parentId"] : null,
    order: num(r["order"]),
    createdAt: str(r["createdAt"]),
    updatedAt: str(r["updatedAt"]),
  };
}

// ── notes CRUD ──────────────────────────────────────────────────────────────

export async function listNotes(
  kernel: KernelClient,
  options: { folderId?: string; tag?: string; includeDeleted?: boolean } = {}
): Promise<NoteRecord[]> {
  const wire = toWireValue(options);
  const raw = await kernel.rpc<unknown>("notes", "list", { options: wire });
  return normalizeNotes(asRec(raw)["notes"]);
}

export async function getNote(kernel: KernelClient, id: string): Promise<NoteDetail | null> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "get", { id }));
  if (raw["note"] === undefined || raw["note"] === null) return null;
  const links = Array.isArray(raw["links"])
    ? raw["links"].map((item) => {
        const l = asRec(item);
        return {
          target: str(l["target"]),
          id: typeof l["id"] === "string" ? l["id"] : null,
          title: typeof l["title"] === "string" ? l["title"] : null,
          missing: bool(l["missing"], l["id"] === null),
        };
      })
    : [];
  const backlinks = Array.isArray(raw["backlinks"])
    ? raw["backlinks"].map((item) => {
        const b = asRec(item);
        return { id: str(b["id"]), title: str(b["title"]), excerpt: str(b["excerpt"]) };
      })
    : [];
  return { note: normalizeNoteRecord(raw["note"]), links, backlinks };
}

export async function createNote(
  kernel: KernelClient,
  input: {
    title?: string;
    contentMd?: string;
    folderId?: string | null;
    tags?: string[];
    pinned?: boolean;
    favorite?: boolean;
  }
): Promise<NoteRecord> {
  const wire = toWireValue(input);
  const raw = asRec(await kernel.rpc<unknown>("notes", "create", { input: wire }));
  return normalizeNoteRecord(raw["note"]);
}

export interface NotePatch {
  title?: string;
  contentMd?: string;
  folderId?: string | null;
  tags?: string[];
  pinned?: boolean;
  favorite?: boolean;
  reason?: "edit" | "ai" | "import" | "restore";
}

export async function updateNote(
  kernel: KernelClient,
  id: string,
  patch: NotePatch
): Promise<{ note: NoteRecord; revisionId: string | null }> {
  const wire = toWireValue(patch);
  const raw = asRec(await kernel.rpc<unknown>("notes", "update", { id, patch: wire }));
  return {
    note: normalizeNoteRecord(raw["note"]),
    revisionId: typeof raw["revisionId"] === "string" ? raw["revisionId"] : null,
  };
}

export async function deleteNote(
  kernel: KernelClient,
  id: string,
  permanent = false
): Promise<{ deleted: boolean; permanent: boolean; alreadyDeleted: boolean }> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "delete", { id, permanent }));
  return {
    deleted: bool(raw["deleted"]),
    permanent: bool(raw["permanent"], permanent),
    alreadyDeleted: bool(raw["alreadyDeleted"]),
  };
}

export async function appendNote(
  kernel: KernelClient,
  noteId: string,
  text: string,
  options: {
    create?: boolean;
    title?: string;
    folderId?: string | null;
    folder?: string;
    reason?: string;
  } = {}
): Promise<{ note: NoteRecord; created: boolean; appended: boolean; revisionId: string | null }> {
  const wireOptions = toWireValue(options);
  const raw = asRec(
    await kernel.rpc<unknown>("notes", "append", { noteId, text, options: wireOptions })
  );
  return {
    note: normalizeNoteRecord(raw["note"]),
    created: bool(raw["created"]),
    appended: bool(raw["appended"]),
    revisionId: typeof raw["revisionId"] === "string" ? raw["revisionId"] : null,
  };
}

// ── 搜索 / 反链 ────────────────────────────────────────────────────────────

export async function searchNotes(
  kernel: KernelClient,
  query: string,
  options: { folderId?: string; tag?: string; limit?: number; includeDeleted?: boolean } = {}
): Promise<SearchResponse> {
  const wire = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("notes", "search", { query, options: wire }));
  const results = Array.isArray(raw["results"])
    ? raw["results"].map((item) => {
        const r = asRec(item);
        return {
          id: str(r["id"]),
          title: str(r["title"], "未命名笔记"),
          folderId: typeof r["folderId"] === "string" ? r["folderId"] : null,
          tags: strList(r["tags"]),
          pinned: bool(r["pinned"]),
          updatedAt: str(r["updatedAt"]),
          score: num(r["score"]),
          snippet: str(r["snippet"]),
        };
      })
    : [];
  return {
    query: str(raw["query"], query),
    results,
    total: num(raw["total"], results.length),
    tookMs: num(raw["tookMs"]),
  };
}

export async function backlinksOf(
  kernel: KernelClient,
  id: string
): Promise<{
  id: string;
  title: string;
  links: unknown[];
  backlinks: { id: string; title: string; excerpt: string }[];
}> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "backlinks", { id }));
  const backlinks = Array.isArray(raw["backlinks"])
    ? raw["backlinks"].map((item) => {
        const b = asRec(item);
        return { id: str(b["id"]), title: str(b["title"]), excerpt: str(b["excerpt"]) };
      })
    : [];
  return {
    id: str(raw["id"], id),
    title: str(raw["title"]),
    links: Array.isArray(raw["links"]) ? raw["links"] : [],
    backlinks,
  };
}

// ── 导入 / 导出 ────────────────────────────────────────────────────────────

export async function exportNotes(
  kernel: KernelClient,
  options: { ids?: string[]; folderId?: string } = {}
): Promise<ExportResult> {
  const wire = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("notes", "export", { options: wire }));
  const files = Array.isArray(raw["files"])
    ? raw["files"].map((item) => {
        const f = asRec(item);
        return { path: str(f["path"]), content: str(f["content"]) };
      })
    : [];
  return { files, count: num(raw["count"], files.length) };
}

export async function importNotes(
  kernel: KernelClient,
  input: {
    files: { path?: string; name?: string; content: string }[];
    folderId?: string | null;
    mode?: "duplicate";
  }
): Promise<ImportResult> {
  const wire = toWireValue(input);
  const raw = asRec(await kernel.rpc<unknown>("notes", "import", { input: wire }));
  const notes = normalizeNotes(raw["notes"]).map(
    ({ contentMd: _contentMd, ...summary }) => summary
  );
  return {
    imported: num(raw["imported"]),
    updated: num(raw["updated"]),
    skipped: num(raw["skipped"]),
    foldersCreated: num(raw["foldersCreated"]),
    notes,
  };
}

// ── 修订 ───────────────────────────────────────────────────────────────────

export async function listRevisions(
  kernel: KernelClient,
  noteId: string,
  options: { limit?: number } = {}
): Promise<{ noteId: string; revisions: RevisionSummary[]; total: number }> {
  const wire = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("notes", "revisions", { noteId, options: wire }));
  const revisions = Array.isArray(raw["revisions"])
    ? raw["revisions"].map((item) => {
        const r = asRec(item);
        return {
          id: str(r["id"]),
          noteId: str(r["noteId"], noteId),
          title: str(r["title"]),
          createdAt: str(r["createdAt"]),
          reason: str(r["reason"], "edit"),
          size: num(r["size"]),
        };
      })
    : [];
  return {
    noteId: str(raw["noteId"], noteId),
    revisions,
    total: num(raw["total"], revisions.length),
  };
}

export async function restoreRevision(
  kernel: KernelClient,
  noteId: string,
  revisionId: string
): Promise<{ note: NoteRecord; revisionId: string; restoredFrom: string }> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "restore", { noteId, revisionId }));
  return {
    note: normalizeNoteRecord(raw["note"]),
    revisionId: str(raw["revisionId"]),
    restoredFrom: str(raw["restoredFrom"], revisionId),
  };
}

// ── AI 动作（辅助模型槽链：notes/aiAction；结果写回走 notes/update）──────────

export interface AiActionRequest {
  action: string;
  noteId?: string;
  contentMd?: string;
  instruction?: string;
  question?: string;
  targetLang?: string;
  apply?: boolean;
}

export async function runAiAction(
  kernel: KernelClient,
  request: AiActionRequest
): Promise<AiResult> {
  const wire = toWireValue(request);
  const raw = asRec(await kernel.rpc<unknown>("notes", "aiAction", { request: wire }));
  const routeRaw = asRec(raw["route"]);
  const route: AiRoute | null =
    typeof routeRaw["provider"] === "string" && typeof routeRaw["model"] === "string"
      ? { provider: routeRaw["provider"], model: routeRaw["model"] }
      : null;
  const todos = normalizeAiTodos(Array.isArray(raw["todos"]) ? raw["todos"] : undefined);
  return {
    action: str(raw["action"], request.action),
    text: str(raw["text"]),
    applied: bool(raw["applied"]),
    route,
    note:
      raw["note"] === undefined || raw["note"] === null ? null : normalizeNoteRecord(raw["note"]),
    revisionId: typeof raw["revisionId"] === "string" ? raw["revisionId"] : null,
    todos,
  };
}

/** 提取待办 → 写入 todo 域（`todo/create {input:{title, dueAt?, notesMd?, tags?}}`）。 */
export async function createTodo(
  kernel: KernelClient,
  input: { title: string; dueAt?: string; notesMd?: string; tags?: string[] }
): Promise<string> {
  const wire = toWireValue(input);
  const raw = asRec(await kernel.rpc<unknown>("todo", "create", { input: wire }));
  return str(asRec(raw["task"])["id"]);
}

// ── 文件夹 ─────────────────────────────────────────────────────────────────

export async function listFolders(kernel: KernelClient): Promise<NoteFolder[]> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "listFolders", {}));
  return Array.isArray(raw["folders"]) ? raw["folders"].map(normalizeFolder) : [];
}

export async function createFolder(
  kernel: KernelClient,
  input: { name: string; parentId?: string | null; order?: number }
): Promise<NoteFolder> {
  const wire = toWireValue(input);
  const raw = asRec(await kernel.rpc<unknown>("notes", "createFolder", { input: wire }));
  return normalizeFolder(raw["folder"]);
}

export async function updateFolder(
  kernel: KernelClient,
  id: string,
  patch: { name?: string; parentId?: string | null; order?: number }
): Promise<NoteFolder> {
  const wire = toWireValue(patch);
  const raw = asRec(await kernel.rpc<unknown>("notes", "updateFolder", { id, patch: wire }));
  return normalizeFolder(raw["folder"]);
}

export async function deleteFolder(
  kernel: KernelClient,
  id: string,
  options: { strategy?: "move" | "delete" } = {}
): Promise<{ deleted: boolean; deletedFolders: number; movedNotes: number; deletedNotes: number }> {
  const wire = toWireValue(options);
  const raw = asRec(await kernel.rpc<unknown>("notes", "deleteFolder", { id, options: wire }));
  return {
    deleted: bool(raw["deleted"]),
    deletedFolders: num(raw["deletedFolders"]),
    movedNotes: num(raw["movedNotes"]),
    deletedNotes: num(raw["deletedNotes"]),
  };
}

// ── 每日笔记 / 设置 / 统计 ──────────────────────────────────────────────────

export async function dailyNote(
  kernel: KernelClient,
  date: string
): Promise<{ note: NoteRecord; created: boolean }> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "dailyNote", { date }));
  return { note: normalizeNoteRecord(raw["note"]), created: bool(raw["created"]) };
}

export async function getSettings(kernel: KernelClient): Promise<NotesSettings> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "getSettings", {}));
  return {
    dailyTemplate: str(raw["dailyTemplate"], "# {{date}}\n\n"),
    autoSaveMs: num(raw["autoSaveMs"], 800),
    welcomeSeeded: bool(raw["welcomeSeeded"]),
  };
}

export async function setGlobal(
  kernel: KernelClient,
  patch: { dailyTemplate?: string; autoSaveMs?: number }
): Promise<NotesSettings> {
  const wire = toWireValue(patch);
  const raw = asRec(await kernel.rpc<unknown>("notes", "setGlobal", { patch: wire }));
  return {
    dailyTemplate: str(raw["dailyTemplate"], "# {{date}}\n\n"),
    autoSaveMs: num(raw["autoSaveMs"], 800),
    welcomeSeeded: bool(raw["welcomeSeeded"]),
  };
}

export async function stats(kernel: KernelClient): Promise<NotesStats> {
  const raw = asRec(await kernel.rpc<unknown>("notes", "stats", {}));
  const tags: TagCount[] = Array.isArray(raw["tags"])
    ? raw["tags"].map((item) => {
        const t = asRec(item);
        return { tag: str(t["tag"]), count: num(t["count"]) };
      })
    : [];
  return {
    notes: num(raw["notes"]),
    deleted: num(raw["deleted"]),
    folders: num(raw["folders"]),
    revisions: num(raw["revisions"]),
    bytes: num(raw["bytes"]),
    tags,
    indexed: bool(raw["indexed"]),
    indexSize: num(raw["indexSize"]),
  };
}
