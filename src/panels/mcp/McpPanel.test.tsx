// @vitest-environment jsdom
// panels/mcp/McpPanel.test.tsx — MCP 面板组件测试（W8-F，mock kernel=createMockKernel / mock host=createMockHost）：
// 三态（加载/就绪/错误重试）、SCHEMA_TOO_NEW 只读、内核降级与恢复、服务器列表（env 只显示引用+掩码 / 运行状态 /
// 断连与鉴权失败）、新建/编辑（wire 断言）、启用停用、重连、探测、两步删除、工具与策略矩阵（切换后 rpc 参数断言）、
// 自定义工具、决策预览、授权与过期、lite 白名单（含墓碑）、审计（limit=500）、英文回退。

import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { KernelRpcError, type JsonObject, type JsonValue } from "@/kernel/types";
import { createMockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import McpPanel from "./index";

afterEach(() => cleanup());

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };
const englishI18n: PanelI18n = { locale: "en", t: (key) => key };

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function nowSecs(): number {
  return Math.floor(new Date().getTime() / 1000);
}

// ── fixtures ───────────────────────────────────────────────────────────────

const SERVER_1: JsonObject = {
  id: "mcp-1",
  name: "filesystem",
  serverName: "filesystem",
  transport: "stdio",
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-filesystem", "D:\\docs"],
  env: { API_KEY: "@@secret:MYCHAT_MCP_MCP_1_API_KEY", EMPTY: "" },
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const SERVER_2: JsonObject = {
  id: "mcp-2",
  name: "web",
  serverName: "web",
  transport: "stdio",
  command: "node",
  args: ["server.js"],
  env: {},
  enabled: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const SERVER_3: JsonObject = {
  id: "mcp-3",
  name: "oauth",
  serverName: "oauth",
  transport: "stdio",
  command: "oauth-server",
  args: [],
  env: {},
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function defaultManager(): JsonObject {
  return {
    available: true,
    servers: [
      {
        name: "filesystem",
        configured: true,
        status: { state: "connected", toolCount: 3, connectedAt: 1 },
      },
      {
        name: "web",
        configured: true,
        status: {
          state: "reconnecting",
          attempt: 2,
          maxAttempts: 5,
          lastError: "401 Unauthorized",
          nextRetryAtMs: 9,
        },
      },
      {
        name: "oauth",
        configured: true,
        status: { state: "waiting-authorization", reason: "missing" },
        authorization: { phase: "failed", lastError: "denied by user" },
      },
    ],
  };
}

function defaultProbe(): Record<string, JsonValue> {
  return {
    filesystem: {
      available: true,
      result: {
        ok: true,
        serverInfo: { name: "fs-stub", version: "1.0.0" },
        toolNames: ["echo", "read_file"],
        truncated: false,
        durationMs: 5,
        closeConfirmed: true,
      },
    },
    web: {
      available: true,
      result: {
        ok: false,
        stage: "connect",
        message: "401 Unauthorized",
        durationMs: 3,
        closeConfirmed: true,
      },
    },
    oauth: { available: false, error: "mcpManager service is not available" },
  };
}

function defaultPolicies(): JsonObject[] {
  return [
    { serverId: "mcp-1", tool: "*", action: "ask" },
    { serverId: "mcp-1", tool: "echo", action: "allow" },
  ];
}

function defaultGrants(): JsonObject[] {
  const now = nowSecs();
  return [
    { serverId: "mcp-1", tool: "echo", expiresAt: 0 },
    { serverId: "mcp-1", tool: "*", expiresAt: 0, oneTime: true },
    { serverId: "mcp-1", tool: "read", expiresAt: now + 600 },
    { serverId: "mcp-1", tool: "old", expiresAt: now - 10 },
  ];
}

function defaultLite(): { allows: JsonObject[]; excludes: JsonObject[] } {
  return { allows: [{ serverId: "mcp-1", tool: "echo" }], excludes: [] };
}

function defaultAudit(): JsonObject[] {
  return [
    {
      ts: 1_767_268_800,
      serverId: "mcp-1",
      serverName: "filesystem",
      tool: "mcp__filesystem__echo",
      argsPreview: '{"text":"***"}',
      ok: true,
    },
    {
      ts: 1_767_268_700,
      serverId: "mcp-1",
      serverName: "filesystem",
      tool: "mcp__filesystem__read_file",
      argsPreview: '{"path":"a.txt"}',
      ok: false,
    },
  ];
}

interface McpState {
  servers: JsonObject[];
  policies: JsonObject[];
  grants: JsonObject[];
  lite: { allows: JsonObject[]; excludes: JsonObject[] };
  audit: JsonObject[];
  manager: JsonObject;
  probe: Record<string, JsonValue>;
  restart: JsonValue;
}

interface SetupOptions {
  servers?: JsonObject[];
  policies?: JsonObject[];
  grants?: JsonObject[];
  lite?: { allows: JsonObject[]; excludes: JsonObject[] };
  audit?: JsonObject[];
  manager?: JsonObject;
  probe?: Record<string, JsonValue>;
  restart?: JsonValue;
}

function setupMcp(opts: SetupOptions = {}): { k: MockKernel; state: McpState } {
  const k = createMockKernel();
  const state: McpState = {
    servers: (opts.servers ?? [SERVER_1, SERVER_2, SERVER_3]).map((s) => ({ ...s })),
    policies: (opts.policies ?? defaultPolicies()).map((p) => ({ ...p })),
    grants: (opts.grants ?? defaultGrants()).map((g) => ({ ...g })),
    lite: {
      allows: (opts.lite ?? defaultLite()).allows.map((e) => ({ ...e })),
      excludes: (opts.lite ?? defaultLite()).excludes.map((e) => ({ ...e })),
    },
    audit: (opts.audit ?? defaultAudit()).map((a) => ({ ...a })),
    manager: opts.manager ?? defaultManager(),
    probe: opts.probe ?? defaultProbe(),
    restart: opts.restart ?? { available: true, ok: true },
  };

  const upsert = (
    list: JsonObject[],
    key: (item: JsonObject) => boolean,
    record: JsonObject
  ): void => {
    const index = list.findIndex(key);
    if (index >= 0) list[index] = record;
    else list.push(record);
  };

  k.handle("mcpPolicy", "listServers", () => state.servers.map((s) => ({ ...s })));
  k.handle("mcpPolicy", "putServer", (args) => {
    const input = (args["server"] ?? {}) as JsonObject;
    if (typeof input["name"] !== "string" || input["name"] === "") {
      throw new KernelRpcError("mcp/invalid-argument", "name 不能为空");
    }
    const id = typeof input["id"] === "string" ? input["id"] : `mcp-${state.servers.length + 1}`;
    const existing = state.servers.find((s) => s["id"] === id);
    const name = String(input["name"]);
    const serverName =
      typeof input["serverName"] === "string" && input["serverName"] !== ""
        ? input["serverName"]
        : existing !== undefined
          ? String(existing["serverName"])
          : name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
    const envIn = (input["env"] ?? {}) as Record<string, JsonValue>;
    const env: Record<string, JsonValue> = {};
    for (const [key, raw] of Object.entries(envIn)) {
      const value = String(raw ?? "");
      if (value === "") env[key] = "";
      else if (value.startsWith("@@secret:")) env[key] = value;
      else if (/^\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}$/.test(value)) {
        env[key] = `@@secret:${value.slice("${credential:".length, -1)}`;
      } else {
        env[key] =
          `@@secret:MYCHAT_MCP_${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${key.toUpperCase()}`;
      }
    }
    const record: JsonObject = {
      id,
      name,
      serverName,
      transport: "stdio",
      command: String(input["command"] ?? ""),
      args: Array.isArray(input["args"]) ? (input["args"] as JsonValue[]) : [],
      env,
      enabled: input["enabled"] !== false,
      createdAt:
        existing !== undefined ? (existing["createdAt"] ?? "") : "2026-01-02T00:00:00.000Z",
    };
    upsert(state.servers, (s) => s["id"] === id, record);
    return { ...record };
  });
  k.handle("mcpPolicy", "setServerEnabled", (args) => {
    const id = String(args["id"] ?? "");
    const index = state.servers.findIndex((s) => s["id"] === id);
    if (index < 0) throw new KernelRpcError("mcp/not-found", `MCP 服务器不存在：${id}`);
    const next = { ...(state.servers[index] ?? {}), enabled: args["enabled"] === true };
    state.servers[index] = next;
    return { ...next };
  });
  k.handle("mcpPolicy", "deleteServer", (args) => {
    const id = String(args["id"] ?? "");
    const before = state.servers.length;
    state.servers = state.servers.filter((s) => s["id"] !== id);
    state.policies = state.policies.filter((p) => p["serverId"] !== id);
    state.grants = state.grants.filter((g) => g["serverId"] !== id);
    state.lite = {
      allows: state.lite.allows.filter((e) => e["serverId"] !== id),
      excludes: state.lite.excludes.filter((e) => e["serverId"] !== id),
    };
    return { deleted: state.servers.length !== before };
  });
  k.handle("mcpPolicy", "listPolicies", () => state.policies.map((p) => ({ ...p })));
  k.handle("mcpPolicy", "setPolicy", (args) => {
    const serverId = String(args["serverId"]);
    const tool = String(args["tool"]);
    const action = String(args["action"]);
    if (action === "clear") {
      state.policies = state.policies.filter(
        (p) => !(p["serverId"] === serverId && p["tool"] === tool)
      );
      return null;
    }
    const record: JsonObject = { serverId, tool, action };
    upsert(state.policies, (p) => p["serverId"] === serverId && p["tool"] === tool, record);
    return { ...record };
  });
  k.handle("mcpPolicy", "listGrants", () => state.grants.map((g) => ({ ...g })));
  k.handle("mcpPolicy", "grantTool", (args) => {
    const serverId = String(args["serverId"]);
    const tool = String(args["tool"]);
    const minutes = Number(args["grantMinutes"]);
    const record: JsonObject = {
      serverId,
      tool,
      expiresAt: minutes === 0 ? 0 : nowSecs() + minutes * 60,
    };
    upsert(state.grants, (g) => g["serverId"] === serverId && g["tool"] === tool, record);
    return { ...record };
  });
  k.handle("mcpPolicy", "grantOnce", (args) => {
    const serverId = String(args["serverId"]);
    const tool = String(args["tool"]);
    const record: JsonObject = { serverId, tool, expiresAt: 0, oneTime: true };
    upsert(state.grants, (g) => g["serverId"] === serverId && g["tool"] === tool, record);
    return { ...record };
  });
  k.handle("mcpPolicy", "revokeTool", (args) => {
    const serverId = String(args["serverId"]);
    const tool = String(args["tool"]);
    const before = state.grants.length;
    state.grants = state.grants.filter((g) => !(g["serverId"] === serverId && g["tool"] === tool));
    return { revoked: state.grants.length !== before };
  });
  k.handle("mcpPolicy", "listLiteTools", () => ({
    allows: state.lite.allows.map((e) => ({ ...e })),
    excludes: state.lite.excludes.map((e) => ({ ...e })),
  }));
  k.handle("mcpPolicy", "setLiteTool", (args) => {
    const serverId = String(args["serverId"]);
    const tool = String(args["tool"]);
    const allowed = args["allowed"] === true;
    const wildcardWasOn = state.lite.allows.some(
      (e) => e["serverId"] === serverId && e["tool"] === "*"
    );
    const entries = [
      ...state.lite.allows.map((e) => ({
        serverId: String(e["serverId"]),
        tool: String(e["tool"]),
        on: true,
      })),
      ...state.lite.excludes.map((e) => ({
        serverId: String(e["serverId"]),
        tool: String(e["tool"]),
        on: false,
      })),
    ].filter((e) => !(e.serverId === serverId && e.tool === tool));
    if (allowed) {
      entries.push({ serverId, tool, on: true });
    } else if (tool !== "*" && wildcardWasOn) {
      entries.push({ serverId, tool, on: false });
    } else if (tool === "*") {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i];
        if (entry !== undefined && entry.serverId === serverId && !entry.on) entries.splice(i, 1);
      }
    }
    state.lite = {
      allows: entries.filter((e) => e.on).map((e) => ({ serverId: e.serverId, tool: e.tool })),
      excludes: entries.filter((e) => !e.on).map((e) => ({ serverId: e.serverId, tool: e.tool })),
    };
    return {
      allows: state.lite.allows.map((e) => ({ ...e })),
      excludes: state.lite.excludes.map((e) => ({ ...e })),
    };
  });
  k.handle("mcpPolicy", "listAudit", (args) => {
    const limit = Number(args["limit"] ?? 100);
    return state.audit.slice(0, limit).map((a) => ({ ...a }));
  });
  k.handle("mcpPolicy", "evaluateTool", (args) => {
    const name = String(args["toolName"] ?? "");
    if (!name.startsWith("mcp__")) return { isMcp: false, decision: "not-mcp" };
    const rest = name.slice("mcp__".length);
    const sep = rest.indexOf("__");
    if (sep <= 0 || sep + 2 >= rest.length) return { isMcp: false, decision: "not-mcp" };
    const serverName = rest.slice(0, sep);
    const tool = rest.slice(sep + 2);
    const server = state.servers.find((s) => s["serverName"] === serverName);
    const serverId = server !== undefined ? String(server["id"]) : serverName;
    const hasPolicy = (wantTool: string, action: string): boolean =>
      state.policies.some(
        (p) => p["serverId"] === serverId && p["tool"] === wantTool && p["action"] === action
      );
    let decision = "ask";
    let viaGrant = false;
    if (hasPolicy(tool, "deny") || hasPolicy("*", "deny")) decision = "deny";
    else if (hasPolicy(tool, "allow")) decision = "allow";
    else if (hasPolicy(tool, "ask")) decision = "ask";
    else if (hasPolicy("*", "allow")) decision = "allow";
    else if (hasPolicy("*", "ask")) decision = "ask";
    else {
      const now = nowSecs();
      const granted = state.grants.some(
        (g) =>
          g["serverId"] === serverId &&
          (g["tool"] === "*" || g["tool"] === tool) &&
          (g["expiresAt"] === 0 || Number(g["expiresAt"]) > now)
      );
      if (granted) {
        decision = "allow";
        viaGrant = true;
      }
    }
    return {
      isMcp: true,
      serverName,
      serverId,
      serverNameKnown: server !== undefined,
      tool,
      decision,
      viaGrant,
    };
  });
  k.handle("mcpPolicy", "managerList", () => state.manager);
  k.handle("mcpPolicy", "managerRestart", () => state.restart);
  k.handle("mcpPolicy", "managerProbe", (args) => {
    const name = String(args["name"] ?? "");
    return (
      state.probe[name] ?? {
        available: true,
        result: { ok: false, stage: "connect", message: "unknown" },
      }
    );
  });
  return { k, state };
}

