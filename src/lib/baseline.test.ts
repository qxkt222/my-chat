// lib/baseline.test.ts — 基准测试：4 项固定检查 + 模型补充 extra.json（契约 §5）
import { describe, it, expect, vi } from "vitest";

const fsMock = vi.hoisted(() => ({ getAppDir: vi.fn(), readFile: vi.fn() }));
const dbMock = vi.hoisted(() => ({ dbGetSetting: vi.fn(), dbGetStatus: vi.fn() }));

vi.mock("@/lib/ipc/fs", () => fsMock);
vi.mock("@/lib/ipc/db", () => dbMock);

import {
  BASELINE_PANEL_LOAD_TIMEOUT_MS,
  defaultBaselineDeps,
  runBaseline,
  type BaselineDeps,
} from "./baseline";

function baseDeps(over: Partial<BaselineDeps> = {}): Partial<BaselineDeps> {
  return {
    getAppDir: vi.fn(async () => "/app"),
    dbGetStatus: vi.fn(async () => JSON.stringify({ initialized: true })),
    dbGetSetting: vi.fn(async () => ""),
    readFile: vi.fn(async () => {
      throw new Error("ENOENT");
    }),
    hasShell: vi.fn(() => true),
    routeIds: vi.fn(() => ["chat", "settings"]),
    isPanelId: vi.fn(() => true),
    isPanelAvailable: vi.fn(() => true),
    isPanelEnabled: vi.fn(() => true),
    findPanelOwner: vi.fn(() => ({ loadPanel: async () => ({ default: () => null }) })),
    getMode: vi.fn<() => "normal" | "plugin">(() => "normal"),
    panelLoadTimeoutMs: 50,
    ...over,
  };
}

/** extra.json 可读 + 指定相对路径文件内容可读；其余路径抛 ENOENT。 */
function extraDeps(
  checksSpec: unknown[],
  files: Record<string, string> = {},
  over: Partial<BaselineDeps> = {}
): Partial<BaselineDeps> {
  const payload = JSON.stringify({ version: 1, checks: checksSpec });
  const readFile = vi.fn(async (path: string) => {
    if (path === "/app/baseline/extra.json") return payload;
    const hit = files[path];
    if (hit !== undefined) return hit;
    throw new Error(`ENOENT: ${path}`);
  });
  return baseDeps({ readFile, ...over });
}

function extraRaw(raw: string, over: Partial<BaselineDeps> = {}): Partial<BaselineDeps> {
  const readFile = vi.fn(async (path: string) => {
    if (path === "/app/baseline/extra.json") return raw;
    throw new Error(`ENOENT: ${path}`);
  });
  return baseDeps({ readFile, ...over });
}

describe("runBaseline — 全部通过", () => {
  it("固定 4 项 + extra 缺失 → ok:true，顺序与 id 稳定", async () => {
    const deps = baseDeps();
    const report = await runBaseline(deps);

    expect(report.ok).toBe(true);
    expect(report.mode).toBe("normal");
    expect(report.fixed.ok).toBe(true);
    expect(report.fixed.checks.map((c) => c.id)).toEqual([
      "app_started",
      "shell_render",
      "routes_reachable",
      "db_readable",
    ]);
    expect(report.fixed.checks.every((c) => c.ok)).toBe(true);
    expect(report.fixed.checks[2]?.detail).toBe("2/2");
    expect(report.extra).toEqual({ present: false, ok: true, checks: [] });
    // 读取的是 <app_data>/baseline/extra.json
    expect(deps.readFile).toHaveBeenCalledWith("/app/baseline/extra.json");
  });

  it("mode 取自 getMode（plugin）", async () => {
    const report = await runBaseline(baseDeps({ getMode: () => "plugin" }));
    expect(report.mode).toBe("plugin");
  });

  it("默认依赖超时为 5000ms，且依赖可整体省略给默认实现", () => {
    const d = defaultBaselineDeps();
    expect(d.panelLoadTimeoutMs).toBe(5000);
    expect(BASELINE_PANEL_LOAD_TIMEOUT_MS).toBe(5000);
    expect(d.routeIds().length).toBeGreaterThan(0);
    expect(d.isPanelId("chat")).toBe(true);
  });
});

