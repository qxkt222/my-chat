// @vitest-environment jsdom
// games/builtin/reversi.test.tsx — 黑白棋纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import ReversiGame, {
  REV_BLACK,
  REV_EMPTY,
  REV_WHITE,
  applyMove,
  chooseReversiMove,
  countStones,
  createReversiBoard,
  createReversiState,
  getFlips,
  isGameOver,
  legalMoves,
  playMove,
  scoreReversi,
} from "./reversi";

afterEach(() => cleanup());

describe("reversi 纯逻辑", () => {
  it("开局 4 子，黑方恰好 4 个合法落点", () => {
    const board = createReversiBoard();
    expect(countStones(board)).toEqual({ black: 2, white: 2 });
    expect(legalMoves(board, REV_BLACK)).toEqual([20, 29, 34, 43]);
    expect(legalMoves(board, REV_WHITE)).toHaveLength(4);
  });

  it("getFlips / applyMove：落子夹住对方棋子并翻转；非法落子返回 null", () => {
    const board = createReversiBoard();
    // 黑落 (2,4) = 20，夹住 (3,4) = 28 的白子
    expect(getFlips(board, 20, REV_BLACK)).toEqual([28]);
    const next = applyMove(board, 20, REV_BLACK);
    expect(next).not.toBeNull();
    expect(next?.[20]).toBe(REV_BLACK);
    expect(next?.[28]).toBe(REV_BLACK);
    expect(next ? countStones(next) : null).toEqual({ black: 4, white: 1 });
    expect(applyMove(board, 0, REV_BLACK)).toBeNull();
    expect(applyMove(next ?? board, 20, REV_BLACK)).toBeNull();
  });

  it("chooseReversiMove：角权重高于贪心翻子数", () => {
    const board = Array.from({ length: 64 }, () => REV_EMPTY);
    board[1] = REV_BLACK;
    board[2] = REV_WHITE; // 白落角 0 可翻 1 子（角 +20）
    board[25] = REV_BLACK;
    board[26] = REV_BLACK;
    board[27] = REV_BLACK;
    board[28] = REV_WHITE; // 白落 24 可翻 3 子（不是角）
    expect(getFlips(board, 24, REV_WHITE)).toHaveLength(3);
    expect(legalMoves(board, REV_WHITE)).toEqual([0, 24]);
    expect(chooseReversiMove(board, REV_WHITE)).toBe(0);
  });

  it("playMove：玩家落子后 AI 行动；非法落点返回原 state；无子可下即终局", () => {
    const start = createReversiState();
    const next = playMove(start, 0);
    expect(next).toBe(start);
    const after = playMove(start, 20);
    expect(after.board[20]).toBe(REV_BLACK);
    expect(after.board[28]).toBe(REV_BLACK);
    expect(after.over).toBe(false);
    const stones = countStones(after.board);
    expect(stones.black + stones.white).toBe(6);
    expect(isGameOver(Array.from({ length: 64 }, () => REV_BLACK))).toBe(true);
    expect(isGameOver(createReversiBoard())).toBe(false);
  });

  it("scoreReversi：胜 100 / 平 50 / 负 10", () => {
    expect(scoreReversi(REV_BLACK)).toBe(100);
    expect(scoreReversi("draw")).toBe(50);
    expect(scoreReversi(REV_WHITE)).toBe(10);
  });
});

describe("reversi 渲染", () => {
  it("挂载 8×8 棋盘并高亮 4 个合法落点；点击合法点落子", () => {
    const { container, unmount } = renderGame(ReversiGame);
    expect(container.querySelector('[data-game="reversi"]')).toBeTruthy();
    const cells = container.querySelectorAll('[data-testid^="reversi-cell-"]');
    expect(cells).toHaveLength(64);
    expect(container.querySelectorAll('[data-legal="true"]')).toHaveLength(4);

    fireEvent.click(screen.getByTestId("reversi-cell-20"));
    expect(screen.getByTestId("reversi-cell-20").getAttribute("data-value")).toBe("1");
    expect(screen.getByTestId("reversi-cell-28").getAttribute("data-value")).toBe("1");
    unmount();
  });
});
