// games/storage.test.ts — 最高分 / 存档 / 键位覆盖 localStorage 读写与容错（契约 §3）
import { afterEach, describe, it, expect, vi } from "vitest";
import {
  GAMES_KEYBINDS_KEY,
  GAMES_SAVES_KEY,
  GAMES_SCORES_KEY,
  clearSave,
  computeScore,
  readKeybinds,
  readSave,
  readSaves,
  readScores,
  recordScorePersist,
  removeGamePersistent,
  resetAllKeybinds,
  resetKeybind,
  writeKeybind,
  writeSave,
  writeScores,
  type GameScoreRecord,
} from "./storage";

interface FakeStorage {
  map: Map<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
  key(index: number): string | null;
  readonly length: number;
}

function installFakeStorage(seed: Record<string, string> = {}): FakeStorage {
  const map = new Map<string, string>(Object.entries(seed));
  const fake: FakeStorage = {
    map,
    getItem: (key) => (map.has(key) ? (map.get(key) ?? null) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  };
  vi.stubGlobal("localStorage", fake);
  return fake;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("键名常量", () => {
  it("三个 localStorage 键与契约 §3 一致", () => {
    expect(GAMES_SCORES_KEY).toBe("games_scores_v1");
    expect(GAMES_SAVES_KEY).toBe("games_saves_v1");
    expect(GAMES_KEYBINDS_KEY).toBe("games_keybinds_v1");
  });
});

describe("readScores / writeScores", () => {
  it("空存储 / 坏 JSON / 非对象 → {}", () => {
    installFakeStorage();
    expect(readScores()).toEqual({});
    installFakeStorage({ [GAMES_SCORES_KEY]: "{bad" });
    expect(readScores()).toEqual({});
    installFakeStorage({ [GAMES_SCORES_KEY]: "[1,2]" });
    expect(readScores()).toEqual({});
    installFakeStorage({ [GAMES_SCORES_KEY]: "null" });
    expect(readScores()).toEqual({});
  });

  it("丢弃字段非有限数 / 非对象的条目，保留合法条目", () => {
    installFakeStorage({
      [GAMES_SCORES_KEY]: JSON.stringify({
        snake: { best: 10, plays: 3, updatedAt: 123 },
        bad1: { best: "10", plays: 1, updatedAt: 1 },
        bad2: { best: 10, plays: 1 },
        bad3: null,
        bad4: [1, 2, 3],
        zero: { best: 0, plays: 1, updatedAt: 0 },
      }),
    });
    expect(readScores()).toEqual({
      snake: { best: 10, plays: 3, updatedAt: 123 },
      zero: { best: 0, plays: 1, updatedAt: 0 },
    });
  });

  it("writeScores 写回后可被 readScores 读取", () => {
    const fake = installFakeStorage();
    const scores: Record<string, GameScoreRecord> = {
      snake: { best: 42, plays: 5, updatedAt: 999 },
    };
    writeScores(scores);
    expect(fake.map.get(GAMES_SCORES_KEY)).toBe(JSON.stringify(scores));
    expect(readScores()).toEqual(scores);
  });
});

describe("computeScore", () => {
  it("首局正分为新纪录", () => {
    const { record, isNewBest } = computeScore(undefined, 12, 1000);
    expect(record).toEqual({ best: 12, plays: 1, updatedAt: 1000 });
    expect(isNewBest).toBe(true);
  });

  it("只升不降：低分不覆盖 best，plays 递增", () => {
    const prev = { best: 20, plays: 2, updatedAt: 1 };
    const lower = computeScore(prev, 5, 2);
    expect(lower.record).toEqual({ best: 20, plays: 3, updatedAt: 2 });
    expect(lower.isNewBest).toBe(false);
    const equal = computeScore(prev, 20, 3);
    expect(equal.isNewBest).toBe(false);
    expect(equal.record.best).toBe(20);
    const higher = computeScore(prev, 21, 4);
    expect(higher.isNewBest).toBe(true);
    expect(higher.record).toEqual({ best: 21, plays: 3, updatedAt: 4 });
  });

  it("分数非有限数按 0；0 分不算新纪录", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const { record, isNewBest } = computeScore(undefined, bad, 10);
      expect(record).toEqual({ best: 0, plays: 1, updatedAt: 10 });
      expect(isNewBest).toBe(false);
    }
    const negative = computeScore(undefined, -5, 10);
    expect(negative.record.best).toBe(0);
    expect(negative.isNewBest).toBe(false);
  });
});

describe("recordScorePersist", () => {
  it("读取 → 计算 → 写回 localStorage，跨多次调用累积 plays", () => {
    const fake = installFakeStorage();
    const first = recordScorePersist("snake", 8, 100);
    expect(first.isNewBest).toBe(true);
    expect(first.record).toEqual({ best: 8, plays: 1, updatedAt: 100 });

    const second = recordScorePersist("snake", 3, 200);
    expect(second.isNewBest).toBe(false);
    expect(second.record).toEqual({ best: 8, plays: 2, updatedAt: 200 });

    const third = recordScorePersist("snake", 15, 300);
    expect(third.isNewBest).toBe(true);
    expect(third.record).toEqual({ best: 15, plays: 3, updatedAt: 300 });

    expect(JSON.parse(fake.map.get(GAMES_SCORES_KEY) ?? "{}")).toEqual({
      snake: { best: 15, plays: 3, updatedAt: 300 },
    });
  });

  it("默认 now 取当前时间", () => {
    installFakeStorage();
    const before = Date.now();
    const { record } = recordScorePersist("g2048", 100);
    const after = Date.now();
    expect(record.updatedAt).toBeGreaterThanOrEqual(before);
    expect(record.updatedAt).toBeLessThanOrEqual(after);
  });
});

