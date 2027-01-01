// @vitest-environment jsdom
// panels/presets/PresetsPanel.test.tsx — 预设面板组件测试（三 tab / 三态 / 关键交互 / 错误边界 / 降级）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import type { JsonObject, KernelClient } from "@/kernel/types";
import { deferred } from "@/test/helpers";
import PresetsPanel from "./index";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

type Handler = (args: JsonObject) => unknown | Promise<unknown>;

interface KernelFixture {
  kernel: KernelClient;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  callsOf: (method: string) => JsonObject[];
}

function makeKernel(handlers: Record<string, Handler>): KernelFixture {
  const calls: Array<{ ns: string; method: string; args: JsonObject }> = [];
  const rpc = vi.fn(async (ns: string, method: string, args: JsonObject = {}) => {
    calls.push({ ns, method, args });
    const handler = handlers[`${ns}/${method}`];
    if (handler === undefined) {
      throw Object.assign(new Error(`unhandled ${ns}/${method}`), { code: "kernel/not-found" });
    }
    return await handler(args);
  });
  const kernel: KernelClient = {
    rpc: rpc as unknown as KernelClient["rpc"],
    stream: () =>
      (async function* () {
        // 预设面板不使用流接口
      })(),
    events: () =>
      (async function* () {
        // 预设面板不订阅事件
      })(),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 1,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
  return {
    kernel,
    calls,
    callsOf: (method) => calls.filter((c) => c.method === method).map((c) => c.args),
  };
}

function makeHost(opts?: {
  pick?: () => Promise<string>;
  readText?: (path: string) => Promise<string>;
}): { host: PanelHostApi; openFile: ReturnType<typeof vi.fn>; readText: ReturnType<typeof vi.fn> } {
  const openFile = vi.fn(opts?.pick ?? (async () => ""));
  const readText = vi.fn(opts?.readText ?? (async () => ""));
  const host = {
    dialog: { openFile },
    fs: { readText },
  } as unknown as PanelHostApi;
  return { host, openFile, readText };
}

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

// 让宿主 i18n.t 返回 key → 走面板分片回退（等价于分片尚未注册时的行为）。
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function renderPanel(
  kernel: KernelClient,
  host: PanelHostApi,
  opts?: { params?: string; i18n?: PanelI18n }
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn();
  const props: PanelProps = {
    panelId: "presets",
    params: new URLSearchParams(opts?.params ?? ""),
    navigate,
    host,
    kernel,
    i18n: opts?.i18n ?? passthroughI18n,
    events,
  };
  render(<PresetsPanel {...props} />);
  return { navigate };
}

interface StoreFixtures {
  files: Map<string, string>;
  setting: {
    kind: string;
    value: string | null;
    present: boolean;
    locked: boolean;
    to: string | null;
  };
  usage: unknown;
}

function presetFileEntry(name: string, content: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    return {
      name,
      kind: name === "roster-index.json" ? "roster-index" : "preset",
      bytes: content.length,
      mtimeMs: 1,
      summary: {
        id: typeof parsed["id"] === "string" ? parsed["id"] : null,
        name: typeof parsed["name"] === "string" ? parsed["name"] : null,
        description: typeof parsed["description"] === "string" ? parsed["description"] : null,
        enabled: parsed["enabled"] === true,
        group: typeof parsed["group"] === "string" ? parsed["group"] : null,
        order: typeof parsed["order"] === "number" ? parsed["order"] : null,
      },
      parseError: false,
    };
  } catch {
    return {
      name,
      kind: "preset",
      bytes: content.length,
      mtimeMs: 1,
      summary: null,
      parseError: true,
    };
  }
}

function makePresetStore(initial?: Partial<StoreFixtures>): StoreFixtures {
  return {
    files: initial?.files ?? new Map<string, string>(),
    setting: initial?.setting ?? {
      kind: "missing",
      value: null,
      present: false,
      locked: false,
      to: null,
    },
    usage: initial?.usage ?? {
      generatedAt: "2026-01-01T08:00:00.000Z",
      sessions: 0,
      totals: {
        uncachedInputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
      },
      cacheHitRate: null,
      sessionList: [],
    },
  };
}

