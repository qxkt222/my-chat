// panels/code/code.logic.test.ts — 代码/终端面板纯函数测试（node 环境；W9-D）。
import { describe, expect, it } from "vitest";
import {
  CODE_AGENT_PRESET,
  applyWorkspaceFollow,
  applyWriteRecipe,
  basename,
  buildFileContextBlock,
  buildWorkspaceOptions,
  changeKindKey,
  changeSourceKey,
  clipFileContext,
  errorParts,
  formatError,
  isAbsolutePath,
  isProbablyBinary,
  isWriteToolName,
  jobStatusKey,
  joinAbs,
  joinRel,
  languageForPath,
  normPathKey,
  normalizeJob,
  normalizeNodeType,
  normalizeTerminalInfo,
  parentRel,
  quickPromptKey,
  rankQuickHits,
  relFromAbs,
  roleLabelKey,
  sortTreeEntries,
  terminalStateKey,
  terminalStatusFromInfo,
  toolCallPaths,
  upsertChange,
  writePreviewRecipe,
} from "./logic";
import type { ChangeRow, RegisteredWorkspace } from "./types";

describe("路径与语言", () => {
  it("isAbsolutePath / basename / joinAbs / joinRel / parentRel / relFromAbs", () => {
    expect(isAbsolutePath("D:\\proj")).toBe(true);
    expect(isAbsolutePath("C:/proj")).toBe(true);
    expect(isAbsolutePath("/home/x")).toBe(true);
    expect(isAbsolutePath("relative/x")).toBe(false);
    expect(isAbsolutePath("")).toBe(false);

    expect(basename("src/main.ts")).toBe("main.ts");
    expect(basename("C:\\a\\b\\c.txt")).toBe("c.txt");
    expect(basename("dir/")).toBe("dir");

    expect(joinAbs("C:\\root", "src/main.ts")).toBe("C:\\root\\src\\main.ts");
    expect(joinAbs("C:/root", "src/main.ts")).toBe("C:/root/src/main.ts");
    expect(joinAbs("C:/root/", "")).toBe("C:/root");
    expect(joinRel("", "a.ts")).toBe("a.ts");
    expect(joinRel("src", "a.ts")).toBe("src/a.ts");
    expect(parentRel("src/ui/a.ts")).toBe("src/ui");
    expect(parentRel("a.ts")).toBe("");

    expect(normPathKey("D:\\Proj\\App\\")).toBe("d:/proj/app");
    expect(relFromAbs("C:/root", "C:/root/src/a.ts")).toBe("src/a.ts");
    expect(relFromAbs("C:/root", "C:/root")).toBe("");
    expect(relFromAbs("C:/root", "C:/rooted/a.ts")).toBeNull();
    expect(relFromAbs("C:/root", "C:/other/a.ts")).toBeNull();
  });

  it("languageForPath 覆盖已装 lang-* 包", () => {
    expect(languageForPath("a.js")).toBe("js");
    expect(languageForPath("a.mjs")).toBe("js");
    expect(languageForPath("a.jsx")).toBe("jsx");
    expect(languageForPath("a.ts")).toBe("ts");
    expect(languageForPath("a.tsx")).toBe("tsx");
    expect(languageForPath("package.json")).toBe("json");
    expect(languageForPath("x.module.css")).toBe("css");
    expect(languageForPath("index.html")).toBe("html");
    expect(languageForPath("README.md")).toBe("markdown");
    expect(languageForPath("tool.py")).toBe("python");
    expect(languageForPath("Makefile")).toBe("plain");
    expect(languageForPath(".gitignore")).toBe("plain");
    expect(CODE_AGENT_PRESET).toBe("mychat-code");
  });

  it("isProbablyBinary 识别 NUL 字节", () => {
    expect(isProbablyBinary("hello\nworld")).toBe(false);
    expect(isProbablyBinary("PNG\u0000data")).toBe(true);
  });
});

describe("错误归一", () => {
  it("errorParts / formatError 保留内核错误码", () => {
    const err = Object.assign(new Error("outside"), { code: "workspace-file/outside-workspace" });
    expect(errorParts(err)).toEqual({
      code: "workspace-file/outside-workspace",
      message: "outside",
    });
    expect(formatError(errorParts(err))).toBe("workspace-file/outside-workspace: outside");
    expect(errorParts("plain")).toEqual({ code: "", message: "plain" });
    expect(errorParts(42)).toEqual({ code: "", message: "42" });
    expect(formatError(null)).toBe("");
    expect(formatError({ code: "", message: "m" })).toBe("m");
  });
});

