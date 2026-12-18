// @vitest-environment jsdom
// games/builtin/doodle.test.tsx — 跳跳：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import DoodleGame, {
  DOODLE_W,
  JUMP_VY,
  MOVE_SPEED,
  PLAYER_W,
  bounceScore,
  createInitialState,
  movePlayer,
  stepDoodle,
  type DoodleState,
} from "./doodle";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("doodle 纯逻辑", () => {
  it("createInitialState：地面平台 + 8 块递增平台，角色在中间起跳", () => {
    const s = createInitialState(1);
    expect(s.playerX).toBe((DOODLE_W - PLAYER_W) / 2);
    expect(s.playerY).toBe(360);
    expect(s.vy).toBe(JUMP_VY);
    expect(s.score).toBe(0);
    expect(s.distance).toBe(0);
    expect(s.over).toBe(false);
    expect(s.platforms).toHaveLength(9);
    expect(s.platforms[0]?.scored).toBe(true);
    for (let i = 1; i < s.platforms.length; i++) {
      const cur = s.platforms[i];
      const prev = s.platforms[i - 1];
      if (!cur || !prev) continue;
      const gap = prev.y - cur.y;
      expect(gap).toBeGreaterThanOrEqual(70);
      expect(gap).toBeLessThanOrEqual(110);
      expect(cur.x).toBeGreaterThanOrEqual(0);
      expect(cur.x).toBeLessThanOrEqual(DOODLE_W - 72);
    }
  });

  it("bounceScore：平台越高（已爬距离越大）单次得分越高", () => {
    expect(bounceScore(0)).toBe(10);
    expect(bounceScore(49)).toBe(10);
    expect(bounceScore(50)).toBe(11);
    expect(bounceScore(120)).toBe(12);
    expect(bounceScore(1000)).toBe(30);
    expect(bounceScore(1000)).toBeGreaterThan(bounceScore(100));
  });

  it("stepDoodle：踩到未计分平台 → 弹起并得分；同一平台不重复计分", () => {
    const base = createInitialState(1);
    const fall: DoodleState = {
      ...base,
      playerX: 110,
      playerY: 268,
      vy: 100,
      distance: 120,
      platforms: [
        { x: 144, y: 390, w: 72, scored: true },
        { x: 100, y: 300, w: 72, scored: false },
      ],
    };
    const after = stepDoodle(fall, 50, () => 0.5);
    expect(after.playerY).toBe(270);
    expect(after.vy).toBe(JUMP_VY);
    expect(after.score).toBe(bounceScore(120));
    expect(after.platforms[0]?.scored).toBe(true);
    expect(after.over).toBe(false);

    const again: DoodleState = {
      ...fall,
      platforms: [
        { x: 144, y: 390, w: 72, scored: true },
        { x: 100, y: 300, w: 72, scored: true },
      ],
    };
    const noDouble = stepDoodle(again, 50, () => 0.5);
    expect(noDouble.vy).toBe(JUMP_VY);
    expect(noDouble.score).toBe(0);
  });

  it("stepDoodle：角色升到阈值上方时画面上滚、累计距离并下移平台", () => {
    const base = createInitialState(1);
    const rising: DoodleState = { ...base, playerY: 145, vy: -300 };
    const after = stepDoodle(rising, 50, () => 0.5);
    expect(after.playerY).toBe(150);
    expect(after.vy).toBeCloseTo(-230, 5);
    expect(after.distance).toBeCloseTo(16.5, 5);
    expect(after.platforms[0]?.y).toBeCloseTo(406.5, 5);
  });

  it("stepDoodle：掉出屏幕底部 → 结束", () => {
    const base = createInitialState(1);
    const falling: DoodleState = { ...base, playerY: 560, vy: 200 };
    const after = stepDoodle(falling, 16, () => 0.5);
    expect(after.over).toBe(true);
  });

  it("movePlayer：左右移动并夹在画布内", () => {
    const base = createInitialState(1);
    expect(movePlayer(base, -1, 100).playerX).toBe(base.playerX - MOVE_SPEED * 0.1);
    expect(movePlayer({ ...base, playerX: 10 }, -1, 100).playerX).toBe(0);
    expect(movePlayer({ ...base, playerX: DOODLE_W - PLAYER_W - 10 }, 1, 100).playerX).toBe(
      DOODLE_W - PLAYER_W
    );
  });
});

describe("doodle 渲染冒烟", () => {
  it("挂载 canvas、按键与卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "ArrowLeft" || key === "a") return "left";
        if (key === "ArrowRight" || key === "d") return "right";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(DoodleGame, {
        best: 80,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="doodle"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: "ArrowLeft" });
        fireEvent.keyDown(stage, { key: "ArrowRight" });
        fireEvent.keyUp(stage, { key: "ArrowLeft" });
        fireEvent.keyUp(stage, { key: "ArrowRight" });
        fireEvent.keyDown(stage, { key: "r" });
      }
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
