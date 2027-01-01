// @vitest-environment jsdom
// panels/memory/memory.test.tsx — 记忆面板组件测试（W8-E）：三 tab / 三态 / CRUD / 启用开关 / 标签筛选 /
// 权重 / 持久化来源 / 检索预览 / 记忆图谱 SVG / 错误与降级 UI。
// mock 用 createMockKernel（按 memory ns 真实 wire 形状回包：list/save {memory}/delete {id}/search {query,options}/tags/reembed）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import { createMockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import MemoryPanel from "./index";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

// 让宿主 i18n.t 返回 key → 走面板分片回退（zh 默认）。
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function renderPanel(
  kernel: KernelClient,
  host: PanelHostApi,
  params = ""
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "memory",
    params: new URLSearchParams(params),
    navigate,
    host,
    kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<MemoryPanel {...props} />);
  return { navigate };
}

// ── 内存 store：按 kernel-memory 真实返回形状（MemoryView / ScoredMemory）回包 ──

interface MemoryRow {
  id: string;
  content: string;
  tags: string[];
  enabled: boolean;
  weight: number;
  createdAt: string;
  updatedAt: string;
  hasEmbedding: boolean;
}

interface SearchRow {
  id: string;
  content: string;
  tags: string[];
  weight: number;
  updatedAt: string;
  similarity: number;
  score: number;
}

interface MStore {
  memories: MemoryRow[];
  searchResults: SearchRow[];
  tagList: Array<{ tag: string; count: number }>;
  reembedResult: { total: number; updated: number; skipped: number };
  seq: number;
}

