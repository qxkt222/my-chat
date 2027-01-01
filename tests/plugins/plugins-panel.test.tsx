// @vitest-environment jsdom
// tests/plugins/plugins-panel.test.tsx — 插件中心面板（5 tab / 安装权限弹窗三级 / 卸载 wire 断言 / 错误 UI / 市场 / 脚本 / 旧格式 / 开发者）。
// mock：createMockKernel({ handle }) + createMockHost（只读复用 src/test）。

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PanelHostApi } from "@/host/types";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import { createMockHost, type MockHost, type MockHostOptions } from "@/test/mockHost";
import { describePermissionRisks } from "@/plugins/v3/permissions";
import PluginsPanel, { tabFromParams } from "@/panels/plugins/index";
import type { PanelEventBus, PanelI18n, PanelProps } from "@/panels/types";

const FIXTURES = path.resolve(__dirname, "../fixtures/plugins");
const FILES_ROOT = "C:/mock/com.my-chat/v6/files";

afterEach(() => {
  cleanup();
});

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };

function fixtureBytes(rel: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(FIXTURES, rel)));
}

function installedV3(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "com.example.notes-reader",
    format: "v3",
    source: "v3",
    name: "Notes Reader",
    version: "1.0.0",
    description: "只读 notes 的示例插件",
    author: "W8-H fixtures",
    enabled: true,
    permissions: ["kernel:notes.read", "storage:kv"],
    entry: "ui/index.js",
    host: null,
    origin: { type: "file", ref: "/picked/v3-ui-notes.mychat3.zip" },
    sha256: "a".repeat(64),
    installedAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

interface Harness {
  kernel: MockKernel;
  host: MockHost;
  hostOpts: MockHostOptions;
  navigate: ReturnType<typeof vi.fn>;
  rerenderPanel: (params?: string) => void;
}

interface HarnessOptions {
  params?: string;
  installed?: Record<string, unknown>[];
  hostOptions?: MockHostOptions;
  setup?: (kernel: MockKernel) => void;
}

function defaultHandlers(kernel: MockKernel, installed: Record<string, unknown>[]): void {
  kernel.handle("plugins", "listInstalled", () => installed as unknown as never);
  kernel.handle("plugins", "listAudit", () => []);
  kernel.handle("presets", "getSetting", () => ({
    key: "k",
    kind: "missing",
    value: null,
    present: false,
  }));
  kernel.handle("presets", "putSetting", () => ({
    key: "k",
    kind: "plain",
    value: "",
    present: true,
  }));
  kernel.handle("market", "listSources", () => []);
  kernel.handle("market", "browse", () => ({ items: [], sources: [], errors: [], warnings: [] }));
  kernel.handle("scripts", "list", () => ({ scripts: [], total: 0, hooks: [], permissions: [] }));
  kernel.handle("scripts", "templates", () => ({ templates: [] }));
}

function mountPanel(options: HarnessOptions = {}): Harness {
  const installed = options.installed ?? [];
  const kernel = createMockKernel();
  defaultHandlers(kernel, installed);
  options.setup?.(kernel);
  const hostOpts: MockHostOptions = { ...(options.hostOptions ?? {}) };
  const host = createMockHost(hostOpts);
  const navigate = vi.fn();
  const renderWith = (params: string): void => {
    const props: PanelProps = {
      panelId: "plugins",
      params: new URLSearchParams(params),
      navigate,
      host: host.host as PanelHostApi,
      kernel: kernel.client,
      i18n: passthroughI18n,
      events,
    };
    render(<PluginsPanel {...props} />);
  };
  renderWith(options.params ?? "");
  return {
    kernel,
    host,
    hostOpts,
    navigate,
    rerenderPanel: (params = "") => {
      cleanup();
      renderWith(params);
    },
  };
}

describe("插件中心面板：tab 骨架", () => {
  it("5 个 tab 可见、默认「已安装」、可逐一切换", async () => {
    const h = mountPanel();
    expect(screen.getByTestId("panel-plugins")).toBeTruthy();
    const tabs = screen.getAllByRole("tab").map((el) => el.textContent);
    expect(tabs).toHaveLength(5);
    await screen.findByTestId("plugins-installed");
    expect(screen.getByTestId("plugins-installed-empty")).toBeTruthy();
    for (const [label, testId] of [
      ["市场", "plugins-market"],
      ["旧格式", "plugins-legacy"],
      ["脚本", "plugins-scripts"],
      ["开发者", "plugins-developer"],
      ["已安装", "plugins-installed"],
    ] as const) {
      fireEvent.click(screen.getByRole("tab", { name: label }));
      await screen.findByTestId(testId);
    }
    expect(h.kernel.calls.some((c) => c.ns === "plugins" && c.method === "listInstalled")).toBe(
      true
    );
  });

  it("旧深链别名 ?tab=app-plugins → installed；tabFromParams 解析", async () => {
    expect(tabFromParams(new URLSearchParams("tab=app-plugins"))).toBe("installed");
    expect(tabFromParams(new URLSearchParams("tab=market"))).toBe("market");
    expect(tabFromParams(new URLSearchParams("tab=nope"))).toBe("installed");
    expect(tabFromParams(new URLSearchParams(""))).toBe("installed");
    mountPanel({ params: "tab=app-plugins" });
    expect(await screen.findByTestId("plugins-installed")).toBeTruthy();
  });
});

describe("已安装 tab", () => {
  it("渲染 v3 / v2 / legacy 三轨列表", async () => {
    mountPanel({
      installed: [
        installedV3({
          host: {
            present: true,
            enabled: false,
            permissions: ["storage:domain"],
            packageName: "mychat-plugin-host-kv",
            hostVersion: "1.2.0",
            entry: "host/lib/index.js",
            rows: ["host-kv-probe"],
          },
        }),
        {
          id: "com.example.old",
          source: "user-v2",
          format: "v2",
          enabled: false,
          manifest: { name: "Old V2", version: "0.9.0" },
          permissions: [],
        },
      ],
    });
    await screen.findByTestId("plugins-v3-row-com.example.notes-reader");
    expect(screen.getByTestId("plugins-v3-row-com.example.notes-reader").textContent).toContain(
      "Notes Reader"
    );
    expect(screen.getByTestId("plugins-v3-host-com.example.notes-reader")).toBeTruthy();
    expect(screen.getByTestId("plugins-v2-registry-row-com.example.old")).toBeTruthy();
    expect(screen.getByTestId("plugins-legacy-row-builtin-translator")).toBeTruthy();
    expect(screen.getByTestId("plugins-legacy-row-builtin-tts")).toBeTruthy();
  });

  it("W8 验收 P2-1 回归：plugins 目录含 plugin_state.json 等普通文件 → 已安装/旧格式页不出现 v2 扫描错误红条", async () => {
    const h = mountPanel({
      installed: [installedV3()],
      params: "tab=installed",
    });
    // kernel-plugins 状态文件 + 普通临时文件混在 <filesRoot>/plugins/ 根目录
    h.host.setFile(
      `${FILES_ROOT}/plugins/plugin_state.json`,
      JSON.stringify({ version: 1, plugins: {} })
    );
    h.host.setFile(`${FILES_ROOT}/plugins/install.tmp`, "partial");
    h.host.setFile(
      `${FILES_ROOT}/plugins/com.example.notes-reader/plugin.json`,
      '{"schemaVersion":3}'
    );
    cleanup();
    render(
      <PluginsPanel
        panelId="plugins"
        params={new URLSearchParams("")}
        navigate={h.navigate}
        host={h.host.host as PanelHostApi}
        kernel={h.kernel.client}
        i18n={passthroughI18n}
        events={events}
      />
    );
    await screen.findByTestId("plugins-v3-row-com.example.notes-reader");
    await waitFor(() => {
      expect(
        h.host.calls.some(
          (c) => c.api === "fs" && c.method === "list" && String(c.args[0]).endsWith("/plugins")
        )
      ).toBe(true);
    });
    expect(screen.queryByTestId("plugins-v2-scan-errors")).toBeNull();
    expect(screen.getByTestId("plugins-v2-section").textContent ?? "").not.toContain("v2 扫描错误");
    // 旧格式 tab 同样无红条
    fireEvent.click(screen.getByRole("tab", { name: "旧格式" }));
    await screen.findByTestId("plugins-legacy");
    await waitFor(() => {
      expect(screen.queryByTestId("plugins-legacy-v2-errors")).toBeNull();
    });
  });

  it("启用/停用调用 plugins/setEnabled（wire：{id, enabled}），Host 半调用 setHostEnabled", async () => {
    const h = mountPanel({
      installed: [
        installedV3({
          host: {
            present: true,
            enabled: false,
            permissions: ["storage:domain"],
            packageName: "p",
            hostVersion: "1.0.0",
            entry: "host/lib/index.js",
            rows: [],
          },
        }),
      ],
      setup: (kernel) => {
        kernel.handle("plugins", "setEnabled", (args) => ({
          ...installedV3(),
          enabled: args["enabled"] === true,
          format: "v3",
        }));
        kernel.handle("plugins", "setHostEnabled", () => ({
          ...installedV3(),
          restartRequired: true,
        }));
      },
    });
    await screen.findByTestId("plugins-v3-row-com.example.notes-reader");
    const row = screen.getByTestId("plugins-v3-row-com.example.notes-reader");
    const uiSwitch = within(row).getByRole("switch", { name: "启用" });
    expect(uiSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(uiSwitch);
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "setEnabled")).toBe(true);
    });
    expect(h.kernel.calls.find((c) => c.method === "setEnabled")?.args).toEqual({
      id: "com.example.notes-reader",
      enabled: false,
    });
    // Host 半开关
    const hostRow = screen.getByTestId("plugins-v3-host-com.example.notes-reader");
    fireEvent.click(within(hostRow).getByRole("switch", { name: "Host 半" }));
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "setHostEnabled")).toBe(true);
    });
    expect(h.kernel.calls.find((c) => c.method === "setHostEnabled")?.args).toEqual({
      id: "com.example.notes-reader",
      enabled: true,
    });
    const notice = await screen.findByTestId("plugins-installed-notice");
    expect(notice.textContent).toContain("重启后生效");
  });

  it("卸载流程：确认弹窗 → plugins/uninstall 调用断言 {id, options:{purgeData:false, actor:'user'}}", async () => {
    const h = mountPanel({
      installed: [installedV3()],
      setup: (kernel) => {
        kernel.handle("plugins", "uninstall", () => ({
          uninstalled: true,
          id: "com.example.notes-reader",
        }));
      },
    });
    await screen.findByTestId("plugins-v3-row-com.example.notes-reader");
    fireEvent.click(screen.getByTestId("plugins-v3-uninstall-com.example.notes-reader"));
    const message = await screen.findByTestId("plugins-uninstall-message");
    expect(message.textContent).toContain("Notes Reader");
    fireEvent.click(screen.getByTestId("plugins-uninstall-confirm"));
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "uninstall")).toBe(true);
    });
    const call = h.kernel.calls.find((c) => c.method === "uninstall");
    expect(call?.args).toEqual({
      id: "com.example.notes-reader",
      options: { purgeData: false, actor: "user" },
    });
    expect((await screen.findByTestId("plugins-installed-notice")).textContent).toContain("已卸载");
  });

  it("安装 v3 流程：openFile → inspectZip → 三级权限弹窗 → installFromZip（wire 形状逐项断言）", async () => {
    const zip = fixtureBytes("zips/v3-ui-notes.mychat3.zip");
    const inspect = {
      id: "com.example.notes-reader",
      name: "Notes Reader",
      version: "1.0.0",
      author: "W8-H fixtures",
      engines: { mychat: ">=0.6.0 <0.7.0" },
      engineSatisfied: true,
      permissions: ["kernel:notes.read", "storage:kv", "ui:notify"],
      risks: describePermissionRisks({
        permissions: ["kernel:notes.read", "storage:kv", "ui:notify"],
      }),
      ui: { entry: "ui/index.js" },
      host: null,
      sha256: "b".repeat(64),
      sizeBytes: zip.byteLength,
    };
    const h = mountPanel({
      setup: (kernel) => {
        kernel.handle("plugins", "inspectZip", () => inspect);
        kernel.handle("plugins", "installFromZip", () => ({
          id: "com.example.notes-reader",
          format: "v3",
          restartRequired: false,
        }));
      },
    });
    h.hostOpts.openFileResult = "/picked/v3-ui-notes.mychat3.zip";
    h.host.setFile("/picked/v3-ui-notes.mychat3.zip", zip);
    await screen.findByTestId("plugins-installed");
    fireEvent.click(screen.getByTestId("plugins-install-v3"));
    const dialog = await screen.findByTestId("plugins-perm-dialog");
    expect(dialog.textContent).toContain("Notes Reader");
    expect(screen.getByTestId("plugins-perm-tier-low").textContent).toContain("storage:kv");
    expect(screen.getByTestId("plugins-perm-tier-medium").textContent).toContain(
      "kernel:notes.read"
    );
    expect(screen.queryByTestId("plugins-perm-tier-high")).toBeNull();
    expect(screen.getByTestId("plugins-perm-engine").textContent).toContain(">=0.6.0 <0.7.0");
    // inspectZip wire 形状
    expect(h.kernel.calls.find((c) => c.method === "inspectZip")?.args).toEqual({
      input: { zipBase64: expect.any(String) },
    });
    const confirm = screen.getByTestId("plugins-perm-confirm") as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "installFromZip")).toBe(true);
    });
    const call = h.kernel.calls.find((c) => c.method === "installFromZip");
    const input = (call?.args as Record<string, unknown>)["input"] as Record<string, unknown>;
    expect(Object.keys(input).sort()).toEqual([
      "actor",
      "confirmHost",
      "expectedSha256",
      "origin",
      "zipBase64",
    ]);
    expect(input["confirmHost"]).toBe(false);
    expect(input["expectedSha256"]).toBe("b".repeat(64));
    expect(input["origin"]).toEqual({ type: "file", ref: "/picked/v3-ui-notes.mychat3.zip" });
    expect(input["actor"]).toBe("user");
    expect(Buffer.from(String(input["zipBase64"]), "base64").equals(Buffer.from(zip))).toBe(true);
    expect((await screen.findByTestId("plugins-installed-notice")).textContent).toContain(
      "已安装「Notes Reader」1.0.0"
    );
  });

  it("Host 半插件：高风险级 + 必须勾选确认才能安装（confirmHost:true）", async () => {
    const zip = fixtureBytes("zips/v3-host-kv.mychat3.zip");
    const inspect = {
      id: "com.example.host-kv",
      name: "Host KV Probe",
      version: "1.2.0",
      engines: { mychat: ">=0.6.0 <0.7.0" },
      engineSatisfied: true,
      permissions: ["storage:kv"],
      risks: describePermissionRisks({
        permissions: ["storage:kv"],
        host: { permissions: ["storage:domain", "tools:register"] },
      }),
      host: {
        present: true,
        permissions: ["storage:domain", "tools:register"],
        rows: ["host-kv-probe"],
        packageName: "mychat-plugin-host-kv",
        hostVersion: "1.2.0",
      },
      sha256: "c".repeat(64),
    };
    const h = mountPanel({
      setup: (kernel) => {
        kernel.handle("plugins", "inspectZip", () => inspect);
        kernel.handle("plugins", "installFromZip", () => ({
          id: "com.example.host-kv",
          restartRequired: true,
        }));
      },
    });
    h.hostOpts.openFileResult = "/picked/v3-host-kv.mychat3.zip";
    h.host.setFile("/picked/v3-host-kv.mychat3.zip", zip);
    await screen.findByTestId("plugins-installed");
    fireEvent.click(screen.getByTestId("plugins-install-v3"));
    await screen.findByTestId("plugins-perm-dialog");
    const high = screen.getByTestId("plugins-perm-tier-high");
    expect(high.textContent).toContain("host.bundle");
    expect(high.textContent).toContain("host:storage:domain");
    expect(high.textContent).toContain("host:tools:register");
    const confirm = screen.getByTestId("plugins-perm-confirm") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    // 勾选「我了解此插件包含宿主组件」
    const ack = screen.getByLabelText(/宿主组件/);
    fireEvent.click(ack);
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "installFromZip")).toBe(true);
    });
    const input = (
      h.kernel.calls.find((c) => c.method === "installFromZip")?.args as Record<string, unknown>
    )["input"] as Record<string, unknown>;
    expect(input["confirmHost"]).toBe(true);
    const notice = await screen.findByTestId("plugins-installed-notice");
    expect(notice.textContent).toContain("重启后生效");
  });

  it("错误/降级：inspectZip 返回 SCHEMA_TOO_NEW → 显示错误码与文案，不弹安装确认框", async () => {
    const h = mountPanel({
      setup: (kernel) => {
        kernel.handle("plugins", "inspectZip", () => {
          throw Object.assign(new Error("不支持的 manifest 版本 4"), { code: "SCHEMA_TOO_NEW" });
        });
      },
    });
    h.hostOpts.openFileResult = "/picked/v3-schema-too-new.mychat3.zip";
    h.host.setFile(
      "/picked/v3-schema-too-new.mychat3.zip",
      fixtureBytes("zips/v3-ui-notes.mychat3.zip")
    );
    await screen.findByTestId("plugins-installed");
    fireEvent.click(screen.getByTestId("plugins-install-v3"));
    const notice = await screen.findByTestId("plugins-installed-notice");
    expect(notice.textContent).toContain("SCHEMA_TOO_NEW");
    expect(notice.textContent).toContain("不支持的 manifest 版本 4");
    expect(screen.queryByTestId("plugins-perm-dialog")).toBeNull();
  });

  it("错误/降级：内核未就绪（listInstalled 失败）→ ErrorState + 重试恢复", async () => {
    const h = mountPanel();
    // 首次调用失败（FIFO 一次性），随后 handle 生效
    h.kernel.failNext("plugins", "listInstalled", "kernel/not-ready", "内核尚未就绪");
    h.kernel.handle("plugins", "listInstalled", () => [installedV3()]);
    cleanup();
    // 重新渲染以触发首次失败（setup 里已注册的 handler 仍在同一 kernel 上）
    render(
      <PluginsPanel
        panelId="plugins"
        params={new URLSearchParams("")}
        navigate={h.navigate}
        host={h.host.host as PanelHostApi}
        kernel={h.kernel.client}
        i18n={passthroughI18n}
        events={events}
      />
    );
    const err = await screen.findByTestId("plugins-installed-error");
    expect(err.textContent).toContain("kernel/not-ready");
    fireEvent.click(screen.getByTestId("plugins-installed-retry"));
    await screen.findByTestId("plugins-v3-row-com.example.notes-reader");
  });
});

