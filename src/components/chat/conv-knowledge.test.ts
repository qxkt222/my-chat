// @vitest-environment jsdom
//
// components/chat/conv-knowledge.test.ts — 会话级知识库挂载。
//
// 覆盖：
//   1. 挂载列表的读写/去重/空列表清理；
//   2. 发送注入：1–N 个知识库各检索一次，合并去重；
//   3. rerank 结果按下标重排。

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  ragSearch: vi.fn(),
  ragRerank: vi.fn(),
  logDiag: vi.fn(),
}));

vi.mock("@/lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tauri")>();
  return { ...actual, ...mocks };
});

import { buildKnowledgeContext, getConvKnowledgeIds, setConvKnowledgeIds } from "./conv-knowledge";

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mocks.ragSearch.mockResolvedValue([]);
  mocks.ragRerank.mockResolvedValue([]);
});

describe("挂载列表持久化", () => {
  it("保存去重，读取按原顺序", () => {
    setConvKnowledgeIds("c1", ["kb1", "kb2", "kb1"]);
    expect(getConvKnowledgeIds("c1")).toEqual(["kb1", "kb2"]);
  });

  it("空列表清除存储", () => {
    setConvKnowledgeIds("c1", ["kb1"]);
    setConvKnowledgeIds("c1", []);
    expect(getConvKnowledgeIds("c1")).toEqual([]);
    expect(localStorage.getItem("conv_kb:c1")).toBeNull();
  });

  it("坏 JSON / 非数组返回空", () => {
    localStorage.setItem("conv_kb:c1", "{bad");
    expect(getConvKnowledgeIds("c1")).toEqual([]);
    localStorage.setItem("conv_kb:c1", JSON.stringify({ a: 1 }));
    expect(getConvKnowledgeIds("c1")).toEqual([]);
  });
});

describe("buildKnowledgeContext", () => {
  it("每个知识库各检索一次，合并去重后拼上下文", async () => {
    mocks.ragSearch
      .mockResolvedValueOnce([
        { chunk_id: "a", content: "共同片段", score: 0.9, kb_name: "kb1", file_name: "a.md" },
      ])
      .mockResolvedValueOnce([
        { chunk_id: "b", content: "共同片段", score: 0.8, kb_name: "kb2", file_name: "b.md" },
        { chunk_id: "c", content: "第二库内容", score: 0.7, kb_name: "kb2", file_name: "c.md" },
      ]);

    const result = await buildKnowledgeContext("问题", ["kb1", "kb2"], { mode: "hybrid" });

    expect(mocks.ragSearch).toHaveBeenCalledTimes(2);
    expect(result.sources.map((s) => s.chunk_id)).toEqual(["a", "c"]);
    expect(result.context).toContain("共同片段");
    expect(result.context).toContain("第二库内容");
  });

  it("单个知识库检索失败不拖垮其余知识库", async () => {
    mocks.ragSearch
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce([
        { chunk_id: "b", content: "幸存内容", score: 0.5, kb_name: "kb2", file_name: "b.md" },
      ]);

    const result = await buildKnowledgeContext("问题", ["kb1", "kb2"], { mode: "bm25" });

    expect(mocks.logDiag).toHaveBeenCalled();
    expect(result.context).toContain("幸存内容");
  });

  it("rerank 开启时按下标重排", async () => {
    mocks.ragSearch.mockResolvedValueOnce([
      { chunk_id: "a", content: "A", score: 0.9, kb_name: "kb", file_name: "a.md" },
      { chunk_id: "b", content: "B", score: 0.8, kb_name: "kb", file_name: "b.md" },
    ]);
    mocks.ragRerank.mockResolvedValueOnce([1, 0]);

    const result = await buildKnowledgeContext("问题", ["kb"], {
      mode: "hybrid",
      rerank: true,
      model: { api_url: "http://x", api_key: "k", model: "m" },
    });

    expect(result.sources.map((s) => s.chunk_id)).toEqual(["b", "a"]);
  });

  it("没有命中时上下文为 undefined", async () => {
    const result = await buildKnowledgeContext("问题", ["kb"], { mode: "hybrid" });
    expect(result.context).toBeUndefined();
    expect(result.sources).toEqual([]);
  });
});
