// @vitest-environment jsdom
// games/builtin/registry.test.ts — 内置游戏注册表契约（docs/games-contract.md §9 / §11）
//
// 阶段 4 收口：34 款内置游戏（5 款代表作 + 29 款批次），id 与 order 以契约 §9 为准。

import { describe, expect, it } from "vitest";
import { BUILTIN_GAMES } from "./index";
import { gamesMessages } from "@/lib/i18n/games";
import { GAME_CATEGORIES } from "@/games/types";

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const CURRENT_IDS = ["snake", "g2048", "breakout", "memory", "minesweeper"];
/** 契约 §9 清单：34 款（id 冻结，按 order 升序） */
const CONTRACT_ORDER: ReadonlyArray<readonly [string, number]> = [
  ["snake", 10],
  ["g2048", 20],
  ["breakout", 30],
  ["memory", 40],
  ["minesweeper", 50],
  ["tetris", 60],
  ["pong", 70],
  ["invaders", 80],
  ["asteroids", 90],
  ["flappy", 100],
  ["doodle", 110],
  ["runner", 120],
  ["shooter", 130],
  ["frogger", 140],
  ["whack", 150],
  ["fifteen", 160],
  ["lightsout", 170],
  ["maze", 180],
  ["sokoban", 190],
  ["sudoku", 200],
  ["match3", 210],
  ["hanoi", 220],
  ["twentyfour", 230],
  ["guess", 240],
  ["tictactoe", 250],
  ["connect4", 260],
  ["gomoku", 270],
  ["reversi", 280],
  ["blackjack", 290],
  ["hangman", 300],
  ["simon", 310],
  ["typing", 320],
  ["reaction", 330],
  ["aim", 340],
];
const CONTRACT_IDS = CONTRACT_ORDER.map(([id]) => id);
const CONTRACT_ORDER_BY_ID = new Map(CONTRACT_ORDER);
const ACTION_NAMES = new Set([
  "up",
  "down",
  "left",
  "right",
  "action",
  "secondary",
  "pause",
  "restart",
  "rotate",
  "next",
  "prev",
  "flag",
  "confirm",
  "cancel",
]);

function hasMessage(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(gamesMessages, key);
}

