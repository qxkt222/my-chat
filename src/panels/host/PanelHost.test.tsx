// @vitest-environment jsdom
// src/panels/host/PanelHost.test.tsx — 面板宿主契约：懒加载占位渲染 / 状态机 / ErrorBoundary / 能力收窄（权限收窄）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createHostApi } from "@/host";
import { narrowHostApi } from "@/host/narrow";
import type { PanelHostApi } from "@/host/types";
import { t, resetLocaleForTests } from "@/lib/i18n";
import type { JsonObject, KernelClient } from "@/kernel/types";
import { createPanelRegistry, registerBuiltinPanels } from "../registry";
import type { PanelDefV3, PanelModule, PanelProps, PanelRegistry } from "../types";
import { PanelPlaceholder } from "./PanelPlaceholder";
import { PanelHost, clearPanelLazyCacheForTests } from "./PanelHost";

function createMockKernel(): KernelClient & { rpcMock: ReturnType<typeof vi.fn> } {
  const rpcMock = vi.fn(async (ns: string, method: string) => ({ ns, method }));
  return {
    rpcMock,
    rpc: rpcMock as unknown as KernelClient["rpc"],
    stream: () =>
      (async function* () {
        yield { ok: true };
      })(),
    events: () =>
      (async function* () {
        yield { kind: "ready", clientId: "c", host: { home: "" }, generation: 1 };
      })(),
    status: () => ({
      state: "ready",
      version: "0.6.0",
      dshVersion: "0.4.0-rc.2",
      latencyMs: 2,
      generation: 1,
    }),
    subscribeStatus: () => () => undefined,
  };
}

function createMockHost(): { host: PanelHostApi; invokeMock: ReturnType<typeof vi.fn> } {
  const invokeMock = vi.fn(async (cmd: string) => {
    if (cmd === "get_app_dir") return "C:\\Users\\u\\AppData\\Roaming\\com.my-chat";
    if (cmd === "pick_file") return "C:\\picked.txt";
    return null;
  });
  const full = createHostApi({ invoke: invokeMock });
  return { host: narrowHostApi(full, "builtin"), invokeMock };
}

const i18n = {
  t: (key: string, vars?: Record<string, string | number>) => t(key, vars),
  locale: "zh-CN" as const,
};

function def(patch: Partial<PanelDefV3> & { id: string }): PanelDefV3 {
  return {
    schemaVersion: 3,
    name: patch.id,
    version: "0.6.0",
    space: "work",
    scope: { level: "top", top: "work" },
    group: "tools",
    ...patch,
  };
}

/** 记录收到的 PanelProps 的面板组件。 */
function probeModule(sink: { props?: PanelProps }, extra?: Partial<PanelModule>): PanelModule {
  function Probe(props: PanelProps) {
    sink.props = props;
    return <div data-testid="probe-panel">{props.panelId}</div>;
  }
  return { default: Probe, ...extra };
}

let registry: PanelRegistry;
let kernel: ReturnType<typeof createMockKernel>;
let hostFixture: ReturnType<typeof createMockHost>;

