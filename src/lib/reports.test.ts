// lib/reports.test.ts — 报告文件名/内容格式、轮转保留、配置读写与校验、IPC 失败静默
import { describe, it, expect, vi, beforeEach } from "vitest";

const fs = vi.hoisted(() => ({
  getAppDir: vi.fn<() => Promise<string>>(),
  writeFile: vi.fn<(path: string, content: string) => Promise<void>>(),
  listDir: vi.fn<(path: string) => Promise<string[]>>(),
  deleteItem: vi.fn<(path: string) => Promise<void>>(),
}));
const diag = vi.hoisted(() => ({ logDiag: vi.fn<(message: string) => void>() }));
const db = vi.hoisted(() => ({
  dbGetSetting: vi.fn<(key: string) => Promise<string>>(),
  dbSaveSetting: vi.fn<(key: string, value: string) => Promise<void>>(),
}));

vi.mock("@/lib/ipc/fs", () => fs);
vi.mock("@/lib/ipc/diag", () => diag);
vi.mock("@/lib/ipc/db", () => db);

import {
  writeReport,
  writeBaselineReport,
  writePluginModeChange,
  getReportsConfig,
  loadReportsConfig,
  saveReportsConfig,
  resolveReportsDir,
  isValidReportDir,
  isValidKeepCount,
  parseReportKeep,
  joinReportPath,
  REPORT_KEEP_DEFAULT,
  REPORT_DIR_DEFAULT,
  REPORT_KEEP_DEFAULTS,
  type BaselineReportInput,
  type ReportRecord,
  type ReportsConfig,
} from "./reports";

const T = 1767000000000;

const DEFAULT_CONFIG: ReportsConfig = {
  dir: "reports",
  keep: {
    "plugin-hot-start": 20,
    "plugin-load-error": 20,
    baseline: 1,
    "plugin-mode-changes": 20,
  },
};

beforeEach(async () => {
  vi.clearAllMocks();
  fs.getAppDir.mockResolvedValue("/app");
  fs.writeFile.mockResolvedValue(undefined);
  fs.listDir.mockResolvedValue([]);
  fs.deleteItem.mockResolvedValue(undefined);
  db.dbGetSetting.mockResolvedValue("");
  db.dbSaveSetting.mockResolvedValue(undefined);
  // 重置模块级配置缓存回默认值
  await loadReportsConfig();
  vi.clearAllMocks();
});

describe("writeReport — 路径与内容格式", () => {
  it("默认路径为 <appDir>/reports/<category>/<epoch_ms>-<pluginId>.json", async () => {
    await writeReport(
      "plugin-hot-start",
      "chat",
      { phase: "hot", stage: "import", message: "boom", stack: "trace" },
      { now: () => T }
    );

    expect(fs.getAppDir).toHaveBeenCalledTimes(1);
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    const [path, content] = fs.writeFile.mock.calls[0] ?? [];
    expect(path).toBe(`/app/reports/plugin-hot-start/${T}-chat.json`);
    const parsed = JSON.parse(content ?? "{}") as ReportRecord;
    expect(parsed).toEqual({
      time: T,
      category: "plugin-hot-start",
      pluginId: "chat",
      phase: "hot",
      stage: "import",
      message: "boom",
      stack: "trace",
    });
  });

  it("stack 缺省时内容不含 stack 键；appDir 尾部斜杠被去掉", async () => {
    fs.getAppDir.mockResolvedValue("C:\\app\\");
    await writeReport(
      "plugin-load-error",
      "draw",
      { phase: "cold", stage: "import", message: "nope" },
      { now: () => T }
    );

    const [path, content] = fs.writeFile.mock.calls[0] ?? [];
    expect(path).toBe(`C:\\app/reports/plugin-load-error/${T}-draw.json`);
    const parsed = JSON.parse(content ?? "{}") as Record<string, unknown>;
    expect(parsed["category"]).toBe("plugin-load-error");
    expect(parsed["phase"]).toBe("cold");
    expect("stack" in parsed).toBe(false);
  });

  it("四类 category 都落在各自子目录", async () => {
    await writeReport("baseline", "bench", { phase: "cold", stage: "startup", message: "m" });
    await writeReport("plugin-mode-changes", "chat", {
      phase: "hot",
      stage: "activate",
      message: "m",
    });
    const paths = fs.writeFile.mock.calls.map((c) => c[0]);
    expect(paths.some((p) => p.includes("/reports/baseline/"))).toBe(true);
    expect(paths.some((p) => p.includes("/reports/plugin-mode-changes/"))).toBe(true);
  });
});

