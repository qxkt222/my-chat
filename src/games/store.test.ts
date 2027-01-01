// games/store.test.ts — 小游戏存储：分数/存档/键位经内核 `games` ns，用户游戏经 host.fs，内核不可用降级为内存模式。
import { describe, expect, it, vi } from "vitest";
import type { JsonObject } from "@/kernel/types";
import { KernelRpcError } from "@/kernel/types";
import { createGamesStore, createShellServices, isKernelUnavailableError } from "./store";
import type { GameShellServices } from "./ui/services";

interface FakeKernelData {
  scores: Record<string, { best: number; plays: number; updatedAt: number }>;
  saves: Record<string, unknown>;
  keybinds: Record<string, Record<string, string[]>>;
  windowMode: string | null;
  calls: Array<{ ns: string; method: string; args: JsonObject }>;
  failAll: boolean;
  failCodes: Set<string>;
}

interface FakeKernel {
  rpc(ns: string, method: string, args?: JsonObject): Promise<unknown>;
  scores: FakeKernelData["scores"];
  saves: FakeKernelData["saves"];
  keybinds: FakeKernelData["keybinds"];
  windowMode: string | null;
  calls: FakeKernelData["calls"];
  failAll: boolean;
  failCodes: FakeKernelData["failCodes"];
}

function makeKernel(): FakeKernel {
  const data: FakeKernelData = {
    scores: {},
    saves: {},
    keybinds: {},
    windowMode: null,
    calls: [],
    failAll: false,
    failCodes: new Set(),
  };
  const kernel: FakeKernel = {
    get scores() {
      return data.scores;
    },
    get saves() {
      return data.saves;
    },
    get keybinds() {
      return data.keybinds;
    },
    get windowMode() {
      return data.windowMode;
    },
    set windowMode(v: string | null) {
      data.windowMode = v;
    },
    get calls() {
      return data.calls;
    },
    get failAll() {
      return data.failAll;
    },
    set failAll(v: boolean) {
      data.failAll = v;
    },
    get failCodes() {
      return data.failCodes;
    },
    async rpc(ns: string, method: string, args: JsonObject = {}): Promise<unknown> {
      data.calls.push({ ns, method, args });
      if (data.failAll) throw new KernelRpcError("kernel/starting", "kernel is starting");
      switch (method) {
        case "listScores":
          return Object.entries(data.scores).map(([gameId, r]) => ({ gameId, ...r }));
        case "listSaves":
          return Object.entries(data.saves).map(([gameId, state]) => ({ gameId, state }));
        case "listKeybinds":
          return Object.entries(data.keybinds).map(([gameId, binds]) => ({ gameId, binds }));
        case "getGlobal":
          return { schemaVersion: 1, windowMode: data.windowMode };
        case "recordScore": {
          const gameId = args["gameId"] as string;
          const score = (args["score"] as number) ?? 0;
          const prev = data.scores[gameId] ?? { best: 0, plays: 0, updatedAt: 0 };
          const safe = Number.isFinite(score) ? score : 0;
          const record = {
            best: Math.max(prev.best, safe),
            plays: prev.plays + 1,
            updatedAt: 1_700_000_000_000,
          };
          data.scores[gameId] = record;
          return { record, isNewBest: safe > prev.best };
        }
        case "putSave":
          data.saves[args["gameId"] as string] = args["state"];
          return { gameId: args["gameId"], state: args["state"] };
        case "deleteSave":
          delete data.saves[args["gameId"] as string];
          return { deleted: true };
        case "putKeybinds":
          data.keybinds[args["gameId"] as string] = args["binds"] as Record<string, string[]>;
          return { gameId: args["gameId"], binds: args["binds"] };
        case "deleteKeybinds":
          delete data.keybinds[args["gameId"] as string];
          return { deleted: true };
        case "removeGame":
          delete data.scores[args["gameId"] as string];
          delete data.saves[args["gameId"] as string];
          delete data.keybinds[args["gameId"] as string];
          return { gameId: args["gameId"], removed: { score: true, save: true, keybinds: true } };
        case "setWindowMode":
          data.windowMode = args["windowMode"] as string;
          return { schemaVersion: 1, windowMode: data.windowMode };
        default:
          throw new KernelRpcError(`games/${method}-unknown`, `unknown ${method}`);
      }
    },
  };
  return kernel;
}

