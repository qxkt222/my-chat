// @vitest-environment jsdom
// panels/models/ModelsPanel.test.tsx — 模型与服务商面板测试（W8-G）：
// 5 页签切换 / 提供商卡片按 ns 数据渲染 / 凭据只显示掩码（明文不回显、输入清空）/ 路由保存 wire 顶层键断言 /
// MISSING_CREDENTIAL/RATE_LIMIT/SCHEMA_TOO_NEW/通用错误 UI / 默认模型保存 / 辅助模型槽 / 本地运行时启停 / 重试策略保存。
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import type { JsonObject } from "@/kernel/types";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel, type MockKernelHandler } from "@/test/mockKernel";
import ModelsPanel from "./index";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";

afterEach(() => {
  cleanup();
});

function rec(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function jsonObj(value: unknown): JsonObject {
  return value as unknown as JsonObject;
}

type LooseHandler = (args: JsonObject) => unknown;

const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };
const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

function renderPanel(kernel: MockKernel["client"], host: PanelHostApi, params = ""): void {
  const props: PanelProps = {
    panelId: "models",
    params: new URLSearchParams(params),
    navigate: () => undefined,
    host,
    kernel,
    i18n: passthroughI18n,
    events,
  };
  render(<ModelsPanel {...props} />);
}

// ── 真实 wire 形状的夹具（docs/models-contract.md §3/§5、kernel-namespaces §providers/§runtimes）──

function presetCards(): JsonObject[] {
  return [
    {
      id: "preset-openai",
      name: "OpenAI (GPT)",
      category: "official",
      routeId: "openai",
      routeKind: "builtin",
      api: null,
      apiHint: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      legacyApiUrl: "https://api.openai.com",
      credentialRef: "MYCHAT_MODEL_OPENAI",
      defaultModels: [],
      verified: true,
      notes: "",
    },
    {
      id: "preset-tongyi",
      name: "通义 Qwen",
      category: "domestic",
      routeId: "qwen-dashscope",
      routeKind: "custom",
      api: "openai-completions",
      baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      legacyApiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      credentialRef: "MYCHAT_MODEL_QWEN_DASHSCOPE",
      defaultModels: [{ id: "qwen-max" }, { id: "qwen-plus" }],
      verified: true,
      notes: "",
    },
    {
      id: "preset-wenxin",
      name: "百度文心",
      category: "domestic",
      routeId: "qianfan",
      routeKind: "custom",
      api: "openai-completions",
      baseURL: "https://qianfan.baidubce.com/v2",
      legacyApiUrl: "https://qianfan.baidubce.com/v2",
      credentialRef: "MYCHAT_MODEL_QIANFAN",
      defaultModels: [],
      verified: false,
      notes: "",
    },
    {
      id: "preset-openrouter",
      name: "OpenRouter",
      category: "aggregator",
      routeId: "openrouter",
      routeKind: "builtin",
      api: null,
      baseURL: "https://openrouter.ai/api/v1",
      legacyApiUrl: "https://openrouter.ai/api/v1",
      credentialRef: "MYCHAT_MODEL_OPENROUTER",
      defaultModels: [],
      verified: true,
      notes: "",
    },
    {
      id: "preset-ollama",
      name: "Ollama (Local)",
      category: "local",
      routeId: "ollama",
      routeKind: "custom",
      api: "openai-completions",
      baseURL: "http://127.0.0.1:11434/v1",
      legacyApiUrl: "http://localhost:11434/v1",
      credentialRef: null,
      defaultModels: [],
      verified: true,
      notes: "",
    },
  ];
}