describe("BUILTIN_GAMES 注册表", () => {
  it("至少 5 款且包含当前 5 款代表作", () => {
    expect(BUILTIN_GAMES.length).toBeGreaterThanOrEqual(5);
    const ids = BUILTIN_GAMES.map((entry) => entry.meta.id);
    for (const id of CURRENT_IDS) {
      expect(ids, `缺少代表作 ${id}`).toContain(id);
    }
  });

  it("收口 34 款：数量为 34 且 id 集合与契约 §9 完全一致", () => {
    expect(BUILTIN_GAMES.length).toBe(34);
    const ids = BUILTIN_GAMES.map((entry) => entry.meta.id).sort();
    const expected = [...CONTRACT_IDS].sort();
    expect(ids).toEqual(expected);
  });

  it("每个 meta 字段合法（id / i18n key / category / controls / source / Component）", () => {
    const errors: string[] = [];
    for (const entry of BUILTIN_GAMES) {
      const meta = entry.meta;
      if (!ID_RE.test(meta.id)) errors.push(`${meta.id}: id 非法`);
      if (!hasMessage(meta.titleKey)) errors.push(`${meta.id}: titleKey ${meta.titleKey} 未定义`);
      if (!hasMessage(meta.descKey)) errors.push(`${meta.id}: descKey ${meta.descKey} 未定义`);
      if (!GAME_CATEGORIES.includes(meta.category)) {
        errors.push(`${meta.id}: category 非法 ${meta.category}`);
      }
      if (meta.source !== "builtin") errors.push(`${meta.id}: source 应为 builtin`);
      if (typeof meta.hasScore !== "boolean") errors.push(`${meta.id}: hasScore 非布尔`);
      if (typeof meta.hasSave !== "boolean") errors.push(`${meta.id}: hasSave 非布尔`);
      if (typeof meta.order !== "number") errors.push(`${meta.id}: order 非数字`);
      if (typeof entry.Component !== "function") errors.push(`${meta.id}: Component 非函数`);
      // 无键盘游戏允许 controls 为 {}；有动作时动作名须在规范集内且键数组非空
      if (typeof meta.controls !== "object" || meta.controls === null) {
        errors.push(`${meta.id}: controls 非对象`);
      }
      const actions = Object.keys(meta.controls);
      for (const action of actions) {
        if (!ACTION_NAMES.has(action)) errors.push(`${meta.id}: 动作名不在规范集内 ${action}`);
        const keys = meta.controls[action];
        if (!Array.isArray(keys) || keys.length === 0) {
          errors.push(`${meta.id}: 动作 ${action} 键位数组为空`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  it("id 唯一且按 order 升序、再按 id 排序", () => {
    const ids = BUILTIN_GAMES.map((entry) => entry.meta.id);
    expect(new Set(ids).size).toBe(ids.length);
    const sorted = [...BUILTIN_GAMES].sort(
      (a, b) => a.meta.order - b.meta.order || a.meta.id.localeCompare(b.meta.id)
    );
    expect(ids).toEqual(sorted.map((entry) => entry.meta.id));
    // 5 款代表作排在最前；后续批次可继续追加游戏，不改这个断言
    expect(ids.slice(0, CURRENT_IDS.length)).toEqual(CURRENT_IDS);
  });

  it("order 严格升序且逐项匹配契约 §9", () => {
    const errors: string[] = [];
    for (let i = 1; i < BUILTIN_GAMES.length; i += 1) {
      const prevEntry = BUILTIN_GAMES[i - 1];
      const currEntry = BUILTIN_GAMES[i];
      if (!prevEntry || !currEntry) continue;
      const prev = prevEntry.meta;
      const curr = currEntry.meta;
      if (!(curr.order > prev.order)) {
        errors.push(`${prev.id}(${prev.order}) → ${curr.id}(${curr.order}) 非严格升序`);
      }
    }
    for (const entry of BUILTIN_GAMES) {
      const expectedOrder = CONTRACT_ORDER_BY_ID.get(entry.meta.id);
      if (expectedOrder === undefined) {
        errors.push(`${entry.meta.id}: 不在契约 §9 清单内`);
      } else if (entry.meta.order !== expectedOrder) {
        errors.push(`${entry.meta.id}: order ${entry.meta.order}，契约要求 ${expectedOrder}`);
      }
    }
    expect(errors).toEqual([]);
  });

  it("至少一半游戏 hasScore 为 true", () => {
    const scoreCount = BUILTIN_GAMES.filter((entry) => entry.meta.hasScore === true).length;
    expect(scoreCount).toBeGreaterThanOrEqual(Math.ceil(BUILTIN_GAMES.length / 2));
  });

  it("代表作的能力标记：全部有最高分，g2048 与 minesweeper 有存档", () => {
    const byId = new Map(BUILTIN_GAMES.map((entry) => [entry.meta.id, entry.meta]));
    for (const id of CURRENT_IDS) {
      expect(byId.get(id)?.hasScore, `${id} hasScore`).toBe(true);
    }
    expect(byId.get("g2048")?.hasSave).toBe(true);
    expect(byId.get("minesweeper")?.hasSave).toBe(true);
    expect(byId.get("snake")?.hasSave).toBe(false);
    expect(byId.get("breakout")?.hasSave).toBe(false);
    expect(byId.get("memory")?.hasSave).toBe(false);
    // Canvas 游戏有逻辑尺寸，DOM 游戏宽高为 0
    expect(byId.get("snake")?.width).toBeGreaterThan(0);
    expect(byId.get("breakout")?.width).toBeGreaterThan(0);
    expect(byId.get("g2048")?.width).toBe(0);
    expect(byId.get("memory")?.width).toBe(0);
    expect(byId.get("minesweeper")?.width).toBe(0);
  });
});