function makeMemHostFs(root = "/data/v6/files") {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const parentOf = (p: string): string => {
    const idx = p.lastIndexOf("/");
    return idx <= 0 ? "" : p.slice(0, idx);
  };
  const ensureDirs = (p: string): void => {
    let cur = parentOf(p);
    while (cur !== "") {
      dirs.add(cur);
      cur = parentOf(cur);
    }
  };
  for (const d of ["/data", "/data/v6", "/data/v6/files"]) dirs.add(d);
  return {
    root,
    files,
    dirs,
    async filesRoot() {
      return root;
    },
    async list(path: string) {
      if (!dirs.has(path)) throw new Error(`list: ${path}`);
      const prefix = `${path}/`;
      const names = new Set<string>();
      for (const f of files.keys()) {
        if (f.startsWith(prefix)) {
          const first = f.slice(prefix.length).split("/")[0];
          if (first !== undefined && first !== "") names.add(first);
        }
      }
      for (const d of dirs) {
        if (d.startsWith(prefix)) {
          const first = d.slice(prefix.length).split("/")[0];
          if (first !== undefined && first !== "") names.add(first);
        }
      }
      return [...names].sort();
    },
    async readText(path: string) {
      const d = files.get(path);
      if (d === undefined) throw new Error(`read: ${path}`);
      return dec.decode(d);
    },
    async readBytes(path: string) {
      const d = files.get(path);
      if (d === undefined) throw new Error(`read: ${path}`);
      return d;
    },
    async writeText(path: string, content: string) {
      ensureDirs(path);
      files.set(path, enc.encode(content));
    },
    async writeBytes(path: string, data: Uint8Array) {
      ensureDirs(path);
      files.set(path, data);
    },
    async mkdir(path: string) {
      ensureDirs(`${path}/x`);
    },
    async remove(path: string) {
      const prefix = `${path}/`;
      files.delete(path);
      dirs.delete(path);
      for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
      for (const d of [...dirs]) if (d.startsWith(prefix)) dirs.delete(d);
    },
  };
}

function makeStore() {
  const kernel = makeKernel();
  const fs = makeMemHostFs();
  const store = createGamesStore({
    kernel: { rpc: (ns, method, args) => kernel.rpc(ns, method, args ?? {}) as never },
    host: { fs },
    now: () => 1_700_000_000_000,
  });
  return { kernel, fs, store };
}

function seedUserGame(fs: ReturnType<typeof makeMemHostFs>, id: string, name: string) {
  const dir = `${fs.root}/games/${id}`;
  fs.dirs.add(`${fs.root}/games`);
  fs.dirs.add(dir);
  fs.files.set(
    `${dir}/manifest.json`,
    new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, id, name }))
  );
  fs.files.set(`${dir}/game.js`, new TextEncoder().encode("export function mount() {}"));
}

describe("isKernelUnavailableError", () => {
  it("kernel/* 与 permission/* 与非 RPC 错误视为不可用；业务错误码不算", () => {
    expect(isKernelUnavailableError(new KernelRpcError("kernel/starting", "x"))).toBe(true);
    expect(isKernelUnavailableError(new KernelRpcError("kernel/http-error", "x"))).toBe(true);
    expect(isKernelUnavailableError(new KernelRpcError("permission/denied", "x"))).toBe(true);
    expect(isKernelUnavailableError(new Error("fetch failed"))).toBe(true);
    expect(isKernelUnavailableError(null)).toBe(true);
    expect(isKernelUnavailableError(new KernelRpcError("games/invalid-keybinds", "x"))).toBe(false);
  });
});

