// games/builtin/twentyfour.tsx — 24 点（契约 docs/games-contract.md §9，order 230）
//
// DOM 4 张数字牌（从 1..13 随机生成并验证有解）：点选两数与运算符（+ − × ÷）
// 合并成新数（有理数精确计算）；剩一个数为 24 即胜；无解/出错判负可重开。
// 分数 = 胜时 max(0, 1000 - moves * 20)。纯逻辑 canMake24 / applyOp / selectCard / chooseOp 导出。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "twentyfour",
  titleKey: "games.twentyfour.title",
  descKey: "games.twentyfour.desc",
  category: "puzzle",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 230,
  width: 0,
  height: 0,
};

export const OPS_24 = ["+", "-", "*", "/"] as const;
export type Op24 = (typeof OPS_24)[number];
export const OP_LABEL: Record<Op24, string> = { "+": "+", "-": "−", "*": "×", "/": "÷" };
export type Rng = () => number;

export interface Frac {
  n: number;
  d: number;
}

export interface Card24 {
  n: number;
  d: number;
  /** 合成表达式展示用 */
  expr: string;
}

export interface TwentyFourState {
  cards: Card24[];
  /** 已点选的牌下标（最多 2 个，按点击顺序） */
  selected: number[];
  op: Op24 | null;
  moves: number;
  status: "playing" | "won" | "lost";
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

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function makeFrac(n: number, d = 1): Frac {
  if (d === 0) return { n: 0, d: 1 };
  let num = n;
  let den = d;
  if (den < 0) {
    num = -num;
    den = -den;
  }
  const g = gcd(num, den) || 1;
  return { n: num / g, d: den / g };
}

export function applyOp(a: Frac, b: Frac, op: Op24): Frac | null {
  if (op === "+") return makeFrac(a.n * b.d + b.n * a.d, a.d * b.d);
  if (op === "-") return makeFrac(a.n * b.d - b.n * a.d, a.d * b.d);
  if (op === "*") return makeFrac(a.n * b.n, a.d * b.d);
  if (b.n === 0) return null;
  return makeFrac(a.n * b.d, a.d * b.n);
}

function search24(items: readonly Frac[]): boolean {
  if (items.length === 1) {
    const only = items[0];
    return only !== undefined && only.n === 24 * only.d;
  }
  for (let i = 0; i < items.length; i++) {
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      const a = items[i];
      const b = items[j];
      if (a === undefined || b === undefined) continue;
      const rest = items.filter((_, k) => k !== i && k !== j);
      for (const op of OPS_24) {
        const r = applyOp(a, b, op);
        if (r === null) continue;
        if (search24([...rest, r])) return true;
      }
    }
  }
  return false;
}

/** 4 个数能否用 + − × ÷ 与括号凑出 24（有理数精确判断）。 */
export function canMake24(nums: readonly number[]): boolean {
  return search24(nums.map((v) => makeFrac(v)));
}

/** 随机生成一组 1..13、保证有解的 4 个数。 */
export function generate24(rng: Rng = Math.random): number[] {
  for (let attempt = 0; attempt < 400; attempt++) {
    const nums = Array.from({ length: 4 }, () => 1 + Math.min(12, Math.floor(rng() * 13)));
    if (canMake24(nums)) return nums;
  }
  return [3, 3, 8, 8];
}

export function create24State(rng: Rng = Math.random): TwentyFourState {
  const nums = generate24(rng);
  return {
    cards: nums.map((v) => ({ n: v, d: 1, expr: String(v) })),
    selected: [],
    op: null,
    moves: 0,
    status: "playing",
  };
}

export function score24(moves: number): number {
  return Math.max(0, 1000 - moves * 20);
}

function combine(state: TwentyFourState, i: number, j: number, op: Op24): TwentyFourState {
  const a = state.cards[i];
  const b = state.cards[j];
  if (a === undefined || b === undefined || i === j) return { ...state, selected: [], op: null };
  const r = applyOp(a, b, op);
  if (r === null) return { ...state, selected: [], op: null };
  const rest = state.cards.filter((_, k) => k !== i && k !== j);
  const card: Card24 = { n: r.n, d: r.d, expr: `(${a.expr} ${OP_LABEL[op]} ${b.expr})` };
  const cards = [...rest, card];
  const moves = state.moves + 1;
  if (cards.length === 1) {
    const won = r.n === 24 * r.d;
    return { ...state, cards, selected: [], op: null, moves, status: won ? "won" : "lost" };
  }
  const alive = search24(cards.map((c) => ({ n: c.n, d: c.d })));
  return { ...state, cards, selected: [], op: null, moves, status: alive ? "playing" : "lost" };
}

