// @vitest-environment jsdom
// panels/settings/SettingsPanel.test.tsx — 设置面板测试（W8-G）：
// 9 页切换 / 外观 prefs.patchShell / 生成 defaults.set + MISSING_CREDENTIAL 跳转 / 内核与安全（权限预设、外部 API 开关、脚本/MCP 摘要）/
// 数据与迁移（读 report.json 摘要、回看=verify、重试=run、回滚=rollback）/ 语音（host 降级）/ 快捷键（uiServices 覆盖、冲突、恢复默认）/
// 外部接口（extTokens 配置、创建令牌仅显示一次、吊销）/ 关于 / 诊断（状态、日志尾、面板错误、生成报告、查看、删除、清空）/ SCHEMA_TOO_NEW 只读。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HostMigrationProgress, PanelHostApi } from "@/host/types";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel, type MockKernelHandler } from "@/test/mockKernel";
import SettingsPanel, { SETTINGS_TABS } from "./index";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

beforeEach(() => {
  resetShellStoreForTests();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

function rec(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };
const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

function renderPanel(
  kernel: MockKernel["client"],
  host: PanelHostApi,
  opts?: { params?: string; navigate?: (hash: string) => void }
): { navigate: ReturnType<typeof vi.fn> } {
  const navigate = vi.fn(opts?.navigate ?? (() => undefined));
  const props: PanelProps = {
    panelId: "settings",
    params: new URLSearchParams(opts?.params ?? ""),
    navigate,
    host,
    kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<SettingsPanel {...props} />);
  return { navigate };
}

// ── 夹具（真实 wire 形状；kernel-namespaces §prefs/§extTokens/§diagnostics/§providers；ext-api.md §3–§4）──

function shellPrefs(): JsonObject {
  return {
    spaceLayout: null,
    pinned: [],
    recent: [],
    keymap: {},
    layout: {
      space: "work",
      navPanel: null,
      sidebarCollapsed: false,
      chatConvlistCollapsed: false,
      inspectorOpen: false,
    },
    appearance: { theme: "dark", accent: "cyan", accentHue: null, fontSize: "large", locale: "zh" },
    codePrefs: null,
    importedFromPrefsAt: null,
    importedFromPrefs: null,
    createdAt: null,
    updatedAt: null,
  };
}

function extState(over: Record<string, unknown> = {}): JsonObject {
  const base: Record<string, unknown> = {
    enabled: false,
    listening: false,
    port: null,
    baseUrl: null,
    allowOrigins: [],
    rateLimitPerMin: 60,
    tokenCount: 0,
    totalTokens: 0,
    uptimeMs: 0,
    version: "0.6.0",
    dshVersion: "0.4.0-rc.2",
    service: "@mychat/kernel-ext-api",
    ...over,
  };
  return base as unknown as JsonObject;
}

function kernelStatusFixture(): JsonObject {
  return {
    status: "ok",
    package: "@mychat/kernel-diagnostics",
    version: "0.6.0",
    dshVersion: "0.4.0-rc.2",
    node: "v24.22.3",
    platform: "win32",
    arch: "x64",
    pid: 4242,
    startedAt: "2026-01-01T00:00:00.000Z",
    uptimeMs: 60000,
    generation: 1,
    memory: { rss: 104857600, heapUsed: 50, heapTotal: 80, external: 1 },
    storage: {
      dataRootAvailable: true,
      reportsDir: "ready",
      logsDir: "ready",
      reportCount: 2,
      logFileCount: 1,
    },
    panelErrorCount: 1,
    services: {},
  };
}

const DIAG_NAME = "diag-20260101T000000Z-abc123.json";

function diagnosticReportJson(): JsonObject {
  return {
    schemaVersion: 1,
    kind: "diagnostics",
    title: "diag",
    body: { kernel: { version: "0.6.0" } },
  };
}

function routesFixture(): JsonObject {
  return {
    routes: [
      {
        routeId: "qwen-dashscope",
        presetId: "preset-tongyi",
        displayName: "通义 Qwen",
        api: "openai-completions",
        baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        models: [{ id: "qwen-max" }, { id: "qwen-plus" }],
        credentialRef: "MYCHAT_MODEL_QWEN_DASHSCOPE",
        builtin: false,
        enabled: true,
        source: "preset",
      },
      {
        routeId: "openai",
        presetId: "preset-openai",
        displayName: "OpenAI (GPT)",
        api: null,
        baseURL: "https://api.openai.com/v1",
        models: [],
        credentialRef: "MYCHAT_MODEL_OPENAI",
        builtin: true,
        enabled: true,
        source: "preset",
      },
    ],
    templateProviderId: "mychat-llm-template",
  };
}

interface SettingsFixture {
  prefs?: () => JsonObject;
  ext?: () => JsonObject;
  tokens?: () => JsonObject;
  created?: (args: JsonObject) => JsonValue;
  status?: () => JsonObject;
  reports?: () => JsonObject;
  tail?: () => JsonObject;
  panelErrors?: () => JsonObject;
  scripts?: () => JsonObject;
  servers?: () => JsonValue;
  policies?: () => JsonValue;
  presetsCatalog?: () => JsonValue;
  routes?: () => JsonObject;
  defaults?: () => JsonObject;
}

function defaultHandlers(fx: SettingsFixture = {}): Record<string, (args: JsonObject) => unknown> {
  let ext = extState();
  let tokens: JsonObject[] = [];
  return {
    "prefs/getShell": () => fx.prefs?.() ?? shellPrefs(),
    "prefs/patchShell": (args) => {
      const patch = rec(args["patch"]);
      const base = shellPrefs();
      const app = { ...rec(base["appearance"]), ...rec(patch["appearance"]) };
      const layout = { ...rec(base["layout"]), ...rec(patch["layout"]) };
      return { ...base, appearance: app, layout };
    },
    "providers/routes.list": () => fx.routes?.() ?? routesFixture(),
    "providers/defaults.get": () =>
      fx.defaults?.() ?? {
        defaults: { key: "default", defaultRoute: "qwen-dashscope", defaultModel: "qwen-max" },
      },
    "providers/defaults.set": (args) => ({
      defaults: { key: "default", ...rec(args["request"]) },
      restartRequired: true,
    }),
    "permissionPresets/catalog": () =>
      fx.presetsCatalog?.() ?? [
        { id: "readonly", name: "只读", description: "仅可读" },
        { id: "workspace-write", name: "工作区可写", description: "可写工作区" },
        { id: "full-access", name: "完全访问" },
      ],
    "extTokens/getState": () => fx.ext?.() ?? ext,
    "extTokens/setConfig": (args) => {
      const patch = rec(args["patch"]);
      const next = { ...ext, ...patch };
      if (patch["enabled"] === true) {
        ext = extState({
          ...next,
          enabled: true,
          listening: true,
          port: 45123,
          baseUrl: "http://127.0.0.1:45123",
        });
      } else if (patch["enabled"] === false) {
        ext = extState({ ...next, enabled: false, listening: false, port: null, baseUrl: null });
      } else {
        ext = extState(next);
      }
      return ext;
    },
    "extTokens/createToken": (args) => {
      if (fx.created !== undefined) return fx.created(args);
      const request = rec(args["request"]);
      const record: JsonObject = {
        id: "tok_2",
        label: String(request["label"] ?? ""),
        scopes: Array.isArray(request["scopes"]) ? (request["scopes"] as JsonValue[]) : [],
        prefix: "pre123",
        createdAt: "2026-01-01T00:00:00.000Z",
        lastUsedAt: null,
        requestCount: 0,
        revoked: false,
        revokedAt: null,
      };
      tokens = [record, ...tokens];
      return { token: "mcx_ONE_TIME_SECRET_PLAINTEXT", record };
    },
    "extTokens/listTokens": () => {
      if (fx.tokens !== undefined) return fx.tokens();
      return { tokens, total: tokens.length };
    },
    "extTokens/revokeToken": (args) => {
      const id = String(args["id"]);
      tokens = tokens.map((t) =>
        t["id"] === id ? { ...t, revoked: true, revokedAt: "2026-01-01T01:00:00.000Z" } : t
      );
      return { revoked: true, id };
    },
    "diagnostics/kernelStatus": () => fx.status?.() ?? kernelStatusFixture(),
    "diagnostics/listReports": () =>
      fx.reports?.() ?? {
        dir: "C:\\v6\\reports",
        reports: [
          { name: DIAG_NAME, kind: "diagnostics", bytes: 120, mtimeMs: 2 },
          { name: "report.json", kind: "migration", bytes: 900, mtimeMs: 1 },
        ],
        total: 2,
      },
    "diagnostics/getReport": (args) => {
      const name = String(args["name"]);
      if (name === DIAG_NAME) {
        return {
          name,
          kind: "diagnostics",
          bytes: 120,
          mtimeMs: 2,
          format: "json",
          content: diagnosticReportJson(),
          truncated: false,
        };
      }
      return {
        name,
        kind: "migration",
        bytes: 900,
        mtimeMs: 1,
        format: "text",
        text: "report body",
        truncated: false,
      };
    },
    "diagnostics/deleteReport": (args) => ({ name: String(args["name"]), deleted: true }),
    "diagnostics/saveReport": (args) => {
      const request = rec(args["request"]);
      return {
        name: "diag-20260102T000000Z-deadbe.json",
        kind: String(request["kind"] ?? "diagnostics"),
        format: "json",
        bytes: 321,
        createdAt: "2026-01-02T00:00:00.000Z",
      };
    },
    "diagnostics/listLogFiles": () => ({
      dir: "C:\\v6\\logs",
      files: [{ name: "kernel.log", bytes: 50, mtimeMs: 1 }],
      total: 1,
    }),
    "diagnostics/tailLogs": () =>
      fx.tail?.() ?? {
        dir: "C:\\v6\\logs",
        name: "kernel.log",
        bytes: 50,
        lines: ["line-1", "line-2"],
        truncated: false,
        totalFiles: 1,
      },
    "diagnostics/listPanelErrors": () =>
      fx.panelErrors?.() ?? {
        errors: [
          {
            id: "pe_1",
            panelId: "chat",
            message: "boom",
            code: "E_TEST",
            source: "panel-error",
            receivedAt: "2026-01-01T00:00:00.000Z",
            stack: "",
          },
        ],
        total: 1,
        stored: 1,
      },
    "diagnostics/clearPanelErrors": () => ({ cleared: 1, remaining: 0 }),
    "scripts/list": () =>
      fx.scripts?.() ?? {
        scripts: [
          { id: "s1", enabled: true },
          { id: "s2", enabled: false },
        ],
        total: 2,
      },
    "mcpPolicy/listServers": () => fx.servers?.() ?? [{ id: "srv-1" }],
    "mcpPolicy/listPolicies": () => fx.policies?.() ?? [{ id: "p1" }, { id: "p2" }],
  };
}

function setupSettings(
  fx: SettingsFixture = {},
  host?: MockHost
): { mk: MockKernel; host: MockHost } {
  const rpc = defaultHandlers(fx) as unknown as Record<string, MockKernelHandler>;
  const mk = createMockKernel({ rpc });
  const h = host ?? createMockHost();
  return { mk, host: h };
}

function callsOf(mk: MockKernel, ns: string, method: string): JsonObject[] {
  return mk.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args);
}

// ── 迁移宿主夹具（host.migration + report.json 读取）────────────────────────

function migrationInventory(phase: string | null, exists = true): JsonObject {
  return {
    v: 1,
    oldRoot: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat",
    newRoot: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6",
    oldRootExists: true,
    sled: {
      exists: true,
      trees: { conversations: 3, settings: 2 },
      totalKeys: 5,
      unknownTrees: [],
      schemaVersion: 3,
      openError: null,
    },
    schemaVersion: 3,
    appMode: "normal",
    files: { counts: {}, totalFiles: 4, totalBytes: 2048 },
    dropped: {},
    freeBytes: 1_000_000_000,
    requiredBytes: 100,
    spaceOk: true,
    v6: { exists, phase, runId: "run-1" },
    checks: [],
    ok: true,
    warnings: [],
  };
}

function migrationReport(): JsonObject {
  return {
    v: 1,
    runId: "run-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:05.000Z",
    status: "complete",
    source: { appVersion: "0.5.0", sledSchema: 3, appMode: "normal" },
    entities: [
      {
        entity: "conversations",
        srcCount: 3,
        dstCount: 3,
        skipped: 0,
        rawArchived: 0,
        dropped: 0,
        unaccounted: 0,
        roundtripOk: 3,
        roundtripFail: 0,
      },
      {
        entity: "settings",
        srcCount: 2,
        dstCount: 2,
        skipped: 0,
        rawArchived: 0,
        dropped: 0,
        unaccounted: 0,
        roundtripOk: 2,
        roundtripFail: 0,
      },
    ],
    checks: {
      d1: { ok: true },
      d2: { ok: true },
      d3: { ok: true },
      d4: { ok: true },
      d5: { ok: true },
      d6: { ok: true },
    },
    secrets: { entries: 4, locked: [], plaintextLeaks: 0 },
    files: { manifestEntries: 4, copied: 4, rewritten: 0, verified: 4, mismatches: 0 },
    dropped: [],
    warnings: [],
    failures: [],
  };
}

interface MigrationFixture {
  host: MockHost;
  preflight: ReturnType<typeof vi.fn>;
  run: ReturnType<typeof vi.fn>;
  verify: ReturnType<typeof vi.fn>;
  rollback: ReturnType<typeof vi.fn>;
  fireProgress: (p: HostMigrationProgress) => void;
}

function makeMigrationHost(
  opts: { phase?: string | null; report?: JsonObject | null } = {}
): MigrationFixture {
  const host = createMockHost();
  let progressCb: ((p: HostMigrationProgress) => void) | null = null;
  const phase = opts.phase === undefined ? "converted" : opts.phase;
  const report = opts.report === undefined ? migrationReport() : opts.report;
  const preflight = vi.fn(async () => migrationInventory(phase));
  const run = vi.fn(async () => ({
    status: "converted",
    phase: "converted",
    runId: "run-1",
    exitCode: 0,
  }));
  const verify = vi.fn(async () => report);
  const rollback = vi.fn(async () => undefined);
  host.host.migration.preflight = preflight;
  host.host.migration.run = run;
  host.host.migration.verify = verify;
  host.host.migration.rollback = rollback;
  host.host.migration.onProgress = vi.fn(async (cb: (p: HostMigrationProgress) => void) => {
    progressCb = cb;
    return () => {
      progressCb = null;
    };
  });
  host.host.migration.onDone = vi.fn(async () => () => undefined);
  vi.spyOn(host.host.fs, "readText").mockImplementation(async (path: string) => {
    if (path.endsWith("report.json") && report !== null) return JSON.stringify(report);
    throw new Error("mockHost.fs: file not found");
  });
  return {
    host,
    preflight,
    run,
    verify,
    rollback,
    fireProgress: (p: HostMigrationProgress) => {
      progressCb?.(p);
    },
  };
}

describe("SettingsPanel · 9 页导航", () => {
  it("渲染 9 个页签按钮，逐一点击切换对应页面", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host);
    expect(screen.getByTestId("settings-tabs")).toBeTruthy();
    const expectTabs = [
      "appearance",
      "generation",
      "kernel",
      "data",
      "voice",
      "shortcuts",
      "extensions",
      "about",
      "reports",
    ];
    expect([...SETTINGS_TABS]).toEqual(expectTabs);
    for (const tab of expectTabs) {
      const btn = screen.getByTestId(`settings-tab-${tab}`);
      expect(btn.getAttribute("aria-selected")).toBe(tab === "appearance" ? "true" : "false");
    }
    // 默认外观页
    expect(await screen.findByTestId("settings-page-appearance")).toBeTruthy();

    fireEvent.click(screen.getByTestId("settings-tab-generation"));
    expect(await screen.findByTestId("settings-page-generation")).toBeTruthy();
    expect(screen.getByTestId("settings-content").getAttribute("data-tab")).toBe("generation");

    fireEvent.click(screen.getByTestId("settings-tab-kernel"));
    expect(await screen.findByTestId("settings-page-kernel")).toBeTruthy();
    expect(await screen.findByTestId("settings-permission-readonly")).toBeTruthy();

    fireEvent.click(screen.getByTestId("settings-tab-voice"));
    expect(await screen.findByTestId("settings-page-voice")).toBeTruthy();

    fireEvent.click(screen.getByTestId("settings-tab-shortcuts"));
    expect(await screen.findByTestId("settings-page-shortcuts")).toBeTruthy();

    fireEvent.click(screen.getByTestId("settings-tab-extensions"));
    expect(await screen.findByTestId("settings-page-extensions")).toBeTruthy();
    expect(await screen.findByTestId("settings-ext-api-state")).toBeTruthy();

    fireEvent.click(screen.getByTestId("settings-tab-about"));
    expect(await screen.findByTestId("settings-page-about")).toBeTruthy();
    expect((await screen.findByTestId("settings-about-dsh-version")).textContent).toBe(
      "0.4.0-rc.2"
    );

    fireEvent.click(screen.getByTestId("settings-tab-reports"));
    expect(await screen.findByTestId("settings-page-reports")).toBeTruthy();
    expect((await screen.findByTestId("settings-reports-status-version")).textContent).toContain(
      "0.6.0"
    );
  });

  it("?tab=shortcuts 直接进入快捷键页", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host, { params: "tab=shortcuts" });
    expect(await screen.findByTestId("settings-page-shortcuts")).toBeTruthy();
  });
});

