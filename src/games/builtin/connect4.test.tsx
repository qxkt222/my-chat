// @vitest-environment jsdom
// games/builtin/connect4.test.tsx — 四子棋纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import Connect4Game, {
  C4_AI,
  C4_COLS,
  C4_PLAYER,
  C4_ROWS,
  checkWin,
  chooseColumn,
  createC4Board,
  createC4State,
  dropPiece,
  playColumn,
  scoreConnect4,
} from "./connect4";

afterEach(() => cleanup());

describe("connect4 纯逻辑", () => {
  it("dropPiece：同一列从底部往上叠；列满返回 null", () => {
    let board = createC4Board();
    board = dropPiece(board, 3, C4_PLAYER) ?? board;
    expect(board[5 * C4_COLS + 3]).toBe(C4_PLAYER);
    board = dropPiece(board, 3, C4_AI) ?? board;
    expect(board[4 * C4_COLS + 3]).toBe(C4_AI);
    let full = createC4Board();
    for (let i = 0; i < C4_ROWS; i++) full = dropPiece(full, 0, C4_PLAYER) ?? full;
    expect(dropPiece(full, 0, C4_AI)).toBeNull();
  });

  it("checkWin 识别横/竖/斜四连，三连不算", () => {
    const horizontal = createC4Board();
    for (let c = 1; c <= 4; c++) horizontal[5 * C4_COLS + c] = C4_PLAYER;
    expect(checkWin(horizontal, C4_PLAYER)).toBe(true);

    const vertical = createC4Board();
    for (let r = 2; r <= 5; r++) vertical[r * C4_COLS + 2] = C4_AI;
    expect(checkWin(vertical, C4_AI)).toBe(true);

    const diag = createC4Board();
    for (let k = 0; k < 4; k++) diag[(2 + k) * C4_COLS + (1 + k)] = C4_PLAYER;
    expect(checkWin(diag, C4_PLAYER)).toBe(true);

    const three = createC4Board();
    for (let c = 0; c < 3; c++) three[5 * C4_COLS + c] = C4_PLAYER;
    expect(checkWin(three, C4_PLAYER)).toBe(false);
  });

  it("chooseColumn：能赢先赢、其次堵对方、空盘取中间列", () => {
    const win = createC4Board();
    for (let c = 0; c < 3; c++) win[5 * C4_COLS + c] = C4_AI;
    expect(chooseColumn(win, () => 0)).toBe(3);

    const block = createC4Board();
    for (let c = 0; c < 3; c++) block[5 * C4_COLS + c] = C4_PLAYER;
    expect(chooseColumn(block, () => 0)).toBe(3);

    expect(chooseColumn(createC4Board(), () => 0)).toBe(3);
  });

  it("playColumn：玩家落子后 AI 回应；凑成四连判胜；非法列返回原 state", () => {
    const start = createC4State();
    const next = playColumn(start, 3, () => 0);
    expect(next.winner).toBe(0);
    expect(next.board.filter((v) => v === C4_PLAYER)).toHaveLength(1);
    expect(next.board.filter((v) => v === C4_AI)).toHaveLength(1);
    expect(playColumn(next, 7, () => 0)).toBe(next);

    const board = createC4Board();
    for (let c = 0; c < 3; c++) board[5 * C4_COLS + c] = C4_PLAYER;
    for (let c = 0; c < 3; c++) board[4 * C4_COLS + c] = C4_AI;
    const winning = playColumn({ board, winner: 0 }, 3, () => 0);
    expect(winning.winner).toBe(C4_PLAYER);
  });

  it("scoreConnect4：胜 100 / 平 50 / 负 10", () => {
    expect(scoreConnect4(C4_PLAYER)).toBe(100);
    expect(scoreConnect4("draw")).toBe(50);
    expect(scoreConnect4(C4_AI)).toBe(10);
  });
});

describe("connect4 渲染", () => {
  it("挂载 7×6 棋盘；点击列落子，玩家与 AI 各一子", () => {
    const { container, unmount } = renderGame(Connect4Game);
    expect(container.querySelector('[data-game="connect4"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid^="connect4-cell-"]')).toHaveLength(
      C4_COLS * C4_ROWS
    );

    fireEvent.click(screen.getByTestId("connect4-col-3"));
    expect(container.querySelectorAll('[data-value="1"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-value="2"]')).toHaveLength(1);

    fireEvent.click(screen.getByTestId("connect4-reset"));
    expect(container.querySelectorAll('[data-value="1"]')).toHaveLength(0);
    unmount();
  });
});
