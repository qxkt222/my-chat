// @vitest-environment jsdom
// stores/usePluginRuntimeStore.test.ts — 启用表读写、热开启成功/失败、报告调用、
// 幂等并发、disable、启动加载容错（契约 §3）
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const toastMock = vi.hoisted(() => ({ showToast: vi.fn() }));
const reportsMock = vi.hoisted(() => ({ writeReport: vi.fn() }));
const fsMock = vi.hoisted(() => ({
  getAppDir: vi.fn<() => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<string[]>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  createDir: vi.fn<(path: string) => Promise<void>>(),
}));
const diagMock = vi.hoisted(() => ({ logDiag: vi.fn() }));

vi.mock("@/components/ui/Toast", () => toastMock);
vi.mock("@/lib/reports", () => reportsMock);
vi.mock("@/lib/ipc/fs", () => fsMock);
vi.mock("@/lib/ipc/diag", () => diagMock);

import { usePluginRuntimeStore, PLUGIN_ENABLED_KEY } from "./usePluginRuntimeStore";
import { getPlugin, listPlugins, registerBuiltin, resetRegistry } from "@/plugins/registry";
import { __setUserModuleLoaderForTests, type UserPluginModule } from "@/plugins/user-runtime";
import type { BuiltinPlugin, PluginManifestV2 } from "@/plugins/types";
import { t } from "@/lib/i18n";

const Dummy = () => null;

function manifest(id: string, over: Partial<PluginManifestV2> = {}): PluginManifestV2 {
  return {
    schemaVersion: 2,
    id,
    name: id,
    version: "1.0.0",
    category: "work",
    scope: { level: "top", top: "work" },
    ...over,
  };
}

function deferred() {
  let resolve: () => void = () => {};
  let reject: (err: unknown) => void = () => {};
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetStore(): void {
  usePluginRuntimeStore.setState({
    enabled: {},
    status: {},
    errors: {},
    pendingRestart: {},
    initialized: false,
  });
  localStorage.clear();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRegistry();
  resetStore();
  reportsMock.writeReport.mockResolvedValue(undefined);
  fsMock.getAppDir.mockReset();
  fsMock.listDir.mockReset();
  fsMock.readFile.mockReset();
  fsMock.createDir.mockReset();
  // 缺省：插件目录不可用（scan 返回错误但不阻断启动）
  fsMock.getAppDir.mockResolvedValue("C:/app");
  fsMock.listDir.mockRejectedValue(new Error("目录不存在"));
  fsMock.createDir.mockRejectedValue(new Error("目录不存在"));
  __setUserModuleLoaderForTests(null);
});

afterEach(() => {
  __setUserModuleLoaderForTests(null);
});

describe("启用表读写", () => {
  it("缺省启用（内置默认 true）；disable 写入 localStorage，enable 写回 true", async () => {
    const loadPanel = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({ manifest: manifest("chat", { panel: { id: "chat" } }), loadPanel });

    expect(usePluginRuntimeStore.getState().isEnabled("chat")).toBe(true);
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("idle");

    usePluginRuntimeStore.getState().disable("chat");
    expect(usePluginRuntimeStore.getState().isEnabled("chat")).toBe(false);
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("idle");
    expect(JSON.parse(localStorage.getItem(PLUGIN_ENABLED_KEY) ?? "{}")).toEqual({ chat: false });

    await usePluginRuntimeStore.getState().enable("chat");
    expect(usePluginRuntimeStore.getState().isEnabled("chat")).toBe(true);
    expect(JSON.parse(localStorage.getItem(PLUGIN_ENABLED_KEY) ?? "{}")).toEqual({ chat: true });
  });

  it("初始启用表从 localStorage 读取（非法值忽略）", async () => {
    localStorage.setItem(
      PLUGIN_ENABLED_KEY,
      JSON.stringify({ chat: false, memory: true, bad: "x" })
    );
    vi.resetModules();
    const fresh = await import("./usePluginRuntimeStore");
    const state = fresh.usePluginRuntimeStore.getState();
    expect(state.isEnabled("chat")).toBe(false);
    expect(state.isEnabled("memory")).toBe(true);
    expect(state.isEnabled("draw")).toBe(true); // 缺省启用
    expect(state.enabled["bad"]).toBeUndefined();
  });
});

