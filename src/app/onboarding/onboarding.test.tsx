// @vitest-environment jsdom
// app/onboarding/onboarding.test.tsx — 迁移首启向导测试（W8-G）：
// 纯函数（inventory/report 归一、needsMigration）/ OnboardingGate 判定（无状态不阻塞）/ migration://progress 进度条 /
// 开始迁移全链（dump→collect→registerLs→run→verify）/ 重试(v6_run)/回看(v6_verify)/回滚(v6_rollback) 三按钮 / 失败错误条。
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { HostMigrationProgress } from "@/host/types";
import type { JsonObject } from "@/kernel/types";
import { createMockHost, type MockHost } from "@/test/mockHost";
import { OnboardingGate } from "./OnboardingGate";
import { MigrationWizard } from "./MigrationWizard";
import { createOnboardingT } from "./i18n";
import {
  formatBytes,
  needsMigration,
  normalizeDone,
  normalizeProgress,
  parseInventory,
  parseReport,
  preflightBlockReason,
} from "./report";
import { collectLocalStorageEntries } from "./storage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const t = createOnboardingT({ locale: "zh-CN", t: (key) => key });

/** Rust 的 migration://progress 载荷 `done` 是数字（host/types.ts 的 HostMigrationProgress.done 声明为 boolean，仅类型层差异）。 */
function progressEvent(payload: Record<string, unknown>): HostMigrationProgress {
  return payload as unknown as HostMigrationProgress;
}

function migrationInventory(phase: string | null, exists = true, ok = true): JsonObject {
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
    files: { counts: {}, totalFiles: 4, totalBytes: 2048 },
    freeBytes: 1_000_000_000,
    requiredBytes: 100,
    spaceOk: true,
    v6: { exists, phase, runId: phase === null ? null : "run-1" },
    checks: [],
    ok,
    warnings: [],
  };
}

function migrationReport(status = "complete"): JsonObject {
  return {
    v: 1,
    runId: "run-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:05.000Z",
    status,
    source: { appVersion: "0.5.0", sledSchema: 3, appMode: "normal" },
    entities: [
      {
        entity: "chat",
        srcCount: 3,
        dstCount: 3,
        skipped: 0,
        rawArchived: 0,
        dropped: 0,
        unaccounted: 0,
        roundtripOk: 3,
        roundtripFail: 0,
      },
    ],
    checks: {
      d1: { ok: true },
      d2: { ok: true },
      d3: { ok: true },
      d4: { ok: true },
      d5: { ok: true },
      d6: { ok: status === "complete" },
    },
    secrets: { entries: 2, locked: [], plaintextLeaks: 0 },
    files: { manifestEntries: 4, copied: 4, rewritten: 0, verified: 4, mismatches: 0 },
    dropped: [],
    warnings: [],
    failures:
      status === "complete"
        ? []
        : [{ entity: "chat", key: "k1", code: "roundtrip-mismatch", message: "mismatch" }],
  };
}

interface Mig {
  host: MockHost;
  preflight: ReturnType<typeof vi.fn>;
  dumpSled: ReturnType<typeof vi.fn>;
  collectFiles: ReturnType<typeof vi.fn>;
  registerLs: ReturnType<typeof vi.fn>;
  run: ReturnType<typeof vi.fn>;
  verify: ReturnType<typeof vi.fn>;
  rollback: ReturnType<typeof vi.fn>;
  onProgress: ReturnType<typeof vi.fn>;
  fireProgress: (p: HostMigrationProgress) => void;
  fireDone: (p: HostMigrationProgress) => void;
  order: string[];
}

