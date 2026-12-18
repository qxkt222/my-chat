// games/builtin/gomoku.tsx — 五子棋（契约 docs/games-contract.md §9，order 270）
//
// DOM 15×15：玩家黑（1）先手 vs AI 白（2）；AI 按「自己连线分 × 1.1 + 堵对方分」+ 中心微调选点。
// 五连即胜；分数 = 胜 100 / 负 10 / 平 50。纯逻辑 evaluatePoint / chooseGomokuMove / isWinningMove / playGomoku。

import { useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "gomoku",
  titleKey: "games.gomoku.title",
  descKey: "games.gomoku.desc",
  category: "board",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 270,
  width: 0,
  height: 0,
};

export const GOMOKU_SIZE = 15;
export const GOMOKU_EMPTY = 0;
export const GOMOKU_BLACK = 1;
export const GOMOKU_WHITE = 2;
export type GomokuWinner = 0 | 1 | 2 | "draw";

export interface GomokuPoint {
  r: number;
  c: number;
}

export interface GomokuState {
  board: number[];
  winner: GomokuWinner;
}

const DIRS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < GOMOKU_SIZE && c >= 0 && c < GOMOKU_SIZE;
}

export function createGomokuBoard(): number[] {
  return Array.from({ length: GOMOKU_SIZE * GOMOKU_SIZE }, () => GOMOKU_EMPTY);
}

export function createGomokuState(): GomokuState {
  return { board: createGomokuBoard(), winner: 0 };
}

/** 假设 (r,c) 处是 player 的棋子，计算它所在四条线的连子数/活口得分。 */
export function evaluatePoint(
  board: readonly number[],
  r: number,
  c: number,
  player: number
): number {
  let total = 0;
  for (const [dr, dc] of DIRS) {
    let count = 1;
    let open = 0;
    for (const sign of [1, -1] as const) {
      let rr = r + dr * sign;
      let cc = c + dc * sign;
      while (inBounds(rr, cc) && board[rr * GOMOKU_SIZE + cc] === player) {
        count++;
        rr += dr * sign;
        cc += dc * sign;
      }
      if (inBounds(rr, cc) && board[rr * GOMOKU_SIZE + cc] === GOMOKU_EMPTY) open++;
    }
    if (count >= 5) total += 100000;
    else if (count === 4) total += open === 2 ? 10000 : open === 1 ? 1000 : 0;
    else if (count === 3) total += open === 2 ? 1000 : open === 1 ? 100 : 0;
    else if (count === 2) total += open === 2 ? 100 : open === 1 ? 10 : 0;
    else if (open === 2) total += 10;
    else total += 1;
  }
  return total;
}

/** (r,c) 落子后是否形成五连（含长连）。 */
export function isWinningMove(
  board: readonly number[],
  r: number,
  c: number,
  player: number
): boolean {
  for (const [dr, dc] of DIRS) {
    let count = 1;
    for (const sign of [1, -1] as const) {
      let rr = r + dr * sign;
      let cc = c + dc * sign;
      while (inBounds(rr, cc) && board[rr * GOMOKU_SIZE + cc] === player) {
        count++;
        rr += dr * sign;
        cc += dc * sign;
      }
    }
    if (count >= 5) return true;
  }
  return false;
}

function hasNeighbor(board: readonly number[], r: number, c: number): boolean {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      if (dr === 0 && dc === 0) continue;
      const rr = r + dr;
      const cc = c + dc;
      if (inBounds(rr, cc) && board[rr * GOMOKU_SIZE + cc] !== GOMOKU_EMPTY) return true;
    }
  }
  return false;
}

/** AI 落点：已有棋子 2 格邻域内的空位逐个打分，取最高；空盘落天元。 */
export function chooseGomokuMove(
  board: readonly number[],
  ai: number = GOMOKU_WHITE
): GomokuPoint | null {
  if (board.every((v) => v === GOMOKU_EMPTY)) return { r: 7, c: 7 };
  const human = ai === GOMOKU_BLACK ? GOMOKU_WHITE : GOMOKU_BLACK;
  let best: GomokuPoint | null = null;
  let bestScore = -Infinity;
  for (let r = 0; r < GOMOKU_SIZE; r++) {
    for (let c = 0; c < GOMOKU_SIZE; c++) {
      if (board[r * GOMOKU_SIZE + c] !== GOMOKU_EMPTY) continue;
      if (!hasNeighbor(board, r, c)) continue;
      const own = evaluatePoint(board, r, c, ai);
      const block = evaluatePoint(board, r, c, human);
      const center = -(Math.abs(r - 7) + Math.abs(c - 7)) * 0.01;
      const score = own * 1.1 + block + center;
      if (score > bestScore) {
        bestScore = score;
        best = { r, c };
      }
    }
  }
  return best;
}