describe("GamesStore load / scan", () => {
  it("从内核拉三表 + 窗口模式，并扫描 <filesRoot>/games 下的用户游戏", async () => {
    const { kernel, fs, store } = makeStore();
    kernel.scores["snake"] = { best: 120, plays: 4, updatedAt: 100 };
    kernel.saves["snake"] = { len: 5 };
    kernel.keybinds["snake"] = { up: ["w"] };
    kernel.windowMode = "window";
    seedUserGame(fs, "my-game", "My Game");

    await store.load(["snake"]);

    const s = store.getState();
    expect(s.loaded).toBe(true);
    expect(s.degraded).toBe(false);
    expect(s.scores["snake"]).toEqual({ best: 120, plays: 4, updatedAt: 100 });
    expect(s.saves["snake"]).toEqual({ len: 5 });
    expect(s.keybinds["snake"]).toEqual({ up: ["w"] });
    expect(s.windowMode).toBe("window");
    expect(s.userGames.map((g) => g.meta.id)).toEqual(["my-game"]);
    expect(s.gamesDir).toBe("/data/v6/files/games");
    expect(kernel.calls.map((c) => `${c.ns}/${c.method}`)).toEqual([
      "games/listScores",
      "games/listSaves",
      "games/listKeybinds",
      "games/getGlobal",
    ]);
  });

  it("load 幂等：重复调用不重发内核请求", async () => {
    const { kernel, store } = makeStore();
    await store.load([]);
    await store.load([]);
    expect(kernel.calls.filter((c) => c.method === "listScores")).toHaveLength(1);
  });

  it("内核不可用：degraded=true 仍 loaded；重试 reload 后恢复", async () => {
    const { kernel, store } = makeStore();
    kernel.failAll = true;
    await store.load([]);
    expect(store.getState().loaded).toBe(true);
    expect(store.getState().degraded).toBe(true);
    expect(store.getState().lastError).toContain("kernel is starting");

    // 降级期间仍可游玩并本地记分
    expect(store.recordScore("snake", 30)).toBe(true);
    expect(store.getState().scores["snake"]?.best).toBe(30);
    await store.flush();

    kernel.failAll = false;
    kernel.scores["snake"] = { best: 50, plays: 2, updatedAt: 9 };
    await store.reload([]);
    expect(store.getState().degraded).toBe(false);
    expect(store.getState().scores["snake"]?.best).toBe(50);
  });
});

