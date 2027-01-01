// @vitest-environment jsdom
// panels/notes/notes.test.tsx — 笔记面板组件测试（W9-A）：三态 / 内核未就绪 / CRUD / 搜索 / 双链 / 修订恢复 /
// AI 动作写回 / 提取待办→todo / 每日笔记 / 文件夹 / 导入导出 / `@笔记` 引用源 / 错误码 UI。
// mock 用 createMockKernel + createMockHost，按 kernel-notes 真实返回形状与 wire 形状回包。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import { KernelRpcError, type JsonObject, type JsonValue, type KernelClient } from "@/kernel/types";
import { deferred } from "@/test/helpers";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { clearReferenceSourcesForTests, referenceRegistry } from "@/shell/paletteReferences";
import { createPanelEventBus } from "../host";
import NotesPanel from "./index";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

// 宿主 i18n.t 返回 key → 走面板分片回退（等价于分片尚未注册时的行为；zh 默认）。
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function renderPanel(
  kernel: KernelClient,
  host: PanelHostApi,
  params = "",
  bus: PanelEventBus = events
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "notes",
    params: new URLSearchParams(params),
    navigate,
    host,
    kernel,
    i18n: passthroughI18n,
    events: bus,
  };
  render(<NotesPanel {...props} />);
  return { navigate };
}

// ── 内存 store：按 kernel-notes 真实返回形状回包 ──

interface NoteRow {
  id: string;
  title: string;
  contentMd: string;
  folderId: string | null;
  tags: string[];
  pinned: boolean;
  favorite: boolean;
  links: string[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

interface FolderRow {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  createdAt: string;
  updatedAt: string;
}

interface RevRow {
  id: string;
  noteId: string;
  title: string;
  contentMd: string;
  createdAt: string;
  reason: string;
}

interface Store {
  notes: NoteRow[];
  folders: FolderRow[];
  revisions: RevRow[];
  todos: { title: string; dueAt?: string }[];
  autoSaveMs: number;
  aiError: { code: string; message: string } | null;
  aiCalls: JsonObject[];
  revSeq: number;
}

function extractLinks(md: string): string[] {
  const out: string[] = [];
  const re = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) !== null) {
    const target = (m[1] ?? "").trim();
    if (target !== "" && !out.includes(target)) out.push(target);
  }
  return out;
}

function seedStore(overrides: Partial<Store> = {}): Store {
  const base: Store = {
    notes: [
      {
        id: "n1",
        title: "部署手册",
        contentMd: "# 部署手册\n\n第一步：安装。\n\n## 回滚\n\n参见 [[索引]]。",
        folderId: "f-guides",
        tags: ["ops"],
        pinned: true,
        favorite: false,
        links: ["索引"],
        createdAt: "2026-01-01T08:00:00.000Z",
        updatedAt: "2026-01-03T08:00:00.000Z",
        deletedAt: null,
      },
      {
        id: "n2",
        title: "索引",
        contentMd: "# 索引\n\n参见 [[部署手册|手册]]。",
        folderId: "f-docs",
        tags: ["ops", "index"],
        pinned: false,
        favorite: true,
        links: ["部署手册"],
        createdAt: "2026-01-01T08:00:00.000Z",
        updatedAt: "2026-01-02T08:00:00.000Z",
        deletedAt: null,
      },
      {
        id: "n3",
        title: "随手记",
        contentMd: "没有标题的正文",
        folderId: null,
        tags: [],
        pinned: false,
        favorite: false,
        links: [],
        createdAt: "2026-01-01T08:00:00.000Z",
        updatedAt: "2026-01-01T08:00:00.000Z",
        deletedAt: null,
      },
    ],
    folders: [
      { id: "f-docs", name: "docs", parentId: null, order: 1, createdAt: "t", updatedAt: "t" },
      {
        id: "f-guides",
        name: "guides",
        parentId: "f-docs",
        order: 1,
        createdAt: "t",
        updatedAt: "t",
      },
    ],
    revisions: [
      {
        id: "rev-1",
        noteId: "n1",
        title: "部署手册",
        contentMd: "# 部署手册\n\n旧版正文。",
        createdAt: "2026-01-02T08:00:00.000Z",
        reason: "edit",
      },
    ],
    todos: [],
    autoSaveMs: 800,
    aiError: null,
    aiCalls: [],
    revSeq: 10,
    ...overrides,
  };
  return base;
}

