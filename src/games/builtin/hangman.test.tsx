// @vitest-environment jsdom
// games/builtin/hangman.test.tsx — 猜单词纯逻辑 + 渲染冒烟
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderGame } from "@/games/test-helpers";
import HangmanGame, {
  HANGMAN_MAX_WRONG,
  HANGMAN_WORDS,
  createHangmanState,
  guessLetter,
  isWon,
  maskWord,
  pickWord,
  scoreHangman,
  wrongLetters,
} from "./hangman";

afterEach(() => cleanup());

describe("hangman 纯逻辑", () => {
  it("词表 ≥15 词，全部 3–8 字母且不重复，带 i18n 提示 key", () => {
    expect(HANGMAN_WORDS.length).toBeGreaterThanOrEqual(15);
    const words = HANGMAN_WORDS.map((w) => w.word);
    expect(new Set(words).size).toBe(words.length);
    for (const item of HANGMAN_WORDS) {
      expect(item.word).toMatch(/^[A-Z]{3,8}$/);
      expect(item.hint).toMatch(/^games\.hangman\.hint\.[a-z]+$/);
    }
    expect(pickWord(() => 0)).toEqual(HANGMAN_WORDS[0]);
  });

  it("maskWord / isWon / wrongLetters", () => {
    expect(maskWord("APPLE", [])).toBe("_ _ _ _ _");
    expect(maskWord("APPLE", ["a", "p"])).toBe("A P P _ _");
    expect(maskWord("APPLE", ["a", "p", "l", "e"])).toBe("A P P L E");
    expect(isWon("APPLE", ["a", "p", "l", "e"])).toBe(true);
    expect(isWon("APPLE", ["a", "p"])).toBe(false);
    expect(wrongLetters("APPLE", ["a", "z", "x"])).toEqual(["z", "x"]);
  });

  it("guessLetter：正确猜中显示位置；重复/非法输入忽略；6 次错误判负", () => {
    let state = createHangmanState(() => 0);
    expect(state.word).toBe("APPLE");
    state = guessLetter(state, "a");
    expect(state.wrong).toBe(0);
    expect(state.guessed).toEqual(["a"]);
    expect(guessLetter(state, "a")).toBe(state);
    expect(guessLetter(state, "1")).toBe(state);

    state = guessLetter(state, "z");
    expect(state.wrong).toBe(1);
    expect(state.won).toBe(false);

    let wrongState = createHangmanState(() => 0);
    for (const ch of "zyxwvu".slice(0, HANGMAN_MAX_WRONG)) wrongState = guessLetter(wrongState, ch);
    expect(wrongState.wrong).toBe(HANGMAN_MAX_WRONG);
    expect(wrongState.lost).toBe(true);
    expect(guessLetter(wrongState, "a")).toBe(wrongState);

    let winState = createHangmanState(() => 0);
    for (const ch of "pal e".replace(" ", "")) winState = guessLetter(winState, ch);
    expect(winState.won).toBe(true);
    expect(winState.lost).toBe(false);
  });

  it("scoreHangman：胜 max(100, 600 - wrong*100)，负 0", () => {
    expect(scoreHangman(true, 0)).toBe(600);
    expect(scoreHangman(true, 2)).toBe(400);
    expect(scoreHangman(true, 5)).toBe(100);
    expect(scoreHangman(true, 8)).toBe(100);
    expect(scoreHangman(false, 2)).toBe(0);
  });
});

describe("hangman 渲染", () => {
  it("挂载 26 个字母按钮与下划线单词；按键猜字母更新显示", () => {
    const { container, unmount } = renderGame(HangmanGame);
    expect(container.querySelector('[data-game="hangman"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid^="hangman-letter-"]')).toHaveLength(26);
    expect(screen.getByTestId("hangman-word").textContent).toBe("_ _ _ _ _");

    fireEvent.keyDown(container.querySelector('[data-game="hangman"]') ?? document.body, {
      key: "a",
    });
    expect(screen.getByTestId("hangman-word").textContent).toBe("A _ _ _ _");

    fireEvent.click(screen.getByTestId("hangman-letter-z"));
    expect(screen.getByTestId("hangman-wrong").textContent).toContain("1/6");
    unmount();
  });
});
