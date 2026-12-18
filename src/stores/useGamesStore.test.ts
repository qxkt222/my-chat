// @vitest-environment jsdom
// stores/useGamesStore.test.ts — 小游戏状态（契约 §7）：加载、分数、存档、键位、窗口模式、导入、删除
import { beforeEach, describe, it, expect, vi } from "vitest";
import { zipFiles, type ZipEntryInput } from "@/lib/zip";
import {
  GAMES_KEYBINDS_KEY,
  GAMES_SAVES_KEY,
  GAMES_SCORES_KEY,
  readKeybinds,
  readSave,
} from "@/games/storage";
import type { GameEntry, GameMeta } from "@/games/types";

const mocks = vi.hoisted(() => {
  const state = {
    dirs: new Set<string>(["/app", "/app/games"]),
    files: new Map<string, string>(),
    bytes: new Map<string, string>(),
  };
  const settings = new Map<string, string>();

  function normalize(path: string): string {
    const p = path.replace(/\\/g, "/");
    return p.length > 1 ? p.replace(/\/+$/, "") : p;
  }

  function ensureDir(path: string): void {
    let cur = normalize(path);
    while (cur && cur !== "/") {
      state.dirs.add(cur);
      const idx = cur.lastIndexOf("/");
      cur = idx > 0 ? cur.slice(0, idx) : "";
    }
    state.dirs.add("/");
  }

  function childrenOf(dir: string): string[] {
    const prefix = `${dir}/`;
    const names = new Set<string>();
    const add = (p: string): void => {
      if (!p.startsWith(prefix)) return;
      const rest = p.slice(prefix.length);
      const seg = rest.split("/")[0];
      if (seg) names.add(seg);
    };
    for (const d of state.dirs) add(d);
    for (const f of state.files.keys()) add(f);
    for (const b of state.bytes.keys()) add(b);
    return [...names].sort();
  }

  function removeTree(path: string): void {
    const target = normalize(path);
    const prefix = `${target}/`;
    let removed = false;
    for (const k of [...state.files.keys()]) {
      if (k === target || k.startsWith(prefix)) {
        state.files.delete(k);
        removed = true;
      }
    }
    for (const k of [...state.bytes.keys()]) {
      if (k === target || k.startsWith(prefix)) {
        state.bytes.delete(k);
        removed = true;
      }
    }
    for (const d of [...state.dirs]) {
      if (d === target || d.startsWith(prefix)) {
        state.dirs.delete(d);
        removed = true;
      }
    }
    if (!removed) throw new Error(`Delete error: not found: ${path}`);
  }

  function encodeTextBase64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  const fs = {
    getAppDir: vi.fn(async (): Promise<string> => "/app"),
    listDir: vi.fn(async (path: string): Promise<string[]> => {
      const dir = normalize(path);
      if (!state.dirs.has(dir)) throw new Error(`List dir error: not found: ${path}`);
      return childrenOf(dir);
    }),
    readFile: vi.fn(async (path: string): Promise<string> => {
      const p = normalize(path);
      const value = state.files.get(p);
      if (value === undefined) throw new Error(`Read error: not found: ${path}`);
      return value;
    }),
    readFileBytes: vi.fn(async (path: string): Promise<string> => {
      const p = normalize(path);
      const b = state.bytes.get(p);
      if (b !== undefined) return b;
      const text = state.files.get(p);
      if (text !== undefined) return encodeTextBase64(text);
      throw new Error(`Read error: not found: ${path}`);
    }),
    writeFile: vi.fn(async (path: string, content: string): Promise<void> => {
      const p = normalize(path);
      const idx = p.lastIndexOf("/");
      if (idx > 0) ensureDir(p.slice(0, idx));
      state.files.set(p, content);
      state.bytes.delete(p);
    }),
    writeFileBytes: vi.fn(async (path: string, data: string): Promise<void> => {
      const p = normalize(path);
      const idx = p.lastIndexOf("/");
      if (idx > 0) ensureDir(p.slice(0, idx));
      state.bytes.set(p, data);
    }),
    createDir: vi.fn(async (path: string): Promise<void> => {
      ensureDir(path);
    }),
    deleteItem: vi.fn(async (path: string): Promise<void> => {
      removeTree(path);
    }),
  };

  function reset(): void {
    state.dirs.clear();
    state.dirs.add("/app");
    state.dirs.add("/app/games");
    state.files.clear();
    state.bytes.clear();
    settings.clear();
  }

  return {
    state,
    settings,
    fs,
    reset,
    dbGetSetting: vi.fn<(key: string) => Promise<string>>(),
    dbSaveSetting: vi.fn<(key: string, value: string) => Promise<void>>(),
  };
});