function asObj(value: JsonValue | undefined): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}
function asStr(value: JsonValue | undefined, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function asArr(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}
function json(value: unknown): JsonValue {
  return value as JsonValue;
}

function viewOf(note: NoteRow): Record<string, JsonValue> {
  return {
    id: note.id,
    title: note.title,
    contentMd: note.contentMd,
    folderId: note.folderId,
    tags: [...note.tags],
    pinned: note.pinned,
    favorite: note.favorite,
    links: [...note.links],
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    deletedAt: note.deletedAt,
  };
}

function summaryOf(note: NoteRow): Record<string, JsonValue> {
  const { contentMd, ...rest } = viewOf(note);
  void contentMd;
  return {
    ...rest,
    excerpt: note.contentMd.replace(/\s+/g, " ").slice(0, 120),
    size: note.contentMd.length,
  };
}

function liveNotes(store: Store): NoteRow[] {
  return store.notes.filter((n) => n.deletedAt === null);
}

function findNote(store: Store, id: string): NoteRow {
  const hit = store.notes.find((n) => n.id === id);
  if (hit === undefined) throw new KernelRpcError("notes/not-found", `note ${id} not found`);
  return hit;
}

function pushRevision(store: Store, note: NoteRow, reason: string): string {
  store.revSeq += 1;
  const id = `rev-${store.revSeq}`;
  store.revisions.unshift({
    id,
    noteId: note.id,
    title: note.title,
    contentMd: note.contentMd,
    createdAt: new Date().toISOString(),
    reason,
  });
  return id;
}

function installHandlers(mock: MockKernel, store: Store): void {
  mock.handle("notes", "list", (args) => {
    const options = asObj(args["options"]);
    const folderId = typeof options["folderId"] === "string" ? options["folderId"] : null;
    const tag = typeof options["tag"] === "string" && options["tag"] !== "" ? options["tag"] : null;
    const rows = liveNotes(store)
      .filter((n) => folderId === null || n.folderId === folderId)
      .filter((n) => tag === null || n.tags.includes(tag))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
        return a.id < b.id ? -1 : 1;
      })
      .map(summaryOf);
    return { notes: json(rows), total: rows.length };
  });

  mock.handle("notes", "get", (args) => {
    const note = findNote(store, asStr(args["id"]));
    if (note.deletedAt !== null) throw new KernelRpcError("notes/not-found", "in trash");
    const others = liveNotes(store).filter((n) => n.id !== note.id);
    const links = note.links.map((target) => {
      const hit = others.find(
        (n) => n.id === target || n.title.trim().toLowerCase() === target.trim().toLowerCase()
      );
      return hit === undefined
        ? { target, id: null, title: null, missing: true }
        : { target, id: hit.id, title: hit.title, missing: false };
    });
    const own = note.title.trim().toLowerCase();
    const backlinks = others
      .filter((n) => n.links.some((t) => t === note.id || t.trim().toLowerCase() === own))
      .map((n) => ({ id: n.id, title: n.title, excerpt: n.contentMd.slice(0, 80) }));
    return { note: json(viewOf(note)), links: json(links), backlinks: json(backlinks) };
  });

  mock.handle("notes", "create", (args) => {
    const input = asObj(args["input"]);
    const contentMd = asStr(input["contentMd"]);
    const firstHeading = /^#\s+(.+)$/m.exec(contentMd)?.[1]?.trim() ?? "";
    const title = asStr(input["title"]).trim() || firstHeading || "未命名笔记";
    const id = `n-${store.notes.length + 1}-${Math.floor(Math.random() * 100000)}`;
    const ts = new Date().toISOString();
    const note: NoteRow = {
      id,
      title,
      contentMd,
      folderId: typeof input["folderId"] === "string" ? input["folderId"] : null,
      tags: asArr(input["tags"]).map((t) => asStr(t)),
      pinned: input["pinned"] === true,
      favorite: input["favorite"] === true,
      links: extractLinks(contentMd),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    };
    store.notes.push(note);
    return { note: json(viewOf(note)) };
  });

  mock.handle("notes", "update", (args) => {
    const note = findNote(store, asStr(args["id"]));
    const patch = asObj(args["patch"]);
    let contentChanged = false;
    if (typeof patch["title"] === "string") note.title = patch["title"].trim() || "未命名笔记";
    if (typeof patch["contentMd"] === "string" && patch["contentMd"] !== note.contentMd) {
      note.contentMd = patch["contentMd"];
      note.links = extractLinks(note.contentMd);
      contentChanged = true;
    }
    if (typeof patch["folderId"] === "string" || patch["folderId"] === null) {
      note.folderId = typeof patch["folderId"] === "string" ? patch["folderId"] : null;
    }
    if (Array.isArray(patch["tags"]))
      note.tags = patch["tags"].filter((x): x is string => typeof x === "string");
    if (typeof patch["pinned"] === "boolean") note.pinned = patch["pinned"];
    if (typeof patch["favorite"] === "boolean") note.favorite = patch["favorite"];
    note.updatedAt = new Date().toISOString();
    let revisionId: string | null = null;
    if (contentChanged) revisionId = pushRevision(store, note, asStr(patch["reason"], "edit"));
    return { note: json(viewOf(note)), revisionId };
  });

  mock.handle("notes", "delete", (args) => {
    const note = findNote(store, asStr(args["id"]));
    if (args["permanent"] === true) {
      store.notes = store.notes.filter((n) => n.id !== note.id);
      return { deleted: true, permanent: true };
    }
    note.deletedAt = new Date().toISOString();
    return { deleted: true, permanent: false };
  });

  mock.handle("notes", "append", (args) => {
    const note = findNote(store, asStr(args["noteId"]));
    note.contentMd = `${note.contentMd}\n\n${asStr(args["text"])}\n`;
    note.updatedAt = new Date().toISOString();
    return {
      note: json(viewOf(note)),
      created: false,
      appended: true,
      revisionId: pushRevision(store, note, "edit"),
    };
  });

  mock.handle("notes", "search", (args) => {
    const q = asStr(args["query"]).trim();
    const options = asObj(args["options"]);
    const limit = typeof options["limit"] === "number" ? options["limit"] : 20;
    const results = liveNotes(store)
      .filter((n) =>
        `${n.title}\n${n.contentMd}\n${n.tags.join(" ")}`.toLowerCase().includes(q.toLowerCase())
      )
      .slice(0, limit)
      .map((n) => ({
        id: n.id,
        title: n.title,
        folderId: n.folderId,
        tags: [...n.tags],
        pinned: n.pinned,
        updatedAt: n.updatedAt,
        score: 1.25,
        snippet: `…${q}…`,
      }));
    return { query: q, results: json(results), total: results.length, tookMs: 0.5 };
  });

  mock.handle("notes", "backlinks", (args) => ({
    id: asStr(args["id"]),
    title: "",
    links: [],
    backlinks: [],
  }));

  mock.handle("notes", "export", (args) => {
    const options = asObj(args["options"]);
    const folderId = typeof options["folderId"] === "string" ? options["folderId"] : null;
    const files = liveNotes(store)
      .filter((n) => folderId === null || n.folderId === folderId)
      .map((n) => ({ path: `${n.title}.md`, content: `# ${n.title}\n\n${n.contentMd}\n` }));
    return { files: json(files), count: files.length };
  });

  mock.handle("notes", "import", (args) => {
    const input = asObj(args["input"]);
    const files = asArr(input["files"]).map(asObj);
    let imported = 0;
    let foldersCreated = 0;
    const touched: JsonValue[] = [];
    for (const f of files) {
      const content = asStr(f["content"]);
      const title =
        /^#\s+(.+)$/m.exec(content)?.[1]?.trim() ??
        asStr(f["path"], "imported.md").replace(/\.md$/, "");
      const ts = new Date().toISOString();
      const note: NoteRow = {
        id: `n-imp-${store.notes.length + 1}`,
        title,
        contentMd: content,
        folderId: null,
        tags: ["imported"],
        pinned: false,
        favorite: false,
        links: extractLinks(content),
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      };
      store.notes.push(note);
      imported += 1;
      foldersCreated += 0;
      touched.push(json(summaryOf(note)));
    }
    return { imported, updated: 0, skipped: 0, foldersCreated, notes: json(touched) };
  });

  mock.handle("notes", "revisions", (args) => {
    const noteId = asStr(args["noteId"]);
    const rows = store.revisions
      .filter((r) => r.noteId === noteId)
      .map((r) => ({
        id: r.id,
        noteId: r.noteId,
        title: r.title,
        createdAt: r.createdAt,
        reason: r.reason,
        size: r.contentMd.length,
      }));
    return { noteId, revisions: json(rows), total: rows.length };
  });

  mock.handle("notes", "restore", (args) => {
    const note = findNote(store, asStr(args["noteId"]));
    const rev = store.revisions.find((r) => r.id === asStr(args["revisionId"]));
    if (rev === undefined) throw new KernelRpcError("notes/revision-not-found", "missing revision");
    note.contentMd = rev.contentMd;
    note.title = rev.title;
    note.links = extractLinks(note.contentMd);
    note.updatedAt = new Date().toISOString();
    const newRev = pushRevision(store, note, "restore");
    return { note: json(viewOf(note)), revisionId: newRev, restoredFrom: rev.id };
  });

  mock.handle("notes", "listFolders", () => ({ folders: json(store.folders) }));

  mock.handle("notes", "createFolder", (args) => {
    const input = asObj(args["input"]);
    const folder: FolderRow = {
      id: `f-new-${store.folders.length + 1}`,
      name: asStr(input["name"]),
      parentId: typeof input["parentId"] === "string" ? input["parentId"] : null,
      order: store.folders.length + 1,
      createdAt: "t",
      updatedAt: "t",
    };
    store.folders.push(folder);
    return { folder: json(folder) };
  });

  mock.handle("notes", "updateFolder", (args) => {
    const folder = store.folders.find((f) => f.id === asStr(args["id"]));
    if (folder === undefined) throw new KernelRpcError("notes/folder-not-found", "missing folder");
    const patch = asObj(args["patch"]);
    if (typeof patch["name"] === "string") folder.name = patch["name"];
    return { folder: json(folder) };
  });

  mock.handle("notes", "deleteFolder", (args) => {
    const id = asStr(args["id"]);
    store.folders = store.folders.filter((f) => f.id !== id);
    let moved = 0;
    for (const n of store.notes) {
      if (n.folderId === id) {
        n.folderId = null;
        moved += 1;
      }
    }
    return { deleted: true, deletedFolders: 1, movedNotes: moved, deletedNotes: 0 };
  });

  mock.handle("notes", "dailyNote", (args) => {
    const date = asStr(args["date"]) || "2027-01-01";
    const id = `daily-${date}`;
    const existing = store.notes.find((n) => n.id === id);
    if (existing !== undefined) return { note: json(viewOf(existing)), created: false };
    const note: NoteRow = {
      id,
      title: date,
      contentMd: `# ${date}\n\n`,
      folderId: "f-daily",
      tags: ["daily"],
      pinned: false,
      favorite: false,
      links: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    };
    store.notes.push(note);
    return { note: json(viewOf(note)), created: true };
  });

  mock.handle("notes", "getSettings", () => ({
    dailyTemplate: "# {{date}}\n\n",
    autoSaveMs: store.autoSaveMs,
    welcomeSeeded: true,
  }));

  mock.handle("notes", "setGlobal", () => ({
    dailyTemplate: "# {{date}}\n\n",
    autoSaveMs: store.autoSaveMs,
    welcomeSeeded: true,
  }));

  mock.handle("notes", "stats", () => {
    const counts = new Map<string, number>();
    for (const n of liveNotes(store))
      for (const tag of n.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return {
      notes: liveNotes(store).length,
      deleted: store.notes.length - liveNotes(store).length,
      folders: store.folders.length,
      revisions: store.revisions.length,
      bytes: liveNotes(store).reduce((sum, n) => sum + n.contentMd.length, 0),
      tags: json([...counts.entries()].map(([tag, count]) => ({ tag, count }))),
      indexed: true,
      indexSize: liveNotes(store).length,
    };
  });

  mock.handle("notes", "aiAction", (args) => {
    const request = asObj(args["request"]);
    store.aiCalls.push(request);
    if (store.aiError !== null) {
      throw new KernelRpcError(store.aiError.code, store.aiError.message);
    }
    const action = asStr(request["action"]);
    const base = { action, applied: false, route: { provider: "test-provider", model: "m1" } };
    switch (action) {
      case "continue":
        return { ...base, text: "继续写下去的一段。" };
      case "rewrite":
        return { ...base, text: "改写后的精简正文。" };
      case "summarize":
        return { ...base, text: "## 摘要\n\n- 要点一" };
      case "translate":
        return { ...base, text: "Translated body." };
      case "extractTodos":
        return {
          ...base,
          text: "[]",
          todos: [
            { title: "写周报", dueAt: null },
            { title: "预约周会", dueAt: "2027-02-01T09:00:00.000Z" },
          ],
        };
      case "qa":
        return { ...base, text: "回答：第一步是安装。" };
      default:
        throw new KernelRpcError("notes/invalid-argument", `unknown action ${action}`);
    }
  });

  mock.handle("todo", "create", (args) => {
    const input = asObj(args["input"]);
    const item: { title: string; dueAt?: string } = { title: asStr(input["title"]) };
    if (typeof input["dueAt"] === "string") item.dueAt = input["dueAt"];
    store.todos.push(item);
    return { task: { id: `task-${store.todos.length}`, title: item.title } };
  });
}