describe("市场 tab", () => {
  it("无索引源 → 空态零请求；添加 URL 源 → market/addSource {input:{url}} → 列表项 → 安装权限弹窗 → market/install", async () => {
    let sources: Record<string, unknown>[] = [];
    const items = [
      {
        id: "com.example.from-market",
        name: "Market Plugin",
        description: "from index",
        author: "someone",
        latestVersion: "1.2.0",
        latestInstallableVersion: "1.2.0",
        host: false,
        permissions: ["ui:notify"],
        installed: null,
        updateAvailable: false,
        sourceId: "src-00000001",
        sourceTitle: "Stub Index",
        versions: [
          {
            version: "1.2.0",
            channel: "stable",
            host: false,
            permissions: ["ui:notify"],
            sha256: "d".repeat(64),
            sourceType: "url",
            engineCompatible: true,
            installable: true,
            unsupportedReason: null,
          },
        ],
      },
    ];
    const h = mountPanel({
      params: "tab=market",
      setup: (kernel) => {
        kernel.unhandle("market", "listSources");
        kernel.unhandle("market", "browse");
        kernel.handle("market", "listSources", () => sources as unknown as never);
        kernel.handle("market", "browse", () => ({
          items: sources.length > 0 ? items : [],
          sources,
          errors: [],
          warnings: [],
        }));
        kernel.handle("market", "addSource", (args) => {
          const input = args["input"] as Record<string, unknown>;
          const src = {
            id: "src-00000001",
            kind: "url",
            url: input["url"],
            path: "",
            title: "Stub Index",
            enabled: true,
          };
          sources = [src];
          return src;
        });
        kernel.handle("market", "install", () => ({
          installed: { id: "com.example.from-market" },
          restartRequired: false,
        }));
        kernel.handle("market", "checkUpdates", () => ({
          updates: [],
          errors: [],
          warnings: [],
          checkedSources: 1,
        }));
      },
    });
    await screen.findByTestId("plugins-market");
    expect(screen.getByTestId("plugins-market-sources-empty")).toBeTruthy();
    expect(screen.getByTestId("plugins-market-empty")).toBeTruthy();
    fireEvent.change(screen.getByTestId("plugins-market-source-input"), {
      target: { value: "https://market.example/index.json" },
    });
    fireEvent.click(screen.getByTestId("plugins-market-source-add"));
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "addSource")).toBe(true);
    });
    expect(h.kernel.calls.find((c) => c.method === "addSource")?.args).toEqual({
      input: { url: "https://market.example/index.json" },
    });
    await screen.findByTestId("plugins-market-item-com.example.from-market");
    fireEvent.click(screen.getByTestId("plugins-market-install-com.example.from-market"));
    const dialog = await screen.findByTestId("plugins-perm-dialog");
    expect(dialog.textContent).toContain("Market Plugin");
    expect(screen.getByTestId("plugins-perm-tier-low").textContent).toContain("ui:notify");
    fireEvent.click(screen.getByTestId("plugins-perm-confirm"));
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "install")).toBe(true);
    });
    expect(h.kernel.calls.find((c) => c.method === "install")?.args).toEqual({
      input: {
        id: "com.example.from-market",
        version: "1.2.0",
        sourceId: "src-00000001",
        confirmHost: false,
      },
    });
    expect((await screen.findByTestId("plugins-market-notice")).textContent).toContain(
      "已从市场安装「Market Plugin」"
    );
  });
});

