// lib/perf-report.test.ts — 性能日志解析 / 字节格式化 / 包体与更新清单解析
//
// 纯函数测试（node 环境），输入均为后端返回的原始文本。

import { describe, it, expect } from "vitest";
import {
  formatBytes,
  isUpdateConfigured,
  parsePerfLog,
  parseUpdateCheck,
  summarizeBundle,
} from "./perf-report";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

/** 两轮完整启动采样：第一轮字段齐全，第二轮缺 rust_post_build / rust_setup 且带杂行。 */
const TWO_ROUNDS_LOG = [
  "[1700000000] [perf] t0 epoch_ms=1767000000100",
  "[1700000000] [perf] rust_setup dirs_ms=2 protection_ms=1 restore_ms=0 rollback_ms=0 preflight_ms=3 init_db_ms=12 sanitize_ms=0 marker_ms=1 setup_total_ms=19",
  "[1700000000] [perf] rust_post_build ms=11",
  "[1700000000] some unrelated diagnostic",
  '[1700000001] FRONTEND: [perf] at_ms=1767000000672 shell_ready {"nav_ms":170.5,"page_eval_ms":12,"react_mount_ms":85,"bootstrap_start_ms":100,"bootstrap_end_ms":252,"bootstrap_ms":152,"first_frame_ms":295.7,"settings_ms":96.1,"character_ms":149.5,"skill_ms":0}',
  "[1700000010] [perf] t0 epoch_ms=1767000010000",
  '[1700000010] FRONTEND: [perf] at_ms=1767000010400 shell_ready {"nav_ms":130,"page_eval_ms":10,"react_mount_ms":70,"bootstrap_ms":40,"first_frame_ms":180,"settings_ms":20,"character_ms":50}',
  "",
].join("\n");

