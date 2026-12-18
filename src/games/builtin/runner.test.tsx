// @vitest-environment jsdom
// games/builtin/runner.test.tsx — 跑酷：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import RunnerGame, {
  GROUND_Y,
  JUMP_VY,
  LOW_H,
  RUN_W,
  createInitialState,
  jump,
  runnerSpeed,
  setDuck,
  stepRunner,
  type RunnerState,
} from "./runner";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rngZero = (): number => 0;

describe("runner 纯逻辑", () => {
  it("createInitialState：站在地面、无障碍、零分", () => {
    const s = createInitialState();
    expect(s.y).toBe(GROUND_Y);
    expect(s.vy).toBe(0);
    expect(s.ducking).toBe(false);
    expect(s.obstacles).toHaveLength(0);
    expect(s.score).toBe(0);
    expect(s.over).toBe(false);
  });

  it("jump：地面可跳、空中不可二段跳；起跳取消下蹲", () => {
    const base = createInitialState();
    const air = jump({ ...base, ducking: true });
    expect(air.vy).toBe(JUMP_VY);
    expect(air.ducking).toBe(false);

    const rising: RunnerState = { ...base, y: 150, vy: -100 };
    expect(jump(rising)).toBe(rising);
  });

  it("stepRunner：跳跃上升、自动前进按距离计分，速度随距离加快", () => {
    const base = createInitialState();
    const after = stepRunner(jump(base), 100, rngZero);
    expect(after.vy).toBeCloseTo(-370, 5);
    expect(after.y).toBeCloseTo(163, 5);
    expect(after.distance).toBeCloseTo(22, 5);
    expect(after.score).toBe(2);
    expect(after.over).toBe(false);

    expect(runnerSpeed(0)).toBe(220);
    expect(runnerSpeed(4000)).toBe(320);
    expect(runnerSpeed(100000)).toBe(400);
  });

  it("stepRunner：低空障碍蹲下可躲、站立会撞；地面障碍蹲下仍会撞", () => {
    const base = createInitialState();
    const high = { x: 70, y: 130, w: 40, h: 30, kind: "high" as const };
    const stand: RunnerState = { ...base, obstacles: [high] };
    expect(stepRunner(stand, 1, rngZero).over).toBe(true);
    const duck: RunnerState = { ...base, ducking: true, obstacles: [high] };
    expect(stepRunner(duck, 1, rngZero).over).toBe(false);

    const low = { x: 70, y: GROUND_Y - LOW_H, w: 24, h: LOW_H, kind: "low" as const };
    const duckLow: RunnerState = { ...base, ducking: true, obstacles: [low] };
    expect(stepRunner(duckLow, 1, rngZero).over).toBe(true);
    const airborne: RunnerState = { ...base, y: 120, vy: 0, obstacles: [low] };
    expect(stepRunner(airborne, 1, rngZero).over).toBe(false);
  });

  it("stepRunner：定时生成障碍（地面/低空交替由随机数决定）", () => {
    const base = createInitialState();
    const due: RunnerState = { ...base, spawnTimer: 10 };
    const after = stepRunner(due, 16, rngZero);
    expect(after.obstacles).toHaveLength(1);
    expect(after.obstacles[0]?.kind).toBe("low");
    expect(after.obstacles[0]?.x).toBe(RUN_W + 10);
    expect(after.obstacles[0]?.y).toBe(GROUND_Y - LOW_H);
    expect(after.spawnTimer).toBeGreaterThan(0);

    const highAfter = stepRunner(due, 16, () => 0.9);
    expect(highAfter.obstacles[0]?.kind).toBe("high");
  });

  it("setDuck：切换下蹲状态，重复设置返回原状态", () => {
    const base = createInitialState();
    const ducking = setDuck(base, true);
    expect(ducking.ducking).toBe(true);
    expect(setDuck(ducking, true)).toBe(ducking);
    expect(setDuck(ducking, false).ducking).toBe(false);
  });
});

describe("runner 渲染冒烟", () => {
  it("挂载 canvas、跳跃/下蹲/重开按键与卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "Space" || key === "ArrowUp" || key === "w") return "action";
        if (key === "ArrowDown" || key === "s") return "secondary";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(RunnerGame, {
        best: 60,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="runner"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: " " });
        fireEvent.keyDown(stage, { key: "ArrowDown" });
        fireEvent.keyUp(stage, { key: "ArrowDown" });
        fireEvent.keyDown(stage, { key: "r" });
      }
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
