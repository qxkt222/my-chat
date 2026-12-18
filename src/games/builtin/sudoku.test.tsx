// @vitest-environment jsdom
// games/builtin/sudoku.test.tsx — 数独逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  SUDOKU_CELLS,
  SUDOKU_PUZZLES,
  createSudokuState,
  findConflicts,
  isCompleteSudoku,
  isValidSudokuState,
  moveSelection,
  parseSudoku,
  placeNumber,
  scoreSudoku,
  selectCell,
  type SudokuState,
} from "./sudoku";
import SudokuGame from "./sudoku";
import { renderGame } from "@/games/test-helpers";
import type { GameApi } from "@/games/types";

afterEach(() => cleanup());

describe("sudoku 纯逻辑", () => {
  it("题库：≥3 题、81 格、题面与解一致", () => {
    expect(SUDOKU_PUZZLES.length).toBeGreaterThanOrEqual(3);
    for (const pz of SUDOKU_PUZZLES) {
      expect(pz.puzzle.length).toBe(SUDOKU_CELLS);
      expect(pz.solution.length).toBe(SUDOKU_CELLS);
      const puzzle = parseSudoku(pz.puzzle);
      const solution = parseSudoku(pz.solution);
      puzzle.forEach((v, i) => {
        if (v !== 0) expect(v).toBe(solution[i]);
      });
      expect(findConflicts(solution)).toEqual([]);
      expect(isCompleteSudoku(solution, solution)).toBe(true);
    }
  });

  it("findConflicts：行/列/宫重复标出，无冲突返回空", () => {
    const row = Array.from({ length: 81 }, () => 0);
    row[0] = 5;
    row[4] = 5;
    expect(findConflicts(row)).toEqual([0, 4]);
    const col = Array.from({ length: 81 }, () => 0);
    col[2] = 7;
    col[2 + 9 * 3] = 7;
    expect(findConflicts(col)).toEqual([2, 29]);
    const box = Array.from({ length: 81 }, () => 0);
    box[0] = 9;
    box[10] = 9;
    expect(findConflicts(box)).toEqual([0, 10]);
    expect(findConflicts(createSudokuState(0).values)).toEqual([]);
  });

  it("placeNumber：给定格不可改；填错记失误；补全最后一格即胜", () => {
    const pz = SUDOKU_PUZZLES[0];
    if (pz === undefined) throw new Error("missing puzzle");
    const puzzle = parseSudoku(pz.puzzle);
    const solution = parseSudoku(pz.solution);
    const base = createSudokuState(0);
    const givenIndex = puzzle.findIndex((v) => v !== 0);
    expect(placeNumber(base, givenIndex, 1, puzzle, solution)).toBe(base);
    // 找一个空格
    const blankIndex = puzzle.findIndex((v) => v === 0);
    expect(blankIndex).toBeGreaterThanOrEqual(0);
    const correct = solution[blankIndex] ?? 0;
    const wrongValue = (correct % 9) + 1;
    const wrong = placeNumber(base, blankIndex, wrongValue, puzzle, solution);
    expect(wrong.mistakes).toBe(1);
    expect(wrong.won).toBe(false);
    expect(wrong.values[blankIndex]).toBe(wrongValue);
    // 构造只差一格就能完成的局面
    const values = [...solution];
    values[blankIndex] = 0;
    const almost: SudokuState = { ...base, values, selected: blankIndex };
    const win = placeNumber(almost, blankIndex, correct, puzzle, solution);
    expect(win.won).toBe(true);
    expect(win.mistakes).toBe(0);
    expect(isCompleteSudoku(win.values, solution)).toBe(true);
  });

  it("moveSelection / selectCell / scoreSudoku / isValidSudokuState", () => {
    const s = createSudokuState(0);
    expect(moveSelection(s, "right").selected).toBe(0);
    expect(moveSelection(selectCell(s, 0), "up").selected).toBe(72);
    expect(moveSelection(selectCell(s, 8), "right").selected).toBe(0);
    expect(selectCell(s, -5).selected).toBe(-1);
    expect(scoreSudoku(0, 0)).toBe(5000);
    expect(scoreSudoku(100, 2)).toBe(4400);
    expect(scoreSudoku(2000, 5)).toBe(0);
    expect(isValidSudokuState(s)).toBe(true);
    const bad = { ...s, values: [...s.values] };
    const givenIndex = parseSudoku(SUDOKU_PUZZLES[0]?.puzzle ?? "").findIndex((v) => v !== 0);
    bad.values[givenIndex] = 0;
    expect(isValidSudokuState(bad)).toBe(false);
    expect(isValidSudokuState({ ...s, puzzleIndex: 99 })).toBe(false);
    expect(isValidSudokuState({ ...s, selected: 81 })).toBe(false);
    expect(isValidSudokuState(null)).toBe(false);
  });
});

describe("sudoku 组件", () => {
  it("渲染冒烟：9×9 棋盘、数字按钮与清除按钮，卸载不报错", () => {
    const { container, getByTestId, unmount } = renderGame(SudokuGame, { best: 3000 });
    expect(container.querySelector('[data-game="sudoku"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="sudoku-cell-"]').length).toBe(81);
    expect(container.querySelectorAll('[data-testid^="sudoku-pad-"]').length).toBe(9);
    expect(getByTestId("sudoku-clear")).toBeTruthy();
    expect(() => unmount()).not.toThrow();
  });

  it("存档恢复仅差一格：点击数字按钮填对即胜并记分", () => {
    const pz = SUDOKU_PUZZLES[0];
    if (pz === undefined) throw new Error("missing puzzle");
    const puzzle = parseSudoku(pz.puzzle);
    const solution = parseSudoku(pz.solution);
    const blankIndex = puzzle.findIndex((v) => v === 0);
    const values = [...solution];
    values[blankIndex] = 0;
    const saved: SudokuState = {
      puzzleIndex: 0,
      values,
      mistakes: 0,
      elapsedMs: 0,
      selected: blankIndex,
      won: false,
    };
    const answer = solution[blankIndex] ?? 0;
    const r = renderGame(SudokuGame, {
      api: { loadState: (() => saved) as GameApi["loadState"] },
    });
    fireEvent.click(r.getByTestId(`sudoku-pad-${answer}`));
    expect(r.api?.recordScore).toHaveBeenCalledTimes(1);
    expect(r.api?.clearSave).toHaveBeenCalledTimes(1);
    expect(r.getByTestId("sudoku-over")).toBeTruthy();
  });
});