describe("parsePerfLog", () => {
  it("按出现顺序配对两轮 t0 → shell_ready", () => {
    const samples = parsePerfLog(TWO_ROUNDS_LOG);
    expect(samples).toHaveLength(2);

    expect(samples[0]).toMatchObject({
      t0: 1767000000100,
      shellReadyAt: 1767000000672,
      totalMs: 572,
    });
    expect(samples[1]).toMatchObject({
      t0: 1767000010000,
      shellReadyAt: 1767000010400,
      totalMs: 400,
    });
  });

  it("第一轮：rust_post_build / rust_setup 与 core/store 字段分桶", () => {
    const first = parsePerfLog(TWO_ROUNDS_LOG)[0];
    expect(first).toBeDefined();
    if (!first) return;

    expect(first.rustPostBuildMs).toBe(11);
    expect(first.rustSetup).toEqual({
      dirs_ms: 2,
      protection_ms: 1,
      restore_ms: 0,
      rollback_ms: 0,
      preflight_ms: 3,
      init_db_ms: 12,
      sanitize_ms: 0,
      marker_ms: 1,
      setup_total_ms: 19,
    });
    expect(first.shell).toEqual({
      nav_ms: 170.5,
      page_eval_ms: 12,
      react_mount_ms: 85,
      bootstrap_start_ms: 100,
      bootstrap_end_ms: 252,
      bootstrap_ms: 152,
      first_frame_ms: 295.7,
    });
    expect(first.storeMs).toEqual({ settings_ms: 96.1, character_ms: 149.5, skill_ms: 0 });
  });

  it("第二轮缺 rust 字段时不带这些可选属性（缺字段容忍）", () => {
    const second = parsePerfLog(TWO_ROUNDS_LOG)[1];
    expect(second).toBeDefined();
    if (!second) return;
    expect("rustPostBuildMs" in second).toBe(false);
    expect("rustSetup" in second).toBe(false);
    expect(second.shell.nav_ms).toBe(130);
    expect(second.storeMs).toEqual({ settings_ms: 20, character_ms: 50 });
  });

  it("行前缀可省略 / 也可为 FRONTEND: 形式（都剥掉后再匹配）", () => {
    const text = [
      "[perf] t0 epoch_ms=1000",
      "[perf] rust_post_build ms=5",
      '[perf] at_ms=1500 shell_ready {"nav_ms":1,"settings_ms":2}',
    ].join("\n");
    const samples = parsePerfLog(text);
    expect(samples).toHaveLength(1);
    expect(samples[0]?.rustPostBuildMs).toBe(5);
    expect(samples[0]?.totalMs).toBe(500);
  });

  it("坏 JSON 的 shell_ready 被跳过；其后合法的 shell_ready 仍能配对", () => {
    const text = [
      "[1] [perf] t0 epoch_ms=1000",
      "[1] FRONTEND: [perf] at_ms=1200 shell_ready {not json",
      '[1] FRONTEND: [perf] at_ms=1300 shell_ready {"nav_ms":3,"first_frame_ms":4}',
    ].join("\n");
    const samples = parsePerfLog(text);
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({ t0: 1000, shellReadyAt: 1300, totalMs: 300 });
    expect(samples[0]?.shell).toEqual({ nav_ms: 3, first_frame_ms: 4 });
    expect(samples[0]?.storeMs).toEqual({});
  });

  it("只有坏 JSON → 不产出样本", () => {
    const text = ["[1] [perf] t0 epoch_ms=1000", "[1] [perf] at_ms=1200 shell_ready {oops"].join(
      "\n"
    );
    expect(parsePerfLog(text)).toEqual([]);
  });

  it("shell_ready 的 JSON 不是对象（数组/字符串）时跳过", () => {
    const text = [
      "[1] [perf] t0 epoch_ms=1000",
      "[1] [perf] at_ms=1100 shell_ready [1,2,3]",
      '[1] [perf] at_ms=1200 shell_ready {"nav_ms":5}',
    ].join("\n");
    const samples = parsePerfLog(text);
    expect(samples).toHaveLength(1);
    expect(samples[0]?.shellReadyAt).toBe(1200);
  });

  it("缺 t0 的 shell_ready 被忽略；有 t0 无 shell_ready 不产出样本", () => {
    expect(parsePerfLog('[1] [perf] at_ms=1500 shell_ready {"nav_ms":1}')).toEqual([]);
    expect(parsePerfLog("[1] [perf] t0 epoch_ms=1000\n[1] [perf] rust_post_build ms=3")).toEqual(
      []
    );
    expect(parsePerfLog("")).toEqual([]);
  });

  it("t0 之后又出现新 t0：旧 t0 被丢弃，只配对新启动", () => {
    const text = [
      "[1] [perf] t0 epoch_ms=1000",
      "[1] [perf] t0 epoch_ms=2000",
      '[1] [perf] at_ms=2300 shell_ready {"nav_ms":1}',
    ].join("\n");
    const samples = parsePerfLog(text);
    expect(samples).toHaveLength(1);
    expect(samples[0]?.t0).toBe(2000);
    expect(samples[0]?.totalMs).toBe(300);
  });

  it("shell_ready 之后的 rust 行归下一轮（不会污染已配对样本）", () => {
    const text = [
      "[1] [perf] t0 epoch_ms=1000",
      '[1] [perf] at_ms=1100 shell_ready {"nav_ms":1}',
      "[1] [perf] rust_post_build ms=99",
      "[1] [perf] rust_setup dirs_ms=7",
    ].join("\n");
    const samples = parsePerfLog(text);
    expect(samples).toHaveLength(1);
    expect("rustPostBuildMs" in (samples[0] ?? {})).toBe(false);
    expect("rustSetup" in (samples[0] ?? {})).toBe(false);
  });

  it("shell_ready JSON 里的非数值字段被忽略，数值字段原样保留", () => {
    const text = [
      "[1] [perf] t0 epoch_ms=1000",
      '[1] [perf] at_ms=1400 shell_ready {"nav_ms":12.5,"note":"x","flag":true,"extra_ms":7}',
    ].join("\n");
    const samples = parsePerfLog(text);
    expect(samples[0]?.shell).toEqual({ nav_ms: 12.5 });
    expect(samples[0]?.storeMs).toEqual({ extra_ms: 7 });
  });
});