vi.mock("@/lib/ipc/fs", () => mocks.fs);
vi.mock("@/lib/ipc/db", () => ({
  dbGetSetting: mocks.dbGetSetting,
  dbSaveSetting: mocks.dbSaveSetting,
}));

import { __resetGamesStoreForTests, useGamesStore } from "./useGamesStore";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function makeMeta(id: string, overrides: Partial<GameMeta> = {}): GameMeta {
  return {
    id,
    titleKey: `games.${id}.title`,
    descKey: `games.${id}.desc`,
    category: "arcade",
    controls: {},
    hasScore: true,
    hasSave: false,
    order: 10,
    width: 0,
    height: 0,
    source: "builtin",
    ...overrides,
  };
}

function seedGame(
  dirName: string,
  manifest: Record<string, unknown> = {},
  code = "export function mount() { return () => {}; }"
): void {
  const dir = `/app/games/${dirName}`;
  const full: Record<string, unknown> = {
    schemaVersion: 1,
    id: dirName,
    name: dirName,
    ...manifest,
  };
  mocks.state.dirs.add(dir);
  mocks.state.files.set(`${dir}/manifest.json`, JSON.stringify(full));
  const entry = typeof full.entry === "string" ? full.entry : "game.js";
  mocks.state.files.set(`${dir}/${entry}`, code);
}

function textEntry(name: string, text: string): ZipEntryInput {
  return { name, data: new TextEncoder().encode(text) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reset();
  localStorage.clear();
  mocks.dbGetSetting.mockImplementation(async (key: string) => mocks.settings.get(key) ?? "");
  mocks.dbSaveSetting.mockImplementation(async (key: string, value: string) => {
    mocks.settings.set(key, value);
  });
  __resetGamesStoreForTests();
});

describe("初始状态与 setBuiltin", () => {
  it("初始 state 符合契约 §7", () => {
    const s = useGamesStore.getState();
    expect(s.builtin).toEqual([]);
    expect(s.userGames).toEqual([]);
    expect(s.userErrors).toEqual([]);
    expect(s.scores).toEqual({});
    expect(s.saves).toEqual({});
    expect(s.keybinds).toEqual({});
    expect(s.windowMode).toBe("inline");
    expect(s.loaded).toBe(false);
    expect(s.scanning).toBe(false);
  });

  it("setBuiltin 注入内置列表", () => {
    const entry: GameEntry = { meta: makeMeta("snake"), Component: () => null };
    useGamesStore.getState().setBuiltin([entry]);
    expect(useGamesStore.getState().builtin).toEqual([entry]);
  });
});

