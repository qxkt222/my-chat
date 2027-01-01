// src/panels/notes/api.test.ts — `notes`（+ `todo/create`）wire 实参形状钉死（W9-A；node 环境）。
// 依据：docs/kernel-namespaces.md §notes / §todo「wire args（顺序）」表 + sidecar/plugins/kernel-notes/src/index.ts
// 与 kernel-tests/w6-notes-todo-rss.test.mjs 的真实 RPC 调用。args 顶层键必须逐字等于文档 wire args，
// 否则 gateway 返回 gateway/arguments-invalid。本文件逐端点断言：ns / method / 顶层键 / 负载。

import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue, KernelClient, KernelEvent } from "@/kernel/types";
import * as api from "./api";

interface Recorded {
  ns: string;
  method: string;
  args: JsonObject;
}

function createRecorder(responses: Record<string, JsonValue>): {
  kernel: KernelClient;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const kernel: KernelClient = {
    async rpc<T = JsonValue>(ns: string, method: string, args: JsonObject = {}): Promise<T> {
      calls.push({ ns, method, args });
      const key = `${ns}/${method}`;
      if (!(key in responses)) throw new Error(`no canned response: ${key}`);
      return responses[key] as T;
    },
    stream() {
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<JsonValue> {
          await Promise.resolve();
        },
      };
    },
    events(): AsyncIterable<KernelEvent> {
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<KernelEvent> {
          await Promise.resolve();
        },
      };
    },
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return { kernel, calls };
}

const NOTE = {
  id: "note-1",
  title: "部署手册",
  contentMd: "# 部署手册\n\n第一步：安装。",
  folderId: "folder-1",
  tags: ["ops"],
  pinned: true,
  favorite: false,
  links: ["索引"],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  deletedAt: null,
};

function responses(): Record<string, JsonValue> {
  return {
    "notes/list": { notes: [{ ...NOTE, excerpt: "部署", size: 16 }], total: 1 },
    "notes/get": {
      note: NOTE,
      links: [
        { target: "索引", id: "note-2", title: "索引", missing: false },
        { target: "缺失", id: null, title: null, missing: true },
      ],
      backlinks: [{ id: "note-3", title: "来源", excerpt: "参见部署手册" }],
    },
    "notes/create": { note: { ...NOTE, id: "note-new", title: "未命名笔记", contentMd: "" } },
    "notes/update": { note: { ...NOTE, contentMd: "# 新正文" }, revisionId: "rev-2" },
    "notes/delete": { deleted: true, permanent: false },
    "notes/append": { note: NOTE, created: false, appended: true, revisionId: "rev-3" },
    "notes/search": {
      query: "部署",
      results: [
        {
          id: "note-1",
          title: "部署手册",
          folderId: "folder-1",
          tags: ["ops"],
          pinned: true,
          updatedAt: "2026-01-02T00:00:00.000Z",
          score: 1.5,
          snippet: "…部署…",
        },
      ],
      total: 1,
      tookMs: 1.2,
    },
    "notes/backlinks": {
      id: "note-1",
      title: "部署手册",
      links: [],
      backlinks: [{ id: "note-3", title: "来源", excerpt: "x" }],
    },
    "notes/export": { files: [{ path: "docs/部署手册.md", content: "# 部署手册" }], count: 1 },
    "notes/import": {
      imported: 1,
      updated: 0,
      skipped: 0,
      foldersCreated: 1,
      notes: [{ ...NOTE, excerpt: "", size: 5 }],
    },
    "notes/revisions": {
      noteId: "note-1",
      revisions: [
        {
          id: "rev-1",
          noteId: "note-1",
          title: "部署手册",
          createdAt: "2026-01-01T00:00:00.000Z",
          reason: "edit",
          size: 10,
        },
      ],
      total: 1,
    },
    "notes/restore": {
      note: { ...NOTE, contentMd: "# 旧版" },
      revisionId: "rev-9",
      restoredFrom: "rev-1",
    },
    "notes/listFolders": {
      folders: [
        { id: "folder-1", name: "docs", parentId: null, order: 1, createdAt: "t", updatedAt: "t" },
      ],
    },
    "notes/createFolder": {
      folder: {
        id: "folder-2",
        name: "日志",
        parentId: null,
        order: 2,
        createdAt: "t",
        updatedAt: "t",
      },
    },
    "notes/updateFolder": {
      folder: {
        id: "folder-1",
        name: "docs-v2",
        parentId: null,
        order: 1,
        createdAt: "t",
        updatedAt: "t",
      },
    },
    "notes/deleteFolder": { deleted: true, deletedFolders: 1, movedNotes: 2, deletedNotes: 0 },
    "notes/dailyNote": {
      note: { ...NOTE, id: "daily-2027-01-01", title: "2027-01-01", contentMd: "# 2027-01-01\n\n" },
      created: true,
    },
    "notes/getSettings": { dailyTemplate: "# {{date}}\n\n", autoSaveMs: 800, welcomeSeeded: true },
    "notes/setGlobal": { dailyTemplate: "## {{date}}\n", autoSaveMs: 1200, welcomeSeeded: true },
    "notes/stats": {
      notes: 3,
      deleted: 1,
      folders: 2,
      revisions: 4,
      bytes: 100,
      tags: [{ tag: "ops", count: 2 }],
      indexed: true,
      indexSize: 3,
    },
    "notes/aiAction": {
      action: "summarize",
      text: "摘要正文",
      applied: false,
      route: { provider: "ai", model: "m1" },
    },
    "todo/create": { task: { id: "task-1", title: "跟进" } },
  };
}

