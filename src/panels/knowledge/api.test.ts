// src/panels/knowledge/api.test.ts — wire 实参形状钉死（W8-E；node 环境）。
// 依据：docs/kernel-namespaces.md §knowledge / §chat「wire args（顺序）」表 + kernel-knowledge/src/index.ts
// 与 kernel-chat/src/index.ts 的方法形参名 + kernel-tests/w5-knowledge.test.mjs / w5-mcp-chat-characters.test.mjs
// 的真实 RPC 调用（如 `knowledge/search {query, options}`、`knowledge/indexDocument {kbId,fileId,content,options}`、
// `chat/setConversationKb {sessionId,kbIds}`）。payload.args 顶层键必须恰好 = Host 方法形参名，否则 gateway 返回
// gateway/arguments-invalid。本文件对每个 api 函数断言：传给 kernel.rpc 的 args 顶层键与负载逐项正确。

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

const RESPONSES: Record<string, JsonValue> = {
  "knowledge/listBases": [
    {
      id: "kb-1",
      name: "产品手册",
      description: "desc",
      createdAt: "2026-01-01T00:00:00.000Z",
      meta: { verified: true },
    },
  ],
  "knowledge/createBase": {
    id: "kb-2",
    name: "新库",
    description: "",
    createdAt: "2026-01-02T00:00:00.000Z",
  },
  "knowledge/updateBase": {
    id: "kb-1",
    name: "改名",
    description: "新描述",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  "knowledge/deleteBase": {
    kbId: "kb-1",
    deletedBase: true,
    deletedDocuments: 2,
    deletedChunks: 7,
  },
  "knowledge/listDocuments": [
    {
      id: "kb-1__doc",
      kbId: "kb-1",
      filename: "guide.md",
      contentChars: 120,
      bytes: 130,
      chunkCount: 2,
      embeddedChunks: 2,
      source: "disk",
    },
  ],
  "knowledge/getDocument": { id: "kb-1__doc", kbId: "kb-1", filename: "guide.md", content: "全文" },
  "knowledge/listChunks": [
    {
      id: "c-1",
      kbId: "kb-1",
      fileId: "guide.md",
      chunkIndex: 0,
      content: "块一",
      hasEmbedding: true,
      embeddingDim: 256,
      embeddingProvider: "keyword",
    },
  ],
  "knowledge/indexDocument": {
    kbId: "kb-1",
    fileId: "notes.md",
    docId: "kb-1__notes",
    chunkCount: 3,
    chunkIds: ["a", "b", "c"],
    provider: "keyword",
    dim: 256,
  },
  "knowledge/deleteDocument": { docId: "kb-1__guide", deletedDocument: true, deletedChunks: 2 },
  "knowledge/reembedKeyword": { updated: 3, skipped: 1 },
  "knowledge/search": [
    {
      chunk_id: "c-1",
      content: "重置密码的方法",
      score: 0.912,
      score_kind: "rrf",
      kb_name: "产品手册",
      kb_id: "kb-1",
      file_name: "guide.md",
    },
  ],
  "knowledge/buildContext": {
    text: "【知识库】…",
    bytes: 12,
    truncated: false,
    sources: [
      {
        chunk_id: "c-1",
        content: "重置密码的方法",
        score: 0.9,
        score_kind: "rrf",
        kb_name: "产品手册",
        kb_id: "kb-1",
        file_name: "guide.md",
      },
    ],
  },
  "knowledge/stats": {
    bases: 4,
    documents: 10,
    chunks: 8513,
    embeddedChunks: 8513,
    chunksByProvider: { keyword: 8500, openai: 13 },
  },
  "knowledge/sessionKnowledge": { sessionId: "s-1", kbIds: ["kb-1"] },
  "chat/listConversations": [
    { id: "s-1", title: "工作会话" },
    { sessionId: "s-2", name: "" },
  ],
  "chat/setConversationKb": { sessionId: "s-1", kbIds: ["kb-1", "kb-2"] },
};

describe("knowledge/api wire 实参形状（顶层键 = 内核形参名）", () => {
  it("知识库 CRUD 端点：listBases {} · createBase {input} · updateBase {kbId,patch} · deleteBase {kbId}", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const bases = await api.listBases(kernel);
    expect(calls[0]).toEqual({ ns: "knowledge", method: "listBases", args: {} });
    expect(bases).toHaveLength(1);
    expect(bases[0]?.verified).toBe(true);

    const created = await api.createBase(kernel, { name: "新库" });
    expect(calls[1]).toEqual({
      ns: "knowledge",
      method: "createBase",
      args: { input: { name: "新库" } },
    });
    expect(created?.id).toBe("kb-2");

    const createdWithDesc = await api.createBase(kernel, { name: "新库", description: "说明" });
    expect(calls[2]?.args).toEqual({ input: { name: "新库", description: "说明" } });
    expect(createdWithDesc?.name).toBe("新库");

    const updated = await api.updateBase(kernel, "kb-1", { name: "改名" });
    expect(calls[3]).toEqual({
      ns: "knowledge",
      method: "updateBase",
      args: { kbId: "kb-1", patch: { name: "改名" } },
    });
    expect(updated?.description).toBe("新描述");

    await api.updateBase(kernel, "kb-1", { description: "新描述" });
    expect(calls[4]?.args).toEqual({ kbId: "kb-1", patch: { description: "新描述" } });

    const deleted = await api.deleteBase(kernel, "kb-1");
    expect(calls[5]).toEqual({ ns: "knowledge", method: "deleteBase", args: { kbId: "kb-1" } });
    expect(deleted).toEqual({
      kbId: "kb-1",
      deletedBase: true,
      deletedDocuments: 2,
      deletedChunks: 7,
    });
  });

  it("文档/分块端点：listDocuments {kbId?} · getDocument {docId} · listChunks {kbId?,fileId?} · deleteDocument {kbId,fileId} · reembedKeyword {kbId?}", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const docs = await api.listDocuments(kernel, "kb-1");
    expect(calls[0]).toEqual({ ns: "knowledge", method: "listDocuments", args: { kbId: "kb-1" } });
    expect(docs[0]).toMatchObject({
      filename: "guide.md",
      chunkCount: 2,
      embeddedChunks: 2,
      contentChars: 120,
    });
    // 文档摘要不含 content 字段（归一器不产出 content）
    expect("content" in (docs[0] ?? {})).toBe(false);

    await api.listDocuments(kernel);
    expect(calls[1]?.args).toEqual({});

    const full = await api.getDocument(kernel, "kb-1__doc");
    expect(calls[2]).toEqual({
      ns: "knowledge",
      method: "getDocument",
      args: { docId: "kb-1__doc" },
    });
    expect(full).toEqual({ id: "kb-1__doc", kbId: "kb-1", filename: "guide.md", content: "全文" });

    const chunks = await api.listChunks(kernel, "kb-1", "guide.md");
    expect(calls[3]).toEqual({
      ns: "knowledge",
      method: "listChunks",
      args: { kbId: "kb-1", fileId: "guide.md" },
    });
    expect(chunks[0]).toMatchObject({
      id: "c-1",
      chunkIndex: 0,
      hasEmbedding: true,
      embeddingDim: 256,
      embeddingProvider: "keyword",
    });

    await api.listChunks(kernel);
    expect(calls[4]?.args).toEqual({});

    const del = await api.deleteDocument(kernel, "kb-1", "guide.md");
    expect(calls[5]).toEqual({
      ns: "knowledge",
      method: "deleteDocument",
      args: { kbId: "kb-1", fileId: "guide.md" },
    });
    expect(del).toEqual({ docId: "kb-1__guide", deletedDocument: true, deletedChunks: 2 });

    const re = await api.reembedKeyword(kernel, "kb-1");
    expect(calls[6]).toEqual({ ns: "knowledge", method: "reembedKeyword", args: { kbId: "kb-1" } });
    expect(re).toEqual({ updated: 3, skipped: 1 });

    await api.reembedKeyword(kernel);
    expect(calls[7]?.args).toEqual({});
  });

  it("indexDocument {kbId,fileId,content,options}：options 原样包裹（chunkSize/overlap/provider[/embed]）", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const res = await api.indexDocument(kernel, "kb-1", "notes.md", "正文文本", {
      chunkSize: 120,
      overlap: 20,
      provider: "keyword",
    });
    expect(calls[0]).toEqual({
      ns: "knowledge",
      method: "indexDocument",
      args: {
        kbId: "kb-1",
        fileId: "notes.md",
        content: "正文文本",
        options: { chunkSize: 120, overlap: 20, provider: "keyword" },
      },
    });
    expect(res).toEqual({
      kbId: "kb-1",
      fileId: "notes.md",
      docId: "kb-1__notes",
      chunkCount: 3,
      provider: "keyword",
      dim: 256,
    });

    await api.indexDocument(kernel, "kb-1", "notes.md", "正文", {
      chunkSize: 500,
      overlap: 50,
      provider: "openai",
      embed: {
        baseURL: "http://127.0.0.1:8080/v1",
        model: "text-embedding-3-small",
        credentialRef: "MYCHAT_MODEL_OPENAI",
      },
    });
    expect(calls[1]?.args).toEqual({
      kbId: "kb-1",
      fileId: "notes.md",
      content: "正文",
      options: {
        chunkSize: 500,
        overlap: 50,
        provider: "openai",
        embed: {
          baseURL: "http://127.0.0.1:8080/v1",
          model: "text-embedding-3-small",
          credentialRef: "MYCHAT_MODEL_OPENAI",
        },
      },
    });
  });

  it("search / buildContext {query,options}：options 只带已设置字段（kbIds/mode/topK/provider/embed）", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const hits = await api.search(kernel, "重置密码", {
      kbIds: ["kb-1"],
      mode: "hybrid",
      topK: 3,
      provider: "keyword",
    });
    expect(calls[0]).toEqual({
      ns: "knowledge",
      method: "search",
      args: {
        query: "重置密码",
        options: { kbIds: ["kb-1"], mode: "hybrid", topK: 3, provider: "keyword" },
      },
    });
    expect(hits[0]).toMatchObject({
      chunk_id: "c-1",
      score: 0.912,
      score_kind: "rrf",
      kb_name: "产品手册",
      kb_id: "kb-1",
      file_name: "guide.md",
    });

    const ctx = await api.buildContext(kernel, "重置密码", {
      mode: "vector",
      topK: 5,
      provider: "openai",
    });
    expect(calls[1]).toEqual({
      ns: "knowledge",
      method: "buildContext",
      args: { query: "重置密码", options: { mode: "vector", topK: 5, provider: "openai" } },
    });
    expect(ctx).toMatchObject({ text: "【知识库】…", bytes: 12, truncated: false });
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0]?.file_name).toBe("guide.md");
  });

  it("stats {} · sessionKnowledge {sessionId} · chat/listConversations {} · chat/setConversationKb {sessionId,kbIds}", async () => {
    const { kernel, calls } = createRecorder(RESPONSES);

    const stats = await api.stats(kernel);
    expect(calls[0]).toEqual({ ns: "knowledge", method: "stats", args: {} });
    expect(stats).toEqual({
      bases: 4,
      documents: 10,
      chunks: 8513,
      embeddedChunks: 8513,
      chunksByProvider: { keyword: 8500, openai: 13 },
    });

    const mounted = await api.sessionKnowledge(kernel, "s-1");
    expect(calls[1]).toEqual({
      ns: "knowledge",
      method: "sessionKnowledge",
      args: { sessionId: "s-1" },
    });
    expect(mounted).toEqual(["kb-1"]);

    const convs = await api.listConversations(kernel);
    expect(calls[2]).toEqual({ ns: "chat", method: "listConversations", args: {} });
    expect(convs).toEqual([
      { id: "s-1", title: "工作会话" },
      { id: "s-2", title: "" },
    ]);

    const saved = await api.setConversationKb(kernel, "s-1", ["kb-1", "kb-2"]);
    expect(calls[3]).toEqual({
      ns: "chat",
      method: "setConversationKb",
      args: { sessionId: "s-1", kbIds: ["kb-1", "kb-2"] },
    });
    expect(saved).toEqual(["kb-1", "kb-2"]);
  });
});