function seedStore(overrides?: Partial<MStore>): MStore {
  return {
    memories: [
      {
        id: "mem-1",
        content: "用户偏好简洁的中文回答",
        tags: ["偏好", "工作"],
        enabled: true,
        weight: 2,
        createdAt: "2026-01-01T08:00:00.000Z",
        updatedAt: "2026-01-05T09:30:00.000Z",
        hasEmbedding: true,
      },
      {
        id: "mem-2",
        content: "项目截止日期是每周五",
        tags: ["工作"],
        enabled: false,
        weight: 1,
        createdAt: "2026-01-02T08:00:00.000Z",
        updatedAt: "2026-01-04T09:30:00.000Z",
        hasEmbedding: false,
      },
    ],
    searchResults: [],
    tagList: [
      { tag: "工作", count: 2 },
      { tag: "偏好", count: 1 },
    ],
    reembedResult: { total: 2, updated: 1, skipped: 1 },
    seq: 0,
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

function view(row: MemoryRow): Record<string, JsonValue> {
  return {
    id: row.id,
    content: row.content,
    tags: row.tags,
    enabled: row.enabled,
    weight: row.weight,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    hasEmbedding: row.hasEmbedding,
  };
}

function installHandlers(mock: MockKernel, store: MStore): void {
  mock.handle("memory", "list", () => ({
    memories: store.memories.map(view),
    total: store.memories.length,
  }));
  mock.handle("memory", "save", (args) => {
    const input = asObj(args["memory"]);
    const contentRaw = input["content"];
    if (typeof contentRaw !== "string" || contentRaw.trim() === "") {
      throw Object.assign(new Error("memory.content must be a non-empty string"), {
        code: "memory/invalid-argument",
      });
    }
    const idRaw = typeof input["id"] === "string" && input["id"] !== "" ? input["id"] : null;
    const existingIdx = idRaw === null ? -1 : store.memories.findIndex((m) => m.id === idRaw);
    const existing = existingIdx >= 0 ? store.memories[existingIdx] : undefined;
    const id = idRaw ?? `mem-${store.memories.length + 1}`;
    const tagsRaw = input["tags"];
    const tags = Array.isArray(tagsRaw)
      ? Array.from(
          new Set(
            tagsRaw
              .filter((t): t is string => typeof t === "string")
              .map((t) => t.trim())
              .filter((t) => t !== "")
          )
        )
      : (existing?.tags ?? []);
    const enabled =
      typeof input["enabled"] === "boolean" ? input["enabled"] : (existing?.enabled ?? true);
    const weightIn = input["weight"];
    const weight =
      typeof weightIn === "number" && weightIn > 0 ? weightIn : (existing?.weight ?? 1);
    const createdAtIn = input["createdAt"];
    const createdAt =
      existing?.createdAt ??
      (typeof createdAtIn === "string" && createdAtIn !== ""
        ? createdAtIn
        : "2026-01-06T08:00:00.000Z");
    store.seq += 1;
    const updatedAt = `2026-01-06T08:0${store.seq}:00.000Z`;
    const row: MemoryRow = {
      id,
      content: contentRaw.trim(),
      tags,
      enabled,
      weight,
      createdAt,
      updatedAt,
      hasEmbedding: true,
    };
    if (existingIdx >= 0) store.memories[existingIdx] = row;
    else store.memories.unshift(row);
    return { memory: view(row), created: existing === undefined };
  });
  mock.handle("memory", "delete", (args) => {
    const id = asStr(args["id"]);
    const before = store.memories.length;
    store.memories = store.memories.filter((m) => m.id !== id);
    return { deleted: store.memories.length < before };
  });
  mock.handle("memory", "search", (args) => {
    const query = asStr(args["query"]);
    if (query.trim() === "") {
      throw Object.assign(new Error("query must be a non-empty string"), {
        code: "memory/invalid-argument",
      });
    }
    return json({ query, results: store.searchResults, total: store.searchResults.length });
  });
  mock.handle("memory", "tags", () => ({ tags: store.tagList }));
  mock.handle("memory", "reembed", () => json(store.reembedResult));
}

function setup(store?: Partial<MStore>): {
  store: MStore;
  mock: MockKernel;
  host: PanelHostApi;
} {
  const st = seedStore(store);
  const mock = createMockKernel();
  installHandlers(mock, st);
  const hostMock = createMockHost();
  return { store: st, mock, host: hostMock.host };
}

function callsOf(mock: MockKernel, method: string): JsonObject[] {
  return mock.calls.filter((c) => c.ns === "memory" && c.method === method).map((c) => c.args);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MemoryPanel 外壳与记忆库 tab（三态 / 列表 / 持久化来源）", () => {
  it("三 tab（记忆库/检索预览/记忆图谱）；加载态 → 列表 + 统计 + 标签/权重/启停/向量标记 + 持久化来源", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);

    expect(screen.getByTestId("panel-memory")).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["记忆库", "检索预览", "记忆图谱"]);
    expect(screen.getByTestId("memory-list-loading")).toBeTruthy();

    const list = await screen.findByTestId("memory-list");
    expect(callsOf(mock, "list")[0]).toEqual({});
    expect(callsOf(mock, "tags")[0]).toEqual({});

    // 统计：total 2 / enabled 1 / disabled 1 / tags 2
    expect(screen.getByTestId("memory-stat-total").textContent).toBe("2");
    expect(screen.getByTestId("memory-stat-enabled").textContent).toBe("1");
    expect(screen.getByTestId("memory-stat-disabled").textContent).toBe("1");
    expect(screen.getByTestId("memory-stat-tags").textContent).toBe("2");

    // 条目内容 / 标签 / 元信息 / 向量标记
    const item1 = within(list).getByTestId("memory-item-mem-1");
    expect(within(item1).getByTestId("memory-item-content-mem-1").textContent).toBe(
      "用户偏好简洁的中文回答"
    );
    expect(within(item1).getByTestId("memory-item-tag-mem-1-偏好")).toBeTruthy();
    expect(within(item1).getByTestId("memory-item-tag-mem-1-工作")).toBeTruthy();
    const meta1 = within(item1).getByTestId("memory-item-meta-mem-1").textContent ?? "";
    expect(meta1).toContain("记录 ID：mem-1");
    expect(meta1).toContain("权重 2");
    expect(meta1).toContain("更新于 2026-01-05 09:30");
    expect(within(item1).getByTestId("memory-item-embed-mem-1").textContent).toBe("向量：已生成");
    expect(
      (within(item1).getByRole("switch") as HTMLButtonElement).getAttribute("aria-checked")
    ).toBe("true");

    const item2 = within(list).getByTestId("memory-item-mem-2");
    expect(within(item2).getByTestId("memory-item-embed-mem-2").textContent).toBe("向量：缺失");
    expect(item2.textContent).toContain("停用");
    expect(
      (within(item2).getByRole("switch") as HTMLButtonElement).getAttribute("aria-checked")
    ).toBe("false");

    // 持久化来源显示（DSH 存储域 mychat_memory · memories 表；256 维 keyword 向量）
    expect(screen.getByTestId("memory-source-desc").textContent).toContain("mychat_memory");
    expect(screen.getByTestId("memory-source-desc").textContent).toContain("memories");
    expect(screen.getByTestId("memory-source-embedding").textContent).toContain("256");
  });

  it("列表业务失败（非降级）→ ErrorState（含错误码）→ 重试成功；空记忆库 → 空态", async () => {
    const { store, mock, host } = setup({ memories: [] });
    mock.failNext("memory", "list", "memory/list-failed", "disk read failed");
    renderPanel(mock.client, host);

    const err = await screen.findByTestId("memory-list-error");
    expect(err.textContent).toContain("memory/list-failed");
    expect(err.textContent).toContain("disk read failed");
    fireEvent.click(screen.getByTestId("memory-list-retry"));
    expect(await screen.findByTestId("memory-empty")).toBeTruthy();
    expect(callsOf(mock, "list")).toHaveLength(2);
    expect(store.memories).toHaveLength(0);
  });
});

