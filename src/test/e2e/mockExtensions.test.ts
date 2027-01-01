// src/test/e2e/mockExtensions.test.ts — mockKernel / mockHost 的 W9-I 扩展自测。
// 覆盖：useDefaults 开关（缺省关闭保持 mock/not-found 既有行为）、empty/seeded 两态的代表性 ns 应答与写操作回写、
//   DSH 原生 ns 的合理默认返回、createMockServices 默认启用开箱应答表、mockHost 新增可选项。
import { describe, expect, it } from "vitest";
import { createMockHost } from "@/test/mockHost";
import { createMockKernel, createMockServices } from "@/test/mockKernel";

describe("mockKernel.useDefaults（W9-I 开箱应答表）", () => {
  it("缺省关闭：未注册方法仍抛 mock/not-found；显式 handler 永远优先于默认表", async () => {
    const off = createMockKernel();
    await expect(off.client.rpc("notes", "list", { options: {} })).rejects.toMatchObject({
      code: "mock/not-found",
    });
    const on = createMockKernel({
      useDefaults: "seeded",
      rpc: { "notes/list": { notes: [], total: 0 } },
    });
    expect(await on.client.rpc("notes", "list", { options: {} })).toEqual({ notes: [], total: 0 });
    on.handle("todo", "list", { tasks: [], total: 0 });
    expect(await on.client.rpc("todo", "list", { options: {} })).toEqual({ tasks: [], total: 0 });
  });

  it("empty 模式：各域空态（notes/todo/rss/music/video/gallery/companion/workflows）", async () => {
    const k = createMockKernel({ useDefaults: "empty" });
    const rpc = <T = unknown>(ns: string, method: string, args: Record<string, unknown> = {}) =>
      k.client.rpc<T>(ns, method, args as never);
    expect(await rpc("notes", "list", { options: {} })).toEqual({ notes: [], total: 0 });
    expect(await rpc("notes", "listFolders")).toEqual({ folders: [] });
    expect(await rpc("todo", "list", { options: {} })).toEqual({ tasks: [], total: 0 });
    expect(await rpc("todo", "listProjects")).toEqual({ projects: [] });
    expect(await rpc("workflows", "list")).toEqual({ workflows: [], total: 0 });
    expect(await rpc("rss", "listFeeds")).toEqual({ feeds: [], total: 0 });
    expect(await rpc("rss", "listItems", { options: {} })).toMatchObject({ items: [], total: 0 });
    expect(await rpc("music", "listLibraryRoots")).toEqual([]);
    expect(await rpc("music", "listTracks", { options: {} })).toEqual([]);
    expect(await rpc("music", "getPlayerState")).toMatchObject({ current: null, paused: true });
    expect(await rpc("video", "list", { options: {} })).toEqual([]);
    expect(await rpc("gallery", "list", { options: {} })).toMatchObject({ items: [], total: 0 });
    expect(await rpc("gallery", "listTags")).toEqual([]);
    expect(await rpc("gallery", "listAlbums")).toEqual([]);
    expect(await rpc("gallery", "listTrash")).toEqual([]);
    expect(await rpc("companion", "list")).toEqual({ companions: [], total: 0 });
    expect(await rpc("companion", "getSettings")).toMatchObject({
      settings: { dailyAffinityCap: 30 },
    });
    expect(await rpc("memory", "list")).toEqual({ memories: [], total: 0 });
  });

  it("seeded 模式：数据态 + 写操作落在表内 store（create → list 可见；update/delete/收藏切换）", async () => {
    const k = createMockKernel({ useDefaults: "seeded" });
    const rpc = <T = unknown>(ns: string, method: string, args: Record<string, unknown> = {}) =>
      k.client.rpc<T>(ns, method, args as never);

    const notes = await rpc<{ notes: Array<{ id: string }>; total: number }>("notes", "list", {
      options: {},
    });
    expect(notes.total).toBe(2);
    const created = await rpc<{ note: { id: string; title: string } }>("notes", "create", {
      input: { title: "新笔记" },
    });
    expect(created.note.title).toBe("新笔记");
    expect(created.note.id).not.toBe("n-1");
    const afterCreate = await rpc<{ notes: Array<{ id: string }> }>("notes", "list", {
      options: {},
    });
    expect(afterCreate.notes.some((n) => n.id === created.note.id)).toBe(true);
    const updated = await rpc<{ note: { title: string }; revisionId: string }>("notes", "update", {
      id: created.note.id,
      patch: { title: "改过的标题" },
    });
    expect(updated.note.title).toBe("改过的标题");
    expect(typeof updated.revisionId).toBe("string");

    const todoCreated = await rpc<{ task: { id: string; title: string } }>("todo", "create", {
      input: { title: "写周报" },
    });
    expect(todoCreated.task.title).toBe("写周报");
    const done = await rpc<{ task: { status: string }; nextTask: null }>("todo", "complete", {
      id: todoCreated.task.id,
      options: {},
    });
    expect(done.task.status).toBe("done");
    expect(done.nextTask).toBeNull();

    // 搜索：按标题/正文过滤（notes/search 服务 @ 引用源与命令面板）
    const searched = await rpc<{ results: Array<{ id: string }>; total: number }>(
      "notes",
      "search",
      { query: "项目", options: { limit: 10 } }
    );
    expect(searched.results.map((r) => r.id)).toContain("n-2");

    // 收藏切换 / 回收站往返（gallery）
    await rpc("gallery", "setFavorite", { id: "asset-1", favorite: true });
    expect(await rpc("gallery", "get", { id: "asset-1" })).toMatchObject({ favorite: true });
    const trashed = await rpc<{ trashed: number }>("gallery", "deleteAssets", {
      ids: ["asset-1"],
    });
    expect(trashed.trashed).toBe(1);
    expect(await rpc("gallery", "list", { options: {} })).toMatchObject({ total: 0 });
    expect(await rpc("gallery", "listTrash")).toHaveLength(1);
    await rpc("gallery", "restoreAssets", { ids: ["asset-1"] });
    expect(await rpc("gallery", "list", { options: {} })).toMatchObject({ total: 1 });

    // 扫描文件夹：根目录入列、空库补一首示例曲
    expect(await rpc("music", "listLibraryRoots")).toEqual(["C:/mock/music"]);
    const scan = await rpc<{ added: number }>("music", "scanFolder", {
      folder: "C:/mock/music",
      options: {},
    });
    expect(scan.added).toBe(0);
  });

  it("DSH 原生 ns 有合理默认返回（session / permissionPresets / agentPresets / llm / workspace / terminal / directoryPicker / job / characters / memory）", async () => {
    const k = createMockKernel({ useDefaults: "seeded" });
    const rpc = <T = unknown>(ns: string, method: string, args: Record<string, unknown> = {}) =>
      k.client.rpc<T>(ns, method, args as never);
    expect(
      await rpc<{ items: Array<{ sessionId: string }> }>("session", "list", { _request: {} })
    ).toMatchObject({ items: [{ sessionId: "s-e2e-1" }] });
    expect(
      await rpc("session", "create", { request: { agentPreset: "mychat-code" } })
    ).toMatchObject({
      sessionId: "s-e2e-1",
      agentPreset: "mychat-code",
    });
    expect(await rpc("session", "prompt", { request: {} })).toEqual({ accepted: true });
    expect(await rpc("session", "wait", { request: {} })).toMatchObject({ reason: "idle" });
    expect(await rpc<{ options: unknown[] }>("permissionPresets", "catalog")).toMatchObject({
      defaultPreset: "ask",
    });
    expect(await rpc<{ presets: unknown[] }>("agentPresets", "list")).toMatchObject({
      presets: expect.any(Array),
    });
    expect(await rpc("llm", "listProviders")).toHaveLength(1);
    expect(await rpc("directoryPicker", "pick")).toBe("C:/mock/com.my-chat/v6/workspace");
    expect(await rpc("workspace", "create", { request: { path: "D:/repo" } })).toMatchObject({
      workspace: { path: "D:/repo", title: "repo" },
      created: true,
    });
    expect(
      await rpc("workspaceFiles", "list", {
        location: { path: "C:/mock/com.my-chat/v6/workspace" },
      })
    ).toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ name: "README.md" })]),
    });
    expect(
      await rpc("workspaceFiles", "read", { location: { path: "C:/x/README.md" } })
    ).toMatchObject({
      eof: true,
      offset: 1,
    });
    expect(await rpc("terminal", "list", { sessionId: "s-e2e-1" })).toEqual([]);
    expect(
      await rpc("terminal", "create", { agentId: "s-e2e-1", request: { id: "term-1" } })
    ).toMatchObject({
      id: "term-1",
    });
    expect(await rpc("job", "kill", { request: { sessionId: "s", jobId: "j" } })).toEqual({
      outcome: "requested",
    });
    expect(await rpc("characters", "list")).toMatchObject([{ id: "card-1" }]);
    expect(await rpc("memory", "list")).toMatchObject({ total: 2 });
  });

  it("默认流：workspace/follow 基线与 job/list 空帧；createMockServices 自建 kernel 默认启用应答表", async () => {
    const k = createMockKernel({ useDefaults: "seeded" });
    const frames: unknown[] = [];
    for await (const f of k.client.stream("workspace", "follow", {})) frames.push(f);
    expect(frames).toMatchObject([{ type: "baseline" }]);
    const jobs: unknown[] = [];
    for await (const f of k.client.stream("job", "list", { request: { sessionId: "s" } }))
      jobs.push(f);
    expect(jobs).toEqual([{ type: "rows", jobs: [] }]);

    const mock = createMockServices();
    expect(await mock.kernel.client.rpc("notes", "list", { options: {} })).toEqual({
      notes: [],
      total: 0,
    });
    // 显式关闭仍可回到「未注册即抛」
    const strict = createMockServices({ kernelOptions: { useDefaults: false } });
    await expect(strict.kernel.client.rpc("notes", "list", { options: {} })).rejects.toMatchObject({
      code: "mock/not-found",
    });
  });
});