interface Harness {
  mock: MockKernel;
  host: MockHost;
  store: Store;
  navigate: ReturnType<typeof vi.fn>;
}

function setup(options?: {
  store?: Partial<Store>;
  host?: Parameters<typeof createMockHost>[0];
  params?: string;
  noHandlers?: boolean;
  events?: PanelEventBus;
}): Harness {
  const store = seedStore(options?.store);
  const mock = createMockKernel();
  if (options?.noHandlers !== true) installHandlers(mock, store);
  const host = createMockHost(options?.host);
  const { navigate } = renderPanel(
    mock.client,
    host.host,
    options?.params ?? "",
    options?.events ?? events
  );
  return { mock, host, store, navigate };
}

afterEach(() => {
  cleanup();
  clearReferenceSourcesForTests();
});

describe("notes panel · 三态与内核占位", () => {
  it("加载态 → 就绪：虚拟列表出现，首篇（置顶优先）自动打开；notes/list 以 {options:{}} 调用", async () => {
    const store = seedStore();
    const mock = createMockKernel();
    installHandlers(mock, store);
    const host = createMockHost();
    // 先让 list 挂起 → 断言加载态
    const gate = deferred<void>();
    const originalList = store.notes;
    mock.unhandle("notes", "list");
    mock.handle("notes", "list", async (args) => {
      await gate.promise;
      const options = asObj(args["options"]);
      expect(options).toEqual({});
      return {
        notes: json(originalList.filter((n) => n.deletedAt === null).map(summaryOf)),
        total: originalList.length,
      };
    });
    renderPanel(mock.client, host.host);
    expect(screen.getByTestId("notes-list-loading")).toBeTruthy();
    gate.resolve();
    await screen.findByTestId("notes-list");
    expect(screen.getByTestId("note-row-n1")).toBeTruthy();
    // 首篇（置顶 n1）自动打开
    await waitFor(() => {
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe("部署手册");
    });
    await waitFor(() => {
      expect((screen.getByTestId("notes-editor") as HTMLTextAreaElement).value).toContain(
        "第一步：安装"
      );
    });
    const listCall = mock.calls.find((c) => c.ns === "notes" && c.method === "list");
    expect(listCall?.args).toEqual({ options: {} });
    expect(screen.getByTestId("notes-wordcount").textContent).toContain("词");
    expect(screen.getByTestId("notes-outline")).toBeTruthy();
  });

  it("空态：没有笔记时显示「写第一条笔记」，点击后 notes/create 并以固定 wire {input} 调用", async () => {
    const { mock, store } = setup({
      store: { notes: [], folders: [], revisions: [], autoSaveMs: 0 },
    });
    await screen.findByTestId("notes-empty");
    expect(screen.getByTestId("notes-editor-empty")).toBeTruthy();
    fireEvent.click(screen.getAllByTestId("notes-empty-create")[0] as HTMLElement);
    await waitFor(() => {
      expect(mock.calls.some((c) => c.ns === "notes" && c.method === "create")).toBe(true);
    });
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "create");
    expect(Object.keys(call?.args ?? {})).toEqual(["input"]);
    expect(store.notes).toHaveLength(1);
    // 新建后自动选中并进入编辑器
    await waitFor(() => {
      expect(screen.getByTestId("notes-editor")).toBeTruthy();
    });
    expect(screen.getByTestId("notes-notice").textContent).toContain("已创建笔记");
  });

  it("错误态：notes/list 失败显示错误码与重试；重试成功后恢复列表", async () => {
    const store = seedStore();
    const mock2 = createMockKernel();
    installHandlers(mock2, store);
    mock2.failNext("notes", "list", "notes/internal", "storage exploded");
    const host = createMockHost();
    renderPanel(mock2.client, host.host);
    const err = await screen.findByTestId("notes-list-error");
    expect(err.getAttribute("data-error-code")).toBe("notes/internal");
    expect(screen.getByTestId("notes-list-error-code").textContent).toContain("notes/internal");
    fireEvent.click(screen.getByTestId("notes-list-error-retry"));
    await screen.findByTestId("notes-list");
    expect(screen.getByTestId("note-row-n1")).toBeTruthy();
  });

  it("内核未就绪：显示占位；内核转 ready 后自动加载列表", async () => {
    const store = seedStore();
    const mock = createMockKernel({ info: { state: "starting" } });
    installHandlers(mock, store);
    const host = createMockHost();
    renderPanel(mock.client, host.host);
    const ph = screen.getByTestId("notes-kernel-not-ready");
    expect(ph.getAttribute("data-state")).toBe("connecting");
    expect(screen.queryByTestId("notes-list")).toBeNull();
    mock.setState("ready");
    await screen.findByTestId("notes-list");
    expect(screen.getByTestId("note-row-n1")).toBeTruthy();
  });
});

