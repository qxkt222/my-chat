// @vitest-environment jsdom
// games/builtin/asteroids.test.tsx — 小行星：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import AsteroidsGame, {
  AST_H,
  AST_W,
  MAX_SPEED,
  createInitialState,
  fireBullet,
  rotateShip,
  splitAsteroid,
  stepAsteroids,
  thrustShip,
  wrap,
  type AsteroidsState,
} from "./asteroids";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("asteroids 纯逻辑", () => {
  it("createInitialState：飞船居中静止、4 块大型小行星", () => {
    const s = createInitialState(1);
    expect(s.ship.x).toBe(AST_W / 2);
    expect(s.ship.y).toBe(AST_H / 2);
    expect(s.ship.vx).toBe(0);
    expect(s.ship.vy).toBe(0);
    expect(s.asteroids).toHaveLength(4);
    expect(s.asteroids.every((a) => a.size === 3)).toBe(true);
    expect(s.score).toBe(0);
    expect(s.over).toBe(false);
  });

  it("rotateShip / thrustShip：旋转角速度与推力加速（含限速）", () => {
    const base = createInitialState(1);
    const left = rotateShip(base, -1, 100);
    expect(left.ship.angle).toBeCloseTo(base.ship.angle - 0.36, 5);
    const right = rotateShip(base, 1, 100);
    expect(right.ship.angle).toBeCloseTo(base.ship.angle + 0.36, 5);

    const facingRight: AsteroidsState = { ...base, ship: { ...base.ship, angle: 0 } };
    const pushed = thrustShip(facingRight, 100);
    expect(pushed.ship.vx).toBeCloseTo(26, 5);
    expect(pushed.ship.vy).toBeCloseTo(0, 5);

    const fast: AsteroidsState = { ...base, ship: { ...base.ship, angle: 0, vx: 330, vy: 0 } };
    expect(thrustShip(fast, 100).ship.vx).toBeCloseTo(MAX_SPEED, 5);
  });

  it("fireBullet：冷却期内不能连发，冷却结束后可再次开火", () => {
    const s0 = createInitialState(1);
    const s1 = fireBullet(s0);
    expect(s1.bullets).toHaveLength(1);
    expect(s1.cooldown).toBeGreaterThan(0);
    expect(fireBullet(s1)).toBe(s1);

    const s2 = stepAsteroids(s1, 100);
    const s3 = stepAsteroids(s2, 100);
    expect(s3.cooldown).toBe(0);
    expect(fireBullet(s3).bullets).toHaveLength(2);
  });

  it("stepAsteroids：击碎大型小行星 → 分裂成两块中型并加分", () => {
    const base = createInitialState(1);
    const hit: AsteroidsState = {
      ...base,
      asteroids: [{ x: 200, y: 100, vx: 30, vy: 0, size: 3 }],
      bullets: [{ x: 200, y: 100, vx: 0, vy: 0, life: 0.5 }],
    };
    const after = stepAsteroids(hit, 16);
    expect(after.score).toBe(20);
    expect(after.bullets).toHaveLength(0);
    expect(after.asteroids).toHaveLength(2);
    expect(after.asteroids.every((a) => a.size === 2)).toBe(true);
    expect(after.asteroids[0]?.vy).not.toBe(after.asteroids[1]?.vy);
  });

  it("stepAsteroids：最小号小行星被击碎后不再分裂", () => {
    const base = createInitialState(1);
    const hit: AsteroidsState = {
      ...base,
      asteroids: [
        { x: 200, y: 100, vx: 0, vy: 0, size: 1 },
        { x: 40, y: 40, vx: 0, vy: 0, size: 3 },
      ],
      bullets: [{ x: 200, y: 100, vx: 0, vy: 0, life: 0.5 }],
    };
    const after = stepAsteroids(hit, 16);
    expect(after.score).toBe(100);
    expect(after.asteroids).toHaveLength(1);
    expect(after.asteroids[0]?.size).toBe(3);
    expect(splitAsteroid({ x: 0, y: 0, vx: 0, vy: 0, size: 1 })).toHaveLength(0);
  });

  it("stepAsteroids：撞上小行星结束；飞船环形穿越边界", () => {
    const base = createInitialState(1);
    const crash: AsteroidsState = {
      ...base,
      asteroids: [{ x: AST_W / 2, y: AST_H / 2, vx: 0, vy: 0, size: 1 }],
    };
    expect(stepAsteroids(crash, 16).over).toBe(true);

    const edge: AsteroidsState = {
      ...base,
      ship: { ...base.ship, x: AST_W - 2, vx: 100, angle: 0 },
      asteroids: [{ x: 40, y: 40, vx: 0, vy: 0, size: 3 }],
    };
    const wrapped = stepAsteroids(edge, 100);
    expect(wrapped.ship.x).toBeCloseTo(8, 5);
    expect(wrapped.over).toBe(false);
    expect(wrap(-10, 480)).toBe(470);
  });
});

describe("asteroids 渲染冒烟", () => {
  it("挂载 canvas、按键与卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "ArrowLeft" || key === "a") return "left";
        if (key === "ArrowRight" || key === "d") return "right";
        if (key === "Space") return "action";
        if (key === "ArrowUp" || key === "w") return "secondary";
        if (key === "p") return "pause";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(AsteroidsGame, {
        best: 120,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="asteroids"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: "ArrowLeft" });
        fireEvent.keyDown(stage, { key: "ArrowUp" });
        fireEvent.keyUp(stage, { key: "ArrowUp" });
        fireEvent.keyDown(stage, { key: "Space" });
        fireEvent.keyDown(stage, { key: "p" });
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