describe("脚本 tab", () => {
  it("模板新建 → scripts/save（manifest + source）→ 测试台 scripts/run（options:null）→ 输出渲染 + 日志", async () => {
    const script = {
      id: "daily-summary",
      name: "回复后自动摘要",
      version: "1.0.0",
      description: "demo",
      hooks: ["chat.afterResponse"],
      declaredPermissions: ["llm"],
      permissions: ["llm"],
      entry: "index.js",
      timeoutMs: 2000,
      enabled: true,
      command: null,
      events: [],
      sourceBytes: 10,
      updatedAt: "",
    };
    const template = {
      id: "before-send-inject",
      name: "beforeSend 注入",
      description: "inject context",
      hooks: ["chat.beforeSend"],
      permissions: ["notes.read"],
      timeoutMs: 2000,
      source:
        'export default { async "chat.beforeSend"(ctx, input) { return { addContext: "hi" }; } };',
      command: null,
    };
    const h = mountPanel({
      params: "tab=scripts",
      setup: (kernel) => {
        kernel.unhandle("scripts", "list");
        kernel.unhandle("scripts", "templates");
        kernel.handle("scripts", "list", () => ({
          scripts: [script, { ...script, id: "ask", name: "Ask LLM" }],
          total: 2,
          hooks: ["chat.beforeSend", "chat.afterResponse"],
          permissions: ["llm", "notes.read"],
        }));
        kernel.handle("scripts", "templates", () => ({ templates: [template] }));
        kernel.handle("scripts", "save", (args) => {
          const input = args["input"] as Record<string, unknown>;
          const manifest = input["manifest"] as Record<string, unknown>;
          return { script: { ...script, ...manifest, id: String(manifest["id"]) }, created: true };
        });
        kernel.handle("scripts", "run", () => ({
          ok: true,
          scriptId: "daily-summary",
          hook: "chat.afterResponse",
          runId: "srun-1",
          value: { displayText: "trimmed" },
          output: "trimmed",
          logs: [{ level: "info", message: "ran", ts: "2027-01-01T00:00:00.000Z" }],
          notifications: [],
          inputText: "",
          navigations: [],
          denied: [],
          error: null,
          durationMs: 5,
          timedOut: false,
          cancelled: false,
        }));
        kernel.handle("scripts", "logs", () => ({
          logs: [{ scriptId: "daily-summary", seq: 1, ts: "", level: "info", message: "ran" }],
          total: 1,
          ring: 200,
        }));
      },
    });
    await screen.findByTestId("plugins-scripts-list");
    expect(screen.getByTestId("plugins-scripts-row-daily-summary")).toBeTruthy();
    expect(screen.getByTestId("plugins-scripts-row-ask")).toBeTruthy();
    // 从模板新建
    fireEvent.click(screen.getByTestId("plugins-scripts-template-before-send-inject"));
    await screen.findByTestId("plugins-scripts-editor");
    expect((screen.getByTestId("plugins-scripts-field-id") as HTMLInputElement).value).toBe(
      "before-send-inject"
    );
    fireEvent.change(screen.getByTestId("plugins-scripts-field-name"), {
      target: { value: "注入器" },
    });
    fireEvent.click(screen.getByTestId("plugins-scripts-save"));
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "save")).toBe(true);
    });
    const saveArgs = h.kernel.calls.find((c) => c.method === "save")?.args as Record<
      string,
      unknown
    >;
    const input = saveArgs["input"] as Record<string, unknown>;
    expect(Object.keys(input).sort()).toEqual(["manifest", "source"]);
    const manifest = input["manifest"] as Record<string, unknown>;
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      id: "before-send-inject",
      name: "注入器",
      hooks: ["chat.beforeSend"],
      permissions: ["notes.read"],
      entry: "index.js",
      timeoutMs: 2000,
    });
    expect(String(input["source"])).toContain("export default");
    expect((await screen.findByTestId("plugins-scripts-notice")).textContent).toContain(
      "已保存脚本"
    );
    // 测试台
    await screen.findByTestId("plugins-scripts-list");
    fireEvent.click(screen.getByTestId("plugins-scripts-run-select-daily-summary"));
    await screen.findByTestId("plugins-scripts-bench");
    fireEvent.click(screen.getByTestId("plugins-scripts-run"));
    await waitFor(() => {
      expect(h.kernel.calls.some((c) => c.method === "run")).toBe(true);
    });
    expect(h.kernel.calls.find((c) => c.method === "run")?.args).toEqual({
      id: "daily-summary",
      hook: "chat.afterResponse",
      input: { text: "hello" },
      options: null,
    });
    await waitFor(() => {
      expect(screen.getByTestId("plugins-scripts-run-output").textContent).toBe("trimmed");
    });
    expect(screen.getByTestId("plugins-scripts-run-result").textContent).toContain("运行成功");
    // 日志面板自动刷新（run 后拉 logs）
    expect(await screen.findByTestId("plugins-scripts-logs-list")).toBeTruthy();
  });

  it("新建校验：非法 id / 空名 / 未选钩子给出编辑器错误", async () => {
    mountPanel({
      params: "tab=scripts",
      setup: (kernel) => {
        kernel.unhandle("scripts", "templates");
        kernel.handle("scripts", "templates", () => ({
          templates: [
            {
              id: "t1",
              name: "T1",
              description: "",
              hooks: [],
              permissions: [],
              timeoutMs: 2000,
              source: "export default {};",
            },
          ],
        }));
      },
    });
    await screen.findByTestId("plugins-scripts");
    fireEvent.click(screen.getByTestId("plugins-scripts-template-t1"));
    await screen.findByTestId("plugins-scripts-editor");
    fireEvent.change(screen.getByTestId("plugins-scripts-field-name"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("plugins-scripts-save")); // 空名（模板无钩子）
    expect((await screen.findByTestId("plugins-scripts-editor-error")).textContent).toBe(
      "名称必填"
    );
    fireEvent.change(screen.getByTestId("plugins-scripts-field-name"), { target: { value: "N" } });
    fireEvent.click(screen.getByTestId("plugins-scripts-save"));
    expect((await screen.findByTestId("plugins-scripts-editor-error")).textContent).toBe(
      "至少选择一个钩子"
    );
    fireEvent.click(screen.getByTestId("plugins-scripts-hook-chat.beforeSend"));
    fireEvent.change(screen.getByTestId("plugins-scripts-field-id"), {
      target: { value: "Bad_ID" },
    });
    fireEvent.click(screen.getByTestId("plugins-scripts-save"));
    expect((await screen.findByTestId("plugins-scripts-editor-error")).textContent).toContain(
      "脚本 id 只能是小写字母"
    );
  });
});

