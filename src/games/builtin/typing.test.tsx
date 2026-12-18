// @vitest-environment jsdom
// games/builtin/typing.test.tsx — 打字练习纯逻辑 + 初始渲染冒烟（不依赖真实计时）
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import TypingGame, {
  TYPING_DURATION_MS,
  TYPING_WORDS,
  calcWpm,
  isWordCorrect,
  pickWord,
  remainingSeconds,
} from "./typing";

afterEach(() => cleanup());

describe("typing 纯逻辑", () => {
  it("词表非空且全为小写字母词；pickWord 尽量不重复上一个词", () => {
    expect(TYPING_WORDS.length).toBeGreaterThanOrEqual(15);
    for (const word of TYPING_WORDS) expect(word).toMatch(/^[a-z]+$/);
    expect(pickWord(null, () => 0)).toBe(TYPING_WORDS[0]);
    expect(pickWord("the", () => 0)).not.toBe("the");
    expect(pickWord("the", () => 0)).toBe(TYPING_WORDS[1]);
  });

  it("isWordCorrect：忽略首尾空白与大小写", () => {
    expect(isWordCorrect("apple", "apple")).toBe(true);
    expect(isWordCorrect("apple", "  APPLE ")).toBe(true);
    expect(isWordCorrect("apple", "appl")).toBe(false);
    expect(isWordCorrect("apple", "")).toBe(false);
    expect(isWordCorrect("", "")).toBe(false);
  });

  it("calcWpm：按每分钟完成词数估算；非法输入返回 0", () => {
    expect(calcWpm(10, 60_000)).toBe(10);
    expect(calcWpm(5, 30_000)).toBe(10);
    expect(calcWpm(12, 60_000)).toBe(12);
    expect(calcWpm(3, 0)).toBe(0);
    expect(calcWpm(0, 10_000)).toBe(0);
  });

  it("remainingSeconds：向上取整到秒，下限 0", () => {
    expect(remainingSeconds(TYPING_DURATION_MS)).toBe(60);
    expect(remainingSeconds(59_001)).toBe(60);
    expect(remainingSeconds(58_000)).toBe(58);
    expect(remainingSeconds(1)).toBe(1);
    expect(remainingSeconds(0)).toBe(0);
    expect(remainingSeconds(-50)).toBe(0);
  });
});

describe("typing 渲染", () => {
  it("初始渲染：显示目标词、倒计时 60s 与开始按钮；unmount 不报错", () => {
    const { container, unmount } = renderGame(TypingGame);
    expect(container.querySelector('[data-game="typing"]')).toBeTruthy();
    expect(screen.getByTestId("typing-start")).toBeTruthy();
    expect(screen.getByTestId("typing-time").textContent).toContain("60s");
    expect(screen.getByTestId("typing-count").textContent).toContain("0");
    expect(screen.getByTestId("typing-wpm").textContent).toContain("0");
    unmount();
  });
});