describe("app_started", () => {
  it("getAppDir 失败 → ok:false 并带错误信息", async () => {
    const report = await runBaseline(
      baseDeps({
        getAppDir: vi.fn(async () => {
          throw new Error("app dir denied");
        }),
      })
    );
    const check = report.fixed.checks[0];
    expect(check?.id).toBe("app_started");
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("app dir denied");
    expect(report.fixed.ok).toBe(false);
    expect(report.ok).toBe(false);
    // 取不到 app_data：不尝试读 extra，extra 按不存在处理
    expect(report.extra).toEqual({ present: false, ok: true, checks: [] });
  });

  it("getAppDir 返回空串 → ok:false", async () => {
    const report = await runBaseline(baseDeps({ getAppDir: vi.fn(async () => "  ") }));
    expect(report.fixed.checks[0]?.ok).toBe(false);
  });

  it("dbGetStatus 非合法 JSON → ok:false", async () => {
    const report = await runBaseline(baseDeps({ dbGetStatus: vi.fn(async () => "{not json") }));
    const check = report.fixed.checks[0];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("invalid JSON");
  });

  it("dbGetStatus 失败 → ok:false", async () => {
    const report = await runBaseline(
      baseDeps({
        dbGetStatus: vi.fn(async () => {
          throw new Error("db down");
        }),
      })
    );
    const check = report.fixed.checks[0];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("db down");
  });

  it("getAppDir 与 dbGetStatus 都正常 → ok:true 且 detail 含 app_dir", async () => {
    const report = await runBaseline(baseDeps());
    const check = report.fixed.checks[0];
    expect(check?.ok).toBe(true);
    expect(check?.detail).toContain("/app");
  });
});

describe("shell_render", () => {
  it("hasShell 为 false → ok:false", async () => {
    const report = await runBaseline(baseDeps({ hasShell: () => false }));
    const check = report.fixed.checks[1];
    expect(check?.id).toBe("shell_render");
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("app-shell");
    expect(report.fixed.ok).toBe(false);
  });

  it("hasShell 抛错 → ok:false", async () => {
    const report = await runBaseline(
      baseDeps({
        hasShell: () => {
          throw new Error("no document");
        },
      })
    );
    expect(report.fixed.checks[1]?.ok).toBe(false);
    expect(report.fixed.checks[1]?.detail).toContain("no document");
  });

  it("hasShell 为 true → ok:true", async () => {
    const report = await runBaseline(baseDeps());
    expect(report.fixed.checks[1]?.ok).toBe(true);
  });
});