describe("存档 readSave / writeSave / clearSave", () => {
  it("写入后可读取；支持 0 / false / null 等值；clearSave 删除", () => {
    installFakeStorage();
    expect(readSave("snake")).toBeNull();
    expect(writeSave("snake", { score: 10, cells: [1, 2, 3] })).toBe(true);
    expect(readSave("snake")).toEqual({ score: 10, cells: [1, 2, 3] });
    expect(readSaves()).toEqual({ snake: { score: 10, cells: [1, 2, 3] } });

    expect(writeSave("zero", 0)).toBe(true);
    expect(readSave("zero")).toBe(0);
    expect(writeSave("false", false)).toBe(true);
    expect(readSave("false")).toBe(false);

    clearSave("snake");
    expect(readSave("snake")).toBeNull();
    expect(readSave("zero")).toBe(0);
  });

  it("不可序列化（循环引用 / undefined / 函数）忽略，不写盘", () => {
    const fake = installFakeStorage();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(writeSave("snake", circular)).toBe(false);
    expect(writeSave("snake", undefined)).toBe(false);
    expect(writeSave("snake", () => 1)).toBe(false);
    expect(fake.map.has(GAMES_SAVES_KEY)).toBe(false);
    expect(readSave("snake")).toBeNull();
  });

  it("坏 JSON 容错为空", () => {
    installFakeStorage({ [GAMES_SAVES_KEY]: "not-json" });
    expect(readSaves()).toEqual({});
    expect(readSave("snake")).toBeNull();
  });
});

describe("键位覆盖 writeKeybind / resetKeybind / resetAllKeybinds", () => {
  it("写入归一化 keys（上限 4）；空数组视为删除该动作覆盖", () => {
    const fake = installFakeStorage();
    writeKeybind("snake", "up", ["W", "ArrowUp", "w", " ", "I", "K"]);
    expect(readKeybinds()).toEqual({ snake: { up: ["w", "ArrowUp", "Space", "i"] } });

    writeKeybind("snake", "action", ["Enter"]);
    expect(readKeybinds().snake).toEqual({
      up: ["w", "ArrowUp", "Space", "i"],
      action: ["Enter"],
    });

    writeKeybind("snake", "up", []);
    expect(readKeybinds()).toEqual({ snake: { action: ["Enter"] } });

    writeKeybind("snake", "action", []);
    expect(readKeybinds()).toEqual({});
    expect(JSON.parse(fake.map.get(GAMES_KEYBINDS_KEY) ?? "{}")).toEqual({});
  });

  it("多游戏互不干扰；resetKeybind 只删指定游戏", () => {
    installFakeStorage();
    writeKeybind("snake", "up", ["w"]);
    writeKeybind("g2048", "left", ["a"]);
    expect(Object.keys(readKeybinds()).sort()).toEqual(["g2048", "snake"]);
    resetKeybind("snake");
    expect(readKeybinds()).toEqual({ g2048: { left: ["a"] } });
  });

  it("resetAllKeybinds 清空全部；非法存储条目被过滤", () => {
    installFakeStorage({
      [GAMES_KEYBINDS_KEY]: JSON.stringify({
        snake: { up: ["W"], bad: "nope", bad2: [1, 2], empty: [] },
        broken: "x",
      }),
    });
    expect(readKeybinds()).toEqual({ snake: { up: ["w"] } });
    resetAllKeybinds();
    expect(readKeybinds()).toEqual({});
  });
});

describe("removeGamePersistent 与存储不可用守护", () => {
  it("从三表同时删除指定游戏", () => {
    installFakeStorage({
      [GAMES_SCORES_KEY]: JSON.stringify({
        snake: { best: 1, plays: 1, updatedAt: 1 },
        other: { best: 2, plays: 1, updatedAt: 1 },
      }),
      [GAMES_SAVES_KEY]: JSON.stringify({ snake: { a: 1 }, other: { b: 2 } }),
      [GAMES_KEYBINDS_KEY]: JSON.stringify({
        snake: { up: ["w"] },
        other: { left: ["a"] },
      }),
    });
    removeGamePersistent("snake");
    expect(Object.keys(readScores())).toEqual(["other"]);
    expect(Object.keys(readSaves())).toEqual(["other"]);
    expect(Object.keys(readKeybinds())).toEqual(["other"]);
  });

  it("localStorage 缺失时不抛：读返回空，写静默忽略", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(readScores()).toEqual({});
    expect(readSaves()).toEqual({});
    expect(readKeybinds()).toEqual({});
    expect(readSave("x")).toBeNull();
    expect(() => writeScores({ x: { best: 1, plays: 1, updatedAt: 1 } })).not.toThrow();
    expect(() => writeSave("x", { a: 1 })).not.toThrow();
    expect(() => writeKeybind("x", "up", ["w"])).not.toThrow();
    expect(() => clearSave("x")).not.toThrow();
    expect(() => resetKeybind("x")).not.toThrow();
    expect(() => resetAllKeybinds()).not.toThrow();
    const { record } = computeScore(undefined, 5, 1);
    expect(record.best).toBe(5);
  });
});