describe("writeReport — 轮转保留", () => {
  it("REPORT_KEEP_DEFAULT = 20", () => {
    expect(REPORT_KEEP_DEFAULT).toBe(20);
  });

  it("已有 20 份时写入新报告后删最旧 1 份（按文件名升序）", async () => {
    const old = Array.from({ length: 20 }, (_, i) => `${1700000000000 + i}-chat.json`);
    fs.listDir.mockResolvedValue(old);

    await writeReport(
      "plugin-hot-start",
      "chat",
      { phase: "hot", stage: "import", message: "m" },
      { now: () => T }
    );

    expect(fs.listDir).toHaveBeenCalledWith("/app/reports/plugin-hot-start");
    expect(fs.deleteItem).toHaveBeenCalledTimes(1);
    expect(fs.deleteItem).toHaveBeenCalledWith(
      "/app/reports/plugin-hot-start/1700000000000-chat.json"
    );
  });

  it("目录列表已含新文件时不重复计入", async () => {
    const old = Array.from({ length: 20 }, (_, i) => `${1700000000000 + i}-chat.json`);
    fs.listDir.mockResolvedValue([`${T}-chat.json`, ...old]);

    await writeReport(
      "plugin-hot-start",
      "chat",
      { phase: "hot", stage: "import", message: "m" },
      { now: () => T }
    );

    expect(fs.deleteItem).toHaveBeenCalledTimes(1);
  });

  it("不足 keep 份时不删除；非 .json 文件被忽略", async () => {
    fs.listDir.mockResolvedValue([
      "notes.txt",
      "1700000000001-a.json",
      "1700000000002-b.json",
      "1700000000003-c.json",
      "1700000000004-d.json",
      "1700000000005-e.json",
    ]);
    await writeReport(
      "baseline",
      "x",
      { phase: "cold", stage: "startup", message: "m" },
      { now: () => T, keep: 6 }
    );
    expect(fs.deleteItem).not.toHaveBeenCalled();
  });

  it("超出 keep 时按升序删最旧，且不删新写的文件", async () => {
    fs.listDir.mockResolvedValue([
      "1700000000001-a.json",
      "1700000000002-b.json",
      "1700000000003-c.json",
      "readme.txt",
    ]);
    await writeReport(
      "baseline",
      "new",
      { phase: "cold", stage: "startup", message: "m" },
      { now: () => T, keep: 2 }
    );
    const deleted = fs.deleteItem.mock.calls.map((c) => c[0]);
    expect(deleted).toEqual([
      "/app/reports/baseline/1700000000001-a.json",
      "/app/reports/baseline/1700000000002-b.json",
    ]);
  });

  it("单条删除失败不影响后面的删除", async () => {
    fs.listDir.mockResolvedValue([
      "1700000000001-a.json",
      "1700000000002-b.json",
      "1700000000003-c.json",
    ]);
    fs.deleteItem.mockRejectedValueOnce(new Error("locked")).mockResolvedValue(undefined);
    await writeReport(
      "baseline",
      "new",
      { phase: "cold", stage: "startup", message: "m" },
      { now: () => T, keep: 2 }
    );
    expect(fs.deleteItem).toHaveBeenCalledTimes(2);
  });
});

