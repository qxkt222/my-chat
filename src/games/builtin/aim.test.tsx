// @vitest-environment jsdom
// games/builtin/aim.test.tsx — 瞄准训练纯逻辑 + 初始渲染冒烟（不依赖真实计时）
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import AimGame, {
  AIM_DURATION_MS,
  AIM_HEIGHT,
  AIM_RADIUS,
  AIM_WIDTH,
  aimRemainingSeconds,
  isAimHit,
  randomTarget,
} from "./aim";

afterEach(() => cleanup());

describe("aim 纯逻辑", () => {
  it("isAimHit：半径内命中，半径外与边界外不命中", () => {
    const target = { x: 200, y: 150 };
    expect(isAimHit({ x: 200, y: 150 }, target)).toBe(true);
    expect(isAimHit({ x: 200 + AIM_RADIUS, y: 150 }, target)).toBe(true);
    expect(isAimHit({ x: 200 + AIM_RADIUS + 1, y: 150 }, target)).toBe(false);
    expect(isAimHit({ x: 100, y: 100 }, target)).toBe(false);
  });

  it("randomTarget：留出半径边距且在区域内；尽量避开上一个靶点", () => {
    expect(randomTarget(() => 0)).toEqual({ x: AIM_RADIUS, y: AIM_RADIUS });
    expect(randomTarget(() => 0.999999)).toEqual({
      x: AIM_WIDTH - AIM_RADIUS,
      y: AIM_HEIGHT - AIM_RADIUS,
    });
    const prev = { x: 280, y: 180 };
    const values = [0.5, 0.5, 0.1, 0.2];
    let i = 0;
    const rng = (): number => values[i++] ?? 0;
    const next = randomTarget(rng, prev);
    expect(next).toEqual({ x: 76, y: 87 });
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(80 * 80);
  });

  it("aimRemainingSeconds：向上取整，下限 0", () => {
    expect(aimRemainingSeconds(AIM_DURATION_MS)).toBe(30);
    expect(aimRemainingSeconds(29_001)).toBe(30);
    expect(aimRemainingSeconds(28_000)).toBe(28);
    expect(aimRemainingSeconds(0)).toBe(0);
    expect(aimRemainingSeconds(-10)).toBe(0);
  });
});

describe("aim 渲染", () => {
  it("初始渲染：idle 显示开始按钮与 30s；开始后出现靶点，点中 +1；unmount 不报错", () => {
    const { container, unmount } = renderGame(AimGame);
    expect(container.querySelector('[data-game="aim"]')).toBeTruthy();
    expect(screen.getByTestId("aim-time").textContent).toContain("30s");
    expect(screen.getByTestId("aim-start")).toBeTruthy();

    fireEvent.click(screen.getByTestId("aim-start"));
    const target = screen.getByTestId("aim-target");
    fireEvent.click(target);
    expect(screen.getByTestId("aim-hits").textContent).toContain("1");
    unmount();
  });
});
