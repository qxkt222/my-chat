// @vitest-environment jsdom
// panels/knowledge/knowledge.test.tsx — 知识库面板组件测试（W8-E）：三 tab / 三态 / 新建·编辑·删除 /
// 文档分块·重建索引·删除 / 导入（文件与粘贴）/ 检索调试台 / 会话挂载 conv_kb / 错误与降级 UI。
// mock 用 createMockKernel + createMockHost（按真实 wire 形状回包；不固化错误形状）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import { HostError } from "@/host/tauri";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import { createMockHost, type MockHostOptions } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import KnowledgePanel from "./index";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

// 让宿主 i18n.t 返回 key → 走面板分片回退（等价于分片尚未注册时的行为；zh 默认）。
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function renderPanel(
  kernel: KernelClient,
  host: PanelHostApi,
  params = ""
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "knowledge",
    params: new URLSearchParams(params),
    navigate,
    host,
    kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<KnowledgePanel {...props} />);
  return { navigate };
}

// ── 内存 store：按 kernel-knowledge / kernel-chat 真实返回形状回包 ──

interface BaseRow {
  id: string;
  name: string;
  description: string;
  createdAt: string;
}

interface DocRow {
  id: string;
  kbId: string;
  filename: string;
  content: string;
  source: string;
  legacyFileId?: string;
}

interface ChunkRow {
  id: string;
  kbId: string;
  fileId: string;
  chunkIndex: number;
  content: string;
  hasEmbedding: boolean;
  embeddingDim: number | null;
  embeddingProvider: string | null;
}

interface Store {
  bases: BaseRow[];
  docs: DocRow[];
  chunks: ChunkRow[];
  mounted: Record<string, string[]>;
  conversations: Array<{ id: string; title: string }>;
  searchHits: JsonValue[];
  contextResult: JsonValue;
}

function seedStore(overrides?: Partial<Store>): Store {
  return {
    bases: [
      { id: "kb-1", name: "库一", description: "第一库", createdAt: "2026-01-01T08:00:00.000Z" },
      { id: "kb-2", name: "库二", description: "", createdAt: "2026-01-02T08:00:00.000Z" },
    ],
    docs: [
      {
        id: "kb-1__guide.md",
        kbId: "kb-1",
        filename: "guide.md",
        content: "# 指南 正文",
        source: "disk",
      },
      {
        id: "kb-1__legacy.md",
        kbId: "kb-1",
        filename: "legacy.md",
        content: "旧文档正文",
        source: "both",
        legacyFileId: "old-file",
      },
      { id: "kb-1__empty.md", kbId: "kb-1", filename: "empty.md", content: "", source: "disk" },
    ],
    chunks: [
      {
        id: "c-1",
        kbId: "kb-1",
        fileId: "guide.md",
        chunkIndex: 0,
        content: "指南第一块",
        hasEmbedding: true,
        embeddingDim: 256,
        embeddingProvider: "keyword",
      },
      {
        id: "c-2",
        kbId: "kb-1",
        fileId: "guide.md",
        chunkIndex: 1,
        content: "指南第二块",
        hasEmbedding: true,
        embeddingDim: 256,
        embeddingProvider: "keyword",
      },
      {
        id: "c-3",
        kbId: "kb-1",
        fileId: "old-file",
        chunkIndex: 0,
        content: "旧块内容",
        hasEmbedding: false,
        embeddingDim: null,
        embeddingProvider: null,
      },
    ],
    mounted: { "s-1": ["kb-1"], "s-2": [] },
    conversations: [
      { id: "s-1", title: "工作会话" },
      { id: "s-2", title: "" },
    ],
    searchHits: [],
    contextResult: { text: "", bytes: 0, truncated: false, sources: [] },
    ...overrides,
  };
}

function json(value: unknown): JsonValue {
  return value as JsonValue;
}

