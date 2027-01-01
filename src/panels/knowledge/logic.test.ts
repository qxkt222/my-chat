// src/panels/knowledge/logic.test.ts — 知识库面板纯函数层测试（W8-E；node 环境）。
import { describe, expect, it } from "vitest";
import * as logic from "./logic";

describe("knowledge/logic 归一化（宽容解析 wire 响应）", () => {
  it("normalizeBases / normalizeBase：过滤坏条目、verified 取自 meta.verified、name 回退 id", () => {
    const bases = logic.normalizeBases([
      {
        id: "kb-1",
        name: " 产品手册 ",
        description: "d",
        createdAt: "2026-01-01T00:00:00.000Z",
        meta: { verified: true },
      },
      { id: "kb-2" },
      { id: "" },
      null,
      "garbage",
    ]);
    expect(bases.map((b) => b.id)).toEqual(["kb-1", "kb-2"]);
    expect(bases[0]).toEqual({
      id: "kb-1",
      name: "产品手册",
      description: "d",
      createdAt: "2026-01-01T00:00:00.000Z",
      verified: true,
    });
    expect(bases[1]?.name).toBe("kb-2");
    expect(bases[1]?.verified).toBe(false);
    expect(logic.normalizeBases({ not: "array" })).toEqual([]);
  });

  it("normalizeDocuments / normalizeDocument：摘要字段 + legacyFileId；非数组/坏条目被丢弃", () => {
    const docs = logic.normalizeDocuments([
      {
        id: "kb-1__guide",
        kbId: "kb-1",
        filename: "guide.md",
        bytes: 130,
        contentChars: 120,
        chunkCount: 2,
        embeddedChunks: 1,
        source: "both",
        legacyFileId: "old-guide",
      },
      { id: "kb-1__a" },
      { filename: "" },
    ]);
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({
      filename: "guide.md",
      source: "both",
      legacyFileId: "old-guide",
      chunkCount: 2,
      embeddedChunks: 1,
      contentChars: 120,
    });
    expect(docs[1]).toMatchObject({ id: "kb-1__a", filename: "kb-1__a", legacyFileId: null });
    expect(logic.normalizeDocuments(undefined)).toEqual([]);
  });

  it("normalizeChunks / normalizeDocumentContent / normalizeStats / normalizeIndexResult", () => {
    const chunks = logic.normalizeChunks([
      {
        id: "c1",
        kbId: "k",
        fileId: "f",
        chunkIndex: 2,
        content: "abc",
        hasEmbedding: true,
        embeddingDim: 256,
        embeddingProvider: "keyword",
      },
      { id: "c2", content: "no-embedding" },
    ]);
    expect(chunks[0]).toEqual({
      id: "c1",
      kbId: "k",
      fileId: "f",
      chunkIndex: 2,
      content: "abc",
      hasEmbedding: true,
      embeddingDim: 256,
      embeddingProvider: "keyword",
    });
    expect(chunks[1]).toMatchObject({
      hasEmbedding: false,
      embeddingDim: null,
      embeddingProvider: null,
    });

    expect(
      logic.normalizeDocumentContent({ id: "d", kbId: "k", filename: "a.md", content: "全文" })
    ).toEqual({
      id: "d",
      kbId: "k",
      filename: "a.md",
      content: "全文",
    });
    // content 不是字符串 → 视为不可用（重建索引走「读不到原文」分支）
    expect(logic.normalizeDocumentContent({ id: "d", content: 123 })).toBeNull();

    expect(
      logic.normalizeStats({
        bases: 2,
        documents: 5,
        chunks: 9,
        embeddedChunks: 4,
        chunksByProvider: { keyword: 4, bad: "x" },
      })
    ).toEqual({
      bases: 2,
      documents: 5,
      chunks: 9,
      embeddedChunks: 4,
      chunksByProvider: { keyword: 4 },
    });
    expect(logic.normalizeStats("nope")).toEqual({
      bases: 0,
      documents: 0,
      chunks: 0,
      embeddedChunks: 0,
      chunksByProvider: {},
    });

    expect(
      logic.normalizeIndexResult(
        { kbId: "kb", docId: "kb__f", chunkCount: 4, provider: "openai", dim: 1536 },
        "kb",
        "f"
      )
    ).toEqual({
      kbId: "kb",
      fileId: "f",
      docId: "kb__f",
      chunkCount: 4,
      provider: "openai",
      dim: 1536,
    });
  });

  it("normalizeSearchHits / normalizeBuildContext / normalizeConversations / normalizeKbIds", () => {
    const hits = logic.normalizeSearchHits([
      {
        chunk_id: "c1",
        content: "片段",
        score: 0.5,
        score_kind: "bm25",
        kb_name: "库",
        kb_id: "kb",
        file_name: "a.md",
      },
      { content: "" },
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      chunk_id: "c1",
      score: 0.5,
      score_kind: "bm25",
      kb_name: "库",
    });

    const ctx = logic.normalizeBuildContext({
      text: "abc",
      truncated: true,
      sources: [{ chunk_id: "c1", content: "x", score: 0.1, score_kind: "rrf" }],
    });
    expect(ctx.bytes).toBe(3); // 缺 bytes 时按 UTF-8 文本字节数回退
    expect(ctx.truncated).toBe(true);
    expect(ctx.sources).toHaveLength(1);
    expect(logic.normalizeBuildContext({ text: "中文", bytes: 6 })).toEqual({
      text: "中文",
      bytes: 6,
      truncated: false,
      sources: [],
    });

    expect(
      logic.normalizeConversations([
        { id: "s1", title: "工作" },
        { sessionId: "s2", name: "旧字段" },
        { title: "无 id" },
      ])
    ).toEqual([
      { id: "s1", title: "工作" },
      { id: "s2", title: "旧字段" },
    ]);
    expect(logic.normalizeKbIds({ sessionId: "s1", kbIds: ["a", " a ", "", "b", 3] })).toEqual([
      "a",
      "b",
    ]);
    expect(logic.normalizeKbIds(["x", "x", "y"])).toEqual(["x", "y"]);
  });
});