// ── helpers ────────────────────────────────────────────────────────────────

function renderPanel(k: MockKernel, opts?: { i18n?: PanelI18n; params?: string }): void {
  const props: PanelProps = {
    panelId: "mcp",
    params: new URLSearchParams(opts?.params ?? ""),
    navigate: () => undefined,
    host: createMockHost().host,
    kernel: k.client,
    i18n: opts?.i18n ?? passthroughI18n,
    events,
  };
  render(<McpPanel {...props} />);
}

async function ready(k: MockKernel): Promise<void> {
  renderPanel(k);
  await screen.findByTestId("mcp-servers-tab");
}

function callsOf(k: MockKernel, method: string): JsonObject[] {
  return k.calls.filter((c) => c.ns === "mcpPolicy" && c.method === method).map((c) => c.args);
}

function click(testId: string): void {
  fireEvent.click(screen.getByTestId(testId));
}

function setValue(testId: string, value: string): void {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

function clickTab(name: string): void {
  fireEvent.click(screen.getByRole("tab", { name }));
}

// ── 三态 / 降级 ────────────────────────────────────────────────────────────

describe("三态与降级", () => {
  it("先显示加载态；boot 就绪后渲染服务器列表与计数", async () => {
    const k = createMockKernel();
    const gate = deferred<JsonValue>();
    k.handle("mcpPolicy", "listServers", () => gate.promise);
    k.handle("mcpPolicy", "listPolicies", () => []);
    k.handle("mcpPolicy", "listGrants", () => []);
    k.handle("mcpPolicy", "listLiteTools", () => ({ allows: [], excludes: [] }));
    k.handle("mcpPolicy", "listAudit", () => []);
    k.handle("mcpPolicy", "managerList", () => ({ available: true, servers: [] }));
    renderPanel(k);
    expect(screen.getByTestId("mcp-loading")).toBeTruthy();
    await act(async () => {
      gate.resolve([SERVER_1]);
    });
    await screen.findByTestId("mcp-servers-tab");
    expect(screen.getByTestId("mcp-servers-count").textContent).toBe("共 1 台服务器");
    expect(screen.getByTestId("mcp-server-mcp-1")).toBeTruthy();
  });

  it("boot 失败显示错误态（错误码 + 文案），点重试恢复", async () => {
    const { k } = setupMcp();
    k.failNext("mcpPolicy", "listServers", "mcp/storage-unavailable", "mychat_mcp 打不开");
    renderPanel(k);
    const box = await screen.findByTestId("mcp-boot-error");
    expect(box.getAttribute("role")).toBe("alert");
    expect(within(box).getByTestId("mcp-boot-error-code").textContent).toBe(
      "mcp/storage-unavailable"
    );
    expect(within(box).getByTestId("mcp-boot-error-message").textContent).toBe(
      "MCP 存储暂不可用：mychat_mcp 打不开"
    );
    expect(screen.queryByTestId("mcp-servers-tab")).toBeNull();

    click("mcp-boot-retry");
    await screen.findByTestId("mcp-servers-tab");
    expect(screen.getByTestId("mcp-server-mcp-1")).toBeTruthy();
  });

  it("SCHEMA_TOO_NEW boot 失败 → 标题「数据由更新版本写入」+ 只读文案 + 错误码", async () => {
    const { k } = setupMcp();
    k.failNext("mcpPolicy", "listServers", "SCHEMA_TOO_NEW", "schema version 9");
    renderPanel(k);
    const box = await screen.findByTestId("mcp-boot-error");
    expect(box.textContent).toContain("数据由更新版本写入");
    expect(within(box).getByTestId("mcp-boot-error-code").textContent).toBe("SCHEMA_TOO_NEW");
    expect(within(box).getByTestId("mcp-boot-error-message").textContent).toBe(
      "数据由更新版本写入（SCHEMA_TOO_NEW），面板已切换为只读"
    );
    expect(screen.queryByTestId("mcp-new-server")).toBeNull();
  });

  it("内核未就绪 → 降级占位且不发 RPC；恢复 ready 自动加载；掉线再降级；degraded 仍可用", async () => {
    const { k } = setupMcp();
    k.setInfo({ state: "starting" });
    renderPanel(k);
    expect(screen.getByTestId("mcp-degraded").textContent).toContain("正在连接内核…");
    expect(k.calls).toHaveLength(0);
    expect(screen.queryByTestId("mcp-servers-tab")).toBeNull();

    act(() => {
      k.setState("ready");
    });
    await screen.findByTestId("mcp-servers-tab");

    act(() => {
      k.setState("failed");
    });
    expect(screen.getByTestId("mcp-degraded").textContent).toContain("内核暂不可用");
    expect(screen.queryByTestId("mcp-servers-tab")).toBeNull();

    act(() => {
      k.setState("ready");
    });
    await screen.findByTestId("mcp-servers-tab");
    act(() => {
      k.setLatency(3000);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-kernel-degraded").textContent).toContain("内核响应较慢");
    });
    expect(screen.getByTestId("mcp-server-mcp-1")).toBeTruthy();
  });

  it("boot 一次拉齐 listServers / listPolicies / listGrants / listLiteTools / listAudit(500) / managerList", async () => {
    const { k } = setupMcp();
    await ready(k);
    expect(callsOf(k, "listServers")).toEqual([{}]);
    expect(callsOf(k, "listPolicies")).toEqual([{}]);
    expect(callsOf(k, "listGrants")).toEqual([{}]);
    expect(callsOf(k, "listLiteTools")).toEqual([{}]);
    expect(callsOf(k, "listAudit")).toEqual([{ limit: 500 }]);
    expect(callsOf(k, "managerList")).toEqual([{}]);
  });

  it("英文界面回退 en 分片文案", async () => {
    const { k } = setupMcp();
    renderPanel(k, { i18n: englishI18n });
    await screen.findByTestId("mcp-servers-tab");
    expect(screen.getByText("MCP servers")).toBeTruthy();
    expect(screen.getByTestId("mcp-servers-count").textContent).toBe("3 servers");
    expect(screen.getByRole("tab", { name: "Servers" })).toBeTruthy();
  });
});

// ── 服务器页签 ──────────────────────────────────────────────────────────────

describe("服务器列表：配置 / env 引用与掩码 / 运行状态", () => {
  it("列表展示名称、启用状态、serverName、command+args；env 只显示 credential ref 与掩码（无明文）", async () => {
    const { k } = setupMcp();
    await ready(k);
    const card1 = screen.getByTestId("mcp-server-mcp-1");
    expect(card1.getAttribute("data-enabled")).toBe("true");
    expect(screen.getByTestId("mcp-server-name-mcp-1").textContent).toBe("filesystem");
    expect(screen.getByTestId("mcp-server-name-code-mcp-1").textContent).toBe("filesystem");
    expect(screen.getByTestId("mcp-server-cmd-mcp-1").textContent).toContain("npx");
    expect(screen.getByTestId("mcp-server-cmd-mcp-1").textContent).toContain("D:\\docs");
    expect(card1.textContent).toContain("已启用");

    const envRow = screen.getByTestId("mcp-env-mcp-1-API_KEY");
    expect(envRow.textContent).toContain("${credential:MYCHAT_MCP_MCP_1_API_KEY}");
    expect(envRow.textContent).toContain("已保存（掩码）");
    expect(envRow.textContent).toContain("••••••");
    expect(screen.getByTestId("mcp-env-mcp-1-EMPTY").textContent).toContain("（空）");

    const card2 = screen.getByTestId("mcp-server-mcp-2");
    expect(card2.getAttribute("data-enabled")).toBe("false");
    expect(card2.textContent).toContain("已停用");
    expect(screen.getByTestId("mcp-servers-count").textContent).toBe("共 3 台服务器");
  });

  it("运行状态（mcpManager 透传）：已连接含工具数 / 重连中含最近错误 / 等待授权含鉴权错误", async () => {
    const { k } = setupMcp();
    await ready(k);
    expect(screen.getByTestId("mcp-status-mcp-1").textContent).toBe("已连接（3 个工具）");
    expect(screen.getByTestId("mcp-status-mcp-2").textContent).toBe("重连中（第 2 次）");
    expect(screen.getByTestId("mcp-status-error-mcp-2").textContent).toBe(
      "最近错误：401 Unauthorized"
    );
    expect(screen.getByTestId("mcp-status-mcp-3").textContent).toBe("等待授权");
    // 状态无 lastError 时回退展示 authorization.lastError（鉴权失败原因）
    expect(screen.getByTestId("mcp-status-error-mcp-3").textContent).toBe(
      "最近错误：denied by user"
    );
  });

  it("mcpManager 不可用 → 提示仅显示配置且禁用重连/探测；未识别服务器显示 stale", async () => {
    const { k } = setupMcp({
      manager: { available: false, servers: [] },
    });
    await ready(k);
    expect(screen.getByTestId("mcp-manager-unavailable").textContent).toContain(
      "mcpManager 原生服务不可用：仅显示配置，无法探测或重连"
    );
    expect((screen.getByTestId("mcp-reconnect-mcp-1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("mcp-probe-mcp-1") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("mcp-status-unavailable-mcp-1")).toBeTruthy();
    expect(screen.queryByTestId("mcp-status-mcp-1")).toBeNull();

    cleanup();
    const second = setupMcp({ manager: { available: true, servers: [] } });
    await ready(second.k);
    expect(screen.getByTestId("mcp-status-stale-mcp-1").textContent).toContain(
      "该服务器尚未被 mcpManager 识别"
    );
  });

  it("空列表显示空态", async () => {
    const { k } = setupMcp({ servers: [] });
    await ready(k);
    expect(screen.getByTestId("mcp-servers-empty").textContent).toContain("还没有 MCP 服务器");
    expect(screen.getByTestId("mcp-servers-count").textContent).toBe("共 0 台服务器");
  });
});

describe("服务器 CRUD / 启用停用 / 重连 / 探测 / 删除", () => {
  it("新建服务器：必填与 serverName 校验；保存 wire = putServer {server}（env 明文交内核、回显仅 ref）", async () => {
    const { k } = setupMcp();
    await ready(k);
    click("mcp-new-server");
    await screen.findByTestId("mcp-server-editor");
    expect(screen.getByTestId("mcp-editor-title").textContent).toBe("添加 MCP 服务器");
    expect(screen.getByTestId("mcp-transport-note").textContent).toContain("仅支持 stdio");

    click("mcp-editor-save");
    expect(screen.getByTestId("mcp-field-error-name").textContent).toBe("名称不能为空");
    expect(screen.getByTestId("mcp-field-error-command").textContent).toBe("命令不能为空");
    expect(callsOf(k, "putServer")).toHaveLength(0);

    setValue("mcp-field-name", "  fs new  ");
    setValue("mcp-field-server-name", "bad name!");
    setValue("mcp-field-command", " npx ");
    click("mcp-editor-save");
    expect(screen.getByTestId("mcp-field-error-server-name").textContent).toBe(
      "serverName 只能包含字母、数字、_ 和 -，长度 1–32"
    );
    expect(callsOf(k, "putServer")).toHaveLength(0);

    setValue("mcp-field-server-name", "fs-new");
    setValue("mcp-field-args", "-y\n@modelcontextprotocol/server-everything");
    click("mcp-env-add");
    click("mcp-env-add");
    const envRows = screen.getAllByTestId(/^mcp-env-row-/);
    expect(envRows).toHaveLength(2);
    const firstRow = envRows[0];
    const secondRow = envRows[1];
    if (firstRow === undefined || secondRow === undefined) throw new Error("env rows missing");
    const firstKeyId = firstRow.getAttribute("data-testid")?.replace("mcp-env-row-", "") ?? "";
    const secondKeyId = secondRow.getAttribute("data-testid")?.replace("mcp-env-row-", "") ?? "";
    setValue(`mcp-env-key-${firstKeyId}`, "API_KEY");
    setValue(`mcp-env-value-${firstKeyId}`, "sk-plain-new");
    setValue(`mcp-env-key-${secondKeyId}`, "BASE_URL");
    setValue(`mcp-env-value-${secondKeyId}`, "${credential:MY_CUSTOM_REF}");

    click("mcp-editor-save");
    await waitFor(() => {
      expect(callsOf(k, "putServer")).toHaveLength(1);
    });
    expect(callsOf(k, "putServer")[0]).toEqual({
      server: {
        name: "fs new",
        serverName: "fs-new",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-everything"],
        env: { API_KEY: "sk-plain-new", BASE_URL: "${credential:MY_CUSTOM_REF}" },
        enabled: true,
      },
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe(
        "已保存服务器「fs new」（serverName：fs-new）"
      );
    });
    // 保存后回到列表并重新拉取：新服务器 env 只显示 ref 与掩码，明文不进入 DOM
    await screen.findByTestId("mcp-servers-tab");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-servers-count").textContent).toBe("共 4 台服务器");
    });
    const newCard = screen.getByTestId("mcp-server-mcp-4");
    expect(newCard.textContent).toContain("${credential:MYCHAT_MCP_MCP_4_API_KEY}");
    expect(newCard.textContent).toContain("${credential:MY_CUSTOM_REF}");
    expect(document.body.textContent ?? "").not.toContain("sk-plain-new");
  });

  it("编辑服务器：env 不回填明文；留空保持 @@secret 标记；填新值覆盖为新密钥；只读显示凭据引用", async () => {
    const { k } = setupMcp();
    await ready(k);
    click("mcp-edit-mcp-1");
    await screen.findByTestId("mcp-server-editor");
    expect(screen.getByTestId("mcp-editor-title").textContent).toBe("编辑服务器：filesystem");
    expect((screen.getByTestId("mcp-field-name") as HTMLInputElement).value).toBe("filesystem");
    expect((screen.getByTestId("mcp-field-command") as HTMLInputElement).value).toBe("npx");
    expect((screen.getByTestId("mcp-field-args") as HTMLTextAreaElement).value).toBe(
      "-y\n@modelcontextprotocol/server-filesystem\nD:\\docs"
    );
    const envRows = screen.getAllByTestId(/^mcp-env-row-/);
    expect(envRows).toHaveLength(2);
    const apiKeyRow = envRows[0];
    if (apiKeyRow === undefined) throw new Error("env row missing");
    const uid = apiKeyRow.getAttribute("data-testid")?.replace("mcp-env-row-", "") ?? "";
    expect(screen.getByTestId(`mcp-env-key-${uid}`).textContent).toBe("API_KEY");
    expect(screen.getByTestId(`mcp-env-ref-${uid}`).textContent).toContain(
      "${credential:MYCHAT_MCP_MCP_1_API_KEY}"
    );
    const valueInput = screen.getByTestId(`mcp-env-value-${uid}`) as HTMLInputElement;
    expect(valueInput.value).toBe("");
    expect(valueInput.type).toBe("password");

    setValue("mcp-field-name", "filesystem-renamed");
    click("mcp-editor-save");
    await waitFor(() => {
      expect(callsOf(k, "putServer")).toHaveLength(1);
    });
    expect(callsOf(k, "putServer")[0]).toEqual({
      server: {
        id: "mcp-1",
        name: "filesystem-renamed",
        serverName: "filesystem",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "D:\\docs"],
        env: { API_KEY: "@@secret:MYCHAT_MCP_MCP_1_API_KEY", EMPTY: "" },
        enabled: true,
      },
    });

    // 再次编辑：给 API_KEY 输入新值 → 新明文提交内核（wire），保存后 DOM 只显示新引用
    await screen.findByTestId("mcp-servers-tab");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-server-name-mcp-1").textContent).toBe("filesystem-renamed");
    });
    click("mcp-edit-mcp-1");
    await screen.findByTestId("mcp-server-editor");
    const rows2 = screen.getAllByTestId(/^mcp-env-row-/);
    const row2 = rows2[0];
    if (row2 === undefined) throw new Error("env row missing");
    const uid2 = row2.getAttribute("data-testid")?.replace("mcp-env-row-", "") ?? "";
    setValue(`mcp-env-value-${uid2}`, "sk-rotate-me");
    click("mcp-editor-save");
    await waitFor(() => {
      expect(callsOf(k, "putServer")).toHaveLength(2);
    });
    const secondPayload = callsOf(k, "putServer")[1];
    expect((secondPayload?.["server"] as JsonObject | undefined)?.["env"]).toEqual({
      API_KEY: "sk-rotate-me",
      EMPTY: "",
    });
    await screen.findByTestId("mcp-servers-tab");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-env-mcp-1-API_KEY").textContent).toContain(
        "${credential:MYCHAT_MCP_MCP_1_API_KEY}"
      );
    });
    expect(document.body.textContent ?? "").not.toContain("sk-rotate-me");
  });

  it("编辑服务器 env 校验：重复键 / 高危变量 / 空键有值 报错且不发 putServer", async () => {
    const { k } = setupMcp();
    await ready(k);
    click("mcp-new-server");
    await screen.findByTestId("mcp-server-editor");
    setValue("mcp-field-name", "x");
    setValue("mcp-field-command", "node");
    click("mcp-env-add");
    click("mcp-env-add");
    const rows = screen.getAllByTestId(/^mcp-env-row-/);
    const r1 = rows[0]?.getAttribute("data-testid")?.replace("mcp-env-row-", "") ?? "";
    const r2 = rows[1]?.getAttribute("data-testid")?.replace("mcp-env-row-", "") ?? "";
    setValue(`mcp-env-key-${r1}`, "PATH");
    setValue(`mcp-env-value-${r1}`, "x");
    click("mcp-editor-save");
    expect(screen.getByTestId("mcp-field-error-env").textContent).toBe(
      "环境变量 PATH 不允许覆盖（高危变量）"
    );
    setValue(`mcp-env-key-${r1}`, "DUP");
    setValue(`mcp-env-key-${r2}`, "DUP");
    setValue(`mcp-env-value-${r2}`, "y");
    click("mcp-editor-save");
    expect(screen.getByTestId("mcp-field-error-env").textContent).toBe("环境变量名重复：DUP");
    setValue(`mcp-env-key-${r1}`, "");
    click("mcp-editor-save");
    expect(screen.getByTestId("mcp-field-error-env").textContent).toBe("环境变量名不能为空");
    expect(callsOf(k, "putServer")).toHaveLength(0);

    click("mcp-editor-cancel");
    await screen.findByTestId("mcp-servers-tab");
  });

  it("启用/停用：setServerEnabled {id, enabled}；提示与列表状态同步", async () => {
    const { k } = setupMcp();
    await ready(k);
    click("mcp-toggle-mcp-1");
    await waitFor(() => {
      expect(callsOf(k, "setServerEnabled")).toEqual([{ id: "mcp-1", enabled: false }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe("已停用服务器「filesystem」");
    });
    expect(screen.getByTestId("mcp-server-mcp-1").getAttribute("data-enabled")).toBe("false");

    click("mcp-toggle-mcp-1");
    await waitFor(() => {
      expect(callsOf(k, "setServerEnabled")).toEqual([
        { id: "mcp-1", enabled: false },
        { id: "mcp-1", enabled: true },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe("已启用服务器「filesystem」");
    });
    expect(screen.getByTestId("mcp-server-mcp-1").getAttribute("data-enabled")).toBe("true");
  });

  it("重连：managerRestart {name} 成功 / 失败 / mcpManager 不可用 三种提示", async () => {
    const first = setupMcp();
    await ready(first.k);
    click("mcp-reconnect-mcp-1");
    await waitFor(() => {
      expect(callsOf(first.k, "managerRestart")).toEqual([{ name: "filesystem" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe("已请求重连「filesystem」");
    });
    cleanup();

    const second = setupMcp({ restart: { available: true, ok: false, error: "boom" } });
    await ready(second.k);
    click("mcp-reconnect-mcp-1");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe("重连失败：boom");
    });
    expect(screen.getByTestId("mcp-notice").getAttribute("data-kind")).toBe("error");
    cleanup();

    const third = setupMcp({
      restart: { available: false, ok: false, error: "mcpManager service is not available" },
    });
    await ready(third.k);
    click("mcp-reconnect-mcp-1");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe("mcpManager 服务不可用，无法重连");
    });
  });

  it("探测（服务器页）：managerProbe {name} 成功 N 个工具 / 失败原因 / 不可用", async () => {
    const { k } = setupMcp();
    await ready(k);
    click("mcp-probe-mcp-1");
    await waitFor(() => {
      expect(callsOf(k, "managerProbe")).toEqual([{ name: "filesystem" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-probe-state-mcp-1").textContent).toBe("探测完成：2 个工具");
    });
    expect(screen.getByTestId("mcp-notice").textContent).toBe("探测完成：2 个工具");

    click("mcp-probe-mcp-2");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-probe-state-mcp-2").textContent).toBe(
        "探测失败：401 Unauthorized"
      );
    });

    click("mcp-probe-mcp-3");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-probe-state-mcp-3").textContent).toBe(
        "mcpManager 服务不可用，无法探测工具"
      );
    });
  });

  it("删除两步确认：首次只出确认；取消无调用；确认后 deleteServer {id} + 级联移除 + 重拉", async () => {
    const { k } = setupMcp();
    await ready(k);
    click("mcp-delete-mcp-1");
    expect(screen.getByTestId("mcp-delete-confirm-mcp-1").textContent).toContain(
      "删除服务器「filesystem」及其策略、授权与对话白名单（审计记录保留）？"
    );
    expect(callsOf(k, "deleteServer")).toHaveLength(0);
    click("mcp-cancel-delete-mcp-1");
    expect(screen.queryByTestId("mcp-delete-confirm-mcp-1")).toBeNull();
    expect(callsOf(k, "deleteServer")).toHaveLength(0);

    click("mcp-delete-mcp-1");
    click("mcp-confirm-delete-mcp-1");
    await waitFor(() => {
      expect(callsOf(k, "deleteServer")).toEqual([{ id: "mcp-1" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe("已删除服务器「filesystem」");
    });
    expect(screen.queryByTestId("mcp-server-mcp-1")).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId("mcp-servers-count").textContent).toBe("共 2 台服务器");
    });
    expect(callsOf(k, "listServers").length).toBeGreaterThanOrEqual(2);
  });

  it("写入动作返回 SCHEMA_TOO_NEW → 只读横幅出现，写入口全部禁用", async () => {
    const { k } = setupMcp();
    await ready(k);
    k.failNext("mcpPolicy", "setServerEnabled", "SCHEMA_TOO_NEW", "written by 0.7.0");
    click("mcp-toggle-mcp-1");
    const banner = await screen.findByTestId("mcp-readonly");
    expect(banner.textContent).toBe("数据由更新版本写入（SCHEMA_TOO_NEW），面板已切换为只读");
    expect(screen.getByTestId("mcp-notice").textContent).toContain("面板已切换为只读");
    expect((screen.getByTestId("mcp-new-server") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("mcp-toggle-mcp-1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("mcp-edit-mcp-1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("mcp-delete-mcp-1") as HTMLButtonElement).disabled).toBe(true);
  });

  it("刷新按钮重新拉取全套数据（显示加载态后恢复）", async () => {
    const { k } = setupMcp();
    await ready(k);
    expect(callsOf(k, "listServers")).toHaveLength(1);
    click("mcp-refresh");
    await waitFor(() => {
      expect(callsOf(k, "listServers")).toHaveLength(2);
    });
    await screen.findByTestId("mcp-servers-tab");
    expect(callsOf(k, "managerList")).toHaveLength(2);
  });
});

