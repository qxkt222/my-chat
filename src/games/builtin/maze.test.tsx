// @vitest-environment jsdom
// games/builtin/maze.test.tsx — 迷宫逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  MAZE_SIZE,
  canMoveInMaze,
  createMazeState,
  createRng,
  generateMaze,
  meta,
  moveInMaze,
  scoreMaze,
  type DirMaze,
  type Maze,
} from "./maze";
import MazeGame from "./maze";
import { renderGame } from "@/games/test-helpers";
import { resolveAction } from "@/games/keymap";

afterEach(() => cleanup());

const DIRS: DirMaze[] = ["up", "down", "left", "right"];
const KEY_OF: Record<DirMaze, string> = {
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
};

describe("maze 纯逻辑", () => {
  it("generateMaze：DFS 生成且全图连通（BFS 可达所有格）", () => {
    const maze = generateMaze(createRng(180));
    expect(maze.size).toBe(MAZE_SIZE);
    expect(maze.walls.length).toBe(MAZE_SIZE * MAZE_SIZE);
    const seen = new Set<number>([0]);
    const queue = [0];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) break;
      for (const dir of DIRS) {
        if (!canMoveInMaze(maze, cur, dir)) continue;
        const delta =
          dir === "up" ? -maze.size : dir === "down" ? maze.size : dir === "left" ? -1 : 1;
        const next = cur + delta;
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    expect(seen.size).toBe(MAZE_SIZE * MAZE_SIZE);
  });

  it("canMoveInMaze / moveInMaze：有墙不动，可走则计步并移动", () => {
    const open: Maze = { size: 3, walls: Array.from({ length: 9 }, () => 0) };
    expect(canMoveInMaze(open, 0, "up")).toBe(false);
    expect(canMoveInMaze(open, 0, "left")).toBe(false);
    expect(canMoveInMaze(open, 0, "right")).toBe(true);
    const blocked: Maze = { size: 3, walls: Array.from({ length: 9 }, () => 15) };
    const stuck = { maze: blocked, pos: 0, steps: 0, won: false };
    for (const dir of DIRS) expect(moveInMaze(stuck, dir)).toBe(stuck);
    const moved = moveInMaze({ maze: open, pos: 0, steps: 0, won: false }, "right");
    expect(moved.pos).toBe(1);
    expect(moved.steps).toBe(1);
    expect(moved.won).toBe(false);
    const exit = moveInMaze({ maze: open, pos: 7, steps: 5, won: false }, "right");
    expect(exit.pos).toBe(8);
    expect(exit.won).toBe(true);
  });

  it("createMazeState 与 scoreMaze", () => {
    const s = createMazeState(createRng(9));
    expect(s.pos).toBe(0);
    expect(s.steps).toBe(0);
    expect(s.won).toBe(false);
    expect(s.maze.walls.length).toBe(MAZE_SIZE * MAZE_SIZE);
    expect(scoreMaze(0)).toBe(1500);
    expect(scoreMaze(20)).toBe(1400);
    expect(scoreMaze(400)).toBe(0);
  });
});

describe("maze 组件", () => {
  it("渲染冒烟：11×11 网格与玩家/出口，卸载不报错", () => {
    const { container, unmount } = renderGame(MazeGame, { best: 1000 });
    expect(container.querySelector('[data-game="maze"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="maze-cell-"]').length).toBe(
      MAZE_SIZE * MAZE_SIZE
    );
    expect(container.textContent).toContain("🧑");
    expect(container.textContent).toContain("🏁");
    expect(() => unmount()).not.toThrow();
  });

  it("方向键走一步：合法方向计步、撞墙不计步", () => {
    const s0 = createMazeState(createRng(180));
    const openDir = DIRS.find((d) => moveInMaze(s0, d) !== s0);
    const wallDir = DIRS.find((d) => moveInMaze(s0, d) === s0);
    expect(openDir).toBeDefined();
    const r = renderGame(MazeGame, {
      api: { actionOf: (key) => resolveAction(meta.controls, key) },
    });
    const stage = r.container.querySelector('[data-game="maze"]');
    if (!stage) throw new Error("missing maze stage");
    if (wallDir !== undefined) {
      fireEvent.keyDown(stage, { key: KEY_OF[wallDir] });
      expect(r.getByTestId("maze-steps").textContent).toContain(" 0");
    }
    if (openDir !== undefined) {
      fireEvent.keyDown(stage, { key: KEY_OF[openDir] });
      expect(r.getByTestId("maze-steps").textContent).toContain(" 1");
      const expectedPos = moveInMaze(s0, openDir).pos;
      expect(r.getByTestId(`maze-cell-${expectedPos}`).textContent).toContain("🧑");
    }
  });
});