function makeMig(
  opts: {
    phase?: string | null;
    exists?: boolean;
    ok?: boolean;
    report?: JsonObject | null;
    runResult?: JsonObject;
    verifyResult?: JsonObject | null;
  } = {}
): Mig {
  const host = createMockHost();
  const phase = opts.phase === undefined ? null : opts.phase;
  const exists =
    opts.exists === undefined ? phase !== null && phase !== "rolled_back" : opts.exists;
  const ok = opts.ok === undefined ? true : opts.ok;
  const report = opts.report === undefined ? migrationReport() : opts.report;
  const order: string[] = [];
  let rolledBack = false;
  const preflight = vi.fn(async () => {
    order.push("preflight");
    if (rolledBack) return migrationInventory(null, false, ok);
    return migrationInventory(phase, exists, ok);
  });
  const dumpSled = vi.fn(async () => {
    order.push("dumpSled");
    return { path: "staging", counts: {} };
  });
  const collectFiles = vi.fn(async () => {
    order.push("collectFiles");
    return { entries: [] };
  });
  const registerLs = vi.fn(async (entries: unknown[]) => {
    order.push(`registerLs:${entries.length}`);
    return { count: entries.length };
  });
  const run = vi.fn(async () => {
    order.push("run");
    return (
      opts.runResult ?? { status: "converted", phase: "converted", runId: "run-1", exitCode: 0 }
    );
  });
  const verify = vi.fn(async () => {
    order.push("verify");
    if (opts.verifyResult === undefined) return report;
    return opts.verifyResult;
  });
  const rollback = vi.fn(async () => {
    order.push("rollback");
    rolledBack = true;
  });
  let progressCb: ((p: HostMigrationProgress) => void) | null = null;
  let doneCb: ((p: HostMigrationProgress) => void) | null = null;
  const onProgress = vi.fn(async (cb: (p: HostMigrationProgress) => void) => {
    progressCb = cb;
    return () => {
      progressCb = null;
    };
  });
  host.host.migration.preflight = preflight;
  host.host.migration.dumpSled = dumpSled;
  host.host.migration.collectFiles = collectFiles;
  host.host.migration.registerLs = registerLs;
  host.host.migration.run = run;
  host.host.migration.verify = verify;
  host.host.migration.rollback = rollback;
  host.host.migration.onProgress = onProgress;
  host.host.migration.onDone = vi.fn(async (cb: (p: HostMigrationProgress) => void) => {
    doneCb = cb;
    return () => {
      doneCb = null;
    };
  });
  vi.spyOn(host.host.fs, "readText").mockImplementation(async (path: string) => {
    if (!rolledBack && path.endsWith("report.json") && report !== null)
      return JSON.stringify(report);
    throw new Error("mockHost.fs: file not found");
  });
  return {
    host,
    preflight,
    dumpSled,
    collectFiles,
    registerLs,
    run,
    verify,
    rollback,
    onProgress,
    order,
    fireProgress: (p: HostMigrationProgress) => progressCb?.(p),
    fireDone: (p: HostMigrationProgress) => doneCb?.(p),
  };
}

describe("onboarding 纯函数（report.ts / storage.ts）", () => {
  it("parseInventory / needsMigration：旧根存在且未 complete 才需要迁移；旧根缺失或已完成 → false", () => {
    const fresh = parseInventory(migrationInventory(null, false));
    expect(fresh).not.toBeNull();
    expect(fresh !== null && needsMigration(fresh)).toBe(true);
    const done = parseInventory(migrationInventory("complete"));
    expect(done !== null && needsMigration(done)).toBe(false);
    const noOld = parseInventory({
      ok: false,
      oldRootExists: false,
      sled: { exists: false, totalKeys: 0 },
      v6: { exists: false, phase: null },
      warnings: [{ code: "old-root-missing", detail: "x" }],
    });
    expect(noOld !== null && needsMigration(noOld)).toBe(false);
    expect(noOld !== null && preflightBlockReason(noOld)).toBe(
      "app.onboarding.inventory.oldRootMissing"
    );
    // 坏数据 → null（调用方视为不可用，不阻塞）
    expect(parseInventory({ nonsense: true })).toBeNull();
    expect(parseInventory("x")).toBeNull();
    // W9-fix P2-3：全新安装（旧根目录只是 v6 的容器：无 sled_db、无旧文件）→ 没有可迁移内容 → 不弹向导
    const freshProfile = parseInventory({
      ok: false,
      oldRootExists: true,
      sled: { exists: false, totalKeys: 0 },
      files: { counts: {}, totalFiles: 0, totalBytes: 0 },
      v6: { exists: true, phase: null },
      warnings: [{ code: "sled-missing", detail: "x" }],
    });
    expect(freshProfile !== null && needsMigration(freshProfile)).toBe(false);
    // 有 sled 无旧文件（老用户）→ 仍需迁移
    const sledOnly = parseInventory({
      ok: true,
      oldRootExists: true,
      sled: { exists: true, totalKeys: 3, trees: {} },
      files: { totalFiles: 0, totalBytes: 0 },
      v6: { exists: false, phase: null },
      warnings: [],
    });
    expect(sledOnly !== null && needsMigration(sledOnly)).toBe(true);
    // 只有旧文件无 sled（老用户，预检未通过）→ 仍交给向导展示失败原因，而不是静默跳过
    const filesOnly = parseInventory({
      ok: false,
      oldRootExists: true,
      sled: { exists: false },
      files: { totalFiles: 2, totalBytes: 10 },
      v6: { exists: false, phase: null },
      warnings: [{ code: "sled-missing", detail: "x" }],
    });
    expect(filesOnly !== null && needsMigration(filesOnly)).toBe(true);
  });

  it("parseReport：归一 checks/secrets/files/entities；缺 status 返回 null", () => {
    const report = parseReport(migrationReport("failed"));
    expect(report).not.toBeNull();
    expect(report?.status).toBe("failed");
    expect(report?.checks["d6"]?.ok).toBe(false);
    expect(report?.secrets.entries).toBe(2);
    expect(report?.files.verified).toBe(4);
    expect(report?.entities[0]?.entity).toBe("chat");
    expect(report?.failures.length).toBe(1);
    expect(parseReport({ runId: "x" })).toBeNull();
  });

  it("normalizeProgress / normalizeDone：缺 percent 时按 done/total 计算并钳 0..100；formatBytes", () => {
    expect(normalizeProgress({ phase: "convert", entity: "chat", done: 1, total: 4 })).toEqual({
      phase: "convert",
      entity: "chat",
      done: 1,
      total: 4,
      percent: 25,
    });
    expect(normalizeProgress({ done: 5, total: 2, percent: 150 }).percent).toBe(100);
    expect(normalizeProgress(null).percent).toBeNull();
    const done = normalizeDone({
      status: "complete",
      runId: "r1",
      phase: "complete",
      failures: 0,
      secrets: { entries: 2, locked: [{ ref: "A" }], plaintextLeaks: 0 },
    });
    expect(done.status).toBe("complete");
    expect(done.locked).toBe(1);
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(0)).toBe("0 B");
  });

  it("collectLocalStorageEntries：按 key 排序读取全部字符串条目", () => {
    localStorage.clear();
    localStorage.setItem("theme", "dark");
    localStorage.setItem("locale", "en");
    expect(collectLocalStorageEntries()).toEqual([
      { key: "locale", value: "en" },
      { key: "theme", value: "dark" },
    ]);
    expect(collectLocalStorageEntries(null)).toEqual([]);
    localStorage.clear();
  });
});

