// @vitest-environment jsdom
// games/builtin/frogger.test.tsx — 青蛙过河：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import FroggerGame, {
  FROG_START_COL,
  FROG_START_ROW,
  createInitialState,
  hop,
  laneItemXs,
  stepFrogger,
  type FroggerState,
} from "./frogger";
import { installMockCanvas, renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("frogger 纯逻辑", () => {
  it("createInitialState：8 条车道、青蛙在起点草地", () => {
    const s = createInitialState();
    expect(s.frog).toEqual({ col: FROG_START_COL, row: FROG_START_ROW });
    expect(s.lanes).toHaveLength(8);
    expect(s.lanes.filter((l) => l.kind === "road")).toHaveLength(4);
    expect(s.lanes.filter((l) => l.kind === "river")).toHaveLength(4);
    expect(s.score).toBe(0);
    expect(s.over).toBe(false);
  });

  it("laneItemXs：车/浮木按周期均匀分布并随 offset 移动", () => {
    const s = createInitialState();
    const lane = s.lanes[0];
    expect(lane).toBeDefined();
    if (lane) {
      expect(laneItemXs(lane)).toEqual([-104, 153]);
      expect(laneItemXs({ ...lane, offset: 100 })).toEqual([-4, 253]);
    }
  });

  it("hop：在起点草地左右移动、夹在网格内、向下不动", () => {
    const s = createInitialState();
    const left = hop(s, "left");
    expect(left.frog).toEqual({ col: FROG_START_COL - 1, row: FROG_START_ROW });
    expect(left.over).toBe(false);

    let cur: FroggerState = s;
    for (let i = 0; i < 12; i++) cur = hop(cur, "left");
    expect(cur.frog.col).toBe(0);
    expect(cur.over).toBe(false);

    const down = hop(s, "down");
    expect(down.frog).toEqual(s.frog);
    const right = hop(s, "right");
    expect(right.frog.col).toBe(FROG_START_COL + 1);
  });

  it("hop：跳上车道被车撞结束，落在空隙安全", () => {
    const s = createInitialState();
    const hit = hop(s, "up");
    expect(hit.frog).toEqual({ col: 4, row: 9 });
    expect(hit.over).toBe(true);

    const away: FroggerState = { ...s, frog: { col: 6, row: 10 } };
    const safe = hop(away, "up");
    expect(safe.frog).toEqual({ col: 6, row: 9 });
    expect(safe.over).toBe(false);
  });

  it("stepFrogger：河道里浮木上是安全的，落水结束；车道按时移动", () => {
    const s = createInitialState();
    const moved = stepFrogger(s, 100);
    expect(moved.over).toBe(false);
    expect(moved.lanes[0]?.offset).toBeCloseTo(5, 5);
    expect(moved.lanes[1]?.offset).toBeCloseTo(90.5, 5);

    const onLog: FroggerState = { ...s, frog: { col: 4, row: 1 } };
    expect(stepFrogger(onLog, 16).over).toBe(false);

    const inWater: FroggerState = { ...s, frog: { col: 0, row: 1 } };
    expect(stepFrogger(inWater, 16).over).toBe(true);
  });

  it("hop：到达对岸 +1 分并回到起点重来", () => {
    const s = createInitialState();
    const nearGoal: FroggerState = { ...s, frog: { col: 4, row: 1 }, score: 2 };
    const scored = hop(nearGoal, "up");
    expect(scored.score).toBe(3);
    expect(scored.frog).toEqual({ col: FROG_START_COL, row: FROG_START_ROW });
    expect(scored.over).toBe(false);
  });
});

describe("frogger 渲染冒烟", () => {
  it("挂载 canvas、方向键与重开按键、卸载不崩", () => {
    const mock = installMockCanvas();
    try {
      const actionOf = (key: string): string | null => {
        if (key === "ArrowUp" || key === "w") return "up";
        if (key === "ArrowDown" || key === "s") return "down";
        if (key === "ArrowLeft" || key === "a") return "left";
        if (key === "ArrowRight" || key === "d") return "right";
        if (key === "r") return "restart";
        return null;
      };
      const { container, api, unmount } = renderGame(FroggerGame, {
        best: 12,
        api: { actionOf },
      });
      const stage = container.querySelector('[data-game="frogger"]');
      expect(stage).toBeTruthy();
      expect(container.querySelector("canvas")).toBeTruthy();
      if (stage) {
        fireEvent.keyDown(stage, { key: "ArrowLeft" });
        fireEvent.keyDown(stage, { key: "ArrowRight" });
        fireEvent.keyDown(stage, { key: "ArrowDown" });
        fireEvent.keyDown(stage, { key: "r" });
      }
      expect(api?.recordScore).not.toHaveBeenCalled();
      expect(() => unmount()).not.toThrow();
    } finally {
      mock.restore();
    }
  });
});