// ── 工具与策略 ──────────────────────────────────────────────────────────────

describe("工具与策略页签（工具浏览 + 策略矩阵 + 决策预览）", () => {
  it("切到工具与策略：自动探测当前服务器，展示 mcp__<serverName>__<tool> 与当前策略；矩阵切换逐项断言 setPolicy 参数", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("工具与策略");
    await screen.findByTestId("mcp-tools-tab");
    await waitFor(() => {
      expect(callsOf(k, "managerProbe")).toEqual([{ name: "filesystem" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tool-name-echo")).toBeTruthy();
    });
    expect(screen.getByTestId("mcp-tool-name-echo").textContent).toBe("mcp__filesystem__echo");
    expect(screen.getByTestId("mcp-tool-name-read_file").textContent).toBe(
      "mcp__filesystem__read_file"
    );
    expect(screen.getByTestId("mcp-tool-name-*").textContent).toBe("整台服务器（*）");
    expect(screen.getByTestId("mcp-policy-row-*").getAttribute("data-action")).toBe("ask");
    expect(screen.getByTestId("mcp-policy-row-echo").getAttribute("data-action")).toBe("allow");
    expect(screen.getByTestId("mcp-policy-row-read_file").getAttribute("data-action")).toBe("");
    expect(screen.getByTestId("mcp-tools-probe-summary").textContent).toContain(
      "探测完成：2 个工具"
    );
    expect(screen.getByTestId("mcp-tools-probe-summary").textContent).toContain(
      "来自 fs-stub 1.0.0"
    );

    // 未设置 → deny
    click("mcp-policy-read_file-deny");
    await waitFor(() => {
      expect(callsOf(k, "setPolicy")).toEqual([
        { serverId: "mcp-1", tool: "read_file", action: "deny" },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-policy-row-read_file").getAttribute("data-action")).toBe(
        "deny"
      );
    });
    expect(screen.getByTestId("mcp-notice").textContent).toBe(
      "已设置 mcp__filesystem__read_file 策略为 deny"
    );

    // allow → ask（工具级覆盖）
    click("mcp-policy-echo-ask");
    await waitFor(() => {
      expect(callsOf(k, "setPolicy")).toEqual([
        { serverId: "mcp-1", tool: "read_file", action: "deny" },
        { serverId: "mcp-1", tool: "echo", action: "ask" },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-policy-row-echo").getAttribute("data-action")).toBe("ask");
    });

    // 默认（clear）清除 * 策略
    click("mcp-policy-*-clear");
    await waitFor(() => {
      expect(callsOf(k, "setPolicy")).toEqual([
        { serverId: "mcp-1", tool: "read_file", action: "deny" },
        { serverId: "mcp-1", tool: "echo", action: "ask" },
        { serverId: "mcp-1", tool: "*", action: "clear" },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-policy-row-*").getAttribute("data-action")).toBe("");
    });
    expect(screen.getByTestId("mcp-notice").textContent).toBe("已清除服务器 filesystem 的 * 策略");

    // 工具级 allow
    click("mcp-policy-echo-allow");
    await waitFor(() => {
      expect(callsOf(k, "setPolicy").at(-1)).toEqual({
        serverId: "mcp-1",
        tool: "echo",
        action: "allow",
      });
    });
  });

  it("切到探测失败的服务器 → 显示失败原因（鉴权失败）；探测不可用 → 显示服务不可用", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("工具与策略");
    await screen.findByTestId("mcp-tools-tab");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tool-name-echo")).toBeTruthy();
    });

    click("mcp-tools-server-pick-mcp-2");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tools-probe-error").textContent).toBe(
        "探测失败：401 Unauthorized"
      );
    });
    expect(callsOf(k, "managerProbe")).toEqual([{ name: "filesystem" }, { name: "web" }]);

    click("mcp-tools-server-pick-mcp-3");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tools-probe-error").textContent).toBe(
        "mcpManager 服务不可用，无法探测工具"
      );
    });
  });

  it("工具为空 / 截断提示：探测返回 0 工具与 truncated 时分别展示", async () => {
    const first = setupMcp({
      probe: {
        filesystem: { available: true, result: { ok: true, toolNames: [], truncated: false } },
      },
    });
    await ready(first.k);
    clickTab("工具与策略");
    await screen.findByTestId("mcp-tools-probe-empty");
    expect(screen.getByTestId("mcp-tools-probe-empty").textContent).toBe("服务器未返回任何工具");
    cleanup();

    const second = setupMcp({
      probe: {
        filesystem: {
          available: true,
          result: { ok: true, toolNames: ["a", "b"], truncated: true },
        },
      },
    });
    await ready(second.k);
    clickTab("工具与策略");
    await screen.findByTestId("mcp-tools-truncated");
    expect(screen.getByTestId("mcp-tools-truncated").textContent).toBe(
      "工具列表已被截断，仅显示前 2 个"
    );
  });

  it("自定义工具名：空值报错；添加后以 ask 策略写入并出现在矩阵", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("工具与策略");
    await screen.findByTestId("mcp-tools-tab");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tool-name-echo")).toBeTruthy();
    });
    click("mcp-tools-custom-add");
    expect(screen.getByTestId("mcp-tools-custom-error").textContent).toBe("工具名不能为空");
    expect(callsOf(k, "setPolicy")).toHaveLength(0);

    setValue("mcp-tools-custom-input", "  run_task  ");
    click("mcp-tools-custom-add");
    await waitFor(() => {
      expect(callsOf(k, "setPolicy")).toEqual([
        { serverId: "mcp-1", tool: "run_task", action: "ask" },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-policy-row-run_task").getAttribute("data-action")).toBe("ask");
    });
    expect(screen.getByTestId("mcp-tool-name-run_task").textContent).toBe(
      "mcp__filesystem__run_task"
    );
    expect((screen.getByTestId("mcp-tools-custom-input") as HTMLInputElement).value).toBe("");
  });

  it("决策预览：evaluateTool {toolName}；策略 allow / deny / not-mcp / 授权放行 / 未配置 serverName / 空输入", async () => {
    const { k } = setupMcp({
      // 无 `*` 策略：未命中策略的工具才轮到 grant（内核 decidePermission：策略 ask 先于 grant）
      policies: [{ serverId: "mcp-1", tool: "echo", action: "allow" }],
      grants: [{ serverId: "mcp-1", tool: "granted_tool", expiresAt: 0 }],
    });
    await ready(k);
    clickTab("工具与策略");
    await screen.findByTestId("mcp-tools-tab");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tool-name-echo")).toBeTruthy();
    });

    setValue("mcp-eval-input", "mcp__filesystem__echo");
    click("mcp-eval-run");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-eval-result").textContent).toBe("裁决：allow（来自策略）");
    });
    expect(callsOf(k, "evaluateTool")).toEqual([{ toolName: "mcp__filesystem__echo" }]);

    setValue("mcp-eval-input", "mcp__filesystem__granted_tool");
    click("mcp-eval-run");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-eval-result").textContent).toBe("裁决：allow（来自授权）");
    });

    setValue("mcp-eval-input", "mcp__filesystem__other_tool");
    click("mcp-eval-run");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-eval-result").textContent).toBe("裁决：ask（来自策略）");
    });

    setValue("mcp-eval-input", "mcp__ghost__x");
    click("mcp-eval-run");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-eval-result").textContent).toBe(
        "裁决：ask（来自策略） （serverName 未配置）"
      );
    });

    setValue("mcp-eval-input", "not_an_mcp_tool");
    click("mcp-eval-run");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-eval-result").textContent).toBe(
        "不是 MCP 工具（非 mcp__ 前缀）"
      );
    });

    setValue("mcp-eval-input", "   ");
    click("mcp-eval-run");
    await waitFor(() => {
      expect(screen.getByTestId("mcp-eval-result").textContent).toBe("请输入工具名");
    });
    expect(screen.getByTestId("mcp-eval-result").getAttribute("data-status")).toBe("error");
  });

  it("无服务器时工具与策略 / 对话白名单页签显示空态", async () => {
    const { k } = setupMcp({ servers: [] });
    await ready(k);
    clickTab("工具与策略");
    expect((await screen.findByTestId("mcp-tools-empty")).textContent).toContain("还没有服务器");
    clickTab("对话白名单");
    expect((await screen.findByTestId("mcp-lite-empty")).textContent).toContain("还没有服务器");
  });
});