describe("旧格式 tab", () => {
  it("v2 导入 → 落盘 + 列表；.mychat-game 导入 → 可玩（导航 / 独立窗口 1024×768）；v1 声明式粘贴安装", async () => {
    const h = mountPanel({
      params: "tab=legacy",
      hostOptions: { openFileResult: "/picked/v2-hello-panel.mychat-plugin" },
    });
    h.host.setFile(
      "/picked/v2-hello-panel.mychat-plugin",
      fixtureBytes("zips/v2-hello-panel.mychat-plugin")
    );
    h.host.setFile("/picked/game-sample.mychat-game", fixtureBytes("zips/game-sample.mychat-game"));
    await screen.findByTestId("plugins-legacy");
    expect(screen.getByTestId("plugins-legacy-v2-empty")).toBeTruthy();
    expect(screen.getByTestId("plugins-legacy-game-empty")).toBeTruthy();
    // v2 导入
    fireEvent.click(screen.getByTestId("plugins-legacy-import-v2"));
    await screen.findByTestId("plugins-legacy-v2-row-com.example.hello-panel");
    expect(
      h.host.getFile(`${FILES_ROOT}/plugins/com.example.hello-panel/manifest.json`)
    ).toBeDefined();
    expect((await screen.findByTestId("plugins-legacy-notice")).textContent).toContain(
      "已导入 v2 插件「Hello Panel」"
    );
    // 游戏导入
    h.hostOpts.openFileResult = "/picked/game-sample.mychat-game";
    fireEvent.click(screen.getByTestId("plugins-legacy-import-game"));
    await screen.findByTestId("plugins-legacy-game-row-fixture-dodge");
    expect(h.host.getFile(`${FILES_ROOT}/games/fixture-dodge/game.js`)).toBeDefined();
    // 应用内游玩 → navigate(#/games?play=fixture-dodge)
    fireEvent.click(screen.getByTestId("plugins-legacy-play-fixture-dodge"));
    expect(h.navigate).toHaveBeenCalledWith("#/games?play=fixture-dodge");
    // 独立窗口游玩 → openSecondary(game-fixture-dodge, 1024×768)
    fireEvent.click(screen.getByTestId("plugins-legacy-play-window-fixture-dodge"));
    await waitFor(() => {
      expect(h.host.openedSecondary).toHaveLength(1);
    });
    expect(h.host.openedSecondary[0]).toMatchObject({
      label: "game-fixture-dodge",
      hash: "#/games?play=fixture-dodge&standalone=1",
      width: 1024,
      height: 768,
    });
    // v1 声明式安装
    const sample = readFileSync(path.join(FIXTURES, "legacy/declarative-sample.json"), "utf8");
    fireEvent.change(screen.getByTestId("plugins-legacy-v1-text"), { target: { value: sample } });
    fireEvent.click(screen.getByTestId("plugins-legacy-v1-install"));
    await screen.findByTestId("plugins-legacy-v1-row-com.example.wrap-up");
    expect((await screen.findByTestId("plugins-legacy-notice")).textContent).toContain(
      "已安装「Wrap Up」"
    );
    // v1 声明式非法 JSON → 错误提示
    fireEvent.change(screen.getByTestId("plugins-legacy-v1-text"), { target: { value: "{bad" } });
    fireEvent.click(screen.getByTestId("plugins-legacy-v1-install"));
    await waitFor(() => {
      expect(screen.getByTestId("plugins-legacy-notice").textContent).toContain("安装失败");
    });
  });

  it("旧格式：v2 导出 → <filesRoot>/exports/<id>-<version>.mychat-plugin；删除 v2 目录", async () => {
    const h = mountPanel({ params: "tab=legacy" });
    h.host.setFile(
      `${FILES_ROOT}/plugins/com.example.hello-panel/manifest.json`,
      readFileSync(path.join(FIXTURES, "v2-hello-panel/manifest.json"), "utf8")
    );
    h.host.setFile(
      `${FILES_ROOT}/plugins/com.example.hello-panel/index.js`,
      readFileSync(path.join(FIXTURES, "v2-hello-panel/index.js"), "utf8")
    );
    await screen.findByTestId("plugins-legacy-v2-row-com.example.hello-panel");
    fireEvent.click(screen.getByTestId("plugins-legacy-export-v2-com.example.hello-panel"));
    await waitFor(() => {
      expect(
        h.host.getFile(`${FILES_ROOT}/exports/com.example.hello-panel-1.0.0.mychat-plugin`)
      ).toBeDefined();
    });
    expect((await screen.findByTestId("plugins-legacy-notice")).textContent).toContain("已导出到");
    fireEvent.click(screen.getByTestId("plugins-legacy-delete-v2-com.example.hello-panel"));
    await waitFor(() => {
      expect(screen.queryByTestId("plugins-legacy-v2-row-com.example.hello-panel")).toBeNull();
    });
    expect(
      h.host.getFile(`${FILES_ROOT}/plugins/com.example.hello-panel/manifest.json`)
    ).toBeUndefined();
  });
});

