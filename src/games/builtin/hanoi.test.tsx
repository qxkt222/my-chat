// @vitest-environment jsdom
// games/builtin/hanoi.test.tsx — 汉诺塔逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  canMoveHanoi,
  createHanoi,
  minHanoiMoves,
  moveCursor,
  scoreHanoi,
  selectPeg,
  type HanoiState,
} from "./hanoi";
import HanoiGame from "./hanoi";
import { renderGame } from "@/games/test-helpers";

afterEach(() => cleanup());

describe("hanoi 纯逻辑", () => {
  it("createHanoi：初始所有盘按大→小在最左柱", () => {
    const s = createHanoi(4);
    expect(s.pegs).toEqual([[4, 3, 2, 1], [], []]);
    expect(s.disks).toBe(4);
    expect(s.moves).toBe(0);
    expect(s.won).toBe(false);
    expect(s.selected).toBeNull();
    expect(minHanoiMoves(4)).toBe(15);
    expect(minHanoiMoves(6)).toBe(63);
  });

  it("canMoveHanoi / selectPeg：小压大合法，大压小非法；点同一柱取消拾取", () => {
    expect(canMoveHanoi([[2, 1], [], []], 0, 1)).toBe(true);
    expect(canMoveHanoi([[2, 1], [], []], 0, 2)).toBe(true);
    expect(canMoveHanoi([[2, 1], [], []], 1, 0)).toBe(false);
    expect(canMoveHanoi([[2], [1], []], 0, 1)).toBe(false);
    expect(canMoveHanoi([[2], [1], []], 1, 0)).toBe(true);
    let s = createHanoi(2);
    s = selectPeg(s, 0);
    expect(s.selected).toBe(0);
    s = selectPeg(s, 0);
    expect(s.selected).toBeNull();
    s = selectPeg(s, 1);
    expect(s.selected).toBeNull(); // 空柱不能作源
    expect(selectPeg(s, 1)).toEqual(s);
    // 合法移动 0 → 1
    let t: HanoiState = selectPeg(createHanoi(2), 0);
    t = selectPeg(t, 1);
    expect(t.pegs).toEqual([[2], [1], []]);
    expect(t.moves).toBe(1);
    // 非法移动（大盘压小盘）不移动且保持拾取，可改点别的柱
    const bad = selectPeg(selectPeg(t, 0), 1);
    expect(bad.pegs).toEqual([[2], [1], []]);
    expect(bad.moves).toBe(1);
    expect(bad.selected).toBe(0);
  });

  it("2 盘 3 步最优解：全部到最右柱即胜；scoreHanoi 按最少步数计", () => {
    let s = createHanoi(2);
    s = selectPeg(s, 0);
    s = selectPeg(s, 1);
    s = selectPeg(s, 0);
    s = selectPeg(s, 2);
    s = selectPeg(s, 1);
    s = selectPeg(s, 2);
    expect(s.pegs[2]).toEqual([2, 1]);
    expect(s.moves).toBe(3);
    expect(s.won).toBe(true);
    expect(selectPeg(s, 0)).toBe(s);
    expect(scoreHanoi(3, 2)).toBe(1000);
    expect(scoreHanoi(4, 2)).toBe(980);
    expect(scoreHanoi(15, 4)).toBe(1000);
    expect(scoreHanoi(100, 4)).toBe(0);
  });

  it("moveCursor 循环移动光标", () => {
    const s = createHanoi(4);
    expect(moveCursor(s, 1).cursor).toBe(1);
    expect(moveCursor(s, -1).cursor).toBe(2);
    expect(moveCursor(moveCursor(s, 1), 1).cursor).toBe(2);
  });
});

describe("hanoi 组件", () => {
  it("渲染冒烟：3 根柱、默认 4 盘与 4/5/6 盘按钮，卸载不报错", () => {
    const { container, getByTestId, unmount } = renderGame(HanoiGame, { best: 800 });
    expect(container.querySelector('[data-game="hanoi"]')).not.toBeNull();
    for (const i of [0, 1, 2]) expect(getByTestId(`hanoi-peg-${i}`)).toBeTruthy();
    expect(getByTestId("hanoi-peg-0").querySelectorAll("span").length).toBe(4);
    for (const n of [4, 5, 6]) expect(getByTestId(`hanoi-disks-${n}`)).toBeTruthy();
    expect(() => unmount()).not.toThrow();
  });

  it("点击两柱完成 4 盘最优解：15 步获胜并记满分", () => {
    const r = renderGame(HanoiGame, { best: 0 });
    const moves: Array<[number, number]> = [
      [0, 1],
      [0, 2],
      [1, 2],
      [0, 1],
      [2, 0],
      [2, 1],
      [0, 1],
      [0, 2],
      [1, 2],
      [1, 0],
      [2, 0],
      [1, 2],
      [0, 1],
      [0, 2],
      [1, 2],
    ];
    for (const [from, to] of moves) {
      fireEvent.click(r.getByTestId(`hanoi-peg-${from}`));
      fireEvent.click(r.getByTestId(`hanoi-peg-${to}`));
    }
    expect(r.getByTestId("hanoi-over")).toBeTruthy();
    expect(r.api?.recordScore).toHaveBeenCalledTimes(1);
    expect(r.api?.recordScore).toHaveBeenCalledWith(1000);
  });

  it("切换盘数按钮：4→5 盘并重置步数", () => {
    const r = renderGame(HanoiGame, { best: 0 });
    fireEvent.click(r.getByTestId("hanoi-disks-5"));
    expect(r.getByTestId("hanoi-peg-0").querySelectorAll("span").length).toBe(5);
    expect(r.getByTestId("hanoi-moves").textContent).toContain("0 / 31");
  });
});