describe("enable 热开启", () => {
  it("成功：loading → active，调 loadPanel 与 loadSettingsPage，无 toast/报告", async () => {
    const loadPanel = vi.fn(async () => ({ default: Dummy }));
    const loadSettingsPage = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({
      manifest: manifest("chat", { panel: { id: "chat" }, settingsPage: { id: "chat-s" } }),
      loadPanel,
      loadSettingsPage,
    });

    await usePluginRuntimeStore.getState().enable("chat");

    expect(loadPanel).toHaveBeenCalledTimes(1);
    expect(loadSettingsPage).toHaveBeenCalledTimes(1);
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("active");
    expect(usePluginRuntimeStore.getState().pendingRestart["chat"]).toBeUndefined();
    expect(usePluginRuntimeStore.getState().errors["chat"]).toBeUndefined();
    expect(toastMock.showToast).not.toHaveBeenCalled();
    expect(reportsMock.writeReport).not.toHaveBeenCalled();
  });

  it("无 loader 的插件（纯命令/工具）直接 active", async () => {
    registerBuiltin({ manifest: manifest("bare") });
    await usePluginRuntimeStore.getState().enable("bare");
    expect(usePluginRuntimeStore.getState().getStatus("bare")).toBe("active");
  });

  it("失败：pending-restart + pendingRestart + errors + toast + plugin-hot-start 报告", async () => {
    const boom = new Error("chunk load failed");
    registerBuiltin({
      manifest: manifest("chat", { panel: { id: "chat" } }),
      loadPanel: vi.fn(async () => {
        throw boom;
      }),
    });

    await usePluginRuntimeStore.getState().enable("chat");

    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("chat")).toBe("pending-restart");
    expect(state.pendingRestart["chat"]).toBe(true);
    expect(state.errors["chat"]).toBe("chunk load failed");
    expect(state.isEnabled("chat")).toBe(true);
    expect(toastMock.showToast).toHaveBeenCalledWith("error", t("plugin.hotStartFailed"));
    expect(t("plugin.hotStartFailed")).toBe("开启失败");
    expect(reportsMock.writeReport).toHaveBeenCalledTimes(1);
    expect(reportsMock.writeReport).toHaveBeenCalledWith("plugin-hot-start", "chat", {
      phase: "hot",
      stage: "import",
      message: "chunk load failed",
      stack: expect.any(String) as unknown,
    });
  });

  it("activate 阶段抛错记 stage=activate；loadPanel 抛错仍记 stage=import", async () => {
    registerBuiltin({
      manifest: manifest("act-bad"),
      activate: async () => {
        throw new Error("activate hook boom");
      },
    });
    await usePluginRuntimeStore.getState().enable("act-bad");
    expect(reportsMock.writeReport).toHaveBeenCalledWith("plugin-hot-start", "act-bad", {
      phase: "hot",
      stage: "activate",
      message: "activate hook boom",
      stack: expect.any(String) as unknown,
    });

    reportsMock.writeReport.mockClear();
    registerBuiltin({
      manifest: manifest("panel-bad"),
      activate: async () => undefined,
      loadPanel: async () => {
        throw new Error("panel boom");
      },
    });
    await usePluginRuntimeStore.getState().enable("panel-bad");
    expect(reportsMock.writeReport).toHaveBeenCalledWith("plugin-hot-start", "panel-bad", {
      phase: "hot",
      stage: "import",
      message: "panel boom",
      stack: expect.any(String) as unknown,
    });
  });

  it("非 Error 抛出也处理（message 为字符串，无 stack 键）", async () => {
    registerBuiltin({
      manifest: manifest("draw"),
      loadPanel: vi.fn(async () => {
        throw "plain failure";
      }),
    });

    await usePluginRuntimeStore.getState().enable("draw");

    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("draw")).toBe("pending-restart");
    expect(state.errors["draw"]).toBe("plain failure");
    const payload = reportsMock.writeReport.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(payload["message"]).toBe("plain failure");
    expect("stack" in payload).toBe(false);
  });

  it("未注册插件：pending-restart + validate 阶段报告", async () => {
    await usePluginRuntimeStore.getState().enable("ghost");
    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("ghost")).toBe("pending-restart");
    expect(state.errors["ghost"]).toContain("ghost");
    expect(reportsMock.writeReport).toHaveBeenCalledWith(
      "plugin-hot-start",
      "ghost",
      expect.objectContaining({ phase: "hot", stage: "validate" }) as unknown
    );
    expect(toastMock.showToast).toHaveBeenCalledTimes(1);
  });

  it("报告写入失败不影响失败状态流转", async () => {
    reportsMock.writeReport.mockRejectedValueOnce(new Error("report down"));
    registerBuiltin({
      manifest: manifest("chat"),
      loadPanel: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    await expect(usePluginRuntimeStore.getState().enable("chat")).resolves.toBeUndefined();
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("pending-restart");
  });

  it("失败后再 enable 成功会清掉 pendingRestart / errors", async () => {
    let shouldFail = true;
    const loadPanel = vi.fn(async () => {
      if (shouldFail) throw new Error("first");
      return { default: Dummy };
    });
    registerBuiltin({ manifest: manifest("chat"), loadPanel });

    await usePluginRuntimeStore.getState().enable("chat");
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("pending-restart");

    shouldFail = false;
    await usePluginRuntimeStore.getState().enable("chat");
    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("chat")).toBe("active");
    expect(state.pendingRestart["chat"]).toBeUndefined();
    expect(state.errors["chat"]).toBeUndefined();
  });
});

