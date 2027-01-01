// src/panels/memory/logic.test.ts — 记忆面板纯函数层测试（W8-E；node 环境）。
import { describe, expect, it } from "vitest";
import * as logic from "./logic";
import type { MemoryItem } from "./types";

function mem(partial: Partial<MemoryItem> & { id: string }): MemoryItem {
  return {
    content: "",
    tags: [],
    enabled: true,
    weight: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    hasEmbedding: true,
    ...partial,
  };
}

describe("memory/logic 归一化（宽容解析 wire 响应）", () => {
  it("normalizeMemoryList：过滤无效条目、tags 去重/trim、权重非正回退 1、total 不小于条目数", () => {
    const res = logic.normalizeMemoryList({
      memories: [
        {
          id: "m1",
          content: "内容",
          tags: [" a ", "a", "", 3, "b"],
          enabled: true,
          weight: 2.5,
          createdAt: "c",
          updatedAt: "u",
          hasEmbedding: true,
        },
        { id: "m2", content: "x", weight: -3, enabled: 1 },
        { id: "" },
        null,
      ],
      total: 5,
    });
    expect(res.total).toBe(5);
    expect(res.memories.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(res.memories[0]).toMatchObject({
      tags: ["a", "b"],
      enabled: true,
      weight: 2.5,
      hasEmbedding: true,
    });
    expect(res.memories[1]).toMatchObject({
      tags: [],
      enabled: false,
      weight: 1,
      hasEmbedding: false,
    });
    expect(logic.normalizeMemoryList({ memories: [], total: -1 }).total).toBe(0);
    expect(logic.normalizeMemoryList("bad")).toEqual({ memories: [], total: 0 });
  });

  it("normalizeMemorySave / normalizeMemoryDelete / normalizeMemorySearch / normalizeTagCounts / normalizeReembed", () => {
    expect(
      logic.normalizeMemorySave({
        memory: {
          id: "m1",
          content: "c",
          tags: ["t"],
          enabled: true,
          weight: 1,
          createdAt: "",
          updatedAt: "",
          hasEmbedding: true,
        },
        created: true,
      })
    ).toMatchObject({
      created: true,
      memory: { id: "m1", content: "c" },
    });
    expect(logic.normalizeMemorySave({}).memory).toBeNull();
    expect(logic.normalizeMemoryDelete({ deleted: true })).toBe(true);
    expect(logic.normalizeMemoryDelete({ deleted: false })).toBe(false);
    expect(logic.normalizeMemoryDelete(null)).toBe(false);

    const search = logic.normalizeMemorySearch(
      {
        results: [
          {
            id: "m1",
            content: "c",
            tags: ["t", "t"],
            weight: 2,
            updatedAt: "u",
            similarity: 0.5,
            score: 0.6,
          },
          { content: "" },
        ],
        total: 1,
      },
      "原查询"
    );
    expect(search.query).toBe("原查询"); // 缺 query 时回退入参
    expect(search.total).toBe(1);
    expect(search.results).toHaveLength(1);
    expect(search.results[0]).toMatchObject({
      id: "m1",
      tags: ["t"],
      weight: 2,
      similarity: 0.5,
      score: 0.6,
    });

    expect(
      logic.normalizeTagCounts({
        tags: [{ tag: "工作", count: 2 }, { tag: "" }, { tag: "偏好", count: -1 }, "x"],
      })
    ).toEqual([
      { tag: "工作", count: 2 },
      { tag: "偏好", count: 0 },
    ]);
    expect(logic.normalizeReembed({ total: 4, updated: 1, skipped: 3 })).toEqual({
      total: 4,
      updated: 1,
      skipped: 3,
    });
    expect(logic.normalizeReembed(undefined)).toEqual({ total: 0, updated: 0, skipped: 0 });
  });
});

describe("memory/logic 错误与降级判定", () => {
  it("toErrorInfo / describeError", () => {
    expect(
      logic.toErrorInfo(Object.assign(new Error("boom"), { code: "memory/invalid-argument" }))
    ).toEqual({
      code: "memory/invalid-argument",
      message: "boom",
    });
    expect(
      logic.describeError(Object.assign(new Error("boom"), { code: "memory/invalid-argument" }))
    ).toBe("memory/invalid-argument: boom");
    expect(logic.describeError(new Error("plain"))).toBe("plain");
    expect(logic.describeError(42)).toBe("42");
  });

  it("classifyDegrade：kernel / store / schemaTooNew / 普通业务错误", () => {
    expect(logic.classifyDegrade("kernel/starting", "kernel is starting")).toBe("kernel");
    expect(logic.classifyDegrade("kernel/not-ready", "not ready")).toBe("kernel");
    expect(
      logic.classifyDegrade("memory/store-unavailable", "mychat_memory storage is unavailable")
    ).toBe("store");
    expect(
      logic.classifyDegrade("memory/list-failed", "mychat_memory storage is unavailable")
    ).toBe("store");
    expect(logic.classifyDegrade("SCHEMA_TOO_NEW", "newer version wrote this")).toBe(
      "schemaTooNew"
    );
    expect(
      logic.classifyDegrade("memory/internal", "mychat_memory schema version 9 is too new")
    ).toBe("schemaTooNew");
    expect(
      logic.classifyDegrade("memory/invalid-argument", "memory.content must be a non-empty string")
    ).toBeNull();
    expect(logic.classifyDegrade("memory/list-failed", "disk read failed")).toBeNull();
  });
});

describe("memory/logic 表单解析与构造", () => {
  it("parseTagsInput / parseWeightInput / parseSearchTopK", () => {
    expect(logic.parseTagsInput("偏好, 工作， 学习 ,偏好")).toEqual(["偏好", "工作", "学习"]);
    expect(logic.parseTagsInput("  ")).toEqual([]);
    expect(logic.parseTagsInput("a,,b")).toEqual(["a", "b"]);

    expect(logic.parseWeightInput("1")).toBe(1);
    expect(logic.parseWeightInput(" 2.5 ")).toBe(2.5);
    expect(logic.parseWeightInput(".5")).toBe(0.5);
    expect(logic.parseWeightInput("0")).toBeNull();
    expect(logic.parseWeightInput("-1")).toBeNull();
    expect(logic.parseWeightInput("abc")).toBeNull();
    expect(logic.parseWeightInput("")).toBeNull();
    expect(logic.parseWeightInput("1e3")).toBeNull();

    expect(logic.parseSearchTopK("5")).toBe(5);
    expect(logic.parseSearchTopK("100")).toBe(100);
    expect(logic.parseSearchTopK("0")).toBeNull();
    expect(logic.parseSearchTopK("101")).toBeNull();
    expect(logic.parseSearchTopK("2.5")).toBeNull();
  });

  it("buildSaveInput：内容必填、权重正数、新建不带 id、编辑带 id/createdAt", () => {
    expect(
      logic.buildSaveInput({ content: " ", tagsText: "", weightText: "1", enabled: true })
    ).toEqual({
      ok: false,
      error: "content",
    });
    expect(
      logic.buildSaveInput({ content: "x", tagsText: "", weightText: "0", enabled: true })
    ).toEqual({
      ok: false,
      error: "weight",
    });
    const created = logic.buildSaveInput({
      content: " 记住这个 ",
      tagsText: "偏好,工作",
      weightText: "2",
      enabled: false,
    });
    expect(created).toEqual({
      ok: true,
      input: { content: "记住这个", tags: ["偏好", "工作"], enabled: false, weight: 2 },
    });
    if (created.ok) expect("id" in created.input).toBe(false);

    const edited = logic.buildSaveInput({
      id: "mem-7",
      createdAt: "2026-01-01T00:00:00.000Z",
      content: "改",
      tagsText: "",
      weightText: "1",
      enabled: true,
    });
    expect(edited).toEqual({
      ok: true,
      input: {
        id: "mem-7",
        createdAt: "2026-01-01T00:00:00.000Z",
        content: "改",
        tags: [],
        enabled: true,
        weight: 1,
      },
    });
  });

  it("buildToggleInput / buildSearchOptions", () => {
    const item = mem({
      id: "m1",
      content: "c",
      tags: ["t"],
      enabled: true,
      weight: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(logic.buildToggleInput(item)).toEqual({
      id: "m1",
      content: "c",
      tags: ["t"],
      enabled: false,
      weight: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(logic.buildToggleInput({ ...item, enabled: false }).enabled).toBe(true);

    expect(logic.buildSearchOptions({ topK: 5, tags: ["a"], includeDisabled: true })).toEqual({
      topK: 5,
      tags: ["a"],
      includeDisabled: true,
    });
    const bare = logic.buildSearchOptions({ tags: [], includeDisabled: false });
    expect(bare).toEqual({ includeDisabled: false });
    expect("topK" in bare).toBe(false);
    expect("tags" in bare).toBe(false);
  });
});

describe("memory/logic 列表过滤 / 统计 / 格式化", () => {
  it("filterMemories：标签筛选 + 文本子串（内容或标签，忽略大小写）", () => {
    const list = [
      mem({ id: "m1", content: "用户偏好简洁的中文回答", tags: ["偏好", "工作"] }),
      mem({ id: "m2", content: "Project deadline is Friday", tags: ["工作"] }),
      mem({ id: "m3", content: "喜欢猫", tags: ["生活"] }),
    ];
    expect(logic.filterMemories(list, "", null).map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(logic.filterMemories(list, "", "工作").map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(logic.filterMemories(list, "DEADLINE", null).map((m) => m.id)).toEqual(["m2"]);
    expect(logic.filterMemories(list, "生活", null).map((m) => m.id)).toEqual(["m3"]);
    expect(logic.filterMemories(list, "deadline", "偏好")).toEqual([]);
  });

  it("summarizeMemories / formatScore / formatWeight / formatTime", () => {
    const list = [
      mem({ id: "m1", enabled: true }),
      mem({ id: "m2", enabled: false }),
      mem({ id: "m3", enabled: true }),
    ];
    expect(logic.summarizeMemories(list, 5, 2)).toEqual({
      total: 5,
      enabled: 2,
      disabled: 3,
      tags: 2,
    });
    expect(logic.summarizeMemories(list, 1, 0)).toEqual({
      total: 3,
      enabled: 2,
      disabled: 1,
      tags: 0,
    });

    expect(logic.formatScore(0.98765)).toBe("0.988");
    expect(logic.formatScore(Number.NaN)).toBe("0.000");
    expect(logic.formatWeight(2)).toBe("2");
    expect(logic.formatWeight(1.5)).toBe("1.5");
    expect(logic.formatWeight(Number.NaN)).toBe("1");
    expect(logic.formatTime("2026-01-05T09:30:00.000Z")).toBe("2026-01-05 09:30");
    expect(logic.formatTime("bad")).toBe("bad");
    expect(logic.formatTime("")).toBe("");
  });
});

describe("memory/logic 记忆图谱（只读复用 lib/memory-graph.extractGraph）", () => {
  const memories = [
    mem({
      id: "m1",
      content: "「小明」和「小红」都很友好。「阿强」与「阿珍」是好友。",
      tags: ["工作", "学习"],
    }),
    mem({ id: "m2", content: "今天的工作总结", tags: ["工作"] }),
  ];

  it("buildMemoryGraph：引号内名称→人物节点；关系句→人物节点+关系边；重复标签→话题节点", () => {
    const graph = logic.buildMemoryGraph(memories);
    const byLabel = new Map(graph.nodes.map((n) => [n.label, n]));
    expect(byLabel.get("小明")?.kind).toBe("person");
    expect(byLabel.get("小红")?.kind).toBe("person");
    expect(byLabel.get("阿强")?.kind).toBe("person");
    expect(byLabel.get("阿珍")?.kind).toBe("person");
    expect(byLabel.get("工作")?.kind).toBe("place");
    // 「学习」只出现 1 次 → 不成节点
    expect(byLabel.has("学习")).toBe(false);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({ relation: "好友" });
    expect(graph.edges[0]?.from).toBe(byLabel.get("阿强")?.id);
    expect(graph.edges[0]?.to).toBe(byLabel.get("阿珍")?.id);
  });

  it("buildMemoryGraph：maxNodes 截断（保留权重最高节点并过滤悬空边）；空记忆→空图", () => {
    const limited = logic.buildMemoryGraph(memories, 1);
    expect(limited.nodes).toHaveLength(1);
    expect(limited.edges).toHaveLength(0);
    expect(logic.buildMemoryGraph([])).toEqual({ nodes: [], edges: [] });
  });

  it("layoutGraph：环形确定性布局（单节点居中）；悬空边被丢弃；nodeRadius 钳制 10..20", () => {
    const graph = logic.buildMemoryGraph(memories);
    const layout = logic.layoutGraph(graph, 640, 420);
    expect(layout.positions).toHaveLength(graph.nodes.length);
    expect(layout.links).toHaveLength(1);
    // 第一个节点在正上方（angle = -π/2）：x = 320, y = 210 - 0.36*420 = 58.8
    expect(layout.positions[0]?.x).toBe(320);
    expect(layout.positions[0]?.y).toBe(58.8);
    for (const pos of layout.positions) {
      expect(pos.x).toBeGreaterThanOrEqual(0);
      expect(pos.x).toBeLessThanOrEqual(640);
      expect(pos.y).toBeGreaterThanOrEqual(0);
      expect(pos.y).toBeLessThanOrEqual(420);
    }

    const single = logic.layoutGraph(
      { nodes: [{ id: "person:甲", label: "甲", kind: "person", weight: 1 }], edges: [] },
      640,
      420
    );
    expect(single.positions).toEqual([
      { node: { id: "person:甲", label: "甲", kind: "person", weight: 1 }, x: 320, y: 210 },
    ]);
    // 边指向不存在的节点 → 丢弃
    const dangling = logic.layoutGraph(
      {
        nodes: [{ id: "a", label: "A", kind: "person", weight: 1 }],
        edges: [{ from: "a", to: "missing", relation: "盟友" }],
      },
      640,
      420
    );
    expect(dangling.links).toEqual([]);

    expect(logic.nodeRadius(1)).toBe(10);
    expect(logic.nodeRadius(3)).toBe(14);
    expect(logic.nodeRadius(50)).toBe(20);
    expect(logic.nodeRadius(Number.NaN)).toBe(10);
  });
});