describe("notes panel · 编辑 / 保存 / 元数据", () => {
  it("编辑正文并点保存 → notes/update {id,patch}（reason:edit），状态变已保存并刷新修订", async () => {
    const { mock, store } = setup({ store: { autoSaveMs: 60000 } });
    const editor = (await screen.findByTestId("notes-editor")) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "# 部署手册\n\n第一步：安装。\n第二步：启动。" } });
    expect(screen.getByTestId("notes-save-status").textContent).toContain("未保存");
    fireEvent.click(screen.getByTestId("notes-save"));
    await waitFor(() => {
      expect(screen.getByTestId("notes-save-status").getAttribute("data-state")).toBe("saved");
    });
    const update = mock.calls.filter((c) => c.ns === "notes" && c.method === "update").pop();
    expect(Object.keys(update?.args ?? {}).sort()).toEqual(["id", "patch"]);
    expect(update?.args["id"]).toBe("n1");
    const patch = asObj(update?.args["patch"]);
    expect(patch["contentMd"]).toBe("# 部署手册\n\n第一步：安装。\n第二步：启动。");
    expect(patch["reason"]).toBe("edit");
    expect(store.notes.find((n) => n.id === "n1")?.contentMd).toContain("第二步：启动。");
    // 保存后刷新修订历史（新 rev 出现在 Inspector）
    await waitFor(() => {
      expect(screen.getAllByTestId(/^notes-revision-rev-/).length).toBeGreaterThanOrEqual(2);
    });
  });

  it("W9-fix P2-1：保存含 [[双链]] 的正文后 Inspector 出链立即刷新（无需重新点选笔记）", async () => {
    const { mock } = setup({ store: { autoSaveMs: 60000 } });
    const editor = (await screen.findByTestId("notes-editor")) as HTMLTextAreaElement;
    // n1 初始出链 [[索引]]（已存在 n2）
    await waitFor(() => {
      expect(screen.getByTestId("notes-outlink-0").textContent).toContain("索引");
    });
    fireEvent.change(editor, {
      target: { value: "# 部署手册\n\n正文链接 [[随手记]] 与 [[新目标]] 结束。" },
    });
    fireEvent.click(screen.getByTestId("notes-save"));
    await waitFor(() => {
      expect(screen.getByTestId("notes-save-status").getAttribute("data-state")).toBe("saved");
    });
    // 不重新点选：保存落库后 notes/get 被重取，出链立即变为 随手记（已存在）+ 新目标（未创建）
    await waitFor(() => {
      expect(screen.getByTestId("notes-outlink-0").textContent).toContain("随手记");
      expect(screen.getByTestId("notes-outlink-1").textContent).toContain("新目标");
    });
    expect(screen.queryByTestId("notes-outlinks-empty")).toBeNull();
    expect(screen.getByTestId("notes-outlink-1").getAttribute("data-missing")).toBe("true");
    expect(
      mock.calls.filter((c) => c.ns === "notes" && c.method === "get").length
    ).toBeGreaterThanOrEqual(2);
    // 刷新链接不影响草稿与已保存状态
    expect((screen.getByTestId("notes-editor") as HTMLTextAreaElement).value).toContain(
      "[[新目标]]"
    );
    expect(screen.getByTestId("notes-save-status").getAttribute("data-state")).toBe("saved");
  });

  it("自动保存：按 autoSaveMs 防抖，无需点击保存", async () => {
    const { mock } = setup({ store: { autoSaveMs: 120 } });
    const editor = (await screen.findByTestId("notes-editor")) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "自动保存的内容" } });
    await waitFor(
      () => {
        const update = mock.calls.find((c) => c.ns === "notes" && c.method === "update");
        expect(update).toBeTruthy();
        expect(asObj(update?.args["patch"])["contentMd"]).toBe("自动保存的内容");
      },
      { timeout: 2000 }
    );
    await waitFor(() => {
      expect(screen.getByTestId("notes-save-status").getAttribute("data-state")).toBe("saved");
    });
  });

  it("工具栏加粗命令改写正文并标脏；预览模式渲染 Markdown", async () => {
    const { mock } = setup({ store: { autoSaveMs: 60000 } });
    const editor = (await screen.findByTestId("notes-editor")) as HTMLTextAreaElement;
    // 确定性等待：初始正文已同步到编辑器，再设选区并等状态栏光标反映新选区（React 已按新选区重渲染）
    await waitFor(() => {
      expect(editor.value).toContain("# 部署手册\n\n第一步：安装。");
    });
    // 选中「第一步」三个字（偏移：'# 部署手册\n\n' = 8 个字符）
    editor.focus();
    editor.setSelectionRange(8, 11);
    fireEvent.select(editor);
    await waitFor(() => {
      // 状态栏光标文案含行号（zh「第 3 行，第 1 列」/ en「Ln 3, Col 1」），确认工具栏将读到新选区而非初始 0,0
      expect(screen.getByTestId("notes-cursor").textContent).toMatch(/3/);
    });
    fireEvent.click(screen.getByTestId("notes-toolbar-bold"));
    await waitFor(() => {
      expect((screen.getByTestId("notes-editor") as HTMLTextAreaElement).value).toContain(
        "**第一步**"
      );
    });
    expect(screen.getByTestId("notes-save-status").textContent).toContain("未保存");
    fireEvent.click(screen.getByTestId("notes-mode-preview"));
    const preview = screen.getByTestId("notes-preview");
    expect(preview.querySelector("h1")?.textContent).toBe("部署手册");
    expect(preview.querySelector("strong")?.textContent).toBe("第一步");
    expect(mock.calls.some((c) => c.method === "update")).toBe(false);
  });

  it("置顶 / 收藏切换：notes/update 只带对应字段；标签增删进入 patch", async () => {
    const { mock } = setup({ store: { autoSaveMs: 60000 } });
    await screen.findByTestId("notes-editor");
    // n1 初始 pinned=true → 取消置顶
    fireEvent.click(screen.getByTestId("notes-toggle-pin"));
    await waitFor(() => {
      const update = mock.calls.find(
        (c) =>
          c.ns === "notes" && c.method === "update" && asObj(c.args["patch"])["pinned"] === false
      );
      expect(update).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("notes-toggle-favorite"));
    await waitFor(() => {
      const update = mock.calls.find(
        (c) =>
          c.ns === "notes" && c.method === "update" && asObj(c.args["patch"])["favorite"] === true
      );
      expect(update).toBeTruthy();
    });
    // 加标签
    fireEvent.change(screen.getByTestId("notes-tag-input"), { target: { value: "release" } });
    fireEvent.click(screen.getByTestId("notes-tag-add"));
    expect(screen.getByTestId("notes-tag-remove-release")).toBeTruthy();
    fireEvent.click(screen.getByTestId("notes-tag-remove-ops"));
    expect(screen.queryByTestId("notes-tag-remove-ops")).toBeNull();
    fireEvent.click(screen.getByTestId("notes-save"));
    await waitFor(() => {
      const update = mock.calls
        .filter((c) => c.ns === "notes" && c.method === "update")
        .find((c) => Array.isArray(asObj(c.args["patch"])["tags"]));
      expect(update).toBeTruthy();
      expect(asObj(update?.args["patch"])["tags"]).toEqual(["release"]);
    });
  });

  it("删除笔记：二次确认后 notes/delete {id,permanent:false}，列表移除并自动切到下一篇", async () => {
    const { mock, store } = setup({ store: { autoSaveMs: 60000 } });
    await screen.findByTestId("notes-editor");
    fireEvent.click(screen.getByTestId("notes-delete"));
    expect(screen.getByTestId("notes-delete-confirm-box")).toBeTruthy();
    fireEvent.click(screen.getByTestId("notes-delete-confirm"));
    await waitFor(() => {
      expect(mock.calls.some((c) => c.ns === "notes" && c.method === "delete")).toBe(true);
    });
    const del = mock.calls.find((c) => c.ns === "notes" && c.method === "delete");
    expect(del?.args).toEqual({ id: "n1", permanent: false });
    expect(store.notes.find((n) => n.id === "n1")?.deletedAt).not.toBeNull();
    await waitFor(() => {
      expect(screen.queryByTestId("note-row-n1")).toBeNull();
      expect(screen.getByTestId("note-row-n2")).toBeTruthy();
    });
    // 自动切到下一篇（n2 置顶/收藏优先排序：n2 favorite 但不 pinned → 排序仍按 updatedAt: n2 在前）
    await waitFor(() => {
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe("索引");
    });
  });
});