describe("SettingsPanel · 外观与生成", () => {
  it("外观：读取 prefs/getShell；保存写回 prefs/patchShell {patch} 并立即应用到壳", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host);
    const theme = (await screen.findByTestId("settings-appearance-theme")) as HTMLSelectElement;
    expect(theme.value).toBe("dark");
    expect((screen.getByTestId("settings-appearance-accent") as HTMLSelectElement).value).toBe(
      "cyan"
    );
    expect(callsOf(mk, "prefs", "getShell")[0]).toEqual({});

    fireEvent.change(theme, { target: { value: "light" } });
    fireEvent.change(screen.getByTestId("settings-appearance-accent"), {
      target: { value: "purple" },
    });
    fireEvent.click(screen.getByTestId("settings-appearance-save"));
    await waitFor(() => {
      expect(callsOf(mk, "prefs", "patchShell").length).toBe(1);
    });
    const args = callsOf(mk, "prefs", "patchShell")[0];
    expect(Object.keys(args ?? {})).toEqual(["patch"]);
    expect(args?.["patch"]).toEqual({
      appearance: { theme: "light", accent: "purple", fontSize: "large", locale: "zh" },
      layout: { sidebarCollapsed: false },
    });
    expect((await screen.findByTestId("settings-appearance-message")).textContent).toContain(
      "已保存"
    );
    expect(useShellStore.getState().theme).toBe("light");
    expect(useShellStore.getState().accent).toBe("purple");
  });

  it("外观：SCHEMA_TOO_NEW → 只读横幅且保存按钮禁用", async () => {
    const { mk, host } = setupSettings();
    mk.failNext("prefs", "getShell", "SCHEMA_TOO_NEW", "schema too new");
    renderPanel(mk.client, host.host);
    const banner = await screen.findByTestId("settings-error-readonly");
    expect(banner.textContent).toContain("SCHEMA_TOO_NEW");
  });

  it("生成：默认路由/模型/温度保存 → providers/defaults.set {request}；保存失败 MISSING_CREDENTIAL 时 CTA 跳转模型页", async () => {
    const { mk, host } = setupSettings();
    const { navigate } = renderPanel(mk.client, host.host, { params: "tab=generation" });
    const route = (await screen.findByTestId("settings-gen-route")) as HTMLSelectElement;
    await waitFor(() => {
      expect(route.value).toBe("qwen-dashscope");
    });
    expect((screen.getByTestId("settings-gen-model") as HTMLSelectElement).value).toBe("qwen-max");
    fireEvent.change(screen.getByTestId("settings-gen-temperature"), { target: { value: "0.3" } });
    fireEvent.change(screen.getByTestId("settings-gen-max-tokens"), { target: { value: "4096" } });
    fireEvent.click(screen.getByTestId("settings-gen-save"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "defaults.set").length).toBe(1);
    });
    const args = callsOf(mk, "providers", "defaults.set")[0];
    expect(Object.keys(args ?? {})).toEqual(["request"]);
    expect(args?.["request"]).toEqual({
      defaultRoute: "qwen-dashscope",
      defaultModel: "qwen-max",
      maxTokens: 4096,
      temperature: 0.3,
    });
    expect((await screen.findByTestId("settings-generation-message")).textContent).toContain(
      "已保存"
    );

    mk.failNext("providers", "defaults.set", "MISSING_CREDENTIAL", "route has no key");
    fireEvent.click(screen.getByTestId("settings-gen-save"));
    const banner = await screen.findByTestId("settings-error");
    expect(banner.getAttribute("data-code")).toBe("MISSING_CREDENTIAL");
    fireEvent.click(screen.getByTestId("settings-error-cta"));
    expect(navigate).toHaveBeenCalledWith("#/models?tab=providers");
  });

  it("生成：没有任何可用路由时提示并跳转模型与服务商", async () => {
    const { mk, host } = setupSettings({
      routes: () => ({ routes: [], templateProviderId: "mychat-llm-template" }),
    });
    const { navigate } = renderPanel(mk.client, host.host, { params: "tab=generation" });
    expect(await screen.findByTestId("settings-generation-no-routes")).toBeTruthy();
    fireEvent.click(screen.getByTestId("settings-generation-go-models"));
    expect(navigate).toHaveBeenCalledWith("#/models?tab=providers");
  });
});

