// @vitest-environment jsdom
// games/builtin/breakout.test.tsx — 打砖块纯逻辑 + 渲染冒烟

import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import { createFakeApi, installMockCanvas, renderGame } from "@/games/test-helpers";
import BreakoutGame, {
  BALL_R,
  BREAKOUT_HEIGHT,
  BREAKOUT_WIDTH,
  BRICK_COLS,
  BRICK_ROWS,
  PADDLE_W,
  PADDLE_Y,
  createInitialState,
  movePaddle,
  stepBreakout,
  type BreakoutState,
} from "./breakout";

afterEach(() => {
  cleanup();
});

/** 把球放到第 0 块砖正下方、向上运动，下一步必撞它。 */
function aimedAtFirstBrick(): BreakoutState {
  const state = createInitialState();
  const brick = state.bricks[0];
  if (!brick) throw new Error("missing brick 0");
  return {
    ...state,
    ball: {
      x: brick.x + brick.w / 2,
      y: brick.y + brick.h + BALL_R - 1,
      vx: 100,
      vy: -100,
    },
  };
}

describe("breakout 纯逻辑", () => {
  it("createInitialState：5×10 砖、球在挡板上方、挡板居中", () => {
    const state = createInitialState();
    expect(state.bricks).toHaveLength(BRICK_ROWS * BRICK_COLS);
    expect(state.bricks.every((b) => b.alive)).toBe(true);
    expect(state.paddleX).toBe((BREAKOUT_WIDTH - PADDLE_W) / 2);
    expect(state.ball.y).toBeLessThan(PADDLE_Y);
    expect(state.ball.vy).toBeLessThan(0);
    expect(state.score).toBe(0);
  });

  it("撞砖：砖块消失、+10 分、垂直反弹", () => {
    const state = aimedAtFirstBrick();
    const next = stepBreakout(state, 50);
    expect(next.bricks[0]?.alive).toBe(false);
    expect(next.score).toBe(10);
    expect(next.ball.vy).toBeGreaterThan(0);
    expect(next.over).toBe(false);
  });

  it("清空所有砖块胜利（得分累计）", () => {
    const state = aimedAtFirstBrick();
    const nearlyDone: BreakoutState = {
      ...state,
      bricks: state.bricks.map((b, i) => (i === 0 ? b : { ...b, alive: false })),
    };
    const next = stepBreakout(nearlyDone, 50);
    expect(next.won).toBe(true);
    expect(next.over).toBe(true);
    expect(next.score).toBe(10);
  });

  it("球落底结束；挡板能反弹球；侧墙反弹", () => {
    const state = createInitialState();
    const falling: BreakoutState = {
      ...state,
      ball: { x: 100, y: BREAKOUT_HEIGHT + 1, vx: 0, vy: 200 },
    };
    const lost = stepBreakout(falling, 50);
    expect(lost.over).toBe(true);
    expect(lost.won).toBe(false);

    const onPaddle: BreakoutState = {
      ...state,
      paddleX: 200,
      ball: { x: 240, y: PADDLE_Y - BALL_R - 2, vx: 0, vy: 200 },
    };
    const bounced = stepBreakout(onPaddle, 50);
    expect(bounced.over).toBe(false);
    expect(bounced.ball.vy).toBeLessThan(0);

    const wall: BreakoutState = {
      ...state,
      ball: { x: 4, y: 200, vx: -100, vy: 0 },
    };
    const offWall = stepBreakout(wall, 50);
    expect(offWall.ball.x).toBe(BALL_R);
    expect(offWall.ball.vx).toBeGreaterThan(0);
  });

  it("movePaddle：按方向移动并夹在画布内", () => {
    const state = createInitialState();
    // dt 被钳制到 50ms：360px/s * 0.05s = 18px
    const left = movePaddle(state, -1, 100);
    expect(left.paddleX).toBeCloseTo(state.paddleX - 18);
    const right = movePaddle(state, 1, 50);
    expect(right.paddleX).toBeCloseTo(state.paddleX + 18);
    const edge = movePaddle({ ...state, paddleX: 2 }, -1, 50);
    expect(edge.paddleX).toBe(0);
    // 已结束不移动
    expect(movePaddle({ ...state, over: true }, 1, 50).paddleX).toBe(state.paddleX);
  });
});

describe("breakout 渲染冒烟", () => {
  it("挂载出 data-game 与 canvas", () => {
    const canvas = installMockCanvas();
    try {
      const api = createFakeApi();
      const { container } = renderGame(BreakoutGame, { api, best: 0 });
      expect(container.querySelector('[data-game="breakout"]')).not.toBeNull();
      expect(container.querySelector("canvas")).not.toBeNull();
      expect(canvas.ctx.fillRect).toHaveBeenCalled();
    } finally {
      canvas.restore();
    }
  });
});