describe("notes panel · 深链 ?q=（命令面板笔记搜索）", () => {
  it("进入时 #/notes?q= 预填搜索框并进入搜索态，防抖后调用 notes/search 并展示结果", async () => {
    const { mock } = setup({ params: "q=%E9%83%A8%E7%BD%B2" });
    expect((screen.getByTestId("notes-search") as HTMLInputElement).value).toBe("部署");
    await screen.findByTestId("notes-search-list");
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "search");
    expect(call?.args).toEqual({ query: "部署", options: { limit: 50 } });
    expect(screen.getByTestId("notes-search-meta").textContent).toContain("找到 2 条");
    expect(screen.getByTestId("note-search-row-n1").textContent).toContain("部署手册");
    expect(screen.getByTestId("note-search-row-n2")).toBeTruthy();
  });

  it("params 变化时同步：壳派发 params 事件 → 预填搜索词并进入搜索态；q 清空则退出搜索态", async () => {
    const bus = createPanelEventBus();
    const { mock } = setup({ events: bus });
    await screen.findByTestId("notes-list");
    expect(screen.queryByTestId("notes-search-list")).toBeNull();

    act(() => {
      bus.emit("params", new URLSearchParams("q=没有标题"));
    });
    expect((screen.getByTestId("notes-search") as HTMLInputElement).value).toBe("没有标题");
    await screen.findByTestId("notes-search-list");
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "search");
    expect(call?.args).toEqual({ query: "没有标题", options: { limit: 50 } });
    expect(screen.getByTestId("notes-search-meta").textContent).toContain("找到 1 条");

    act(() => {
      bus.emit("params", new URLSearchParams("q="));
    });
    await screen.findByTestId("notes-list");
    expect((screen.getByTestId("notes-search") as HTMLInputElement).value).toBe("");
    expect(screen.queryByTestId("notes-search-list")).toBeNull();
  });
});