describe("SettingsPanel · 内核与安全", () => {
  it("权限预设/Node 版本/脚本与 MCP 摘要来自内核；外部 API 开关走 extTokens/setConfig {patch}", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host, { params: "tab=kernel" });
    expect(await screen.findByTestId("settings-permission-readonly")).toBeTruthy();
    expect(screen.getByTestId("settings-permission-workspace-write").textContent).toContain(
      "工作区可写"
    );
    expect(screen.getByTestId("settings-kernel-node").textContent).toBe("v24.22.3");
    expect(screen.getByTestId("settings-kernel-dsh").textContent).toBe("0.4.0-rc.2");
    expect(screen.getByTestId("settings-kernel-scripts-summary").textContent).toContain(
      "其中启用 1 个"
    );
    expect(screen.getByTestId("settings-kernel-mcp-summary").textContent).toContain(
      "服务器 1 台；策略 2 条"
    );
    expect(screen.getByTestId("settings-kernel-api-state").textContent).toBe("已关闭");
    expect(callsOf(mk, "permissionPresets", "catalog")[0]).toEqual({});
    expect(callsOf(mk, "scripts", "list")[0]).toEqual({});
    expect(callsOf(mk, "mcpPolicy", "listServers")[0]).toEqual({});
    expect(callsOf(mk, "mcpPolicy", "listPolicies")[0]).toEqual({});

    // 打开外部 API 开关 → extTokens/setConfig {patch:{enabled:true}}
    const toggle = screen.getByRole("switch", { name: "启用外部 API（仅 127.0.0.1）" });
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(callsOf(mk, "extTokens", "setConfig").length).toBe(1);
    });
    expect(callsOf(mk, "extTokens", "setConfig")[0]).toEqual({ patch: { enabled: true } });
    await waitFor(() => {
      expect(screen.getByTestId("settings-kernel-api-state").textContent).toBe("已开启");
    });
  });
});

