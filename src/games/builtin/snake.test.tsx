// @vitest-environment jsdom
// games/builtin/snake.test.tsx — 贪吃蛇纯逻辑 + 渲染冒烟

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, installMockCanvas, renderGame } from "@/games/test-helpers";
import SnakeGame, {
  SNAKE_GRID,
  createInitialState,
  createRng,
  queueDir,
  spawnFood,
  stepSnake,
  type SnakeState,
} from "./snake";

afterEach(() => {
  cleanup();
});

describe("snake 纯逻辑", () => {
  it("createInitialState：长 3 向右，食物不在蛇身上，同 seed 确定", () => {
    const state = createInitialState(7);
    expect(state.snake).toEqual([
      { x: 5, y: 10 },
      { x: 4, y: 10 },
      { x: 3, y: 10 },
    ]);
    expect(state.dir).toBe("right");
    expect(state.score).toBe(0);
    expect(state.over).toBe(false);
    expect(state.snake.some((c) => c.x === state.food.x && c.y === state.food.y)).toBe(false);
    expect(createInitialState(7)).toEqual(state);
  });

  it("stepSnake：向右移动一格；吃食物 +1 分、变长并提速", () => {
    const start = createInitialState(7);
    const moved = stepSnake(start, createRng(1));
    expect(moved.snake[0]).toEqual({ x: 6, y: 10 });
    expect(moved.snake).toHaveLength(3);

    const hungry: SnakeState = {
      ...start,
      food: { x: 6, y: 10 },
      snake: [
        { x: 5, y: 10 },
        { x: 4, y: 10 },
        { x: 3, y: 10 },
      ],
    };
    const eaten = stepSnake(hungry, createRng(1));
    expect(eaten.score).toBe(1);
    expect(eaten.snake).toHaveLength(4);
    expect(eaten.snake[0]).toEqual({ x: 6, y: 10 });
    expect(eaten.tickMs).toBeLessThan(start.tickMs);
    expect(eaten.food).not.toEqual({ x: 6, y: 10 });
  });

  it("queueDir：忽略 180° 反向；转向后下一步按新方向走", () => {
    const start = createInitialState(7);
    expect(queueDir(start, "left")).toBe(start);
    const turned = queueDir(start, "up");
    expect(turned.nextDir).toBe("up");
    const next = stepSnake(turned, createRng(1));
    expect(next.snake[0]).toEqual({ x: 5, y: 9 });
    expect(next.dir).toBe("up");
  });

  it("撞墙结束", () => {
    const start = createInitialState(7);
    const atWall: SnakeState = {
      ...start,
      snake: [
        { x: SNAKE_GRID - 1, y: 3 },
        { x: SNAKE_GRID - 2, y: 3 },
        { x: SNAKE_GRID - 3, y: 3 },
      ],
    };
    expect(stepSnake(atWall, createRng(1)).over).toBe(true);
  });

  it("撞到自己结束（撞到即将移开的尾巴不算）", () => {
    const base = createInitialState(7);
    const ring: SnakeState = {
      ...base,
      dir: "down",
      snake: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 6, y: 6 },
        { x: 5, y: 6 },
        { x: 4, y: 6 },
      ],
      food: { x: 0, y: 0 },
    };
    expect(stepSnake(ring, createRng(1)).over).toBe(true);

    const tailSafe: SnakeState = {
      ...base,
      dir: "down",
      snake: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 6, y: 6 },
        { x: 5, y: 6 },
      ],
      food: { x: 0, y: 0 },
    };
    const moved = stepSnake(tailSafe, createRng(1));
    expect(moved.over).toBe(false);
    expect(moved.snake[0]).toEqual({ x: 5, y: 6 });
  });

  it("spawnFood：避开蛇身；满盘返回 null", () => {
    const food = spawnFood(
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
      ],
      createRng(3)
    );
    expect(food).not.toBeNull();
    expect(food).not.toEqual({ x: 0, y: 0 });
    expect(food).not.toEqual({ x: 1, y: 0 });
    const full: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < SNAKE_GRID; y++) {
      for (let x = 0; x < SNAKE_GRID; x++) full.push({ x, y });
    }
    expect(spawnFood(full, createRng(3))).toBeNull();
  });
});

describe("snake 渲染冒烟", () => {
  it("挂载出 data-game 与 canvas；暂停键切换遮罩", () => {
    const canvas = installMockCanvas();
    try {
      const api = createFakeApi({
        actionOf: (key: string) => (key === "p" ? "pause" : null),
      });
      const { container } = renderGame(SnakeGame, { api, best: 20 });
      const root = container.querySelector('[data-game="snake"]');
      expect(root).not.toBeNull();
      expect(container.querySelector("canvas")).not.toBeNull();
      expect(canvas.ctx.fillRect).toHaveBeenCalled();

      fireEvent.keyDown(root as Element, { key: "p" });
      expect(container.querySelector('[data-testid="snake-paused"]')).not.toBeNull();
      fireEvent.keyDown(root as Element, { key: "p" });
      expect(container.querySelector('[data-testid="snake-paused"]')).toBeNull();
    } finally {
      canvas.restore();
    }
  });
});