describe("formatBytes", () => {
  it("B 档取整，KB/MB/GB 保留 1 位小数", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(20 * 1024 * 1024 + 512 * 1024)).toBe("20.5 MB");
    expect(formatBytes(1024 * 1024 * 1024)).toBe("1.0 GB");
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe("1.5 GB");
  });

  it("0 / 负数 / NaN / Infinity 回落为 0 B", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-1)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
  });

  it("极大值停在 GB 档", () => {
    expect(formatBytes(2048 * 1024 * 1024 * 1024)).toBe("2048.0 GB");
  });
});

describe("summarizeBundle", () => {
  const valid = JSON.stringify({
    exePath: "C:/app/my-chat.exe",
    exeBytes: 37604352,
    resources: {
      totalBytes: 111 * 1024 * 1024,
      items: [
        { name: "llama", bytes: 63 * 1024 * 1024 },
        { name: "sdcpp", bytes: 48 * 1024 * 1024 },
      ],
    },
    appData: {
      totalBytes: 2048,
      items: [{ name: "sled_db", bytes: 2048 }],
    },
  });

  it("解析合法 bundle_breakdown JSON", () => {
    expect(summarizeBundle(valid)).toEqual({
      exe: { path: "C:/app/my-chat.exe", bytes: 37604352 },
      resources: {
        totalBytes: 111 * 1024 * 1024,
        items: [
          { name: "llama", bytes: 63 * 1024 * 1024 },
          { name: "sdcpp", bytes: 48 * 1024 * 1024 },
        ],
      },
      appData: { totalBytes: 2048, items: [{ name: "sled_db", bytes: 2048 }] },
    });
  });

  it("坏 JSON / 非对象返回 null", () => {
    expect(summarizeBundle("{not json")).toBeNull();
    expect(summarizeBundle("[]")).toBeNull();
    expect(summarizeBundle('"x"')).toBeNull();
    expect(summarizeBundle("null")).toBeNull();
    expect(summarizeBundle("")).toBeNull();
  });

  it("缺字段按 0 / 空列表容忍，坏条目被过滤", () => {
    expect(summarizeBundle("{}")).toEqual({
      exe: { path: "", bytes: 0 },
      resources: { totalBytes: 0, items: [] },
      appData: { totalBytes: 0, items: [] },
    });
    const partial = JSON.stringify({
      exeBytes: 10,
      resources: {
        totalBytes: 5,
        items: [{ name: "ok", bytes: 5 }, { bytes: 1 }, { name: 2, bytes: 3 }, null, "x"],
      },
    });
    const summary = summarizeBundle(partial);
    expect(summary?.exe).toEqual({ path: "", bytes: 10 });
    expect(summary?.resources).toEqual({ totalBytes: 5, items: [{ name: "ok", bytes: 5 }] });
    expect(summary?.appData).toEqual({ totalBytes: 0, items: [] });
  });
});