describe("writeReport — 失败静默", () => {
  it("getAppDir 失败不抛，记 logDiag", async () => {
    fs.getAppDir.mockRejectedValue(new Error("no app dir"));
    await expect(
      writeReport("plugin-hot-start", "chat", { phase: "hot", stage: "import", message: "m" })
    ).resolves.toBeUndefined();
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(diag.logDiag).toHaveBeenCalledTimes(1);
    expect(diag.logDiag.mock.calls[0]?.[0]).toContain("writeReport");
  });

  it("writeFile 失败不抛，不继续轮转", async () => {
    fs.writeFile.mockRejectedValue(new Error("disk full"));
    await expect(
      writeReport("plugin-hot-start", "chat", { phase: "hot", stage: "import", message: "m" })
    ).resolves.toBeUndefined();
    expect(fs.listDir).not.toHaveBeenCalled();
    expect(fs.deleteItem).not.toHaveBeenCalled();
    expect(diag.logDiag).toHaveBeenCalledTimes(1);
  });

  it("listDir 失败不阻断写入成功", async () => {
    fs.listDir.mockRejectedValue(new Error("no dir"));
    await expect(
      writeReport("plugin-hot-start", "chat", { phase: "hot", stage: "import", message: "m" })
    ).resolves.toBeUndefined();
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    expect(fs.deleteItem).not.toHaveBeenCalled();
  });

  it("deleteItem 失败不抛", async () => {
    fs.listDir.mockResolvedValue(["1-a.json"]);
    fs.deleteItem.mockRejectedValue(new Error("denied"));
    await expect(
      writeReport(
        "plugin-hot-start",
        "chat",
        { phase: "hot", stage: "import", message: "m" },
        { now: () => T, keep: 1 }
      )
    ).resolves.toBeUndefined();
  });

  it("logDiag 自身抛错也静默", async () => {
    fs.getAppDir.mockRejectedValue(new Error("no app dir"));
    diag.logDiag.mockImplementation(() => {
      throw new Error("log down");
    });
    await expect(
      writeReport("plugin-hot-start", "chat", { phase: "hot", stage: "import", message: "m" })
    ).resolves.toBeUndefined();
  });

  it("接受完整注入依赖（不触碰默认 IPC）", async () => {
    const injected = {
      getAppDir: vi.fn(async () => "/custom"),
      writeFile: vi.fn(async () => undefined),
      listDir: vi.fn(async () => []),
      deleteItem: vi.fn(async () => undefined),
      now: () => T,
      keep: 5,
      dir: "reports",
      logDiag: vi.fn(),
    };
    await writeReport("baseline", "p", { phase: "cold", stage: "startup", message: "m" }, injected);
    expect(injected.writeFile).toHaveBeenCalledWith(
      `/custom/reports/baseline/${T}-p.json`,
      expect.any(String)
    );
    expect(fs.getAppDir).not.toHaveBeenCalled();
  });
});

