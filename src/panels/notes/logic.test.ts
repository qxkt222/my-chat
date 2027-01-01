// src/panels/notes/logic.test.ts — 笔记面板纯函数单测（W9-A；node 环境）。

import { describe, expect, it } from "vitest";
import {
  applyToolbarCommand,
  buildFolderTree,
  bundleExportFiles,
  classifyError,
  countText,
  errorMessageOf,
  extractErrorCode,
  extractHeadings,
  filterNotes,
  formatRelativeTime,
  listOptionsFor,
  localDateString,
  mergeAiResult,
  normalizeAiTodos,
  safeSegment,
  uniqueStrings,
} from "./logic";
import type { NoteFolder, NoteSummary } from "./types";

function folder(id: string, name: string, parentId: string | null = null, order = 1): NoteFolder {
  return { id, name, parentId, order, createdAt: "t", updatedAt: "t" };
}

function summary(id: string, extra: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id,
    title: id,
    folderId: null,
    tags: [],
    pinned: false,
    favorite: false,
    links: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    excerpt: "",
    size: 0,
    ...extra,
  };
}

describe("notes logic · 大纲", () => {
  it("提取 ATX 标题（层级/文本/1-based 行号），跳过 ``` 围栏代码块里的 #", () => {
    const md = [
      "# 标题一",
      "正文",
      "## 二级 ##",
      "```md",
      "# 代码里的井号不是标题",
      "```",
      "### 三级",
      "#没有空格不是标题",
      "####### 七个井号不是标题",
    ].join("\n");
    expect(extractHeadings(md)).toEqual([
      { level: 1, text: "标题一", line: 1 },
      { level: 2, text: "二级", line: 3 },
      { level: 3, text: "三级", line: 7 },
    ]);
  });

  it("~~ 围栏同样跳过；未闭合围栏后的标题全部忽略", () => {
    const md = ["# 前", "~~~", "## 围栏内", "~~~", "## 后", "```", "## 未闭合之后"].join("\n");
    expect(extractHeadings(md).map((h) => h.text)).toEqual(["前", "后"]);
  });
});

describe("notes logic · 字数统计", () => {
  it("CJK 逐字 + 拉丁按词；剥离 Markdown 标记与代码围栏", () => {
    const counts = countText("# 你好 world\n\n**粗体** 和 `code`\n\n```ts\nconst x = 1;\n```\n");
    // 文本：你好(2) world(1) 粗体(2) 和(1) code(1) const x 1 (3)
    expect(counts.words).toBe(2 + 1 + 2 + 1 + 1 + 3);
    expect(counts.chars).toBeGreaterThan(0);
  });

  it("空文本为 0", () => {
    expect(countText("")).toEqual({ chars: 0, words: 0 });
  });
});