describe("notes panel · 搜索 / 双链 / 修订 / 文件夹", () => {
  it("全文搜索：防抖调用 notes/search {query,options:{limit:50}}，展示结果并点击跳转", async () => {
    const { mock } = setup({});
    await screen.findByTestId("notes-list");
    fireEvent.change(screen.getByTestId("notes-search"), { target: { value: "没有标题" } });
    await screen.findByTestId("notes-search-list");
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "search");
    expect(call?.args).toEqual({ query: "没有标题", options: { limit: 50 } });
    expect(screen.getByTestId("notes-search-meta").textContent).toContain("找到 1 条");
    const row = screen.getByTestId("note-search-row-n3");
    expect(row.textContent).toContain("…没有标题…");
    fireEvent.click(row);
    await waitFor(() => {
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe("随手记");
    });
    // 清除搜索恢复列表
    fireEvent.click(screen.getByTestId("notes-search-clear"));
    await screen.findByTestId("notes-list");
  });

  it("双链与反链：Inspector 列出出链（含缺失标记）与反链，点击反链切换笔记", async () => {
    const { mock } = setup({});
    await screen.findByTestId("notes-inspector");
    // n1 出链 [[索引]] → 命中 n2
    await waitFor(() => {
      expect(screen.getByTestId("notes-outlink-0")).toBeTruthy();
    });
    expect(screen.getByTestId("notes-outlink-0").textContent).toBe("索引");
    // n2 链接到 n1 → n1 的反链
    const backlink = screen.getByTestId("notes-backlink-n2");
    expect(backlink.textContent).toContain("索引");
    fireEvent.click(backlink);
    await waitFor(() => {
      expect(mock.calls.some((c) => c.method === "get" && c.args["id"] === "n2")).toBe(true);
    });
    await waitFor(() => {
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe("索引");
    });
    // n2 的出链 [[部署手册|手册]] → 命中 n1（按标题匹配）
    await waitFor(() => {
      expect(screen.getByTestId("notes-outlink-0").textContent).toBe("部署手册");
    });
  });

  it("修订恢复：列出修订，点击恢复调用 notes/restore 并回填正文", async () => {
    const { mock } = setup({ store: { autoSaveMs: 60000 } });
    await screen.findByTestId("notes-editor");
    const restoreBtn = await screen.findByTestId("notes-revision-restore-rev-1");
    fireEvent.click(restoreBtn);
    await waitFor(() => {
      expect(mock.calls.some((c) => c.ns === "notes" && c.method === "restore")).toBe(true);
    });
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "restore");
    expect(call?.args).toEqual({ noteId: "n1", revisionId: "rev-1" });
    await waitFor(() => {
      expect((screen.getByTestId("notes-editor") as HTMLTextAreaElement).value).toBe(
        "# 部署手册\n\n旧版正文。"
      );
    });
    expect(screen.getByTestId("notes-notice").textContent).toContain("已恢复到修订");
  });

  it("文件夹：新建（notes/createFolder {input}）、按文件夹筛选（notes/list {options:{folderId}}）、删除确认", async () => {
    const { mock, store } = setup({});
    await screen.findByTestId("notes-list");
    // 新建文件夹
    fireEvent.click(screen.getByTestId("notes-new-folder"));
    fireEvent.change(screen.getByTestId("notes-new-folder-input"), { target: { value: "项目" } });
    fireEvent.click(screen.getByTestId("notes-new-folder-submit"));
    await waitFor(() => {
      expect(store.folders.some((f) => f.name === "项目")).toBe(true);
    });
    const createFolder = mock.calls.find((c) => c.ns === "notes" && c.method === "createFolder");
    expect(createFolder?.args).toEqual({ input: { name: "项目", parentId: null } });
    // 点击子文件夹 guides → 列表带 folderId 重新查询，只剩 n1
    fireEvent.click(screen.getByTestId("notes-folder-f-guides"));
    await waitFor(() => {
      const listCalls = mock.calls.filter((c) => c.ns === "notes" && c.method === "list");
      expect(
        listCalls.some(
          (c) => JSON.stringify(c.args["options"]) === JSON.stringify({ folderId: "f-guides" })
        )
      ).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getByTestId("note-row-n1")).toBeTruthy();
      expect(screen.queryByTestId("note-row-n2")).toBeNull();
    });
    // 删除子文件夹（二次确认）
    fireEvent.click(screen.getByTestId("notes-folder-delete-f-guides"));
    fireEvent.click(screen.getByTestId("notes-folder-delete-confirm-f-guides"));
    await waitFor(() => {
      expect(mock.calls.some((c) => c.ns === "notes" && c.method === "deleteFolder")).toBe(true);
    });
    const delFolder = mock.calls.find((c) => c.ns === "notes" && c.method === "deleteFolder");
    expect(delFolder?.args).toEqual({ id: "f-guides", options: { strategy: "move" } });
    expect(store.notes.find((n) => n.id === "n1")?.folderId).toBeNull();
  });

  it("每日笔记：notes/dailyNote {date} 后选中该笔记并提示", async () => {
    const { mock } = setup({});
    await screen.findByTestId("notes-list");
    fireEvent.click(screen.getByTestId("notes-daily"));
    await waitFor(() => {
      expect(mock.calls.some((c) => c.ns === "notes" && c.method === "dailyNote")).toBe(true);
    });
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "dailyNote");
    expect(Object.keys(call?.args ?? {})).toEqual(["date"]);
    expect(String(call?.args["date"])).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await waitFor(() => {
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe(
        String(call?.args["date"])
      );
    });
    expect(screen.getByTestId("notes-notice").textContent).toContain("今日笔记");
  });
});