function storeHandlers(
  store: StoreFixtures,
  extra?: Record<string, Handler>
): Record<string, Handler> {
  return {
    "presets/listPresetFiles": () => ({
      dir: "C:/v6/files/presets",
      files: [...store.files.entries()].map(([name, content]) => presetFileEntry(name, content)),
      total: store.files.size,
    }),
    "presets/readPresetFile": (args) => {
      const name = String(args["name"]);
      const content = store.files.get(name);
      if (content === undefined) {
        throw Object.assign(new Error("missing"), { code: "presets/file-not-found" });
      }
      return { name, content, bytes: content.length };
    },
    "presets/writePresetFile": (args) => {
      const name = String(args["name"]);
      const content = String(args["content"]);
      const created = !store.files.has(name);
      store.files.set(name, content);
      return { name, bytes: content.length, created };
    },
    "presets/deletePresetFile": (args) => {
      const name = String(args["name"]);
      return { name, deleted: store.files.delete(name) };
    },
    "presets/getSetting": (args) => ({
      key: String(args["key"]),
      kind: store.setting.kind,
      value: store.setting.value,
      present: store.setting.present,
      locked: store.setting.locked,
      to: store.setting.to,
    }),
    "presets/putSetting": (args) => {
      const key = String(args["key"]);
      const value = String(args["value"]);
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw Object.assign(new Error("bad json"), { code: "presets/invalid-json" });
      }
      expect(Array.isArray(parsed)).toBe(true);
      store.setting = { kind: "plain", value, present: true, locked: false, to: null };
      return { key, kind: "plain", value, present: true, locked: false, to: null };
    },
    "presets/usage": () => store.usage,
    ...extra,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PresetsPanel 外壳与提示词 tab", () => {
  it("三 tab（提示词/正则/用量），无「助手」tab；加载态 → 文件列表（名称/分组/启用/名册索引/解析失败）", async () => {
    const d = deferred<unknown>();
    const { kernel } = makeKernel({ "presets/listPresetFiles": () => d.promise });
    const { host } = makeHost();
    renderPanel(kernel, host);

    // 头部 + 三 tab；旧「助手」tab 已退役
    expect(screen.getByTestId("panel-presets")).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["提示词", "正则", "用量"]);
    expect(screen.queryByRole("tab", { name: "助手" })).toBeNull();
    expect(screen.queryByText("助手")).toBeNull();
    // 加载态
    expect(screen.getByTestId("presets-prompts-loading")).toBeTruthy();

    d.resolve({
      dir: "C:/v6/files/presets",
      files: [
        {
          name: "imp-1.json",
          kind: "preset",
          bytes: 2048,
          mtimeMs: 1,
          summary: {
            id: "imp-1",
            name: "写作助手",
            description: "用于写作",
            enabled: true,
            group: "写作包",
            order: 0,
          },
          parseError: false,
        },
        {
          name: "roster-index.json",
          kind: "roster-index",
          bytes: 10,
          mtimeMs: 1,
          summary: null,
          parseError: false,
        },
        { name: "bad.json", kind: "preset", bytes: 3, mtimeMs: 1, summary: null, parseError: true },
      ],
      total: 3,
    });

    const row = await screen.findByTestId("preset-row-imp-1.json");
    expect(within(row).getByText("写作助手")).toBeTruthy();
    expect(within(row).getByText("已启用")).toBeTruthy();
    expect(within(row).getByText("写作包")).toBeTruthy();
    expect(within(row).getByText(/用于写作/)).toBeTruthy();
    expect(within(row).getByText(/2\.0 KB/)).toBeTruthy();
    expect(within(row).getByRole("switch")).toBeTruthy();

    const rosterRow = screen.getByTestId("preset-row-roster-index.json");
    expect(within(rosterRow).getByText("名册索引")).toBeTruthy();
    expect(within(rosterRow).queryByRole("switch")).toBeNull();
    expect(within(rosterRow).queryByTestId("preset-delete-roster-index.json")).toBeNull();

    const badRow = screen.getByTestId("preset-row-bad.json");
    expect(within(badRow).getByText("JSON 解析失败")).toBeTruthy();
    expect(screen.getByTestId("presets-prompts-count").textContent).toContain("3");
  });

  it("加载失败 → ErrorState（含错误码）→ 点重试成功 → 空态", async () => {
    let attempt = 0;
    const { kernel, callsOf } = makeKernel({
      "presets/listPresetFiles": () => {
        attempt += 1;
        if (attempt === 1) {
          throw Object.assign(new Error("files root missing"), {
            code: "presets/files-root-unavailable",
          });
        }
        return { dir: "", files: [], total: 0 };
      },
    });
    const { host } = makeHost();
    renderPanel(kernel, host);

    const error = await screen.findByTestId("presets-prompts-error");
    expect(error.textContent).toContain("presets/files-root-unavailable");
    expect(error.textContent).toContain("files root missing");

    fireEvent.click(within(error).getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("presets-prompts-empty")).toBeTruthy();
    expect(callsOf("listPresetFiles")).toHaveLength(2);
    expect(callsOf("listPresetFiles")[0]).toEqual({});
  });

  it("空态 → 新建预设：校验必填 → 保存 writePresetFile（文件名/JSON 内容）→ 刷新出列表", async () => {
    const store = makePresetStore();
    const { kernel, callsOf } = makeKernel(storeHandlers(store));
    const { host } = makeHost();
    renderPanel(kernel, host);

    expect(await screen.findByTestId("presets-prompts-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("presets-prompts-new"));
    expect(screen.getByTestId("presets-prompts-new-form")).toBeTruthy();

    // 必填校验：空名称
    fireEvent.click(screen.getByTestId("presets-new-save"));
    expect(screen.getByTestId("presets-new-error").textContent).toContain("请填写预设名称");
    expect(callsOf("writePresetFile")).toHaveLength(0);

    // 只填名称：缺模板
    fireEvent.change(screen.getByTestId("presets-new-name"), { target: { value: "Writer" } });
    expect(screen.getByTestId("presets-new-filename").textContent).toContain("Writer.json");
    fireEvent.click(screen.getByTestId("presets-new-save"));
    expect(screen.getByTestId("presets-new-error").textContent).toContain("请填写提示词模板");
    expect(callsOf("writePresetFile")).toHaveLength(0);

    fireEvent.change(screen.getByTestId("presets-new-template"), {
      target: { value: "You are {{char}}." },
    });
    fireEvent.click(screen.getByTestId("presets-new-save"));

    await waitFor(() => {
      expect(callsOf("writePresetFile")).toHaveLength(1);
    });
    const written = callsOf("writePresetFile")[0];
    expect(written?.["name"]).toBe("Writer.json");
    const parsed = JSON.parse(String(written?.["content"])) as Record<string, unknown>;
    expect(parsed["name"]).toBe("Writer");
    expect(parsed["template"]).toBe("You are {{char}}.");
    expect(parsed["enabled"]).toBe(false);
    expect(String(parsed["id"])).toMatch(/^imp-/);

    // 表单关闭 → 刷新后列表出现新预设，且提示已保存
    expect(await screen.findByTestId("preset-row-Writer.json")).toBeTruthy();
    expect(screen.queryByTestId("presets-prompts-new-form")).toBeNull();
    expect(screen.getByTestId("presets-prompts-notice").textContent).toContain("已保存");
    expect(store.files.has("Writer.json")).toBe(true);
  });

  it("启用开关：readPresetFile → 合并 enabled=true（保留未知字段）→ writePresetFile；名册索引无开关", async () => {
    const store = makePresetStore({
      files: new Map([
        [
          "p1.json",
          JSON.stringify({
            id: "p1",
            name: "MyPreset",
            template: "T",
            enabled: false,
            custom: "keep",
          }),
        ],
        [
          "roster-index.json",
          JSON.stringify({ groupOrder: ["G"], entryOrder: {}, updated_at: "x" }),
        ],
      ]),
    });
    const { kernel, callsOf } = makeKernel(storeHandlers(store));
    const { host } = makeHost();
    renderPanel(kernel, host);

    const row = await screen.findByTestId("preset-row-p1.json");
    expect(within(row).getByText("未启用")).toBeTruthy();
    fireEvent.click(within(row).getByRole("switch", { name: "启用或停用 MyPreset" }));

    await waitFor(() => {
      expect(callsOf("writePresetFile")).toHaveLength(1);
    });
    const written = callsOf("writePresetFile")[0];
    expect(written?.["name"]).toBe("p1.json");
    const saved = JSON.parse(String(written?.["content"])) as Record<string, unknown>;
    expect(saved["enabled"]).toBe(true);
    expect(saved["custom"]).toBe("keep");
    expect(saved["id"]).toBe("p1");
    await waitFor(() => {
      expect(within(screen.getByTestId("preset-row-p1.json")).getByText("已启用")).toBeTruthy();
    });

    const rosterRow = screen.getByTestId("preset-row-roster-index.json");
    expect(within(rosterRow).queryByRole("switch")).toBeNull();
  });

  it("删除：两步确认（首次只出确认按钮不调用内核）→ 确认后 deletePresetFile 并刷新为空态", async () => {
    const store = makePresetStore({
      files: new Map([["p1.json", JSON.stringify({ id: "p1", name: "Doomed", template: "T" })]]),
    });
    const { kernel, callsOf } = makeKernel(storeHandlers(store));
    const { host } = makeHost();
    renderPanel(kernel, host);

    await screen.findByTestId("preset-row-p1.json");
    fireEvent.click(screen.getByTestId("preset-delete-p1.json"));
    expect(callsOf("deletePresetFile")).toHaveLength(0);
    const confirm = screen.getByTestId("preset-delete-confirm-p1.json");
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(callsOf("deletePresetFile")).toEqual([{ name: "p1.json" }]);
    });
    expect(await screen.findByTestId("presets-prompts-empty")).toBeTruthy();
    expect(screen.getByTestId("presets-prompts-notice").textContent).toContain("已删除");
    expect(store.files.has("p1.json")).toBe(false);
  });

  it("结构化编辑：读取预设 → 改名/模板 → 保存保留未知字段；名册索引走 JSON 原文编辑", async () => {
    const store = makePresetStore({
      files: new Map([
        [
          "p1.json",
          JSON.stringify({
            id: "p1",
            name: "Old",
            description: "",
            template: "T1",
            enabled: false,
            extra: 7,
          }),
        ],
        [
          "roster-index.json",
          JSON.stringify({ groupOrder: ["G"], entryOrder: {}, updated_at: "x" }),
        ],
      ]),
    });
    const { kernel, callsOf } = makeKernel(storeHandlers(store));
    const { host } = makeHost();
    renderPanel(kernel, host);

    await screen.findByTestId("preset-row-p1.json");
    fireEvent.click(screen.getByTestId("preset-edit-p1.json"));
    await screen.findByTestId("presets-prompts-editor");
    fireEvent.change(screen.getByTestId("presets-edit-name"), { target: { value: "NewName" } });
    fireEvent.change(screen.getByTestId("presets-edit-template"), { target: { value: "T2" } });
    fireEvent.click(screen.getByTestId("presets-edit-save"));

    await waitFor(() => {
      expect(callsOf("writePresetFile")).toHaveLength(1);
    });
    const saved = JSON.parse(String(callsOf("writePresetFile")[0]?.["content"])) as Record<
      string,
      unknown
    >;
    expect(saved["name"]).toBe("NewName");
    expect(saved["template"]).toBe("T2");
    expect(saved["extra"]).toBe(7);

    // 名册索引：JSON 原文编辑；坏 JSON 阻止保存并报错
    fireEvent.click(screen.getByTestId("preset-edit-roster-index.json"));
    const raw = await screen.findByTestId("presets-edit-raw");
    fireEvent.change(raw, { target: { value: "{broken" } });
    fireEvent.click(screen.getByTestId("presets-edit-save"));
    expect(screen.getByTestId("presets-edit-error").textContent).toContain("JSON 格式不合法");
    expect(callsOf("writePresetFile")).toHaveLength(1);

    fireEvent.change(raw, {
      target: { value: '{"groupOrder":["A"],"entryOrder":{},"updated_at":"y"}' },
    });
    fireEvent.click(screen.getByTestId("presets-edit-save"));
    await waitFor(() => {
      expect(callsOf("writePresetFile")).toHaveLength(2);
    });
    expect(callsOf("writePresetFile")[1]?.["name"]).toBe("roster-index.json");
  });

  it("导入：空输入/正则套件/酒馆预设；从文件导入走 host 对话框 + 读文件", async () => {
    const store = makePresetStore();
    const { kernel, callsOf } = makeKernel(storeHandlers(store));
    const tavernSingle = JSON.stringify({
      name: "RP Pack",
      system_prompt: "You are a narrator of great skill and wit.",
    });
    const { host, openFile, readText } = makeHost({
      pick: async () => "C:\\fake\\pack.json",
      readText: async () => tavernSingle,
    });
    renderPanel(kernel, host);

    await screen.findByTestId("presets-prompts-empty");
    fireEvent.click(screen.getByTestId("presets-prompts-import-toggle"));
    expect(screen.getByTestId("presets-prompts-import-panel")).toBeTruthy();
    const textarea = screen.getByTestId("presets-prompts-import-text");

    // 空输入
    fireEvent.click(screen.getByTestId("presets-prompts-import-run"));
    expect(screen.getByTestId("presets-prompts-notice").textContent).toContain("请先粘贴 JSON");

    // 正则套件 → 提示去「正则」页签，不写文件
    fireEvent.change(textarea, {
      target: { value: JSON.stringify([{ findRegex: "/a/g", replaceString: "b" }]) },
    });
    fireEvent.click(screen.getByTestId("presets-prompts-import-run"));
    expect(screen.getByTestId("presets-prompts-notice").textContent).toContain(
      "请到「正则」页签导入"
    );
    expect(callsOf("writePresetFile")).toHaveLength(0);

    // 粘贴酒馆单条预设 → 写入 imp-*.json
    fireEvent.change(textarea, { target: { value: tavernSingle } });
    fireEvent.click(screen.getByTestId("presets-prompts-import-run"));
    await waitFor(() => {
      expect(callsOf("writePresetFile")).toHaveLength(1);
    });
    const first = callsOf("writePresetFile")[0];
    expect(String(first?.["name"])).toMatch(/^imp-[0-9a-f-]+\.json$/);
    expect(JSON.parse(String(first?.["content"]))).toMatchObject({
      name: "RP Pack",
      enabled: true,
    });
    await waitFor(() => {
      expect(screen.getByTestId("presets-prompts-notice").textContent).toContain("已导入 1 条预设");
    });
    // 导入后列表刷新出新行
    expect(await screen.findByTestId(/^preset-row-imp-/)).toBeTruthy();

    // 从文件导入：对话框 → 读文本 → 导入
    fireEvent.click(screen.getByTestId("presets-prompts-import-toggle"));
    fireEvent.click(screen.getByTestId("presets-prompts-import-file"));
    await waitFor(() => {
      expect(openFile).toHaveBeenCalledWith({ filters: [{ name: "JSON", extensions: ["json"] }] });
      expect(readText).toHaveBeenCalledWith("C:\\fake\\pack.json");
      expect(callsOf("writePresetFile")).toHaveLength(2);
    });
  });

  it("检索无匹配 → noMatch 空态；清空恢复", async () => {
    const store = makePresetStore({
      files: new Map([["p1.json", JSON.stringify({ id: "p1", name: "Alpha", template: "T" })]]),
    });
    const { kernel } = makeKernel(storeHandlers(store));
    const { host } = makeHost();
    renderPanel(kernel, host);
    await screen.findByTestId("preset-row-p1.json");
    const search = screen.getByLabelText("搜索提示词预设");
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByTestId("presets-prompts-no-match")).toBeTruthy();
    expect(screen.queryByTestId("preset-row-p1.json")).toBeNull();
    fireEvent.change(search, { target: { value: "alp" } });
    expect(screen.getByTestId("preset-row-p1.json")).toBeTruthy();
  });
});