describe("报告配置校验工具", () => {
  it("REPORT_DIR_DEFAULT 与各类默认保留数", () => {
    expect(REPORT_DIR_DEFAULT).toBe("reports");
    expect(REPORT_KEEP_DEFAULTS).toEqual({
      "plugin-hot-start": 20,
      "plugin-load-error": 20,
      baseline: 1,
      "plugin-mode-changes": 20,
    });
  });

  it("isValidReportDir 拒绝绝对路径/盘符/.. /空/保留名/单点，接受相对子路径", () => {
    for (const bad of [
      "",
      "   ",
      "/abs",
      "\\abs",
      "C:\\x",
      "c:x",
      "..",
      "../evil",
      "a/../b",
      "a\\..\\b",
      // 契约 §4.1：不得为 "." / 首段保留名（大小写不敏感）
      ".",
      " . ",
      "./reports",
      "protection",
      "PROTECTION",
      "Protection/reports",
      "plugins",
      "Plugins/sub",
      "plugin-mode",
      "PLUGIN-MODE/changes",
      "plugins\\reports",
    ]) {
      expect(isValidReportDir(bad)).toBe(false);
    }
    for (const good of [
      "reports",
      "a/b",
      "a\\b",
      "logs/my-reports",
      "x.y",
      "logs/plugins",
      "my-protection",
      "plugin-mode-reports",
    ]) {
      expect(isValidReportDir(good)).toBe(true);
    }
  });

  it("isValidKeepCount / parseReportKeep 限定 1..200 整数", () => {
    expect(isValidKeepCount(1)).toBe(true);
    expect(isValidKeepCount(200)).toBe(true);
    expect(isValidKeepCount(0)).toBe(false);
    expect(isValidKeepCount(201)).toBe(false);
    expect(isValidKeepCount(1.5)).toBe(false);
    expect(isValidKeepCount(Number.NaN)).toBe(false);
    expect(parseReportKeep("20")).toBe(20);
    expect(parseReportKeep(" 1 ")).toBe(1);
    expect(parseReportKeep("200")).toBe(200);
    expect(parseReportKeep("0")).toBeNull();
    expect(parseReportKeep("201")).toBeNull();
    expect(parseReportKeep("1.5")).toBeNull();
    expect(parseReportKeep("abc")).toBeNull();
    expect(parseReportKeep("")).toBeNull();
    expect(parseReportKeep("-1")).toBeNull();
    expect(parseReportKeep(7)).toBe(7);
    expect(parseReportKeep(0)).toBeNull();
  });

  it("joinReportPath 去重斜杠", () => {
    expect(joinReportPath("/app", "reports")).toBe("/app/reports");
    expect(joinReportPath("/app/", "reports")).toBe("/app/reports");
    expect(joinReportPath("C:\\app\\", "a/b")).toBe("C:\\app/a/b");
    expect(joinReportPath("", "reports")).toBe("reports");
    expect(joinReportPath("/app", "")).toBe("/app");
  });
});

describe("loadReportsConfig / getReportsConfig — 读取与回退", () => {
  it("未加载或全空时 getReportsConfig 返回默认配置", () => {
    expect(getReportsConfig()).toEqual(DEFAULT_CONFIG);
  });

  it("返回的是副本，改返回值不影响缓存", () => {
    const first = getReportsConfig();
    first.dir = "hacked";
    first.keep.baseline = 99;
    expect(getReportsConfig()).toEqual(DEFAULT_CONFIG);
  });

  it("读取 5 个设置键并解析合法值、更新缓存", async () => {
    db.dbGetSetting.mockImplementation(async (key: string) => {
      switch (key) {
        case "report_dir":
          return "custom/logs";
        case "report_keep_plugin-hot-start":
          return "5";
        case "report_keep_plugin-load-error":
          return "200";
        case "report_keep_baseline":
          return "1";
        case "report_keep_plugin-mode-changes":
          return "3";
        default:
          return "";
      }
    });
    const cfg = await loadReportsConfig();
    expect(db.dbGetSetting).toHaveBeenCalledTimes(5);
    expect(db.dbGetSetting).toHaveBeenCalledWith("report_dir");
    expect(db.dbGetSetting).toHaveBeenCalledWith("report_keep_plugin-hot-start");
    expect(db.dbGetSetting).toHaveBeenCalledWith("report_keep_plugin-load-error");
    expect(db.dbGetSetting).toHaveBeenCalledWith("report_keep_baseline");
    expect(db.dbGetSetting).toHaveBeenCalledWith("report_keep_plugin-mode-changes");
    expect(cfg).toEqual({
      dir: "custom/logs",
      keep: {
        "plugin-hot-start": 5,
        "plugin-load-error": 200,
        baseline: 1,
        "plugin-mode-changes": 3,
      },
    });
    expect(getReportsConfig()).toEqual(cfg);
  });

  it("dir 非法时回退 reports，keep 非法时逐类回退默认", async () => {
    db.dbGetSetting.mockImplementation(async (key: string) => {
      switch (key) {
        case "report_dir":
          return "../outside";
        case "report_keep_plugin-hot-start":
          return "0";
        case "report_keep_plugin-load-error":
          return "201";
        case "report_keep_baseline":
          return "1.5";
        case "report_keep_plugin-mode-changes":
          return "abc";
        default:
          return "";
      }
    });
    const cfg = await loadReportsConfig();
    expect(cfg).toEqual(DEFAULT_CONFIG);
  });

  it("各种非法 dir 形态都回退默认", async () => {
    for (const bad of ["/abs", "\\abs", "C:\\x", "c:x", "", "  ", "a/../b", "a\\..\\b"]) {
      db.dbGetSetting.mockImplementation(async (key: string) => (key === "report_dir" ? bad : ""));
      const cfg = await loadReportsConfig();
      expect(cfg.dir).toBe("reports");
    }
  });

  it("dbGetSetting 整体失败不抛，回退默认", async () => {
    db.dbGetSetting.mockRejectedValue(new Error("db down"));
    await expect(loadReportsConfig()).resolves.toEqual(DEFAULT_CONFIG);
    expect(getReportsConfig()).toEqual(DEFAULT_CONFIG);
  });

  it("单个键读取失败只回退该键，其余合法值保留", async () => {
    db.dbGetSetting.mockImplementation(async (key: string) => {
      switch (key) {
        case "report_dir":
          throw new Error("read fail");
        case "report_keep_plugin-hot-start":
          return "7";
        case "report_keep_plugin-load-error":
          return "8";
        case "report_keep_baseline":
          return "2";
        case "report_keep_plugin-mode-changes":
          return "9";
        default:
          return "";
      }
    });
    const cfg = await loadReportsConfig();
    expect(cfg).toEqual({
      dir: "reports",
      keep: {
        "plugin-hot-start": 7,
        "plugin-load-error": 8,
        baseline: 2,
        "plugin-mode-changes": 9,
      },
    });
  });
});