describe("notes panel · 导入导出 / @引用", () => {
  it("导入 .md：host.dialog.openFile → host.fs.readText → notes/import {input}，随后刷新列表", async () => {
    const { mock, host } = setup({
      host: {
        openFileResult: "D:/docs/新笔记.md",
        files: { "D:/docs/新笔记.md": "# 新笔记\n\n正文" },
      },
    });
    await screen.findByTestId("notes-list");
    fireEvent.click(screen.getByTestId("notes-import"));
    await waitFor(() => {
      expect(mock.calls.some((c) => c.ns === "notes" && c.method === "import")).toBe(true);
    });
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "import");
    expect(Object.keys(call?.args ?? {})).toEqual(["input"]);
    expect(asObj(call?.args["input"])["files"]).toEqual([
      { path: "新笔记.md", content: "# 新笔记\n\n正文" },
    ]);
    await waitFor(() => {
      expect(screen.getByTestId("notes-notice").textContent).toContain("已导入 1 篇");
    });
    expect(host.calls.some((c) => c.api === "dialog" && c.method === "openFile")).toBe(true);
    // 导入后列表重新加载出现新笔记
    await waitFor(() => {
      expect(screen.getAllByTestId(/^note-row-/).length).toBeGreaterThanOrEqual(4);
    });
  });

  it("导入取消：openFile 返回空串 → 不发 notes/import，仅提示未选择文件", async () => {
    const { mock } = setup({ host: { openFileResult: "" } });
    await screen.findByTestId("notes-list");
    fireEvent.click(screen.getByTestId("notes-import"));
    await waitFor(() => {
      expect(screen.getByTestId("notes-notice").textContent).toContain("未选择文件");
    });
    expect(mock.calls.some((c) => c.method === "import")).toBe(false);
  });

  it("导出 .md：notes/export {options} → 写入 host.fs exports/notes 并复制到剪贴板", async () => {
    const { mock, host } = setup({});
    await screen.findByTestId("notes-list");
    fireEvent.click(screen.getByTestId("notes-export"));
    await waitFor(() => {
      expect(mock.calls.some((c) => c.ns === "notes" && c.method === "export")).toBe(true);
    });
    const call = mock.calls.find((c) => c.ns === "notes" && c.method === "export");
    expect(call?.args).toEqual({ options: {} });
    await waitFor(() => {
      expect(host.clipboard.text).toContain("# 部署手册");
    });
    const written = [...host.files.keys()].filter((k) => k.includes("/exports/notes/export-"));
    expect(written.length).toBe(3);
    expect(written.some((k) => k.endsWith("/部署手册.md"))).toBe(true);
    await waitFor(() => {
      expect(screen.getByTestId("notes-notice").textContent).toContain("已导出 3 篇到");
    });
  });

  it("`@笔记` 引用源：注册 notes.list，搜索返回 kind=note 引用，run() 导航到 #/notes?id=…", async () => {
    const { navigate } = setup({});
    await screen.findByTestId("notes-list");
    const source = referenceRegistry.sources().find((s) => s.id === "notes.list");
    expect(source).toBeTruthy();
    const refs = await Promise.resolve(
      source?.search("第一步", new AbortController().signal) ?? []
    );
    expect(refs.length).toBe(1);
    expect(refs[0]).toMatchObject({ kind: "note", title: "部署手册" });
    expect(refs[0]?.keywords).toEqual(["ops"]);
    refs[0]?.run();
    expect(navigate).toHaveBeenCalledWith("#/notes?id=n1");
    // 空查询 → 列出最近笔记（notes/list）
    const all = await Promise.resolve(source?.search("", new AbortController().signal) ?? []);
    expect(all.length).toBe(3);
    // 已中止信号 → 空数组且不发请求
    const abort = new AbortController();
    abort.abort();
    expect(await Promise.resolve(source?.search("部署", abort.signal) ?? [])).toEqual([]);
  });

  it("深链 ?id=n2 打开指定笔记；大纲点击跳转不报错", async () => {
    const { mock } = setup({ params: "?id=n2" });
    await waitFor(() => {
      expect((screen.getByTestId("notes-title-input") as HTMLInputElement).value).toBe("索引");
    });
    expect(mock.calls.some((c) => c.method === "get" && c.args["id"] === "n2")).toBe(true);
    // n2 只有一个标题 # 索引 → 大纲 1 项，点击后仍正常
    const outlineBtn = screen.getByTestId("notes-outline-0");
    expect(outlineBtn.textContent).toBe("索引");
    fireEvent.click(outlineBtn);
    expect(screen.getByTestId("notes-editor")).toBeTruthy();
  });
});

