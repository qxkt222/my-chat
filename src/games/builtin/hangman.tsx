// games/builtin/hangman.tsx — 猜单词（契约 docs/games-contract.md §9，order 300）
//
// DOM 内置英文词表（20 词，3–8 字母）+ 中文提示；屏幕字母按钮或键盘 a-z 猜字母。
// 猜中显示所有位置；猜错 6 次结束；猜全即胜。
// 分数 = 胜 max(100, 600 - wrong*100)，负 0。纯逻辑 pickWord / maskWord / guessLetter /
// isWon / scoreHangman 导出供单测。

import { useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "hangman",
  titleKey: "games.hangman.title",
  descKey: "games.hangman.desc",
  category: "word",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 300,
  width: 0,
  height: 0,
};

export type Rng = () => number;

export interface HangmanWord {
  word: string;
  hint: string;
}

export interface HangmanState extends HangmanWord {
  guessed: string[];
  wrong: number;
  won: boolean;
  lost: boolean;
}

export const HANGMAN_MAX_WRONG = 6;
export const HANGMAN_ALPHABET = "abcdefghijklmnopqrstuvwxyz";

export const HANGMAN_WORDS: readonly HangmanWord[] = [
  { word: "APPLE", hint: "games.hangman.hint.apple" },
  { word: "TIGER", hint: "games.hangman.hint.tiger" },
  { word: "RIVER", hint: "games.hangman.hint.river" },
  { word: "PIANO", hint: "games.hangman.hint.piano" },
  { word: "BREAD", hint: "games.hangman.hint.bread" },
  { word: "CLOUD", hint: "games.hangman.hint.cloud" },
  { word: "TRAIN", hint: "games.hangman.hint.train" },
  { word: "SUGAR", hint: "games.hangman.hint.sugar" },
  { word: "ORANGE", hint: "games.hangman.hint.orange" },
  { word: "CASTLE", hint: "games.hangman.hint.castle" },
  { word: "GARDEN", hint: "games.hangman.hint.garden" },
  { word: "ROCKET", hint: "games.hangman.hint.rocket" },
  { word: "WINTER", hint: "games.hangman.hint.winter" },
  { word: "MONKEY", hint: "games.hangman.hint.monkey" },
  { word: "FOREST", hint: "games.hangman.hint.forest" },
  { word: "BRIDGE", hint: "games.hangman.hint.bridge" },
  { word: "WINDOW", hint: "games.hangman.hint.window" },
  { word: "PENCIL", hint: "games.hangman.hint.pencil" },
  { word: "SILVER", hint: "games.hangman.hint.silver" },
  { word: "FLOWER", hint: "games.hangman.hint.flower" },
];

export function pickWord(rng: Rng = Math.random): HangmanWord {
  const list = HANGMAN_WORDS;
  const index = Math.min(list.length - 1, Math.floor(rng() * list.length));
  return list[index] ?? { word: "APPLE", hint: "games.hangman.hint.apple" };
}

export function createHangmanState(rng: Rng = Math.random): HangmanState {
  return { ...pickWord(rng), guessed: [], wrong: 0, won: false, lost: false };
}

/** 已猜中的字母显示出来，未猜中的用下划线占位（空格分隔）。 */
export function maskWord(word: string, guessed: readonly string[]): string {
  return [...word.toUpperCase()]
    .map((ch) => (guessed.includes(ch.toLowerCase()) ? ch : "_"))
    .join(" ");
}

export function isWon(word: string, guessed: readonly string[]): boolean {
  return [...word.toLowerCase()].every((ch) => guessed.includes(ch));
}

export function wrongLetters(word: string, guessed: readonly string[]): string[] {
  const lower = word.toLowerCase();
  return guessed.filter((ch) => !lower.includes(ch));
}