function presetsResponse(): JsonObject {
  return {
    presets: presetCards(),
    extra: [
      {
        id: "local-runtime-llama",
        name: "内置 llama-server (本地 GGUF)",
        category: "local",
        routeId: "local-llama",
        routeKind: "custom",
        api: "openai-completions",
        baseURL: null,
        credentialRef: null,
        defaultModels: [],
        verified: true,
        notes: "baseURL 由 overlay 按 llamaPort 生成",
      },
    ],
    template: { id: "mychat-llm-template", name: "遗留模板桥", category: "legacy", notes: "" },
    credentialRefRule: "MYCHAT_MODEL_<ROUTE>",
    templateRefRule: "MYCHAT_TPL_<ADAPTER>",
    auxiliarySlots: ["session-title", "translation", "timeline-report", "auto-review"],
    protocols: [
      "openai-completions",
      "openai-responses",
      "anthropic-messages",
      "google-generative-ai",
    ],
    presetCount: 16,
  };
}

function routeRecords(): JsonObject[] {
  return [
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
      retryPolicy: {
        maxRetries: 2,
        retryableCodes: ["RATE_LIMIT"],
        initialDelayMs: 500,
        maxDelayMs: 5000,
        jitterRatio: 0.1,
      },
      streamIdleTimeoutMs: 300000,
    },
  ];
}

interface FixtureOptions {
  creds?: Record<string, JsonObject>;
  testResult?: JsonObject;
  onRoutesPut?: (request: JsonObject) => JsonObject;
  onRoutesImport?: () => JsonObject;
  onAuxGet?: () => JsonObject;
  onDefaultsGet?: () => JsonObject;
}

