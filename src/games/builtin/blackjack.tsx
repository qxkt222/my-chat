// games/builtin/blackjack.tsx — 21 点（契约 docs/games-contract.md §9，order 290）
//
// DOM 牌桌：玩家要牌/停牌/重开；庄家 <17 必拿、≥17 停；A 算 1/11、JQK 与 10 算 10。
// 爆牌即输；比大小定胜/平/负。分数 = 胜 100 / 平 50 / 负 10。
// 纯逻辑 handValue / dealerShouldHit / settleRound / dealInitial / hit / stand / scoreBlackjack 导出供单测。

import { useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "blackjack",
  titleKey: "games.blackjack.title",
  descKey: "games.blackjack.desc",
  category: "card",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 290,
  width: 0,
  height: 0,
};

const CARD_CLASS =
  "flex h-16 w-12 items-center justify-center rounded-[var(--radius-sm)] bg-white text-fs-16 font-semibold text-slate-900";

export type Rng = () => number;
export type Rank = "A" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "J" | "Q" | "K";
export type RoundResult = "win" | "lose" | "draw";

export interface PlayingCard {
  rank: Rank;
  suit: string;
}

export interface BlackjackState {
  deck: PlayingCard[];
  player: PlayingCard[];
  dealer: PlayingCard[];
  phase: "player" | "over";
  result: RoundResult | null;
}

export const BLACKJACK_RANKS = "A 2 3 4 5 6 7 8 9 10 J Q K".split(" ") as Rank[];
export const BLACKJACK_SUITS: readonly string[] = ["♠", "♥", "♦", "♣"];