describe("mockHost 新增可选项（W9-I）", () => {
  it("transcribeResult / whisperStatus / extractedText / ocrText / clipboardImage 可注入且有缺省值", async () => {
    const def = createMockHost();
    expect(await def.host.components.transcribe("a.wav")).toBe("");
    expect(await def.host.components.whisperStatus()).toEqual({ installed: false });
    expect(await def.host.docs.extractDocumentText("a.pdf")).toBe("");
    expect(await def.host.docs.ocrImage("a.png")).toBe("");
    expect(await def.host.clipboard.readImage()).toBeNull();

    const custom = createMockHost({
      transcribeResult: "你好世界",
      whisperStatus: { installed: true },
      extractedText: "PDF 文本",
      ocrText: "图片文字",
      clipboardImage: "iVBORw0KGgo=",
    });
    expect(await custom.host.components.transcribe("a.wav")).toBe("你好世界");
    expect(await custom.host.components.whisperStatus()).toEqual({ installed: true });
    expect(await custom.host.docs.extractDocumentText("a.pdf")).toBe("PDF 文本");
    expect(await custom.host.docs.ocrImage("a.png")).toBe("图片文字");
    expect(await custom.host.clipboard.readImage()).toBe("iVBORw0KGgo=");
    expect(custom.calls.some((c) => c.api === "components" && c.method === "whisperStatus")).toBe(
      true
    );
    custom.reset();
    expect(await custom.host.clipboard.readImage()).toBe("iVBORw0KGgo=");
  });
});
