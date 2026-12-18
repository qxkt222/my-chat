// @vitest-environment jsdom
// games/builtin/flappy.test.tsx — 飞翔小鸟：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import FlappyGame, {
  BIRD_R,
  FLAP_VY,
  GROUND_Y,
  PIPE_SPEED,
  createInitialState,
  flap,
  randomGap,
  stepFlappy,
  type FlappyState,
} from "./flappy";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rngHalf = (): number => 0.5;

function startedState(overrides: Partial<FlappyState> = {}): FlappyState {
  return { ...createInitialState(1), started: true, ...overrides };
}

describe("flappy 纯逻辑", () => {
  it("createInitialState：小鸟悬停、未开始、一根待通过的管道", () => {
    const s = createInitialState(1);
    expect(s.birdY).toBe(200);
    expect(s.birdVy).toBe(0);
    expect(s.score).toBe(0);
    expect(s.started).toBe(false);
    expect(s.over).toBe(false);
    expect(s.pipes).toHaveLength(1);
    const gap = s.pipes[0]?.gapY ?? -1;
    expect(gap).toBeGreaterThanOrEqual(50);
    expect(gap).toBeLessThanOrEqual(GROUND_Y - 130 - 50);
    expect(randomGap(() => 0.5)).toBe(155);
  });

  it("flap：首次拍翅才开始并给向上冲量；未开始前 step 不推进", () => {
    const s0 = createInitialState(1);
    expect(stepFlappy(s0, 100)).toBe(s0);
    const flying = flap(s0);
    expect(flying.started).toBe(true);
    expect(flying.birdVy).toBe(FLAP_VY);
    expect(flying.over).toBe(false);
  });

  it("stepFlappy：重力下坠、管道左移", () => {
    const s0 = startedState({
      birdVy: 0,
      pipes: [{ x: 300, gapY: 100, passed: false }],
    });
    const after = stepFlappy(s0, 100, rngHalf);
    expect(after.birdVy).toBeCloseTo(130, 5);
    expect(after.birdY).toBeCloseTo(213, 5);
    expect(after.pipes[0]?.x).toBeCloseTo(300 - PIPE_SPEED * 0.1, 5);
    expect(after.pipes).toHaveLength(1);
  });

  it("stepFlappy：撞管道结束，穿过间隙安全", () => {
    const pipe = { x: 80, gapY: 50, passed: false };
    const crash = stepFlappy(
      startedState({ birdY: 300, birdVy: 0, pipes: [{ ...pipe }] }),
      16,
      rngHalf
    );
    expect(crash.over).toBe(true);

    const safe = stepFlappy(
      startedState({ birdY: 100, birdVy: 0, pipes: [{ ...pipe }] }),
      16,
      rngHalf
    );
    expect(safe.over).toBe(false);
  });

  it("stepFlappy：通过管道 +1 分并生成下一根管道", () => {
    const s0 = startedState({
      birdY: 100,
      birdVy: 0,
      pipes: [{ x: 25, gapY: 50, passed: false }],
    });
    const after = stepFlappy(s0, 16, rngHalf);
    expect(after.score).toBe(1);
    expect(after.pipes[0]?.passed).toBe(true);
    expect(after.pipes).toHaveLength(2);
    expect(after.over).toBe(false);
    // 再过一帧不会重复计分
    const again = stepFlappy(after, 16, rngHalf);
    expect(again.score).toBe(1);
  });

  it("stepFlappy：落地结束；顶到天花板只夹住不结束", () => {
    const ground = stepFlappy(
      startedState({
        birdY: GROUND_Y - 10,
        birdVy: 200,
        pipes: [{ x: 300, gapY: 100, passed: false }],
      }),
      100,
      rngHalf
    );
    expect(ground.over).toBe(true);
    expect(ground.birdY + BIRD_R).toBeGreaterThanOrEqual(GROUND_Y);

    const ceiling = stepFlappy(
      startedState({ birdY: 5, birdVy: -300, pipes: [{ x: 300, gapY: 100, passed: false }] }),
      16,
      rngHalf
    );
    expect(ceiling.birdY).toBe(BIRD_R);
    expect(ceiling.birdVy).toBe(0);
    expect(ceiling.over).toBe(false);
  });
});

describe("flappy 渲染冒烟", () => {
  it("挂载 canvas、拍翅与重开按键、卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "Space" || key === "ArrowUp" || key === "w") return "action";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(FlappyGame, {
        best: 5,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="flappy"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: " " });
        fireEvent.keyDown(stage, { key: " " });
        fireEvent.keyDown(stage, { key: "r" });
      }
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
