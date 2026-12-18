// @vitest-environment jsdom
// games/builtin/tetris.test.tsx — 俄罗斯方块：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import TetrisGame, {
  TETRIS_COLS,
  TETRIS_ROWS,
  clearLines,
  createInitialState,
  emptyBoard,
  gravityMs,
  scoreForLines,
  stepTetris,
  type TetrisState,
} from "./tetris";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("tetris 纯逻辑", () => {
  it("createInitialState：初始状态与确定性随机", () => {
    const s = createInitialState(1);
    expect(s.score).toBe(0);
    expect(s.lines).toBe(0);
    expect(s.level).toBe(1);
    expect(s.over).toBe(false);
    expect(s.piece.y).toBe(0);
    expect(s.board).toHaveLength(TETRIS_ROWS);
    expect(s.board[0]).toHaveLength(TETRIS_COLS);
    expect(s.board.flat().every((c) => c === null)).toBe(true);
    expect(["I", "O", "T", "S", "Z", "J", "L"]).toContain(s.piece.type);
  });

  it("scoreForLines：1/2/3/4 行 = 100/300/500/800 × 等级", () => {
    expect(scoreForLines(0, 1)).toBe(0);
    expect(scoreForLines(1, 1)).toBe(100);
    expect(scoreForLines(2, 2)).toBe(600);
    expect(scoreForLines(3, 3)).toBe(1500);
    expect(scoreForLines(4, 3)).toBe(2400);
  });

  it("clearLines：满行被消除，上方行下移，顶部补空行", () => {
    const board = emptyBoard();
    const second = board[TETRIS_ROWS - 2];
    if (second) second[3] = "L";
    board[TETRIS_ROWS - 1] = Array.from({ length: TETRIS_COLS }, () => "T");
    const { board: out, cleared } = clearLines(board);
    expect(cleared).toBe(1);
    expect(out).toHaveLength(TETRIS_ROWS);
    expect(out[TETRIS_ROWS - 1]?.[3]).toBe("L");
    expect(out[0]?.every((c) => c === null)).toBe(true);
  });

  it("stepTetris：左右移动、旋转、软降", () => {
    const s0 = createInitialState(1);
    const x0 = s0.piece.x;
    expect(stepTetris(s0, "left").piece.x).toBe(x0 - 1);
    expect(stepTetris(s0, "right").piece.x).toBe(x0 + 1);
    expect(stepTetris(s0, "down").piece.y).toBe(1);

    const iMatrix = [
      [0, 0, 0, 0],
      [1, 1, 1, 1],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const iState: TetrisState = {
      ...s0,
      piece: { type: "I", matrix: iMatrix, x: 3, y: 0 },
    };
    const rotated = stepTetris(iState, "rotate");
    expect(rotated.piece.matrix.map((row) => row[2])).toEqual([1, 1, 1, 1]);
    // 旋转后下方被占 → 借踢墙左移一格成功
    const board = emptyBoard();
    const row2 = board[2];
    if (row2) row2[4] = "T";
    const tMatrix = [
      [0, 1, 0],
      [1, 1, 1],
      [0, 0, 0],
    ];
    const blocked: TetrisState = {
      ...s0,
      board,
      piece: { type: "T", matrix: tMatrix, x: 3, y: 0 },
    };
    const kicked = stepTetris(blocked, "rotate");
    expect(kicked.piece.x).toBe(2);
  });

  it("stepTetris：硬降锁定到底部并生成下一块；消行计分", () => {
    const s0 = createInitialState(1);
    const type = s0.piece.type;
    const s1 = stepTetris(s0, "drop", () => 0);
    const filled = s1.board.flat().filter(Boolean);
    expect(filled).toHaveLength(4);
    expect(filled.every((c) => c === type)).toBe(true);
    expect(s1.piece.y).toBe(0);
    expect(s1.score).toBe(0);

    // 底行仅缺一枚横放 I 方块 → 硬降消 1 行 +100、升 1 行
    const board = emptyBoard();
    const bottom = board[TETRIS_ROWS - 1];
    if (bottom) {
      for (let c = 0; c < TETRIS_COLS; c++) bottom[c] = c >= 3 && c <= 6 ? null : "T";
    }
    const iMatrix = [
      [0, 0, 0, 0],
      [1, 1, 1, 1],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const ready: TetrisState = {
      ...s0,
      board,
      piece: { type: "I", matrix: iMatrix, x: 3, y: 0 },
    };
    const cleared = stepTetris(ready, "drop", () => 0);
    expect(cleared.score).toBe(100);
    expect(cleared.lines).toBe(1);
    expect(cleared.board[TETRIS_ROWS - 1]?.every((c) => c === null)).toBe(true);
  });

  it("stepTetris：新方块生成位置被占 → 结束", () => {
    const base = createInitialState(1);
    const board = emptyBoard();
    for (let r = 0; r < 2; r++) {
      const row = board[r];
      if (row) {
        row[4] = "T";
        row[5] = "T";
      }
    }
    let s: TetrisState = {
      ...base,
      board,
      piece: {
        type: "O",
        matrix: [
          [1, 1],
          [1, 1],
        ],
        x: 4,
        y: 2,
      },
      next: "O",
    };
    for (let i = 0; i < 25 && !s.over; i++) s = stepTetris(s, "down", () => 0);
    expect(s.over).toBe(true);
  });

  it("gravityMs：等级越高下落越快，下限 80ms", () => {
    expect(gravityMs(1)).toBe(800);
    expect(gravityMs(2)).toBe(730);
    expect(gravityMs(50)).toBe(80);
  });
});

describe("tetris 渲染冒烟", () => {
  it("挂载 canvas、按键与卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "r") return "restart";
        if (key === "ArrowLeft") return "left";
        if (key === "ArrowUp") return "rotate";
        if (key === "p") return "pause";
        if (key === "Space") return "action";
        return null;
      };
      const { container, api, unmount } = renderGame(TetrisGame, {
        best: 30,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="tetris"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: "ArrowLeft" });
        fireEvent.keyDown(stage, { key: "ArrowUp" });
        fireEvent.keyDown(stage, { key: "Space" });
        fireEvent.keyDown(stage, { key: "p" });
        fireEvent.keyDown(stage, { key: "r" });
      }
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