describe("routes_reachable", () => {
  it("未注册面板 → 失败；detail 写 ok/total 与失败 id", async () => {
    const report = await runBaseline(
      baseDeps({
        routeIds: () => ["chat", "ghost"],
        isPanelId: (id) => id !== "ghost",
      })
    );
    const check = report.fixed.checks[2];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("1/2");
    expect(check?.detail).toContain("ghost");
  });

  it("启用面板不可用 → 失败", async () => {
    const report = await runBaseline(baseDeps({ isPanelAvailable: (id) => id !== "chat" }));
    const check = report.fixed.checks[2];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("chat");
    expect(check?.detail).toContain("1/2");
  });

  it("用户停用的面板不算失败（跳过可用性/加载检查）", async () => {
    const findPanelOwner = vi.fn(() => ({ loadPanel: async () => ({}) }));
    const report = await runBaseline(
      baseDeps({
        isPanelEnabled: (id) => id !== "settings",
        isPanelAvailable: (id) => id !== "settings",
        findPanelOwner,
      })
    );
    const check = report.fixed.checks[2];
    expect(check?.ok).toBe(true);
    expect(check?.detail).toBe("2/2");
    expect(findPanelOwner).toHaveBeenCalledTimes(1);
    expect(findPanelOwner).toHaveBeenCalledWith("chat");
  });

  it("loadPanel reject → 失败", async () => {
    const report = await runBaseline(
      baseDeps({
        findPanelOwner: (id) =>
          id === "chat"
            ? { loadPanel: () => Promise.reject(new Error("chunk 404")) }
            : { loadPanel: async () => ({}) },
      })
    );
    const check = report.fixed.checks[2];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("chat");
  });

  it("loadPanel 超时 → 失败", async () => {
    const report = await runBaseline(
      baseDeps({
        panelLoadTimeoutMs: 10,
        findPanelOwner: (id) =>
          id === "chat"
            ? { loadPanel: () => new Promise<never>(() => {}) }
            : { loadPanel: async () => ({}) },
      })
    );
    const check = report.fixed.checks[2];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("chat");
  });

  it("找不到 owner → 失败", async () => {
    const report = await runBaseline(
      baseDeps({
        findPanelOwner: (id) => (id === "settings" ? undefined : { loadPanel: async () => ({}) }),
      })
    );
    const check = report.fixed.checks[2];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("settings");
  });

  it("无 loadPanel 的 owner 视为可达", async () => {
    const report = await runBaseline(baseDeps({ findPanelOwner: () => ({}) }));
    expect(report.fixed.checks[2]?.ok).toBe(true);
  });

  it("失败过多时 detail 只列前几个失败 id", async () => {
    const ids = ["r0", "r1", "r2", "r3", "r4", "r5", "r6"];
    const report = await runBaseline(
      baseDeps({
        routeIds: () => ids,
        isPanelId: () => false,
      })
    );
    const detail = report.fixed.checks[2]?.detail ?? "";
    expect(detail).toContain("0/7");
    expect(detail).toContain("r0");
    expect(detail).toContain("r4");
    expect(detail).not.toContain("r5");
    expect(detail).toContain("…");
  });

  it("routeIds 抛错 → 失败", async () => {
    const report = await runBaseline(
      baseDeps({
        routeIds: () => {
          throw new Error("no routes");
        },
      })
    );
    expect(report.fixed.checks[2]?.ok).toBe(false);
    expect(report.fixed.checks[2]?.detail).toContain("no routes");
  });
});

describe("db_readable", () => {
  it("dbGetSetting 返回字符串（含空串）→ ok:true", async () => {
    const deps = baseDeps();
    const report = await runBaseline(deps);
    const check = report.fixed.checks[3];
    expect(check?.id).toBe("db_readable");
    expect(check?.ok).toBe(true);
    expect(deps.dbGetSetting).toHaveBeenCalledWith("__baseline_probe__");
  });

  it("dbGetSetting reject → ok:false", async () => {
    const report = await runBaseline(
      baseDeps({
        dbGetSetting: vi.fn(async () => {
          throw new Error("sled locked");
        }),
      })
    );
    const check = report.fixed.checks[3];
    expect(check?.ok).toBe(false);
    expect(check?.detail).toContain("sled locked");
  });

  it("dbGetSetting 返回非字符串 → ok:false", async () => {
    const report = await runBaseline(
      baseDeps({ dbGetSetting: vi.fn(async () => null as unknown as string) })
    );
    expect(report.fixed.checks[3]?.ok).toBe(false);
  });
});

describe("ok = fixed.ok && extra.ok", () => {
  it("固定检查失败、extra 正常 → ok:false", async () => {
    const report = await runBaseline(baseDeps({ hasShell: () => false }));
    expect(report.fixed.ok).toBe(false);
    expect(report.extra.ok).toBe(true);
    expect(report.ok).toBe(false);
  });

  it("固定检查全过、extra 有失败项 → ok:false", async () => {
    const report = await runBaseline(
      extraDeps(
        [{ id: "c1", title: "缺文件", type: "file_exists", params: { path: "nope.txt" } }],
        {}
      )
    );
    expect(report.fixed.ok).toBe(true);
    expect(report.extra.ok).toBe(false);
    expect(report.ok).toBe(false);
  });
});

