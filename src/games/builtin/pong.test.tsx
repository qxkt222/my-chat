// @vitest-environment jsdom
// games/builtin/pong.test.tsx — 乒乓：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import PongGame, {
  BALL_SPEED,
  PONG_H,
  PONG_W,
  createInitialState,
  movePlayer,
  setPlayerCenter,
  stepPong,
  type PongState,
} from "./pong";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rngHalf = (): number => 0.5;

describe("pong 纯逻辑", () => {
  it("createInitialState：双方居中、球发向玩家", () => {
    const s = createInitialState();
    expect(s.playerScore).toBe(0);
    expect(s.aiScore).toBe(0);
    expect(s.over).toBe(false);
    expect(s.winner).toBeNull();
    expect(s.ball.x).toBe(PONG_W / 2);
    expect(s.ball.y).toBe(PONG_H / 2);
    expect(s.ball.vx).toBe(-BALL_SPEED);
    expect(s.playerY).toBe((PONG_H - 64) / 2);
  });

  it("stepPong：球碰上下壁反弹", () => {
    const base = createInitialState();
    const top: PongState = { ...base, ball: { x: 240, y: 4, vx: 0, vy: -200 } };
    const afterTop = stepPong(top, 50, rngHalf);
    expect(afterTop.ball.y).toBe(6);
    expect(afterTop.ball.vy).toBe(200);

    const bottom: PongState = { ...base, ball: { x: 240, y: PONG_H - 4, vx: 0, vy: 200 } };
    const afterBottom = stepPong(bottom, 50, rngHalf);
    expect(afterBottom.ball.y).toBe(PONG_H - 6);
    expect(afterBottom.ball.vy).toBe(-200);
  });

  it("stepPong：左右出界对方得分，球回到中心重新发球", () => {
    const base = createInitialState();
    const right: PongState = { ...base, ball: { x: PONG_W - 6, y: 100, vx: 300, vy: 0 } };
    const scored = stepPong(right, 50, rngHalf);
    expect(scored.playerScore).toBe(1);
    expect(scored.aiScore).toBe(0);
    expect(scored.ball.x).toBe(PONG_W / 2);
    expect(scored.ball.y).toBe(PONG_H / 2);
    expect(scored.ball.vx).toBe(BALL_SPEED);
    expect(scored.over).toBe(false);

    const left: PongState = { ...base, ball: { x: 8, y: 100, vx: -300, vy: 0 } };
    const scoredAi = stepPong(left, 50, rngHalf);
    expect(scoredAi.aiScore).toBe(1);
    expect(scoredAi.playerScore).toBe(0);
    expect(scoredAi.ball.x).toBe(PONG_W / 2);
    expect(scoredAi.ball.vx).toBe(-BALL_SPEED);
  });

  it("stepPong：先到 7 分结束并记录胜者", () => {
    const base = createInitialState();
    const matchPoint: PongState = {
      ...base,
      playerScore: 6,
      aiScore: 5,
      ball: { x: PONG_W - 4, y: 100, vx: 320, vy: 0 },
    };
    const done = stepPong(matchPoint, 50, rngHalf);
    expect(done.playerScore).toBe(7);
    expect(done.over).toBe(true);
    expect(done.winner).toBe("player");

    const aiMatch: PongState = {
      ...base,
      playerScore: 2,
      aiScore: 6,
      ball: { x: 6, y: 100, vx: -320, vy: 0 },
    };
    const aiWon = stepPong(aiMatch, 50, rngHalf);
    expect(aiWon.aiScore).toBe(7);
    expect(aiWon.over).toBe(true);
    expect(aiWon.winner).toBe("ai");
  });

  it("stepPong：右 AI 跟随球但每帧位移受限速约束", () => {
    const base = createInitialState();
    const chasing: PongState = {
      ...base,
      aiY: 200,
      ball: { x: 300, y: 20, vx: 200, vy: 0 },
    };
    const after = stepPong(chasing, 100, rngHalf);
    expect(after.aiY).toBe(178);
    expect(after.aiY).toBeLessThan(200);

    const idle: PongState = {
      ...base,
      aiY: 0,
      ball: { x: 300, y: 20, vx: -200, vy: 0 },
    };
    const recentered = stepPong(idle, 100, rngHalf);
    expect(recentered.aiY).toBe(22);
  });

  it("stepPong：球击中玩家挡板后反向飞回", () => {
    const base = createInitialState();
    const hit: PongState = {
      ...base,
      playerY: 128,
      ball: { x: 30, y: 160, vx: -200, vy: 0 },
    };
    const after = stepPong(hit, 50, rngHalf);
    expect(after.ball.vx).toBeGreaterThan(0);
    expect(after.ball.x).toBe(32);
    expect(after.playerScore).toBe(0);
  });

  it("movePlayer / setPlayerCenter：挡板移动并夹在画布内", () => {
    const base = createInitialState();
    expect(movePlayer(base, -1, 100).playerY).toBe(base.playerY - 30);
    const low: PongState = { ...base, playerY: PONG_H - 70 };
    expect(movePlayer(low, 1, 100).playerY).toBe(PONG_H - 64);
    expect(setPlayerCenter(base, 10).playerY).toBe(0);
    expect(setPlayerCenter(base, 200).playerY).toBe(168);
  });
});

describe("pong 渲染冒烟", () => {
  it("挂载 canvas、按键与卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "ArrowUp" || key === "w") return "up";
        if (key === "ArrowDown" || key === "s") return "down";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(PongGame, {
        best: 4,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="pong"]');
      const canvas = container.querySelector("canvas");
      expect(stage).toBeTruthy();
      expect(canvas).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: "ArrowUp" });
        fireEvent.keyDown(stage, { key: "s" });
        fireEvent.keyUp(stage, { key: "ArrowUp" });
        fireEvent.keyUp(stage, { key: "s" });
        fireEvent.keyDown(stage, { key: "r" });
      }
      if (canvas) fireEvent.mouseMove(canvas, { clientY: 100 });
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
