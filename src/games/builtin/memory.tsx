// games/builtin/memory.tsx — 记忆翻牌（契约 docs/games-contract.md §9，order 40）
//
// DOM 4×4 = 8 对 emoji 卡牌：翻开两张，不匹配 800ms 后翻回；全部配对结束。
// 分数 = max(0, 120 - moves * 5 - seconds)。纯逻辑 flipCard / resolveMismatch 导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "memory",
  titleKey: "games.memory.title",
  descKey: "games.memory.desc",
  category: "casual",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 40,
  width: 0,
  height: 0,
};

export const MEMORY_PAIRS = 8;
export const MEMORY_EMOJIS = ["🍎", "🍌", "🍇", "🍒", "🍉", "🍓", "🥝", "🍑"];
export const MISMATCH_DELAY_MS = 800;
export type Rng = () => number;

export interface MemoryCard {
  id: number;
  emoji: string;
  matched: boolean;
}

export interface MemoryState {
  cards: MemoryCard[];
  flipped: number[];
  moves: number;
  matchedPairs: number;
  over: boolean;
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

/** 洗好的 16 张牌（8 对）。 */
export function createDeck(rng: Rng = Math.random): MemoryCard[] {
  const emojis = MEMORY_EMOJIS.slice(0, MEMORY_PAIRS);
  const deck: MemoryCard[] = [];
  emojis.forEach((emoji) => {
    deck.push({ id: deck.length, emoji, matched: false });
    deck.push({ id: deck.length, emoji, matched: false });
  });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    const a = deck[i];
    const b = deck[j];
    if (a !== undefined && b !== undefined) {
      deck[i] = b;
      deck[j] = a;
    }
  }
  return deck;
}

export function createInitialState(rng: Rng = Math.random): MemoryState {
  return { cards: createDeck(rng), flipped: [], moves: 0, matchedPairs: 0, over: false };
}

/**
 * 翻开一张牌：
 * - 第一张 → 进入 flipped；
 * - 第二张：匹配则两张标记 matched 并清空 flipped；不匹配保留 flipped（由 resolveMismatch 延迟翻回）。
 */
export function flipCard(state: MemoryState, index: number): MemoryState {
  if (state.over) return state;
  const card = state.cards[index];
  if (!card || card.matched) return state;
  if (state.flipped.length >= 2 || state.flipped.includes(index)) return state;

  const flipped = [...state.flipped, index];
  if (flipped.length < 2) return { ...state, flipped };

  const firstIndex = flipped[0];
  const first = firstIndex === undefined ? undefined : state.cards[firstIndex];
  const moves = state.moves + 1;
  if (first && first.emoji === card.emoji) {
    const cards = state.cards.map((c, i) =>
      i === firstIndex || i === index ? { ...c, matched: true } : c
    );
    const matchedPairs = state.matchedPairs + 1;
    return {
      ...state,
      cards,
      flipped: [],
      moves,
      matchedPairs,
      over: matchedPairs >= MEMORY_PAIRS,
    };
  }
  return { ...state, flipped, moves };
}

/** 两张不匹配牌延迟翻回。 */
export function resolveMismatch(state: MemoryState): MemoryState {
  if (state.flipped.length !== 2) return state;
  return { ...state, flipped: [] };
}

export function scoreMemory(moves: number, seconds: number): number {
  return Math.max(0, 120 - moves * 5 - seconds);
}

export default function MemoryGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<MemoryState>(() => createInitialState(createRng(64)));
  const stateRef = useRef<MemoryState>(state);
  const startRef = useRef<number | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  // 两张不匹配牌 800ms 后翻回
  useEffect(() => {
    if (state.flipped.length !== 2) return;
    const id = setTimeout(() => {
      const next = resolveMismatch(stateRef.current);
      stateRef.current = next;
      setState(next);
    }, MISMATCH_DELAY_MS);
    return () => clearTimeout(id);
  }, [state.flipped]);

  // 计时显示
  useEffect(() => {
    if (state.over) return;
    const id = setInterval(() => {
      const start = startRef.current;
      if (start !== null) setSeconds(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => clearInterval(id);
  }, [state.over]);

  const handleFlip = useCallback(
    (index: number) => {
      const cur = stateRef.current;
      if (cur.over) return;
      if (startRef.current === null) startRef.current = Date.now();
      const next = flipCard(cur, index);
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.over && !cur.over) {
        const elapsed =
          startRef.current === null ? 0 : Math.floor((Date.now() - startRef.current) / 1000);
        const score = scoreMemory(next.moves, elapsed);
        setSeconds(elapsed);
        setFinalScore(score);
        api.recordScore(score);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createInitialState(createRng(seed));
    stateRef.current = fresh;
    startRef.current = null;
    setSeconds(0);
    setFinalScore(null);
    setState(fresh);
  }, []);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "restart") reset();
    },
    [api, reset]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.over });

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="memory"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="memory-moves">👣 {state.moves}</span>
        <span data-testid="memory-time">⏱ {seconds}s</span>
        <span data-testid="memory-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-sp-2" style={{ width: 320, height: 320 }}>
        {state.cards.map((card, index) => {
          const shown = card.matched || state.flipped.includes(index);
          return (
            <button
              key={card.id}
              type="button"
              data-testid={`memory-card-${index}`}
              data-shown={shown ? "true" : "false"}
              data-matched={card.matched ? "true" : "false"}
              onClick={() => handleFlip(index)}
              disabled={state.over}
              className="flex items-center justify-center rounded-[var(--radius-sm)] text-2xl transition-colors"
              style={{ background: card.matched ? "#065f46" : shown ? "#f8fafc" : "#334155" }}
            >
              {shown ? card.emoji : "❓"}
            </button>
          );
        })}
      </div>
      {state.over && (
        <div
          data-testid="memory-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="memory-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