describe("MemoryPanel 记忆 CRUD / 启用开关 / 标签筛选 / reembed", () => {
  it("新建记忆：空内容/权重非法校验 → save（wire {memory:{content,tags,enabled,weight}}）→ 列表刷新；编辑回填并带 id/createdAt；服务端错误回显", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);
    await screen.findByTestId("memory-list");

    fireEvent.click(screen.getByTestId("memory-new"));
    const editor = screen.getByTestId("memory-editor");
    expect(editor.getAttribute("data-mode")).toBe("new");
    expect(screen.getByTestId("memory-editor-title").textContent).toBe("新建记忆");

    // 空内容
    fireEvent.click(screen.getByTestId("memory-editor-save"));
    expect(screen.getByTestId("memory-editor-error").textContent).toBe("请填写记忆内容");
    expect(callsOf(mock, "save")).toHaveLength(0);

    // 权重非法
    fireEvent.change(screen.getByTestId("memory-editor-content"), {
      target: { value: "用户喜欢深色主题" },
    });
    fireEvent.change(screen.getByTestId("memory-editor-weight"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("memory-editor-save"));
    expect(screen.getByTestId("memory-editor-error").textContent).toBe("权重必须是正数");
    expect(callsOf(mock, "save")).toHaveLength(0);

    // 合法：中文逗号分隔 + 去重；权重 1.5
    fireEvent.change(screen.getByTestId("memory-editor-weight"), { target: { value: "1.5" } });
    fireEvent.change(screen.getByTestId("memory-editor-tags"), {
      target: { value: "主题，界面, 主题" },
    });
    fireEvent.click(screen.getByTestId("memory-editor-save"));

    const notice = await screen.findByTestId("memory-notice");
    expect(notice.textContent).toContain("已新建记忆");
    expect(callsOf(mock, "save")[0]).toEqual({
      memory: { content: "用户喜欢深色主题", tags: ["主题", "界面"], enabled: true, weight: 1.5 },
    });
    expect(screen.queryByTestId("memory-editor")).toBeNull();
    // 新条目 mem-3（3 条记忆 → id 由 mock 生成 mem-3）
    const created = await screen.findByTestId("memory-item-mem-3");
    expect(created.textContent).toContain("用户喜欢深色主题");
    expect(created.textContent).toContain("主题");
    expect(created.textContent).toContain("权重 1.5");

    // 编辑：回填字段 → 保存带 id / createdAt
    fireEvent.click(screen.getByTestId("memory-edit-mem-3"));
    const editEditor = screen.getByTestId("memory-editor");
    expect(editEditor.getAttribute("data-mode")).toBe("edit");
    expect(screen.getByTestId("memory-editor-title").textContent).toBe("编辑记忆");
    expect((screen.getByTestId("memory-editor-content") as HTMLTextAreaElement).value).toBe(
      "用户喜欢深色主题"
    );
    expect((screen.getByTestId("memory-editor-tags") as HTMLInputElement).value).toBe("主题, 界面");
    expect((screen.getByTestId("memory-editor-weight") as HTMLInputElement).value).toBe("1.5");
    expect(screen.getByTestId("memory-editor-id").textContent).toContain("mem-3");

    fireEvent.change(screen.getByTestId("memory-editor-content"), {
      target: { value: "用户喜欢浅色主题" },
    });
    fireEvent.click(screen.getByTestId("memory-editor-save"));
    await waitFor(() => {
      expect(screen.getByTestId("memory-notice").textContent).toContain("已更新记忆");
    });
    const editCall = callsOf(mock, "save")[1]?.["memory"] as JsonObject | undefined;
    expect(editCall).toMatchObject({
      id: "mem-3",
      content: "用户喜欢浅色主题",
      tags: ["主题", "界面"],
      enabled: true,
      weight: 1.5,
    });
    expect(typeof editCall?.["createdAt"]).toBe("string");

    // 服务端业务错误 → 表单内回显
    mock.failNext(
      "memory",
      "save",
      "memory/invalid-argument",
      "memory.content must be a non-empty string"
    );
    fireEvent.click(await screen.findByTestId("memory-edit-mem-3"));
    fireEvent.click(screen.getByTestId("memory-editor-save"));
    await waitFor(() => {
      expect(screen.getByTestId("memory-editor-error").textContent).toContain(
        "memory/invalid-argument"
      );
    });
  });

  it("启用开关：点 Switch → memory/save 翻转 enabled 并保留内容/标签/权重/创建时间", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);
    await screen.findByTestId("memory-list");

    const sw = within(screen.getByTestId("memory-switch-mem-2")).getByRole("switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);

    await waitFor(() => {
      expect(screen.getByTestId("memory-notice").textContent).toContain("已更新记忆");
    });
    expect(callsOf(mock, "save")[0]).toEqual({
      memory: {
        id: "mem-2",
        content: "项目截止日期是每周五",
        tags: ["工作"],
        enabled: true,
        weight: 1,
        createdAt: "2026-01-02T08:00:00.000Z",
      },
    });
    await waitFor(() => {
      const next = within(screen.getByTestId("memory-switch-mem-2")).getByRole("switch");
      expect(next.getAttribute("aria-checked")).toBe("true");
    });
  });

  it("标签筛选（点击/再次点击/全部）+ 文本过滤 + 无匹配空态", async () => {
    const s = setup();
    renderPanel(s.mock.client, s.host);
    await screen.findByTestId("memory-list");

    // 初始 2 条
    expect(screen.getByTestId("memory-item-mem-1")).toBeTruthy();
    expect(screen.getByTestId("memory-item-mem-2")).toBeTruthy();
    expect(screen.getByTestId("memory-tag-工作").textContent).toContain("工作 (2)");

    // 点「偏好」→ 只剩 mem-1
    fireEvent.click(screen.getByTestId("memory-tag-偏好"));
    expect(screen.getByTestId("memory-item-mem-1")).toBeTruthy();
    expect(screen.queryByTestId("memory-item-mem-2")).toBeNull();
    expect(screen.getByTestId("memory-tag-偏好").getAttribute("aria-pressed")).toBe("true");

    // 再次点击取消 → 恢复 2 条
    fireEvent.click(screen.getByTestId("memory-tag-偏好"));
    expect(screen.getByTestId("memory-item-mem-2")).toBeTruthy();
    expect(screen.getByTestId("memory-tag-all").getAttribute("aria-pressed")).toBe("true");

    // 点「工作」+ 文本同时生效
    fireEvent.click(screen.getByTestId("memory-tag-工作"));
    fireEvent.change(screen.getByTestId("memory-filter-input"), { target: { value: "截止" } });
    expect(screen.getByTestId("memory-item-mem-2")).toBeTruthy();
    expect(screen.queryByTestId("memory-item-mem-1")).toBeNull();

    // 无匹配 → 空态
    fireEvent.change(screen.getByTestId("memory-filter-input"), {
      target: { value: "不存在的关键词" },
    });
    expect(screen.getByTestId("memory-empty-filtered")).toBeTruthy();

    // 全部 + 清空文本 → 恢复
    fireEvent.click(screen.getByTestId("memory-tag-all"));
    fireEvent.change(screen.getByTestId("memory-filter-input"), { target: { value: "" } });
    expect(screen.getByTestId("memory-item-mem-1")).toBeTruthy();
    expect(screen.getByTestId("memory-item-mem-2")).toBeTruthy();
    expect(s.store.memories).toHaveLength(2);
  });

  it("删除记忆：两步确认（取消不删）→ memory/delete {id} → notice + 列表/统计刷新；reembed 修复缺失向量", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);
    await screen.findByTestId("memory-list");

    fireEvent.click(screen.getByTestId("memory-delete-mem-1"));
    expect(screen.getByTestId("memory-delete-confirm-mem-1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("memory-delete-cancel-mem-1"));
    expect(callsOf(mock, "delete")).toHaveLength(0);
    expect(screen.getByTestId("memory-item-mem-1")).toBeTruthy();

    fireEvent.click(screen.getByTestId("memory-delete-mem-1"));
    fireEvent.click(screen.getByTestId("memory-delete-confirm-mem-1"));
    await waitFor(() => {
      expect(screen.getByTestId("memory-notice").textContent).toContain("已删除记忆 mem-1");
    });
    expect(callsOf(mock, "delete")[0]).toEqual({ id: "mem-1" });
    await waitFor(() => {
      expect(screen.queryByTestId("memory-item-mem-1")).toBeNull();
    });
    expect(screen.getByTestId("memory-stat-total").textContent).toBe("1");

    // reembed：total 2 / updated 1 / skipped 1
    fireEvent.click(screen.getByTestId("memory-reembed"));
    await waitFor(() => {
      expect(screen.getByTestId("memory-notice").textContent).toContain(
        "已修复：共 2 条，更新 1，跳过 1"
      );
    });
    expect(callsOf(mock, "reembed")[0]).toEqual({});
  });
});