/** 玩家黑子在 (r,c) 落子，随后 AI 白子回应；非法落点/已结束返回原 state。 */
export function playGomoku(state: GomokuState, r: number, c: number): GomokuState {
  if (state.winner !== 0 || !inBounds(r, c)) return state;
  const idx = r * GOMOKU_SIZE + c;
  if (state.board[idx] !== GOMOKU_EMPTY) return state;
  const board = [...state.board];
  board[idx] = GOMOKU_BLACK;
  if (isWinningMove(board, r, c, GOMOKU_BLACK)) return { board, winner: GOMOKU_BLACK };
  if (board.every((v) => v !== GOMOKU_EMPTY)) return { board, winner: "draw" };
  const move = chooseGomokuMove(board, GOMOKU_WHITE);
  if (move === null) return { board, winner: 0 };
  board[move.r * GOMOKU_SIZE + move.c] = GOMOKU_WHITE;
  if (isWinningMove(board, move.r, move.c, GOMOKU_WHITE)) return { board, winner: GOMOKU_WHITE };
  if (board.every((v) => v !== GOMOKU_EMPTY)) return { board, winner: "draw" };
  return { board, winner: 0 };
}

export function scoreGomoku(winner: GomokuWinner): number {
  if (winner === GOMOKU_BLACK) return 100;
  if (winner === "draw") return 50;
  return 10;
}

function resultKey(winner: GomokuWinner): string {
  if (winner === GOMOKU_BLACK) return "games.ui.youWin";
  if (winner === GOMOKU_WHITE) return "games.ui.aiWins";
  if (winner === "draw") return "games.ui.draw";
  return "";
}

export default function GomokuGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<GomokuState>(createGomokuState);
  const stateRef = useRef<GomokuState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const recordedRef = useRef(false);

  const handlePoint = (r: number, c: number): void => {
    const cur = stateRef.current;
    if (cur.winner !== 0) return;
    const next = playGomoku(cur, r, c);
    if (next === cur) return;
    stateRef.current = next;
    setState(next);
    if (next.winner !== 0 && !recordedRef.current) {
      recordedRef.current = true;
      const score = scoreGomoku(next.winner);
      setFinalScore(score);
      api.recordScore(score);
    }
  };

  const reset = (): void => {
    const fresh = createGomokuState();
    stateRef.current = fresh;
    recordedRef.current = false;
    setFinalScore(null);
    setState(fresh);
  };

  const onKey = (key: string): void => {
    if (api.actionOf(key) === "restart") reset();
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-2 p-sp-4 focus:outline-none"
      data-game="gomoku"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="gomoku-status">
          {state.winner === 0 ? t("games.gomoku.yourTurn") : t(resultKey(state.winner))}
        </span>
        <span data-testid="gomoku-score">
          {t("games.score")} {finalScore ?? 0}
        </span>
        <span data-testid="gomoku-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div
        className="grid gap-0 rounded-[var(--radius-sm)] bg-[#d6b47a] p-1"
        style={{ gridTemplateColumns: `repeat(${GOMOKU_SIZE}, 26px)` }}
        data-testid="gomoku-board"
      >
        {state.board.map((value, index) => {
          const r = Math.floor(index / GOMOKU_SIZE);
          const c = index % GOMOKU_SIZE;
          const bg = value === 1 ? "#111827" : value === 2 ? "#f8fafc" : "transparent";
          return (
            <button
              key={index}
              type="button"
              data-testid={`gomoku-cell-${r}-${c}`}
              data-value={value}
              onClick={() => handlePoint(r, c)}
              disabled={state.winner !== 0 || value !== GOMOKU_EMPTY}
              className="flex h-[26px] w-[26px] items-center justify-center border border-[#8a6d3b]/40 disabled:cursor-default"
            >
              <span className="block h-[20px] w-[20px] rounded-full" style={{ background: bg }} />
            </button>
          );
        })}
      </div>
      <Button size="sm" variant="ghost" data-testid="gomoku-reset" onClick={reset}>
        {t("games.restart")}
      </Button>
      {state.winner !== 0 && (
        <div
          data-testid="gomoku-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t(resultKey(state.winner))}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0} · {t("games.best")}{" "}
            {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="gomoku-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