describe("saveReportsConfig — 校验 + 写 5 键 + 更新缓存", () => {
  it("合法配置写入 5 个字面量键（值为字符串）并更新缓存", async () => {
    const next: ReportsConfig = {
      dir: "  my-reports  ",
      keep: {
        "plugin-hot-start": 2,
        "plugin-load-error": 3,
        baseline: 4,
        "plugin-mode-changes": 5,
      },
    };
    await saveReportsConfig(next);
    expect(db.dbSaveSetting).toHaveBeenCalledTimes(5);
    expect(db.dbSaveSetting).toHaveBeenCalledWith("report_dir", "my-reports");
    expect(db.dbSaveSetting).toHaveBeenCalledWith("report_keep_plugin-hot-start", "2");
    expect(db.dbSaveSetting).toHaveBeenCalledWith("report_keep_plugin-load-error", "3");
    expect(db.dbSaveSetting).toHaveBeenCalledWith("report_keep_baseline", "4");
    expect(db.dbSaveSetting).toHaveBeenCalledWith("report_keep_plugin-mode-changes", "5");
    expect(getReportsConfig()).toEqual({
      dir: "my-reports",
      keep: {
        "plugin-hot-start": 2,
        "plugin-load-error": 3,
        baseline: 4,
        "plugin-mode-changes": 5,
      },
    });
  });

  it("非法 dir 抛错且不写设置", async () => {
    for (const bad of ["", "../x", "/abs", "C:\\x"]) {
      await expect(saveReportsConfig({ ...DEFAULT_CONFIG, dir: bad })).rejects.toThrow(
        /report_dir/
      );
    }
    expect(db.dbSaveSetting).not.toHaveBeenCalled();
    expect(getReportsConfig()).toEqual(DEFAULT_CONFIG);
  });

  it("非法 keep 抛错且不写设置", async () => {
    for (const bad of [0, 201, 1.5, Number.NaN]) {
      await expect(
        saveReportsConfig({
          dir: "reports",
          keep: { ...DEFAULT_CONFIG.keep, baseline: bad },
        })
      ).rejects.toThrow(/report_keep_baseline/);
    }
    expect(db.dbSaveSetting).not.toHaveBeenCalled();
  });

  it("dbSaveSetting 失败时抛错且缓存保持原值", async () => {
    db.dbSaveSetting.mockRejectedValue(new Error("write fail"));
    await expect(
      saveReportsConfig({
        dir: "custom",
        keep: { ...DEFAULT_CONFIG.keep, baseline: 5 },
      })
    ).rejects.toThrow("write fail");
    expect(getReportsConfig()).toEqual(DEFAULT_CONFIG);
  });
});

