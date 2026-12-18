// lib/perf.test.ts — 启动埋点收集器（mark / measure / flush 格式与去重）。
//
// 钉住的核心事实：
//   1. markPerf / measurePerf 同名只保留第一次读数（StrictMode 双跑不覆盖）；
//   2. measurePerf 透传同步返回值、同步异常、Promise 结果与 rejection；
//   3. flushPerf 只上报一次，消息形如 `[perf] shell_ready {json}`，
//      json 含 nav_ms / bootstrap_ms / 14 个计时项毫秒 / react_mount_ms / first_frame_ms；
//   4. PERF_STORES 同时包含 legacy `plugin` 与 App Plugin 运行时 `plugins`，
//      以及阶段 2 的 app_mode / report_config / protection；
//   5. 上报本身抛错时静默返回报告，不向外抛。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("./ipc/diag", () => ({ logDiag: vi.fn() }));

import { logDiag } from "./ipc/diag";
import { PERF_STORES, flushPerf, markPerf, measurePerf, resetPerf } from "./perf";

const logDiagMock = vi.mocked(logDiag);

/** 安装可控时钟；返回一个 setter，测试里手动推进时间 */
function installClock(): (value: number) => void {
  let t = 0;
  vi.spyOn(performance, "now").mockImplementation(() => t);
  return (value: number) => {
    t = value;
  };
}

beforeEach(() => {
  logDiagMock.mockClear();
  resetPerf();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("perf 埋点收集器", () => {
  it("measurePerf 透传同步返回值并按前后差值记录耗时", () => {
    const setT = installClock();
    resetPerf();
    setT(100);
    const out = measurePerf("settings", () => {
      setT(135);
      return 42;
    });
    expect(out).toBe(42);
    setT(200);
    expect(flushPerf()?.settings_ms).toBe(35);
  });

  it("measurePerf 对 Promise 在 settle 时计时，成功与失败都记", async () => {
    const setT = installClock();
    resetPerf();
    setT(1000);
    let resolveFn: (v: string) => void = () => undefined;
    const ok = measurePerf("character", () => {
      return new Promise<string>((resolve) => {
        resolveFn = resolve;
      });
    });
    setT(1050);
    resolveFn("done");
    await expect(ok).resolves.toBe("done");
    expect(flushPerf()?.character_ms).toBe(50);

    resetPerf();
    setT(2000);
    let rejectFn: (e: Error) => void = () => undefined;
    const bad = measurePerf("llama", () => {
      return new Promise<string>((_, reject) => {
        rejectFn = reject;
      });
    });
    setT(2120);
    rejectFn(new Error("boom"));
    await expect(bad).rejects.toThrow("boom");
    expect(flushPerf()?.llama_ms).toBe(120);
  });

  it("measurePerf 同步抛错时原样抛出并记时", () => {
    const setT = installClock();
    resetPerf();
    setT(500);
    expect(() =>
      measurePerf("plugin", () => {
        setT(520);
        throw new Error("sync boom");
      })
    ).toThrow("sync boom");
    setT(600);
    expect(flushPerf()?.plugin_ms).toBe(20);
  });

  it("flushPerf 组装报告并发一条 shell_ready 消息，重复调用不再上报", () => {
    const setT = installClock();
    resetPerf();
    setT(100);
    markPerf("react_mount");
    setT(130);
    markPerf("bootstrap_start");
    setT(150);
    measurePerf("skill", () => {
      setT(180);
    });
    markPerf("bootstrap_end");
    setT(260);
    markPerf("shell_first_frame");
    setT(300);
    const report = flushPerf();

    expect(report).not.toBeNull();
    expect(report?.react_mount_ms).toBe(100);
    expect(report?.bootstrap_start_ms).toBe(130);
    expect(report?.bootstrap_end_ms).toBe(180);
    expect(report?.bootstrap_ms).toBe(50);
    expect(report?.first_frame_ms).toBe(260);
    expect(report?.nav_ms).toBe(300);
    expect(report?.skill_ms).toBe(30);
    expect(logDiagMock).toHaveBeenCalledTimes(1);

    const msg = logDiagMock.mock.calls[0]?.[0] ?? "";
    expect(msg.startsWith("[perf] shell_ready ")).toBe(true);
    const json = JSON.parse(msg.slice("[perf] shell_ready ".length)) as Record<string, number>;
    for (const key of ["nav_ms", "react_mount_ms", "bootstrap_ms", "first_frame_ms"]) {
      expect(typeof json[key]).toBe("number");
    }
    for (const store of PERF_STORES) {
      expect(typeof json[`${store}_ms`]).toBe("number");
    }

    // 第二次 flush 不再上报
    expect(flushPerf()).toBeNull();
    expect(logDiagMock).toHaveBeenCalledTimes(1);
  });

  it("PERF_STORES 同时包含 legacy plugin 与 App Plugin 运行时 plugins，并上报 plugins_ms", () => {
    expect(PERF_STORES).toContain("plugin");
    expect(PERF_STORES).toContain("plugins");
    expect(new Set(PERF_STORES).size).toBe(PERF_STORES.length);

    const setT = installClock();
    resetPerf();
    setT(100);
    measurePerf("plugins", () => {
      setT(140);
    });
    setT(200);
    const report = flushPerf();
    expect(report?.plugin_ms).toBe(0);
    expect(report?.plugins_ms).toBe(40);
  });

  it("PERF_STORES 覆盖阶段 2 的 app_mode / report_config / protection 并在报告中输出", () => {
    expect(PERF_STORES).toContain("app_mode");
    expect(PERF_STORES).toContain("report_config");
    expect(PERF_STORES).toContain("protection");

    const setT = installClock();
    resetPerf();
    setT(100);
    measurePerf("app_mode", () => {
      setT(107);
    });
    measurePerf("report_config", () => {
      setT(115);
    });
    measurePerf("protection", () => {
      setT(158);
    });
    setT(300);
    const report = flushPerf();
    expect(report?.app_mode_ms).toBe(7);
    expect(report?.report_config_ms).toBe(8);
    expect(report?.protection_ms).toBe(43);
  });

  it("同名 mark / 耗时只保留第一次（StrictMode 双跑不覆盖）", () => {
    const setT = installClock();
    resetPerf();
    setT(10);
    markPerf("react_mount");
    setT(20);
    markPerf("react_mount");
    setT(100);
    measurePerf("skill", () => {
      setT(110);
    });
    setT(200);
    measurePerf("skill", () => {
      setT(260);
    });
    setT(300);
    const report = flushPerf();
    expect(report?.react_mount_ms).toBe(10);
    expect(report?.skill_ms).toBe(10);
  });

  it("bootstrap_ms = bootstrap_end - bootstrap_start；缺失时为 0", () => {
    const setT = installClock();
    resetPerf();
    setT(100);
    markPerf("bootstrap_start");
    setT(250);
    markPerf("bootstrap_end");
    setT(400);
    expect(flushPerf()?.bootstrap_ms).toBe(150);

    resetPerf();
    setT(500);
    expect(flushPerf()?.bootstrap_ms).toBe(0);
  });

  it("logDiag 抛错时 flushPerf 静默并仍返回报告", () => {
    const setT = installClock();
    resetPerf();
    setT(777);
    logDiagMock.mockImplementationOnce(() => {
      throw new Error("ipc unavailable");
    });
    const report = flushPerf();
    expect(report).not.toBeNull();
    expect(report?.nav_ms).toBe(777);
  });
});
