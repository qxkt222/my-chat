// @vitest-environment jsdom
// games/builtin/g2048.test.tsx — 2048 纯逻辑 + 渲染冒烟

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, renderGame } from "@/games/test-helpers";
import G2048Game, {
  canMove,
  createInitialState,
  emptyGrid,
  hasWon,
  isValidState,
  move,
  slide,
  type State2048,
} from "./g2048";

afterEach(() => {
  cleanup();
});

const half = (): number => 0.5;
const zero = (): number => 0;

function board(rows: number[][]): State2048 {
  return { grid: rows, score: 0, over: false, won: false };
}

describe("g2048 slide", () => {
  it("压缩并合并相邻同值，每格只合并一次", () => {
    expect(slide([2, 2, 4, 4])).toEqual({ row: [4, 8, 0, 0], gained: 12 });
    expect(slide([2, 2, 2, 2])).toEqual({ row: [4, 4, 0, 0], gained: 8 });
    expect(slide([0, 2, 0, 2])).toEqual({ row: [4, 0, 0, 0], gained: 4 });
    expect(slide([2, 0, 0, 2])).toEqual({ row: [4, 0, 0, 0], gained: 4 });
  });

  it("无合并时保持顺序且得分为 0", () => {
    expect(slide([2, 4, 8, 16])).toEqual({ row: [2, 4, 8, 16], gained: 0 });
    expect(slide([0, 0, 0, 0])).toEqual({ row: [0, 0, 0, 0], gained: 0 });
  });
});

describe("g2048 move", () => {
  it("左移：合并计分并在空格生成新块（rng < 0.9 生成 2）", () => {
    const state = board([
      [2, 2, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const next = move(state, "left", half);
    expect(next.grid[0]?.[0]).toBe(4);
    expect(next.grid[0]?.[1]).toBe(0);
    expect(next.score).toBe(4);
    // empties 按行优先编号 0..14，floor(0.5*15)=7 → 第三行第一列
    expect(next.grid[2]?.[0]).toBe(2);
  });

  it("右 / 上 / 下 方向等价于对应旋转后的左移", () => {
    const right = move(
      board([
        [2, 2, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ]),
      "right",
      zero
    );
    expect(right.grid[0]?.[3]).toBe(4);
    expect(right.grid[0]?.[0]).toBe(2); // rng=0 在首个空格 (0,0) 生成 2

    const up = move(
      board([
        [2, 0, 0, 0],
        [2, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ]),
      "up",
      zero
    );
    expect(up.grid[0]?.[0]).toBe(4);
    expect(up.grid[0]?.[1]).toBe(2);

    const down = move(
      board([
        [2, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [2, 0, 0, 0],
      ]),
      "down",
      zero
    );
    expect(down.grid[3]?.[0]).toBe(4);
    expect(down.grid[0]?.[0]).toBe(2);
  });

  it("棋盘没变化时返回原 state（不生成新块）", () => {
    const state = board([
      [2, 4, 8, 16],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    expect(move(state, "left", half)).toBe(state);
  });

  it("达到 2048 标记 won；无可行移动标记 over", () => {
    const state = board([
      [1024, 1024, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const won = move(state, "left", half);
    expect(won.won).toBe(true);
    expect(hasWon(won.grid)).toBe(true);

    const full = [
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ];
    expect(canMove(full)).toBe(false);
    expect(canMove(emptyGrid())).toBe(true);
  });

  it("初始状态生成 2 个块并可通过存档校验", () => {
    const state = createInitialState(half);
    const filled = state.grid.flat().filter((v) => v > 0);
    expect(filled).toHaveLength(2);
    expect(filled.every((v) => v === 2 || v === 4)).toBe(true);
    expect(isValidState(state)).toBe(true);
    expect(isValidState({ grid: [[1]] })).toBe(false);
  });
});

describe("g2048 渲染冒烟", () => {
  it("恢复存档，方向键滑动后更新棋盘并存档", () => {
    const saved: State2048 = {
      grid: [
        [2, 2, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      score: 0,
      over: false,
      won: false,
    };
    const api = createFakeApi({
      actionOf: (key: string) => (key === "ArrowLeft" ? "left" : null),
    });
    api.saveState(saved);
    const { container } = renderGame(G2048Game, { api, best: 0 });
    expect(container.querySelector('[data-game="g2048"]')).not.toBeNull();
    const first = container.querySelector('[data-testid="g2048-cell-0"]');
    expect(first?.getAttribute("data-value")).toBe("2");

    const root = container.querySelector('[data-game="g2048"]') as Element;
    fireEvent.keyDown(root, { key: "ArrowLeft" });
    expect(
      container.querySelector('[data-testid="g2048-cell-0"]')?.getAttribute("data-value")
    ).toBe("4");
    expect(api.saveState).toHaveBeenCalledWith(expect.objectContaining({ score: 4 }));
  });
});