function defaultHandlers(opts: FixtureOptions = {}): Record<string, LooseHandler> {
  let routes = routeRecords();
  const creds = opts.creds ?? {};
  return {
    "providers/presets": () => presetsResponse(),
    "providers/routes.list": () => ({
      routes: routes.map((r) => ({ ...r })),
      templateProviderId: "mychat-llm-template",
    }),
    "providers/legacy.list": () => ({
      adapters: [],
      models: [],
      templateProviderId: "mychat-llm-template",
    }),
    "providers/routes.put": (args) => {
      const request = jsonObj(args["request"]);
      const saved: JsonObject = {
        ...request,
        routeId: String(request["routeId"]),
        displayName: String(request["displayName"] ?? request["routeId"]),
        models: Array.isArray(request["models"]) ? request["models"] : [],
        enabled: request["enabled"] !== false,
        builtin: request["builtin"] === true,
        source: String(request["source"] ?? "custom"),
      };
      if (opts.onRoutesPut !== undefined) {
        const override = opts.onRoutesPut(request);
        routes = [...routes.filter((r) => r["routeId"] !== saved["routeId"]), override];
        return { route: override, restartRequired: true };
      }
      routes = [...routes.filter((r) => r["routeId"] !== saved["routeId"]), saved];
      return { route: saved, restartRequired: true };
    },
    "providers/routes.delete": (args) => {
      const routeId = String(rec(args["request"])["routeId"]);
      routes = routes.filter((r) => r["routeId"] !== routeId);
      return { deleted: true, routeId, restartRequired: true };
    },
    "providers/routes.importLegacy": () =>
      opts.onRoutesImport?.() ?? {
        dryRun: false,
        applied: false,
        restartRequired: false,
        summary: { total: 0, imported: 0, routes: 0, skipped: 0 },
        createdRouteIds: [],
        updatedRouteIds: [],
        skipped: [],
        routes: [],
      },
    "providers/defaults.get": () =>
      opts.onDefaultsGet?.() ?? {
        defaults: {
          key: "default",
          defaultRoute: "qwen-dashscope",
          defaultModel: "qwen-max",
          maxTokens: 2048,
          temperature: 0.7,
          stop: ["END"],
        },
      },
    "providers/defaults.set": (args) => ({
      defaults: { key: "default", ...rec(args["request"]) },
      restartRequired: true,
    }),
    "providers/auxiliary.get": () =>
      opts.onAuxGet?.() ?? {
        slots: {
          "session-title": { slot: "session-title", mode: "auto", routeId: null, model: null },
          translation: { slot: "translation", mode: "auto", routeId: null, model: null },
          "timeline-report": {
            slot: "timeline-report",
            mode: "primary",
            routeId: null,
            model: null,
          },
          "auto-review": { slot: "auto-review", mode: "auto", routeId: null, model: null },
        },
        slotNames: ["session-title", "translation", "timeline-report", "auto-review"],
      },
    "providers/auxiliary.set": (args) => ({
      slot: rec(args["request"])["slot"],
      record: rec(args["request"]),
      restartRequired: true,
    }),
    "providers/auxiliary.clear": (args) => ({
      slot: rec(args["request"])["slot"],
      cleared: true,
      restartRequired: true,
    }),
    "providers/runtime.get": () => ({ llamaPort: 8143, stored: null }),
    "providers/runtime.set": (args) => ({
      runtime: { key: "llama", ...rec(args["request"]) },
      llamaPort: 9000,
      restartRequired: true,
    }),
    "providers/credentials.describe": (args) => {
      const routeId = String(rec(args["request"])["routeId"] ?? "");
      return (
        creds[routeId] ?? {
          ref: `MYCHAT_MODEL_${routeId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`,
          kind: "model",
          configured: false,
          writable: true,
        }
      );
    },
    "providers/credentials.set": (args) => {
      const request = rec(args["request"]);
      const routeId = String(request["routeId"]);
      const value = String(request["value"]);
      creds[routeId] = {
        ref: `MYCHAT_MODEL_${routeId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`,
        kind: "model",
        configured: true,
        writable: true,
        masked: `••••${value.slice(-4)}`,
      };
      return { ref: creds[routeId]["ref"], kind: "model", configured: true };
    },
    "providers/credentials.unset": (args) => {
      const routeId = String(rec(args["request"])["routeId"]);
      creds[routeId] = { ref: "MYCHAT_MODEL", kind: "model", configured: false, writable: true };
      return { ref: creds[routeId]["ref"], kind: "model", configured: false };
    },
    "providers/testConnection": () =>
      opts.testResult ?? {
        ok: true,
        kind: "pi-ai",
        provider: "qwen-dashscope",
        models: [{ id: "qwen-max" }],
        latencyMs: 42,
      },
    "providers/discoverModels": () => ({ models: [{ id: "qwen-max" }, { id: "qwen-turbo" }] }),
    "runtimes/componentsStatus": () => [
      {
        id: "llama",
        installed: true,
        path: "C:\\res\\llama-server.exe",
        bytes: 2048,
        bundled: true,
      },
      { id: "sdcpp", installed: false, path: null, bytes: 0, bundled: false },
      { id: "whisper", installed: true, path: null, bytes: 0, bundled: false },
      { id: "ocr-data", installed: false, path: null, bytes: 0, bundled: false },
    ],
    "runtimes/llamaStatus": () => ({ running: true, port: 8143, pid: 123, error: null }),
    "runtimes/sdStatus": () => ({ running: false, port: null, pid: null, error: null }),
    "runtimes/componentsStart": (args) => ({
      running: true,
      port: 9000,
      pid: 321,
      error: null,
      echo: rec(args["request"]),
    }),
    "runtimes/componentsStop": () => null,
    "llm/listProviders": () => [{ id: "llm-pi-ai", name: "pi-ai" }],
  };
}

function setup(
  opts: FixtureOptions = {},
  hostOpts?: Parameters<typeof createMockHost>[0]
): { mk: MockKernel; host: MockHost } {
  const rpc = defaultHandlers(opts) as unknown as Record<string, MockKernelHandler>;
  const mk = createMockKernel({ rpc });
  const host = createMockHost(hostOpts);
  return { mk, host };
}

function callsOf(mk: MockKernel, ns: string, method: string): JsonObject[] {
  return mk.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args);
}

