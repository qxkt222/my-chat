// @vitest-environment jsdom
// games/builtin/fifteen.test.tsx — 数字华容道逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  FIFTEEN_CELLS,
  createFifteenState,
  createRng,
  createSolvedBoard,
  isSolvedBoard,
  isValidFifteenState,
  scoreFifteen,
  slideDir,
  slideTile,
} from "./fifteen";
import FifteenGame from "./fifteen";
import { renderGame } from "@/games/test-helpers";
import type { GameApi } from "@/games/types";

afterEach(() => cleanup());

describe("fifteen 纯逻辑", () => {
  it("slideTile：相邻块滑入空格并计步，不相邻不动", () => {
    // 只差一步：空格在 14、15 在 15
    const board = createSolvedBoard();
    board[14] = 0;
    board[15] = 15;
    const s0 = { board, moves: 0, won: false };
    const nonAdjacent = slideTile(s0, 0);
    expect(nonAdjacent).toBe(s0);
    const moved = slideTile(s0, 15);
    expect(moved.moves).toBe(1);
    expect(moved.board[14]).toBe(15);
    expect(moved.board[15]).toBe(0);
    expect(moved.won).toBe(true);
    expect(isSolvedBoard(moved.board)).toBe(true);
  });

  it("slideDir：方向键把该方向上的块滑入空格；越界不动", () => {
    const solved = { board: createSolvedBoard(), moves: 0, won: false };
    expect(slideDir(solved, "up")).toBe(solved);
    expect(slideDir(solved, "left")).toBe(solved);
    const down = slideDir(solved, "down");
    expect(down.board[11]).toBe(0);
    expect(down.board[15]).toBe(12);
    expect(down.moves).toBe(1);
    const right = slideDir(solved, "right");
    expect(right.board[14]).toBe(0);
    expect(right.board[15]).toBe(15);
    expect(right.moves).toBe(1);
  });

  it("createFifteenState：0..15 各一次、未还原、可复现", () => {
    const a = createFifteenState(createRng(160));
    const b = createFifteenState(createRng(160));
    expect(a.board).toEqual(b.board);
    expect(a.board.length).toBe(FIFTEEN_CELLS);
    expect([...a.board].sort((x, y) => x - y)).toEqual(
      Array.from({ length: FIFTEEN_CELLS }, (_, i) => i)
    );
    expect(a.won).toBe(false);
    expect(isSolvedBoard(a.board)).toBe(false);
  });

  it("scoreFifteen 与 isValidFifteenState", () => {
    expect(scoreFifteen(0)).toBe(2000);
    expect(scoreFifteen(12)).toBe(1880);
    expect(scoreFifteen(500)).toBe(0);
    expect(isValidFifteenState(createFifteenState(createRng(1)))).toBe(true);
    expect(isValidFifteenState({ board: [1, 2, 3], moves: 0, won: false })).toBe(false);
    expect(isValidFifteenState({ board: createSolvedBoard(), moves: -1, won: false })).toBe(false);
    expect(isValidFifteenState(null)).toBe(false);
  });
});

describe("fifteen 组件", () => {
  it("渲染冒烟：棋盘 16 格，卸载不报错", () => {
    const { container, getByTestId, unmount } = renderGame(FifteenGame, { best: 120 });
    expect(container.querySelector('[data-game="fifteen"]')).not.toBeNull();
    expect(getByTestId("fifteen-board")).toBeTruthy();
    expect(container.querySelectorAll('[data-testid^="fifteen-cell-"]').length).toBe(16);
    expect(() => unmount()).not.toThrow();
  });

  it("从存档恢复一步即胜的局面：点击后记分并清档", () => {
    const oneAway = { board: [...createSolvedBoard()], moves: 7, won: false };
    oneAway.board[14] = 0;
    oneAway.board[15] = 15;
    const api = renderGame(FifteenGame, {
      api: { loadState: (() => oneAway) as GameApi["loadState"] },
    });
    expect(api.getByTestId("fifteen-cell-15").textContent).toBe("15");
    fireEvent.click(api.getByTestId("fifteen-cell-15"));
    expect(api.api?.recordScore).toHaveBeenCalledTimes(1);
    expect(api.api?.recordScore).toHaveBeenCalledWith(scoreFifteen(8));
    expect(api.api?.clearSave).toHaveBeenCalledTimes(1);
    expect(api.getByTestId("fifteen-over")).toBeTruthy();
  });
});