describe("knowledge/logic 错误与降级判定", () => {
  it("toErrorInfo / describeError：保留内核错误码与消息", () => {
    expect(
      logic.toErrorInfo(Object.assign(new Error("boom"), { code: "knowledge/base-not-found" }))
    ).toEqual({
      code: "knowledge/base-not-found",
      message: "boom",
    });
    expect(
      logic.describeError(Object.assign(new Error("boom"), { code: "knowledge/base-not-found" }))
    ).toBe("knowledge/base-not-found: boom");
    expect(logic.describeError(new Error("plain"))).toBe("plain");
    expect(logic.describeError("text")).toBe("text");
  });

  it("classifyDegrade：kernel / credential（MISSING_CREDENTIAL 与 embed-failed 凭据消息）/ schemaTooNew / 普通错误", () => {
    expect(logic.classifyDegrade("kernel/starting", "kernel is starting")).toBe("kernel");
    expect(logic.classifyDegrade("kernel/not-ready", "not ready")).toBe("kernel");
    expect(logic.classifyDegrade("MISSING_CREDENTIAL", "no credential")).toBe("credential");
    expect(
      logic.classifyDegrade(
        "knowledge/embed-failed",
        "embedding failed for chunk 0: knowledge: credential MYCHAT_MODEL_OPENAI is not configured"
      )
    ).toBe("credential");
    expect(
      logic.classifyDegrade("knowledge/embed-failed", "embedding API error 401: Unauthorized")
    ).toBe("credential");
    expect(logic.classifyDegrade("SCHEMA_TOO_NEW", "stored schema v9")).toBe("schemaTooNew");
    expect(
      logic.classifyDegrade(
        "knowledge/internal",
        "mychat_knowledge schema version 9 is too new for this build"
      )
    ).toBe("schemaTooNew");
    // 普通业务错误不是降级
    expect(
      logic.classifyDegrade("knowledge/base-not-found", "knowledge base x does not exist")
    ).toBeNull();
    expect(
      logic.classifyDegrade("knowledge/invalid-argument", "query must be a string")
    ).toBeNull();
    expect(
      logic.classifyDegrade("knowledge/embed-failed", "embedding request failed: ECONNREFUSED")
    ).toBeNull();
  });
});