describe("notes api · wire 形状", () => {
  it("listNotes → notes/list {options}（空选项 / 文件夹 / 标签）", async () => {
    const { kernel, calls } = createRecorder(responses());
    const rows = await api.listNotes(kernel);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe("部署手册");
    expect(rows[0]?.pinned).toBe(true);
    await api.listNotes(kernel, { folderId: "folder-1" });
    await api.listNotes(kernel, { tag: "ops", includeDeleted: true });
    expect(calls.map((c) => [c.ns, c.method, Object.keys(c.args).sort()])).toEqual([
      ["notes", "list", ["options"]],
      ["notes", "list", ["options"]],
      ["notes", "list", ["options"]],
    ]);
    expect(calls[0]?.args["options"]).toEqual({});
    expect(calls[1]?.args["options"]).toEqual({ folderId: "folder-1" });
    expect(calls[2]?.args["options"]).toEqual({ tag: "ops", includeDeleted: true });
  });

  it("getNote → notes/get {id}，links/backlinks 归一", async () => {
    const { kernel, calls } = createRecorder(responses());
    const detail = await api.getNote(kernel, "note-1");
    expect(detail?.note.contentMd).toContain("部署手册");
    expect(detail?.links).toEqual([
      { target: "索引", id: "note-2", title: "索引", missing: false },
      { target: "缺失", id: null, title: null, missing: true },
    ]);
    expect(detail?.backlinks).toEqual([{ id: "note-3", title: "来源", excerpt: "参见部署手册" }]);
    expect(calls).toEqual([{ ns: "notes", method: "get", args: { id: "note-1" } }]);
  });

  it("createNote / updateNote / deleteNote → {input} / {id,patch} / {id,permanent}", async () => {
    const { kernel, calls } = createRecorder(responses());
    await api.createNote(kernel, {
      title: "新",
      contentMd: "# x",
      folderId: "folder-1",
      tags: ["a"],
    });
    await api.updateNote(kernel, "note-1", { contentMd: "# 新正文", reason: "ai" });
    await api.deleteNote(kernel, "note-1");
    await api.deleteNote(kernel, "note-1", true);
    expect(calls[0]).toEqual({
      ns: "notes",
      method: "create",
      args: { input: { title: "新", contentMd: "# x", folderId: "folder-1", tags: ["a"] } },
    });
    expect(calls[1]).toEqual({
      ns: "notes",
      method: "update",
      args: { id: "note-1", patch: { contentMd: "# 新正文", reason: "ai" } },
    });
    expect(calls[2]).toEqual({
      ns: "notes",
      method: "delete",
      args: { id: "note-1", permanent: false },
    });
    expect(calls[3]).toEqual({
      ns: "notes",
      method: "delete",
      args: { id: "note-1", permanent: true },
    });
    // update 的回包：revisionId 为字符串
    const upd = await api.updateNote(kernel, "note-1", { title: "t" });
    expect(upd.revisionId).toBe("rev-2");
    expect(upd.note.contentMd).toBe("# 新正文");
  });

  it("appendNote / searchNotes / backlinksOf → 顶层键与 payload 逐字一致", async () => {
    const { kernel, calls } = createRecorder(responses());
    const app = await api.appendNote(kernel, "部署手册", "追加一段", { reason: "edit" });
    expect(app.appended).toBe(true);
    const sr = await api.searchNotes(kernel, "部署", { limit: 50 });
    expect(sr.total).toBe(1);
    expect(sr.results[0]?.snippet).toBe("…部署…");
    expect(sr.results[0]?.score).toBe(1.5);
    await api.backlinksOf(kernel, "note-1");
    expect(calls[0]).toEqual({
      ns: "notes",
      method: "append",
      args: { noteId: "部署手册", text: "追加一段", options: { reason: "edit" } },
    });
    expect(calls[1]).toEqual({
      ns: "notes",
      method: "search",
      args: { query: "部署", options: { limit: 50 } },
    });
    expect(calls[1] && Object.keys(calls[1].args).sort()).toEqual(["options", "query"]);
    expect(calls[2]).toEqual({ ns: "notes", method: "backlinks", args: { id: "note-1" } });
  });

  it("exportNotes / importNotes → notes/export {options} · notes/import {input}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const exp = await api.exportNotes(kernel, { folderId: "folder-1" });
    expect(exp.count).toBe(1);
    expect(exp.files[0]?.path).toBe("docs/部署手册.md");
    const imp = await api.importNotes(kernel, {
      files: [{ path: "a.md", content: "# A" }],
      folderId: null,
    });
    expect(imp.imported).toBe(1);
    expect(imp.foldersCreated).toBe(1);
    expect(calls[0]).toEqual({
      ns: "notes",
      method: "export",
      args: { options: { folderId: "folder-1" } },
    });
    expect(calls[1]).toEqual({
      ns: "notes",
      method: "import",
      args: { input: { files: [{ path: "a.md", content: "# A" }], folderId: null } },
    });
  });

  it("revisions / restore → {noteId,options} · {noteId,revisionId}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const list = await api.listRevisions(kernel, "note-1", { limit: 20 });
    expect(list.revisions[0]?.reason).toBe("edit");
    const restored = await api.restoreRevision(kernel, "note-1", "rev-1");
    expect(restored.restoredFrom).toBe("rev-1");
    expect(restored.note.contentMd).toBe("# 旧版");
    expect(calls[0]).toEqual({
      ns: "notes",
      method: "revisions",
      args: { noteId: "note-1", options: { limit: 20 } },
    });
    expect(calls[1]).toEqual({
      ns: "notes",
      method: "restore",
      args: { noteId: "note-1", revisionId: "rev-1" },
    });
  });

  it("aiAction → notes/aiAction {request}（apply:false；不写回）", async () => {
    const { kernel, calls } = createRecorder(responses());
    const res = await api.runAiAction(kernel, {
      action: "summarize",
      noteId: "note-1",
      contentMd: "# 正文",
      apply: false,
    });
    expect(res.text).toBe("摘要正文");
    expect(res.applied).toBe(false);
    expect(res.route).toEqual({ provider: "ai", model: "m1" });
    expect(res.todos).toEqual([]);
    expect(calls[0]).toEqual({
      ns: "notes",
      method: "aiAction",
      args: {
        request: { action: "summarize", noteId: "note-1", contentMd: "# 正文", apply: false },
      },
    });
  });

  it("提取待办 → todo/create {input}（只透传 title / dueAt）", async () => {
    const { kernel, calls } = createRecorder(responses());
    const id = await api.createTodo(kernel, { title: "跟进", dueAt: "2027-01-02T00:00:00.000Z" });
    expect(id).toBe("task-1");
    expect(calls[0]).toEqual({
      ns: "todo",
      method: "create",
      args: { input: { title: "跟进", dueAt: "2027-01-02T00:00:00.000Z" } },
    });
  });

  it("文件夹：listFolders {} / createFolder {input} / updateFolder {id,patch} / deleteFolder {id,options}", async () => {
    const { kernel, calls } = createRecorder(responses());
    expect((await api.listFolders(kernel))[0]?.name).toBe("docs");
    expect((await api.createFolder(kernel, { name: "日志", parentId: null })).id).toBe("folder-2");
    expect((await api.updateFolder(kernel, "folder-1", { name: "docs-v2" })).name).toBe("docs-v2");
    expect(await api.deleteFolder(kernel, "folder-1", { strategy: "move" })).toEqual({
      deleted: true,
      deletedFolders: 1,
      movedNotes: 2,
      deletedNotes: 0,
    });
    expect(calls).toEqual([
      { ns: "notes", method: "listFolders", args: {} },
      { ns: "notes", method: "createFolder", args: { input: { name: "日志", parentId: null } } },
      { ns: "notes", method: "updateFolder", args: { id: "folder-1", patch: { name: "docs-v2" } } },
      {
        ns: "notes",
        method: "deleteFolder",
        args: { id: "folder-1", options: { strategy: "move" } },
      },
    ]);
  });

  it("dailyNote {date} / getSettings {} / setGlobal {patch} / stats {}", async () => {
    const { kernel, calls } = createRecorder(responses());
    const daily = await api.dailyNote(kernel, "2027-01-01");
    expect(daily.created).toBe(true);
    expect(daily.note.id).toBe("daily-2027-01-01");
    expect((await api.getSettings(kernel)).autoSaveMs).toBe(800);
    expect((await api.setGlobal(kernel, { autoSaveMs: 1200 })).autoSaveMs).toBe(1200);
    const st = await api.stats(kernel);
    expect(st.tags).toEqual([{ tag: "ops", count: 2 }]);
    expect(calls).toEqual([
      { ns: "notes", method: "dailyNote", args: { date: "2027-01-01" } },
      { ns: "notes", method: "getSettings", args: {} },
      { ns: "notes", method: "setGlobal", args: { patch: { autoSaveMs: 1200 } } },
      { ns: "notes", method: "stats", args: {} },
    ]);
  });

  it("runAiAction 归一：todos 数组（容忍非对象/空白项）", async () => {
    const canned = {
      action: "extractTodos",
      text: "[]",
      applied: false,
      todos: [
        { title: "写周报", dueAt: null },
        { title: "  " },
        "bad",
        { title: "开会", dueAt: "2027-02-01T09:00:00.000Z" },
      ],
    };
    const { kernel } = createRecorder({ "notes/aiAction": canned });
    const res = await api.runAiAction(kernel, {
      action: "extractTodos",
      noteId: "note-1",
      apply: false,
    });
    expect(res.todos).toEqual([
      { title: "写周报", dueAt: null },
      { title: "开会", dueAt: "2027-02-01T09:00:00.000Z" },
    ]);
  });
});
