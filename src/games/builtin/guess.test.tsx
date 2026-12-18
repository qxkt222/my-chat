// @vitest-environment jsdom
// games/builtin/guess.test.tsx — 猜数字逻辑与渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import {
  GUESS_MAX,
  GUESS_MIN,
  createGuessState,
  createRng,
  createTarget,
  hintFor,
  scoreGuess,
  submitGuess,
} from "./guess";
import GuessGame from "./guess";
import { renderGame } from "@/games/test-helpers";

afterEach(() => cleanup());

describe("guess 纯逻辑", () => {
  it("createTarget：落在 1..100（含边界）且可复现", () => {
    expect(createTarget(() => 0)).toBe(GUESS_MIN);
    expect(createTarget(() => 0.999999)).toBe(GUESS_MAX);
    expect(createTarget(() => 0.5)).toBe(51);
    expect(createTarget(createRng(240))).toBe(createTarget(createRng(240)));
    const t = createTarget(createRng(7));
    expect(t).toBeGreaterThanOrEqual(GUESS_MIN);
    expect(t).toBeLessThanOrEqual(GUESS_MAX);
  });

  it("hintFor：太大 high / 太小 low / 猜中 correct", () => {
    expect(hintFor(50, 60)).toBe("high");
    expect(hintFor(50, 40)).toBe("low");
    expect(hintFor(50, 50)).toBe("correct");
  });

  it("submitGuess：记录历史、计次、猜中即胜；非法输入忽略", () => {
    let s = createGuessState(() => 0.5); // target = 51
    expect(s.target).toBe(51);
    expect(submitGuess(s, 0)).toBe(s);
    expect(submitGuess(s, 101)).toBe(s);
    expect(submitGuess(s, 50.5)).toBe(s);
    s = submitGuess(s, 50);
    expect(s.tries).toBe(1);
    expect(s.won).toBe(false);
    expect(s.history).toEqual([{ value: 50, hint: "low" }]);
    s = submitGuess(s, 80);
    expect(s.history[1]).toEqual({ value: 80, hint: "high" });
    s = submitGuess(s, 51);
    expect(s.won).toBe(true);
    expect(s.tries).toBe(3);
    expect(submitGuess(s, 10)).toBe(s);
  });

  it("scoreGuess：首次猜中 1000，每次递减 100，不为负", () => {
    expect(scoreGuess(1)).toBe(1000);
    expect(scoreGuess(2)).toBe(900);
    expect(scoreGuess(5)).toBe(600);
    expect(scoreGuess(11)).toBe(0);
    expect(scoreGuess(30)).toBe(0);
  });
});

describe("guess 组件", () => {
  it("渲染冒烟：输入框与提交按钮，卸载不报错", () => {
    const { container, getByTestId, unmount } = renderGame(GuessGame, { best: 500 });
    expect(container.querySelector('[data-game="guess"]')).not.toBeNull();
    expect(getByTestId("guess-input")).toBeTruthy();
    expect(getByTestId("guess-submit")).toBeTruthy();
    expect(() => unmount()).not.toThrow();
  });

  it("二分猜中：输入+提交，提示大小并在猜中后记分", () => {
    const target = createGuessState(createRng(240)).target;
    const r = renderGame(GuessGame, { best: 0 });
    const input = r.getByTestId("guess-input");
    const submit = r.getByTestId("guess-submit");
    let lo = GUESS_MIN;
    let hi = GUESS_MAX;
    let tries = 0;
    let lastHint = "";
    while (lo <= hi && tries < 10) {
      const mid = Math.floor((lo + hi) / 2);
      fireEvent.change(input, { target: { value: String(mid) } });
      fireEvent.click(submit);
      tries++;
      const item = r.getByTestId(`guess-history-${tries - 1}`);
      lastHint = item.getAttribute("data-hint") ?? "";
      if (lastHint === "correct") break;
      if (lastHint === "high") hi = mid - 1;
      else lo = mid + 1;
    }
    expect(lastHint).toBe("correct");
    expect(tries).toBeLessThanOrEqual(7);
    expect(r.api?.recordScore).toHaveBeenCalledTimes(1);
    expect(r.api?.recordScore).toHaveBeenCalledWith(scoreGuess(tries));
    expect(r.getByTestId("guess-over").textContent).toContain(String(target));
    // 猜中后重开清空历史
    fireEvent.click(r.getByTestId("guess-restart"));
    expect(r.queryByTestId("guess-history-0")).toBeNull();
  });
});