describe("ModelsPanel · 5 页签与提供商卡片", () => {
  it("默认提供商页：按类别分组渲染 ns 卡片，凭据只显示掩码（无明文）", async () => {
    const { mk, host } = setup({
      creds: {
        openai: {
          ref: "MYCHAT_MODEL_OPENAI",
          kind: "model",
          configured: true,
          writable: true,
          masked: "••••1234",
        },
      },
    });
    renderPanel(mk.client, host.host);

    expect(await screen.findByTestId("provider-card-preset-openai")).toBeTruthy();
    expect(screen.getByTestId("models-group-official")).toBeTruthy();
    expect(screen.getByTestId("models-group-domestic")).toBeTruthy();
    expect(screen.getByTestId("models-group-aggregator")).toBeTruthy();
    expect(screen.getByTestId("models-group-local")).toBeTruthy();
    // 额外卡片 local-llama 与模板桥信息来自 providers/presets
    expect(screen.getByTestId("provider-card-local-runtime-llama")).toBeTruthy();
    // 掩码预览（后端 describe 返回值），未配置卡片显示未配置
    await waitFor(() => {
      expect(screen.getByTestId("provider-cred-preset-openai").textContent).toContain("••••1234");
    });
    expect(screen.getByTestId("provider-cred-preset-tongyi").textContent).toContain("未配置");
    // 本地路由无需密钥；未验证卡片有标注
    expect(screen.getByTestId("provider-card-preset-ollama").textContent).toContain(
      "本地路由不需要密钥"
    );
    expect(screen.getByTestId("provider-card-preset-wenxin").textContent).toContain("未验证端点");
    // providers ns 的 wire：presets/routes.list/legacy.list 均零参 {}
    expect(callsOf(mk, "providers", "presets")[0]).toEqual({});
    expect(callsOf(mk, "providers", "routes.list")[0]).toEqual({});
    expect(callsOf(mk, "providers", "legacy.list")[0]).toEqual({});
  });

  it("5 个页签依次切换并各自加载数据", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host);
    await screen.findByTestId("models-tab-providers");

    fireEvent.click(screen.getByRole("tab", { name: "模型" }));
    expect(await screen.findByTestId("models-tab-models")).toBeTruthy();
    await waitFor(() => {
      expect(callsOf(mk, "providers", "defaults.get").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("tab", { name: "辅助模型" }));
    expect(await screen.findByTestId("models-tab-auxiliary")).toBeTruthy();
    expect(await screen.findByTestId("models-aux-slot-session-title")).toBeTruthy();
    expect(callsOf(mk, "providers", "auxiliary.get")[0]).toEqual({});

    fireEvent.click(screen.getByRole("tab", { name: "本地运行时" }));
    expect(await screen.findByTestId("models-tab-runtime")).toBeTruthy();
    expect(await screen.findByTestId("models-runtime-llama")).toBeTruthy();
    expect(callsOf(mk, "runtimes", "componentsStatus")[0]).toEqual({});
    expect(callsOf(mk, "llm", "listProviders")[0]).toEqual({});

    fireEvent.click(screen.getByRole("tab", { name: "重试与超时" }));
    expect(await screen.findByTestId("models-tab-retry")).toBeTruthy();
    expect(await screen.findByTestId("models-retry-form")).toBeTruthy();
  });

  it("URL ?tab=models 直接落到模型页", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host, "tab=models");
    expect(await screen.findByTestId("models-tab-models")).toBeTruthy();
  });
});

