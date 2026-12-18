// @vitest-environment jsdom
// games/builtin/gomoku.test.tsx — 五子棋纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import GomokuGame, {
  GOMOKU_BLACK,
  GOMOKU_SIZE,
  GOMOKU_WHITE,
  chooseGomokuMove,
  createGomokuBoard,
  createGomokuState,
  evaluatePoint,
  isWinningMove,
  playGomoku,
  scoreGomoku,
} from "./gomoku";

afterEach(() => cleanup());

const idx = (r: number, c: number): number => r * GOMOKU_SIZE + c;

describe("gomoku 纯逻辑", () => {
  it("evaluatePoint：连子越长/活口越多分越高", () => {
    const board = createGomokuBoard();
    board[idx(7, 4)] = GOMOKU_BLACK;
    board[idx(7, 5)] = GOMOKU_BLACK;
    board[idx(7, 6)] = GOMOKU_BLACK;
    const fourOpen = evaluatePoint(board, 7, 7, GOMOKU_BLACK);
    expect(fourOpen).toBeGreaterThanOrEqual(10000);
    expect(evaluatePoint(createGomokuBoard(), 3, 3, GOMOKU_BLACK)).toBeLessThan(100);
  });

  it("isWinningMove：五连为真，四连为假", () => {
    const board = createGomokuBoard();
    for (let c = 2; c <= 6; c++) board[idx(5, c)] = GOMOKU_BLACK;
    expect(isWinningMove(board, 5, 6, GOMOKU_BLACK)).toBe(true);
    expect(isWinningMove(board, 5, 2, GOMOKU_WHITE)).toBe(false);
  });

  it("chooseGomokuMove：空盘落天元；堵对方活四；自己能五连时优先取胜", () => {
    expect(chooseGomokuMove(createGomokuBoard(), GOMOKU_WHITE)).toEqual({ r: 7, c: 7 });

    const humanFour = createGomokuBoard();
    for (let c = 3; c <= 6; c++) humanFour[idx(7, c)] = GOMOKU_BLACK;
    const block = chooseGomokuMove(humanFour, GOMOKU_WHITE);
    expect(block).not.toBeNull();
    expect(block?.r).toBe(7);
    expect([2, 7]).toContain(block?.c);

    const both = createGomokuBoard();
    for (let c = 4; c <= 7; c++) both[idx(5, c)] = GOMOKU_WHITE;
    for (let c = 4; c <= 7; c++) both[idx(9, c)] = GOMOKU_BLACK;
    const win = chooseGomokuMove(both, GOMOKU_WHITE);
    expect(win?.r).toBe(5);
    expect([3, 8]).toContain(win?.c);
    if (win) {
      both[idx(win.r, win.c)] = GOMOKU_WHITE;
      expect(isWinningMove(both, win.r, win.c, GOMOKU_WHITE)).toBe(true);
    }
  });

  it("playGomoku：玩家落黑子、AI 回白子；非法落点返回原 state", () => {
    const start = createGomokuState();
    const next = playGomoku(start, 7, 7);
    expect(next.board[idx(7, 7)]).toBe(GOMOKU_BLACK);
    expect(next.board.filter((v) => v === GOMOKU_WHITE)).toHaveLength(1);
    expect(next.winner).toBe(0);
    expect(playGomoku(next, 7, 7)).toBe(next);
    expect(playGomoku(next, -1, 0)).toBe(next);
  });

  it("scoreGomoku：胜 100 / 负 10 / 平 50", () => {
    expect(scoreGomoku(GOMOKU_BLACK)).toBe(100);
    expect(scoreGomoku(GOMOKU_WHITE)).toBe(10);
    expect(scoreGomoku("draw")).toBe(50);
  });
});

describe("gomoku 渲染", () => {
  it("挂载 15×15 棋盘；点击交叉点落黑子，AI 回白子", () => {
    const { container, unmount } = renderGame(GomokuGame);
    expect(container.querySelector('[data-game="gomoku"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid^="gomoku-cell-"]')).toHaveLength(
      GOMOKU_SIZE * GOMOKU_SIZE
    );

    fireEvent.click(screen.getByTestId("gomoku-cell-7-7"));
    expect(screen.getByTestId("gomoku-cell-7-7").getAttribute("data-value")).toBe("1");
    expect(container.querySelectorAll('[data-value="2"]')).toHaveLength(1);
    unmount();
  });
});
