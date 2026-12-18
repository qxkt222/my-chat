// @vitest-environment jsdom
// games/builtin/sokoban.test.tsx — 推箱子逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import {
  SOKOBAN_LEVELS,
  createSokobanState,
  isValidSokobanState,
  moveSokoban,
  parseLevel,
  restartSokobanLevel,
  scoreSokobanLevel,
  totalSokobanScore,
  undoSokoban,
  type DirBox,
  type SokobanState,
} from "./sokoban";
import SokobanGame from "./sokoban";
import { renderGame } from "@/games/test-helpers";

afterEach(() => cleanup());

const DIR_MAP: Record<string, DirBox> = { U: "up", D: "down", L: "left", R: "right" };

function play(state: SokobanState, moves: string): SokobanState {
  let cur = state;
  for (const ch of moves) {
    const dir = DIR_MAP[ch];
    if (dir !== undefined) cur = moveSokoban(cur, dir);
  }
  return cur;
}

describe("sokoban 纯逻辑", () => {
  it("parseLevel：解析墙/目标/箱/玩家", () => {
    expect(SOKOBAN_LEVELS.length).toBe(3);
    const lv0 = parseLevel(SOKOBAN_LEVELS[0] ?? []);
    expect(lv0.width).toBe(7);
    expect(lv0.height).toBe(5);
    expect(lv0.goals).toEqual([2 * 7 + 2]);
    expect(lv0.boxes).toEqual([2 * 7 + 3]);
    expect(lv0.player).toBe(2 * 7 + 4);
    const lv2 = parseLevel(SOKOBAN_LEVELS[2] ?? []);
    expect(lv2.goals).toEqual([2 * 9 + 6]);
    expect(lv2.boxes).toEqual([2 * 9 + 2]);
    expect(lv2.player).toBe(3 * 9 + 2);
    expect(lv2.walls.filter(Boolean).length).toBeGreaterThan(10);
  });

  it("moveSokoban：推箱到目标过关进入下一关；撞墙/推不动原样返回", () => {
    const s0 = createSokobanState(0);
    const afterLv0 = play(s0, "L");
    expect(afterLv0.level).toBe(1);
    expect(afterLv0.moves).toBe(0);
    expect(afterLv0.scores).toEqual([scoreSokobanLevel(1)]);
    expect(afterLv0.history).toEqual([]);
    // 第 2 关：向上把箱子推到上方目标，再向下推另一只箱子
    const lv1 = createSokobanState(1);
    const up = play(lv1, "U");
    expect(up.level).toBe(1);
    expect(up.moves).toBe(1);
    expect(up.boxes).toContain(1 * 8 + 3);
    // 再向上顶到墙边：推不动
    const stuck = play(up, "U");
    expect(stuck).toBe(up);
    // 非法方向键：向左走到墙也不是一次有效移动（玩家在 col3，左侧是空格，可走）
    const clear = play(createSokobanState(1), "UDD");
    expect(clear.level).toBe(2);
    expect(clear.scores).toEqual([scoreSokobanLevel(3)]);
  });

  it("三关全部通关：自动换关直至胜利并累计得分", () => {
    let s = createSokobanState(0);
    s = play(s, "L"); // 第 1 关 1 步
    s = play(s, "UDD"); // 第 2 关 3 步
    s = play(s, "RUULDLDRRRRDRU"); // 第 3 关 14 步
    expect(s.won).toBe(true);
    expect(s.scores).toEqual([scoreSokobanLevel(1), scoreSokobanLevel(3), scoreSokobanLevel(14)]);
    expect(totalSokobanScore(s.scores)).toBe(495 + 485 + 430);
    const afterWin = moveSokoban(s, "up");
    expect(afterWin).toBe(s);
  });

  it("undoSokoban / restartSokobanLevel 恢复局面", () => {
    const s0 = createSokobanState(1);
    expect(undoSokoban(s0)).toBe(s0);
    const moved = play(s0, "UL");
    expect(moved.moves).toBe(2);
    const undone = undoSokoban(moved);
    expect(undone.moves).toBe(1);
    expect(undone.player).toBe(moved.history[moved.history.length - 1]?.player);
    expect(undoSokoban(undoSokoban(undone)).moves).toBe(0);
    const restarted = restartSokobanLevel(moved);
    expect(restarted.moves).toBe(0);
    expect(restarted.player).toBe(s0.player);
    expect(restarted.boxes).toEqual(s0.boxes);
    expect(restarted.history).toEqual([]);
  });

  it("isValidSokobanState：合法存档通过、坏数据拒绝", () => {
    const good = createSokobanState(0);
    expect(isValidSokobanState(good)).toBe(true);
    expect(isValidSokobanState(play(good, "L"))).toBe(true);
    expect(isValidSokobanState({ ...good, level: 3 })).toBe(false);
    expect(isValidSokobanState({ ...good, boxes: "x" })).toBe(false);
    expect(isValidSokobanState({ ...good, history: [{ player: 1 }] })).toBe(false);
    expect(isValidSokobanState(null)).toBe(false);
  });
});

describe("sokoban 组件", () => {
  it("渲染冒烟：棋盘、关卡与撤销按钮，卸载不报错", () => {
    const { container, getByTestId, unmount } = renderGame(SokobanGame, { best: 800 });
    expect(container.querySelector('[data-game="sokoban"]')).not.toBeNull();
    expect(getByTestId("sokoban-board").children.length).toBe(
      parseLevel(SOKOBAN_LEVELS[0] ?? []).walls.length
    );
    expect(getByTestId("sokoban-level").textContent).toBe("1/3");
    expect(getByTestId("sokoban-undo")).toBeTruthy();
    expect(() => unmount()).not.toThrow();
  });
});