describe("PresetsPanel 正则 tab", () => {
  async function openRegex(
    store: StoreFixtures,
    extra?: Record<string, Handler>
  ): Promise<KernelFixture> {
    const fixture = makeKernel(storeHandlers(store, extra));
    const { host } = makeHost();
    renderPanel(fixture.kernel, host);
    fireEvent.click(screen.getByRole("tab", { name: "正则" }));
    return fixture;
  }

  it("加载规则 → 预览生效 → 开关写 putSetting → 新建校验（坏正则）→ 保存合法规则 → 内置规则幂等", async () => {
    const store = makePresetStore({
      setting: {
        kind: "plain",
        value: JSON.stringify([
          { id: "r1", name: "去括号", pattern: "\\(.*?\\)", replacement: "", enabled: true },
        ]),
        present: true,
        locked: false,
        to: null,
      },
    });
    const { callsOf } = await openRegex(store);

    const row = await screen.findByTestId("regex-row-r1");
    expect(within(row).getByText("去括号")).toBeTruthy();
    expect(screen.getByTestId("presets-regex-count").textContent).toContain(
      "共 1 条规则，已启用 1 条"
    );

    // 实时预览：显示期规则生效
    fireEvent.change(screen.getByTestId("regex-preview-input"), {
      target: { value: "Hello (removed) world" },
    });
    expect(screen.getByTestId("regex-preview-result").textContent).toBe("Hello  world");

    // 开关 → putSetting 持久化 enabled=false
    fireEvent.click(within(row).getByRole("switch", { name: "启用或停用 去括号" }));
    await waitFor(() => {
      expect(callsOf("putSetting")).toHaveLength(1);
    });
    const firstPut = callsOf("putSetting")[0];
    expect(firstPut?.["key"]).toBe("regex_rules");
    const afterToggle = JSON.parse(String(firstPut?.["value"])) as Array<Record<string, unknown>>;
    expect(afterToggle[0]?.["enabled"]).toBe(false);
    await waitFor(() => {
      expect(screen.getByTestId("presets-regex-count").textContent).toContain("已启用 0 条");
    });

    // 新建：坏正则 → 表单错误，不写
    fireEvent.click(screen.getByTestId("presets-regex-new"));
    fireEvent.change(screen.getByTestId("regex-edit-pattern"), { target: { value: "(" } });
    fireEvent.click(screen.getByTestId("regex-edit-save"));
    expect(screen.getByTestId("regex-edit-error").textContent).toContain("正则表达式无效或超长");
    expect(callsOf("putSetting")).toHaveLength(1);

    // 新建：空 pattern → 必填错误
    fireEvent.change(screen.getByTestId("regex-edit-pattern"), { target: { value: "  " } });
    fireEvent.click(screen.getByTestId("regex-edit-save"));
    expect(screen.getByTestId("regex-edit-error").textContent).toContain("请填写正则表达式");

    // 新建：合法规则（i 标志补 g；双位置）
    fireEvent.change(screen.getByTestId("regex-edit-name"), { target: { value: "数字" } });
    fireEvent.change(screen.getByTestId("regex-edit-pattern"), { target: { value: "\\d+" } });
    fireEvent.change(screen.getByTestId("regex-edit-flags"), { target: { value: "i" } });
    fireEvent.change(screen.getByTestId("regex-edit-replacement"), { target: { value: "#" } });
    fireEvent.click(screen.getByLabelText("发送给模型（出站）"));
    fireEvent.click(screen.getByTestId("regex-edit-save"));
    await waitFor(() => {
      expect(callsOf("putSetting")).toHaveLength(2);
    });
    const afterNew = JSON.parse(String(callsOf("putSetting")[1]?.["value"])) as Array<
      Record<string, unknown>
    >;
    expect(afterNew).toHaveLength(2);
    const created = afterNew[1];
    expect(created?.["name"]).toBe("数字");
    expect(created?.["pattern"]).toBe("\\d+");
    expect(created?.["flags"]).toBe("gi");
    expect(created?.["placement"]).toEqual([1, 2]);
    expect(created?.["enabled"]).toBe(true);
    await waitFor(() => {
      expect(screen.queryByTestId("presets-regex-editor")).toBeNull();
      expect(screen.getByTestId("presets-regex-notice").textContent).toContain("已保存正则规则");
    });
    expect(screen.getAllByTestId(/^regex-row-/)).toHaveLength(2);

    // 内置规则：首次添加 3 条，再次点击不再写
    fireEvent.click(screen.getByTestId("presets-regex-builtin"));
    await waitFor(() => {
      expect(callsOf("putSetting")).toHaveLength(3);
    });
    const afterBuiltin = JSON.parse(String(callsOf("putSetting")[2]?.["value"])) as unknown[];
    expect(afterBuiltin).toHaveLength(2 + 3);
    await waitFor(() => {
      expect(screen.getByTestId("presets-regex-notice").textContent).toContain(
        "已添加 3 条内置规则"
      );
    });
    fireEvent.click(screen.getByTestId("presets-regex-builtin"));
    await waitFor(() => {
      expect(screen.getByTestId("presets-regex-notice").textContent).toContain("内置规则已存在");
    });
    expect(callsOf("putSetting")).toHaveLength(3);
  });

  it("删除规则：两步确认 → putSetting 去掉该规则", async () => {
    const store = makePresetStore({
      setting: {
        kind: "plain",
        value: JSON.stringify([
          { id: "r1", name: "A", pattern: "a", replacement: "", enabled: true },
          { id: "r2", name: "B", pattern: "b", replacement: "", enabled: true },
        ]),
        present: true,
        locked: false,
        to: null,
      },
    });
    const { callsOf } = await openRegex(store);
    await screen.findByTestId("regex-row-r1");
    fireEvent.click(screen.getByTestId("regex-delete-r1"));
    expect(callsOf("putSetting")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("regex-delete-confirm-r1"));
    await waitFor(() => {
      expect(callsOf("putSetting")).toHaveLength(1);
    });
    const next = JSON.parse(String(callsOf("putSetting")[0]?.["value"])) as Array<
      Record<string, unknown>
    >;
    expect(next.map((r) => r["id"])).toEqual(["r2"]);
    await waitFor(() => {
      expect(screen.queryByTestId("regex-row-r1")).toBeNull();
      expect(screen.getByTestId("presets-regex-notice").textContent).toContain("已删除规则");
    });
  });

  it("导入酒馆正则套件（placement/flags/disabled）→ putSetting；空输入/非套件报错", async () => {
    const store = makePresetStore();
    const { callsOf } = await openRegex(store);
    await screen.findByTestId("presets-regex-empty");

    fireEvent.click(screen.getByTestId("presets-regex-import-toggle"));
    const textarea = screen.getByTestId("presets-regex-import-text");
    fireEvent.click(screen.getByTestId("presets-regex-import-run"));
    expect(screen.getByTestId("presets-regex-notice").textContent).toContain("请先粘贴 JSON");

    fireEvent.change(textarea, { target: { value: '{"not":"suite"}' } });
    fireEvent.click(screen.getByTestId("presets-regex-import-run"));
    expect(screen.getByTestId("presets-regex-notice").textContent).toContain(
      "不是可识别的酒馆正则套件"
    );
    expect(callsOf("putSetting")).toHaveLength(0);

    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify([
          {
            id: "t1",
            scriptName: "酒馆规则",
            findRegex: "/alpha/gi",
            replaceString: "beta",
            placement: [2, 1],
          },
          {
            id: "t2",
            scriptName: "停用规则",
            findRegex: "/z/",
            replaceString: "",
            placement: [1],
            disabled: true,
          },
        ]),
      },
    });
    fireEvent.click(screen.getByTestId("presets-regex-import-run"));
    await waitFor(() => {
      expect(callsOf("putSetting")).toHaveLength(1);
    });
    const saved = JSON.parse(String(callsOf("putSetting")[0]?.["value"])) as Array<
      Record<string, unknown>
    >;
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({
      name: "酒馆规则",
      pattern: "alpha",
      flags: "gi",
      replacement: "beta",
      enabled: true,
      placement: [1, 2],
    });
    expect(saved[1]?.["enabled"]).toBe(false);
    await waitFor(() => {
      expect(screen.getByTestId("presets-regex-notice").textContent).toContain(
        "已导入 2 条规则（显示 2，出站 1）"
      );
    });
    expect(screen.queryByTestId("presets-regex-import-panel")).toBeNull();
    expect(screen.getAllByTestId(/^regex-row-/)).toHaveLength(2);
  });

  it("降级：secret/moved 设置只读提示且禁用写；坏 JSON 值 → 空规则 + 解析提示", async () => {
    // a) secret 只读
    const secretStore = makePresetStore({
      setting: { kind: "secret", value: null, present: true, locked: true, to: null },
    });
    const first = await openRegex(secretStore);
    const readonly = await screen.findByTestId("presets-regex-readonly");
    expect(readonly.textContent).toContain("只读（secret）");
    expect(screen.getByTestId("presets-regex-empty")).toBeTruthy();
    expect((screen.getByTestId("presets-regex-new") as HTMLButtonElement).disabled).toBe(true);
    expect(first.callsOf("putSetting")).toHaveLength(0);
    cleanup();

    // b) moved 只读（to 作为原因）
    const movedStore = makePresetStore({
      setting: { kind: "moved", value: null, present: false, locked: false, to: "vault:regex" },
    });
    const second = await openRegex(movedStore);
    expect((await screen.findByTestId("presets-regex-readonly")).textContent).toContain(
      "只读（vault:regex）"
    );
    expect(second.callsOf("putSetting")).toHaveLength(0);
    cleanup();

    // c) plain 但值不是合法 JSON → 解析提示 + 空规则（仍可继续写）
    const brokenStore = makePresetStore({
      setting: { kind: "plain", value: "{broken", present: true, locked: false, to: null },
    });
    await openRegex(brokenStore);
    expect(await screen.findByTestId("presets-regex-parse-warning")).toBeTruthy();
    expect(screen.getByTestId("presets-regex-empty")).toBeTruthy();
  });

  it("加载失败 → ErrorState → 重试恢复", async () => {
    let attempt = 0;
    const store = makePresetStore();
    const handlers = storeHandlers(store, {
      "presets/getSetting": (args) => {
        attempt += 1;
        if (attempt === 1) {
          throw Object.assign(new Error("store locked"), { code: "presets/store-unavailable" });
        }
        return {
          key: String(args["key"]),
          kind: "plain",
          value: JSON.stringify([
            { id: "r1", name: "A", pattern: "a", replacement: "", enabled: true },
          ]),
          present: true,
          locked: false,
          to: null,
        };
      },
    });
    const { kernel } = makeKernel(handlers);
    const { host } = makeHost();
    renderPanel(kernel, host);
    fireEvent.click(screen.getByRole("tab", { name: "正则" }));
    const error = await screen.findByTestId("presets-regex-error");
    expect(error.textContent).toContain("presets/store-unavailable");
    fireEvent.click(within(error).getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("regex-row-r1")).toBeTruthy();
    expect(attempt).toBe(2);
  });
});

