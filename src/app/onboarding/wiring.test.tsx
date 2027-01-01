// @vitest-environment jsdom
// app/onboarding/wiring.test.tsx — 最小接线点测试（W8-G）：
//   · src/app/App.tsx：主窗口挂 <OnboardingGate host={services.host} />；需要迁移才显示遮罩；默认/无状态不阻塞壳渲染。
//   · src/app/bootstrap.ts：默认 onErrorReport → console.warn + diagnostics/reportPanelError {request:{…}}（panelId 归一、失败静默）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JsonObject } from "@/kernel/types";
import App from "@/app/App";
import { bootstrapApp } from "@/app/bootstrap";
import { clearPanelLazyCacheForTests } from "@/panels/host";
import { resetBuiltinPaletteProvidersForTests } from "@/shell/paletteBuiltin";
import { resetShellStoreForTests } from "@/shell/state/shellStore";
import { createMockHost, type MockHost } from "@/test/mockHost";
import {
  createMockKernel,
  createMockServices,
  createStubRegistry,
  type MockKernel,
} from "@/test/mockKernel";

beforeEach(() => {
  clearPanelLazyCacheForTests();
  resetShellStoreForTests();
  resetBuiltinPaletteProvidersForTests();
  window.location.hash = "";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function inventoryNeedingMigration(): JsonObject {
  return {
    v: 1,
    oldRoot: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat",
    newRoot: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6",
    oldRootExists: true,
    sled: {
      exists: true,
      trees: { conversations: 3 },
      totalKeys: 3,
      unknownTrees: [],
      schemaVersion: 3,
      openError: null,
    },
    files: { counts: {}, totalFiles: 1, totalBytes: 10 },
    freeBytes: 1_000_000,
    requiredBytes: 10,
    spaceOk: true,
    v6: { exists: false, phase: null, runId: null },
    ok: true,
    warnings: [],
  };
}

describe("App.tsx 接线：OnboardingGate", () => {
  it("旧根存在且未迁移 → 主窗口渲染迁移遮罩（onboarding-overlay）", async () => {
    const mock = createMockServices();
    mock.host.host.migration.preflight = vi.fn(async () => inventoryNeedingMigration());
    render(<App services={mock.services} windowLabel="main" />);
    expect(await screen.findByTestId("onboarding-overlay")).toBeTruthy();
    expect(await screen.findByTestId("migration-wizard")).toBeTruthy();
    expect(screen.getByTestId("shell-root")).toBeTruthy();
  });

  it("默认 mockHost（preflight 返回 {ok:true}，无旧根）→ 正常渲染壳、不显示遮罩（不阻塞启动）", async () => {
    const mock = createMockServices();
    const preflight = vi.fn(mock.host.host.migration.preflight);
    mock.host.host.migration.preflight = preflight;
    render(<App services={mock.services} windowLabel="main" />);
    expect(await screen.findByTestId("shell-root")).toBeTruthy();
    await waitFor(() => {
      expect(preflight).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
  });

  it("次级窗口（windowLabel=game-*）不挂迁移遮罩", async () => {
    const mock = createMockServices();
    mock.host.host.migration.preflight = vi.fn(async () => inventoryNeedingMigration());
    render(<App services={mock.services} windowLabel="secondary-preview" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
    expect(mock.host.host.migration.preflight).not.toHaveBeenCalled();
  });
});

describe("bootstrap.ts 接线：defaultErrorReport → diagnostics/reportPanelError", () => {
  it("默认错误上报：console.warn + diagnostics/reportPanelError {request:{panelId,message,context,source,stack}}", async () => {
    const mk = createMockKernel({
      rpc: {
        "diagnostics/reportPanelError": () => ({
          id: "pe_0123456789abcdef",
          receivedAt: "2026-01-01T00:00:00.000Z",
          total: 1,
        }),
      },
    });
    const host = createMockHost();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const boot = bootstrapApp({
      runtime: mk.runtime,
      host: host.host,
      registry: createStubRegistry(),
      autoStart: false,
    });
    boot.services.onErrorReport?.("chat", {
      code: "E_PANEL",
      message: "boom",
      stack: "Error: boom\n    at x",
    });
    await waitFor(() => {
      expect(mk.calls.some((c) => c.ns === "diagnostics" && c.method === "reportPanelError")).toBe(
        true
      );
    });
    const call = mk.calls.find((c) => c.ns === "diagnostics" && c.method === "reportPanelError");
    expect(call).toBeDefined();
    // wire 顶层键只有 request（diagnostics/reportPanelError ['request']）
    expect(Object.keys(call?.args ?? {})).toEqual(["request"]);
    expect(call?.args["request"]).toEqual({
      panelId: "chat",
      message: "E_PANEL: boom",
      context: { code: "E_PANEL" },
      source: "panel-error",
      stack: "Error: boom\n    at x",
    });
    expect(warn).toHaveBeenCalledWith("[panel:chat] E_PANEL: boom");

    // panelId 归一（^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$）：非法字符替换、前导非字母数字去除
    boot.services.onErrorReport?.(" bad id!!/x ", { code: "E2", message: "m2", reportId: "r-9" });
    await waitFor(() => {
      expect(mk.calls.filter((c) => c.method === "reportPanelError").length).toBe(2);
    });
    const second = mk.calls.filter((c) => c.method === "reportPanelError")[1];
    const request = second?.args["request"] as Record<string, unknown> | undefined;
    expect(request?.["panelId"]).toBe("bad-id---x-");
    expect(request?.["context"]).toEqual({ code: "E2", reportId: "r-9" });
    boot.dispose();
  });

  it("诊断命名空间不可用 / 内核未就绪：错误上报静默降级（仅 console.warn，不抛未处理拒绝）", async () => {
    const mk = createMockKernel({ rpc: {} });
    const host = createMockHost();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const boot = bootstrapApp({
      runtime: mk.runtime,
      host: host.host,
      registry: createStubRegistry(),
      autoStart: false,
    });
    expect(() => {
      boot.services.onErrorReport?.("settings", { code: "E_X", message: "x" });
    }).not.toThrow();
    await waitFor(() => {
      expect(mk.calls.some((c) => c.method === "reportPanelError")).toBe(true);
    });
    expect(warn).toHaveBeenCalledTimes(1);
    boot.dispose();
  });

  it("显式 opts.onErrorReport 优先于默认诊断上报", async () => {
    const mk = createMockKernel({ rpc: {} });
    const host = createMockHost();
    const custom = vi.fn();
    const boot = bootstrapApp({
      runtime: mk.runtime,
      host: host.host,
      registry: createStubRegistry(),
      autoStart: false,
      onErrorReport: custom,
    });
    boot.services.onErrorReport?.("chat", { code: "E", message: "m" });
    expect(custom).toHaveBeenCalledWith("chat", { code: "E", message: "m" });
    expect(mk.calls.some((c) => c.method === "reportPanelError")).toBe(false);
    boot.dispose();
  });
});

// ── 迁移期内核延后启动（主代理裁决：需迁移时延后 runtime.start，向导完成/跳过后再启动）──────

function onboardingInventory(phase: string | null, exists: boolean): JsonObject {
  return {
    v: 1,
    oldRoot: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat",
    newRoot: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6",
    oldRootExists: true,
    sled: {
      exists: true,
      trees: { conversations: 3 },
      totalKeys: 3,
      unknownTrees: [],
      schemaVersion: 3,
      openError: null,
    },
    files: { counts: {}, totalFiles: 1, totalBytes: 10 },
    freeBytes: 1_000_000,
    requiredBytes: 10,
    spaceOk: true,
    v6: { exists, phase, runId: phase === null ? null : "run-1" },
    ok: true,
    warnings: [],
  };
}

interface DeferralFixture {
  mk: MockKernel;
  host: MockHost;
  start: ReturnType<typeof vi.fn>;
  preflight: ReturnType<typeof vi.fn>;
}

function makeDeferralFixture(opts: {
  initialPhase: string | null;
  completeOnVerify?: boolean;
}): DeferralFixture {
  const host = createMockHost();
  let phase = opts.initialPhase;
  const preflight = vi.fn(async () => onboardingInventory(phase, phase !== null));
  host.host.migration.preflight = preflight;
  host.host.migration.dumpSled = vi.fn(async () => ({ ok: true }));
  host.host.migration.collectFiles = vi.fn(async () => ({ ok: true }));
  host.host.migration.registerLs = vi.fn(async () => ({ count: 0 }));
  host.host.migration.run = vi.fn(async () => ({
    status: "converted",
    phase: "converted",
    runId: "run-1",
    exitCode: 0,
  }));
  host.host.migration.verify = vi.fn(async () => {
    if (opts.completeOnVerify === true) phase = "complete";
    return {
      status: "complete",
      runId: "run-1",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:05.000Z",
      entities: [],
      checks: {
        d1: { ok: true },
        d2: { ok: true },
        d3: { ok: true },
        d4: { ok: true },
        d5: { ok: true },
        d6: { ok: true },
      },
      secrets: { entries: 0, locked: [], plaintextLeaks: 0 },
      files: { manifestEntries: 0, copied: 0, rewritten: 0, verified: 0, mismatches: 0 },
      failures: [],
      warnings: [],
    };
  });
  host.host.migration.onProgress = vi.fn(async () => () => undefined);
  host.host.migration.onDone = vi.fn(async () => () => undefined);
  const mk = createMockKernel({ rpc: {} });
  const start = vi.fn(async () => undefined);
  mk.runtime.start = start;
  return { mk, host, start, preflight };
}

describe("bootstrap/App 接线：迁移期内核延后启动", () => {
  it("需要迁移（旧根存在、phase=null）→ runtime.start 被延后；点击向导「进入应用」后启动一次（幂等）", async () => {
    const fx = makeDeferralFixture({ initialPhase: null });
    const boot = bootstrapApp({
      runtime: fx.mk.runtime,
      host: fx.host.host,
      registry: createStubRegistry(),
    });
    render(<App boot={boot} windowLabel="main" />);
    expect(await screen.findByTestId("onboarding-overlay")).toBeTruthy();
    await screen.findByTestId("migration-inventory");
    // 等若干宏任务/微任务：需要迁移 → 内核不启动
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(fx.start).not.toHaveBeenCalled();
    // 壳照常渲染（不白屏）
    expect(screen.getByTestId("shell-root")).toBeTruthy();

    fireEvent.click(screen.getByTestId("migration-close"));
    await waitFor(() => {
      expect(fx.start).toHaveBeenCalledTimes(1);
    });
    // 幂等：重复调用不会再次 start
    boot.startKernel();
    expect(fx.start).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
    boot.dispose();
  });

  it("需要迁移 → 向导迁移完成（phase=complete）后 runtime.start 被调用一次，并触发 providers/reload（W8-fix2）", async () => {
    const fx = makeDeferralFixture({ initialPhase: null, completeOnVerify: true });
    fx.mk.handle("providers", "reload", {
      reloaded: true,
      imported: [],
      restartRequired: false,
      models: 0,
      routes: 0,
      defaults: 0,
    });
    const boot = bootstrapApp({
      runtime: fx.mk.runtime,
      host: fx.host.host,
      registry: createStubRegistry(),
    });
    render(<App boot={boot} windowLabel="main" />);
    await screen.findByTestId("migration-inventory");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(fx.start).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("migration-start"));
    await waitFor(() => {
      expect(fx.start).toHaveBeenCalledTimes(1);
    });
    // 迁移链确实跑过（dump → collect → registerLs → run → verify）
    expect(fx.host.host.migration.verify).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByTestId("migration-phase").getAttribute("data-phase")).toBe("complete");
    });
    // 同一内核会话内重载 providers 域（域从磁盘重开 → 自动导入/桥注册；幂等）
    await waitFor(() => {
      expect(fx.mk.calls.some((c) => c.ns === "providers" && c.method === "reload")).toBe(true);
    });
    const reloadCall = fx.mk.calls.find((c) => c.ns === "providers" && c.method === "reload");
    expect(reloadCall?.args).toEqual({});
    expect(fx.start).toHaveBeenCalledTimes(1);
    boot.dispose();
  });

  it("不需要迁移（preflight：旧根存在但 phase=complete）→ 立即 runtime.start，不显示遮罩", async () => {
    const fx = makeDeferralFixture({ initialPhase: "complete" });
    const boot = bootstrapApp({
      runtime: fx.mk.runtime,
      host: fx.host.host,
      registry: createStubRegistry(),
    });
    await waitFor(() => {
      expect(fx.start).toHaveBeenCalledTimes(1);
    });
    render(<App boot={boot} windowLabel="main" />);
    expect(await screen.findByTestId("shell-root")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
    expect(fx.start).toHaveBeenCalledTimes(1);
    boot.dispose();
  });

  it("默认 mockHost（无旧根）→ 立即 runtime.start", async () => {
    const mk = createMockKernel({ rpc: {} });
    const start = vi.fn(async () => undefined);
    mk.runtime.start = start;
    const host = createMockHost();
    const boot = bootstrapApp({
      runtime: mk.runtime,
      host: host.host,
      registry: createStubRegistry(),
    });
    await waitFor(() => {
      expect(start).toHaveBeenCalledTimes(1);
    });
    boot.dispose();
  });

  it("快速路径：state.json phase=complete → 立即 start 且不调用 v6_preflight", async () => {
    const host = createMockHost({
      files: {
        "C:/mock/com.my-chat/v6/migration/state.json": JSON.stringify({
          v: 1,
          runId: "run-1",
          phase: "complete",
        }),
      },
    });
    const preflight = vi.fn(host.host.migration.preflight);
    host.host.migration.preflight = preflight;
    const mk = createMockKernel({ rpc: {} });
    const start = vi.fn(async () => undefined);
    mk.runtime.start = start;
    const boot = bootstrapApp({
      runtime: mk.runtime,
      host: host.host,
      registry: createStubRegistry(),
    });
    await waitFor(() => {
      expect(start).toHaveBeenCalledTimes(1);
    });
    expect(preflight).not.toHaveBeenCalled();
    boot.dispose();
  });

  it("预检抛错（不可用）→ 不阻塞：立即 runtime.start", async () => {
    const host = createMockHost();
    host.host.migration.preflight = vi.fn(async () => {
      throw new Error("host unavailable");
    });
    const mk = createMockKernel({ rpc: {} });
    const start = vi.fn(async () => undefined);
    mk.runtime.start = start;
    const boot = bootstrapApp({
      runtime: mk.runtime,
      host: host.host,
      registry: createStubRegistry(),
    });
    await waitFor(() => {
      expect(start).toHaveBeenCalledTimes(1);
    });
    boot.dispose();
  });

  it("autoStart=false（测试/预览）→ startKernel 为空操作", () => {
    const fx = makeDeferralFixture({ initialPhase: null });
    const boot = bootstrapApp({
      runtime: fx.mk.runtime,
      host: fx.host.host,
      registry: createStubRegistry(),
      autoStart: false,
    });
    boot.startKernel();
    expect(fx.start).not.toHaveBeenCalled();
    boot.dispose();
  });
});