describe("开发者 tab", () => {
  it("模板预览 → 诊断报告（含已安装/审计计数）→ 保存到 v6/reports → 沙箱预览 iframe（sandbox=allow-scripts）", async () => {
    const h = mountPanel({
      params: "tab=developer",
      installed: [installedV3()],
      setup: (kernel) => {
        kernel.handle("plugins", "listAudit", () => [
          {
            id: "pa-1",
            ts: "2027-01-01T00:00:00.000Z",
            pluginId: "com.example.notes-reader",
            action: "install",
            detail: {},
            actor: "user",
          },
        ]);
      },
    });
    await screen.findByTestId("plugins-developer");
    // 模板预览
    fireEvent.click(screen.getByTestId("plugins-dev-generate"));
    const preview = await screen.findByTestId("plugins-dev-preview");
    expect(preview.textContent).toContain('"schemaVersion": 3');
    expect(preview.textContent).toContain('"id": "com.example.hello"');
    expect(preview.textContent).toContain('props.kernel.rpc("notes", "list", {})');
    // 诊断报告
    fireEvent.click(screen.getByTestId("plugins-dev-diag-generate"));
    const report = await screen.findByTestId("plugins-dev-diag-report");
    const parsed = JSON.parse(report.textContent ?? "{}") as {
      kind: string;
      summary: { installed: number; kernelAudit: number };
      sections: { installed: Array<{ id: string }> };
    };
    expect(parsed.kind).toBe("plugin-diagnostics");
    expect(parsed.summary.installed).toBe(1);
    expect(parsed.summary.kernelAudit).toBe(1);
    expect(parsed.sections.installed[0]?.id).toBe("com.example.notes-reader");
    fireEvent.click(screen.getByTestId("plugins-dev-diag-save"));
    await waitFor(() => {
      expect(screen.getByTestId("plugins-dev-notice").textContent).toContain("已保存：");
    });
    const savedPaths = [...h.host.files.keys()].filter((k) =>
      k.startsWith(`${FILES_ROOT.replace("/files", "")}/reports/plugins-diag-`)
    );
    expect(savedPaths).toHaveLength(1);
    fireEvent.click(screen.getByTestId("plugins-dev-diag-copy"));
    await waitFor(() => {
      expect(h.host.clipboard.text).toContain('"kind": "plugin-diagnostics"');
    });
    // 沙箱预览
    fireEvent.click(screen.getByTestId("plugins-dev-sandbox-open-com.example.notes-reader"));
    const frameWrap = await screen.findByTestId("plugins-dev-sandbox-frame");
    const iframe = frameWrap.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe?.getAttribute("srcdoc") ?? "").toContain("default-src 'none'");
    expect(iframe?.getAttribute("srcdoc") ?? "").toContain(
      "http://mcplugin.localhost/com.example.notes-reader/ui/index.js"
    );
    fireEvent.click(screen.getByTestId("plugins-dev-sandbox-close"));
    await waitFor(() => {
      expect(frameWrap.querySelector("iframe")).toBeNull();
    });
  });

  it("开发者：非法模板输入显示错误；空沙箱列表提示仅在含 UI 的已装 v3 插件可用", async () => {
    mountPanel({ params: "tab=developer", installed: [] });
    await screen.findByTestId("plugins-developer");
    fireEvent.change(screen.getByTestId("plugins-dev-id"), { target: { value: "Bad ID" } });
    fireEvent.change(screen.getByTestId("plugins-dev-name"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("plugins-dev-generate"));
    const errors = await screen.findByTestId("plugins-dev-template-errors");
    expect(errors.textContent).toContain("插件 id 格式非法");
    expect(errors.textContent).toContain("请填写名称");
    expect(screen.queryByTestId("plugins-dev-preview")).toBeNull();
    expect(screen.getByTestId("plugins-dev-sandbox-empty")).toBeTruthy();
  });
});