describe("MemoryPanel 检索预览（memory/search）", () => {
  it("空查询 / topK 校验 → search（wire {query,options:{topK,tags,includeDisabled}}）→ 命中渲染（得分/相似度/权重/标签/时间）→ 无命中", async () => {
    const hits: SearchRow[] = [
      {
        id: "mem-1",
        content: "用户偏好简洁的中文回答",
        tags: ["偏好", "工作"],
        weight: 2,
        updatedAt: "2026-01-05T09:30:00.000Z",
        similarity: 0.8123,
        score: 0.9876,
      },
    ];
    const { store, mock, host } = setup({ searchResults: hits });
    renderPanel(mock.client, host, "tab=search");

    expect(screen.getByTestId("memory-search-tab")).toBeTruthy();
    fireEvent.click(screen.getByTestId("memory-search-run"));
    expect(screen.getByTestId("memory-search-error").textContent).toBe("请输入查询内容");
    expect(callsOf(mock, "search")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("memory-search-query"), { target: { value: "偏好" } });
    fireEvent.change(screen.getByTestId("memory-search-topk"), { target: { value: "101" } });
    fireEvent.click(screen.getByTestId("memory-search-run"));
    expect(screen.getByTestId("memory-search-error").textContent).toBe(
      "返回条数需为 1..100 的整数"
    );
    expect(callsOf(mock, "search")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("memory-search-topk"), { target: { value: "3" } });
    fireEvent.change(screen.getByTestId("memory-search-tags"), { target: { value: "偏好，工作" } });
    fireEvent.click(
      within(screen.getByTestId("memory-search-include-disabled")).getByRole("checkbox")
    );
    fireEvent.click(screen.getByTestId("memory-search-run"));

    const results = await screen.findByTestId("memory-search-results");
    expect(callsOf(mock, "search")[0]).toEqual({
      query: "偏好",
      options: { topK: 3, tags: ["偏好", "工作"], includeDisabled: true },
    });
    expect(screen.getByTestId("memory-search-count").textContent).toBe("1");
    const hit0 = within(results).getByTestId("memory-hit-0");
    expect(within(hit0).getByTestId("memory-hit-score-0").textContent).toBe("得分 0.988");
    expect(within(hit0).getByTestId("memory-hit-similarity-0").textContent).toBe("相似度 0.812");
    expect(within(hit0).getByTestId("memory-hit-weight-0").textContent).toBe("权重 2");
    expect(within(hit0).getByTestId("memory-hit-updated-0").textContent).toBe(
      "更新于 2026-01-05 09:30"
    );
    expect(hit0.textContent).toContain("用户偏好简洁的中文回答");
    expect(hit0.textContent).toContain("偏好");
    expect(hit0.textContent).toContain("工作");

    // 无命中
    store.searchResults = [];
    fireEvent.click(screen.getByTestId("memory-search-run"));
    expect(await screen.findByTestId("memory-search-no-hit")).toBeTruthy();
    expect(screen.getByTestId("memory-search-count").textContent).toBe("0");

    // 检索错误：memory/store-unavailable → store 降级横幅 + 错误文本
    store.searchResults = hits;
    mock.failNext(
      "memory",
      "search",
      "memory/store-unavailable",
      "mychat_memory storage is unavailable"
    );
    fireEvent.click(screen.getByTestId("memory-search-run"));
    const degrade = await screen.findByTestId("memory-degrade-store");
    expect(degrade.textContent).toContain("记忆存储不可用");
    expect(screen.getByTestId("memory-search-error").textContent).toContain(
      "memory/store-unavailable"
    );
  });
});