describe("resolveReportsDir — 绝对路径解析", () => {
  it("默认配置为 <appDir>/reports，尾部斜杠去重", async () => {
    fs.getAppDir.mockResolvedValue("/app/");
    await expect(resolveReportsDir()).resolves.toBe("/app/reports");
  });

  it("保存配置后按新 dir 解析", async () => {
    await saveReportsConfig({ dir: "logs/reports", keep: { ...DEFAULT_CONFIG.keep } });
    fs.getAppDir.mockResolvedValue("C:\\data\\app");
    await expect(resolveReportsDir()).resolves.toBe("C:\\data\\app/logs/reports");
  });
});

describe("写报告读取配置 dir / keep", () => {
  it("writeReport 使用配置的 dir 与 keep", async () => {
    await saveReportsConfig({
      dir: "custom-dir",
      keep: {
        "plugin-hot-start": 2,
        "plugin-load-error": 20,
        baseline: 1,
        "plugin-mode-changes": 20,
      },
    });
    fs.listDir.mockResolvedValue([
      "1700000000001-a.json",
      "1700000000002-b.json",
      "1700000000003-c.json",
    ]);
    await writeReport(
      "plugin-hot-start",
      "chat",
      { phase: "hot", stage: "import", message: "m" },
      { now: () => T }
    );
    expect(fs.writeFile.mock.calls[0]?.[0]).toBe(`/app/custom-dir/plugin-hot-start/${T}-chat.json`);
    // 3 旧 + 1 新 = 4，keep=2 → 删最旧 2 份
    expect(fs.deleteItem.mock.calls.map((c) => c[0])).toEqual([
      "/app/custom-dir/plugin-hot-start/1700000000001-a.json",
      "/app/custom-dir/plugin-hot-start/1700000000002-b.json",
    ]);
  });
});

describe("writeBaselineReport — 基准报告", () => {
  const report: BaselineReportInput = {
    ok: true,
    mode: "normal",
    fixed: { ok: true, checks: [{ id: "app_started", title: "能启动", ok: true, detail: "ok" }] },
    extra: { present: false, ok: true, checks: [] },
  };

  it("写入 <resolvedDir>/baseline/<epoch_ms>-baseline.json 并返回绝对路径", async () => {
    fs.getAppDir.mockResolvedValue("/app");
    const path = await writeBaselineReport(report, { now: () => T });
    expect(path).toBe(`/app/reports/baseline/${T}-baseline.json`);
    const [writtenPath, content] = fs.writeFile.mock.calls[0] ?? [];
    expect(writtenPath).toBe(path);
    const parsed = JSON.parse(content ?? "{}") as Record<string, unknown>;
    expect(parsed).toEqual({ time: T, category: "baseline", id: "baseline", ...report });
  });

  it("默认 keep.baseline=1：写新报告后删上一份", async () => {
    fs.listDir.mockResolvedValue(["1699999999999-baseline.json"]);
    await writeBaselineReport(report, { now: () => T });
    expect(fs.listDir).toHaveBeenCalledWith("/app/reports/baseline");
    expect(fs.deleteItem).toHaveBeenCalledTimes(1);
    expect(fs.deleteItem).toHaveBeenCalledWith("/app/reports/baseline/1699999999999-baseline.json");
  });

  it("keep.baseline 配置为 2 时保留两份", async () => {
    await saveReportsConfig({ ...DEFAULT_CONFIG, keep: { ...DEFAULT_CONFIG.keep, baseline: 2 } });
    fs.listDir.mockResolvedValue(["1699999999998-baseline.json", "1699999999999-baseline.json"]);
    await writeBaselineReport(report, { now: () => T });
    expect(fs.deleteItem).toHaveBeenCalledTimes(1);
    expect(fs.deleteItem).toHaveBeenCalledWith("/app/reports/baseline/1699999999998-baseline.json");
  });

  it("overrides 可注入 dir/keep", async () => {
    fs.listDir.mockResolvedValue(["1-a.json", "2-b.json"]);
    const path = await writeBaselineReport(report, {
      dir: "alt",
      keep: 1,
      now: () => T,
    });
    expect(path).toBe(`/app/alt/baseline/${T}-baseline.json`);
    expect(fs.deleteItem).toHaveBeenCalledTimes(2);
  });

  it("getAppDir 失败返回 null 并记 logDiag", async () => {
    fs.getAppDir.mockRejectedValue(new Error("no app dir"));
    await expect(writeBaselineReport(report, { now: () => T })).resolves.toBeNull();
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(diag.logDiag).toHaveBeenCalledTimes(1);
    expect(diag.logDiag.mock.calls[0]?.[0]).toContain("writeBaselineReport");
  });

  it("writeFile 失败返回 null 并记 logDiag", async () => {
    fs.writeFile.mockRejectedValue(new Error("disk full"));
    await expect(writeBaselineReport(report, { now: () => T })).resolves.toBeNull();
    expect(fs.listDir).not.toHaveBeenCalled();
    expect(diag.logDiag).toHaveBeenCalledTimes(1);
  });

  it("listDir 失败不影响写入结果，仍返回路径", async () => {
    fs.listDir.mockRejectedValue(new Error("no dir"));
    await expect(writeBaselineReport(report, { now: () => T })).resolves.toBe(
      `/app/reports/baseline/${T}-baseline.json`
    );
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    expect(fs.deleteItem).not.toHaveBeenCalled();
  });
});