describe("enable 幂等与并发", () => {
  it("并发 enable 同一 id 只加载一次且返回同一 Promise", async () => {
    const gate = deferred();
    const loadPanel = vi.fn(async () => {
      await gate.promise;
      return { default: Dummy };
    });
    registerBuiltin({ manifest: manifest("chat"), loadPanel });

    const p1 = usePluginRuntimeStore.getState().enable("chat");
    const p2 = usePluginRuntimeStore.getState().enable("chat");
    expect(p1).toBe(p2);
    expect(loadPanel).toHaveBeenCalledTimes(1);
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("loading");

    gate.resolve();
    await p1;
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("active");
    expect(loadPanel).toHaveBeenCalledTimes(1);
  });

  it("已 active 时再次 enable 不重复加载", async () => {
    const loadPanel = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({ manifest: manifest("chat"), loadPanel });
    await usePluginRuntimeStore.getState().enable("chat");
    await usePluginRuntimeStore.getState().enable("chat");
    expect(loadPanel).toHaveBeenCalledTimes(1);
  });

  it("加载期间被 disable：不覆盖为 active", async () => {
    const gate = deferred();
    const loadPanel = vi.fn(async () => {
      await gate.promise;
      return { default: Dummy };
    });
    registerBuiltin({ manifest: manifest("chat"), loadPanel });

    const p = usePluginRuntimeStore.getState().enable("chat");
    usePluginRuntimeStore.getState().disable("chat");
    gate.resolve();
    await p;
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("idle");
    expect(usePluginRuntimeStore.getState().isEnabled("chat")).toBe(false);
  });

  it("加载期间 disable 后再 enable：命中旧 inFlight 也恢复 enabled=true 并最终 active", async () => {
    const gate = deferred();
    const loadPanel = vi.fn(async () => {
      await gate.promise;
      return { default: Dummy };
    });
    registerBuiltin({ manifest: manifest("chat"), loadPanel });

    const p1 = usePluginRuntimeStore.getState().enable("chat");
    usePluginRuntimeStore.getState().disable("chat");
    expect(usePluginRuntimeStore.getState().isEnabled("chat")).toBe(false);
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("idle");

    // 期间残留错误/待重启标记，二次 enable 应清掉且保持 loading
    usePluginRuntimeStore.setState({ errors: { chat: "old" }, pendingRestart: { chat: true } });
    const p2 = usePluginRuntimeStore.getState().enable("chat");
    expect(p2).toBe(p1);
    expect(loadPanel).toHaveBeenCalledTimes(1);
    const mid = usePluginRuntimeStore.getState();
    expect(mid.isEnabled("chat")).toBe(true);
    expect(mid.getStatus("chat")).toBe("loading");
    expect(mid.errors["chat"]).toBeUndefined();
    expect(mid.pendingRestart["chat"]).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(PLUGIN_ENABLED_KEY) ?? "{}")).toEqual({ chat: true });

    gate.resolve();
    await p2;
    const end = usePluginRuntimeStore.getState();
    expect(end.getStatus("chat")).toBe("active");
    expect(end.isEnabled("chat")).toBe(true);
    expect(loadPanel).toHaveBeenCalledTimes(1);
  });
});