describe("extra.json — 读取与解析", () => {
  it("文件不存在（readFile 抛错）→ present:false, ok:true, checks:[]", async () => {
    const report = await runBaseline(baseDeps());
    expect(report.extra).toEqual({ present: false, ok: true, checks: [] });
  });

  it("JSON 坏 → present:true, ok:false, error", async () => {
    const report = await runBaseline(extraRaw("{not json"));
    expect(report.extra.present).toBe(true);
    expect(report.extra.ok).toBe(false);
    expect(report.extra.error).toContain("invalid JSON");
    expect(report.extra.checks).toEqual([]);
    expect(report.ok).toBe(false);
  });

  it("checks 非数组 → present:true, ok:false, error", async () => {
    const r1 = await runBaseline(extraRaw(JSON.stringify({ version: 1, checks: {} })));
    expect(r1.extra.present).toBe(true);
    expect(r1.extra.ok).toBe(false);
    expect(r1.extra.error).toBeTruthy();
    expect(r1.extra.checks).toEqual([]);

    const r2 = await runBaseline(extraRaw(JSON.stringify({ version: 1 })));
    expect(r2.extra.ok).toBe(false);
    expect(r2.extra.present).toBe(true);

    const r3 = await runBaseline(extraRaw("[]"));
    expect(r3.extra.ok).toBe(false);
    expect(r3.extra.present).toBe(true);
  });

  it("checks 为空数组 → present:true, ok:true", async () => {
    const report = await runBaseline(extraDeps([]));
    expect(report.extra).toEqual({ present: true, ok: true, checks: [] });
    expect(report.ok).toBe(true);
  });
});

describe("extra.json — 支持的 type", () => {
  it("route_present 通过/失败", async () => {
    const report = await runBaseline(
      extraDeps(
        [
          { id: "c1", title: "聊天存在", type: "route_present", params: { panel: "chat" } },
          { id: "c2", title: "没有的面板", type: "route_present", params: { panel: "ghost" } },
        ],
        {},
        { isPanelId: (id) => id === "chat" }
      )
    );
    expect(report.extra.present).toBe(true);
    expect(report.extra.checks[0]).toMatchObject({ id: "c1", title: "聊天存在", ok: true });
    expect(report.extra.checks[1]).toMatchObject({ id: "c2", title: "没有的面板", ok: false });
    expect(report.extra.ok).toBe(false);
  });

  it("panel_available 通过/失败", async () => {
    const report = await runBaseline(
      extraDeps(
        [
          { id: "a1", title: "可用", type: "panel_available", params: { panel: "chat" } },
          { id: "a2", title: "不可用", type: "panel_available", params: { panel: "draw" } },
        ],
        {},
        { isPanelAvailable: (id) => id !== "draw" }
      )
    );
    // 注意：固定检查 routes_reachable 也用 isPanelAvailable；这里只断言 extra 结果
    expect(report.extra.checks[0]).toMatchObject({ id: "a1", ok: true });
    expect(report.extra.checks[1]).toMatchObject({ id: "a2", ok: false });
    expect(report.extra.ok).toBe(false);
  });

  it("panel_load 通过 / reject / 超时 / 找不到 owner", async () => {
    const never = (): Promise<never> => new Promise<never>(() => {});
    const report = await runBaseline(
      extraDeps(
        [
          { id: "l1", title: "chat 加载", type: "panel_load", params: { panel: "chat" } },
          { id: "l2", title: "draw 加载", type: "panel_load", params: { panel: "draw" } },
          { id: "l3", title: "models 加载", type: "panel_load", params: { panel: "models" } },
          { id: "l4", title: "missing 加载", type: "panel_load", params: { panel: "missing" } },
        ],
        {},
        {
          panelLoadTimeoutMs: 10,
          findPanelOwner: (id) => {
            if (id === "chat") return { loadPanel: async () => ({}) };
            if (id === "draw") return { loadPanel: () => Promise.reject(new Error("boom")) };
            if (id === "models") return { loadPanel: never };
            return undefined;
          },
        }
      )
    );
    expect(report.extra.checks[0]).toMatchObject({ id: "l1", ok: true });
    expect(report.extra.checks[1]).toMatchObject({ id: "l2", ok: false });
    expect(report.extra.checks[2]).toMatchObject({ id: "l3", ok: false });
    expect(report.extra.checks[3]).toMatchObject({ id: "l4", ok: false });
    expect(report.extra.ok).toBe(false);
  });

  it("setting_present 通过/失败", async () => {
    const report = await runBaseline(
      extraDeps(
        [
          { id: "s1", title: "主题设置", type: "setting_present", params: { key: "theme" } },
          { id: "s2", title: "缺失设置", type: "setting_present", params: { key: "nope" } },
        ],
        {},
        {
          dbGetSetting: vi.fn(async (key: string) => (key === "theme" ? "dark" : "")),
        }
      )
    );
    expect(report.extra.checks[0]).toMatchObject({ id: "s1", ok: true });
    expect(report.extra.checks[1]).toMatchObject({ id: "s2", ok: false });
  });

  it("setting_present 读取抛错 → 失败", async () => {
    const report = await runBaseline(
      extraDeps(
        [{ id: "s1", title: "设置", type: "setting_present", params: { key: "theme" } }],
        {},
        {
          dbGetSetting: vi.fn(async () => {
            throw new Error("db error");
          }),
        }
      )
    );
    expect(report.extra.checks[0]?.ok).toBe(false);
    expect(report.extra.checks[0]?.detail).toContain("db error");
  });

  it("file_exists 通过/失败（相对 app_data 拼接）", async () => {
    const deps = extraDeps(
      [
        { id: "f1", title: "存在", type: "file_exists", params: { path: "data/note.txt" } },
        { id: "f2", title: "不存在", type: "file_exists", params: { path: "data/none.txt" } },
      ],
      { "/app/data/note.txt": "hi" }
    );
    const report = await runBaseline(deps);
    expect(report.extra.checks[0]).toMatchObject({ id: "f1", ok: true });
    expect(report.extra.checks[1]).toMatchObject({ id: "f2", ok: false });
    expect(deps.readFile).toHaveBeenCalledWith("/app/data/note.txt");
    expect(deps.readFile).toHaveBeenCalledWith("/app/data/none.txt");
  });

  it("file_contains 通过 / 不包含 / 读失败", async () => {
    const deps = extraDeps(
      [
        {
          id: "t1",
          title: "命中",
          type: "file_contains",
          params: { path: "data/a.txt", text: "world" },
        },
        {
          id: "t2",
          title: "未命中",
          type: "file_contains",
          params: { path: "data/a.txt", text: "nope" },
        },
        {
          id: "t3",
          title: "缺文件",
          type: "file_contains",
          params: { path: "data/b.txt", text: "x" },
        },
      ],
      { "/app/data/a.txt": "hello world" }
    );
    const report = await runBaseline(deps);
    expect(report.extra.checks[0]).toMatchObject({ id: "t1", ok: true });
    expect(report.extra.checks[1]).toMatchObject({ id: "t2", ok: false });
    expect(report.extra.checks[2]).toMatchObject({ id: "t3", ok: false });
    expect(deps.readFile).toHaveBeenCalledWith("/app/data/a.txt");
  });
});

