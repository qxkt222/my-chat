// games/builtin/connect4.tsx — 四子棋（契约 docs/games-contract.md §9，order 260）
//
// DOM 7×6：玩家（1）先手 vs AI（2）；←/→ 选列、Enter/Space 落子，或直接点击列。
// AI 启发式：能赢先赢 → 堵对方四连 → 中心权重 + 少量随机。
// 四连即胜、满盘平局；分数 = 胜 100 / 平 50 / 负 10。纯逻辑 dropPiece / checkWin / chooseColumn / playColumn 导出供单测。

import { useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "connect4",
  titleKey: "games.connect4.title",
  descKey: "games.connect4.desc",
  category: "board",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    action: ["Enter", "Space"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 260,
  width: 0,
  height: 0,
};

export const C4_COLS = 7;
export const C4_ROWS = 6;
export const C4_EMPTY = 0;
export const C4_PLAYER = 1;
export const C4_AI = 2;
export type Rng = () => number;
export type C4Winner = 0 | 1 | 2 | "draw";

export interface C4State {
  board: number[];
  winner: C4Winner;
}

const DIRS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

export function createC4Board(): number[] {
  return Array.from({ length: C4_COLS * C4_ROWS }, () => C4_EMPTY);
}

export function createC4State(): C4State {
  return { board: createC4Board(), winner: 0 };
}

/** 在 col 列最底部空位落子；列满返回 null。 */
export function dropPiece(board: readonly number[], col: number, player: number): number[] | null {
  if (col < 0 || col >= C4_COLS) return null;
  for (let r = C4_ROWS - 1; r >= 0; r--) {
    const idx = r * C4_COLS + col;
    if (board[idx] === C4_EMPTY) {
      const next = [...board];
      next[idx] = player;
      return next;
    }
  }
  return null;
}

/** 某玩家在棋盘上是否已有四连。 */
export function checkWin(board: readonly number[], player: number): boolean {
  for (let r = 0; r < C4_ROWS; r++) {
    for (let c = 0; c < C4_COLS; c++) {
      if (board[r * C4_COLS + c] !== player) continue;
      for (const [dr, dc] of DIRS) {
        let ok = true;
        for (let k = 1; k < 4; k++) {
          const nr = r + dr * k;
          const nc = c + dc * k;
          if (nr < 0 || nr >= C4_ROWS || nc < 0 || nc >= C4_COLS) {
            ok = false;
            break;
          }
          if (board[nr * C4_COLS + nc] !== player) {
            ok = false;
            break;
          }
        }
        if (ok) return true;
      }
    }
  }
  return false;
}

export function isBoardFull(board: readonly number[]): boolean {
  return board.every((v) => v !== C4_EMPTY);
}

/** AI 选列：先看能赢的列，再堵对方四连，否则按中心权重 + rng 微扰挑最高分；满盘返回 null。 */
export function chooseColumn(board: readonly number[], rng: Rng = Math.random): number | null {
  let best: number | null = null;
  let bestScore = -Infinity;
  for (let col = 0; col < C4_COLS; col++) {
    const forAi = dropPiece(board, col, C4_AI);
    if (forAi === null) continue;
    if (checkWin(forAi, C4_AI)) return col;
    let score = 3 - Math.abs(3 - col);
    const forHuman = dropPiece(board, col, C4_PLAYER);
    if (forHuman !== null && checkWin(forHuman, C4_PLAYER)) score += 100;
    score += rng() * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = col;
    }
  }
  return best;
}

/** 玩家在 col 落子，若未结束则由 AI 回应一子。非法列/已结束返回原 state。 */
export function playColumn(state: C4State, col: number, rng: Rng = Math.random): C4State {
  if (state.winner !== 0) return state;
  let board = dropPiece(state.board, col, C4_PLAYER);
  if (board === null) return state;
  if (checkWin(board, C4_PLAYER)) return { board, winner: C4_PLAYER };
  if (isBoardFull(board)) return { board, winner: "draw" };
  const aiCol = chooseColumn(board, rng);
  if (aiCol !== null) {
    const afterAi = dropPiece(board, aiCol, C4_AI);
    if (afterAi !== null) board = afterAi;
    if (checkWin(board, C4_AI)) return { board, winner: C4_AI };
    if (isBoardFull(board)) return { board, winner: "draw" };
  }
  return { board, winner: 0 };
}

export function scoreConnect4(winner: C4Winner): number {
  if (winner === C4_PLAYER) return 100;
  if (winner === "draw") return 50;
  return 10;
}

function resultKey(winner: C4Winner): string {
  if (winner === C4_PLAYER) return "games.ui.youWin";
  if (winner === C4_AI) return "games.ui.aiWins";
  if (winner === "draw") return "games.ui.draw";
  return "";
}

export default function Connect4Game({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<C4State>(createC4State);
  const stateRef = useRef<C4State>(state);
  const [cursor, setCursor] = useState(3);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const recordedRef = useRef(false);

  const drop = (col: number): void => {
    const cur = stateRef.current;
    if (cur.winner !== 0) return;
    const next = playColumn(cur, col, Math.random);
    if (next === cur) return;
    stateRef.current = next;
    setState(next);
    if (next.winner !== 0 && !recordedRef.current) {
      recordedRef.current = true;
      const score = scoreConnect4(next.winner);
      setFinalScore(score);
      api.recordScore(score);
    }
  };

  const reset = (): void => {
    const fresh = createC4State();
    stateRef.current = fresh;
    recordedRef.current = false;
    setCursor(3);
    setFinalScore(null);
    setState(fresh);
  };

  const onKey = (key: string): void => {
    const action = api.actionOf(key);
    if (action === "restart") reset();
    else if (action === "left") setCursor((c) => (c + C4_COLS - 1) % C4_COLS);
    else if (action === "right") setCursor((c) => (c + 1) % C4_COLS);
    else if (action === "action") drop(cursor);
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-2 p-sp-4 focus:outline-none"
      data-game="connect4"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="connect4-status">
          {state.winner === 0 ? t("games.ui.yourTurn") : t(resultKey(state.winner))}
        </span>
        <span data-testid="connect4-score">
          {t("games.score")} {finalScore ?? 0}
        </span>
        <span data-testid="connect4-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div className="flex gap-sp-1" data-testid="connect4-board">
        {Array.from({ length: C4_COLS }, (_, c) => (
          <div key={c} className="flex flex-col gap-sp-1">
            <button
              type="button"
              data-testid={`connect4-col-${c}`}
              onClick={() => drop(c)}
              className="h-5 rounded-[var(--radius-sm)] text-fs-12"
              style={{ background: cursor === c ? "#3b82f6" : "#1f2937", color: "#e2e8f0" }}
            >
              ▼
            </button>
            {Array.from({ length: C4_ROWS }, (_, r) => {
              const value = state.board[r * C4_COLS + c] ?? 0;
              return (
                <button
                  key={r}
                  type="button"
                  data-testid={`connect4-cell-${r}-${c}`}
                  data-value={value}
                  onClick={() => drop(c)}
                  disabled={state.winner !== 0}
                  className="h-10 w-10 rounded-full border border-black/30 disabled:cursor-default"
                  style={{
                    background:
                      value === C4_PLAYER ? "#ef4444" : value === C4_AI ? "#facc15" : "#334155",
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <Button size="sm" variant="ghost" data-testid="connect4-reset" onClick={reset}>
        {t("games.restart")}
      </Button>
      {state.winner !== 0 && (
        <div
          data-testid="connect4-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t(resultKey(state.winner))}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="connect4-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