describe("knowledge/logic 文件类型与导入参数", () => {
  it("fileNameFromPath / fileExtension / classifyExtension / classifyFilePath", () => {
    expect(logic.fileNameFromPath("C:\\docs\\手册.MD")).toBe("手册.MD");
    expect(logic.fileNameFromPath("/tmp/a/b.txt")).toBe("b.txt");
    expect(logic.fileNameFromPath("")).toBe("");
    expect(logic.fileExtension("C:\\docs\\手册.MD")).toBe("md");
    expect(logic.fileExtension("noext")).toBe("");
    expect(logic.fileExtension(".hidden")).toBe("");
    expect(logic.classifyExtension("md")).toBe("text");
    expect(logic.classifyExtension(".TXT")).toBe("text");
    expect(logic.classifyExtension("pdf")).toBe("doc");
    expect(logic.classifyExtension("docx")).toBe("doc");
    expect(logic.classifyExtension("doc")).toBe("doc");
    expect(logic.classifyExtension("png")).toBe("image");
    expect(logic.classifyExtension(".JPG")).toBe("image");
    expect(logic.classifyExtension("jpeg")).toBe("image");
    expect(logic.classifyExtension("webp")).toBe("image");
    expect(logic.classifyExtension("bmp")).toBe("image");
    expect(logic.classifyExtension("tif")).toBe("image");
    expect(logic.classifyExtension("exe")).toBe("unsupported");
    expect(logic.classifyFilePath("C:\\x\\report.pdf")).toBe("doc");
    expect(logic.classifyFilePath("C:\\x\\notes.txt")).toBe("text");
    expect(logic.classifyFilePath("C:\\x\\scan.png")).toBe("image");
    expect(logic.supportedTextList()).toContain(".md");
    expect(logic.textExtensionFilters()).toContain("txt");
    expect(logic.textExtensionFilters()).not.toContain("pdf");
    // 导入对话框过滤器 = 文本直读 + 宿主提取（doc）+ OCR（image）
    expect(logic.HOST_EXTRACTION_EXTENSIONS).toContain("pdf");
    expect(logic.HOST_EXTRACTION_EXTENSIONS).toContain("docx");
    expect(logic.HOST_EXTRACTION_EXTENSIONS).toContain("png");
    expect(logic.textExtensionFilters()).not.toContain("png");
  });

  it("classifyHostDocsError：host/unsupported · host/denied · host/unavailable · host/not-tauri · 其余", () => {
    const errWith = (code: string, message: string): Error =>
      Object.assign(new Error(message), { code });
    expect(
      logic.classifyHostDocsError(errWith("host/unsupported", "暂不支持的文件类型: .doc"))
    ).toEqual({
      code: "host/unsupported",
      kind: "unsupported",
      message: "暂不支持的文件类型: .doc",
    });
    expect(logic.classifyHostDocsError(errWith("host/denied", "未授权读取该路径"))).toEqual({
      code: "host/denied",
      kind: "denied",
      message: "未授权读取该路径",
    });
    expect(logic.classifyHostDocsError(errWith("host/unavailable", "未安装 tesseract"))).toEqual({
      code: "host/unavailable",
      kind: "unavailable",
      message: "未安装 tesseract",
    });
    expect(logic.classifyHostDocsError(errWith("host/not-tauri", "not in tauri"))).toMatchObject({
      kind: "unavailable",
      code: "host/not-tauri",
    });
    expect(logic.classifyHostDocsError(new Error("boom"))).toEqual({
      code: "",
      kind: "other",
      message: "boom",
    });
    expect(logic.classifyHostDocsError("plain-string")).toEqual({
      code: "",
      kind: "other",
      message: "plain-string",
    });
  });

  it("validateChunkOptions / parseTopK：边界与非法输入", () => {
    expect(logic.validateChunkOptions("500", "50")).toEqual({
      ok: true,
      chunkSize: 500,
      overlap: 50,
    });
    expect(logic.validateChunkOptions("1", "0")).toEqual({ ok: true, chunkSize: 1, overlap: 0 });
    expect(logic.validateChunkOptions("20000", "19999")).toEqual({
      ok: true,
      chunkSize: 20000,
      overlap: 19999,
    });
    expect(logic.validateChunkOptions("0", "0")).toEqual({ ok: false, reason: "chunkSize" });
    expect(logic.validateChunkOptions("20001", "0")).toEqual({ ok: false, reason: "chunkSize" });
    expect(logic.validateChunkOptions("abc", "0")).toEqual({ ok: false, reason: "chunkSize" });
    expect(logic.validateChunkOptions("10", "10")).toEqual({ ok: false, reason: "overlap" });
    expect(logic.validateChunkOptions("10", "-1")).toEqual({ ok: false, reason: "overlap" });
    expect(logic.validateChunkOptions("10", "1.5")).toEqual({ ok: false, reason: "overlap" });

    expect(logic.parseTopK("5")).toBe(5);
    expect(logic.parseTopK("1")).toBe(1);
    expect(logic.parseTopK("50")).toBe(50);
    expect(logic.parseTopK("0")).toBeNull();
    expect(logic.parseTopK("51")).toBeNull();
    expect(logic.parseTopK("x")).toBeNull();
  });

  it("buildEmbedConfig / buildIndexOptions / buildSearchOptions：可选字段只在有意义时发送", () => {
    expect(
      logic.buildEmbedConfig({
        baseURL: " https://api.openai.com/v1 ",
        model: "",
        credentialRef: "",
      })
    ).toEqual({
      baseURL: "https://api.openai.com/v1",
    });
    expect(logic.buildEmbedConfig({ baseURL: "", model: "", credentialRef: "" })).toBeUndefined();
    expect(logic.buildEmbedConfig({ baseURL: "", model: "m", credentialRef: "REF" })).toEqual({
      model: "m",
      credentialRef: "REF",
    });

    const kw = logic.buildIndexOptions(500, 50, "keyword", { baseURL: "http://x/v1" });
    expect(kw).toEqual({ chunkSize: 500, overlap: 50, provider: "keyword" });
    expect("embed" in kw).toBe(false);
    expect(logic.buildIndexOptions(300, 30, "openai", { model: "text-embedding-3-small" })).toEqual(
      {
        chunkSize: 300,
        overlap: 30,
        provider: "openai",
        embed: { model: "text-embedding-3-small" },
      }
    );
    // openai 但 embed 为空：不发送 embed 键
    expect("embed" in logic.buildIndexOptions(300, 30, "openai", undefined)).toBe(false);

    const all = logic.buildSearchOptions({
      kbIds: ["kb-1"],
      mode: "hybrid",
      topK: 5,
      provider: "keyword",
      embed: { baseURL: "x" },
    });
    expect(all).toEqual({ kbIds: ["kb-1"], mode: "hybrid", topK: 5, provider: "keyword" });
    const openai = logic.buildSearchOptions({
      kbIds: [],
      mode: "vector",
      topK: 3,
      provider: "openai",
      embed: { model: "m" },
    });
    expect(openai).toEqual({ mode: "vector", topK: 3, provider: "openai", embed: { model: "m" } });
    expect("kbIds" in openai).toBe(false);
    expect(logic.normalizeMode("vector")).toBe("vector");
    expect(logic.normalizeMode("bogus")).toBe("hybrid");
    expect(logic.normalizeProvider("openai")).toBe("openai");
    expect(logic.normalizeProvider("bogus")).toBe("keyword");
  });
});

