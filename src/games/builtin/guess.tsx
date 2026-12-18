// games/builtin/guess.tsx — 猜数字（契约 docs/games-contract.md §9，order 240）
//
// DOM 猜 1..100：输入数字并提交（按钮或 Enter），提示「太大/太小」；猜中即胜。
// 显示已猜次数与历史。分数 = max(0, 1000 - (tries - 1) * 100)。
// 纯逻辑 createTarget / hintFor / submitGuess / scoreGuess 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "guess",
  titleKey: "games.guess.title",
  descKey: "games.guess.desc",
  category: "puzzle",
  controls: { confirm: ["Enter"], restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 240,
  width: 0,
  height: 0,
};

export const GUESS_MIN = 1;
export const GUESS_MAX = 100;
export type Rng = () => number;
export type GuessHint = "high" | "low" | "correct";

export interface GuessEntry {
  value: number;
  hint: GuessHint;
}

export interface GuessState {
  target: number;
  tries: number;
  history: GuessEntry[];
  won: boolean;
}

/** 可复现的伪随机（mulberry32）。 */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 生成 1..100 的目标数（rng ∈ [0,1)）。 */
export function createTarget(rng: Rng = Math.random): number {
  const span = GUESS_MAX - GUESS_MIN + 1;
  return GUESS_MIN + Math.min(span - 1, Math.floor(rng() * span));
}

/** 猜测值相对目标的大小提示：猜大了 high（太大）、猜小了 low（太小）、猜中 correct。 */
export function hintFor(target: number, value: number): GuessHint {
  if (value > target) return "high";
  if (value < target) return "low";
  return "correct";
}

export function scoreGuess(tries: number): number {
  return Math.max(0, 1000 - (tries - 1) * 100);
}

export function createGuessState(rng: Rng = Math.random): GuessState {
  return { target: createTarget(rng), tries: 0, history: [], won: false };
}

/** 提交一次猜测：非 1..100 整数或已结束则原样返回。 */
export function submitGuess(state: GuessState, raw: number): GuessState {
  if (state.won) return state;
  if (!Number.isInteger(raw) || raw < GUESS_MIN || raw > GUESS_MAX) return state;
  const hint = hintFor(state.target, raw);
  const tries = state.tries + 1;
  return {
    target: state.target,
    tries,
    history: [...state.history, { value: raw, hint }],
    won: hint === "correct",
  };
}

function hintSymbol(hint: GuessHint): string {
  if (hint === "high") return "↓";
  if (hint === "low") return "↑";
  return "🎯";
}

function hintText(hint: GuessHint, t: (key: string) => string): string {
  if (hint === "high") return t("games.guess.tooHigh");
  if (hint === "low") return t("games.guess.tooLow");
  return "🎉";
}

export default function GuessGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<GuessState>(() => createGuessState(createRng(240)));
  const stateRef = useRef<GuessState>(state);
  const [input, setInput] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  const submit = useCallback(() => {
    const cur = stateRef.current;
    if (cur.won) return;
    const trimmed = input.trim();
    const value = Number(trimmed);
    if (trimmed === "" || !Number.isInteger(value) || value < GUESS_MIN || value > GUESS_MAX) {
      setInvalid(true);
      return;
    }
    const next = submitGuess(cur, value);
    if (next === cur) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setInput("");
    stateRef.current = next;
    setState(next);
    if (next.won && !cur.won) {
      const score = scoreGuess(next.tries);
      setFinalScore(score);
      api.recordScore(score);
    }
  }, [api, input]);

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createGuessState(createRng(seed));
    stateRef.current = fresh;
    setInput("");
    setInvalid(false);
    setFinalScore(null);
    setState(fresh);
  }, []);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "restart") reset();
      else if (action === "confirm") submit();
    },
    [api, reset, submit]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.won });

  const liveScore = finalScore ?? scoreGuess(Math.max(1, state.tries));
  const latest = state.history[state.history.length - 1];

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="guess"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="guess-tries">👣 {state.tries}</span>
        <span data-testid="guess-score">
          {t("games.score")} {liveScore}
        </span>
        <span data-testid="guess-best">
          {t("games.best")} {Math.max(best, liveScore)}
        </span>
      </div>
      <div className="text-fs-15 text-ink-dim">
        {GUESS_MIN} – {GUESS_MAX}
      </div>
      <form
        className="flex items-center gap-sp-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          data-testid="guess-input"
          aria-label="1-100"
          value={input}
          disabled={state.won}
          onChange={(e) => {
            setInput(e.target.value);
            setInvalid(false);
          }}
          className="h-9 w-28 rounded-[var(--radius-sm)] border border-line bg-surface px-sp-2 text-center text-fs-18 text-ink focus:outline-none"
          style={{ borderColor: invalid ? "#dc2626" : undefined }}
        />
        <Button
          type="submit"
          size="md"
          variant="primary"
          data-testid="guess-submit"
          disabled={state.won}
        >
          {t("games.action.confirm")}
        </Button>
      </form>
      <div className="min-h-[28px] text-fs-15" data-testid="guess-feedback">
        {state.won ? (
          <span className="font-semibold text-emerald-500">🎉 {state.target}</span>
        ) : latest !== undefined ? (
          <span style={{ color: latest.hint === "high" ? "#f87171" : "#fbbf24" }}>
            {latest.value} · {hintText(latest.hint, t)} {hintSymbol(latest.hint)}
          </span>
        ) : (
          <span className="text-ink-mute">…</span>
        )}
      </div>
      <div
        className="flex max-h-[120px] w-[280px] flex-wrap items-center justify-center gap-sp-1 overflow-y-auto"
        data-testid="guess-history"
      >
        {state.history.map((entry, index) => (
          <span
            key={`${index}-${entry.value}`}
            data-testid={`guess-history-${index}`}
            data-hint={entry.hint}
            title={hintText(entry.hint, t)}
            className="rounded-[4px] px-sp-1 text-fs-12 font-semibold"
            style={{
              background: entry.hint === "correct" ? "#065f46" : "#334155",
              color: entry.hint === "correct" ? "#d1fae5" : "#e2e8f0",
            }}
          >
            {entry.value}
            {hintSymbol(entry.hint)}
          </span>
        ))}
      </div>
      {state.won && (
        <div
          data-testid="guess-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆 {state.target}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="guess-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