describe("PresetsPanel 用量 tab", () => {
  const sampleUsage = {
    generatedAt: "2026-01-01T08:00:00.000Z",
    sessions: 2,
    totals: {
      uncachedInputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 3000,
      cacheWriteTokens: 200,
      totalTokens: 4700,
    },
    cacheHitRate: 0.75,
    sessionList: [
      {
        sessionId: "sess-abcdefghijkl",
        agentPreset: "mychat-work",
        createdAt: new Date(2026, 0, 1, 9, 5).getTime(),
        totals: {
          uncachedInputTokens: 800,
          outputTokens: 200,
          cacheReadTokens: 3000,
          cacheWriteTokens: 0,
          totalTokens: 4000,
        },
        totalTokens: 4000,
        cacheHitRate: 0.8,
        pressureTokens: 500,
        contextWindow: 2000,
      },
      {
        sessionId: "s2",
        agentPreset: null,
        createdAt: null,
        totals: {
          uncachedInputTokens: 200,
          outputTokens: 300,
          cacheReadTokens: 0,
          cacheWriteTokens: 200,
          totalTokens: 700,
        },
        totalTokens: 700,
        cacheHitRate: null,
        pressureTokens: null,
        contextWindow: null,
      },
    ],
  };

  it("?tab=usage 直达：指标卡 + 会话行（预设/命中率/上下文占用/未知预设）", async () => {
    const store = makePresetStore({ usage: sampleUsage });
    const { kernel, callsOf } = makeKernel(storeHandlers(store));
    const { host } = makeHost();
    renderPanel(kernel, host, { params: "tab=usage" });

    expect(screen.getByTestId("presets-usage-tab")).toBeTruthy();
    expect(await screen.findByTestId("presets-usage-metrics")).toBeTruthy();
    expect(screen.getByTestId("usage-metric-sessions-value").textContent).toBe("2");
    expect(screen.getByTestId("usage-metric-totalTokens-value").textContent).toBe("4,700");
    expect(screen.getByTestId("usage-metric-cacheHitRate-value").textContent).toBe("75.0%");
    expect(screen.getByTestId("usage-metric-uncachedInput-value").textContent).toBe("1,000");
    expect(screen.getByTestId("usage-metric-output-value").textContent).toBe("500");
    expect(screen.getByTestId("usage-metric-cacheRead-value").textContent).toBe("3,000");
    expect(screen.getByTestId("usage-metric-cacheWrite-value").textContent).toBe("200");
    expect(screen.getByTestId("presets-usage-generated").textContent).toContain("2026-01-01");
    expect(callsOf("usage")).toEqual([{}]);

    const row1 = screen.getByTestId("usage-row-sess-abcdefghijkl");
    expect(row1.textContent).toContain("sess-abc…");
    expect(row1.textContent).toContain("mychat-work");
    expect(row1.textContent).toContain("4,000");
    expect(row1.textContent).toContain("80.0%");
    expect(row1.textContent).toContain("25%");

    const row2 = screen.getByTestId("usage-row-s2");
    expect(row2.textContent).toContain("未知预设");
    expect(row2.textContent).toContain("700");
    expect(row2.textContent).toContain("—");
  });

  it("空用量 → EmptyState；错误 → ErrorState → 重试成功；刷新失败保留旧数据并提示", async () => {
    // a) 空
    const emptyStore = makePresetStore();
    const first = makeKernel(storeHandlers(emptyStore));
    const hostA = makeHost();
    renderPanel(first.kernel, hostA.host);
    fireEvent.click(screen.getByRole("tab", { name: "用量" }));
    expect(await screen.findByTestId("presets-usage-empty")).toBeTruthy();
    expect(screen.getByTestId("usage-metric-cacheHitRate-value").textContent).toBe("—");
    cleanup();

    // b) 错误 → 重试
    let attempt = 0;
    const retryStore = makePresetStore({ usage: sampleUsage });
    const handlers = storeHandlers(retryStore, {
      "presets/usage": () => {
        attempt += 1;
        if (attempt === 1) {
          throw Object.assign(new Error("tokenMeter off"), { code: "presets/usage-failed" });
        }
        return sampleUsage;
      },
    });
    const second = makeKernel(handlers);
    const hostB = makeHost();
    renderPanel(second.kernel, hostB.host);
    fireEvent.click(screen.getByRole("tab", { name: "用量" }));
    const error = await screen.findByTestId("presets-usage-error");
    expect(error.textContent).toContain("presets/usage-failed");
    fireEvent.click(within(error).getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("usage-row-sess-abcdefghijkl")).toBeTruthy();
    expect(attempt).toBe(2);

    // c) 已有数据后刷新失败：保留旧数据 + 错误提示
    attempt = 0;
    fireEvent.click(screen.getByTestId("presets-usage-refresh"));
    expect(await screen.findByTestId("presets-usage-refresh-error")).toBeTruthy();
    expect(screen.getByTestId("usage-row-sess-abcdefghijkl")).toBeTruthy();
    expect(screen.getByTestId("presets-usage-refresh-error").textContent).toContain(
      "presets/usage-failed"
    );
  });
});

describe("PresetsPanel 英文 locale 回退", () => {
  it("i18n.locale=en 且宿主未注册分片 → 面板分片回退为英文", async () => {
    const store = makePresetStore();
    const { kernel } = makeKernel(storeHandlers(store));
    const { host } = makeHost();
    renderPanel(kernel, host, { i18n: { locale: "en", t: (key) => key } });
    expect(screen.getByText("Presets")).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Prompts",
      "Regex",
      "Usage",
    ]);
    expect(await screen.findByTestId("presets-prompts-empty")).toBeTruthy();
    expect(screen.getByText("No prompt presets yet")).toBeTruthy();
  });
});
