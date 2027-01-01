// @vitest-environment jsdom
// tests/plugins/v3-sandbox.test.ts — v3 UI 半沙箱宿主 + postMessage 协议 + S10（可注入 postMessage 桩，不依赖真 iframe 渲染）。
// 覆盖：srcdoc/CSP/sandbox 属性、init/ready 握手、白名单 RPC 放行、未声明 ns / 只读越权被拒 + 记 audit、
//       宿主能力 host:*、storage:kv（经 kernel plugins/kv*）、settings:kv（经 kernel presets/*）、net:fetch + net-fetch 审计、
//       unmount dispose、以及沙箱客户端引导（bootstrap）与宿主端的**进程内真实往返**（S10 结论的实证载体）。

import { describe, expect, it } from "vitest";
import { createMockKernel } from "@/test/mockKernel";
import { createAuditTrail } from "@/plugins/v3/audit";
import { sandboxBootstrap, type SandboxEnv, type SandboxBoot } from "@/plugins/v3/bootstrap";
import {
  buildSandboxSrcdoc,
  SANDBOX_DOC_CSP,
  SANDBOX_IFRAME_SANDBOX,
  mcpluginEntryUrl,
} from "@/plugins/v3/iframe";
import {
  V3SandboxHost,
  type SandboxFrame,
  type SandboxFrameFactory,
  type SandboxFrameOptions,
} from "@/plugins/v3/sandbox";
import { makeRpcRequest, parseSandboxMessage, V3_PROTOCOL } from "@/plugins/v3/protocol";
import type { V3Manifest } from "@/plugins/v3/manifest";
import type { PanelHostApi } from "@/host/types";
import { createMockHost } from "@/test/mockHost";

function manifestOf(id: string, permissions: string[], uiEntry = "ui/index.js"): V3Manifest {
  return {
    schemaVersion: 3,
    id,
    name: "Test Plugin",
    version: "1.0.0",
    engines: { mychat: ">=0.6.0 <0.7.0" },
    permissions,
    ui: {
      entry: uiEntry,
      contributes: {
        panels: [{ id: `${id}-panel` }],
        settingsPages: [],
        commands: [],
        palette: false,
      },
    },
  };
}

interface FakeFrame extends SandboxFrame {
  opts: SandboxFrameOptions;
  posted: unknown[];
  removed: boolean;
  emit(data: unknown): void;
}

function makeFakeFrameFactory(): { factory: SandboxFrameFactory; frames: FakeFrame[] } {
  const frames: FakeFrame[] = [];
  const factory: SandboxFrameFactory = {
    create(opts, onMessage) {
      const frame: FakeFrame = {
        opts,
        posted: [],
        removed: false,
        postMessage(message) {
          frame.posted.push(message);
        },
        remove() {
          frame.removed = true;
        },
        emit(data) {
          onMessage(data);
        },
      };
      frames.push(frame);
      return frame;
    },
  };
  return { factory, frames };
}

function lastResult(frame: FakeFrame, callId: string): Record<string, unknown> | undefined {
  for (let i = frame.posted.length - 1; i >= 0; i -= 1) {
    const msg = frame.posted[i] as Record<string, unknown>;
    if (msg["type"] === "result" && msg["callId"] === callId) return msg;
  }
  return undefined;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0));
}