describe("load 与 scanUserGames", () => {
  it("读取 localStorage 三表 + games_window_mode，并扫描用户游戏", async () => {
    localStorage.setItem(
      GAMES_SCORES_KEY,
      JSON.stringify({ snake: { best: 5, plays: 2, updatedAt: 1 } })
    );
    localStorage.setItem(GAMES_SAVES_KEY, JSON.stringify({ snake: { cells: [1] } }));
    localStorage.setItem(GAMES_KEYBINDS_KEY, JSON.stringify({ snake: { up: ["w"] } }));
    mocks.settings.set("games_window_mode", "window");
    seedGame("custom-a", { name: "Custom A", hasScore: true });

    await useGamesStore.getState().load();

    const s = useGamesStore.getState();
    expect(mocks.dbGetSetting).toHaveBeenCalledWith("games_window_mode");
    expect(s.loaded).toBe(true);
    expect(s.scanning).toBe(false);
    expect(s.windowMode).toBe("window");
    expect(s.scores).toEqual({ snake: { best: 5, plays: 2, updatedAt: 1 } });
    expect(s.saves).toEqual({ snake: { cells: [1] } });
    expect(s.keybinds).toEqual({ snake: { up: ["w"] } });
    expect(s.userGames.map((g) => g.meta.id)).toEqual(["custom-a"]);
    expect(s.userGames[0]?.meta.hasScore).toBe(true);
    expect(s.userErrors).toEqual([]);
  });

  it("窗口模式缺失 / 非法 / 读取失败都回退 inline", async () => {
    await useGamesStore.getState().load();
    expect(useGamesStore.getState().windowMode).toBe("inline");

    __resetGamesStoreForTests();
    mocks.settings.set("games_window_mode", "bogus");
    await useGamesStore.getState().load();
    expect(useGamesStore.getState().windowMode).toBe("inline");

    __resetGamesStoreForTests();
    mocks.dbGetSetting.mockRejectedValueOnce(new Error("db down"));
    await expect(useGamesStore.getState().load()).resolves.toBeUndefined();
    expect(useGamesStore.getState().windowMode).toBe("inline");
    expect(useGamesStore.getState().loaded).toBe(true);
  });

  it("load 幂等：loaded 为真后不再读设置 / 不再扫描", async () => {
    await useGamesStore.getState().load();
    expect(mocks.dbGetSetting).toHaveBeenCalledTimes(1);
    const listCalls = mocks.fs.listDir.mock.calls.length;

    await useGamesStore.getState().load();
    expect(mocks.dbGetSetting).toHaveBeenCalledTimes(1);
    expect(mocks.fs.listDir.mock.calls.length).toBe(listCalls);
  });

  it("load 扫描时用 builtinIds 拒绝与内置冲突的用户游戏，坏项进 userErrors", async () => {
    const snakeEntry: GameEntry = { meta: makeMeta("snake") };
    useGamesStore.getState().setBuiltin([snakeEntry]);
    seedGame("ok-game", { name: "OK" });
    seedGame("fake-snake", { id: "snake", name: "Fake Snake" });
    seedGame("bad-json", {});
    mocks.state.files.set("/app/games/bad-json/manifest.json", "{oops");

    await useGamesStore.getState().load();

    const s = useGamesStore.getState();
    expect(s.userGames.map((g) => g.meta.id)).toEqual(["ok-game"]);
    expect(s.userErrors).toHaveLength(2);
    expect(s.userErrors.join("\n")).toMatch(/冲突/);
    expect(s.userErrors.join("\n")).toMatch(/^bad-json: /m);
  });

  it("scanUserGames 动作：重扫目录并更新 userGames / userErrors", async () => {
    await useGamesStore.getState().load();
    expect(useGamesStore.getState().userGames).toEqual([]);

    seedGame("late-game", { name: "Late" });
    await useGamesStore.getState().scanUserGames();
    expect(useGamesStore.getState().userGames.map((g) => g.meta.id)).toEqual(["late-game"]);
    expect(useGamesStore.getState().scanning).toBe(false);
  });
});

describe("recordScore", () => {
  it("首局为新纪录；低分不覆盖 best 但 plays +1；同步写 localStorage 与 state", () => {
    const store = useGamesStore.getState();
    expect(store.recordScore("snake", 10)).toBe(true);
    expect(useGamesStore.getState().scores["snake"]).toMatchObject({ best: 10, plays: 1 });
    expect(JSON.parse(localStorage.getItem(GAMES_SCORES_KEY) ?? "{}")).toEqual({
      snake: expect.objectContaining({ best: 10, plays: 1 }),
    });

    expect(useGamesStore.getState().recordScore("snake", 4)).toBe(false);
    expect(useGamesStore.getState().scores["snake"]).toMatchObject({ best: 10, plays: 2 });

    expect(useGamesStore.getState().recordScore("snake", 12)).toBe(true);
    expect(useGamesStore.getState().scores["snake"]).toMatchObject({ best: 12, plays: 3 });
  });

  it("非有限数分数按 0；不影响其它游戏", () => {
    useGamesStore.getState().recordScore("g2048", 100);
    expect(useGamesStore.getState().recordScore("snake", Number.NaN)).toBe(false);
    expect(useGamesStore.getState().scores["snake"]).toMatchObject({ best: 0, plays: 1 });
    expect(useGamesStore.getState().scores["g2048"]).toMatchObject({ best: 100, plays: 1 });
  });
});