function asStr(value: JsonValue | undefined, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asObj(value: JsonValue | undefined): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function chunksOfDoc(store: Store, doc: DocRow): ChunkRow[] {
  return store.chunks.filter(
    (c) =>
      c.kbId === doc.kbId &&
      (c.fileId === doc.filename ||
        (doc.legacyFileId !== undefined && c.fileId === doc.legacyFileId))
  );
}

function installHandlers(mock: MockKernel, store: Store): void {
  mock.handle("knowledge", "listBases", () => json(store.bases));
  mock.handle("knowledge", "stats", () => ({
    bases: store.bases.length,
    documents: store.docs.length,
    chunks: store.chunks.length,
    embeddedChunks: store.chunks.filter((c) => c.hasEmbedding).length,
    chunksByProvider: {
      keyword: store.chunks.filter((c) => c.embeddingProvider === "keyword").length,
    },
  }));
  mock.handle("knowledge", "listDocuments", (args) => {
    const kbId = asStr(args["kbId"]);
    return json(
      store.docs
        .filter((d) => kbId === "" || d.kbId === kbId)
        .map((d) => {
          const cs = chunksOfDoc(store, d);
          const summary: Record<string, JsonValue> = {
            id: d.id,
            kbId: d.kbId,
            filename: d.filename,
            bytes: d.content.length,
            contentChars: d.content.length,
            chunkCount: cs.length,
            embeddedChunks: cs.filter((c) => c.hasEmbedding).length,
            source: d.source,
          };
          if (d.legacyFileId !== undefined) summary["legacyFileId"] = d.legacyFileId;
          return summary;
        })
    );
  });
  mock.handle("knowledge", "getDocument", (args) => {
    const docId = asStr(args["docId"]);
    const doc = store.docs.find((d) => d.id === docId);
    if (doc === undefined) return null;
    return { id: doc.id, kbId: doc.kbId, filename: doc.filename, content: doc.content };
  });
  mock.handle("knowledge", "listChunks", (args) => {
    const kbId = asStr(args["kbId"]);
    return json(
      store.chunks
        .filter((c) => kbId === "" || c.kbId === kbId)
        .map((c) => ({
          id: c.id,
          kbId: c.kbId,
          fileId: c.fileId,
          chunkIndex: c.chunkIndex,
          content: c.content,
          metadataJson: "{}",
          hasEmbedding: c.hasEmbedding,
          embeddingDim: c.embeddingDim,
          embeddingProvider: c.embeddingProvider,
        }))
    );
  });
  mock.handle("knowledge", "indexDocument", (args) => {
    const kbId = asStr(args["kbId"]);
    const fileId = asStr(args["fileId"]);
    const content = asStr(args["content"]);
    const options = asObj(args["options"]);
    const chunkSize = typeof options["chunkSize"] === "number" ? options["chunkSize"] : 500;
    const chunkCount = Math.max(1, Math.ceil(content.length / Math.max(1, chunkSize)));
    const provider = asStr(options["provider"], "keyword") === "openai" ? "openai" : "keyword";
    const dim = provider === "openai" ? 1536 : 256;
    const nextChunks: ChunkRow[] = [];
    for (let i = 0; i < chunkCount; i += 1) {
      nextChunks.push({
        id: `${kbId}__${fileId}#${i}`,
        kbId,
        fileId,
        chunkIndex: i,
        content: content.slice(i * chunkSize, (i + 1) * chunkSize),
        hasEmbedding: true,
        embeddingDim: dim,
        embeddingProvider: provider,
      });
    }
    store.chunks = store.chunks
      .filter((c) => !(c.kbId === kbId && c.fileId === fileId))
      .concat(nextChunks);
    const docId = `${kbId}__${fileId}`;
    const row: DocRow = { id: docId, kbId, filename: fileId, content, source: "disk" };
    const existing = store.docs.findIndex((d) => d.kbId === kbId && d.filename === fileId);
    if (existing >= 0) store.docs[existing] = row;
    else store.docs.push(row);
    return {
      kbId,
      fileId,
      docId,
      chunkCount: nextChunks.length,
      chunkIds: nextChunks.map((c) => c.id),
      provider,
      dim,
    };
  });
  mock.handle("knowledge", "deleteDocument", (args) => {
    const kbId = asStr(args["kbId"]);
    const fileId = asStr(args["fileId"]);
    const docId = `${kbId}__${fileId}`;
    const beforeDocs = store.docs.length;
    const beforeChunks = store.chunks.length;
    store.docs = store.docs.filter((d) => !(d.kbId === kbId && d.filename === fileId));
    store.chunks = store.chunks.filter((c) => !(c.kbId === kbId && c.fileId === fileId));
    return {
      docId,
      deletedDocument: store.docs.length < beforeDocs,
      deletedChunks: beforeChunks - store.chunks.length,
    };
  });
  mock.handle("knowledge", "createBase", (args) => {
    const input = asObj(args["input"]);
    const base: BaseRow = {
      id: `kb-${store.bases.length + 1}`,
      name: asStr(input["name"]),
      description: asStr(input["description"]),
      createdAt: "2026-01-03T09:00:00.000Z",
    };
    store.bases.push(base);
    return json(base);
  });
  mock.handle("knowledge", "updateBase", (args) => {
    const kbId = asStr(args["kbId"]);
    const patch = asObj(args["patch"]);
    const base = store.bases.find((b) => b.id === kbId);
    if (base === undefined) {
      throw Object.assign(new Error(`knowledge base "${kbId}" does not exist`), {
        code: "knowledge/base-not-found",
      });
    }
    if (typeof patch["name"] === "string") base.name = patch["name"];
    if (typeof patch["description"] === "string") base.description = patch["description"];
    return json(base);
  });
  mock.handle("knowledge", "deleteBase", (args) => {
    const kbId = asStr(args["kbId"]);
    const deletedDocuments = store.docs.filter((d) => d.kbId === kbId).length;
    const deletedChunks = store.chunks.filter((c) => c.kbId === kbId).length;
    const before = store.bases.length;
    store.bases = store.bases.filter((b) => b.id !== kbId);
    store.docs = store.docs.filter((d) => d.kbId !== kbId);
    store.chunks = store.chunks.filter((c) => c.kbId !== kbId);
    return { kbId, deletedBase: store.bases.length < before, deletedDocuments, deletedChunks };
  });
  mock.handle("knowledge", "reembedKeyword", () => ({ updated: 2, skipped: 1 }));
  mock.handle("knowledge", "search", (args) => {
    const options = asObj(args["options"]);
    if (asStr(options["provider"], "keyword") === "openai") {
      throw Object.assign(
        new Error(
          "query embedding failed: knowledge: credential MYCHAT_MODEL_OPENAI is not configured"
        ),
        { code: "knowledge/embed-failed" }
      );
    }
    return json(store.searchHits);
  });
  mock.handle("knowledge", "buildContext", () => json(store.contextResult));
  mock.handle("knowledge", "sessionKnowledge", (args) => {
    const sessionId = asStr(args["sessionId"]);
    return { sessionId, kbIds: store.mounted[sessionId] ?? [] };
  });
  mock.handle("chat", "listConversations", () => json(store.conversations));
  mock.handle("chat", "setConversationKb", (args) => {
    const sessionId = asStr(args["sessionId"]);
    const raw = args["kbIds"];
    const kbIds = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
    store.mounted[sessionId] = kbIds;
    return { sessionId, kbIds };
  });
}

function setup(
  store?: Partial<Store>,
  hostOptions?: MockHostOptions
): {
  store: Store;
  mock: MockKernel;
  host: PanelHostApi;
  hostMock: ReturnType<typeof createMockHost>;
} {
  const st = seedStore(store);
  const mock = createMockKernel();
  installHandlers(mock, st);
  const hostMock = createMockHost(hostOptions ?? {});
  return { store: st, mock, host: hostMock.host, hostMock };
}

function callsOf(mock: MockKernel, ns: string, method: string): JsonObject[] {
  return mock.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KnowledgePanel 外壳与知识库 tab（三态 / 列表 / 新建 / 编辑 / 删除）", () => {
  it("三 tab（知识库/检索调试/会话挂载）；加载态 → 知识库列表 + 统计 + 选中库文档空态；默认选中第一个库", async () => {
    const { mock, host } = setup({ docs: [], chunks: [] });
    renderPanel(mock.client, host);

    expect(screen.getByTestId("panel-knowledge")).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["知识库", "检索调试", "会话挂载"]);
    expect(screen.getByTestId("knowledge-bases-loading")).toBeTruthy();

    const list = await screen.findByTestId("knowledge-bases-list");
    expect(within(list).getByText("库一")).toBeTruthy();
    expect(within(list).getByText("第一库")).toBeTruthy();
    expect(within(list).getByText("创建于 2026-01-01 08:00")).toBeTruthy();
    expect(within(list).getByText("库二")).toBeTruthy();
    expect(screen.getByTestId("knowledge-bases-count").textContent).toContain("2");

    // 统计（stats）：base=2 docs=0 chunks=0
    expect(screen.getByTestId("knowledge-stat-bases").textContent).toBe("2");
    expect(screen.getByTestId("knowledge-stat-documents").textContent).toBe("0");
    expect(screen.getByTestId("knowledge-stat-chunks").textContent).toBe("0");

    // 默认选中第一个库，拉取其文档（wire 形参名 kbId）
    expect(await screen.findByTestId("knowledge-docs-empty")).toBeTruthy();
    expect(screen.getByTestId("knowledge-detail-name").textContent).toBe("库一");
    expect(callsOf(mock, "knowledge", "listBases")[0]).toEqual({});
    expect(callsOf(mock, "knowledge", "listDocuments")[0]).toEqual({ kbId: "kb-1" });
  });

  it("列表加载失败（非降级业务错误）→ ErrorState（含错误码）→ 重试成功 → 空态", async () => {
    const { mock, host } = setup({ bases: [], docs: [], chunks: [] });
    mock.failNext("knowledge", "listBases", "knowledge/internal", "domain exploded");
    renderPanel(mock.client, host);

    const error = await screen.findByTestId("knowledge-bases-error");
    expect(error.textContent).toContain("knowledge/internal");
    expect(error.textContent).toContain("domain exploded");
    expect(screen.getByTestId("knowledge-bases-retry")).toBeTruthy();

    fireEvent.click(screen.getByTestId("knowledge-bases-retry"));
    expect(await screen.findByTestId("knowledge-bases-empty")).toBeTruthy();
    expect(callsOf(mock, "knowledge", "listBases")).toHaveLength(2);
    expect(callsOf(mock, "knowledge", "listBases")[0]).toEqual({});
  });

  it("新建知识库：必填校验 → 创建（wire {input:{name,description}}）→ 选中新库；服务端错误回显", async () => {
    const { mock, host } = setup({ docs: [], chunks: [] });
    renderPanel(mock.client, host);
    await screen.findByTestId("knowledge-bases-list");

    fireEvent.click(screen.getByTestId("knowledge-base-new"));
    expect(screen.getByTestId("knowledge-base-create-form")).toBeTruthy();

    // 必填校验：空名称不发请求
    fireEvent.click(screen.getByTestId("knowledge-base-create-submit"));
    expect(screen.getByTestId("knowledge-base-form-error").textContent).toBe("请填写知识库名称");
    expect(callsOf(mock, "knowledge", "createBase")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("knowledge-base-name"), { target: { value: "新手册" } });
    fireEvent.change(screen.getByTestId("knowledge-base-desc"), { target: { value: "说明文字" } });
    fireEvent.click(screen.getByTestId("knowledge-base-create-submit"));

    const notice = await screen.findByTestId("knowledge-notice");
    expect(notice.textContent).toContain("已创建知识库「新手册」");
    expect(callsOf(mock, "knowledge", "createBase")[0]).toEqual({
      input: { name: "新手册", description: "说明文字" },
    });
    // 新库 kb-3 出现并被选中
    expect(await screen.findByTestId("knowledge-base-kb-3")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-detail-name").textContent).toBe("新手册");
    });
    expect(callsOf(mock, "knowledge", "listDocuments").some((a) => a["kbId"] === "kb-3")).toBe(
      true
    );

    // 服务端错误（如非法参数）→ 表单内回显 code: message
    mock.failNext(
      "knowledge",
      "createBase",
      "knowledge/invalid-argument",
      "name must be a non-empty string"
    );
    fireEvent.click(screen.getByTestId("knowledge-base-new"));
    fireEvent.change(screen.getByTestId("knowledge-base-name"), { target: { value: "坏名字" } });
    fireEvent.click(screen.getByTestId("knowledge-base-create-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-base-form-error").textContent).toContain(
        "knowledge/invalid-argument"
      );
    });
  });

  it("编辑知识库 + 删除知识库（两步确认 → deleteBase {kbId} → 级联计数 notice → 选中回退）", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);
    await screen.findByTestId("knowledge-bases-list");
    await screen.findByTestId("knowledge-doc-guide.md");

    // 编辑
    fireEvent.click(screen.getByTestId("knowledge-base-edit-kb-1"));
    const editName = screen.getByTestId("knowledge-base-edit-name-kb-1");
    expect((editName as HTMLInputElement).value).toBe("库一");
    fireEvent.change(editName, { target: { value: "库一改" } });
    fireEvent.change(screen.getByTestId("knowledge-base-edit-desc-kb-1"), {
      target: { value: "新描述" },
    });
    fireEvent.click(screen.getByTestId("knowledge-base-edit-save-kb-1"));
    const notice = await screen.findByTestId("knowledge-notice");
    expect(notice.textContent).toContain("已更新知识库「库一改」");
    expect(callsOf(mock, "knowledge", "updateBase")[0]).toEqual({
      kbId: "kb-1",
      patch: { name: "库一改", description: "新描述" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-base-kb-1").textContent).toContain("库一改");
    });

    // 删除：先取消（不调用 deleteBase），再确认
    fireEvent.click(screen.getByTestId("knowledge-base-delete-kb-1"));
    expect(screen.getByTestId("knowledge-base-delete-confirm-kb-1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("knowledge-base-delete-cancel-kb-1"));
    expect(callsOf(mock, "knowledge", "deleteBase")).toHaveLength(0);

    fireEvent.click(screen.getByTestId("knowledge-base-delete-kb-1"));
    fireEvent.click(screen.getByTestId("knowledge-base-delete-confirm-kb-1"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-notice").textContent).toContain(
        "已删除知识库「库一改」（文档 3，分块 3）"
      );
    });
    expect(callsOf(mock, "knowledge", "deleteBase")[0]).toEqual({ kbId: "kb-1" });
    await waitFor(() => {
      expect(screen.queryByTestId("knowledge-base-kb-1")).toBeNull();
    });
    // 选中回退到剩余的第一个库
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-detail-name").textContent).toBe("库二");
    });
  });

  it("文档列表：分块预览（按 fileId / legacyFileId 客户端过滤）→ 重建索引（getDocument → indexDocument）→ 删除文档 → reembedKeyword", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);
    await screen.findByTestId("knowledge-docs-list");

    // 文档摘要：guide.md 2 块 / legacy.md 1 块（经 legacyFileId 归属）/ empty.md 0 块
    expect(screen.getByTestId("knowledge-doc-meta-guide.md").textContent).toContain("分块 2");
    expect(screen.getByTestId("knowledge-doc-meta-legacy.md").textContent).toContain("分块 1");
    expect(screen.getByTestId("knowledge-doc-meta-empty.md").textContent).toContain("分块 0");
    expect(screen.getByTestId("knowledge-doc-legacy.md").textContent).toContain("磁盘+迁移");
    expect(screen.getByTestId("knowledge-doc-empty.md").textContent).toContain("未嵌入");

    // 分块预览 guide.md：只显示 fileId === guide.md 的块（不混入旧块）。
    // 注：wire 实参是 {kbId}（不带 fileId），客户端按文档归属过滤。
    fireEvent.click(screen.getByTestId("knowledge-doc-chunks-guide.md"));
    const panel = await screen.findByTestId("knowledge-chunks-panel");
    expect(await within(panel).findByTestId("knowledge-chunk-0")).toBeTruthy();
    expect(within(panel).getByText("指南第一块")).toBeTruthy();
    expect(within(panel).getByText("指南第二块")).toBeTruthy();
    expect(within(panel).queryByText("旧块内容")).toBeNull();
    expect(within(panel).getByTestId("knowledge-chunk-meta-0").textContent).toContain("256d");
    expect(within(panel).getByTestId("knowledge-chunk-meta-0").textContent).toContain("keyword");
    expect(callsOf(mock, "knowledge", "listChunks")[0]).toEqual({ kbId: "kb-1" });

    // legacy.md 的分块带 legacyFileId=old-file
    fireEvent.click(screen.getByTestId("knowledge-doc-chunks-legacy.md"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-chunks-panel").textContent).toContain("旧块内容");
    });
    expect(screen.getByTestId("knowledge-chunks-panel").textContent).toContain("未嵌入");
    fireEvent.click(screen.getByTestId("knowledge-chunks-close"));
    expect(screen.queryByTestId("knowledge-chunks-panel")).toBeNull();

    // 重建索引：getDocument(docId) → indexDocument(kbId, fileId, content, options)
    fireEvent.click(screen.getByTestId("knowledge-doc-reindex-guide.md"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-notice").textContent).toContain(
        "已重建「guide.md」：1 块"
      );
    });
    expect(callsOf(mock, "knowledge", "getDocument")).toEqual([{ docId: "kb-1__guide.md" }]);
    expect(callsOf(mock, "knowledge", "indexDocument")[0]).toEqual({
      kbId: "kb-1",
      fileId: "guide.md",
      content: "# 指南 正文",
      options: { chunkSize: 500, overlap: 50, provider: "keyword" },
    });

    // 原文为空 → 不执行重建
    const indexCallsBefore = callsOf(mock, "knowledge", "indexDocument").length;
    fireEvent.click(await screen.findByTestId("knowledge-doc-reindex-empty.md"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-notice").textContent).toContain(
        "读取不到文档原文，未执行重建"
      );
    });
    expect(callsOf(mock, "knowledge", "indexDocument")).toHaveLength(indexCallsBefore);

    // reembedKeyword（当前选中库）
    fireEvent.click(screen.getByTestId("knowledge-reembed"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-notice").textContent).toContain(
        "keyword 向量已重算：更新 2，跳过 1"
      );
    });
    expect(callsOf(mock, "knowledge", "reembedKeyword")[0]).toEqual({ kbId: "kb-1" });

    // 删除文档：两步确认 → deleteDocument {kbId,fileId}
    fireEvent.click(await screen.findByTestId("knowledge-doc-delete-guide.md"));
    fireEvent.click(screen.getByTestId("knowledge-doc-delete-confirm-guide.md"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-notice").textContent).toContain(
        "已删除文档「guide.md」（分块 1）"
      );
    });
    expect(callsOf(mock, "knowledge", "deleteDocument")[0]).toEqual({
      kbId: "kb-1",
      fileId: "guide.md",
    });
    await waitFor(() => {
      expect(screen.queryByTestId("knowledge-doc-guide.md")).toBeNull();
    });
  });
});