/** 点选一张牌：第一张 / 第二张；若已选运算符则第二张点下即合并。 */
export function selectCard(state: TwentyFourState, index: number): TwentyFourState {
  if (state.status !== "playing" || index < 0 || index >= state.cards.length) return state;
  if (state.selected.includes(index)) {
    return { ...state, selected: state.selected.filter((v) => v !== index) };
  }
  const selected = state.selected.length >= 2 ? [index] : [...state.selected, index];
  const [a, b] = selected;
  if (a !== undefined && b !== undefined && state.op !== null)
    return combine(state, a, b, state.op);
  return { ...state, selected };
}

/** 选运算符：已选两张牌则立即合并，否则先记住待用。 */
export function chooseOp(state: TwentyFourState, op: Op24): TwentyFourState {
  if (state.status !== "playing") return state;
  const [a, b] = state.selected;
  if (a !== undefined && b !== undefined) return combine(state, a, b, op);
  return { ...state, op };
}

function fmtFrac(card: Card24): string {
  return card.d === 1 ? String(card.n) : `${card.n}/${card.d}`;
}

export default function TwentyFourGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<TwentyFourState>(() => create24State(createRng(230)));
  const stateRef = useRef<TwentyFourState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  const commit = useCallback(
    (next: TwentyFourState) => {
      const cur = stateRef.current;
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.status === "won" && cur.status === "playing") {
        const score = score24(next.moves);
        setFinalScore(score);
        api.recordScore(score);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = create24State(createRng(seed));
    stateRef.current = fresh;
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
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: state.status === "playing" });

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-4 p-sp-4 focus:outline-none"
      data-game="twentyfour"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="tf-moves">👣 {state.moves}</span>
        <span data-testid="tf-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div className="flex items-center gap-sp-2" data-testid="tf-cards">
        {state.cards.map((card, index) => {
          const order = state.selected.indexOf(index);
          const selected = order >= 0;
          return (
            <button
              key={`${index}-${card.expr}`}
              type="button"
              data-testid={`tf-card-${index}`}
              data-selected={selected ? "true" : "false"}
              onClick={() => commit(selectCard(stateRef.current, index))}
              disabled={state.status !== "playing"}
              className="flex w-[84px] flex-col items-center justify-center gap-sp-1 rounded-[var(--radius-md)] px-sp-2 py-sp-2 text-fs-18 font-bold"
              style={{
                background: selected ? "#1d4ed8" : "#f2b179",
                color: selected ? "#ffffff" : "#1f2937",
                outline: selected ? "2px solid #93c5fd" : "none",
              }}
            >
              <span>{fmtFrac(card)}</span>
              {selected && <span className="text-fs-12">{order + 1}</span>}
              {card.expr !== fmtFrac(card) && (
                <span className="max-w-full truncate text-fs-12 opacity-80">{card.expr}</span>
              )}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-sp-2">
        {OPS_24.map((op) => (
          <button
            key={op}
            type="button"
            data-testid={`tf-op-${op}`}
            aria-pressed={state.op === op}
            onClick={() => commit(chooseOp(stateRef.current, op))}
            disabled={state.status !== "playing"}
            className="h-10 w-12 rounded-[var(--radius-sm)] text-fs-18 font-bold"
            style={{
              background: state.op === op ? "#1d4ed8" : "#334155",
              color: "#f8fafc",
            }}
          >
            {OP_LABEL[op]}
          </button>
        ))}
      </div>
      {state.status !== "playing" && (
        <div
          data-testid="tf-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">
            {state.status === "won" ? "🏆 24" : t("games.gameOver")}
          </div>
          <div className="text-fs-13">
            {t("games.score")} {state.status === "won" ? (finalScore ?? score24(state.moves)) : 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="tf-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