describe("ModelsPanel · 提供商路由与凭据", () => {
  it("编辑路由并保存：routes.put 顶层键仅 request，request 含 routeId/displayName/models 等", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host);
    fireEvent.click(await screen.findByTestId("provider-open-preset-tongyi"));
    expect(await screen.findByTestId("models-editor")).toBeTruthy();

    const nameInput = screen.getByTestId("models-display-name");
    fireEvent.change(nameInput, { target: { value: "通义 Qwen 2" } });
    fireEvent.click(screen.getByTestId("models-route-save"));

    await waitFor(() => {
      expect(callsOf(mk, "providers", "routes.put").length).toBe(1);
    });
    const args = callsOf(mk, "providers", "routes.put")[0];
    expect(args).toBeDefined();
    expect(Object.keys(args ?? {})).toEqual(["request"]);
    const request = rec(args?.["request"]);
    expect(request["routeId"]).toBe("qwen-dashscope");
    expect(request["presetId"]).toBe("preset-tongyi");
    expect(request["displayName"]).toBe("通义 Qwen 2");
    expect(request["api"]).toBe("openai-completions");
    expect(request["baseURL"]).toBe("https://dashscope.aliyuncs.com/compatible-mode/v1");
    expect(request["models"]).toEqual([{ id: "qwen-max" }, { id: "qwen-plus" }]);
    expect(request["enabled"]).toBe(true);
    expect(request["builtin"]).toBe(false);
    // 保存成功提示（restartRequired:true → 重启提示）
    expect((await screen.findByTestId("models-action-message")).textContent).toContain("已保存");
  });

  it("凭据：保存密钥走 credentials.set {request:{routeId,value}}；回显仅掩码、输入清空、明文不留在 DOM", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host);
    fireEvent.click(await screen.findByTestId("provider-open-preset-tongyi"));
    await screen.findByTestId("models-cred-section");
    expect(screen.getByTestId("models-cred-ref").textContent).toBe("MYCHAT_MODEL_QWEN_DASHSCOPE");
    await waitFor(() => {
      expect(screen.getByTestId("models-cred-status").textContent).toContain("未设置密钥");
    });
    // 未配置时给出 NEED 引导
    expect(screen.getByTestId("models-cred-required").textContent).toContain("缺少密钥");

    const secret = "sk-test-secret-9876";
    fireEvent.change(screen.getByTestId("models-cred-input"), { target: { value: secret } });
    fireEvent.click(screen.getByTestId("models-cred-save"));

    await waitFor(() => {
      expect(callsOf(mk, "providers", "credentials.set").length).toBe(1);
    });
    const args = callsOf(mk, "providers", "credentials.set")[0];
    expect(Object.keys(args ?? {})).toEqual(["request"]);
    expect(args?.["request"]).toEqual({ routeId: "qwen-dashscope", value: secret });
    // 凭据状态只显示掩码；输入框清空；明文不出现在页面
    await waitFor(() => {
      expect(screen.getByTestId("models-cred-status").textContent).toContain("••••9876");
    });
    expect((screen.getByTestId("models-cred-input") as HTMLInputElement).value).toBe("");
    expect(document.body.innerHTML).not.toContain(secret);
    expect(screen.getByTestId("models-cred-message").textContent).toContain("仅显示掩码");
    // 清除密钥 → credentials.unset {request:{routeId}}
    fireEvent.click(screen.getByTestId("models-cred-clear"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "credentials.unset").length).toBe(1);
    });
    expect(callsOf(mk, "providers", "credentials.unset")[0]).toEqual({
      request: { routeId: "qwen-dashscope" },
    });
  });

  it("连接测试失败 MISSING_CREDENTIAL → 分类错误条 + CTA；点击 CTA 给出密钥引导", async () => {
    const { mk, host } = setup({
      testResult: {
        ok: false,
        kind: "pi-ai",
        provider: "qwen-dashscope",
        models: [],
        latencyMs: 7,
        error: { code: "MISSING_CREDENTIAL", message: "no credential configured" },
      },
    });
    renderPanel(mk.client, host.host);
    fireEvent.click(await screen.findByTestId("provider-open-preset-tongyi"));
    await screen.findByTestId("models-editor");
    fireEvent.click(screen.getByTestId("models-route-test"));

    const banner = await screen.findByTestId("models-error");
    expect(banner.getAttribute("data-code")).toBe("MISSING_CREDENTIAL");
    expect(banner.textContent).toContain("MISSING_CREDENTIAL");
    // 已保存路由按 routeId 探活：顶层键 ['request']
    expect(callsOf(mk, "providers", "testConnection")[0]).toEqual({
      request: { routeId: "qwen-dashscope" },
    });
    fireEvent.click(screen.getByTestId("models-error-cta"));
    expect((await screen.findByTestId("models-cred-message")).textContent).toContain("缺少密钥");
  });

  it("连接测试失败 RATE_LIMIT → CTA 为稍后重试并再次调用 testConnection", async () => {
    const { mk, host } = setup({
      testResult: {
        ok: false,
        kind: "pi-ai",
        models: [],
        latencyMs: 3,
        error: { code: "RATE_LIMIT", message: "too many requests" },
      },
    });
    renderPanel(mk.client, host.host);
    const qwenCard = await screen.findByTestId("provider-card-preset-tongyi");
    fireEvent.click(screen.getByTestId("provider-test-preset-tongyi"));
    await waitFor(() => {
      expect(screen.getByTestId("models-error").getAttribute("data-code")).toBe("RATE_LIMIT");
    });
    expect(callsOf(mk, "providers", "testConnection")[0]).toEqual({
      request: { routeId: "qwen-dashscope" },
    });
    fireEvent.click(screen.getByTestId("models-error-cta"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "testConnection").length).toBe(2);
    });
    expect(qwenCard).toBeTruthy();
  });

  it("连接测试成功显示延迟与模型数（providers/testConnection {request:{routeId}}）", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host);
    await screen.findByTestId("provider-card-preset-tongyi");
    fireEvent.click(screen.getByTestId("provider-test-preset-tongyi"));
    await waitFor(() => {
      expect(screen.getByTestId("models-test-qwen-dashscope").textContent).toContain("42 ms");
    });
    expect(screen.getByTestId("models-test-qwen-dashscope").textContent).toContain("1 个模型");
  });

  it("SCHEMA_TOO_NEW：加载失败显示只读横幅并禁用写操作", async () => {
    const { mk, host } = setup();
    mk.failNext("providers", "routes.list", "SCHEMA_TOO_NEW", "schema too new");
    renderPanel(mk.client, host.host);
    const banner = await screen.findByTestId("models-error-readonly");
    expect(banner.textContent).toContain("SCHEMA_TOO_NEW");
    expect((screen.getByTestId("models-new-custom") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("models-import-legacy") as HTMLButtonElement).disabled).toBe(true);
  });

  it("通用加载错误：显示错误条，点击重试后恢复渲染卡片", async () => {
    const { mk, host } = setup();
    mk.failNext("providers", "presets", "providers/storage-unavailable", "storage unavailable");
    renderPanel(mk.client, host.host);
    const banner = await screen.findByTestId("models-error");
    expect(banner.textContent).toContain("storage unavailable");
    fireEvent.click(screen.getByTestId("models-error-retry"));
    expect(await screen.findByTestId("provider-card-preset-openai")).toBeTruthy();
  });

  it("删除路由：二次确认后调 routes.delete {request:{routeId}}", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host);
    fireEvent.click(await screen.findByTestId("provider-open-preset-tongyi"));
    await screen.findByTestId("models-editor");
    fireEvent.click(screen.getByTestId("models-route-delete"));
    expect(screen.getByTestId("models-delete-confirm")).toBeTruthy();
    fireEvent.click(screen.getByTestId("models-route-delete-confirm"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "routes.delete").length).toBe(1);
    });
    expect(callsOf(mk, "providers", "routes.delete")[0]).toEqual({
      request: { routeId: "qwen-dashscope" },
    });
  });

  it("从端点发现模型：discoverModels {request:{routeId}} 并并入模型列表", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host);
    fireEvent.click(await screen.findByTestId("provider-open-preset-tongyi"));
    await screen.findByTestId("models-editor");
    fireEvent.click(screen.getByTestId("models-discover"));
    await waitFor(() => {
      expect(screen.getByTestId("models-discover-message").textContent).toContain("发现 2 个模型");
    });
    expect(callsOf(mk, "providers", "discoverModels")[0]).toEqual({
      request: { routeId: "qwen-dashscope" },
    });
    // 新模型 qwen-turbo 已并入（已有 qwen-max/qwen-plus 不重复）
    expect(screen.getByTestId("models-model-id-2").getAttribute("value")).toBe("qwen-turbo");
  });
});

