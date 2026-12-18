// @vitest-environment jsdom
// games/builtin/shooter.test.tsx — 打飞机：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import ShooterGame, {
  MAX_HP,
  SHOT_H,
  SHOT_W,
  createInitialState,
  movePlayer,
  stepShooter,
  type ShooterState,
} from "./shooter";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rngZero = (): number => 0;

/** 关掉自动连射与刷怪的安静状态，便于隔离断言。 */
function quiet(overrides: Partial<ShooterState> = {}): ShooterState {
  return { ...createInitialState(), fireTimer: 500, spawnTimer: 5000, ...overrides };
}

describe("shooter 纯逻辑", () => {
  it("createInitialState：满血、零分、无子弹无敌机", () => {
    const s = createInitialState();
    expect(s.hp).toBe(MAX_HP);
    expect(s.score).toBe(0);
    expect(s.bullets).toHaveLength(0);
    expect(s.enemies).toHaveLength(0);
    expect(s.over).toBe(false);
    expect(s.playerX).toBe(SHOT_W / 2);
  });

  it("stepShooter：按 FIRE_INTERVAL 自动连射", () => {
    const s0 = createInitialState();
    const s1 = stepShooter(s0, 16, rngZero);
    expect(s1.bullets).toHaveLength(1);
    expect(s1.bullets[0]?.vy).toBeLessThan(0);
    expect(s1.bullets[0]?.y).toBeLessThan(s0.playerY);
    const s2 = stepShooter(s1, 16, rngZero);
    expect(s2.bullets).toHaveLength(1);
    const s3 = stepShooter(s2, 100, rngZero);
    expect(s3.bullets.length).toBeGreaterThanOrEqual(1);
  });

  it("stepShooter：1 血敌机一发击毁 +10 分", () => {
    const s: ShooterState = quiet({
      enemies: [{ x: 100, y: 100, hp: 1, maxHp: 1, speed: 0 }],
      bullets: [{ x: 100, y: 100, vy: 0 }],
    });
    const after = stepShooter(s, 16, rngZero);
    expect(after.enemies).toHaveLength(0);
    expect(after.score).toBe(10);
    expect(after.bullets).toHaveLength(0);
    expect(after.hp).toBe(MAX_HP);
  });

  it("stepShooter：2 血敌机需要两发子弹，击毁 +20 分", () => {
    const s: ShooterState = quiet({
      enemies: [{ x: 100, y: 100, hp: 2, maxHp: 2, speed: 0 }],
      bullets: [{ x: 100, y: 100, vy: 0 }],
    });
    const first = stepShooter(s, 16, rngZero);
    expect(first.enemies).toHaveLength(1);
    expect(first.enemies[0]?.hp).toBe(1);
    expect(first.score).toBe(0);

    const second = stepShooter({ ...first, bullets: [{ x: 100, y: 100, vy: 0 }] }, 16, rngZero);
    expect(second.enemies).toHaveLength(0);
    expect(second.score).toBe(20);
  });

  it("stepShooter：漏过底线与撞上玩家各扣 1 点血，血尽结束", () => {
    const leaked: ShooterState = quiet({
      enemies: [{ x: 10, y: SHOT_H + 20, hp: 1, maxHp: 1, speed: 0 }],
    });
    const afterLeak = stepShooter(leaked, 16, rngZero);
    expect(afterLeak.hp).toBe(MAX_HP - 1);
    expect(afterLeak.enemies).toHaveLength(0);
    expect(afterLeak.over).toBe(false);

    const crashed: ShooterState = quiet({
      hp: 1,
      enemies: [{ x: SHOT_W / 2, y: 490, hp: 1, maxHp: 1, speed: 0 }],
    });
    const afterCrash = stepShooter(crashed, 16, rngZero);
    expect(afterCrash.hp).toBe(0);
    expect(afterCrash.over).toBe(true);
  });

  it("stepShooter：定时生成随机血量的敌机", () => {
    const s: ShooterState = quiet({ spawnTimer: 10 });
    const after = stepShooter(s, 16, rngZero);
    expect(after.enemies).toHaveLength(1);
    expect(after.enemies[0]?.maxHp).toBe(2);
    expect(after.enemies[0]?.hp).toBe(2);
    expect(after.enemies[0]?.x).toBe(30);
    expect(after.enemies[0]?.y).toBe(-20);
    expect(after.spawnTimer).toBeGreaterThan(0);
  });

  it("movePlayer：四向移动并夹在范围内", () => {
    const base = createInitialState();
    expect(movePlayer(base, -1, 0, 100).playerX).toBe(base.playerX - 26);
    expect(movePlayer({ ...base, playerX: 20 }, -1, 0, 100).playerX).toBe(16);
    expect(movePlayer({ ...base, playerX: SHOT_W - 20 }, 1, 0, 100).playerX).toBe(SHOT_W - 16);
    expect(movePlayer({ ...base, playerY: 195 }, 0, -1, 100).playerY).toBe(190);
    expect(movePlayer({ ...base, playerY: 488 }, 0, 1, 100).playerY).toBe(SHOT_H - 30);
  });
});

describe("shooter 渲染冒烟", () => {
  it("挂载 canvas、方向键与重开按键、卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "ArrowLeft" || key === "a") return "left";
        if (key === "ArrowRight" || key === "d") return "right";
        if (key === "ArrowUp" || key === "w") return "up";
        if (key === "ArrowDown" || key === "s") return "down";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(ShooterGame, {
        best: 90,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="shooter"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
          fireEvent.keyDown(stage, { key });
          fireEvent.keyUp(stage, { key });
        }
        fireEvent.keyDown(stage, { key: "r" });
      }
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
