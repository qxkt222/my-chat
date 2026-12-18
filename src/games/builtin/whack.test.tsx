// @vitest-environment jsdom
// games/builtin/whack.test.tsx — 打地鼠：纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import WhackGame, {
  MOLE_INTERVAL_MS,
  MOLE_SHOW_MS,
  WHACK_DURATION_MS,
  WHACK_HOLES,
  createInitialState,
  hitMole,
  tickWhack,
  type WhackState,
} from "./whack";
import { renderGame } from "@/games/test-helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const rngZero = (): number => 0;

describe("whack 纯逻辑", () => {
  it("createInitialState：30 秒、零分、九洞全空、600ms 后首次出洞", () => {
    const s = createInitialState();
    expect(s.score).toBe(0);
    expect(s.timeLeftMs).toBe(WHACK_DURATION_MS);
    expect(s.spawnTimer).toBe(MOLE_INTERVAL_MS);
    expect(s.moles).toHaveLength(0);
    expect(s.over).toBe(false);
    expect(WHACK_HOLES).toBe(9);
  });

  it("tickWhack：每 600ms 冒出、停留 800ms 后缩回，可同时存在两只", () => {
    let s: WhackState = createInitialState();
    for (let i = 0; i < 5; i++) s = tickWhack(s, 100, rngZero);
    expect(s.moles).toHaveLength(0);
    s = tickWhack(s, 100, rngZero);
    expect(s.moles).toHaveLength(1);
    expect(s.moles[0]?.hole).toBe(0);
    expect(s.moles[0]?.ttl).toBe(MOLE_SHOW_MS);

    for (let i = 0; i < 6; i++) s = tickWhack(s, 100, rngZero);
    expect(s.moles.map((m) => m.hole)).toEqual([0, 1]);
    expect(s.moles[0]?.ttl).toBe(200);

    s = tickWhack(s, 100, rngZero);
    s = tickWhack(s, 100, rngZero);
    expect(s.moles.map((m) => m.hole)).toEqual([1]);
    expect(s.moles[0]?.ttl).toBe(600);
  });

  it("hitMole：打中有鼠的洞 +1 分并缩回，落空或重复点击不变", () => {
    const base: WhackState = {
      ...createInitialState(),
      moles: [{ hole: 4, ttl: 500 }],
    };
    const hit = hitMole(base, 4);
    expect(hit.score).toBe(1);
    expect(hit.moles).toHaveLength(0);
    expect(hitMole(hit, 4)).toBe(hit);
    expect(hitMole(base, 0)).toBe(base);
  });

  it("tickWhack：倒计时归零 → 结束并清空地鼠", () => {
    const ending: WhackState = {
      ...createInitialState(),
      timeLeftMs: 50,
      moles: [{ hole: 3, ttl: 500 }],
    };
    const after = tickWhack(ending, 100, rngZero);
    expect(after.over).toBe(true);
    expect(after.timeLeftMs).toBe(0);
    expect(after.moles).toHaveLength(0);
    expect(tickWhack(after, 100, rngZero)).toBe(after);
    expect(hitMole(after, 3)).toBe(after);
  });
});

describe("whack 渲染冒烟", () => {
  it("渲染 3×3 九个洞、点击与卸载不崩", () => {
    const { container, api, unmount } = renderGame(WhackGame, { best: 5 });
    expect(container.querySelector('[data-game="whack"]')).toBeTruthy();
    const holes = container.querySelectorAll('[data-testid^="whack-hole-"]');
    expect(holes).toHaveLength(9);
    const first = holes[0];
    if (first) fireEvent.click(first);
    expect(container.querySelector('[data-testid="whack-score"]')?.textContent).toContain("0");
    expect(api?.recordScore).not.toHaveBeenCalled();
    expect(() => unmount()).not.toThrow();
  });
});