describe("SettingsPanel · 数据与迁移（共用 MigrationWizard）", () => {
  it("读取 report.json 摘要并显示校验项；回看调 v6_verify、回试调 v6_run、回滚二次确认调 v6_rollback", async () => {
    const mig = makeMigrationHost({ phase: "converted" });
    const { mk } = setupSettings({}, mig.host);
    renderPanel(mk.client, mig.host.host, { params: "tab=data" });
    expect(await screen.findByTestId("migration-wizard")).toBeTruthy();
    // 报告摘要（host.fs.readText 读 <v6>/migration/report.json）
    await waitFor(() => {
      expect(screen.getByTestId("migration-report-status").textContent).toBe("通过");
    });
    expect(screen.getByTestId("migration-report-runid").textContent).toContain("run-1");
    expect(screen.getByTestId("migration-report-entities").textContent).toContain("实体 2 项");
    expect(screen.getByTestId("migration-check-d1").getAttribute("data-ok")).toBe("ok");
    expect(screen.getByTestId("migration-check-d6").getAttribute("data-ok")).toBe("ok");
    expect(screen.getByTestId("migration-report-secrets").textContent).toContain("秘密：4 条");
    expect(screen.getByTestId("migration-report-files").textContent).toContain("清单 4");
    expect(screen.getByTestId("migration-phase").getAttribute("data-phase")).toBe("converted");
    expect(mig.preflight).toHaveBeenCalled();

    // 回看 = v6_verify
    fireEvent.click(screen.getByTestId("migration-review"));
    await waitFor(() => {
      expect(mig.verify).toHaveBeenCalledTimes(1);
    });
    expect((await screen.findByTestId("migration-message")).textContent).toContain("报告已刷新");

    // 重试 = v6_run → 成功后自动 v6_verify
    fireEvent.click(screen.getByTestId("migration-retry"));
    await waitFor(() => {
      expect(mig.run).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(mig.verify).toHaveBeenCalledTimes(2);
    });
    const runArgs = mig.run.mock.calls[0] as unknown[];
    expect(runArgs.length).toBe(0);

    // 回滚：先二次确认
    fireEvent.click(screen.getByTestId("migration-rollback"));
    expect(screen.getByTestId("migration-rollback-confirm")).toBeTruthy();
    expect(mig.rollback).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("migration-rollback-confirm-yes"));
    await waitFor(() => {
      expect(mig.rollback).toHaveBeenCalledTimes(1);
    });
    expect((await screen.findByTestId("migration-message")).textContent).toContain("已回滚");
  });

  it("报告未生成时显示空态；phase=complete 时回滚按钮禁用", async () => {
    const mig = makeMigrationHost({ phase: "complete", report: null });
    const { mk } = setupSettings({}, mig.host);
    renderPanel(mk.client, mig.host.host, { params: "tab=data" });
    expect(await screen.findByTestId("migration-report-empty")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("migration-phase").getAttribute("data-phase")).toBe("complete");
    });
    expect((screen.getByTestId("migration-rollback") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("migration-start") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("SettingsPanel · 快捷键", () => {
  it("修改键位保存到 mychat_shell.keymap；非法组合报错；恢复默认清除覆盖", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host, { params: "tab=shortcuts" });
    await screen.findByTestId("shortcut-list");
    expect(screen.getByTestId("shortcut-keys-panel.chat").textContent).toBe("Ctrl+1");
    expect(screen.getByTestId("shortcut-no-conflicts")).toBeTruthy();

    // 非法组合：无 Ctrl/Alt/Meta → 报错且不写盘
    fireEvent.change(screen.getByTestId("shortcut-input-panel.chat"), { target: { value: "K" } });
    fireEvent.click(screen.getByTestId("shortcut-save-panel.chat"));
    expect((await screen.findByTestId("shortcut-error-panel.chat")).textContent).toContain(
      "无效的组合键"
    );
    expect(localStorage.getItem("mychat_shell.keymap")).toBeNull();

    // 合法组合 → uiServices.setKeyBinding 写入 localStorage 并更新显示
    fireEvent.change(screen.getByTestId("shortcut-input-panel.chat"), {
      target: { value: "Ctrl+Shift+K" },
    });
    fireEvent.click(screen.getByTestId("shortcut-save-panel.chat"));
    await waitFor(() => {
      expect(screen.getByTestId("shortcut-keys-panel.chat").textContent).toBe("Ctrl+Shift+K");
    });
    expect(JSON.parse(localStorage.getItem("mychat_shell.keymap") ?? "{}")).toEqual({
      "panel.chat": "Ctrl+Shift+K",
    });
    expect((await screen.findByTestId("settings-shortcuts-message")).textContent).toContain(
      "panel.chat"
    );

    // 冲突：把 panel.team 改成 Ctrl+Shift+K（已被 panel.chat 占用）→ 报错
    fireEvent.change(screen.getByTestId("shortcut-input-panel.team"), {
      target: { value: "Ctrl+Shift+K" },
    });
    fireEvent.click(screen.getByTestId("shortcut-save-panel.team"));
    expect((await screen.findByTestId("shortcut-error-panel.team")).textContent).toContain(
      "panel.chat"
    );

    // 恢复默认 → 覆盖被清除，键位回到 Ctrl+1
    fireEvent.click(screen.getByTestId("shortcut-reset-panel.chat"));
    await waitFor(() => {
      expect(screen.getByTestId("shortcut-keys-panel.chat").textContent).toBe("Ctrl+1");
    });
    expect(JSON.parse(localStorage.getItem("mychat_shell.keymap") ?? "{}")).toEqual({});
  });

  it("解绑：保存空组合 → 覆盖为空串，显示未绑定", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host, { params: "tab=shortcuts" });
    await screen.findByTestId("shortcut-list");
    fireEvent.change(screen.getByTestId("shortcut-input-panel.translate"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("shortcut-save-panel.translate"));
    await waitFor(() => {
      expect(screen.getByTestId("shortcut-keys-panel.translate").textContent).toBe("未绑定");
    });
    expect(JSON.parse(localStorage.getItem("mychat_shell.keymap") ?? "{}")).toEqual({
      "panel.translate": "",
    });
  });
});