describe("v3 sandbox srcdoc / CSP / sandbox 属性", () => {
  it("sandbox 只含 allow-scripts（无 allow-same-origin）；CSP default-src 'none' + connect-src 'none'", () => {
    expect(SANDBOX_IFRAME_SANDBOX).toBe("allow-scripts");
    expect(SANDBOX_IFRAME_SANDBOX).not.toContain("allow-same-origin");
    expect(SANDBOX_DOC_CSP).toContain("default-src 'none'");
    expect(SANDBOX_DOC_CSP).toContain("connect-src 'none'");
    expect(SANDBOX_DOC_CSP).toContain(
      "script-src 'unsafe-inline' blob: mcplugin: http://mcplugin.localhost"
    );

    const html = buildSandboxSrcdoc({
      pluginId: "com.example.notes-reader",
      entry: { kind: "mcplugin", url: mcpluginEntryUrl("com.example.notes-reader", "ui/index.js") },
      panelId: "notes-reader-panel",
    });
    expect(html).toContain('id="root"');
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("default-src &#39;none&#39;".replace(/&#39;/g, "'"));
    expect(html).toContain("sandboxBootstrap");
    expect(html).toContain("com.example.notes-reader");
    expect(html).not.toContain("allow-same-origin");
    expect(mcpluginEntryUrl("com.example.notes-reader", "ui/index.js")).toBe(
      "http://mcplugin.localhost/com.example.notes-reader/ui/index.js"
    );
  });
});

describe("v3 sandbox 宿主：白名单 RPC（postMessage 桩）", () => {
  it("mount → 发 init → ready → 状态 active；带 contributions", async () => {
    const k = createMockKernel();
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const host = new V3SandboxHost({ kernel: k.client, audit, frameFactory: factory });
    const container = document.createElement("div");
    const session = host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["kernel:notes.read"]),
        entry: "ui/index.js",
      },
      container,
      { panelId: "notes-reader-panel" }
    );
    expect(frames).toHaveLength(1);
    const frame = frames[0] as FakeFrame;
    expect(frame.opts.sandbox).toBe("allow-scripts");
    expect(frame.opts.srcdoc).toContain(
      "http://mcplugin.localhost/com.example.notes-reader/ui/index.js"
    );
    expect(session.status()).toBe("loading");
    const init = frame.posted[0] as Record<string, unknown>;
    expect(init["__mychat"]).toBe(V3_PROTOCOL);
    expect(init["type"]).toBe("init");
    expect(init["pluginId"]).toBe("com.example.notes-reader");
    expect(init["permissions"]).toEqual(["kernel:notes.read"]);
    expect(init["panelId"]).toBe("notes-reader-panel");

    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "ready",
      contributions: { panels: ["notes-reader-panel"], settingsPages: [], commands: ["refresh"] },
    });
    const info = await session.ready;
    expect(info.error).toBeUndefined();
    expect(info.contributions.panels).toEqual(["notes-reader-panel"]);
    expect(session.status()).toBe("active");
  });

  it("白名单放行：声明 kernel:notes.read → notes/list 走 kernel.rpc 并回结果", async () => {
    const k = createMockKernel();
    k.handle("notes", "list", () => ({ notes: [{ id: "n1" }], total: 2 }));
    const { factory, frames } = makeFakeFrameFactory();
    const host = new V3SandboxHost({
      kernel: k.client,
      frameFactory: factory,
      audit: createAuditTrail(),
    });
    const session = host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["kernel:notes.read"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "ready",
      contributions: { panels: [], settingsPages: [], commands: [] },
    });
    await session.ready;
    frame.emit(makeRpcRequest("c1", "notes", "list", {}));
    await flush();
    const res = lastResult(frame, "c1");
    expect(res?.["ok"]).toBe(true);
    expect(res?.["value"]).toEqual({ notes: [{ id: "n1" }], total: 2 });
    expect(k.calls.filter((c) => c.ns === "notes" && c.method === "list")).toHaveLength(1);
    expect(k.calls[0]?.args).toEqual({});
  });

  it("未声明 ns 被拒并记 audit（permission-deny）；kernel 不被调用", async () => {
    const k = createMockKernel();
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const host = new V3SandboxHost({ kernel: k.client, frameFactory: factory, audit });
    host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["kernel:notes.read"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit(makeRpcRequest("c2", "providers", "listRoutes", {}));
    await flush();
    const res = lastResult(frame, "c2");
    expect(res?.["ok"]).toBe(false);
    expect((res?.["error"] as Record<string, unknown>)["code"]).toBe("permission/denied");
    expect(k.calls).toHaveLength(0);
    const denied = audit.list({ action: "permission-deny" });
    expect(denied).toHaveLength(1);
    expect(denied[0]?.pluginId).toBe("com.example.notes-reader");
    expect(denied[0]?.actor).toBe("system");
    expect(denied[0]?.detail).toMatchObject({
      capability: "kernel:providers",
      ns: "providers",
      method: "listRoutes",
      reason: "namespace-not-declared",
    });
  });

  it("只读令牌调用写方法被拒并记 audit（reason=read-only）", async () => {
    const k = createMockKernel();
    k.handle("notes", "create", () => ({ note: { id: "x" } }));
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const host = new V3SandboxHost({ kernel: k.client, frameFactory: factory, audit });
    host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["kernel:notes.read"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit(makeRpcRequest("c3", "notes", "create", { input: { title: "x" } }));
    await flush();
    const res = lastResult(frame, "c3");
    expect(res?.["ok"]).toBe(false);
    expect((res?.["error"] as Record<string, unknown>)["code"]).toBe("permission/denied");
    expect(k.calls).toHaveLength(0);
    expect(audit.list({ action: "permission-deny" })[0]?.detail).toMatchObject({
      ns: "notes",
      method: "create",
      reason: "read-only",
    });
  });

  it("kernel 返回错误透传为 result error（保留 code）", async () => {
    const k = createMockKernel();
    k.failNext("notes", "list", "notes/not-found", "missing");
    const { factory, frames } = makeFakeFrameFactory();
    const host = new V3SandboxHost({
      kernel: k.client,
      frameFactory: factory,
      audit: createAuditTrail(),
    });
    host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["kernel:notes"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit(makeRpcRequest("c4", "notes", "list"));
    await flush();
    const res = lastResult(frame, "c4");
    expect(res?.["ok"]).toBe(false);
    expect((res?.["error"] as Record<string, unknown>)["code"]).toBe("notes/not-found");
  });

  it("storage:kv → kernel plugins/kvGet|kvSet|kvDelete|kvList（wire 顶层键 id/key/value）", async () => {
    const k = createMockKernel();
    k.handle("plugins", "kvGet", (args) => (args["key"] === "k" ? "v" : null));
    k.handle("plugins", "kvSet", () => ({
      pluginId: "com.example.notes-reader",
      key: "k",
      bytes: 10,
      quota: 1048576,
    }));
    k.handle("plugins", "kvDelete", () => ({ deleted: true }));
    k.handle("plugins", "kvList", () => ({
      keys: ["k", "k2"],
      entries: { k: "v" },
      bytes: 10,
      quota: 1048576,
    }));
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const host = new V3SandboxHost({ kernel: k.client, frameFactory: factory, audit });
    host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["storage:kv"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit({ __mychat: V3_PROTOCOL, type: "storage", callId: "s1", op: "get", key: "k" });
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "storage",
      callId: "s2",
      op: "set",
      key: "k",
      value: "v",
    });
    frame.emit({ __mychat: V3_PROTOCOL, type: "storage", callId: "s3", op: "delete", key: "k" });
    frame.emit({ __mychat: V3_PROTOCOL, type: "storage", callId: "s4", op: "list" });
    await flush();
    expect(lastResult(frame, "s1")?.["value"]).toBe("v");
    expect(lastResult(frame, "s2")?.["ok"]).toBe(true);
    expect(lastResult(frame, "s3")?.["ok"]).toBe(true);
    expect(lastResult(frame, "s4")?.["value"]).toEqual(["k", "k2"]);
    expect(k.calls.find((c) => c.method === "kvGet")?.args).toEqual({
      id: "com.example.notes-reader",
      key: "k",
    });
    expect(k.calls.find((c) => c.method === "kvSet")?.args).toEqual({
      id: "com.example.notes-reader",
      key: "k",
      value: "v",
    });
    expect(k.calls.find((c) => c.method === "kvDelete")?.args).toEqual({
      id: "com.example.notes-reader",
      key: "k",
    });
    expect(k.calls.find((c) => c.method === "kvList")?.args).toEqual({
      id: "com.example.notes-reader",
    });
    expect(audit.list()).toHaveLength(0);
  });

  it("storage:kv 未声明 → 拒绝并记 audit", async () => {
    const k = createMockKernel();
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const host = new V3SandboxHost({ kernel: k.client, frameFactory: factory, audit });
    host.mount(
      { id: "com.example.plain", manifest: manifestOf("com.example.plain", ["ui:notify"]) },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "storage",
      callId: "s5",
      op: "set",
      key: "k",
      value: "v",
    });
    await flush();
    expect(lastResult(frame, "s5")?.["ok"]).toBe(false);
    expect(k.calls).toHaveLength(0);
    expect(audit.list({ action: "permission-deny" })[0]?.detail).toMatchObject({
      capability: "storage:kv",
      op: "set",
    });
  });

  it("settings:kv → kernel presets/getSetting|putSetting（键 plugin:<id>:<key>）", async () => {
    const k = createMockKernel();
    k.handle("presets", "getSetting", () => ({
      key: "plugin:com.example.notes-reader:theme",
      kind: "plain",
      value: "dark",
      present: true,
    }));
    k.handle("presets", "putSetting", (args) => ({
      key: args["key"],
      value: args["value"],
      kind: "plain",
    }));
    const { factory, frames } = makeFakeFrameFactory();
    const host = new V3SandboxHost({
      kernel: k.client,
      frameFactory: factory,
      audit: createAuditTrail(),
    });
    host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["settings:kv"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit({ __mychat: V3_PROTOCOL, type: "settings", callId: "g1", op: "get", key: "theme" });
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "settings",
      callId: "g2",
      op: "set",
      key: "theme",
      value: "light",
    });
    await flush();
    expect(lastResult(frame, "g1")?.["value"]).toBe("dark");
    expect(lastResult(frame, "g2")?.["ok"]).toBe(true);
    expect(k.calls.find((c) => c.method === "getSetting")?.args).toEqual({
      key: "plugin:com.example.notes-reader:theme",
    });
    expect(k.calls.find((c) => c.method === "putSetting")?.args).toEqual({
      key: "plugin:com.example.notes-reader:theme",
      value: "light",
    });
  });

  it("host:* 精确令牌：host:dialog.openFile 放行；未声明的 host:clipboard 被拒并记 audit", async () => {
    const k = createMockKernel();
    const mockHost = createMockHost({ openFileResult: "/picked/file.zip" });
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const host = new V3SandboxHost({
      kernel: k.client,
      host: mockHost.host as PanelHostApi,
      frameFactory: factory,
      audit,
    });
    host.mount(
      { id: "com.example.dlg", manifest: manifestOf("com.example.dlg", ["host:dialog"]) },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "host",
      callId: "h1",
      capability: "host:dialog.openFile",
      args: { args: [{ filters: [{ name: "x", extensions: ["zip"] }] }] },
    });
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "host",
      callId: "h2",
      capability: "host:clipboard.readText",
      args: { args: [] },
    });
    await flush();
    expect(lastResult(frame, "h1")?.["ok"]).toBe(true);
    expect(lastResult(frame, "h1")?.["value"]).toBe("/picked/file.zip");
    expect(mockHost.calls.some((c) => c.api === "dialog" && c.method === "openFile")).toBe(true);
    const denied = lastResult(frame, "h2");
    expect(denied?.["ok"]).toBe(false);
    expect((denied?.["error"] as Record<string, unknown>)["code"]).toBe("permission/denied");
    expect(audit.list({ action: "permission-deny" })[0]?.detail).toMatchObject({
      capability: "host:clipboard.readText",
      token: "host:clipboard",
      reason: "not-declared",
    });
  });

  it("net:fetch：声明 origin 放行（记 net-fetch 审计）；未声明 origin 拒绝并记 permission-deny", async () => {
    const k = createMockKernel();
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const netCalls: Array<{ url: string; init?: unknown }> = [];
    const host = new V3SandboxHost({
      kernel: k.client,
      frameFactory: factory,
      audit,
      netFetch: async (url, init) => {
        netCalls.push({ url, init });
        return { status: 200, body: "ok", truncated: false };
      },
    });
    host.mount(
      {
        id: "com.example.net",
        manifest: manifestOf("com.example.net", ["net:fetch:https://api.example.com"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "net",
      callId: "n1",
      url: "https://api.example.com/v1",
      init: { method: "GET" },
    });
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "net",
      callId: "n2",
      url: "https://evil.example.com/steal",
    });
    await flush();
    const ok = lastResult(frame, "n1");
    expect(ok?.["ok"]).toBe(true);
    expect(ok?.["value"]).toEqual({ status: 200, body: "ok", truncated: false });
    expect(netCalls).toHaveLength(1);
    expect(netCalls[0]?.url).toBe("https://api.example.com/v1");
    const bad = lastResult(frame, "n2");
    expect(bad?.["ok"]).toBe(false);
    expect((bad?.["error"] as Record<string, unknown>)["code"]).toBe("permission/denied");
    const netAudit = audit.list({ action: "net-fetch" });
    expect(netAudit).toHaveLength(1);
    expect(netAudit[0]?.detail).toMatchObject({
      origin: "https://api.example.com",
      url: "https://api.example.com/v1",
    });
    const denied = audit.list({ action: "permission-deny" });
    expect(denied[0]?.detail).toMatchObject({
      capability: "net:fetch:https://evil.example.com",
      url: "https://evil.example.com/steal",
    });
  });

  it("notify / navigate：声明才放行；unmount 发 dispose 并忽略后续消息", async () => {
    const k = createMockKernel();
    const { factory, frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const toasts: string[] = [];
    const navs: string[] = [];
    const host = new V3SandboxHost({
      kernel: k.client,
      frameFactory: factory,
      audit,
      toast: (m) => toasts.push(m),
      navigate: (h) => navs.push(h),
    });
    const session = host.mount(
      {
        id: "com.example.ui",
        manifest: manifestOf("com.example.ui", ["ui:notify", "ui:navigate"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit({ __mychat: V3_PROTOCOL, type: "notify", message: "hello" });
    frame.emit({ __mychat: V3_PROTOCOL, type: "navigate", hash: "#/notes" });
    expect(toasts).toEqual(["hello"]);
    expect(navs).toEqual(["#/notes"]);
    session.unmount();
    expect(session.status()).toBe("disposed");
    expect(frame.removed).toBe(true);
    expect(frame.posted.some((m) => (m as Record<string, unknown>)["type"] === "dispose")).toBe(
      true
    );
    frame.emit(makeRpcRequest("late", "notes", "list", {}));
    await flush();
    expect(lastResult(frame, "late")).toBeUndefined();
    expect(k.calls).toHaveLength(0);
  });

  it("协议健壮性：伪造魔数 / 非对象 / 字段缺失一律忽略", async () => {
    const k = createMockKernel();
    const { factory, frames } = makeFakeFrameFactory();
    const host = new V3SandboxHost({
      kernel: k.client,
      frameFactory: factory,
      audit: createAuditTrail(),
    });
    const session = host.mount(
      {
        id: "com.example.notes-reader",
        manifest: manifestOf("com.example.notes-reader", ["kernel:notes"]),
      },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    frame.emit("garbage");
    frame.emit(null);
    frame.emit({ __mychat: "other", type: "rpc", callId: "x", ns: "notes", method: "list" });
    frame.emit({ __mychat: V3_PROTOCOL, type: "rpc", callId: "y", ns: "", method: "list" });
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "rpc",
      callId: "z",
      ns: "notes",
      method: "list",
      args: "not-object",
    });
    await flush();
    expect(k.calls).toHaveLength(0);
    expect(session.status()).toBe("loading");
    expect(
      parseSandboxMessage({
        __mychat: V3_PROTOCOL,
        type: "rpc",
        callId: "a",
        ns: "notes",
        method: "list",
      })
    ).toMatchObject({
      type: "rpc",
      ns: "notes",
      method: "list",
    });
    expect(parseSandboxMessage({ __mychat: V3_PROTOCOL, type: "unknown" })).toBeNull();
  });
});

// ──────────────────────────────────────────────────────────────────────
// S10：沙箱客户端引导（bootstrap）与宿主端的进程内真实往返（假 env + 假 frame，不渲染真 iframe）
// ──────────────────────────────────────────────────────────────────────

interface ClientHarness {
  sent: unknown[];
  env: SandboxEnv;
  root: { innerHTML: string; appended: unknown[]; appendChild(node: unknown): void };
  deliverFromHost(data: unknown): void;
}

function createClientHarness(
  boot: SandboxBoot,
  importModule: (url: string) => Promise<unknown>
): ClientHarness {
  const sent: unknown[] = [];
  const listeners: Array<(ev: { source: unknown; data: unknown }) => void> = [];
  const root = {
    innerHTML: "",
    appended: [] as unknown[],
    appendChild(node: unknown) {
      root.appended.push(node);
    },
  };
  const parent = {
    postMessage(message: unknown, _targetOrigin: string) {
      sent.push(message);
    },
  };
  class FakeBlob {
    parts: BlobPart[];
    constructor(parts: BlobPart[]) {
      this.parts = parts;
    }
  }
  const env: SandboxEnv = {
    parent,
    addEventListener(_type, listener) {
      listeners.push(listener);
    },
    document: { getElementById: (id: string) => (id === "root" ? root : null) },
    URL: { createObjectURL: () => "blob:fixture-entry", revokeObjectURL: () => undefined },
    Blob: FakeBlob as unknown as SandboxEnv["Blob"],
    importModule,
    setGlobalRegister: () => undefined,
  };
  void sandboxBootstrap(boot, env);
  return {
    sent,
    env,
    root,
    deliverFromHost(data) {
      for (const l of listeners) l({ source: parent, data });
    },
  };
}

describe("S10：bootstrap ↔ V3SandboxHost 进程内往返（消息桩）", () => {
  it("真实引导流程：init → import 入口 → activate → ready → mount 面板 → kernel.rpc 白名单往返 + storage", async () => {
    const k = createMockKernel();
    k.handle("notes", "list", () => ({ notes: [], total: 2 }));
    k.handle("plugins", "kvSet", (args) => ({
      pluginId: args["id"],
      key: args["key"],
      bytes: 8,
      quota: 1048576,
    }));
    const { frames } = makeFakeFrameFactory();
    const audit = createAuditTrail();
    const toasts: string[] = [];

    let harness: ClientHarness | null = null;
    const observed: {
      notesTotal?: unknown;
      statusText?: string;
      activated?: boolean;
      deactivated?: boolean;
      errCode?: string;
    } = {};
    const fakePlugin = {
      id: "com.example.fake",
      panels: {
        "fake-panel": {
          mount(
            _root: unknown,
            props: {
              kernel: {
                rpc: (
                  ns: string,
                  method: string,
                  args?: Record<string, unknown>
                ) => Promise<unknown>;
              };
              host: { storage: { set: (k: string, v: string) => Promise<unknown> } };
            }
          ) {
            void props.kernel.rpc("notes", "list", {}).then(
              (res) => {
                observed.notesTotal = (res as { total?: unknown }).total;
                return props.host.storage
                  .set("lastCount", String((res as { total?: unknown }).total))
                  .then(() => {
                    observed.statusText = "done";
                  })
                  .catch((err: { code?: string }) => {
                    observed.errCode = `storage:${err.code ?? ""}`;
                  });
              },
              (err: { code?: string }) => {
                observed.errCode = err.code;
              }
            );
          },
        },
      },
      commands: [{ id: "refresh", title: "Refresh" }],
      async activate(ctx: { host: { ui: { notify: (m: string) => void } } }) {
        observed.activated = true;
        ctx.host.ui.notify("activated");
      },
      deactivate() {
        observed.deactivated = true;
      },
    };

    const frameFactory: SandboxFrameFactory = {
      create(opts, onMessage) {
        const frame: FakeFrame = {
          opts,
          posted: [],
          removed: false,
          postMessage(message) {
            frame.posted.push(message);
            // 宿主 → 沙箱：交给 bootstrap 的消息监听（以 env.parent 为 source）
            harness?.deliverFromHost(message);
          },
          remove() {
            frame.removed = true;
          },
          emit(data) {
            onMessage(data);
          },
        };
        frames.push(frame);
        return frame;
      },
    };
    const wiredHost = new V3SandboxHost({
      kernel: k.client,
      frameFactory,
      audit,
      toast: (m) => toasts.push(m),
    });
    const session = wiredHost.mount(
      {
        id: "com.example.fake",
        manifest: manifestOf("com.example.fake", [
          "kernel:notes.read",
          "storage:kv",
          "ui:notify",
          "ui:navigate",
        ]),
        entry: "ui/index.js",
      },
      document.createElement("div"),
      { panelId: "fake-panel" }
    );
    const frame = frames[0] as FakeFrame;
    // 沙箱侧：boot 为 blob 回退（env.URL.createObjectURL 桩），入口模块由 importModule 桩返回 fakePlugin。
    // 客户端发出的每条消息 → 喂回宿主（frame.emit）；宿主 postMessage → 客户端（frame.postMessage 内已接线）。
    harness = createClientHarness(
      { pluginId: "com.example.fake", entry: { kind: "blob", source: "export default {}" } },
      async (url) => {
        expect(url).toBe("blob:fixture-entry");
        return { default: fakePlugin };
      }
    );
    // 把客户端发出的消息连到宿主：替换 parent.postMessage 的转发（harness.sent 已记录，这里补喂宿主）
    const origPush = harness.sent.push.bind(harness.sent);
    harness.sent.push = (...items: unknown[]): number => {
      const n = origPush(...items);
      for (const item of items) frame.emit(item);
      return n;
    };
    // 重新发一次 init（客户端监听器在 mount 之后才注册，上面那条 init 已丢失）
    frame.postMessage({
      __mychat: V3_PROTOCOL,
      type: "init",
      pluginId: "com.example.fake",
      permissions: ["kernel:notes.read", "storage:kv", "ui:notify", "ui:navigate"],
      panelId: "fake-panel",
    });

    const info = await session.ready;
    expect(info.error).toBeUndefined();
    expect(info.contributions.panels).toEqual(["fake-panel"]);
    expect(info.contributions.commands).toEqual(["refresh"]);
    expect(observed.activated).toBe(true);
    expect(toasts).toContain("activated");

    await flush();
    await flush();
    expect(observed.notesTotal).toBe(2);
    expect(observed.statusText).toBe("done");
    expect(k.calls.find((c) => c.ns === "notes" && c.method === "list")).toBeDefined();
    expect(k.calls.find((c) => c.ns === "plugins" && c.method === "kvSet")?.args).toEqual({
      id: "com.example.fake",
      key: "lastCount",
      value: "2",
    });

    session.unmount();
    expect(frame.posted.some((m) => (m as Record<string, unknown>)["type"] === "dispose")).toBe(
      true
    );
    expect(observed.deactivated).toBe(true);
  });

  it("入口 import 失败 → ready 带 error（import-failed），宿主状态 failed", async () => {
    const k = createMockKernel();
    const frames: FakeFrame[] = [];
    let harness: ClientHarness | null = null;
    const frameFactory: SandboxFrameFactory = {
      create(opts, onMessage) {
        const frame: FakeFrame = {
          opts,
          posted: [],
          removed: false,
          postMessage(message) {
            frame.posted.push(message);
            harness?.deliverFromHost(message);
          },
          remove() {
            frame.removed = true;
          },
          emit(data) {
            onMessage(data);
          },
        };
        frames.push(frame);
        return frame;
      },
    };
    const audit = createAuditTrail();
    const host = new V3SandboxHost({ kernel: k.client, frameFactory, audit });
    const session = host.mount(
      { id: "com.example.broken", manifest: manifestOf("com.example.broken", []) },
      document.createElement("div")
    );
    const frame = frames[0] as FakeFrame;
    harness = createClientHarness(
      { pluginId: "com.example.broken", entry: { kind: "blob", source: "" } },
      async () => {
        throw new Error("boom");
      }
    );
    harness.sent.push = (
      (orig) =>
      (...items: unknown[]) => {
        for (const item of items) frame.emit(item);
        return orig(...items);
      }
    )(harness.sent.push.bind(harness.sent));
    frame.postMessage({
      __mychat: V3_PROTOCOL,
      type: "init",
      pluginId: "com.example.broken",
      permissions: [],
    });
    const info = await session.ready;
    expect(info.error).toContain("import-failed");
    expect(session.status()).toBe("failed");
  });
});