describe("ModelsPanel · 模型 / 辅助模型 / 本地运行时 / 重试", () => {
  it("模型页：默认主模型显示，修改采样参数保存 → defaults.set {request:{...}}", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host, "tab=models");
    expect(await screen.findByTestId("models-current-default")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("models-current-default").textContent).toBe(
        "qwen-dashscope / qwen-max"
      );
    });
    fireEvent.change(screen.getByTestId("models-default-temperature"), {
      target: { value: "0.3" },
    });
    fireEvent.change(screen.getByTestId("models-default-max-tokens"), {
      target: { value: "1024" },
    });
    fireEvent.click(screen.getByTestId("models-default-save"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "defaults.set").length).toBe(1);
    });
    const args = callsOf(mk, "providers", "defaults.set")[0];
    expect(Object.keys(args ?? {})).toEqual(["request"]);
    expect(args?.["request"]).toEqual({
      defaultRoute: "qwen-dashscope",
      defaultModel: "qwen-max",
      maxTokens: 1024,
      temperature: 0.3,
      stop: ["END"],
    });
    // 我的模型一键设为主模型
    fireEvent.click(screen.getByTestId("models-use-qwen-dashscope-qwen-plus"));
    expect(screen.getByTestId("models-current-default").textContent).toBe(
      "qwen-dashscope / qwen-plus"
    );
  });

  it("辅助模型页：指定路由+模型保存走 auxiliary.set {request}，清除走 auxiliary.clear {request:{slot}}", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host, "tab=auxiliary");
    const slot = await screen.findByTestId("models-aux-slot-translation");
    expect(slot).toBeTruthy();
    const mode = screen.getByTestId("models-aux-mode-translation") as HTMLSelectElement;
    fireEvent.change(mode, { target: { value: "specific" } });
    const routeSelect = await screen.findByTestId("models-aux-route-translation");
    fireEvent.change(routeSelect, { target: { value: "qwen-dashscope" } });
    expect((screen.getByTestId("models-aux-model-translation") as HTMLSelectElement).value).toBe(
      "qwen-max"
    );
    fireEvent.click(screen.getByTestId("models-aux-save-translation"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "auxiliary.set").length).toBe(1);
    });
    const setArgs = callsOf(mk, "providers", "auxiliary.set")[0];
    expect(Object.keys(setArgs ?? {})).toEqual(["request"]);
    expect(setArgs?.["request"]).toEqual({
      slot: "translation",
      mode: "specific",
      routeId: "qwen-dashscope",
      model: "qwen-max",
    });
    fireEvent.click(screen.getByTestId("models-aux-clear-session-title"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "auxiliary.clear").length).toBe(1);
    });
    expect(callsOf(mk, "providers", "auxiliary.clear")[0]).toEqual({
      request: { slot: "session-title" },
    });
  });

  it("本地运行时页：组件状态/端口/内核提供方来自 ns；启动/停止 llama 走 runtimes/componentsStart|Stop", async () => {
    const { mk, host } = setup({}, { openFileResult: "C:\\models\\qwen2.5.gguf" });
    renderPanel(mk.client, host.host, "tab=runtime");
    expect(await screen.findByTestId("models-runtime-llama")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("models-llama-proc").textContent).toContain("运行中（端口 8143）");
    });
    expect(screen.getByTestId("models-runtime-llama-status").textContent).toContain("内置");
    expect(screen.getByTestId("models-kernel-providers").textContent).toContain("pi-ai");
    expect((screen.getByTestId("models-llama-port") as HTMLInputElement).value).toBe("8143");

    // 保存固定端口 → providers/runtime.set {request:{llamaPort}}
    fireEvent.change(screen.getByTestId("models-llama-port"), { target: { value: "9000" } });
    fireEvent.click(screen.getByTestId("models-llama-save-port"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "runtime.set").length).toBe(1);
    });
    expect(callsOf(mk, "providers", "runtime.set")[0]).toEqual({ request: { llamaPort: 9000 } });

    // 未选模型直接启动 → 错误条（不调用 componentsStart）
    fireEvent.click(screen.getByTestId("models-llama-start"));
    expect((await screen.findByTestId("models-error")).textContent).toContain("未选择模型文件");
    expect(callsOf(mk, "runtimes", "componentsStart").length).toBe(0);

    // 选择模型文件后启动 → componentsStart {request:{component,config}}
    fireEvent.click(screen.getByTestId("models-llama-pick"));
    await waitFor(() => {
      expect(screen.getByTestId("models-llama-picked").textContent).toContain("qwen2.5.gguf");
    });
    fireEvent.click(screen.getByTestId("models-llama-start"));
    await waitFor(() => {
      expect(callsOf(mk, "runtimes", "componentsStart").length).toBe(1);
    });
    expect(callsOf(mk, "runtimes", "componentsStart")[0]).toEqual({
      request: {
        component: "llama",
        config: {
          modelPath: "C:\\models\\qwen2.5.gguf",
          ctxSize: 4096,
          nGpuLayers: 0,
          serverPath: "C:\\res\\llama-server.exe",
          port: 9000,
        },
      },
    });

    // 停止 → componentsStop {request:{component}}
    fireEvent.click(screen.getByTestId("models-llama-stop"));
    await waitFor(() => {
      expect(callsOf(mk, "runtimes", "componentsStop").length).toBe(1);
    });
    expect(callsOf(mk, "runtimes", "componentsStop")[0]).toEqual({
      request: { component: "llama" },
    });
    // OCR 语言包走 host.components.ensureOcrData
    fireEvent.click(screen.getByTestId("models-ocr-ensure"));
    await waitFor(() => {
      expect(host.installedComponents.length).toBe(0);
      expect(host.calls.some((c) => c.api === "components" && c.method === "ensureOcrData")).toBe(
        true
      );
    });
  });

  it("重试与超时页：按路由保存 retryPolicy + streamIdleTimeoutMs → routes.put {request}；空表单报错不发请求", async () => {
    const { mk, host } = setup();
    renderPanel(mk.client, host.host, "tab=retry");
    expect(await screen.findByTestId("models-retry-form")).toBeTruthy();
    // 路由按 routeId 排序：默认首条 openai（无重试策略）；切到带策略的 qwen-dashscope
    fireEvent.change(screen.getByTestId("models-retry-route"), {
      target: { value: "qwen-dashscope" },
    });
    await waitFor(() => {
      expect((screen.getByTestId("models-retry-max") as HTMLInputElement).value).toBe("2");
    });
    expect((screen.getByTestId("models-retry-codes") as HTMLInputElement).value).toBe("RATE_LIMIT");
    expect((screen.getByTestId("models-retry-idle") as HTMLInputElement).value).toBe("300000");

    fireEvent.change(screen.getByTestId("models-retry-max"), { target: { value: "4" } });
    fireEvent.change(screen.getByTestId("models-retry-idle"), { target: { value: "60000" } });
    fireEvent.click(screen.getByTestId("models-retry-save"));
    await waitFor(() => {
      expect(callsOf(mk, "providers", "routes.put").length).toBe(1);
    });
    const args = callsOf(mk, "providers", "routes.put")[0];
    expect(Object.keys(args ?? {})).toEqual(["request"]);
    expect(args?.["request"]).toEqual({
      routeId: "qwen-dashscope",
      retryPolicy: {
        maxRetries: 4,
        retryableCodes: ["RATE_LIMIT"],
        initialDelayMs: 500,
        maxDelayMs: 5000,
        jitterRatio: 0.1,
      },
      streamIdleTimeoutMs: 60000,
    });

    // 切到没有重试策略的 openai 路由：空表单保存 → 本地错误，不发 routes.put
    fireEvent.change(screen.getByTestId("models-retry-route"), { target: { value: "openai" } });
    await waitFor(() => {
      expect((screen.getByTestId("models-retry-max") as HTMLInputElement).value).toBe("");
    });
    fireEvent.click(screen.getByTestId("models-retry-save"));
    expect((await screen.findByTestId("models-error")).textContent).toContain("至少填写一项");
    expect(callsOf(mk, "providers", "routes.put").length).toBe(1);
  });
});