describe("parseUpdateCheck", () => {
  it("解析带 files 的完整清单", () => {
    const json = JSON.stringify({
      currentVersion: "0.3.0",
      latestVersion: "0.4.0",
      hasUpdate: true,
      notes: "修复若干问题",
      url: "https://example.com/my-chat-setup.exe",
      sha256: SHA_A,
      files: [
        { path: "llama/llama-server.exe", sha256: SHA_B, url: "https://example.com/llama.exe" },
      ],
    });
    expect(parseUpdateCheck(json)).toEqual({
      currentVersion: "0.3.0",
      latestVersion: "0.4.0",
      hasUpdate: true,
      notes: "修复若干问题",
      url: "https://example.com/my-chat-setup.exe",
      sha256: SHA_A,
      files: [
        { path: "llama/llama-server.exe", sha256: SHA_B, url: "https://example.com/llama.exe" },
      ],
    });
  });

  it("hasUpdate=false 且缺 notes/url/sha256/files 时按空串/省略容忍", () => {
    const parsed = parseUpdateCheck(
      JSON.stringify({ currentVersion: "0.3.0", latestVersion: "0.3.0", hasUpdate: false })
    );
    expect(parsed).toEqual({
      currentVersion: "0.3.0",
      latestVersion: "0.3.0",
      hasUpdate: false,
      notes: "",
      url: "",
      sha256: "",
    });
    expect(parsed && "files" in parsed).toBe(false);
  });

  it("坏 JSON / 非对象 / 缺必填字段 / 类型不符 → null", () => {
    expect(parseUpdateCheck("{bad")).toBeNull();
    expect(parseUpdateCheck("[]")).toBeNull();
    expect(parseUpdateCheck("null")).toBeNull();
    expect(parseUpdateCheck("{}")).toBeNull();
    expect(parseUpdateCheck(JSON.stringify({ latestVersion: "", hasUpdate: true }))).toBeNull();
    expect(parseUpdateCheck(JSON.stringify({ latestVersion: "1.0.0" }))).toBeNull();
    expect(
      parseUpdateCheck(JSON.stringify({ latestVersion: "1.0.0", hasUpdate: "yes" }))
    ).toBeNull();
    expect(
      parseUpdateCheck(JSON.stringify({ latestVersion: "1.0.0", hasUpdate: true, url: 5 }))
    ).toBeNull();
    expect(
      parseUpdateCheck(JSON.stringify({ latestVersion: "1.0.0", hasUpdate: true, notes: 1 }))
    ).toBeNull();
  });

  it("files 中缺字段 / 空路径条目被过滤；过滤后为空则省略 files", () => {
    const withBad = parseUpdateCheck(
      JSON.stringify({
        currentVersion: "0.3.0",
        latestVersion: "0.4.0",
        hasUpdate: true,
        url: "https://example.com/a.exe",
        sha256: SHA_A,
        files: [
          { path: "ok/file.bin", sha256: SHA_B, url: "https://example.com/f" },
          { path: "", sha256: SHA_B, url: "https://example.com/f" },
          { path: "no-sha.bin", sha256: "x".repeat(64) },
          { path: "no-url.bin", sha256: SHA_B, url: "" },
          null,
          "str",
        ],
      })
    );
    expect(withBad?.files).toEqual([
      { path: "ok/file.bin", sha256: SHA_B, url: "https://example.com/f" },
    ]);

    const allBad = parseUpdateCheck(
      JSON.stringify({
        currentVersion: "0.3.0",
        latestVersion: "0.4.0",
        hasUpdate: true,
        files: [null, { path: "x" }],
      })
    );
    expect(allBad).not.toBeNull();
    expect(allBad && "files" in allBad).toBe(false);
  });
});

describe("isUpdateConfigured", () => {
  it("仅 http:// 与 https:// 开头（忽略首尾空白与大小写）", () => {
    expect(isUpdateConfigured("https://example.com/update.json")).toBe(true);
    expect(isUpdateConfigured("http://127.0.0.1:8080/u.json")).toBe(true);
    expect(isUpdateConfigured("  HTTPS://EXAMPLE.COM/u.json  ")).toBe(true);
  });

  it("空串 / 其它协议 / 缺协议 → false", () => {
    expect(isUpdateConfigured("")).toBe(false);
    expect(isUpdateConfigured("   ")).toBe(false);
    expect(isUpdateConfigured("ftp://example.com/u.json")).toBe(false);
    expect(isUpdateConfigured("file:///C:/u.json")).toBe(false);
    expect(isUpdateConfigured("example.com/u.json")).toBe(false);
    expect(isUpdateConfigured("javascript:alert(1)")).toBe(false);
  });
});