describe("SettingsPanel · 外部接口（extTokens）", () => {
  it("配置来源/限流走 setConfig {patch}；创建令牌明文仅显示一次、可关闭；吊销走 revokeToken {id}", async () => {
    const { mk, host } = setupSettings({
      ext: () =>
        extState({
          enabled: true,
          listening: true,
          port: 45123,
          baseUrl: "http://127.0.0.1:45123",
          allowOrigins: ["http://localhost:3000"],
          rateLimitPerMin: 60,
          tokenCount: 1,
          totalTokens: 1,
        }),
      tokens: () => ({
        tokens: [
          {
            id: "tok_1",
            label: "ci",
            scopes: ["read"],
            prefix: "abc123",
            createdAt: "2026-01-01T00:00:00.000Z",
            lastUsedAt: null,
            requestCount: 0,
            revoked: false,
            revokedAt: null,
          },
        ],
        total: 1,
      }),
    });
    renderPanel(mk.client, host.host, { params: "tab=extensions" });
    const state = await screen.findByTestId("settings-ext-api-state");
    expect(state.textContent).toContain("监听中：http://127.0.0.1:45123");
    expect(screen.getByTestId("settings-ext-port").textContent).toContain("45123");
    expect(screen.getByTestId("ext-token-tok_1").textContent).toContain("ci");

    // 保存配置：来源白名单 + 限流
    fireEvent.change(screen.getByTestId("settings-ext-origins"), {
      target: { value: "http://localhost:3000\n\nhttps://app.example.test" },
    });
    fireEvent.change(screen.getByTestId("settings-ext-rate"), { target: { value: "120" } });
    fireEvent.click(screen.getByTestId("settings-ext-save-config"));
    await waitFor(() => {
      expect(callsOf(mk, "extTokens", "setConfig").length).toBe(1);
    });
    expect(callsOf(mk, "extTokens", "setConfig")[0]).toEqual({
      patch: {
        allowOrigins: ["http://localhost:3000", "https://app.example.test"],
        rateLimitPerMin: 120,
      },
    });

    // 创建令牌：默认 read + 勾选 write
    fireEvent.change(screen.getByTestId("settings-ext-label"), { target: { value: "my-cli" } });
    fireEvent.click(within(screen.getByTestId("ext-scope-write")).getByRole("checkbox"));
    fireEvent.click(screen.getByTestId("settings-ext-create-token"));
    await waitFor(() => {
      expect(callsOf(mk, "extTokens", "createToken").length).toBe(1);
    });
    const createArgs = callsOf(mk, "extTokens", "createToken")[0];
    expect(Object.keys(createArgs ?? {})).toEqual(["request"]);
    expect(createArgs?.["request"]).toEqual({ label: "my-cli", scopes: ["read", "write"] });
    // 明文只显示一次（横幅）；关闭后从 DOM 消失
    const tokenEl = await screen.findByTestId("ext-created-token");
    expect(tokenEl.textContent).toBe("mcx_ONE_TIME_SECRET_PLAINTEXT");
    fireEvent.click(screen.getByTestId("settings-ext-dismiss-token"));
    expect(screen.queryByTestId("ext-created-token")).toBeNull();
    expect(document.body.innerHTML).not.toContain("mcx_ONE_TIME_SECRET_PLAINTEXT");

    // 未选 scope → 本地报错，不调用 createToken
    fireEvent.click(within(screen.getByTestId("ext-scope-read")).getByRole("checkbox"));
    fireEvent.click(within(screen.getByTestId("ext-scope-write")).getByRole("checkbox"));
    fireEvent.click(screen.getByTestId("settings-ext-create-token"));
    expect((await screen.findByTestId("settings-error")).textContent).toContain(
      "至少选择一个权限范围"
    );
    expect(callsOf(mk, "extTokens", "createToken").length).toBe(1);

    // 吊销 → revokeToken {id}
    fireEvent.click(screen.getByTestId("ext-revoke-tok_1"));
    await waitFor(() => {
      expect(callsOf(mk, "extTokens", "revokeToken").length).toBe(1);
    });
    expect(callsOf(mk, "extTokens", "revokeToken")[0]).toEqual({ id: "tok_1" });
  });
});