describe("notes logic · 文件夹树", () => {
  it("按 parentId 嵌套、按 order/name 排序并给出 depth 展平顺序", () => {
    const tree = buildFolderTree([
      folder("b", "beta", null, 2),
      folder("a", "alpha", null, 1),
      folder("a1", "child", "a", 1),
      folder("a2", "child2", "a", 0),
    ]);
    expect(tree.map((n) => `${n.id}:${n.depth}`)).toEqual(["a:0", "a2:1", "a1:1", "b:0"]);
    expect(tree[0]?.children.map((c) => c.id)).toEqual(["a2", "a1"]);
  });

  it("孤儿节点（父不存在）挂到根；自引用/环不死循环", () => {
    const tree = buildFolderTree([
      folder("orphan", "孤儿", "missing-parent"),
      folder("self", "自引用", "self"),
      folder("c1", "环1", "c2"),
      folder("c2", "环2", "c1"),
    ]);
    const ids = tree.map((n) => n.id);
    expect(ids).toContain("orphan");
    expect(ids).toContain("self");
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("notes logic · 筛选", () => {
  const notes = [
    summary("n1", { pinned: true, tags: ["ops"], folderId: "f1" }),
    summary("n2", { favorite: true, tags: ["life"] }),
    summary("n3", { folderId: "f1" }),
  ];

  it("all / pinned / favorite / folder / tag", () => {
    expect(filterNotes(notes, { kind: "all" }).map((n) => n.id)).toEqual(["n1", "n2", "n3"]);
    expect(filterNotes(notes, { kind: "pinned" }).map((n) => n.id)).toEqual(["n1"]);
    expect(filterNotes(notes, { kind: "favorite" }).map((n) => n.id)).toEqual(["n2"]);
    expect(filterNotes(notes, { kind: "folder", folderId: "f1" }).map((n) => n.id)).toEqual([
      "n1",
      "n3",
    ]);
    expect(filterNotes(notes, { kind: "tag", tag: "life" }).map((n) => n.id)).toEqual(["n2"]);
  });

  it("listOptionsFor：文件夹/标签走服务端筛选；置顶/收藏传空对象", () => {
    expect(listOptionsFor({ kind: "folder", folderId: "f1" })).toEqual({ folderId: "f1" });
    expect(listOptionsFor({ kind: "tag", tag: "ops" })).toEqual({ tag: "ops" });
    expect(listOptionsFor({ kind: "pinned" })).toEqual({});
    expect(listOptionsFor({ kind: "favorite" })).toEqual({});
    expect(listOptionsFor({ kind: "all" })).toEqual({});
  });
});

describe("notes logic · 时间", () => {
  const now = Date.parse("2026-06-10T12:00:00.000Z");
  it("相对时间：刚刚 / 分钟 / 小时 / 天 / 绝对日期", () => {
    expect(formatRelativeTime("2026-06-10T11:59:30.000Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-06-10T11:30:00.000Z", now)).toBe("30m");
    expect(formatRelativeTime("2026-06-10T09:00:00.000Z", now)).toBe("3h");
    expect(formatRelativeTime("2026-06-08T12:00:00.000Z", now)).toBe("2d");
    expect(formatRelativeTime("2026-01-02T00:00:00.000Z", now)).toMatch(/^2026-01-0[12]$/);
    expect(formatRelativeTime("not-a-date", now)).toBe("");
  });

  it("localDateString 输出 YYYY-MM-DD", () => {
    expect(localDateString(new Date(2027, 0, 5))).toBe("2027-01-05");
  });
});

describe("notes logic · 工具栏命令", () => {
  it("bold 包裹选区（无选区插入占位文本并选中内部）", () => {
    expect(applyToolbarCommand("hello world", 6, 11, "bold")).toEqual({
      text: "hello **world**",
      selStart: 8,
      selEnd: 13,
    });
    const empty = applyToolbarCommand("", 0, 0, "bold");
    expect(empty.text).toBe("**粗体文本**");
    expect(empty.text.slice(empty.selStart, empty.selEnd)).toBe("粗体文本");
  });

  it("heading / list / quote 行级前缀；重复应用可切换", () => {
    const h = applyToolbarCommand("标题", 0, 0, "heading");
    expect(h.text).toBe("## 标题");
    expect(applyToolbarCommand(h.text, 0, 0, "heading").text).toBe("标题");
    expect(applyToolbarCommand("a\nb", 0, 3, "list").text).toBe("- a\n- b");
    expect(applyToolbarCommand("引用", 0, 0, "quote").text).toBe("> 引用");
  });

  it("code 行内反引号；多行用围栏；link 生成 [text](https://) 并选中 url", () => {
    expect(applyToolbarCommand("x", 0, 1, "code").text).toBe("`x`");
    expect(applyToolbarCommand("a\nb", 0, 3, "code").text).toBe("```\na\nb\n```");
    const link = applyToolbarCommand("官网", 0, 2, "link");
    expect(link.text).toBe("[官网](https://)");
    expect(link.text.slice(link.selStart, link.selEnd)).toBe("https://");
  });

  it("table 生成表头 + 分隔行 + 空行", () => {
    const t = applyToolbarCommand("", 0, 0, "table");
    expect(t.text.split("\n")).toEqual(["列 1 | 列 2", " --- | --- ", "  |  "]);
  });
});

describe("notes logic · AI 结果合并 / 待办归一", () => {
  it("continue 追加在末尾（保留空行分隔）；其它动作替换全文", () => {
    expect(mergeAiResult("continue", "# 标题\n\n第一段", "第二段")).toBe(
      "# 标题\n\n第一段\n\n第二段\n"
    );
    expect(mergeAiResult("continue", "", "开头")).toBe("开头\n");
    expect(mergeAiResult("rewrite", "旧", "新")).toBe("新\n");
    expect(mergeAiResult("summarize", "旧", "   ")).toBe("旧");
  });

  it("normalizeAiTodos 丢弃非对象与空白标题", () => {
    expect(
      normalizeAiTodos([
        { title: " a ", dueAt: null },
        null,
        3,
        { title: "" },
        { title: "b", dueAt: " 2027-01-01 " },
      ])
    ).toEqual([
      { title: "a", dueAt: null },
      { title: "b", dueAt: "2027-01-01" },
    ]);
    expect(normalizeAiTodos(undefined)).toEqual([]);
  });
});

describe("notes logic · 导出兜底 / 安全片段", () => {
  it("bundleExportFiles：单文件原样；多文件带路径注释与分隔线", () => {
    expect(bundleExportFiles([{ path: "a.md", content: "A" }])).toBe("A");
    const bundle = bundleExportFiles([
      { path: "a.md", content: "A\n" },
      { path: "docs/b.md", content: "B" },
    ]);
    expect(bundle).toContain("<!-- a.md -->");
    expect(bundle).toContain("<!-- docs/b.md -->");
    expect(bundle).toContain("\n---\n");
  });

  it("safeSegment 清理路径分隔符与非法字符", () => {
    expect(safeSegment('a/b\\c:d*?"<>|')).toBe("a_b_c_d______");
    expect(safeSegment("   ")).toBe("note");
  });
});

describe("notes logic · 错误分类", () => {
  const err = (code: string, message = "msg") => Object.assign(new Error(message), { code });
  it("code → 分类", () => {
    expect(classifyError(err("notes/llm-unavailable"))).toBe("llmUnavailable");
    expect(classifyError(err("notes/llm-failed"))).toBe("llmFailed");
    expect(classifyError(err("notes/not-found"))).toBe("notFound");
    expect(classifyError(err("notes/invalid-argument"))).toBe("invalid");
    expect(classifyError(err("kernel/not-ready"))).toBe("kernel");
    expect(classifyError(err("notes/internal"))).toBe("generic");
    expect(classifyError(new Error("boom"))).toBe("generic");
  });

  it("extractErrorCode / errorMessageOf 容错", () => {
    expect(extractErrorCode(err("notes/internal", "坏了"))).toBe("notes/internal");
    expect(extractErrorCode("x")).toBe("");
    expect(errorMessageOf(err("x", "坏了"))).toBe("坏了");
    expect(errorMessageOf({ message: "对象消息" })).toBe("对象消息");
    expect(errorMessageOf("纯字符串")).toBe("纯字符串");
  });

  it("uniqueStrings 去空白与重复且保持顺序", () => {
    expect(uniqueStrings([" a ", "b", "a", "", "  "])).toEqual(["a", "b"]);
  });
});