describe("workspace/follow 归约", () => {
  const ws = (id: string, path: string, title = id): RegisteredWorkspace => ({
    workspaceId: id,
    title,
    path,
    sessionIds: [],
    updatedAt: null,
  });

  it("baseline → upsert → order → remove → replace", () => {
    let items: RegisteredWorkspace[] = [];
    items = applyWorkspaceFollow(items, {
      type: "baseline",
      value: {
        items: [
          { workspaceId: "w1", path: "D:/a", title: "A", sessionIds: ["s1"] },
          { workspaceId: "w2", path: "D:/b", title: "B", sessionIds: [] },
        ],
      },
    });
    expect(items.map((w) => w.workspaceId)).toEqual(["w1", "w2"]);
    expect(items[0]?.sessionIds).toEqual(["s1"]);

    items = applyWorkspaceFollow(items, {
      type: "upsert",
      workspace: { workspaceId: "w3", path: "D:/c", title: "C", sessionIds: [] },
    });
    expect(items.map((w) => w.workspaceId)).toEqual(["w1", "w2", "w3"]);

    items = applyWorkspaceFollow(items, {
      type: "upsert",
      workspace: { workspaceId: "w2", path: "D:/b2", title: "B2", sessionIds: [] },
    });
    expect(items[1]?.path).toBe("D:/b2");
    expect(items).toHaveLength(3);

    items = applyWorkspaceFollow(items, { type: "order", workspaceIds: ["w3", "w1", "w2"] });
    expect(items.map((w) => w.workspaceId)).toEqual(["w3", "w1", "w2"]);

    items = applyWorkspaceFollow(items, { type: "remove", workspaceId: "w1" });
    expect(items.map((w) => w.workspaceId)).toEqual(["w3", "w2"]);

    // environment / archived / pinned 帧不影响工作区列表。
    const same = applyWorkspaceFollow(items, { type: "archived", archivedSessionIds: ["s1"] });
    expect(same).toEqual(items);

    items = applyWorkspaceFollow(items, {
      type: "replace",
      value: { items: [{ workspaceId: "w9", path: "D:/z", title: "Z", sessionIds: [] }] },
    });
    expect(items.map((w) => w.workspaceId)).toEqual(["w9"]);
    // 坏帧被容忍（忽略而非抛错）。
    expect(applyWorkspaceFollow(items, { type: "upsert", workspace: { workspaceId: "" } })).toEqual(
      items
    );
    expect(applyWorkspaceFollow(items, null)).toEqual(items);
  });

  it("buildWorkspaceOptions：本地默认工作区在前，与注册表同路径时合并为注册项", () => {
    const opts = buildWorkspaceOptions(
      [ws("w1", "D:/a", "A"), ws("w2", "C:\\root\\workspace", "同名")],
      "C:/root/workspace",
      "默认工作区"
    );
    expect(opts.map((o) => [o.path, o.title, o.registered])).toEqual([
      ["C:\\root\\workspace", "同名", true],
      ["D:/a", "A", true],
    ]);
    const localOnly = buildWorkspaceOptions(
      [ws("w1", "D:/a", "A")],
      "C:/root/workspace",
      "默认工作区"
    );
    expect(localOnly.map((o) => [o.path, o.registered])).toEqual([
      ["C:/root/workspace", false],
      ["D:/a", true],
    ]);
    expect(buildWorkspaceOptions([], null, "默认工作区")).toEqual([]);
  });
});

describe("文件树排序与快速打开排序", () => {
  it("sortTreeEntries：目录 → 文件 → 其它，同类名称不区分大小写", () => {
    const sorted = sortTreeEntries([
      { name: "b.ts", type: "file" as const },
      { name: "Zeta", type: "directory" as const },
      { name: "alpha", type: "directory" as const },
      { name: "A.ts", type: "file" as const },
      { name: "sock", type: "other" as const },
    ]);
    expect(sorted.map((e) => e.name)).toEqual(["alpha", "Zeta", "A.ts", "b.ts", "sock"]);
    expect(normalizeNodeType("directory")).toBe("directory");
    expect(normalizeNodeType("file")).toBe("file");
    expect(normalizeNodeType("symlink")).toBe("other");
    expect(normalizeNodeType(null)).toBe("other");
  });

  it("rankQuickHits：精确 > 前缀 > 名称包含 > 路径包含；空查询返回空", () => {
    const hits = [
      { rel: "docs/main-notes.md", name: "main-notes.md" },
      { rel: "src/main.ts", name: "main.ts" },
      { rel: "main", name: "main" },
      { rel: "a/maintenance.ts", name: "maintenance.ts" },
      { rel: "build/main.js", name: "main.js" },
    ];
    expect(rankQuickHits(hits, "").map((h) => h.rel)).toEqual([]);
    expect(rankQuickHits(hits, "main").map((h) => h.rel)).toEqual([
      "main",
      "src/main.ts",
      "build/main.js",
      "a/maintenance.ts",
      "docs/main-notes.md",
    ]);
    expect(rankQuickHits(hits, "main", 2).map((h) => h.rel)).toEqual(["main", "src/main.ts"]);
    expect(rankQuickHits(hits, "zzz")).toEqual([]);
  });
});