describe("notes panel · AI 动作", () => {
  it("AI 摘要：notes/aiAction {request}(apply:false) → 结果经 notes/update(reason:'ai') 写回并产生修订", async () => {
    const { mock, store } = setup({ store: { autoSaveMs: 60000 } });
    await screen.findByTestId("notes-editor");
    fireEvent.click(screen.getByTestId("notes-ai-summarize"));
    await waitFor(() => {
      expect(screen.getByTestId("notes-ai-applied")).toBeTruthy();
    });
    // 1) aiAction 请求形状
    const aiCall = mock.calls.find((c) => c.ns === "notes" && c.method === "aiAction");
    expect(Object.keys(aiCall?.args ?? {})).toEqual(["request"]);
    const req = asObj(aiCall?.args["request"]);
    expect(req["action"]).toBe("summarize");
    expect(req["noteId"]).toBe("n1");
    expect(req["apply"]).toBe(false);
    expect(req["contentMd"]).toContain("第一步：安装");
    // 2) 写回走 notes/update（reason:'ai'）
    const write = mock.calls.find(
      (c) => c.ns === "notes" && c.method === "update" && asObj(c.args["patch"])["reason"] === "ai"
    );
    expect(asObj(write?.args["patch"])["contentMd"]).toBe("## 摘要\n\n- 要点一\n");
    expect(store.notes.find((n) => n.id === "n1")?.contentMd).toBe("## 摘要\n\n- 要点一\n");
    // 3) 编辑器回填新内容、状态已保存、修订刷新
    expect((screen.getByTestId("notes-editor") as HTMLTextAreaElement).value).toBe(
      "## 摘要\n\n- 要点一\n"
    );
    expect(screen.getByTestId("notes-save-status").getAttribute("data-state")).toBe("saved");
    await waitFor(() => {
      expect(store.revisions.some((r) => r.noteId === "n1" && r.reason === "ai")).toBe(true);
    });
    expect(screen.getByTestId("notes-ai-result").getAttribute("data-outcome")).toBe("applied");
    // 4) AI 写回不会触发额外的普通自动保存
    expect(
      mock.calls.filter(
        (c) =>
          c.ns === "notes" && c.method === "update" && asObj(c.args["patch"])["reason"] === "edit"
      ).length
    ).toBe(0);
  });

  it("AI 续写：结果追加在原正文末尾并附带可选 instruction / targetLang", async () => {
    const { mock, store } = setup({ store: { autoSaveMs: 60000 } });
    await screen.findByTestId("notes-editor");
    fireEvent.change(screen.getByTestId("notes-ai-instruction"), {
      target: { value: "写得更具体" },
    });
    fireEvent.click(screen.getByTestId("notes-ai-continue"));
    await waitFor(() => {
      expect(screen.getByTestId("notes-ai-applied")).toBeTruthy();
    });
    const req = asObj(mock.calls.find((c) => c.method === "aiAction")?.args["request"]);
    expect(req["action"]).toBe("continue");
    expect(req["instruction"]).toBe("写得更具体");
    const content = store.notes.find((n) => n.id === "n1")?.contentMd ?? "";
    expect(content.endsWith("参见 [[索引]]。\n\n继续写下去的一段。\n")).toBe(true);
    expect(content.startsWith("# 部署手册\n\n第一步：安装。")).toBe(true);
    // 翻译：携带 targetLang
    fireEvent.change(screen.getByTestId("notes-ai-target-lang"), { target: { value: "en" } });
    fireEvent.click(screen.getByTestId("notes-ai-translate"));
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.method === "aiAction").length).toBe(2);
    });
    const req2 = asObj(mock.calls.filter((c) => c.method === "aiAction")[1]?.args["request"]);
    expect(req2["targetLang"]).toBe("en");
    await waitFor(() => {
      expect((screen.getByTestId("notes-editor") as HTMLTextAreaElement).value).toBe(
        "Translated body.\n"
      );
    });
  });

  it("AI 提取待办：列出 todos，「全部写入待办」逐条 todo/create {input}", async () => {
    const { mock, store } = setup({ store: { autoSaveMs: 60000 } });
    await screen.findByTestId("notes-editor");
    fireEvent.click(screen.getByTestId("notes-ai-todos"));
    await screen.findByTestId("notes-ai-todos-result");
    expect(screen.getByTestId("notes-ai-todo-0").textContent).toBe("写周报");
    expect(screen.getByTestId("notes-ai-todo-1").textContent).toBe("预约周会");
    // 提取待办不写回笔记正文
    expect(mock.calls.some((c) => c.method === "update")).toBe(false);
    fireEvent.click(screen.getByTestId("notes-ai-todos-add-all"));
    await waitFor(() => {
      expect(store.todos).toHaveLength(2);
    });
    expect(store.todos).toEqual([
      { title: "写周报" },
      { title: "预约周会", dueAt: "2027-02-01T09:00:00.000Z" },
    ]);
    const todoCalls = mock.calls.filter((c) => c.ns === "todo" && c.method === "create");
    expect(todoCalls.map((c) => c.args)).toEqual([
      { input: { title: "写周报" } },
      { input: { title: "预约周会", dueAt: "2027-02-01T09:00:00.000Z" } },
    ]);
    expect(screen.getByTestId("notes-notice").textContent).toContain("已写入 2 条待办");
    // 全部写入后不再显示「全部写入待办」按钮，单条按钮标记为已写入
    expect(screen.queryByTestId("notes-ai-todos-add-all")).toBeNull();
    expect((screen.getByTestId("notes-ai-todo-add-0") as HTMLButtonElement).disabled).toBe(true);
  });

  it("AI 问答：携带 question，展示回答且不写回正文", async () => {
    const { mock } = setup({ store: { autoSaveMs: 60000 } });
    await screen.findByTestId("notes-editor");
    fireEvent.change(screen.getByTestId("notes-ai-question"), {
      target: { value: "第一步做什么？" },
    });
    fireEvent.click(screen.getByTestId("notes-ai-qa"));
    await screen.findByTestId("notes-ai-answer");
    const req = asObj(mock.calls.find((c) => c.method === "aiAction")?.args["request"]);
    expect(req["action"]).toBe("qa");
    expect(req["question"]).toBe("第一步做什么？");
    expect(screen.getByTestId("notes-ai-answer").textContent).toContain("回答：第一步是安装。");
    expect(mock.calls.some((c) => c.method === "update")).toBe(false);
    expect(screen.getByTestId("notes-ai-result").getAttribute("data-outcome")).toBe("qa");
  });

  it("AI 错误：notes/llm-unavailable 显示错误码与「去模型与服务商」CTA，不写回", async () => {
    const { mock, navigate, store } = setup({
      store: {
        autoSaveMs: 60000,
        aiError: { code: "notes/llm-unavailable", message: "未配置可用的辅助模型" },
      },
    });
    await screen.findByTestId("notes-editor");
    fireEvent.click(screen.getByTestId("notes-ai-summarize"));
    const err = await screen.findByTestId("notes-ai-error");
    expect(err.getAttribute("data-error-kind")).toBe("llmUnavailable");
    expect(err.getAttribute("data-error-code")).toBe("notes/llm-unavailable");
    expect(screen.getByTestId("notes-ai-error-code").textContent).toContain(
      "notes/llm-unavailable"
    );
    fireEvent.click(screen.getByTestId("notes-ai-error-go-models"));
    expect(navigate).toHaveBeenCalledWith("#/models");
    expect(mock.calls.some((c) => c.method === "update")).toBe(false);
    expect(store.notes.find((n) => n.id === "n1")?.contentMd).toContain("第一步：安装");
  });
});
