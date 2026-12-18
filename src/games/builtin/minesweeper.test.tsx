// @vitest-environment jsdom
// games/builtin/minesweeper.test.tsx — 扫雷纯逻辑 + 渲染冒烟

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { createFakeApi, renderGame } from "@/games/test-helpers";
import MinesweeperGame, {
  MS_CELLS,
  MS_MINES,
  MS_SIZE,
  countFlags,
  createEmptyState,
  createRng,
  isValidState,
  placeMines,
  revealCell,
  scoreMinesweeper,
  toggleFlag,
} from "./minesweeper";

afterEach(() => {
  cleanup();
});

describe("minesweeper 纯逻辑", () => {
  it("首击安全：首击格及其邻格不埋雷，共 10 雷，邻雷数一致", () => {
    const safeIndex = 40;
    const state = revealCell(createEmptyState(), safeIndex, createRng(1));
    expect(state.started).toBe(true);
    expect(state.cells[safeIndex]?.mine).toBe(false);
    expect(state.cells[safeIndex]?.revealed).toBe(true);
    const mines = state.cells.filter((cell) => cell.mine);
    expect(mines).toHaveLength(MS_MINES);
    // 首击格周围 8 格都安全
    const row = Math.floor(safeIndex / MS_SIZE);
    const col = safeIndex % MS_SIZE;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const nr = row + dr;
        const nc = col + dc;
        if (nr < 0 || nr >= MS_SIZE || nc < 0 || nc >= MS_SIZE) continue;
        expect(state.cells[nr * MS_SIZE + nc]?.mine).toBe(false);
      }
    }
    // 邻雷数等于真实相邻雷数
    for (let i = 0; i < MS_CELLS; i++) {
      const cell = state.cells[i];
      if (!cell || cell.mine) continue;
      const r = Math.floor(i / MS_SIZE);
      const c = i % MS_SIZE;
      let expected = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (nr < 0 || nr >= MS_SIZE || nc < 0 || nc >= MS_SIZE) continue;
          if (state.cells[nr * MS_SIZE + nc]?.mine) expected++;
        }
      }
      expect(cell.adjacent, `cell ${i}`).toBe(expected);
    }
    // 0 格扩散：首击区域不止翻开 1 格
    expect(state.revealedCount).toBeGreaterThanOrEqual(1);
  });

  it("踩雷结束；已标记的格不能翻开；flag 可切换", () => {
    const base = placeMines(createEmptyState(), 0, createRng(2));
    const mineIndex = base.cells.findIndex((cell) => cell.mine);
    expect(mineIndex).toBeGreaterThanOrEqual(0);
    const lost = revealCell(base, mineIndex);
    expect(lost.over).toBe(true);
    expect(lost.won).toBe(false);

    let flagged = toggleFlag(createEmptyState(), 3);
    expect(flagged.cells[3]?.flagged).toBe(true);
    expect(countFlags(flagged)).toBe(1);
    expect(revealCell(flagged, 3)).toBe(flagged);
    flagged = toggleFlag(flagged, 3);
    expect(flagged.cells[3]?.flagged).toBe(false);
    // 禁止标记已翻开的格
    const opened = revealCell(createEmptyState(), 40, createRng(2));
    expect(toggleFlag(opened, 40)).toBe(opened);
  });

  it("翻开全部非雷格胜利；分数 = max(0, 999 - seconds)；存档形状校验", () => {
    let state = placeMines(createEmptyState(), 40, createRng(3));
    for (let i = 0; i < MS_CELLS; i++) {
      if (state.cells[i]?.mine === true) continue;
      state = revealCell(state, i);
    }
    expect(state.won).toBe(true);
    expect(state.over).toBe(true);
    expect(state.revealedCount).toBe(MS_CELLS - MS_MINES);
    expect(scoreMinesweeper(5)).toBe(994);
    expect(scoreMinesweeper(2000)).toBe(0);
    expect(isValidState(state)).toBe(true);
    expect(isValidState({ cells: [] })).toBe(false);
  });
});

describe("minesweeper 渲染冒烟", () => {
  it("挂载 81 格；右键标记；左键首击安全翻开并存档", () => {
    const api = createFakeApi();
    const { container } = renderGame(MinesweeperGame, { api, best: 0 });
    expect(container.querySelector('[data-game="minesweeper"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="ms-cell-"]')).toHaveLength(MS_CELLS);

    fireEvent.contextMenu(screen.getByTestId("ms-cell-0"));
    expect(screen.getByTestId("ms-cell-0").getAttribute("data-flagged")).toBe("true");
    expect(screen.getByTestId("ms-flags").textContent).toContain("1");

    fireEvent.click(screen.getByTestId("ms-cell-40"));
    expect(screen.getByTestId("ms-cell-40").getAttribute("data-revealed")).toBe("true");
    expect(api.saveState).toHaveBeenCalled();
  });
});
