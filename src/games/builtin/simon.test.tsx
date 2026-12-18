// @vitest-environment jsdom
// games/builtin/simon.test.tsx — 记忆序列纯逻辑 + 初始渲染冒烟（不依赖真实计时）
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import SimonGame, {
  SIMON_COLORS,
  extendSequence,
  randomColor,
  simonScore,
  stepInput,
} from "./simon";

afterEach(() => cleanup());

describe("simon 纯逻辑", () => {
  it("randomColor / extendSequence：rng 决定追加的颜色", () => {
    expect(SIMON_COLORS).toEqual(["green", "red", "yellow", "blue"]);
    expect(randomColor(() => 0)).toBe("green");
    expect(randomColor(() => 0.99)).toBe("blue");
    expect(extendSequence([], () => 0)).toEqual(["green"]);
    expect(extendSequence(["green", "red"], () => 0.99)).toEqual(["green", "red", "blue"]);
  });

  it("stepInput：按对继续、按完一轮 complete、按错 wrong", () => {
    const seq = ["green", "red"] as const;
    expect(stepInput(seq, 0, "green")).toEqual({ progress: 1, status: "ok" });
    expect(stepInput(seq, 1, "red")).toEqual({ progress: 2, status: "complete" });
    expect(stepInput(seq, 0, "blue")).toEqual({ progress: 0, status: "wrong" });
    expect(stepInput(seq, 1, "green")).toEqual({ progress: 1, status: "wrong" });
  });

  it("simonScore：(level - 1) * 10，下限 0", () => {
    expect(simonScore(1)).toBe(0);
    expect(simonScore(2)).toBe(10);
    expect(simonScore(5)).toBe(40);
    expect(simonScore(0)).toBe(0);
  });
});

describe("simon 渲染", () => {
  it("初始渲染：4 个色灯 + 开始按钮，phase=idle；unmount 不报错", () => {
    const { container, unmount } = renderGame(SimonGame);
    expect(container.querySelector('[data-game="simon"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid^="simon-pad-"]')).toHaveLength(4);
    expect(screen.getByTestId("simon-pad-green").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("simon-start")).toBeTruthy();
    expect(screen.getByTestId("simon-status").getAttribute("data-phase")).toBe("idle");
    unmount();
  });
});