describe("knowledge/logic 格式化与杂项", () => {
  it("formatScore / formatBytes / formatTime / sourceKey / scoreKindKey / toggleId", () => {
    expect(logic.formatScore(0.91234)).toBe("0.912");
    expect(logic.formatScore(NaN)).toBe("0.000");
    expect(logic.formatBytes(512)).toBe("512 B");
    expect(logic.formatBytes(2048)).toBe("2.0 KB");
    expect(logic.formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
    expect(logic.formatBytes(-1)).toBe("0 B");
    expect(logic.formatTime("2026-01-01T08:30:00.000Z")).toBe("2026-01-01 08:30");
    expect(logic.formatTime("weird")).toBe("weird");
    expect(logic.formatTime("")).toBe("");
    expect(logic.sourceKey("disk")).toBe("disk");
    expect(logic.sourceKey("sled")).toBe("sled");
    expect(logic.sourceKey("both")).toBe("both");
    expect(logic.sourceKey("unknown")).toBe("disk");
    expect(logic.scoreKindKey("bm25")).toBe("bm25");
    expect(logic.scoreKindKey("cosine")).toBe("cosine");
    expect(logic.scoreKindKey("rrf")).toBe("rrf");
    expect(logic.scoreKindKey("custom")).toBeNull();
    expect(logic.toggleId(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(logic.toggleId(["a", "b"], "a")).toEqual(["b"]);
  });
});