/** 手牌点数：A 默认 11，爆牌时逐个降为 1。 */
export function handValue(cards: readonly PlayingCard[]): number {
  let total = 0;
  let aces = 0;
  for (const { rank } of cards) {
    if (rank === "A") {
      aces++;
      total += 11;
    } else {
      total += rank === "K" || rank === "Q" || rank === "J" || rank === "10" ? 10 : Number(rank);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return total;
}

/** 洗好的 52 张牌（Fisher–Yates，rng 可注入）。 */
export function createDeck(rng: Rng = Math.random): PlayingCard[] {
  const deck: PlayingCard[] = [];
  for (const suit of BLACKJACK_SUITS) {
    for (const rank of BLACKJACK_RANKS) deck.push({ rank, suit });
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    const a = deck[i];
    const b = deck[j];
    if (a === undefined || b === undefined) continue;
    deck[i] = b;
    deck[j] = a;
  }
  return deck;
}

export function dealInitial(rng: Rng = Math.random): BlackjackState {
  const deck = createDeck(rng);
  const [p1, d1, p2, d2] = deck;
  if (p1 === undefined || d1 === undefined || p2 === undefined || d2 === undefined) {
    return { deck, player: [], dealer: [], phase: "player", result: null };
  }
  const player = [p1, p2];
  const dealer = [d1, d2];
  return { deck: deck.slice(4), player, dealer, phase: "player", result: null };
}

export function dealerShouldHit(dealer: readonly PlayingCard[]): boolean {
  return handValue(dealer) < 17;
}

/** 比较玩家与庄家手牌：爆牌先判；点数大者胜，相等平局。 */
export function settleRound(p: readonly PlayingCard[], d: readonly PlayingCard[]): RoundResult {
  const pv = handValue(p);
  const dv = handValue(d);
  if (pv > 21) return "lose";
  if (dv > 21) return "win";
  if (pv > dv) return "win";
  if (pv < dv) return "lose";
  return "draw";
}

/** 玩家要一张牌；爆牌立即结束（负）。 */
export function hit(state: BlackjackState): BlackjackState {
  if (state.phase === "over") return state;
  const next = state.deck[0];
  if (next === undefined) return state;
  const player = [...state.player, next];
  const deck = state.deck.slice(1);
  if (handValue(player) > 21) {
    return { deck, player, dealer: state.dealer, phase: "over", result: "lose" };
  }
  return { deck, player, dealer: state.dealer, phase: "player", result: null };
}

/** 玩家停牌：庄家 <17 连续拿牌，然后结算。 */
export function stand(state: BlackjackState): BlackjackState {
  if (state.phase === "over") return state;
  let dealer = [...state.dealer];
  let deck = [...state.deck];
  let guard = 0;
  while (dealerShouldHit(dealer) && deck.length > 0 && guard < 52) {
    guard++;
    const next = deck[0];
    if (next === undefined) break;
    dealer = [...dealer, next];
    deck = deck.slice(1);
  }
  const result = settleRound(state.player, dealer);
  return { deck, player: state.player, dealer, phase: "over", result };
}

export function scoreBlackjack(result: RoundResult | null): number {
  if (result === "win") return 100;
  if (result === "draw") return 50;
  return 10;
}

function resultKey(result: RoundResult | null): string {
  if (result === "win") return "games.ui.youWin";
  if (result === "draw") return "games.ui.draw";
  if (result === "lose") return "games.ui.youLose";
  return "";
}

export default function BlackjackGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<BlackjackState>(() => dealInitial(() => 0.5));
  const stateRef = useRef<BlackjackState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const recordedRef = useRef(false);

  const commit = (next: BlackjackState): void => {
    const cur = stateRef.current;
    stateRef.current = next;
    setState(next);
    if (next.phase === "over" && cur.phase !== "over" && !recordedRef.current) {
      recordedRef.current = true;
      const score = scoreBlackjack(next.result);
      setFinalScore(score);
      api.recordScore(score);
    }
  };

  const handleHit = (): void => commit(hit(stateRef.current));
  const handleStand = (): void => commit(stand(stateRef.current));

  const reset = (): void => {
    const fresh = dealInitial();
    stateRef.current = fresh;
    recordedRef.current = false;
    setFinalScore(null);
    setState(fresh);
  };

  const onKey = (key: string): void => {
    if (api.actionOf(key) === "restart") reset();
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  const revealed = state.phase === "over";
  const playerValue = handValue(state.player);
  const dealerValue = revealed ? handValue(state.dealer) : handValue(state.dealer.slice(0, 1));

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="blackjack"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="blackjack-status">
          {revealed ? t(resultKey(state.result)) : t("games.ui.hitOrStand")}
        </span>
        <span data-testid="blackjack-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div className="flex flex-col items-center gap-sp-2 text-fs-13 text-ink-dim">
        <div data-testid="blackjack-dealer">
          {t("games.ui.dealer")} {dealerValue}
          <div className="mt-sp-1 flex gap-sp-1">
            {state.dealer.map((card, i) => (
              <span key={i} data-testid={`blackjack-dealer-card-${i}`} className={CARD_CLASS}>
                {!revealed && i === 1 ? "🂠" : `${card.suit}${card.rank}`}
              </span>
            ))}
          </div>
        </div>
        <div data-testid="blackjack-player">
          {t("games.ui.you")} {playerValue}
          <div className="mt-sp-1 flex gap-sp-1">
            {state.player.map((card, i) => (
              <span key={i} data-testid={`blackjack-player-card-${i}`} className={CARD_CLASS}>
                {`${card.suit}${card.rank}`}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-sp-2">
        <Button data-testid="blackjack-hit" disabled={revealed} onClick={handleHit}>
          {t("games.ui.hit")}
        </Button>
        <Button
          variant="ghost"
          data-testid="blackjack-stand"
          disabled={revealed}
          onClick={handleStand}
        >
          {t("games.ui.stand")}
        </Button>
        <Button variant="ghost" data-testid="blackjack-reset" onClick={reset}>
          {t("games.restart")}
        </Button>
      </div>
      {state.phase === "over" && (
        <div
          data-testid="blackjack-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t(resultKey(state.result))}</div>
          <div className="text-fs-13">
            {t("games.ui.you")} {playerValue} · {t("games.ui.dealer")} {dealerValue}
          </div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button data-testid="blackjack-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