describe("GamesStore 分数 / 存档 / 键位", () => {
  it("recordScore：本地 computeScore 立即生效 + 内核 recordScore 落库；只升不降", async () => {
    const { kernel, store } = makeStore();
    await store.load([]);
    expect(store.recordScore("snake", 10)).toBe(true);
    expect(store.recordScore("snake", 5)).toBe(false);
    expect(store.recordScore("snake", 20)).toBe(true);
    expect(store.getState().scores["snake"]).toEqual({
      best: 20,
      plays: 3,
      updatedAt: 1_700_000_000_000,
    });
    await store.flush();
    expect(kernel.scores["snake"]).toEqual({ best: 20, plays: 3, updatedAt: 1_700_000_000_000 });
    expect(store.getState().degraded).toBe(false);
  });

  it("recordScore：非有限分数按 0；空 gameId 返回 false 不发请求", async () => {
    const { kernel, store } = makeStore();
    await store.load([]);
    expect(store.recordScore("", 10)).toBe(false);
    expect(kernel.calls.some((c) => c.method === "recordScore")).toBe(false);
    expect(store.recordScore("snake", Number.NaN)).toBe(false);
    await store.flush();
    expect(kernel.scores["snake"]?.best).toBe(0);
  });

  it("saveState / loadState / clearSave：JSON 往返归一（undefined → null）并同步内核", async () => {
    const { kernel, store } = makeStore();
    await store.load([]);
    store.saveState("g", { a: 1, nested: { b: [1, 2] } });
    expect(store.loadState("g")).toEqual({ a: 1, nested: { b: [1, 2] } });
    store.saveState("u", undefined);
    expect(store.loadState("u")).toBeNull();
    await store.flush();
    expect(kernel.saves["g"]).toEqual({ a: 1, nested: { b: [1, 2] } });
    expect(kernel.saves["u"]).toBeNull();

    store.clearSave("g");
    expect(store.loadState("g")).toBeNull();
    await store.flush();
    expect(kernel.saves["g"]).toBeUndefined();

    // 不可序列化（循环引用）静默忽略，不写不报
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    store.saveState("g", cyclic);
    expect(store.loadState("g")).toBeNull();
  });

  it("setKeybind：归一化写入 + putKeybinds；清空后 deleteKeybinds；resetKeybinds 清覆盖", async () => {
    const { kernel, store } = makeStore();
    await store.load([]);
    store.setKeybind("snake", "up", ["W", "w", "ArrowUp"]);
    expect(store.getState().keybinds["snake"]).toEqual({ up: ["w", "ArrowUp"] });
    await store.flush();
    expect(kernel.keybinds["snake"]).toEqual({ up: ["w", "ArrowUp"] });

    store.setKeybind("snake", "up", []);
    expect(store.getState().keybinds["snake"]).toBeUndefined();
    await store.flush();
    expect(kernel.keybinds["snake"]).toBeUndefined();
    expect(kernel.calls.some((c) => c.method === "deleteKeybinds")).toBe(true);

    store.setKeybind("g2", "pause", ["p"]);
    await store.flush();
    store.resetKeybinds("g2");
    expect(store.getState().keybinds["g2"]).toBeUndefined();
    await store.flush();
    expect(kernel.keybinds["g2"]).toBeUndefined();
  });

  it("setKeybind 对同一游戏追加动作时保留已有覆盖", async () => {
    const { kernel, store } = makeStore();
    await store.load([]);
    store.setKeybind("snake", "up", ["w"]);
    store.setKeybind("snake", "pause", ["p"]);
    await store.flush();
    expect(kernel.keybinds["snake"]).toEqual({ up: ["w"], pause: ["p"] });
  });

  it("setWindowMode：内核成功返回 true 并更新；内核不可用返回 false、降级但会话内仍生效", async () => {
    const { kernel, store } = makeStore();
    await store.load([]);
    await expect(store.setWindowMode("window")).resolves.toBe(true);
    expect(store.getState().windowMode).toBe("window");
    expect(kernel.windowMode).toBe("window");

    kernel.failAll = true;
    await expect(store.setWindowMode("inline")).resolves.toBe(false);
    expect(store.getState().windowMode).toBe("inline");
    expect(store.getState().degraded).toBe(true);
  });
});