describe("writePluginModeChange — 插件模式改动记录", () => {
  const entry = {
    id: "1767000000000-001",
    path: "src/plugins/demo/index.ts",
    action: "write",
    decision: "accepted",
    message: "user accepted",
  };

  it("写入 <resolvedDir>/plugin-mode-changes/<epoch_ms>-<id>.json，内容带 time/category/id", async () => {
    await writePluginModeChange(entry, { now: () => T });
    const [path, content] = fs.writeFile.mock.calls[0] ?? [];
    expect(path).toBe(`/app/reports/plugin-mode-changes/${T}-${entry.id}.json`);
    const parsed = JSON.parse(content ?? "{}") as Record<string, unknown>;
    expect(parsed).toEqual({
      ...entry,
      time: T,
      category: "plugin-mode-changes",
    });
  });

  it("按配置 keep 轮转", async () => {
    await saveReportsConfig({
      ...DEFAULT_CONFIG,
      keep: { ...DEFAULT_CONFIG.keep, "plugin-mode-changes": 1 },
    });
    fs.listDir.mockResolvedValue([`1699999999999-${entry.id}.json`]);
    await writePluginModeChange(entry, { now: () => T });
    expect(fs.listDir).toHaveBeenCalledWith("/app/reports/plugin-mode-changes");
    expect(fs.deleteItem).toHaveBeenCalledTimes(1);
    expect(fs.deleteItem).toHaveBeenCalledWith(
      `/app/reports/plugin-mode-changes/1699999999999-${entry.id}.json`
    );
  });

  it("失败静默：writeFile 失败不抛并记 logDiag", async () => {
    fs.writeFile.mockRejectedValue(new Error("disk full"));
    await expect(writePluginModeChange(entry, { now: () => T })).resolves.toBeUndefined();
    expect(diag.logDiag).toHaveBeenCalledTimes(1);
    expect(diag.logDiag.mock.calls[0]?.[0]).toContain("writePluginModeChange");
  });

  it("失败静默：getAppDir 失败不抛", async () => {
    fs.getAppDir.mockRejectedValue(new Error("no app dir"));
    await expect(writePluginModeChange(entry, { now: () => T })).resolves.toBeUndefined();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });
});