describe("存档 saveState / loadState / clearSave", () => {
  it("写入 state 与 localStorage；可读回；clearSave 清掉", () => {
    useGamesStore.getState().saveState("snake", { level: 2, cells: [1, 2, 3] });
    expect(useGamesStore.getState().saves["snake"]).toEqual({ level: 2, cells: [1, 2, 3] });
    expect(readSave("snake")).toEqual({ level: 2, cells: [1, 2, 3] });
    expect(useGamesStore.getState().loadState("snake")).toEqual({ level: 2, cells: [1, 2, 3] });
    expect(useGamesStore.getState().loadState("missing")).toBeNull();

    useGamesStore.getState().clearSave("snake");
    expect("snake" in useGamesStore.getState().saves).toBe(false);
    expect(readSave("snake")).toBeNull();
    expect(useGamesStore.getState().loadState("snake")).toBeNull();
  });

  it("不可序列化状态被忽略（不写盘、不改 state）", () => {
    useGamesStore.getState().saveState("snake", { ok: true });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    useGamesStore.getState().saveState("snake", circular);
    expect(useGamesStore.getState().saves["snake"]).toEqual({ ok: true });

    useGamesStore.getState().saveState("other", undefined);
    expect("other" in useGamesStore.getState().saves).toBe(false);
  });

  it("loadState 在 state 未加载时可回退读 localStorage", () => {
    localStorage.setItem(GAMES_SAVES_KEY, JSON.stringify({ g2048: { board: [2, 4] } }));
    expect(useGamesStore.getState().loadState("g2048")).toEqual({ board: [2, 4] });
  });
});

describe("键位 setKeybind / resetKeybinds", () => {
  it("归一化后写入 state 与 localStorage；空数组删除该动作覆盖", () => {
    useGamesStore.getState().setKeybind("snake", "up", ["W", "ArrowUp"]);
    expect(useGamesStore.getState().keybinds).toEqual({ snake: { up: ["w", "ArrowUp"] } });
    expect(readKeybinds()).toEqual({ snake: { up: ["w", "ArrowUp"] } });

    useGamesStore.getState().setKeybind("snake", "action", [" "]);
    expect(useGamesStore.getState().keybinds["snake"]?.["action"]).toEqual(["Space"]);

    useGamesStore.getState().setKeybind("snake", "up", []);
    expect(useGamesStore.getState().keybinds).toEqual({ snake: { action: ["Space"] } });
    expect(readKeybinds()).toEqual({ snake: { action: ["Space"] } });
  });

  it("resetKeybinds 只删该游戏覆盖，其它游戏保留", () => {
    useGamesStore.getState().setKeybind("snake", "up", ["w"]);
    useGamesStore.getState().setKeybind("g2048", "left", ["a"]);
    useGamesStore.getState().resetKeybinds("snake");
    expect(useGamesStore.getState().keybinds).toEqual({ g2048: { left: ["a"] } });
    expect(readKeybinds()).toEqual({ g2048: { left: ["a"] } });
  });
});

describe("setWindowMode", () => {
  it("写 games_window_mode 设置键并更新 state", async () => {
    await useGamesStore.getState().setWindowMode("window");
    expect(mocks.dbSaveSetting).toHaveBeenCalledWith("games_window_mode", "window");
    expect(mocks.settings.get("games_window_mode")).toBe("window");
    expect(useGamesStore.getState().windowMode).toBe("window");
  });

  it("写入失败时抛错且不更新 state", async () => {
    mocks.dbSaveSetting.mockRejectedValueOnce(new Error("disk full"));
    await expect(useGamesStore.getState().setWindowMode("window")).rejects.toThrow("disk full");
    expect(useGamesStore.getState().windowMode).toBe("inline");
  });
});

describe("importGame", () => {
  it("导入 .mychat-game zip → 落盘 → 重扫后出现在 userGames", async () => {
    const zip = await zipFiles(
      [
        textEntry(
          "manifest.json",
          JSON.stringify({ schemaVersion: 1, id: "custom-game", name: "Custom Game" })
        ),
        textEntry("game.js", "export function mount() { return () => {}; }"),
        { name: "assets/icon.bin", data: new Uint8Array([1, 2, 3]) },
      ],
      { deflate: true }
    );
    mocks.state.bytes.set("/tmp/custom.mychat-game", toBase64(zip));

    const result = await useGamesStore.getState().importGame("/tmp/custom.mychat-game");

    expect(result).toEqual({ ok: true, id: "custom-game" });
    expect(useGamesStore.getState().userGames.map((g) => g.meta.id)).toEqual(["custom-game"]);
    expect(mocks.state.files.get("/app/games/custom-game/game.js")).toContain(
      "export function mount"
    );
    expect(mocks.state.files.has("/app/games/custom-game/manifest.json")).toBe(true);
    expect(mocks.state.bytes.get("/app/games/custom-game/assets/icon.bin")).toBe(
      toBase64(new Uint8Array([1, 2, 3]))
    );
  });

  it("导入失败（读不到源文件 / 坏包）返回 ok:false，不改 userGames", async () => {
    await useGamesStore.getState().load();
    const missing = await useGamesStore.getState().importGame("/tmp/missing.mychat-game");
    expect(missing.ok).toBe(false);
    expect(missing.error).toBeTruthy();

    mocks.state.bytes.set("/tmp/bad.mychat-game", toBase64(new TextEncoder().encode("nope")));
    const bad = await useGamesStore.getState().importGame("/tmp/bad.mychat-game");
    expect(bad.ok).toBe(false);
    expect(useGamesStore.getState().userGames).toEqual([]);
  });
});

