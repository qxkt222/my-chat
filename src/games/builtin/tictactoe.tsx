// games/builtin/tictactoe.tsx — 井字棋（契约 docs/games-contract.md §9，order 250）
//
// DOM 3×3：玩家 X 先手 vs AI O（minimax 必不败）；三连即胜、满盘平局。
// 分数 = 胜 100 / 平 50 / 负 10。纯逻辑 getWinner / bestMove / playCell / scoreOutcome 导出供单测。

import { useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "tictactoe",
  titleKey: "games.tictactoe.title",
  descKey: "games.tictactoe.desc",
  category: "board",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 250,
  width: 0,
  height: 0,
};

export type TttMark = "X" | "O";
export type TttCell = TttMark | null;
export type TttWinner = TttMark | "draw" | null;

export interface TicState {
  board: TttCell[];
  winner: TttWinner;
}

export const TTT_LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

/** 返回胜者（"X" / "O"）、平局 "draw"，或未结束 null。 */
export function getWinner(board: readonly TttCell[]): TttWinner {
  for (const [a, b, c] of TTT_LINES) {
    const v = board[a];
    if (v !== null && v !== undefined && v === board[b] && v === board[c]) return v;
  }
  return board.every((cell) => cell !== null) ? "draw" : null;
}

function minimax(board: TttCell[], turn: TttMark, ai: TttMark, depth: number): number {
  const w = getWinner(board);
  if (w === ai) return 10 - depth;
  if (w === "draw") return 0;
  if (w !== null) return depth - 10;
  const other: TttMark = ai === "O" ? "X" : "O";
  if (turn === ai) {
    let best = -Infinity;
    for (let i = 0; i < 9; i++) {
      if (board[i] !== null) continue;
      board[i] = ai;
      best = Math.max(best, minimax(board, other, ai, depth + 1));
      board[i] = null;
    }
    return best;
  }
  let best = Infinity;
  for (let i = 0; i < 9; i++) {
    if (board[i] !== null) continue;
    board[i] = other;
    best = Math.min(best, minimax(board, ai, ai, depth + 1));
    board[i] = null;
  }
  return best;
}

/** AI 在空位中挑一个 minimax 最优落点；无空位返回 -1。 */
export function bestMove(board: readonly TttCell[], ai: TttMark = "O"): number {
  const work = [...board];
  const other: TttMark = ai === "O" ? "X" : "O";
  let bestScore = -Infinity;
  let bestIndex = -1;
  for (let i = 0; i < 9; i++) {
    if (work[i] !== null) continue;
    work[i] = ai;
    const score = minimax(work, other, ai, 0);
    work[i] = null;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return bestIndex;
}

export function createTicState(): TicState {
  return { board: [null, null, null, null, null, null, null, null, null], winner: null };
}

/** 玩家 X 在 index 落子，随后 AI O 走最优回应；非法落子返回原 state。 */
export function playCell(state: TicState, index: number): TicState {
  if (state.winner !== null) return state;
  const cell = state.board[index];
  if (cell !== null) return state;
  const board = [...state.board];
  board[index] = "X";
  let winner = getWinner(board);
  if (winner === null) {
    const aiIndex = bestMove(board, "O");
    const aiCell = board[aiIndex];
    if (aiIndex >= 0 && aiCell === null) {
      board[aiIndex] = "O";
      winner = getWinner(board);
    }
  }
  return { board, winner };
}

export function scoreOutcome(winner: TttWinner): number {
  if (winner === "X") return 100;
  if (winner === "draw") return 50;
  return 10;
}

function resultKey(winner: TttWinner): string {
  if (winner === "X") return "games.ui.youWin";
  if (winner === "O") return "games.ui.aiWins";
  if (winner === "draw") return "games.ui.draw";
  return "";
}

export default function TicTacToeGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<TicState>(createTicState);
  const stateRef = useRef<TicState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const recordedRef = useRef(false);

  const commit = (next: TicState): void => {
    stateRef.current = next;
    setState(next);
    if (next.winner !== null && !recordedRef.current) {
      recordedRef.current = true;
      const score = scoreOutcome(next.winner);
      setFinalScore(score);
      api.recordScore(score);
    }
  };

  const handleCell = (index: number): void => {
    const cur = stateRef.current;
    if (cur.winner !== null) return;
    const next = playCell(cur, index);
    if (next !== cur) commit(next);
  };

  const reset = (): void => {
    const fresh = createTicState();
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
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="tictactoe"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="tictactoe-status">
          {state.winner === null ? t("games.tictactoe.yourTurn") : t(resultKey(state.winner))}
        </span>
        <span data-testid="tictactoe-score">
          {t("games.score")} {finalScore ?? 0}
        </span>
        <span data-testid="tictactoe-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-sp-2" data-testid="tictactoe-board">
        {state.board.map((cell, index) => (
          <button
            key={index}
            type="button"
            data-testid={`tictactoe-cell-${index}`}
            data-value={cell ?? ""}
            onClick={() => handleCell(index)}
            disabled={state.winner !== null || cell !== null}
            className="flex h-20 w-20 items-center justify-center rounded-[var(--radius-sm)] bg-[#1f2937] text-3xl font-bold text-white disabled:cursor-default"
            style={{ color: cell === "X" ? "#60a5fa" : "#f87171" }}
          >
            {cell ?? ""}
          </button>
        ))}
      </div>
      <Button size="sm" variant="ghost" data-testid="tictactoe-reset" onClick={reset}>
        {t("games.restart")}
      </Button>
      {state.winner !== null && (
        <div
          data-testid="tictactoe-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t(resultKey(state.winner))}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="tictactoe-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