describe("OnboardingGate · 首启判定（无状态不阻塞）", () => {
  it("需要迁移（旧根存在、phase=null）→ 显示遮罩与向导", async () => {
    const mig = makeMig({ phase: null, exists: false });
    render(<OnboardingGate host={mig.host.host} />);
    expect(await screen.findByTestId("onboarding-overlay")).toBeTruthy();
    expect(await screen.findByTestId("migration-wizard")).toBeTruthy();
    expect(await screen.findByTestId("migration-inventory")).toBeTruthy();
    expect(screen.getByTestId("migration-inventory-sled").textContent).toContain("2 棵树，5 个键");
    expect((screen.getByTestId("migration-start") as HTMLButtonElement).disabled).toBe(false);
    // 尚未有 v6 目录：回滚按钮禁用（回看/重试也不可用）
    expect((screen.getByTestId("migration-rollback") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("migration-retry") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("migration-review") as HTMLButtonElement).disabled).toBe(true);
  });

  it("迁移已完成（phase=complete）→ 不渲染任何遮罩", async () => {
    const mig = makeMig({ phase: "complete" });
    render(<OnboardingGate host={mig.host.host} />);
    await waitFor(() => {
      expect(mig.preflight).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
  });

  it("W9-fix P2-3：全新安装（旧根目录存在但只有 v6，无 sled_db/旧文件）→ 不弹迁移遮罩、不显示预检失败", async () => {
    const host = createMockHost();
    host.host.migration.preflight = vi.fn(async () => ({
      ok: false,
      oldRootExists: true,
      oldRoot: "C:\\tmp\\com.my-chat",
      newRoot: "C:\\tmp\\com.my-chat\\v6",
      sled: { exists: false, trees: {}, totalKeys: 0, unknownTrees: [], openError: null },
      files: { counts: {}, totalFiles: 0, totalBytes: 0 },
      v6: { exists: true, phase: null, runId: null },
      warnings: [{ code: "sled-missing", detail: "x" }],
    }));
    render(<OnboardingGate host={host.host} />);
    await waitFor(() => {
      expect(host.host.migration.preflight).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
  });

  it("预检不可用/抛错（非 Tauri、浏览器预览、无状态注入）→ 返回 null，不阻塞", async () => {
    const host = createMockHost();
    host.host.migration.preflight = vi.fn(async () => {
      throw new Error("host unavailable");
    });
    render(<OnboardingGate host={host.host} />);
    await waitFor(() => {
      expect(host.host.migration.preflight).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
  });

  it("默认 mockHost 的 preflight 返回 {ok:true}（无 oldRootExists）→ 不显示遮罩", async () => {
    const host = createMockHost();
    const preflight = vi.fn(host.host.migration.preflight);
    host.host.migration.preflight = preflight;
    render(<OnboardingGate host={host.host} />);
    await waitFor(() => {
      expect(preflight).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
  });

  it("快速路径：<v6>/migration/state.json 已是 complete → 不调用 v6_preflight、不显示遮罩", async () => {
    const host = createMockHost({
      files: {
        "C:/mock/com.my-chat/v6/migration/state.json": JSON.stringify({
          v: 1,
          runId: "run-1",
          phase: "complete",
          startedAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:05.000Z",
        }),
      },
    });
    const preflight = vi.fn(host.host.migration.preflight);
    host.host.migration.preflight = preflight;
    render(<OnboardingGate host={host.host} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(preflight).not.toHaveBeenCalled();
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
  });

  it("遮罩可关闭（进入应用）", async () => {
    const mig = makeMig({ phase: null, exists: false });
    render(<OnboardingGate host={mig.host.host} />);
    await screen.findByTestId("onboarding-overlay");
    await screen.findByTestId("migration-close");
    fireEvent.click(screen.getByTestId("migration-close"));
    expect(screen.queryByTestId("onboarding-overlay")).toBeNull();
  });
});

describe("MigrationWizard · 进度事件与三按钮", () => {
  it("migration://progress 事件驱动进度条（percent/aria-valuenow/实体计数）；done 事件显示结果", async () => {
    const mig = makeMig({ phase: "converted", report: migrationReport() });
    render(<MigrationWizard host={mig.host.host} t={t} variant="settings" />);
    await screen.findByTestId("migration-progress-idle");
    await waitFor(() => {
      expect(mig.onProgress).toHaveBeenCalled();
    });
    act(() => {
      mig.fireProgress(
        progressEvent({ phase: "convert", entity: "conversations", done: 3, total: 4, percent: 75 })
      );
    });
    const bar = await screen.findByTestId("migration-progress");
    expect(bar.getAttribute("aria-valuenow")).toBe("75");
    expect(bar.getAttribute("data-percent")).toBe("75");
    const text = screen.getByTestId("migration-progress-text").textContent ?? "";
    expect(text).toContain("阶段：convert");
    expect(text).toContain("conversations：3/4");
    expect(text).toContain("已完成 75%");

    // done 事件（失败）→ 显示失败原因
    act(() => {
      mig.fireDone(progressEvent({ status: "failed", phase: "failed", error: "boom" }));
    });
    const doneEl = await screen.findByTestId("migration-done");
    expect(doneEl.getAttribute("data-status")).toBe("failed");
    expect(doneEl.textContent).toContain("boom");
  });

  it("开始迁移（无 v6 状态）：按 dumpSled → collectFiles → registerLs → run → verify 顺序执行并回显报告", async () => {
    const mig = makeMig({ phase: null, exists: false, report: migrationReport() });
    const collect = vi.fn(() => [{ key: "theme", value: "dark" }]);
    render(
      <MigrationWizard host={mig.host.host} t={t} variant="onboarding" collectStorage={collect} />
    );
    await screen.findByTestId("migration-inventory");
    fireEvent.click(screen.getByTestId("migration-start"));
    await waitFor(() => {
      expect(screen.getByTestId("migration-report-status").textContent).toBe("通过");
    });
    expect(mig.dumpSled).toHaveBeenCalledTimes(1);
    expect(mig.collectFiles).toHaveBeenCalledTimes(1);
    expect(mig.registerLs).toHaveBeenCalledTimes(1);
    expect(mig.registerLs.mock.calls[0]?.[0]).toEqual([{ key: "theme", value: "dark" }]);
    expect(mig.run).toHaveBeenCalledTimes(1);
    expect(mig.verify).toHaveBeenCalledTimes(1);
    const idx = (name: string): number =>
      mig.order.findIndex((e) => e === name || e.startsWith(`${name}:`));
    expect(idx("dumpSled")).toBeLessThan(idx("collectFiles"));
    expect(idx("collectFiles")).toBeLessThan(idx("registerLs"));
    expect(idx("registerLs")).toBeLessThan(idx("run"));
    expect(idx("run")).toBeLessThan(idx("verify"));
    expect(collect).toHaveBeenCalled();
    expect((await screen.findByTestId("migration-message")).textContent).toContain("报告已刷新");
    expect(screen.getByTestId("migration-report-entities").textContent).toContain("实体 1 项");
    expect(screen.getByTestId("migration-check-d6").getAttribute("data-ok")).toBe("ok");
  });

  it("重试 = v6_run（成功后自动 v6_verify）；run 返回 failed 时显示错误条；回看 = v6_verify", async () => {
    const failing = makeMig({
      phase: "failed",
      runResult: {
        status: "failed",
        phase: "failed",
        runId: "run-1",
        exitCode: 1,
        error: "convert failed: exit=1",
      },
    });
    render(<MigrationWizard host={failing.host.host} t={t} variant="settings" />);
    await screen.findByTestId("migration-inventory");
    expect((screen.getByTestId("migration-retry") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("migration-retry"));
    const banner = await screen.findByTestId("migration-error");
    expect(banner.textContent).toContain("convert failed: exit=1");
    expect(failing.run).toHaveBeenCalledTimes(1);
    expect(failing.verify).not.toHaveBeenCalled();
    cleanup();

    const ok = makeMig({ phase: "converted", report: migrationReport() });
    render(<MigrationWizard host={ok.host.host} t={t} variant="settings" />);
    await screen.findByTestId("migration-inventory");
    fireEvent.click(screen.getByTestId("migration-retry"));
    await waitFor(() => {
      expect(ok.verify).toHaveBeenCalledTimes(1);
    });
    expect(ok.run).toHaveBeenCalledTimes(1);
    cleanup();

    const review = makeMig({ phase: "converted", report: migrationReport("failed") });
    render(<MigrationWizard host={review.host.host} t={t} variant="settings" />);
    await screen.findByTestId("migration-inventory");
    await waitFor(() => {
      expect(screen.getByTestId("migration-report-status").textContent).toBe("未通过");
    });
    fireEvent.click(screen.getByTestId("migration-review"));
    await waitFor(() => {
      expect(review.verify).toHaveBeenCalledTimes(1);
    });
    expect(review.run).not.toHaveBeenCalled();
    expect((await screen.findByTestId("migration-message")).textContent).toContain("报告已刷新");
  });

  it("回滚：二次确认后调 v6_rollback 并显示已回滚；取消不调用", async () => {
    const mig = makeMig({ phase: "failed", report: migrationReport("failed") });
    render(<MigrationWizard host={mig.host.host} t={t} variant="onboarding" />);
    await screen.findByTestId("migration-inventory");
    fireEvent.click(screen.getByTestId("migration-rollback"));
    expect(await screen.findByTestId("migration-rollback-confirm")).toBeTruthy();
    fireEvent.click(screen.getByTestId("migration-rollback-confirm-no"));
    expect(screen.queryByTestId("migration-rollback-confirm")).toBeNull();
    expect(mig.rollback).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("migration-rollback"));
    fireEvent.click(await screen.findByTestId("migration-rollback-confirm-yes"));
    await waitFor(() => {
      expect(mig.rollback).toHaveBeenCalledTimes(1);
    });
    expect((await screen.findByTestId("migration-message")).textContent).toContain("已回滚");
    // 回滚后报告清空
    await waitFor(() => {
      expect(screen.getByTestId("migration-report-empty")).toBeTruthy();
    });
  });

  it("预检未通过（ok=false）：开始迁移被禁用并显示原因", async () => {
    const mig = makeMig({ phase: null, exists: false, ok: false });
    render(<MigrationWizard host={mig.host.host} t={t} variant="settings" />);
    const notOk = await screen.findByTestId("migration-preflight-not-ok");
    expect(notOk.textContent).toContain("预检未通过");
    expect((screen.getByTestId("migration-start") as HTMLButtonElement).disabled).toBe(true);
  });

  it("宿主预检抛错：显示不可用提示（不崩），按钮全部禁用", async () => {
    const host = createMockHost();
    host.host.migration.preflight = vi.fn(async () => {
      throw new Error("host unavailable");
    });
    render(<MigrationWizard host={host.host} t={t} variant="settings" />);
    const banner = await screen.findByTestId("migration-unavailable");
    expect(banner.textContent).toContain("host unavailable");
    expect((screen.getByTestId("migration-start") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("migration-retry") as HTMLButtonElement).disabled).toBe(true);
  });
});
