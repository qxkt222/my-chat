// @vitest-environment jsdom
// games/builtin/match3.test.tsx — 三消逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  M3_MOVES,
  M3_SIZE,
  attemptSwap,
  collapse,
  createBoard,
  createMatch3State,
  createRng,
  findMatches,
  hasPossibleMove,
  resolveBoard,
  swap,
  type Board,
} from "./match3";
import Match3Game from "./match3";
import { renderGame } from "@/games/test-helpers";

afterEach(() => cleanup());

/** 无三连、且有可行交换的确定盘面（与 createBoard 兜底一致）。 */
function patternBoard(): Board {
  return Array.from({ length: M3_SIZE }, (_, r) =>
    Array.from({ length: M3_SIZE }, (_, c) => (Math.floor(r / 2) + c) % 6)
  );
}

describe("match3 纯逻辑", () => {
  it("swap：交换两格且不修改原棋盘", () => {
    const board = patternBoard();
    const before = board[0]?.[0];
    const beforeRight = board[0]?.[1];
    const next = swap(board, { r: 0, c: 0 }, { r: 0, c: 1 });
    expect(next[0]?.[0]).toBe(beforeRight);
    expect(next[0]?.[1]).toBe(before);
    expect(board[0]?.[0]).toBe(before);
    expect(findMatches(board)).toEqual([]);
  });

  it("findMatches：横/竖 ≥3 连均能标出", () => {
    const board = patternBoard().map((row) => [...row]);
    const row = board[0];
    if (row) {
      row[0] = 4;
      row[1] = 4;
      row[2] = 4;
    }
    expect(findMatches(board)).toEqual(expect.arrayContaining([0, 1, 2]));
    const board2 = patternBoard().map((r) => [...r]);
    for (const r of [3, 4, 5]) {
      const rr = board2[r];
      if (rr) rr[0] = 5;
    }
    expect(findMatches(board2)).toEqual(expect.arrayContaining([24, 32, 40]));
  });

  it("collapse：消除格上方宝石下落、顶部用 rng 补新", () => {
    const board = patternBoard();
    const next = collapse(board, [0, 1, 2], () => 0);
    for (let c = 0; c < 3; c++) {
      expect(next[1]?.[c]).toBe(board[0]?.[c]);
      expect(next[7]?.[c]).toBe(board[6]?.[c]);
      expect(next[0]?.[c]).toBe(0);
    }
    // 未消除的列不变
    expect(next[3]?.[4]).toBe(board[3]?.[4]);
  });

  it("resolveBoard：消除、连锁计分，结果盘面无残留三连", () => {
    const board = patternBoard().map((row) => [...row]);
    const row0 = board[0];
    if (row0) {
      row0[0] = 3;
      row0[1] = 3;
      row0[2] = 3;
    }
    const res = resolveBoard(board, createRng(21));
    expect(res.cleared).toBeGreaterThanOrEqual(3);
    expect(res.gained).toBeGreaterThanOrEqual(30);
    expect(res.chains).toBeGreaterThanOrEqual(1);
    expect(findMatches(res.board)).toEqual([]);
  });

  it("createBoard：无现成三连且有可行交换（多种子）", () => {
    for (const seed of [1, 2, 3, 210]) {
      const board = createBoard(createRng(seed));
      expect(board.length).toBe(M3_SIZE);
      expect(board.every((row) => row.length === M3_SIZE)).toBe(true);
      expect(findMatches(board)).toEqual([]);
      expect(hasPossibleMove(board)).toBe(true);
    }
  });

  it("attemptSwap：无效交换不扣步；有效交换扣 1 步并按消除计分", () => {
    const start = createMatch3State(createRng(210));
    // 找一个能形成消除的相邻交换
    let pair: [number, number] | null = null;
    for (let r = 0; r < M3_SIZE && pair === null; r++) {
      for (let c = 0; c < M3_SIZE && pair === null; c++) {
        for (const [dr, dc] of [
          [0, 1],
          [1, 0],
        ] as const) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= M3_SIZE || nc >= M3_SIZE) continue;
          const swapped = swap(start.board, { r, c }, { r: nr, c: nc });
          if (findMatches(swapped).length > 0) {
            pair = [r * M3_SIZE + c, nr * M3_SIZE + nc];
          }
        }
      }
    }
    expect(pair).not.toBeNull();
    if (pair === null) return;
    const selected = attemptSwap(start, pair[0], createRng(5));
    expect(selected.selected).toBe(pair[0]);
    expect(selected.movesLeft).toBe(M3_MOVES);
    // 非相邻点选：改选新格、不扣步
    const other = (pair[1] + 8) % (M3_SIZE * M3_SIZE);
    const reselect = attemptSwap(selected, other, createRng(5));
    if (reselect.selected === other) expect(reselect.movesLeft).toBe(M3_MOVES);
    const done = attemptSwap(selected, pair[1], createRng(5));
    expect(done.movesLeft).toBe(M3_MOVES - 1);
    expect(done.score).toBeGreaterThan(0);
    expect(findMatches(done.board)).toEqual([]);
    expect(done.selected).toBeNull();
  });
});

describe("match3 组件", () => {
  it("渲染冒烟：8×8=64 个宝石按钮，卸载不报错", () => {
    const { container, unmount } = renderGame(Match3Game, { best: 500 });
    expect(container.querySelector('[data-game="match3"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="match3-cell-"]').length).toBe(
      M3_SIZE * M3_SIZE
    );
    expect(container.querySelector('[data-testid="match3-score"]')?.textContent).toContain("0");
    expect(() => unmount()).not.toThrow();
  });

  it("点击相邻两枚形成消除：扣 1 步并加分", () => {
    const board = createMatch3State(createRng(210)).board;
    let pair: [number, number] | null = null;
    for (let r = 0; r < M3_SIZE && pair === null; r++) {
      for (let c = 0; c < M3_SIZE && pair === null; c++) {
        for (const [dr, dc] of [
          [0, 1],
          [1, 0],
        ] as const) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= M3_SIZE || nc >= M3_SIZE) continue;
          if (findMatches(swap(board, { r, c }, { r: nr, c: nc })).length > 0) {
            pair = [r * M3_SIZE + c, nr * M3_SIZE + nc];
          }
        }
      }
    }
    expect(pair).not.toBeNull();
    if (pair === null) return;
    const r = renderGame(Match3Game, { best: 0 });
    fireEvent.click(r.getByTestId(`match3-cell-${pair[0]}`));
    expect(r.getByTestId(`match3-cell-${pair[0]}`).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(r.getByTestId(`match3-cell-${pair[1]}`));
    expect(r.getByTestId("match3-moves").textContent).toContain(String(M3_MOVES - 1));
    expect(r.getByTestId("match3-score").textContent).not.toContain(" 0");
  });
});