describe("removeUserGame", () => {
  it("删除目录 + 清三表数据 + 重扫列表", async () => {
    seedGame("custom-game", { name: "Custom Game" });
    localStorage.setItem(
      GAMES_SCORES_KEY,
      JSON.stringify({
        "custom-game": { best: 9, plays: 1, updatedAt: 1 },
        snake: { best: 3, plays: 1, updatedAt: 1 },
      })
    );
    localStorage.setItem(
      GAMES_SAVES_KEY,
      JSON.stringify({ "custom-game": { a: 1 }, snake: { b: 2 } })
    );
    localStorage.setItem(
      GAMES_KEYBINDS_KEY,
      JSON.stringify({ "custom-game": { up: ["w"] }, snake: { up: ["w"] } })
    );
    await useGamesStore.getState().load();
    expect(useGamesStore.getState().userGames.map((g) => g.meta.id)).toEqual(["custom-game"]);

    const result = await useGamesStore.getState().removeUserGame("custom-game");

    expect(result).toEqual({ ok: true });
    expect(mocks.fs.deleteItem).toHaveBeenCalledWith("/app/games/custom-game");
    expect(useGamesStore.getState().userGames).toEqual([]);
    expect(Object.keys(useGamesStore.getState().scores)).toEqual(["snake"]);
    expect(Object.keys(useGamesStore.getState().saves)).toEqual(["snake"]);
    expect(Object.keys(useGamesStore.getState().keybinds)).toEqual(["snake"]);
    expect(Object.keys(JSON.parse(localStorage.getItem(GAMES_SCORES_KEY) ?? "{}"))).toEqual([
      "snake",
    ]);
    expect(Object.keys(JSON.parse(localStorage.getItem(GAMES_SAVES_KEY) ?? "{}"))).toEqual([
      "snake",
    ]);
    expect(Object.keys(JSON.parse(localStorage.getItem(GAMES_KEYBINDS_KEY) ?? "{}"))).toEqual([
      "snake",
    ]);
  });

  it("非法 id 直接拒绝，不调 deleteItem", async () => {
    const result = await useGamesStore.getState().removeUserGame("../evil");
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(mocks.fs.deleteItem).not.toHaveBeenCalled();
  });

  it("deleteItem 失败返回 ok:false，保留 state 并在下次重扫前不动列表", async () => {
    seedGame("sticky", { name: "Sticky" });
    await useGamesStore.getState().load();
    mocks.fs.deleteItem.mockRejectedValueOnce(new Error("locked"));

    const result = await useGamesStore.getState().removeUserGame("sticky");

    expect(result).toEqual({ ok: false, error: "locked" });
    expect(useGamesStore.getState().userGames.map((g) => g.meta.id)).toEqual(["sticky"]);
  });
});

describe("__resetGamesStoreForTests", () => {
  it("清 localStorage 三键并还原 state", () => {
    useGamesStore.getState().setBuiltin([{ meta: makeMeta("snake") }]);
    useGamesStore.getState().recordScore("snake", 10);
    useGamesStore.getState().saveState("snake", { a: 1 });
    useGamesStore.getState().setKeybind("snake", "up", ["w"]);
    useGamesStore.setState({ loaded: true, windowMode: "window" });

    __resetGamesStoreForTests();

    expect(localStorage.getItem(GAMES_SCORES_KEY)).toBeNull();
    expect(localStorage.getItem(GAMES_SAVES_KEY)).toBeNull();
    expect(localStorage.getItem(GAMES_KEYBINDS_KEY)).toBeNull();
    const s = useGamesStore.getState();
    expect(s.builtin).toEqual([]);
    expect(s.scores).toEqual({});
    expect(s.saves).toEqual({});
    expect(s.keybinds).toEqual({});
    expect(s.loaded).toBe(false);
    expect(s.windowMode).toBe("inline");
  });
});