describe("终端 / 作业归一", () => {
  it("normalizeTerminalInfo / terminalStatusFromInfo", () => {
    const info = normalizeTerminalInfo({
      id: "term-1",
      title: "终端",
      shell: { path: "pwsh.exe", args: [], name: "pwsh" },
      cwd: "C:/w",
      cols: 100,
      rows: 30,
      state: "running",
      exitCode: null,
      origin: "user",
      control: "user",
    });
    expect(info).not.toBeNull();
    expect(info?.shellName).toBe("pwsh");
    expect(info?.cols).toBe(100);
    expect(info && terminalStatusFromInfo(info)).toBe("running");
    expect(normalizeTerminalInfo({ title: "无 id" })).toBeNull();
    expect(normalizeTerminalInfo(null)).toBeNull();
    expect(normalizeTerminalInfo({ id: "t", state: "exited" })).toMatchObject({
      cols: 80,
      rows: 24,
      state: "exited",
    });
  });

  it("normalizeJob：字段宽容 + 未知状态", () => {
    const job = normalizeJob({
      id: "job-1",
      kind: "bash",
      label: "npm test",
      status: "running",
      progress: "3/10",
      exitCode: 0,
    });
    expect(job).toMatchObject({ id: "job-1", status: "running", progress: "3/10", exitCode: 0 });
    expect(normalizeJob({ id: "job-2", status: "weird" })?.status).toBe("unknown");
    expect(normalizeJob({ id: "job-3" })?.label).toBe("job-3");
    expect(normalizeJob({ label: "no id" })).toBeNull();
    expect(normalizeJob("x")).toBeNull();
  });
});

describe("变更表合并", () => {
  const row = (
    path: string,
    kind: ChangeRow["kind"],
    sources: ChangeRow["sources"],
    at = 1
  ): ChangeRow => ({
    path,
    rel: path.replace(/\\/g, "/"),
    kind,
    sources,
    at,
  });

  it("upsertChange：同路径去重、来源并集、更具体的 kind 优先、移到最前", () => {
    let rows: ChangeRow[] = [];
    rows = upsertChange(rows, row("C:/w/a.ts", "changed", ["watch"], 1));
    rows = upsertChange(rows, row("c:\\w\\A.ts", "saved", ["editor"], 2));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "saved", at: 2, sources: ["watch", "editor"] });
    rows = upsertChange(rows, row("C:/w/b.ts", "ai", ["ai"], 3));
    expect(rows.map((r) => r.rel)).toEqual(["C:/w/b.ts", "c:/w/A.ts"]);
    rows = upsertChange(rows, row("C:/w/b.ts", "changed", ["watch"], 4));
    expect(rows[0]?.kind).toBe("ai"); // changed 不覆盖更具体的 kind
    expect(rows[0]?.sources).toEqual(["ai", "watch"]);
    rows = upsertChange(rows, row("C:/w/b.ts", "deleted", ["watch"], 5));
    expect(rows[0]?.kind).toBe("deleted");
    expect(rows).toHaveLength(2);
  });
});