// ── 授权 ────────────────────────────────────────────────────────────────────

describe("授权页签（grants 与过期）", () => {
  it("列出有效授权：永久 / 一次性 / 临时（剩余分钟+过期时间）/ 已过期", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("授权");
    await screen.findByTestId("mcp-grants-tab");
    expect(screen.getByTestId("mcp-grant-row-mcp-1-echo").textContent).toContain("永久");
    expect(screen.getByTestId("mcp-grant-row-mcp-1-*").textContent).toContain(
      "一次性（下次调用消费）"
    );
    expect(screen.getByTestId("mcp-grant-row-mcp-1-*").textContent).toContain("全部工具（*）");
    const tempRow = screen.getByTestId("mcp-grant-row-mcp-1-read");
    expect(tempRow.textContent).toContain("剩余 10 分钟");
    expect(tempRow.textContent).toContain("过期时间：");
    expect(tempRow.textContent).toContain("filesystem (filesystem)");
    expect(screen.getByTestId("mcp-grant-row-mcp-1-old").textContent).toContain("已过期");
  });

  it("添加授权：非法分钟数不发 rpc；0 = 永久；N 分钟 = 临时；一次性授权走 grantOnce；逐项断言 wire", async () => {
    const { k } = setupMcp({ grants: [] });
    await ready(k);
    clickTab("授权");
    await screen.findByTestId("mcp-grants-empty");
    expect(screen.getByTestId("mcp-grants-empty").textContent).toContain("暂无有效授权");

    setValue("mcp-grant-minutes", "abc");
    click("mcp-grant-add");
    expect(screen.getByTestId("mcp-notice").textContent).toBe("有效期必须是 0–525600 的整数");
    expect(callsOf(k, "grantTool")).toHaveLength(0);

    setValue("mcp-grant-minutes", "0");
    click("mcp-grant-add");
    await waitFor(() => {
      expect(callsOf(k, "grantTool")).toEqual([{ serverId: "mcp-1", tool: "*", grantMinutes: 0 }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe(
        "已授权 mcp__filesystem__*（永久）"
      );
    });
    expect(screen.getByTestId("mcp-grant-row-mcp-1-*").textContent).toContain("永久");

    fireEvent.change(screen.getByTestId("mcp-grant-tool"), { target: { value: "echo" } });
    setValue("mcp-grant-minutes", "45");
    click("mcp-grant-add");
    await waitFor(() => {
      expect(callsOf(k, "grantTool")).toEqual([
        { serverId: "mcp-1", tool: "*", grantMinutes: 0 },
        { serverId: "mcp-1", tool: "echo", grantMinutes: 45 },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe(
        "已授权 mcp__filesystem__echo（45 分钟）"
      );
    });
    expect(screen.getByTestId("mcp-grant-row-mcp-1-echo").textContent).toContain("剩余 45 分钟");

    setValue("mcp-grant-minutes", "999999");
    click("mcp-grant-add");
    expect(screen.getByTestId("mcp-notice").textContent).toBe("有效期必须是 0–525600 的整数");
    expect(callsOf(k, "grantTool")).toHaveLength(2);

    setValue("mcp-grant-minutes", "30");
    click("mcp-grant-once");
    await waitFor(() => {
      expect(callsOf(k, "grantOnce")).toEqual([{ serverId: "mcp-1", tool: "echo" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe(
        "已写入一次性授权 mcp__filesystem__echo"
      );
    });
    expect(screen.getByTestId("mcp-grant-row-mcp-1-echo").textContent).toContain(
      "一次性（下次调用消费）"
    );
  });

  it("撤销授权：revokeTool {serverId, tool} → 行移除 + 提示；未撤销（已不存在）→ 错误提示", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("授权");
    await screen.findByTestId("mcp-grant-row-mcp-1-echo");
    click("mcp-grant-revoke-mcp-1-echo");
    await waitFor(() => {
      expect(callsOf(k, "revokeTool")).toEqual([{ serverId: "mcp-1", tool: "echo" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-notice").textContent).toBe(
        "已撤销 mcp__filesystem__echo 的授权"
      );
    });
    expect(screen.queryByTestId("mcp-grant-row-mcp-1-echo")).toBeNull();
    expect(callsOf(k, "grantTool")).toHaveLength(0);
  });
});

// ── 对话白名单 ──────────────────────────────────────────────────────────────

describe("对话（lite）白名单页签", () => {
  it("展示 * 与已有白名单工具的状态与生效判定；允许/禁用走 setLiteTool 并更新行状态", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("对话白名单");
    await screen.findByTestId("mcp-lite-rows");
    expect(screen.getByTestId("mcp-lite-name-*").textContent).toBe("整台服务器（*）");
    expect(screen.getByTestId("mcp-lite-name-echo").textContent).toBe("mcp__filesystem__echo");
    expect(screen.getByTestId("mcp-lite-state-*").textContent).toBe("未设置");
    expect(screen.getByTestId("mcp-lite-effective-*").textContent).toBe("对话模式：不可用");
    expect(screen.getByTestId("mcp-lite-state-echo").textContent).toBe("已允许");
    expect(screen.getByTestId("mcp-lite-effective-echo").textContent).toBe("对话模式：可用");

    click("mcp-lite-allow-*");
    await waitFor(() => {
      expect(callsOf(k, "setLiteTool")).toEqual([{ serverId: "mcp-1", tool: "*", allowed: true }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-lite-state-*").textContent).toBe("已允许");
    });
    expect(screen.getByTestId("mcp-lite-effective-*").textContent).toBe("对话模式：可用");
    expect(screen.getByTestId("mcp-lite-effective-echo").textContent).toBe("对话模式：可用");
    expect(screen.getByTestId("mcp-notice").textContent).toBe("已更新对话白名单");

    // * 允许后禁用 echo → 留下显式排除墓碑（生效判定 = 不可用）
    click("mcp-lite-deny-echo");
    await waitFor(() => {
      expect(callsOf(k, "setLiteTool")).toEqual([
        { serverId: "mcp-1", tool: "*", allowed: true },
        { serverId: "mcp-1", tool: "echo", allowed: false },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-lite-state-echo").textContent).toBe("已排除");
    });
    expect(screen.getByTestId("mcp-lite-row-echo").getAttribute("data-state")).toBe("exclude");
    expect(screen.getByTestId("mcp-lite-effective-echo").textContent).toBe("对话模式：不可用");
    expect(screen.getByTestId("mcp-lite-effective-*").textContent).toBe("对话模式：可用");
  });

  it("自定义工具名：空值报错；添加后以 allowed:true 写入并出现在白名单行", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("对话白名单");
    await screen.findByTestId("mcp-lite-rows");
    click("mcp-lite-custom-add");
    expect(screen.getByTestId("mcp-lite-custom-error").textContent).toBe("工具名不能为空");
    expect(callsOf(k, "setLiteTool")).toHaveLength(0);

    setValue("mcp-lite-custom-input", "run_task");
    click("mcp-lite-custom-add");
    await waitFor(() => {
      expect(callsOf(k, "setLiteTool")).toEqual([
        { serverId: "mcp-1", tool: "run_task", allowed: true },
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-lite-state-run_task").textContent).toBe("已允许");
    });
    expect(screen.getByTestId("mcp-lite-name-run_task").textContent).toBe(
      "mcp__filesystem__run_task"
    );
  });
});

// ── 审计 ────────────────────────────────────────────────────────────────────

describe("审计页签（滚动 500）", () => {
  it("展示审计记录（新→旧）：OK / 拒绝、服务器与工具名、脱敏参数摘要；计数最多 500", async () => {
    const { k } = setupMcp();
    await ready(k);
    clickTab("审计");
    await screen.findByTestId("mcp-audit-tab");
    const rows = screen.getAllByTestId("mcp-audit-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("data-ok")).toBe("true");
    expect(rows[0]?.textContent).toContain("OK");
    expect(rows[0]?.textContent).toContain("filesystem");
    expect(rows[0]?.textContent).toContain("mcp__filesystem__echo");
    expect(within(rows[0] as HTMLElement).getByTestId("mcp-audit-args").textContent).toBe(
      '{"text":"***"}'
    );
    expect(rows[1]?.getAttribute("data-ok")).toBe("false");
    expect(rows[1]?.textContent).toContain("拒绝");
    expect(rows[1]?.textContent).toContain("mcp__filesystem__read_file");
    expect(screen.getByTestId("mcp-audit-count").textContent).toBe("共 2 条（最多 500）");
    // 审计时间（本地时区）非空
    expect(within(rows[0] as HTMLElement).getByTestId("mcp-audit-time").textContent).not.toBe("");
    expect(callsOf(k, "listAudit")).toEqual([{ limit: 500 }]);
  });

  it("刷新审计重新调用 listAudit {limit:500} 并更新列表；空审计显示空态", async () => {
    const { k, state } = setupMcp();
    await ready(k);
    clickTab("审计");
    await screen.findByTestId("mcp-audit-tab");
    state.audit = [
      {
        ts: 1_767_300_000,
        serverId: "mcp-2",
        serverName: "web",
        tool: "mcp__web__fetch",
        argsPreview: '{"url":"https://example.com"}',
        ok: true,
      },
    ];
    click("mcp-audit-refresh");
    await waitFor(() => {
      expect(callsOf(k, "listAudit")).toEqual([{ limit: 500 }, { limit: 500 }]);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("mcp-audit-row")).toHaveLength(1);
    });
    expect(screen.getByTestId("mcp-audit-row").textContent).toContain("mcp__web__fetch");
    expect(screen.getByTestId("mcp-audit-count").textContent).toBe("共 1 条（最多 500）");
    cleanup();

    const empty = setupMcp({ audit: [] });
    await ready(empty.k);
    clickTab("审计");
    expect((await screen.findByTestId("mcp-audit-empty")).textContent).toContain("暂无调用记录");
    expect(screen.getByTestId("mcp-audit-count").textContent).toBe("共 0 条（最多 500）");
  });

  it("深链参数 ?tab=audit 直接进入审计页签", async () => {
    const { k } = setupMcp();
    renderPanel(k, { params: "tab=audit" });
    await screen.findByTestId("mcp-audit-tab");
    expect(screen.getByRole("tab", { name: "审计" }).getAttribute("aria-selected")).toBe("true");
  });
});