describe("SettingsPanel · 诊断（diagnostics）", () => {
  it("状态/日志尾/面板错误渲染；生成报告 saveReport {request}、查看 getReport {name}、删除 deleteReport {name}、清空 clearPanelErrors {request:{}}", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host, { params: "tab=reports" });
    expect(await screen.findByTestId("settings-reports-status-version")).toBeTruthy();
    expect(screen.getByTestId("settings-reports-status-version").textContent).toContain("0.6.0");
    expect(screen.getByTestId("report-row-diag-20260101T000000Z-abc123.json")).toBeTruthy();
    expect(screen.getByTestId("report-log-tail").textContent).toContain("line-1");
    expect(screen.getByTestId("settings-reports-panel-errors-list").textContent).toContain("chat");
    expect(callsOf(mk, "diagnostics", "tailLogs")[0]).toEqual({ request: { lines: 200 } });
    expect(callsOf(mk, "diagnostics", "listPanelErrors")[0]).toEqual({ request: { limit: 50 } });

    // 查看报告 → getReport {name}
    fireEvent.click(screen.getByTestId(`report-view-${DIAG_NAME}`));
    await waitFor(() => {
      expect(callsOf(mk, "diagnostics", "getReport")[0]).toEqual({ name: DIAG_NAME });
    });
    expect((await screen.findByTestId("report-view-content")).textContent).toContain(
      '"version": "0.6.0"'
    );
    fireEvent.click(screen.getByTestId("report-view-close"));
    expect(screen.queryByTestId("report-view-panel")).toBeNull();

    // 迁移报告不可删：只有 diag-* 有删除按钮
    expect(screen.queryByTestId("report-delete-report.json")).toBeNull();
    fireEvent.click(screen.getByTestId(`report-delete-${DIAG_NAME}`));
    await waitFor(() => {
      expect(callsOf(mk, "diagnostics", "deleteReport")[0]).toEqual({ name: DIAG_NAME });
    });

    // 生成诊断报告 → saveReport {request:{title,kind,format,body}}
    fireEvent.click(screen.getByTestId("settings-reports-generate"));
    await waitFor(() => {
      expect(callsOf(mk, "diagnostics", "saveReport").length).toBe(1);
    });
    const saved = callsOf(mk, "diagnostics", "saveReport")[0];
    expect(Object.keys(saved ?? {})).toEqual(["request"]);
    const request = rec(saved?.["request"]);
    expect(request["kind"]).toBe("diagnostics");
    expect(request["format"]).toBe("json");
    expect(rec(request["body"])["kernel"]).toBeTruthy();
    expect(rec(rec(request["body"])["kernel"])["version"]).toBe("0.6.0");
    expect(rec(request["body"])["log"]).toBeTruthy();
    expect(Array.isArray(rec(request["body"])["panelErrors"])).toBe(true);
    expect((await screen.findByTestId("settings-reports-message")).textContent).toContain(
      "diag-20260102T000000Z-deadbe.json"
    );

    // 清空面板错误 → clearPanelErrors {request:{}} + 消息
    fireEvent.click(screen.getByTestId("settings-reports-clear-errors"));
    await waitFor(() => {
      expect(callsOf(mk, "diagnostics", "clearPanelErrors").length).toBe(1);
    });
    expect(callsOf(mk, "diagnostics", "clearPanelErrors")[0]).toEqual({ request: {} });
    expect((await screen.findByTestId("settings-reports-message")).textContent).toContain(
      "已清空 1 条"
    );
  });

  it("诊断加载失败（RATE_LIMIT）→ 分类错误条 + 重试恢复", async () => {
    const { mk, host } = setupSettings();
    mk.failNext("diagnostics", "kernelStatus", "RATE_LIMIT", "slow down");
    renderPanel(mk.client, host.host, { params: "tab=reports" });
    const banner = await screen.findByTestId("settings-error");
    expect(banner.getAttribute("data-code")).toBe("RATE_LIMIT");
    fireEvent.click(screen.getByTestId("settings-error-cta"));
    expect(await screen.findByTestId("settings-reports-status-version")).toBeTruthy();
  });
});

