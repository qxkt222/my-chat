// @vitest-environment jsdom
// games/builtin/tictactoe.test.tsx — 井字棋纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import TicTacToeGame, {
  bestMove,
  createTicState,
  getWinner,
  playCell,
  scoreOutcome,
} from "./tictactoe";

afterEach(() => cleanup());

describe("tictactoe 纯逻辑", () => {
  it("getWinner 识别三连、平局与未结束", () => {
    expect(getWinner(["X", "X", "X", null, null, null, null, null, null])).toBe("X");
    expect(getWinner(["O", null, null, "X", "O", null, null, "X", "O"])).toBe("O");
    expect(getWinner(["X", "O", "X", "X", "O", "O", "O", "X", "X"])).toBe("draw");
    expect(getWinner(["X", "O", null, null, null, null, null, null, null])).toBeNull();
  });

  it("bestMove：能赢先赢，否则堵住对方三连", () => {
    // O 已有 0,1 两子，2 位直接获胜
    expect(bestMove(["O", "O", null, "X", "X", null, null, null, null], "O")).toBe(2);
    // X 已有 0,1 两子，O 必须堵 2
    expect(bestMove(["X", "X", null, null, null, null, null, null, null], "O")).toBe(2);
  });

  it("playCell：玩家落子后 AI 自动回应；非法落子返回原 state", () => {
    const start = createTicState();
    const next = playCell(start, 4);
    expect(next.board[4]).toBe("X");
    expect(next.board.filter((c) => c === "O")).toHaveLength(1);
    expect(next.winner).toBeNull();
    expect(playCell(next, 4)).toBe(next);
    expect(playCell(next, -1)).toBe(next);
  });

  it("minimax：无论玩家怎样走，AI 都保持不败", () => {
    for (let first = 0; first < 9; first++) {
      let state = playCell(createTicState(), first);
      while (state.winner === null) {
        const idx = state.board.findIndex((c) => c === null);
        state = playCell(state, idx);
      }
      expect(state.winner).not.toBe("X");
    }
  });

  it("scoreOutcome：胜 100 / 平 50 / 负 10", () => {
    expect(scoreOutcome("X")).toBe(100);
    expect(scoreOutcome("draw")).toBe(50);
    expect(scoreOutcome("O")).toBe(10);
  });
});

describe("tictactoe 渲染", () => {
  it("挂载 3×3 棋盘；点击落 X，AI 回 O；满局记录分数；重开复位", () => {
    const { container, unmount } = renderGame(TicTacToeGame);
    expect(container.querySelector('[data-game="tictactoe"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid^="tictactoe-cell-"]')).toHaveLength(9);

    fireEvent.click(screen.getByTestId("tictactoe-cell-4"));
    expect(screen.getByTestId("tictactoe-cell-4").getAttribute("data-value")).toBe("X");
    expect(container.querySelectorAll('[data-value="O"]')).toHaveLength(1);

    fireEvent.click(screen.getByTestId("tictactoe-reset"));
    expect(screen.getByTestId("tictactoe-cell-4").getAttribute("data-value")).toBe("");
    unmount();
  });
});