describe("extra.json — 无效条目", () => {
  it("未知 type / 缺 params / 缺字段 / 非对象 → invalid check", async () => {
    const report = await runBaseline(
      extraDeps([
        { id: "x1", title: "未知类型", type: "bogus", params: {} },
        { id: "x2", title: "缺参数对象", type: "route_present" },
        { id: "x3", title: "缺 panel", type: "route_present", params: {} },
        { id: "x4", title: "缺 key", type: "setting_present", params: {} },
        { id: "x5", title: "缺 text", type: "file_contains", params: { path: "a.txt" } },
        { id: "x6", title: "缺路径", type: "file_exists", params: {} },
        "not-an-object",
        { title: "缺 id", type: "route_present", params: { panel: "chat" } },
      ])
    );
    expect(report.extra.present).toBe(true);
    expect(report.extra.ok).toBe(false);
    expect(report.extra.checks).toHaveLength(8);
    for (const check of report.extra.checks) {
      expect(check.ok).toBe(false);
      expect(check.detail.startsWith("invalid check:")).toBe(true);
    }
    expect(report.extra.checks[0]).toMatchObject({ id: "x1", title: "未知类型" });
    expect(report.extra.checks[1]).toMatchObject({ id: "x2", title: "缺参数对象" });
    expect(report.extra.checks[6]).toMatchObject({ id: "#6", title: "#6" });
    expect(report.extra.checks[7]).toMatchObject({ id: "#7", title: "缺 id" });
  });
});