describe("GamesStore 用户游戏导入 / 导出 / 删除", () => {
  it("removeUserGame：删目录 + games/removeGame 清数据 + 重扫", async () => {
    const { kernel, fs, store } = makeStore();
    seedUserGame(fs, "my-game", "My Game");
    kernel.scores["my-game"] = { best: 9, plays: 1, updatedAt: 1 };
    kernel.saves["my-game"] = { x: 1 };
    kernel.keybinds["my-game"] = { up: ["w"] };
    await store.load([]);
    expect(store.getState().userGames).toHaveLength(1);

    const res = await store.removeUserGame("my-game");
    expect(res).toEqual({ ok: true });
    expect(fs.dirs.has("/data/v6/files/games/my-game")).toBe(false);
    expect(kernel.scores["my-game"]).toBeUndefined();
    expect(kernel.saves["my-game"]).toBeUndefined();
    expect(kernel.keybinds["my-game"]).toBeUndefined();
    expect(store.getState().userGames).toEqual([]);
    expect(store.getState().scores["my-game"]).toBeUndefined();
  });

  it("removeUserGame：非法 id 直接拒绝", async () => {
    const { store } = makeStore();
    const res = await store.removeUserGame("../evil");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("无效");
  });

  it("exportGame：目录不存在返回错误；存在则写 <filesRoot>/exports/<id>.mychat-game", async () => {
    const { fs, store } = makeStore();
    await store.load([]);
    const missing = await store.exportGame("ghost");
    expect(missing).toEqual({ ok: false, error: "游戏不存在" });

    seedUserGame(fs, "my-game", "My Game");
    const res = await store.exportGame("my-game");
    expect(res.ok).toBe(true);
    expect(res.path).toBe("/data/v6/files/exports/my-game.mychat-game");
  });

  it("importGame：读取源 zip 落盘并重扫出新游戏", async () => {
    const { zipFiles } = await import("@/lib/zip");
    const { fs, store } = makeStore();
    await store.load(["snake"]);
    const zip = await zipFiles([
      {
        name: "manifest.json",
        data: new TextEncoder().encode(
          JSON.stringify({ schemaVersion: 1, id: "imported", name: "Imported" })
        ),
      },
      { name: "game.js", data: new TextEncoder().encode("export function mount() {}") },
    ]);
    fs.files.set("/picked/g.mychat-game", zip);
    const res = await store.importGame("/picked/g.mychat-game", ["snake"]);
    expect(res).toEqual({ ok: true, id: "imported" });
    expect(store.getState().userGames.map((g) => g.meta.id)).toEqual(["imported"]);

    // 与内置冲突 → 失败
    const conflictZip = await zipFiles([
      {
        name: "manifest.json",
        data: new TextEncoder().encode(
          JSON.stringify({ schemaVersion: 1, id: "snake", name: "Snake" })
        ),
      },
      { name: "game.js", data: new TextEncoder().encode("x") },
    ]);
    fs.files.set("/picked/c.mychat-game", conflictZip);
    const conflict = await store.importGame("/picked/c.mychat-game", ["snake"]);
    expect(conflict.ok).toBe(false);
  });
});

describe("createShellServices", () => {
  it("适配 GameShellServices：最高分/键位引用稳定、recordScore 新纪录 toast 由 GameShell 负责", async () => {
    const { store } = makeStore();
    const toast = vi.fn();
    const t = (key: string) => key;
    const services: GameShellServices = createShellServices(store, {
      t,
      toast,
      fs: {
        list: () => Promise.reject(new Error("unused")),
        readText: () => Promise.reject(new Error("unused")),
        readBytes: () => Promise.reject(new Error("unused")),
        writeText: () => Promise.resolve(),
        writeBytes: () => Promise.resolve(),
        mkdir: () => Promise.resolve(),
        remove: () => Promise.resolve(),
      },
    });
    await store.load([]);
    let notified = 0;
    const off = services.subscribe(() => {
      notified += 1;
    });
    expect(services.getBest("snake")).toBe(0);
    expect(services.recordScore("snake", 12)).toBe(true);
    expect(services.getBest("snake")).toBe(12);
    expect(notified).toBeGreaterThan(0);
    expect(toast).not.toHaveBeenCalled();
    services.setKeybind("snake", "up", ["w"]);
    const first = services.getKeybinds("snake");
    expect(first).toEqual({ up: ["w"] });
    expect(services.getKeybinds("snake")).toBe(first);
    services.saveState("snake", { s: 1 });
    expect(services.loadState("snake")).toEqual({ s: 1 });
    services.clearSave("snake");
    expect(services.loadState("snake")).toBeNull();
    services.resetKeybinds("snake");
    expect(services.getKeybinds("snake")).toBeUndefined();
    off();
    await store.flush();
  });
});