describe("KnowledgePanel 导入（文本直读 / host.docs 提取与 OCR / 粘贴文本）", () => {
  it("选择 .md 文件 → host.dialog.openFile + host.fs.readText → indexDocument（wire {kbId,fileId,content,options}）→ 列表刷新", async () => {
    const { mock, host, hostMock } = setup(undefined, {
      openFileResult: "C:/docs/picked.md",
      files: { "C:/docs/picked.md": "导入内容 hello" },
    });
    renderPanel(mock.client, host);
    await screen.findByTestId("knowledge-docs-list");

    const formats = screen.getByTestId("knowledge-import-formats");
    expect(formats.textContent).toContain("extract_document_text");
    expect(formats.textContent).toContain("ocr_image");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    const notice = await screen.findByTestId("knowledge-notice");
    expect(notice.textContent).toContain("已导入「picked.md」：1 块（keyword，256 维）");

    const openCalls = hostMock.calls.filter((c) => c.api === "dialog" && c.method === "openFile");
    expect(openCalls).toHaveLength(1);
    const filterArg = openCalls[0]?.args[0] as
      { filters?: Array<{ extensions: string[] }> } | undefined;
    expect(filterArg?.filters?.[0]?.extensions).toContain("md");
    expect(filterArg?.filters?.[0]?.extensions).toContain("pdf");
    expect(
      hostMock.calls.some(
        (c) => c.api === "fs" && c.method === "readText" && c.args[0] === "C:/docs/picked.md"
      )
    ).toBe(true);

    expect(callsOf(mock, "knowledge", "indexDocument")[0]).toEqual({
      kbId: "kb-1",
      fileId: "picked.md",
      content: "导入内容 hello",
      options: { chunkSize: 500, overlap: 50, provider: "keyword" },
    });
    expect(await screen.findByTestId("knowledge-doc-picked.md")).toBeTruthy();
    expect(callsOf(mock, "knowledge", "listDocuments").length).toBeGreaterThanOrEqual(2);
    // 文本直读不经宿主 docs 能力
    expect(hostMock.calls.some((c) => c.api === "docs")).toBe(false);
  });

  it("选择 PDF → host.docs.extractDocumentText(path) → 内容进分块索引（indexDocument wire 断言）→ 文档列表与分块预览可见", async () => {
    const s = setup(undefined, { openFileResult: "C:/docs/manual.pdf" });
    const extract = vi.fn(async (_path: string) => "PDF 提取出的正文内容");
    const ocr = vi.fn(async (_path: string) => "不应走到 OCR");
    s.hostMock.host.docs.extractDocumentText = extract;
    s.hostMock.host.docs.ocrImage = ocr;
    renderPanel(s.mock.client, s.host);
    await screen.findByTestId("knowledge-docs-list");

    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    const notice = await screen.findByTestId("knowledge-notice");
    expect(notice.textContent).toContain("已导入「manual.pdf」：1 块（keyword，256 维）");
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledWith("C:/docs/manual.pdf");
    expect(ocr).not.toHaveBeenCalled();
    expect(s.hostMock.calls.some((c) => c.api === "fs" && c.method === "readText")).toBe(false);
    expect(callsOf(s.mock, "knowledge", "indexDocument")[0]).toEqual({
      kbId: "kb-1",
      fileId: "manual.pdf",
      content: "PDF 提取出的正文内容",
      options: { chunkSize: 500, overlap: 50, provider: "keyword" },
    });
    const row = await screen.findByTestId("knowledge-doc-manual.pdf");
    expect(row.textContent).toContain("已嵌入");
    // 提取出的文本进入分块预览
    fireEvent.click(await screen.findByTestId("knowledge-doc-chunks-manual.pdf"));
    const chunksPanel = await screen.findByTestId("knowledge-chunks-panel");
    expect(await within(chunksPanel).findByTestId("knowledge-chunk-0")).toBeTruthy();
    expect(chunksPanel.textContent).toContain("PDF 提取出的正文内容");
  });

  it("按文件类型路由：DOCX → host.docs.extractDocumentText；PNG 图片 → host.docs.ocrImage（互不串调）", async () => {
    // DOCX → extractDocumentText
    const docx = setup(undefined, { openFileResult: "C:/docs/spec.docx" });
    const extract = vi.fn(async (_path: string) => "DOCX 提取文本");
    const ocr = vi.fn(async (_path: string) => "不应调用");
    docx.hostMock.host.docs.extractDocumentText = extract;
    docx.hostMock.host.docs.ocrImage = ocr;
    renderPanel(docx.mock.client, docx.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    expect((await screen.findByTestId("knowledge-notice")).textContent).toContain(
      "已导入「spec.docx」：1 块（keyword，256 维）"
    );
    expect(extract).toHaveBeenCalledWith("C:/docs/spec.docx");
    expect(ocr).not.toHaveBeenCalled();
    expect(callsOf(docx.mock, "knowledge", "indexDocument")[0]?.["content"]).toBe("DOCX 提取文本");
    cleanup();

    // PNG → ocrImage
    const png = setup(undefined, { openFileResult: "C:/docs/scan.png" });
    const extract2 = vi.fn(async (_path: string) => "不应调用");
    const ocr2 = vi.fn(async (_path: string) => "OCR 识别出的文字");
    png.hostMock.host.docs.extractDocumentText = extract2;
    png.hostMock.host.docs.ocrImage = ocr2;
    renderPanel(png.mock.client, png.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    expect((await screen.findByTestId("knowledge-notice")).textContent).toContain(
      "已导入「scan.png」：1 块（keyword，256 维）"
    );
    expect(ocr2).toHaveBeenCalledWith("C:/docs/scan.png");
    expect(extract2).not.toHaveBeenCalled();
    expect(callsOf(png.mock, "knowledge", "indexDocument")[0]?.["content"]).toBe(
      "OCR 识别出的文字"
    );
  });

  it("host.docs 错误态：host/unsupported → 友好降级提示；host/denied → 授权提示；host/unavailable → 提取/OCR 失败；空结果 → noText；取消无动作；均不写索引", async () => {
    // host/unsupported（.doc 经 extractDocumentText 被宿主拒绝）
    const unsupported = setup(undefined, { openFileResult: "C:/docs/old.doc" });
    unsupported.hostMock.host.docs.extractDocumentText = vi.fn(async () => {
      throw new HostError("host/unsupported", "暂不支持的文件类型: .doc");
    });
    renderPanel(unsupported.mock.client, unsupported.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    let err = await screen.findByTestId("knowledge-import-error");
    expect(err.textContent).toContain("宿主不支持提取该格式");
    expect(err.textContent).toContain("暂不支持的文件类型: .doc");
    expect(err.textContent).toContain("粘贴文本导入");
    expect(callsOf(unsupported.mock, "knowledge", "indexDocument")).toHaveLength(0);
    expect(screen.queryByTestId("knowledge-notice")).toBeNull();
    cleanup();

    // host/denied（未经 openFile 授权 / 越权路径）
    const denied = setup(undefined, { openFileResult: "C:/docs/secret.pdf" });
    denied.hostMock.host.docs.extractDocumentText = vi.fn(async () => {
      throw new HostError("host/denied", "未授权读取该路径");
    });
    renderPanel(denied.mock.client, denied.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    err = await screen.findByTestId("knowledge-import-error");
    expect(err.textContent).toContain("无权读取该文件");
    expect(err.textContent).toContain("未授权读取该路径");
    expect(err.textContent).toContain("选择文件");
    expect(callsOf(denied.mock, "knowledge", "indexDocument")).toHaveLength(0);
    cleanup();

    // host/unavailable（文档解析失败）→ 文档提取失败
    const parseFail = setup(undefined, { openFileResult: "C:/docs/broken.pdf" });
    parseFail.hostMock.host.docs.extractDocumentText = vi.fn(async () => {
      throw new HostError("host/unavailable", "PDF 解析失败: bad xref");
    });
    renderPanel(parseFail.mock.client, parseFail.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    err = await screen.findByTestId("knowledge-import-error");
    expect(err.textContent).toContain("文档提取失败");
    expect(err.textContent).toContain("host/unavailable");
    expect(err.textContent).toContain("PDF 解析失败: bad xref");
    expect(callsOf(parseFail.mock, "knowledge", "indexDocument")).toHaveLength(0);
    cleanup();

    // host/unavailable（图片 OCR 未安装 tesseract）→ 图片 OCR 失败
    const ocrDown = setup(undefined, { openFileResult: "C:/docs/scan.jpg" });
    const ocrMock = vi.fn(async () => {
      throw new HostError("host/unavailable", "未安装 tesseract");
    });
    ocrDown.hostMock.host.docs.ocrImage = ocrMock;
    renderPanel(ocrDown.mock.client, ocrDown.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    err = await screen.findByTestId("knowledge-import-error");
    expect(err.textContent).toContain("图片 OCR 失败");
    expect(err.textContent).toContain("host/unavailable");
    expect(err.textContent).toContain("未安装 tesseract");
    expect(ocrMock).toHaveBeenCalledWith("C:/docs/scan.jpg");
    expect(callsOf(ocrDown.mock, "knowledge", "indexDocument")).toHaveLength(0);
    cleanup();

    // 提取结果为空（扫描件 / OCR 空结果）→ noText，不写索引
    const blank = setup(undefined, { openFileResult: "C:/docs/blank.pdf" });
    blank.hostMock.host.docs.extractDocumentText = vi.fn(async () => "   ");
    renderPanel(blank.mock.client, blank.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    err = await screen.findByTestId("knowledge-import-error");
    expect(err.textContent).toBe("未提取到文本内容（扫描件或图片可能无法识别）");
    expect(callsOf(blank.mock, "knowledge", "indexDocument")).toHaveLength(0);
    cleanup();

    // 取消选择（openFile 返回空串）：不报错、不调用 docs/内核
    const cancel = setup(undefined, { openFileResult: "" });
    const cancelExtract = vi.fn(async () => "不应调用");
    cancel.hostMock.host.docs.extractDocumentText = cancelExtract;
    renderPanel(cancel.mock.client, cancel.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    await waitFor(() => {
      expect(cancel.hostMock.calls.some((c) => c.api === "dialog" && c.method === "openFile")).toBe(
        true
      );
    });
    expect(screen.queryByTestId("knowledge-import-error")).toBeNull();
    expect(cancelExtract).not.toHaveBeenCalled();
    expect(callsOf(cancel.mock, "knowledge", "indexDocument")).toHaveLength(0);
  });

  it("粘贴文本导入：必填/分块参数校验 → openai 嵌入字段 → indexDocument options 带 embed；不支持的扩展名提示", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);
    await screen.findByTestId("knowledge-docs-list");

    fireEvent.click(screen.getByTestId("knowledge-import-paste-toggle"));
    expect(screen.getByTestId("knowledge-import-paste-form")).toBeTruthy();

    // 文件名必填
    fireEvent.click(screen.getByTestId("knowledge-import-submit"));
    expect((await screen.findByTestId("knowledge-import-error")).textContent).toBe("请填写文件名");

    fireEvent.change(screen.getByTestId("knowledge-import-name"), {
      target: { value: "notes.md" },
    });
    fireEvent.click(screen.getByTestId("knowledge-import-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-import-error").textContent).toBe("请填写文本内容");
    });

    fireEvent.change(screen.getByTestId("knowledge-import-content"), {
      target: { value: "一 二 三" },
    });
    // 分块参数非法：overlap >= chunkSize
    fireEvent.change(screen.getByTestId("knowledge-import-chunk-size"), {
      target: { value: "100" },
    });
    fireEvent.change(screen.getByTestId("knowledge-import-overlap"), { target: { value: "100" } });
    fireEvent.click(screen.getByTestId("knowledge-import-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-import-error").textContent).toContain("分块参数无效");
    });
    expect(callsOf(mock, "knowledge", "indexDocument")).toHaveLength(0);

    // 合法参数 + openai 嵌入
    fireEvent.change(screen.getByTestId("knowledge-import-overlap"), { target: { value: "20" } });
    expect(screen.queryByTestId("knowledge-import-embed-base-url")).toBeNull();
    fireEvent.change(screen.getByTestId("knowledge-import-provider"), {
      target: { value: "openai" },
    });
    expect(screen.getByTestId("knowledge-import-embed-base-url")).toBeTruthy();
    fireEvent.change(screen.getByTestId("knowledge-import-embed-base-url"), {
      target: { value: "http://127.0.0.1:8080/v1" },
    });
    fireEvent.change(screen.getByTestId("knowledge-import-embed-model"), {
      target: { value: "text-embedding-3-small" },
    });
    fireEvent.change(screen.getByTestId("knowledge-import-embed-cred"), {
      target: { value: "MYCHAT_MODEL_OPENAI" },
    });
    fireEvent.click(screen.getByTestId("knowledge-import-submit"));

    const notice = await screen.findByTestId("knowledge-notice");
    expect(notice.textContent).toContain("已导入「notes.md」：1 块（openai，1536 维）");
    expect(callsOf(mock, "knowledge", "indexDocument")[0]).toEqual({
      kbId: "kb-1",
      fileId: "notes.md",
      content: "一 二 三",
      options: {
        chunkSize: 100,
        overlap: 20,
        provider: "openai",
        embed: {
          baseURL: "http://127.0.0.1:8080/v1",
          model: "text-embedding-3-small",
          credentialRef: "MYCHAT_MODEL_OPENAI",
        },
      },
    });

    // 不支持的扩展名（.exe）→ 提示，不读文件
    cleanup();
    const other = setup(undefined, { openFileResult: "C:/docs/tool.exe" });
    renderPanel(other.mock.client, other.host);
    await screen.findByTestId("knowledge-docs-list");
    fireEvent.click(screen.getByTestId("knowledge-import-pick"));
    const err = await screen.findByTestId("knowledge-import-error");
    expect(err.textContent).toContain("不支持的文件类型 exe");
    expect(err.textContent).toContain(".md");
    expect(other.hostMock.calls.some((c) => c.api === "fs" && c.method === "readText")).toBe(false);
    expect(callsOf(other.mock, "knowledge", "indexDocument")).toHaveLength(0);
  });
});

describe("KnowledgePanel 检索调试台（search / buildContext）", () => {
  it("空查询与 Top K 校验 → 勾选知识库 + 模式 → search（wire {query,options}）→ 命中渲染（分数/打分类型/文件/KB/内容）→ 无命中 → 注入上下文预览", async () => {
    const hits: JsonValue[] = [
      {
        chunk_id: "c1",
        content: "重置密码：设置 → 安全",
        score: 0.912,
        score_kind: "rrf",
        kb_name: "库一",
        kb_id: "kb-1",
        file_name: "guide.md",
      },
      {
        chunk_id: "c2",
        content: "二次验证说明",
        score: 0.5,
        score_kind: "rrf",
        kb_name: "库二",
        kb_id: "kb-2",
        file_name: "faq.md",
      },
    ];
    const { store, mock, host } = setup({
      searchHits: hits,
      contextResult: {
        text: "【知识库】\n[1] guide.md\n重置密码：设置 → 安全",
        bytes: 42,
        truncated: true,
        sources: [hits[0] ?? null],
      },
    });
    renderPanel(mock.client, host, "tab=search");

    expect(screen.getByTestId("knowledge-search-tab")).toBeTruthy();
    await screen.findByTestId("knowledge-search-kb-kb-1");

    // 空查询校验
    fireEvent.click(screen.getByTestId("knowledge-search-run"));
    expect(screen.getByTestId("knowledge-search-error").textContent).toBe("请输入查询内容");
    expect(callsOf(mock, "knowledge", "search")).toHaveLength(0);

    // Top K 非法
    fireEvent.change(screen.getByTestId("knowledge-search-query"), {
      target: { value: "重置密码" },
    });
    fireEvent.change(screen.getByTestId("knowledge-search-topk"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("knowledge-search-run"));
    expect(screen.getByTestId("knowledge-search-error").textContent).toBe(
      "Top K 需为 1..50 的整数"
    );
    expect(callsOf(mock, "knowledge", "search")).toHaveLength(0);

    // 合法：topK=3 / mode=keyword / 勾选 kb-1
    fireEvent.change(screen.getByTestId("knowledge-search-topk"), { target: { value: "3" } });
    fireEvent.change(screen.getByTestId("knowledge-search-mode"), { target: { value: "keyword" } });
    const kb1Box = within(screen.getByTestId("knowledge-search-kb-kb-1")).getByRole("checkbox");
    fireEvent.click(kb1Box);
    fireEvent.click(screen.getByTestId("knowledge-search-run"));

    const results = await screen.findByTestId("knowledge-search-results");
    expect(callsOf(mock, "knowledge", "search")[0]).toEqual({
      query: "重置密码",
      options: { kbIds: ["kb-1"], mode: "keyword", topK: 3, provider: "keyword" },
    });
    expect(screen.getByTestId("knowledge-search-count").textContent).toBe("2");
    const hit0 = within(results).getByTestId("knowledge-hit-0");
    expect(hit0.textContent).toContain("guide.md");
    expect(hit0.textContent).toContain("库一");
    expect(hit0.textContent).toContain("重置密码：设置 → 安全");
    expect(within(hit0).getByTestId("knowledge-hit-score-0").textContent).toBe("分数 0.912");
    expect(within(hit0).getByTestId("knowledge-hit-kind-0").textContent).toBe("RRF");
    const hit1 = within(results).getByTestId("knowledge-hit-1");
    expect(hit1.textContent).toContain("0.500");
    expect(hit1.textContent).toContain("faq.md");
    expect(screen.getByTestId("knowledge-search-note").textContent).toContain("BM25");

    // buildContext：注入上下文预览（同 query/options；截断标记）
    fireEvent.click(screen.getByTestId("knowledge-search-context"));
    const preview = await screen.findByTestId("knowledge-context-preview");
    expect(callsOf(mock, "knowledge", "buildContext")[0]).toEqual({
      query: "重置密码",
      options: { kbIds: ["kb-1"], mode: "keyword", topK: 3, provider: "keyword" },
    });
    expect(within(preview).getByTestId("knowledge-context-meta").textContent).toContain("42");
    expect(within(preview).getByTestId("knowledge-context-meta").textContent).toContain("1 条来源");
    expect(within(preview).getByTestId("knowledge-context-truncated").textContent).toBe(
      "已截断至 8192 字节上限"
    );
    expect(within(preview).getByTestId("knowledge-context-text").textContent).toContain(
      "【知识库】"
    );

    // 无命中
    store.searchHits = [];
    fireEvent.click(screen.getByTestId("knowledge-search-run"));
    expect(await screen.findByTestId("knowledge-search-no-hit")).toBeTruthy();
    expect(screen.getByTestId("knowledge-search-count").textContent).toBe("0");
  });

  it("检索错误码 UI：嵌入凭据缺失（knowledge/embed-failed + credential 消息）→ 降级横幅 + CTA 跳 #/models", async () => {
    const { mock, host } = setup();
    const { navigate } = renderPanel(mock.client, host, "tab=search");
    await screen.findByTestId("knowledge-search-kb-kb-1");

    fireEvent.change(screen.getByTestId("knowledge-search-query"), {
      target: { value: "重置密码" },
    });
    fireEvent.change(screen.getByTestId("knowledge-search-provider"), {
      target: { value: "openai" },
    });
    // openai 查询嵌入缺少凭据时面板应提示配置 baseURL/model；这里直接填上再触发内核 embed-failed
    fireEvent.change(screen.getByTestId("knowledge-search-embed-base-url"), {
      target: { value: "http://127.0.0.1:8080/v1" },
    });
    fireEvent.click(screen.getByTestId("knowledge-search-run"));

    const degrade = await screen.findByTestId("knowledge-degrade-credential");
    expect(degrade.textContent).toContain("嵌入模型凭据未配置");
    expect(screen.getByTestId("knowledge-search-error").textContent).toContain(
      "knowledge/embed-failed"
    );
    expect(callsOf(mock, "knowledge", "search")[0]).toEqual({
      query: "重置密码",
      options: {
        mode: "hybrid",
        topK: 5,
        provider: "openai",
        embed: { baseURL: "http://127.0.0.1:8080/v1" },
      },
    });

    fireEvent.click(screen.getByTestId("knowledge-degrade-credential-action"));
    expect(navigate).toHaveBeenCalledWith("#/models");
  });

  it("SCHEMA_TOO_NEW → 只读降级横幅，写操作按钮全部禁用", async () => {
    const { mock, host } = setup();
    mock.failNext(
      "knowledge",
      "listDocuments",
      "SCHEMA_TOO_NEW",
      "mychat_knowledge was written by a newer version"
    );
    renderPanel(mock.client, host);

    const degrade = await screen.findByTestId("knowledge-degrade-schemaTooNew");
    expect(degrade.textContent).toContain("数据由更新版本写入");
    // 列表已加载（只读展示）
    expect(screen.getByTestId("knowledge-bases-list")).toBeTruthy();
    const disabled = (testId: string): boolean =>
      (screen.getByTestId(testId) as HTMLButtonElement).disabled;
    expect(disabled("knowledge-base-new")).toBe(true);
    expect(disabled("knowledge-base-delete-kb-1")).toBe(true);
    expect(disabled("knowledge-import-pick")).toBe(true);
    expect(disabled("knowledge-import-paste-toggle")).toBe(true);
    expect(disabled("knowledge-reembed")).toBe(true);
  });

  it("内核未就绪（kernel/starting）→ 降级占位 → 内核恢复后重试成功", async () => {
    const { mock, host } = setup({ bases: [], docs: [], chunks: [] });
    mock.setState("starting");
    renderPanel(mock.client, host);

    const degrade = await screen.findByTestId("knowledge-degrade-kernel");
    expect(degrade.textContent).toContain("内核暂不可用");
    expect(screen.queryByTestId("knowledge-bases-list")).toBeNull();

    mock.setState("ready");
    fireEvent.click(screen.getByTestId("knowledge-degrade-kernel-retry"));
    expect(await screen.findByTestId("knowledge-bases-empty")).toBeTruthy();
    expect(callsOf(mock, "knowledge", "listBases")).toHaveLength(2);
  });
});

describe("KnowledgePanel 会话挂载（conv_kb：knowledge/sessionKnowledge 读 · chat/setConversationKb 写）", () => {
  it("会话列表 → 选会话读取挂载 → 勾选知识库 → 保存（wire {sessionId,kbIds}）→ 切换会话加载不同挂载", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host, "tab=mount");

    expect(screen.getByTestId("knowledge-mount-tab")).toBeTruthy();
    expect(screen.getByTestId("knowledge-mount-hint")).toBeTruthy();
    const convList = await screen.findByTestId("knowledge-mount-conv-list");
    expect(within(convList).getByText("工作会话")).toBeTruthy();
    expect(within(convList).getByText("未命名会话")).toBeTruthy();

    // 选中 s-1：读取挂载（kb-1）
    fireEvent.click(screen.getByTestId("knowledge-mount-conv-s-1"));
    await screen.findByTestId("knowledge-mount-kb-kb-1");
    expect(callsOf(mock, "knowledge", "sessionKnowledge")[0]).toEqual({ sessionId: "s-1" });
    expect(screen.getByTestId("knowledge-mount-title").textContent).toBe("工作会话");
    expect(screen.getByTestId("knowledge-mount-count").textContent).toBe("已挂载 1 个");
    const kb1 = within(screen.getByTestId("knowledge-mount-kb-kb-1")).getByRole("checkbox");
    const kb2 = within(screen.getByTestId("knowledge-mount-kb-kb-2")).getByRole("checkbox");
    expect((kb1 as HTMLInputElement).checked).toBe(true);
    expect((kb2 as HTMLInputElement).checked).toBe(false);

    // 勾选 kb-2 → 保存
    fireEvent.click(kb2);
    expect(screen.getByTestId("knowledge-mount-count").textContent).toBe("已挂载 2 个");
    fireEvent.click(screen.getByTestId("knowledge-mount-save"));
    const notice = await screen.findByTestId("knowledge-mount-notice");
    expect(notice.textContent).toContain("已保存：挂载 2 个知识库");
    expect(callsOf(mock, "chat", "setConversationKb")[0]).toEqual({
      sessionId: "s-1",
      kbIds: ["kb-1", "kb-2"],
    });
    expect(screen.getByTestId("knowledge-mount-count").textContent).toBe("已挂载 2 个");

    // 切换到 s-2：空挂载
    fireEvent.click(screen.getByTestId("knowledge-mount-conv-s-2"));
    await waitFor(() => {
      expect(
        callsOf(mock, "knowledge", "sessionKnowledge").some((a) => a["sessionId"] === "s-2")
      ).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getByTestId("knowledge-mount-count").textContent).toBe("已挂载 0 个");
    });
    expect(screen.getByTestId("knowledge-mount-title").textContent).toBe("未命名会话");
    expect(
      (
        within(screen.getByTestId("knowledge-mount-kb-kb-1")).getByRole(
          "checkbox"
        ) as HTMLInputElement
      ).checked
    ).toBe(false);
  });

  it("挂载：会话列表加载失败（非降级）→ ErrorState → 重试成功；挂载读取失败 → 错误态可重试", async () => {
    const { mock, host } = setup();
    mock.failNext(
      "chat",
      "listConversations",
      "chat/storage-unavailable",
      "chat domain unavailable"
    );
    renderPanel(mock.client, host, "tab=mount");

    const err = await screen.findByTestId("knowledge-mount-convs-error");
    expect(err.textContent).toContain("会话列表加载失败");
    expect(err.textContent).toContain("chat/storage-unavailable");
    fireEvent.click(within(err).getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("knowledge-mount-conv-s-1")).toBeTruthy();

    // 挂载读取失败 → 错误态 → 重试恢复
    mock.failNext("knowledge", "sessionKnowledge", "knowledge/invalid-argument", "sessionId 必填");
    fireEvent.click(screen.getByTestId("knowledge-mount-conv-s-1"));
    const mountErr = await screen.findByTestId("knowledge-mount-load-error");
    expect(mountErr.textContent).toContain("挂载信息加载失败");
    expect(mountErr.textContent).toContain("knowledge/invalid-argument");
    fireEvent.click(screen.getByTestId("knowledge-mount-load-retry"));
    expect(await screen.findByTestId("knowledge-mount-kb-kb-1")).toBeTruthy();
    expect(screen.getByTestId("knowledge-mount-count").textContent).toBe("已挂载 1 个");
  });
});
