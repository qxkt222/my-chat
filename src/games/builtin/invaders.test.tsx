// @vitest-environment jsdom
// games/builtin/invaders.test.tsx — 太空侵略者：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import InvadersGame, {
  INV_COLS,
  INV_ROWS,
  INV_W,
  PLAYER_Y,
  createInitialState,
  fire,
  movePlayer,
  scoreForRow,
  stepInvaders,
  type InvadersState,
} from "./invaders";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rngZero = (): number => 0;

describe("invaders 纯逻辑", () => {
  it("createInitialState：4×8 敌阵全部存活、炮台居中", () => {
    const s = createInitialState();
    expect(s.enemies).toHaveLength(INV_ROWS * INV_COLS);
    expect(s.enemies.every((e) => e.alive)).toBe(true);
    expect(s.playerX).toBe(INV_W / 2);
    expect(s.score).toBe(0);
    expect(s.over).toBe(false);
    expect(s.dir).toBe(1);
  });

  it("fire：同一时刻只允许一发子弹", () => {
    const s0 = createInitialState();
    const s1 = fire(s0);
    expect(s1.playerBullet).not.toBeNull();
    expect(s1.playerBullet?.y).toBe(PLAYER_Y - 4);
    expect(fire(s1)).toBe(s1);
  });

  it("stepInvaders：子弹击中敌机 → 击毁并按行计分", () => {
    const base = createInitialState();
    // 第 3 行第 0 列敌机：x=73..99, y=134..152
    const aiming: InvadersState = { ...base, playerBullet: { x: 86, y: 143 } };
    const after = stepInvaders(aiming, 16, rngZero);
    const dead = after.enemies.filter((e) => !e.alive);
    expect(dead).toHaveLength(1);
    expect(dead[0]?.row).toBe(3);
    expect(dead[0]?.col).toBe(0);
    expect(after.score).toBe(scoreForRow(3));
    expect(after.playerBullet).toBeNull();
    expect(after.over).toBe(false);
  });

  it("stepInvaders：清空敌阵 → 胜利结束", () => {
    const base = createInitialState();
    const enemies = base.enemies.map((e) =>
      e.row === 0 && e.col === 0 ? e : { ...e, alive: false }
    );
    const last: InvadersState = {
      ...base,
      enemies,
      playerBullet: { x: 86, y: 58 },
    };
    const after = stepInvaders(last, 16, rngZero);
    expect(after.score).toBe(40);
    expect(after.over).toBe(true);
    expect(after.won).toBe(true);
  });

  it("stepInvaders：敌阵碰到右边缘 → 反向并下压", () => {
    const base = createInitialState();
    const nearEdge: InvadersState = { ...base, formationX: 140, stepTimer: 550 };
    const after = stepInvaders(nearEdge, 100, rngZero);
    expect(after.dir).toBe(-1);
    expect(after.formationY).toBe(base.formationY + 14);
    expect(after.formationX).toBe(140);
    expect(after.over).toBe(false);
  });

  it("stepInvaders：敌阵压到底线 / 玩家中弹 → 结束", () => {
    const base = createInitialState();
    const bottom: InvadersState = { ...base, formationY: 262 };
    const crushed = stepInvaders(bottom, 16, rngZero);
    expect(crushed.over).toBe(true);
    expect(crushed.won).toBe(false);

    const shot: InvadersState = {
      ...base,
      enemyBullets: [{ x: base.playerX, y: PLAYER_Y }],
    };
    const hit = stepInvaders(shot, 16, rngZero);
    expect(hit.over).toBe(true);
    expect(hit.won).toBe(false);
  });

  it("movePlayer：左右移动并夹在画布内", () => {
    const base = createInitialState();
    expect(movePlayer(base, -1, 100).playerX).toBe(base.playerX - 24);
    expect(movePlayer({ ...base, playerX: 30 }, -1, 100).playerX).toBe(24);
    expect(movePlayer({ ...base, playerX: INV_W - 30 }, 1, 100).playerX).toBe(INV_W - 24);
  });
});

describe("invaders 渲染冒烟", () => {
  it("挂载 canvas、按键与卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "ArrowLeft" || key === "a") return "left";
        if (key === "ArrowRight" || key === "d") return "right";
        if (key === "Space") return "action";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(InvadersGame, {
        best: 20,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="invaders"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: "ArrowLeft" });
        fireEvent.keyDown(stage, { key: "Space" });
        fireEvent.keyUp(stage, { key: "ArrowLeft" });
        fireEvent.keyDown(stage, { key: "r" });
      }
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