beforeEach(() => {
  clearPanelLazyCacheForTests();
  resetLocaleForTests();
  registry = createPanelRegistry();
  registerBuiltinPanels(registry);
  kernel = createMockKernel();
  hostFixture = createMockHost();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PanelHost 基础渲染（内置面板 + 占位模块）", () => {
  it("懒加载内置面板（notes）：渲染真实面板与标题；状态机 idle → loading → active", async () => {
    const navigate = vi.fn();
    render(
      <PanelHost
        panelId="notes"
        params={new URLSearchParams("id=n1")}
        navigate={navigate}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    // W9-A 已将 notes 占位替换为真实面板（懒加载含 CodeMirror 等重依赖，并发负载下放宽等待）。
    expect(await screen.findByTestId("panel-notes", undefined, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "笔记" })).toBeTruthy();
    await waitFor(() => {
      expect(registry.get("notes")?.status).toBe("active");
    });
  });

  it("占位面板模块（PanelPlaceholder）：显示占位内容、路由与参数；状态机 idle → loading → active", async () => {
    const dispose = registry.register(def({ id: "ph", name: "占位面板", source: "builtin" }), {
      default: PanelPlaceholder,
    });
    registry.setStatus("ph", "idle");
    render(
      <PanelHost
        panelId="ph"
        params={new URLSearchParams("id=n1")}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(await screen.findByTestId("panel-ph")).toBeTruthy();
    expect(screen.getByTestId("panel-placeholder-route").textContent).toBe("#/ph?id=n1");
    expect(screen.getByTestId("panel-placeholder-params").textContent).toBe("id=n1");
    await waitFor(() => {
      expect(registry.get("ph")?.status).toBe("active");
    });
    dispose();
  });

  it("未注册面板 → 不可用占位", () => {
    render(
      <PanelHost
        panelId="ghost"
        params={new URLSearchParams()}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(screen.getByTestId("panel-unavailable").textContent).toBe("面板暂不可用");
  });

  it("disabled 面板 → 不可用占位（已停用文案）", () => {
    registry.setStatus("notes", "disabled");
    render(
      <PanelHost
        panelId="notes"
        params={new URLSearchParams()}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(screen.getByTestId("panel-unavailable").textContent).toBe("此面板已停用");
  });
});

describe("PanelHost 权限收窄（容器与 PanelProps 契约）", () => {
  it("内置面板：host/kernel 为全量（builtin）；PanelProps 字段齐全；params 变化派发事件", async () => {
    const sink: { props?: PanelProps } = {};
    const dispose = registry.register(
      def({ id: "plug-builtin", source: "builtin", capabilities: ["builtin"], disableable: true }),
      probeModule(sink)
    );
    registry.setStatus("plug-builtin", "idle");
    const navigate = vi.fn();
    const { rerender } = render(
      <PanelHost
        panelId="plug-builtin"
        params={new URLSearchParams("a=1")}
        navigate={navigate}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(await screen.findByTestId("probe-panel")).toBeTruthy();
    const props = sink.props;
    expect(props?.panelId).toBe("plug-builtin");
    expect(props?.params.get("a")).toBe("1");
    expect(props?.i18n.locale).toBe("zh-CN");
    expect(typeof props?.events.on).toBe("function");
    expect(typeof props?.navigate).toBe("function");
    // 内置：全量 kernel / host
    await props?.kernel.rpc("session", "list", { _request: {} });
    expect(kernel.rpcMock).toHaveBeenCalledWith("session", "list", { _request: {} });
    await expect(props?.host.dialog.openFile()).resolves.toBe("C:\\picked.txt");

    const events: string[] = [];
    props?.events.on("params", (p) => events.push(p.toString()));
    rerender(
      <PanelHost
        panelId="plug-builtin"
        params={new URLSearchParams("a=2")}
        navigate={navigate}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(events).toContain("a=2");
    dispose();
  });

  it("插件面板（capabilities 收窄）：kernel:notes.read 只放行只读方法；未声明 ns 与 host:* 一律拒绝", async () => {
    const sink: { props?: PanelProps } = {};
    const dispose = registry.register(
      def({
        id: "plug-narrow",
        source: "user",
        capabilities: ["kernel:notes.read", "host:dialog", "ui:notify"],
        disableable: true,
      }),
      probeModule(sink)
    );
    registry.setStatus("plug-narrow", "idle");
    render(
      <PanelHost
        panelId="plug-narrow"
        params={new URLSearchParams()}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(await screen.findByTestId("probe-panel")).toBeTruthy();
    const props = sink.props;
    if (props === undefined) throw new Error("props not captured");

    // kernel：notes.list 放行（委派给底层）；notes.delete 被拒（.read 只读收窄）；music.list 被拒（未声明 ns）
    await expect(props.kernel.rpc("notes", "list")).resolves.toEqual({
      ns: "notes",
      method: "list",
    });
    await expect(
      props.kernel.rpc("notes", "delete", { id: "x" } as JsonObject)
    ).rejects.toMatchObject({
      code: "permission/denied",
      name: "KernelAccessDeniedError",
    });
    await expect(props.kernel.rpc("music", "list")).rejects.toMatchObject({
      code: "permission/denied",
    });
    expect(kernel.rpcMock).toHaveBeenCalledTimes(1);

    // host：host:dialog 放行；fs / window / backup / migration 被拒
    await expect(props.host.dialog.openFile()).resolves.toBe("C:\\picked.txt");
    await expect(props.host.fs.readText("x")).rejects.toMatchObject({
      code: "host/denied",
      capability: "host:fs:appdata/<sub>",
    });
    await expect(props.host.window.closeSelf()).rejects.toMatchObject({
      capability: "host:window",
    });
    await expect(props.host.migration.preflight()).rejects.toMatchObject({ capability: "builtin" });
    // 收窄后的 host 不含 secrets
    expect("secrets" in (props.host as unknown as Record<string, unknown>)).toBe(false);

    // 面板拿到的 host/kernel 是收窄包装而不是原始对象
    expect(props.host).not.toBe(hostFixture.host);
    expect(props.kernel).not.toBe(kernel);
    dispose();
  });

  it("host:fs:appdata/<sub> 收窄：相对路径自动落到 v6/files/<sub>", async () => {
    const sink: { props?: PanelProps } = {};
    registry.register(
      def({ id: "plug-fs", source: "user", capabilities: ["host:fs:appdata/games"] }),
      probeModule(sink)
    );
    registry.setStatus("plug-fs", "idle");
    render(
      <PanelHost
        panelId="plug-fs"
        params={new URLSearchParams()}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(await screen.findByTestId("probe-panel")).toBeTruthy();
    await sink.props?.host.fs.readText("saves/a.json");
    expect(hostFixture.invokeMock).toHaveBeenCalledWith("read_file", {
      path: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6\\files\\games\\saves\\a.json",
    });
  });
});

describe("PanelHost 错误边界与降级", () => {
  it("面板渲染抛错 → 错误卡（标题含面板名/错误码/消息）+ registry failed + 上报回调；可停用", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onErrorReport = vi.fn();
    function Crash(): never {
      throw new Error("render boom");
    }
    registry.register(
      def({ id: "crash", name: "崩溃面板", source: "builtin", disableable: true }),
      { default: Crash }
    );
    registry.setStatus("crash", "idle");
    render(
      <PanelHost
        panelId="crash"
        params={new URLSearchParams()}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
        onErrorReport={onErrorReport}
      />
    );
    expect(await screen.findByTestId("panel-error")).toBeTruthy();
    expect(screen.getByText("「崩溃面板」加载失败")).toBeTruthy();
    expect(screen.getByText("错误码：PANEL_RENDER_ERROR")).toBeTruthy();
    expect(screen.getByText("render boom")).toBeTruthy();
    expect(registry.get("crash")?.status).toBe("failed");
    expect(registry.get("crash")?.detail?.code).toBe("PANEL_RENDER_ERROR");
    expect(onErrorReport).toHaveBeenCalledWith(
      "crash",
      expect.objectContaining({ code: "PANEL_RENDER_ERROR" })
    );

    // 停用此面板 → disabled → 不可用占位
    fireEvent.click(screen.getByRole("button", { name: "停用此面板" }));
    await waitFor(() => {
      expect(registry.get("crash")?.status).toBe("disabled");
    });
    expect(screen.getByTestId("panel-unavailable").textContent).toBe("此面板已停用");
    consoleError.mockRestore();
  });

  it("懒加载失败（loader reject）→ 错误卡 code=PANEL_LOAD_FAILED → registry failed", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failingLoader = () => Promise.reject(new Error("chunk missing"));
    registry.register(def({ id: "broken", name: "坏面板", source: "builtin" }), failingLoader);
    registry.setStatus("broken", "idle");
    render(
      <PanelHost
        panelId="broken"
        params={new URLSearchParams()}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(await screen.findByTestId("panel-error")).toBeTruthy();
    expect(screen.getByText("错误码：PANEL_LOAD_FAILED")).toBeTruthy();
    expect(registry.get("broken")?.status).toBe("failed");
    consoleError.mockRestore();
  });

  it("错误卡「回退到工作台」调用 navigate('#/dashboard')；重试按钮重新加载", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let fail = true;
    const loader = () => {
      if (fail) return Promise.reject(new Error("first load fails"));
      return Promise.resolve(probeModule({}));
    };
    registry.register(def({ id: "flaky", name: "抖动面板", source: "builtin" }), loader);
    registry.setStatus("flaky", "idle");
    const navigate = vi.fn();
    render(
      <PanelHost
        panelId="flaky"
        params={new URLSearchParams()}
        navigate={navigate}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(await screen.findByTestId("panel-error")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "回退到工作台" }));
    expect(navigate).toHaveBeenCalledWith("#/dashboard");

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("probe-panel")).toBeTruthy();
    expect(registry.get("flaky")?.status).toBe("active");
    consoleError.mockRestore();
  });

  it("不可停用的面板（disableable=false）错误卡不显示「停用此面板」", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    function Crash(): never {
      throw new Error("nope");
    }
    registry.register(
      def({ id: "locked", name: "锁定面板", source: "builtin", disableable: false }),
      { default: Crash }
    );
    registry.setStatus("locked", "idle");
    render(
      <PanelHost
        panelId="locked"
        params={new URLSearchParams()}
        navigate={vi.fn()}
        registry={registry}
        kernel={kernel}
        host={hostFixture.host}
        i18n={i18n}
      />
    );
    expect(await screen.findByTestId("panel-error")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "停用此面板" })).toBeNull();
    consoleError.mockRestore();
  });
});