describe("disable", () => {
  it("active → idle，落 enabled=false，清 pendingRestart/error", async () => {
    registerBuiltin({
      manifest: manifest("chat"),
      loadPanel: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    await usePluginRuntimeStore.getState().enable("chat");
    expect(usePluginRuntimeStore.getState().pendingRestart["chat"]).toBe(true);

    usePluginRuntimeStore.getState().disable("chat");
    const state = usePluginRuntimeStore.getState();
    expect(state.isEnabled("chat")).toBe(false);
    expect(state.getStatus("chat")).toBe("idle");
    expect(state.pendingRestart["chat"]).toBeUndefined();
    expect(state.errors["chat"]).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(PLUGIN_ENABLED_KEY) ?? "{}")).toEqual({ chat: false });
  });

  it("panel.disableable === false 时 disable 直接返回：不改 enabled/状态/存储", () => {
    registerBuiltin({
      manifest: manifest("settings", { panel: { id: "settings", disableable: false } }),
    });
    usePluginRuntimeStore.setState({ status: { settings: "active" } });

    usePluginRuntimeStore.getState().disable("settings");
    const state = usePluginRuntimeStore.getState();
    expect(state.isEnabled("settings")).toBe(true);
    expect(state.getStatus("settings")).toBe("active");
    expect(state.enabled["settings"]).toBeUndefined();
    expect(localStorage.getItem(PLUGIN_ENABLED_KEY)).toBeNull();
  });
});

describe("markLoadFailed", () => {
  it("冷加载失败：标 failed + pendingRestart + errors，不改 enabled", () => {
    registerBuiltin({ manifest: manifest("chat") });
    usePluginRuntimeStore.getState().markLoadFailed("chat", {
      stage: "import",
      message: "chunk boom",
    });
    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("chat")).toBe("failed");
    expect(state.pendingRestart["chat"]).toBe(true);
    expect(state.errors["chat"]).toBe("chunk boom");
    expect(state.isEnabled("chat")).toBe(true);
  });
});