/** 猜一个字母：忽略非法/已猜/已结束；猜错计数 +1，满 6 次判负。 */
export function guessLetter(state: HangmanState, letter: string): HangmanState {
  if (state.won || state.lost) return state;
  const ch = letter.toLowerCase();
  if (!/^[a-z]$/.test(ch) || state.guessed.includes(ch)) return state;
  const guessed = [...state.guessed, ch];
  const wrong = state.word.toLowerCase().includes(ch) ? state.wrong : state.wrong + 1;
  const lost = wrong >= HANGMAN_MAX_WRONG;
  const won = !lost && isWon(state.word, guessed);
  return { ...state, guessed, wrong, won, lost };
}

export function scoreHangman(won: boolean, wrong: number): number {
  if (!won) return 0;
  return Math.max(100, 600 - wrong * 100);
}

function resultKey(state: HangmanState): string {
  if (state.won) return "games.hangman.won";
  if (state.lost) return "games.hangman.answer";
  return "";
}

export default function HangmanGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<HangmanState>(() => createHangmanState(() => 0));
  const stateRef = useRef<HangmanState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const recordedRef = useRef(false);

  const handleGuess = (letter: string): void => {
    const cur = stateRef.current;
    if (cur.won || cur.lost) return;
    const next = guessLetter(cur, letter);
    if (next === cur) return;
    stateRef.current = next;
    setState(next);
    if ((next.won || next.lost) && !recordedRef.current) {
      recordedRef.current = true;
      const score = scoreHangman(next.won, next.wrong);
      setFinalScore(score);
      api.recordScore(score);
    }
  };

  const reset = (): void => {
    const fresh = createHangmanState();
    stateRef.current = fresh;
    recordedRef.current = false;
    setFinalScore(null);
    setState(fresh);
  };

  const onKey = (key: string): void => {
    const action = api.actionOf(key);
    if (action === "restart") {
      reset();
      return;
    }
    if (key.length === 1 && key >= "a" && key <= "z") handleGuess(key);
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  const over = state.won || state.lost;
  const wrongList = wrongLetters(state.word, state.guessed);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="hangman"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="hangman-wrong">
          {t("games.hangman.wrongCount", { wrong: state.wrong, max: HANGMAN_MAX_WRONG })}
        </span>
        <span data-testid="hangman-wrong-letters" className="tracking-widest text-[#f87171]">
          {wrongList.join(" ")}
        </span>
        <span data-testid="hangman-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div className="text-fs-12 text-ink-mute" data-testid="hangman-hint">
        {t("games.hangman.hintLabel", {
          hint: t(state.hint),
          count: state.word.length,
        })}
      </div>
      <div
        data-testid="hangman-word"
        className="font-mono text-2xl font-bold tracking-widest text-ink"
      >
        {maskWord(state.word, state.guessed)}
      </div>
      <div className="flex max-w-[460px] flex-wrap items-center justify-center gap-sp-1">
        {HANGMAN_ALPHABET.split("").map((ch) => {
          const used = state.guessed.includes(ch);
          const hit = used && state.word.toLowerCase().includes(ch);
          return (
            <button
              key={ch}
              type="button"
              data-testid={`hangman-letter-${ch}`}
              data-used={used ? "true" : "false"}
              onClick={() => handleGuess(ch)}
              disabled={used || over}
              className="h-9 w-9 rounded-[var(--radius-sm)] text-fs-13 font-semibold text-white disabled:cursor-default disabled:opacity-60"
              style={{ background: hit ? "#15803d" : used ? "#7f1d1d" : "#334155" }}
            >
              {ch.toUpperCase()}
            </button>
          );
        })}
      </div>
      <Button size="sm" variant="ghost" data-testid="hangman-reset" onClick={reset}>
        {t("games.restart")}
      </Button>
      {over && (
        <div
          data-testid="hangman-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/75 text-white"
        >
          <div className="text-fs-18 font-semibold">
            {state.lost ? t("games.hangman.answer", { word: state.word }) : t(resultKey(state))}
          </div>
          <div className="font-mono text-fs-15 tracking-widest">{state.word}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="hangman-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