describe("写文件工具调用的 diff 预览", () => {
  it("isWriteToolName / writePreviewRecipe / applyWriteRecipe", () => {
    expect(isWriteToolName("fs/write")).toBe(true);
    expect(isWriteToolName("fs/edit")).toBe(true);
    expect(isWriteToolName("str_replace_editor")).toBe(true);
    expect(isWriteToolName("pwsh")).toBe(false);
    expect(isWriteToolName("fs/read")).toBe(false);
    expect(isWriteToolName("glob")).toBe(false);

    const contentRecipe = writePreviewRecipe(
      "fs/write",
      JSON.stringify({ path: "src/a.ts", content: "new" })
    );
    expect(contentRecipe).toEqual({ kind: "content", path: "src/a.ts", content: "new" });
    expect(applyWriteRecipe("old", contentRecipe ?? { kind: "append", path: "", text: "" })).toBe(
      "new"
    );

    const replaceRecipe = writePreviewRecipe(
      "fs/edit",
      JSON.stringify({ file_path: "src/a.ts", old_string: "foo", new_string: "bar" })
    );
    expect(replaceRecipe).toEqual({
      kind: "replace",
      path: "src/a.ts",
      oldText: "foo",
      newText: "bar",
    });
    expect(
      applyWriteRecipe("a foo b", replaceRecipe ?? { kind: "append", path: "", text: "" })
    ).toBe("a bar b");
    expect(
      applyWriteRecipe("no match", replaceRecipe ?? { kind: "append", path: "", text: "" })
    ).toBe("no match\nbar");

    expect(
      writePreviewRecipe("fs/write", JSON.stringify({ path: "x", new_string: "tail" }))
    ).toEqual({
      kind: "append",
      path: "x",
      text: "tail",
    });
    expect(applyWriteRecipe("", { kind: "append", path: "x", text: "tail" })).toBe("tail");
    expect(applyWriteRecipe("head", { kind: "append", path: "x", text: "tail" })).toBe(
      "head\ntail"
    );

    expect(writePreviewRecipe("pwsh", JSON.stringify({ path: "x", content: "c" }))).toBeNull();
    expect(writePreviewRecipe("fs/write", "not json")).toBeNull();
    expect(writePreviewRecipe("fs/write", JSON.stringify({ path: "x" }))).toBeNull();
    expect(writePreviewRecipe("fs/write", JSON.stringify({ content: "c" }))).toBeNull();
  });

  it("toolCallPaths 只取写/删/移动类工具路径", () => {
    expect(toolCallPaths("fs/write", JSON.stringify({ path: "src/a.ts", content: "x" }))).toEqual([
      "src/a.ts",
    ]);
    expect(
      toolCallPaths("fs/edit", JSON.stringify({ file_path: "b.ts", old_string: "a" }))
    ).toEqual(["b.ts"]);
    expect(toolCallPaths("fs/move", JSON.stringify({ path: "a.ts", to: "b.ts" }))).toEqual([
      "a.ts",
      "b.ts",
    ]);
    expect(toolCallPaths("fs/read", JSON.stringify({ path: "a.ts" }))).toEqual([]);
    expect(toolCallPaths("pwsh", JSON.stringify({ command: "dir" }))).toEqual([]);
  });
});

describe("文件上下文与 key 映射", () => {
  it("clipFileContext / buildFileContextBlock", () => {
    expect(clipFileContext("abc", 10)).toEqual({ text: "abc", truncated: false, chars: 3 });
    expect(clipFileContext("abcdef", 3)).toEqual({ text: "abc", truncated: true, chars: 6 });
    const block = buildFileContextBlock("当前文件：a.ts", "const a = 1;", (n) => `<${n}>`);
    expect(block).toBe("[当前文件：a.ts]\n```\nconst a = 1;\n```");
    const clipped = buildFileContextBlock("L", "abcdef", (n) => `truncated ${n}`, 3);
    expect(clipped).toBe("[L]\n```\nabc\ntruncated 6\n```");
    const fenced = buildFileContextBlock("L", "a ``` b", () => "");
    expect(fenced.startsWith("[L]\n~~~~\n")).toBe(true);
  });

  it("i18n key 映射稳定", () => {
    expect(jobStatusKey("completed")).toBe("panel.code.jobs.status.completed");
    expect(jobStatusKey("unknown")).toBe("panel.code.jobs.status.unknown");
    expect(terminalStateKey("exited")).toBe("panel.code.terminal.state.exited");
    expect(terminalStateKey("closed")).toBe("panel.code.terminal.state.closed");
    expect(changeKindKey("ai")).toBe("panel.code.changes.kind.ai");
    expect(changeKindKey("changed")).toBe("panel.code.changes.kind.changed");
    expect(changeSourceKey("watch")).toBe("panel.code.changes.source.watch");
    expect(roleLabelKey("user")).toBe("panel.code.assistant.role.user");
    expect(roleLabelKey("command")).toBe("panel.code.assistant.role.command");
    expect(quickPromptKey("test")).toBe("panel.code.assistant.quick.testPrompt");
    expect(quickPromptKey("refactor")).toBe("panel.code.assistant.quick.refactorPrompt");
  });
});