describe("MemoryPanel 错误码 UI 与降级", () => {
  it("memory/store-unavailable → store 降级横幅 + 重试恢复", async () => {
    const { mock, host } = setup();
    mock.failNext(
      "memory",
      "list",
      "memory/store-unavailable",
      "mychat_memory storage is unavailable"
    );
    renderPanel(mock.client, host);

    const degrade = await screen.findByTestId("memory-degrade-store");
    expect(degrade.textContent).toContain("记忆存储不可用");
    expect(screen.queryByTestId("memory-list")).toBeNull();

    fireEvent.click(screen.getByTestId("memory-degrade-store-retry"));
    expect(await screen.findByTestId("memory-list")).toBeTruthy();
    expect(callsOf(mock, "list")).toHaveLength(2);
  });

  it("SCHEMA_TOO_NEW（写操作返回）→ 只读降级横幅，写操作按钮禁用（新建/编辑/删除/开关/reembed）", async () => {
    const { mock, host } = setup();
    renderPanel(mock.client, host);
    await screen.findByTestId("memory-list");

    mock.failNext(
      "memory",
      "save",
      "SCHEMA_TOO_NEW",
      "mychat_memory was written by a newer version"
    );
    fireEvent.click(screen.getByTestId("memory-new"));
    fireEvent.change(screen.getByTestId("memory-editor-content"), {
      target: { value: "触发只读" },
    });
    fireEvent.click(screen.getByTestId("memory-editor-save"));

    const degrade = await screen.findByTestId("memory-degrade-schemaTooNew");
    expect(degrade.textContent).toContain("数据由更新版本写入");
    expect(screen.getByTestId("memory-editor-error").textContent).toContain("SCHEMA_TOO_NEW");

    fireEvent.click(screen.getByTestId("memory-editor-cancel"));
    const disabled = (testId: string): boolean =>
      (screen.getByTestId(testId) as HTMLButtonElement).disabled;
    expect(disabled("memory-new")).toBe(true);
    expect(disabled("memory-edit-mem-1")).toBe(true);
    expect(disabled("memory-delete-mem-1")).toBe(true);
    expect(disabled("memory-reembed")).toBe(true);
    expect(
      (within(screen.getByTestId("memory-switch-mem-1")).getByRole("switch") as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("内核未就绪（kernel/starting）→ 降级占位 → 内核恢复后重试成功", async () => {
    const { mock, host } = setup({ memories: [] });
    mock.setState("starting");
    renderPanel(mock.client, host);

    const degrade = await screen.findByTestId("memory-degrade-kernel");
    expect(degrade.textContent).toContain("内核暂不可用");
    expect(screen.queryByTestId("memory-list")).toBeNull();

    mock.setState("ready");
    fireEvent.click(screen.getByTestId("memory-degrade-kernel-retry"));
    expect(await screen.findByTestId("memory-empty")).toBeTruthy();
    expect(callsOf(mock, "list")).toHaveLength(2);
  });
});

describe("MemoryPanel 记忆图谱（只读复用 lib/memory-graph.ts）", () => {
  it("含引号名/关系句/重复标签 → SVG 渲染节点（person/place）+ 连线 + 计数/图例；空图谱 → 空态", async () => {
    const { mock, host } = setup({
      memories: [
        {
          id: "mem-1",
          content: "「小明」和「小红」都很友好。「阿强」与「阿珍」是好友。",
          tags: ["工作", "学习"],
          enabled: true,
          weight: 1,
          createdAt: "2026-01-01T08:00:00.000Z",
          updatedAt: "2026-01-01T08:00:00.000Z",
          hasEmbedding: true,
        },
        {
          id: "mem-2",
          content: "今天的工作总结",
          tags: ["工作"],
          enabled: true,
          weight: 1,
          createdAt: "2026-01-02T08:00:00.000Z",
          updatedAt: "2026-01-02T08:00:00.000Z",
          hasEmbedding: true,
        },
      ],
    });
    renderPanel(mock.client, host, "tab=graph");

    const svg = await screen.findByTestId("memory-graph");
    expect(svg.getAttribute("role")).toBe("img");
    const aria = svg.getAttribute("aria-label") ?? "";
    expect(aria).toContain("5 个节点");
    expect(aria).toContain("1 条连线");
    expect(screen.getByTestId("memory-graph-counts").textContent).toContain("节点 5");
    expect(screen.getByTestId("memory-graph-counts").textContent).toContain("连线 1");

    // 节点：小明/小红/阿强/阿珍（person）+ 工作（place，重复标签）
    for (let i = 0; i < 5; i += 1) {
      expect(screen.getByTestId(`memory-graph-node-${i}`)).toBeTruthy();
    }
    const text = svg.textContent ?? "";
    for (const label of ["小明", "小红", "阿强", "阿珍", "工作"]) {
      expect(text).toContain(label);
    }
    expect(text).not.toContain("学习");
    const kinds = new Set(
      Array.from({ length: 5 }, (_, i) =>
        screen.getByTestId(`memory-graph-node-${i}`).getAttribute("data-kind")
      )
    );
    expect(kinds).toEqual(new Set(["person", "place"]));

    // 连线：阿强 → 阿珍（好友）
    const edge = screen.getByTestId("memory-graph-edge-0");
    expect(edge.textContent).toContain("好友");
    expect(edge.querySelector("line")).toBeTruthy();
    // 图例
    const legend = screen.getByTestId("memory-graph-legend");
    expect(legend.textContent).toContain("人物");
    expect(legend.textContent).toContain("话题");
    expect(legend.textContent).toContain("关系");
    cleanup();

    // 空图谱 → 空态（含说明），不渲染 svg
    const empty = setup({ memories: [] });
    renderPanel(empty.mock.client, empty.host, "tab=graph");
    const emptyBox = await screen.findByTestId("memory-graph-empty");
    expect(emptyBox.textContent).toContain("图谱为空");
    expect(screen.queryByTestId("memory-graph")).toBeNull();
  });

  it("图谱数据加载失败：memory/store-unavailable → store 降级横幅；普通失败 → ErrorState + 重试", async () => {
    const first = setup();
    first.mock.failNext(
      "memory",
      "list",
      "memory/store-unavailable",
      "mychat_memory storage is unavailable"
    );
    renderPanel(first.mock.client, first.host, "tab=graph");
    const degrade = await screen.findByTestId("memory-degrade-store");
    expect(degrade.textContent).toContain("记忆存储不可用");
    cleanup();

    const second = setup({ memories: [] });
    second.mock.failNext("memory", "list", "memory/list-failed", "corrupt record");
    renderPanel(second.mock.client, second.host, "tab=graph");
    const err = await screen.findByTestId("memory-graph-error");
    expect(err.textContent).toContain("memory/list-failed");
    expect(err.textContent).toContain("corrupt record");
    fireEvent.click(within(err).getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("memory-graph-empty")).toBeTruthy();
  });
});