describe("loadEnabledAtStartup 冷启动加载", () => {
  it("builtin 冷启动不 import 入口（只置 active），loadPanel/loadSettingsPage 一律不调用", async () => {
    const explicitLoader = vi.fn(async () => ({ default: Dummy }));
    const explicitSettings = vi.fn(async () => ({ default: Dummy }));
    const defaultLoader = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({
      manifest: manifest("chat", { panel: { id: "chat" } }),
      loadPanel: explicitLoader,
      loadSettingsPage: explicitSettings,
      source: "builtin",
    });
    // 缺省 source = "builtin"
    registerBuiltin({
      manifest: manifest("draw", { panel: { id: "draw" } }),
      loadPanel: defaultLoader,
    });

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    const state = usePluginRuntimeStore.getState();
    expect(state.initialized).toBe(true);
    expect(state.getStatus("chat")).toBe("active");
    expect(state.getStatus("draw")).toBe("active");
    expect(explicitLoader).not.toHaveBeenCalled();
    expect(explicitSettings).not.toHaveBeenCalled();
    expect(defaultLoader).not.toHaveBeenCalled();
    expect(reportsMock.writeReport).not.toHaveBeenCalled();
    expect(toastMock.showToast).not.toHaveBeenCalled();
  });

  it("builtin 停用的保持 idle、不置 active", async () => {
    const loadPanel = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({ manifest: manifest("draw"), loadPanel, source: "builtin" });
    usePluginRuntimeStore.setState({ enabled: { draw: false } });

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    expect(usePluginRuntimeStore.getState().getStatus("draw")).toBe("idle");
    expect(loadPanel).not.toHaveBeenCalled();
  });

  it("user 插件冷启动成功：loading → active，调用 loadPanel 与 loadSettingsPage", async () => {
    const loadPanel = vi.fn(async () => ({ default: Dummy }));
    const loadSettingsPage = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({
      manifest: manifest("user-ok", {
        panel: { id: "user-ok" },
        settingsPage: { id: "user-ok-settings" },
      }),
      loadPanel,
      loadSettingsPage,
      source: "user",
    });

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("user-ok")).toBe("active");
    expect(loadPanel).toHaveBeenCalledTimes(1);
    expect(loadSettingsPage).toHaveBeenCalledTimes(1);
    expect(reportsMock.writeReport).not.toHaveBeenCalled();
    expect(toastMock.showToast).not.toHaveBeenCalled();
  });

  it("加载已启用插件；单插件失败写 plugin-load-error 不影响其它；停用的跳过", async () => {
    const okLoader = vi.fn(async () => ({ default: Dummy }));
    const failLoader = vi.fn(async () => {
      throw new Error("cold fail");
    });
    const skippedLoader = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({ manifest: manifest("ok"), loadPanel: okLoader, source: "user" });
    registerBuiltin({ manifest: manifest("bad"), loadPanel: failLoader, source: "user" });
    registerBuiltin({ manifest: manifest("off"), loadPanel: skippedLoader, source: "user" });
    // 先把 off 置为停用（模拟上次会话关闭）
    usePluginRuntimeStore.setState({ enabled: { off: false } });

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    const state = usePluginRuntimeStore.getState();
    expect(state.initialized).toBe(true);
    expect(state.getStatus("ok")).toBe("active");
    expect(state.getStatus("bad")).toBe("failed");
    expect(state.pendingRestart["bad"]).toBe(true);
    expect(state.errors["bad"]).toBe("cold fail");
    expect(state.getStatus("off")).toBe("idle");
    expect(okLoader).toHaveBeenCalledTimes(1);
    expect(failLoader).toHaveBeenCalledTimes(1);
    expect(skippedLoader).not.toHaveBeenCalled();
    expect(toastMock.showToast).not.toHaveBeenCalled();
    expect(reportsMock.writeReport).toHaveBeenCalledTimes(1);
    expect(reportsMock.writeReport).toHaveBeenCalledWith("plugin-load-error", "bad", {
      phase: "cold",
      stage: "import",
      message: "cold fail",
      stack: expect.any(String) as unknown,
    });
  });

  it("并发重复调用（StrictMode）只加载一次", async () => {
    const gate = deferred();
    const loadPanel = vi.fn(async () => {
      await gate.promise;
      return { default: Dummy };
    });
    registerBuiltin({ manifest: manifest("chat"), loadPanel, source: "user" });

    const p1 = usePluginRuntimeStore.getState().loadEnabledAtStartup();
    const p2 = usePluginRuntimeStore.getState().loadEnabledAtStartup();
    expect(p1).toBe(p2);
    // 启动先异步扫描用户插件（无可用目录），到达 user 插件加载后才会调 loadPanel
    await vi.waitFor(() => expect(loadPanel).toHaveBeenCalledTimes(1));

    gate.resolve();
    await p1;
    expect(usePluginRuntimeStore.getState().getStatus("chat")).toBe("active");

    // 完成后再次调用：已 active 的不会重复加载
    await usePluginRuntimeStore.getState().loadEnabledAtStartup();
    expect(loadPanel).toHaveBeenCalledTimes(1);
    expect(usePluginRuntimeStore.getState().initialized).toBe(true);
  });

  it("报告写入失败不阻断启动流程，后续插件仍加载", async () => {
    reportsMock.writeReport.mockRejectedValueOnce(new Error("report down"));
    registerBuiltin({
      manifest: manifest("a-bad"),
      loadPanel: vi.fn(async () => {
        throw new Error("a fail");
      }),
      source: "user",
    });
    const okLoader = vi.fn(async () => ({ default: Dummy }));
    registerBuiltin({ manifest: manifest("b-ok"), loadPanel: okLoader, source: "user" });

    await expect(usePluginRuntimeStore.getState().loadEnabledAtStartup()).resolves.toBeUndefined();
    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("a-bad")).toBe("failed");
    expect(state.getStatus("b-ok")).toBe("active");
    expect(state.initialized).toBe(true);
  });

  it("无 loader 的已启用插件直接 active", async () => {
    registerBuiltin({ manifest: manifest("bare") });
    await usePluginRuntimeStore.getState().loadEnabledAtStartup();
    expect(usePluginRuntimeStore.getState().getStatus("bare")).toBe("active");
  });
});

