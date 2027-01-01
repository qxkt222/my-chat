// panels/notes/types.ts — 笔记面板 DTO（与 kernel-notes 返回形状对齐；docs/kernel-namespaces.md §notes）。

/** `notes/list` 摘要（无正文）。 */
export interface NoteSummary {
  id: string;
  title: string;
  folderId: string | null;
  tags: string[];
  pinned: boolean;
  favorite: boolean;
  links: string[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  excerpt: string;
  size: number;
}

/** `notes/get` 的完整笔记。 */
export interface NoteRecord extends NoteSummary {
  contentMd: string;
}

export interface NoteFolder {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface FolderNode extends NoteFolder {
  depth: number;
  children: FolderNode[];
}

export interface NoteLink {
  target: string;
  id: string | null;
  title: string | null;
  missing: boolean;
}

export interface Backlink {
  id: string;
  title: string;
  excerpt: string;
}

export interface NoteDetail {
  note: NoteRecord;
  links: NoteLink[];
  backlinks: Backlink[];
}

export interface SearchHit {
  id: string;
  title: string;
  folderId: string | null;
  tags: string[];
  pinned: boolean;
  updatedAt: string;
  score: number;
  snippet: string;
}

export interface SearchResponse {
  query: string;
  results: SearchHit[];
  total: number;
  tookMs: number;
}

export interface RevisionSummary {
  id: string;
  noteId: string;
  title: string;
  createdAt: string;
  reason: string;
  size: number;
}

export interface AiRoute {
  provider: string;
  model: string;
}

export interface AiTodo {
  title: string;
  dueAt: string | null;
}

export interface AiResult {
  action: string;
  text: string;
  applied: boolean;
  route: AiRoute | null;
  note: NoteRecord | null;
  revisionId: string | null;
  todos: AiTodo[];
}

export interface NotesSettings {
  dailyTemplate: string;
  autoSaveMs: number;
  welcomeSeeded: boolean;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface NotesStats {
  notes: number;
  deleted: number;
  folders: number;
  revisions: number;
  bytes: number;
  tags: TagCount[];
  indexed: boolean;
  indexSize: number;
}

export interface ExportFile {
  path: string;
  content: string;
}

export interface ExportResult {
  files: ExportFile[];
  count: number;
}

export interface ImportResult {
  imported: number;
  updated: number;
  skipped: number;
  foldersCreated: number;
  notes: NoteSummary[];
}

/** 当前列表筛选（全部 / 文件夹 / 标签 / 置顶 / 收藏）。 */
export type NoteFilter =
  | { kind: "all" }
  | { kind: "pinned" }
  | { kind: "favorite" }
  | { kind: "folder"; folderId: string }
  | { kind: "tag"; tag: string };

export type AiActionName =
  "continue" | "rewrite" | "summarize" | "translate" | "extractTodos" | "qa";