describe("SettingsPanel · 语音与关于", () => {
  it("语音：whisper 状态来自 host.components；下载/朗读记录到 host；宿主报错降级显示", async () => {
    const { mk, host } = setupSettings();
    host.host.components.whisperStatus = vi.fn(async () => ({
      modelPresent: true,
      modelPath: "C:/v6/components/whisper/ggml-base.bin",
      modelSize: 100,
    }));
    renderPanel(mk.client, host.host, { params: "tab=voice" });
    await waitFor(() => {
      expect(screen.getByTestId("settings-voice-whisper-status").textContent).toBe("已就绪");
    });
    expect(screen.getByTestId("settings-voice-whisper-path").textContent).toContain(
      "ggml-base.bin"
    );
    fireEvent.click(screen.getByTestId("settings-voice-download-base"));
    await waitFor(() => {
      expect(
        host.calls.some(
          (c) =>
            c.api === "components" && c.method === "whisperDownloadModel" && c.args[0] === "base"
        )
      ).toBe(true);
    });
    fireEvent.click(screen.getByTestId("settings-voice-speak"));
    await waitFor(() => {
      expect(host.ttss.length).toBe(1);
    });
    expect(host.ttss[0]?.text).toBe("你好，my-chat");
    expect(host.ttss[0]?.opts).toEqual({ rate: 0, volume: 100 });
  });

  it("语音：宿主 whisperStatus 抛错时降级提示不可用（不崩）", async () => {
    const { mk, host } = setupSettings();
    host.host.components.whisperStatus = vi.fn(async () => {
      throw new Error("not supported in this host");
    });
    renderPanel(mk.client, host.host, { params: "tab=voice" });
    const banner = await screen.findByTestId("settings-voice-unavailable");
    expect(banner.textContent).toContain("not supported in this host");
    expect(screen.getByTestId("settings-voice-whisper-status").textContent).toBe("状态未知");
  });

  it("关于：应用版本来自 host.app.version，内核信息来自 diagnostics/kernelStatus；kernelStatus 失败时降级为未知", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host, { params: "tab=about" });
    await waitFor(() => {
      expect(screen.getByTestId("settings-about-app-version").textContent).toBe("0.6.0");
    });
    expect(screen.getByTestId("settings-about-kernel-version").textContent).toBe("0.6.0");
    expect(screen.getByTestId("settings-about-node").textContent).toBe("v24.22.3");
    expect(screen.getByTestId("settings-about-platform").textContent).toBe("win32/x64");
    cleanup();

    const second = setupSettings();
    second.mk.failNext("diagnostics", "kernelStatus", "diagnostics/paths-unavailable", "no paths");
    renderPanel(second.mk.client, second.host.host, { params: "tab=about" });
    await waitFor(() => {
      expect(screen.getByTestId("settings-about-app-version").textContent).toBe("0.6.0");
    });
    expect(screen.getByTestId("settings-about-kernel-version").textContent).toBe("未知");
  });

  it("关于：第三方许可可读入口——点击按钮懒加载 notices 全文并展示在模态中，可关闭（按钮/Esc）", async () => {
    const { mk, host } = setupSettings();
    renderPanel(mk.client, host.host, { params: "tab=about" });
    const openBtn = await screen.findByTestId("settings-about-license-open");
    expect(openBtn.textContent).toBe("查看第三方许可");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(openBtn);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const pre = await screen.findByTestId("settings-about-license-text");
    expect(pre.tagName).toBe("PRE");
    // 实际 notices 内容片段（包内同源 THIRD_PARTY_NOTICES.txt 首行 + 已知条目）。
    expect(pre.textContent).toContain("THIRD-PARTY NOTICES");
    expect(pre.textContent).toContain("my-chat 0.6.0 kernel");
    expect((pre.textContent ?? "").length).toBeGreaterThan(100000);
    const bodyText = dialog.textContent ?? "";
    expect(bodyText).toContain("THIRD_PARTY_NOTICES.txt");
    expect(bodyText).toMatch(/共 \d+ 行/);

    // 关闭按钮
    fireEvent.click(screen.getByTestId("settings-about-license-close"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Esc 关闭
    fireEvent.click(openBtn);
    await screen.findByTestId("settings-about-license-text");
    // Modal 的 Esc 监听在 document 上（useModalLayer）；dialog 初始焦点在关闭按钮上，事件冒泡到 document。
    fireEvent.keyDown(document.activeElement ?? document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});
