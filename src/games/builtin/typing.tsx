// games/builtin/typing.tsx — 打字练习（契约 docs/games-contract.md §9，order 320）
//
// DOM 逐词输入：显示目标词，输入正确后回车/空格确认 → 下一个词 +1；60 秒结束。
// 分数 = 完成词数；同时显示 WPM 估算。纯逻辑 pickWord / isWordCorrect / calcWpm /
// remainingSeconds 导出供单测（测试不依赖真实计时）。

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "typing",
  titleKey: "games.typing.title",
  descKey: "games.typing.desc",
  category: "word",
  controls: {},
  hasScore: true,
  hasSave: false,
  order: 320,
  width: 0,
  height: 0,
};

export const TYPING_DURATION_MS = 60_000;
export type Rng = () => number;
export type TypingPhase = "idle" | "running" | "over";

export const TYPING_WORDS: readonly string[] = [
  "the",
  "quick",
  "brown",
  "fox",
  "jumps",
  "over",
  "lazy",
  "dog",
  "code",
  "react",
  "game",
  "type",
  "speed",
  "light",
  "stone",
  "river",
  "music",
  "dream",
  "apple",
  "ocean",
  "tiger",
  "cloud",
  "pencil",
  "garden",
  "rocket",
  "winter",
  "forest",
  "bridge",
  "window",
  "silver",
];

/** 随机挑一个词，尽量不与上一个词相同。 */
export function pickWord(prev: string | null = null, rng: Rng = Math.random): string {
  if (TYPING_WORDS.length === 0) return "";
  const index = Math.min(TYPING_WORDS.length - 1, Math.floor(rng() * TYPING_WORDS.length));
  let word = TYPING_WORDS[index] ?? "the";
  if (word === prev) {
    const idx = TYPING_WORDS.indexOf(word);
    word = TYPING_WORDS[(idx + 1) % TYPING_WORDS.length] ?? word;
  }
  return word;
}

/** 输入是否与目标词一致（忽略首尾空白与大小写）。 */
export function isWordCorrect(target: string, input: string): boolean {
  return target.length > 0 && input.trim().toLowerCase() === target.toLowerCase();
}

/** WPM 估算：完成词数 / 分钟。 */
export function calcWpm(words: number, elapsedMs: number): number {
  if (elapsedMs <= 0 || words <= 0) return 0;
  return Math.round((words * 60000) / elapsedMs);
}

export function remainingSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}

export default function TypingGame({ api, best }: GameProps) {
  const t = useT();
  const [phase, setPhase] = useState<TypingPhase>("idle");
  const [target, setTarget] = useState<string>(() => pickWord(null, () => 0));
  const [input, setInput] = useState("");
  const [completed, setCompleted] = useState(0);
  const [remainingMs, setRemainingMs] = useState(TYPING_DURATION_MS);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const [finalWpm, setFinalWpm] = useState(0);

  const startRef = useRef<number | null>(null);
  const completedRef = useRef(0);
  const recordedRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    },
    []
  );

  const finish = (): void => {
    clearTimer();
    const start = startRef.current;
    const elapsed =
      start === null ? TYPING_DURATION_MS : Math.min(TYPING_DURATION_MS, Date.now() - start);
    const words = completedRef.current;
    const wpm = calcWpm(words, elapsed);
    startRef.current = null;
    setElapsedMs(elapsed);
    setRemainingMs(0);
    setFinalScore(words);
    setFinalWpm(wpm);
    setPhase("over");
    if (!recordedRef.current) {
      recordedRef.current = true;
      api.recordScore(words);
    }
  };

  const start = (): void => {
    clearTimer();
    recordedRef.current = false;
    completedRef.current = 0;
    startRef.current = Date.now();
    setTarget(pickWord(null, Math.random));
    setInput("");
    setCompleted(0);
    setElapsedMs(0);
    setRemainingMs(TYPING_DURATION_MS);
    setFinalScore(null);
    setFinalWpm(0);
    setPhase("running");
    timerRef.current = window.setInterval(() => {
      const begin = startRef.current;
      if (begin === null) return;
      const elapsed = Date.now() - begin;
      setElapsedMs(Math.min(TYPING_DURATION_MS, elapsed));
      setRemainingMs(Math.max(0, TYPING_DURATION_MS - elapsed));
      if (elapsed >= TYPING_DURATION_MS) finish();
    }, 100);
  };

  const reset = (): void => {
    clearTimer();
    startRef.current = null;
    completedRef.current = 0;
    recordedRef.current = false;
    setPhase("idle");
    setTarget(pickWord(null, Math.random));
    setInput("");
    setCompleted(0);
    setElapsedMs(0);
    setRemainingMs(TYPING_DURATION_MS);
    setFinalScore(null);
    setFinalWpm(0);
  };

  const handleInputKey = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (phase !== "running") return;
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (!isWordCorrect(target, input)) return;
    const nextCompleted = completed + 1;
    completedRef.current = nextCompleted;
    setCompleted(nextCompleted);
    setInput("");
    setTarget(pickWord(target, Math.random));
  };

  const onKey = (key: string): void => {
    if (api.actionOf(key) === "restart") reset();
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  const liveWpm = calcWpm(completed, elapsedMs);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="typing"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="typing-time">⏱ {remainingSeconds(remainingMs)}s</span>
        <span data-testid="typing-count">{t("games.typing.words", { count: completed })}</span>
        <span data-testid="typing-wpm">WPM {liveWpm}</span>
        <span data-testid="typing-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      {phase === "idle" && (
        <div className="flex flex-col items-center gap-sp-2">
          <div className="text-fs-13 text-ink-mute">{t("games.typing.hint")}</div>
          <Button size="sm" variant="primary" data-testid="typing-start" onClick={start}>
            {t("games.start")}
          </Button>
        </div>
      )}
      {phase === "running" && (
        <div className="flex flex-col items-center gap-sp-3">
          <div
            data-testid="typing-target"
            className="font-mono text-3xl font-bold tracking-wider text-ink"
          >
            {target}
          </div>
          <input
            autoFocus
            data-testid="typing-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleInputKey}
            spellCheck={false}
            autoComplete="off"
            placeholder={t("games.typing.placeholder")}
            className="w-72 rounded-[var(--radius-sm)] border border-line bg-surface px-sp-3 py-sp-2 text-center font-mono text-fs-18 text-ink focus:outline-none"
          />
        </div>
      )}
      {phase !== "over" && (
        <Button size="sm" variant="ghost" data-testid="typing-reset" onClick={reset}>
          {t("games.restart")}
        </Button>
      )}
      {phase === "over" && (
        <div
          data-testid="typing-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
          <div className="text-fs-13">
            {t("games.score")} {t("games.typing.scoreWords", { score: finalScore ?? 0 })}
          </div>
          <div className="text-fs-13">WPM {finalWpm}</div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="typing-restart" onClick={start}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