describe("user 插件扫描与冷启动", () => {
  const APP_DIR = "C:/app";
  const PLUGINS_DIR = "C:/app/plugins";

  function manifestJson(id: string, over: Record<string, unknown> = {}): string {
    return JSON.stringify({
      schemaVersion: 2,
      id,
      name: id,
      version: "1.0.0",
      category: "work",
      scope: { level: "top", top: "work" },
      ...over,
    });
  }

  function installTree(tree: Record<string, Record<string, string>>): void {
    fsMock.getAppDir.mockResolvedValue(APP_DIR);
    fsMock.createDir.mockResolvedValue(undefined);
    fsMock.listDir.mockImplementation(async (path) => {
      if (path === PLUGINS_DIR) return Object.keys(tree);
      throw new Error(`目录不存在：${path}`);
    });
    fsMock.readFile.mockImplementation(async (path) => {
      const prefix = `${PLUGINS_DIR}/`;
      if (!path.startsWith(prefix)) throw new Error(`文件不存在：${path}`);
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash <= 0) throw new Error(`文件不存在：${path}`);
      const content = tree[rest.slice(0, slash)]?.[rest.slice(slash + 1)];
      if (content === undefined) throw new Error(`文件不存在：${path}`);
      return content;
    });
  }

  it("启动扫描注册 user 插件：默认停用（enabled=false 并持久化）、不 import、不写报告", async () => {
    installTree({
      "scan-u1": {
        "manifest.json": manifestJson("scan-u1", { panel: { id: "scan-u1" } }),
        "index.js": "export default 1;",
      },
    });
    const loader = vi.fn(async (): Promise<UserPluginModule> => ({}));
    __setUserModuleLoaderForTests(loader);

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    const plugin = getPlugin("scan-u1");
    expect(plugin).toBeDefined();
    expect(plugin?.source).toBe("user");
    expect(loader).not.toHaveBeenCalled();
    const state = usePluginRuntimeStore.getState();
    expect(state.enabled["scan-u1"]).toBe(false);
    expect(state.isEnabled("scan-u1")).toBe(false);
    expect(state.status["scan-u1"]).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(PLUGIN_ENABLED_KEY) ?? "{}")).toEqual({
      "scan-u1": false,
    });
    expect(reportsMock.writeReport).not.toHaveBeenCalled();
    expect(state.initialized).toBe(true);
  });

  it("已启用的 user 插件冷启动：走 activate（填充 loader/activate(ctx)）并 active", async () => {
    installTree({
      "scan-on": {
        "manifest.json": manifestJson("scan-on", { panel: { id: "scan-on" } }),
        "index.js": "export default 1;",
      },
    });
    usePluginRuntimeStore.setState({ enabled: { "scan-on": true } });
    const PanelComp = () => null;
    const activate = vi.fn();
    const loader = vi.fn(async (): Promise<UserPluginModule> => ({
      loadPanel: () => PanelComp,
      activate,
    }));
    __setUserModuleLoaderForTests(loader);

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    const plugin = getPlugin("scan-on") as BuiltinPlugin;
    expect(loader).toHaveBeenCalledWith(`${PLUGINS_DIR}/scan-on/index.js`);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(plugin.loadPanel).toBeTypeOf("function");
    await expect(plugin.loadPanel?.()).resolves.toEqual({ default: PanelComp });
    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("scan-on")).toBe("active");
    expect(state.enabled["scan-on"]).toBe(true);
    expect(reportsMock.writeReport).not.toHaveBeenCalled();
  });

  it("已启用的 user 插件 activate 失败：写 plugin-load-error 报告、标 failed、不阻断其它", async () => {
    installTree({
      "scan-bad": {
        "manifest.json": manifestJson("scan-bad"),
        "index.js": "export default 1;",
      },
      "scan-good": {
        "manifest.json": manifestJson("scan-good"),
        "index.js": "export default 1;",
      },
    });
    usePluginRuntimeStore.setState({ enabled: { "scan-bad": true, "scan-good": true } });
    __setUserModuleLoaderForTests(async (entryPath) => {
      if (entryPath.includes("scan-bad")) throw new Error("activate boom");
      return { activate: vi.fn() };
    });

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("scan-bad")).toBe("failed");
    expect(state.errors["scan-bad"]).toBe("activate boom");
    expect(state.pendingRestart["scan-bad"]).toBe(true);
    expect(state.getStatus("scan-good")).toBe("active");
    expect(reportsMock.writeReport).toHaveBeenCalledWith("plugin-load-error", "scan-bad", {
      phase: "cold",
      stage: "activate",
      message: "activate boom",
      stack: expect.any(String) as unknown,
    });
    expect(toastMock.showToast).not.toHaveBeenCalled();
  });

  it("scan.errors 不阻断启动：坏插件写 logDiag，内置照常 active", async () => {
    installTree({
      broken: { "manifest.json": "{oops", "index.js": "x" },
    });
    registerBuiltin({ manifest: manifest("chat", { panel: { id: "chat" } }), source: "builtin" });

    await usePluginRuntimeStore.getState().loadEnabledAtStartup();

    const state = usePluginRuntimeStore.getState();
    expect(state.initialized).toBe(true);
    expect(state.getStatus("chat")).toBe("active");
    expect(diagMock.logDiag).toHaveBeenCalledWith(
      expect.stringContaining("user plugin scan: broken: manifest.json 解析失败")
    );
  });

  it("rescanUserPlugins：反注册旧 user、注册新的并默认停用，清理旧状态，保留内置", async () => {
    registerBuiltin({ manifest: manifest("bi", { panel: { id: "bi" } }), source: "builtin" });
    installTree({
      "old-u": { "manifest.json": manifestJson("old-u"), "index.js": "x" },
    });
    await usePluginRuntimeStore.getState().loadEnabledAtStartup();
    expect(getPlugin("old-u")).toBeDefined();

    usePluginRuntimeStore.setState({
      status: { "old-u": "failed" },
      errors: { "old-u": "old error" },
      pendingRestart: { "old-u": true },
    });
    const subscriber = vi.fn();
    const unsubscribe = usePluginRuntimeStore.subscribe(subscriber);
    installTree({
      "new-u": { "manifest.json": manifestJson("new-u"), "index.js": "x" },
      broken: { "manifest.json": "{oops", "index.js": "x" },
    });

    const res = await usePluginRuntimeStore.getState().rescanUserPlugins();
    unsubscribe();

    expect(res.count).toBe(1);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toContain("broken: ");
    expect(getPlugin("old-u")).toBeUndefined();
    expect(getPlugin("new-u")?.source).toBe("user");
    expect(getPlugin("bi")).toBeDefined();
    expect(
      listPlugins()
        .map((p) => p.manifest.id)
        .sort()
    ).toEqual(["bi", "new-u"]);

    const state = usePluginRuntimeStore.getState();
    expect(state.enabled["new-u"]).toBe(false);
    expect(JSON.parse(localStorage.getItem(PLUGIN_ENABLED_KEY) ?? "{}")).toEqual({
      "old-u": false,
      "new-u": false,
    });
    expect(state.status["old-u"]).toBeUndefined();
    expect(state.errors["old-u"]).toBeUndefined();
    expect(state.pendingRestart["old-u"]).toBeUndefined();
    expect(subscriber).toHaveBeenCalled();
  });

  it("rescanUserPlugins 保留已有的 enabled 选择（不覆盖 true）", async () => {
    installTree({
      "keep-on": { "manifest.json": manifestJson("keep-on"), "index.js": "x" },
    });
    __setUserModuleLoaderForTests(async () => ({}));
    usePluginRuntimeStore.setState({ enabled: { "keep-on": true } });

    const res = await usePluginRuntimeStore.getState().rescanUserPlugins();

    expect(res).toEqual({ count: 1, errors: [] });
    expect(usePluginRuntimeStore.getState().enabled["keep-on"]).toBe(true);
  });

  it("rescanUserPlugins：已启用 user 插件重新激活，status 回 active 且 loadPanel 可用", async () => {
    installTree({
      "scan-on": {
        "manifest.json": manifestJson("scan-on", { panel: { id: "scan-on" } }),
        "index.js": "x",
      },
    });
    usePluginRuntimeStore.setState({ enabled: { "scan-on": true } });
    const PanelComp = () => null;
    const activate = vi.fn();
    const loader = vi.fn(async (): Promise<UserPluginModule> => ({
      loadPanel: () => PanelComp,
      activate,
    }));
    __setUserModuleLoaderForTests(loader);

    await usePluginRuntimeStore.getState().rescanUserPlugins();

    const plugin = getPlugin("scan-on") as BuiltinPlugin;
    expect(loader).toHaveBeenCalledWith(`${PLUGINS_DIR}/scan-on/index.js`);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(plugin.loadPanel).toBeTypeOf("function");
    await expect(plugin.loadPanel?.()).resolves.toEqual({ default: PanelComp });
    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("scan-on")).toBe("active");
    expect(state.enabled["scan-on"]).toBe(true);
    expect(reportsMock.writeReport).not.toHaveBeenCalled();
  });

  it("rescanUserPlugins：已启用 user 插件激活失败 → failed + 报告（phase cold / stage activate）", async () => {
    installTree({
      "scan-bad": { "manifest.json": manifestJson("scan-bad"), "index.js": "x" },
    });
    usePluginRuntimeStore.setState({ enabled: { "scan-bad": true } });
    __setUserModuleLoaderForTests(async () => {
      throw new Error("rescan boom");
    });

    await usePluginRuntimeStore.getState().rescanUserPlugins();

    const state = usePluginRuntimeStore.getState();
    expect(state.getStatus("scan-bad")).toBe("failed");
    expect(state.pendingRestart["scan-bad"]).toBe(true);
    expect(state.errors["scan-bad"]).toBe("rescan boom");
    expect(reportsMock.writeReport).toHaveBeenCalledWith("plugin-load-error", "scan-bad", {
      phase: "cold",
      stage: "activate",
      message: "rescan boom",
      stack: expect.any(String) as unknown,
    });
  });

  it("rescanUserPlugins：停用的 user 插件保持停用 idle，不调用 loader", async () => {
    installTree({
      "scan-off": { "manifest.json": manifestJson("scan-off"), "index.js": "x" },
    });
    usePluginRuntimeStore.setState({ enabled: { "scan-off": false } });
    const loader = vi.fn(async (): Promise<UserPluginModule> => ({}));
    __setUserModuleLoaderForTests(loader);

    await usePluginRuntimeStore.getState().rescanUserPlugins();

    expect(loader).not.toHaveBeenCalled();
    const state = usePluginRuntimeStore.getState();
    expect(state.enabled["scan-off"]).toBe(false);
    expect(state.getStatus("scan-off")).toBe("idle");
    expect(getPlugin("scan-off")?.source).toBe("user");
  });

  it("rescanUserPlugins：内置插件状态不受影响", async () => {
    registerBuiltin({ manifest: manifest("bi", { panel: { id: "bi" } }), source: "builtin" });
    usePluginRuntimeStore.setState({ status: { bi: "active" } });
    installTree({});
    const loader = vi.fn(async (): Promise<UserPluginModule> => ({}));
    __setUserModuleLoaderForTests(loader);

    await usePluginRuntimeStore.getState().rescanUserPlugins();

    expect(usePluginRuntimeStore.getState().getStatus("bi")).toBe("active");
    expect(loader).not.toHaveBeenCalled();
  });
});
