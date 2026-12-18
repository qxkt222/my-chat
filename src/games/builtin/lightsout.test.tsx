// @vitest-environment jsdom
// games/builtin/lightsout.test.tsx — 关灯游戏逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  LIGHTS_CELLS,
  createLightsOutState,
  createRng,
  isAllOff,
  pressLight,
  scoreLightsOut,
  toggleCross,
} from "./lightsout";
import LightsOutGame from "./lightsout";
import { renderGame } from "@/games/test-helpers";

afterEach(() => cleanup());

function allOff(): boolean[] {
  return Array.from({ length: LIGHTS_CELLS }, () => false);
}

describe("lightsout 纯逻辑", () => {
  it("toggleCross：翻转自身与上下左右十字邻域，不修改原数组", () => {
    const base = allOff();
    const center = toggleCross(base, 12);
    expect(center.filter(Boolean).length).toBe(5);
    for (const i of [12, 7, 17, 11, 13]) expect(center[i]).toBe(true);
    expect(base.every((v) => !v)).toBe(true);
    // 角落只翻转 3 格
    const corner = toggleCross(base, 0);
    expect(corner.filter(Boolean).length).toBe(3);
    expect(corner[0]).toBe(true);
    expect(corner[1]).toBe(true);
    expect(corner[5]).toBe(true);
    expect(corner[6]).toBe(false);
  });

  it("pressLight：计步、可反按恢复、全灭即胜", () => {
    const start = { lights: allOff(), moves: 0, won: false };
    const lit = pressLight(start, 12);
    expect(lit.moves).toBe(1);
    expect(lit.won).toBe(false);
    const back = pressLight(lit, 12);
    expect(back.won).toBe(true);
    expect(isAllOff(back.lights)).toBe(true);
    expect(back.moves).toBe(2);
  });

  it("createLightsOutState：可复现、非全灭（即便点击相互抵消也兜底）", () => {
    const a = createLightsOutState(createRng(170));
    const b = createLightsOutState(createRng(170));
    expect(a.lights).toEqual(b.lights);
    expect(a.lights.length).toBe(LIGHTS_CELLS);
    expect(isAllOff(a.lights)).toBe(false);
    expect(a.moves).toBe(0);
    let n = 0;
    const fallback = createLightsOutState(() => 0.01 * (n++ % 2), 4);
    expect(fallback.lights.length).toBe(LIGHTS_CELLS);
    expect(isAllOff(fallback.lights)).toBe(false);
  });

  it("scoreLightsOut：随步数递减且不为负", () => {
    expect(scoreLightsOut(0)).toBe(1000);
    expect(scoreLightsOut(10)).toBe(800);
    expect(scoreLightsOut(100)).toBe(0);
  });
});

describe("lightsout 组件", () => {
  it("渲染冒烟：5×5=25 个灯按钮，卸载不报错", () => {
    const { container, unmount } = renderGame(LightsOutGame, { best: 600 });
    expect(container.querySelector('[data-game="lightsout"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="lightsout-cell-"]').length).toBe(25);
    expect(() => unmount()).not.toThrow();
  });

  it("点击一格：步数 +1，十字邻域的灯状态全部翻转", () => {
    const initial = createLightsOutState(createRng(170));
    const r = renderGame(LightsOutGame, { best: 0 });
    fireEvent.click(r.getByTestId("lightsout-cell-12"));
    expect(r.getByTestId("lightsout-moves").textContent).toContain("1");
    const expected = toggleCross(initial.lights, 12);
    expect(r.getByTestId("lightsout-cell-12").getAttribute("data-on")).toBe(
      expected[12] ? "true" : "false"
    );
    expect(r.getByTestId("lightsout-cell-7").getAttribute("data-on")).toBe(
      expected[7] ? "true" : "false"
    );
    expect(r.getByTestId("lightsout-cell-0").getAttribute("data-on")).toBe(
      expected[0] ? "true" : "false"
    );
  });
});
