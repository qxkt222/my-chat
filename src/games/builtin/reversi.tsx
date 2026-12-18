// games/builtin/reversi.tsx — 黑白棋（契约 docs/games-contract.md §9，order 280）
//
// DOM 8×8：初始 4 子，玩家黑（1）vs AI 白（2）；高亮合法落点，点击落子并翻转。
// AI 贪心 + 角权重（占角 +20、角邻位 -2）；双方无子可下结束，子多者胜；分数 = 胜 100 / 平 50 / 负 10。
// 纯逻辑 getFlips / legalMoves / applyMove / chooseReversiMove / playMove。

import { useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "reversi",
  titleKey: "games.reversi.title",
  descKey: "games.reversi.desc",
  category: "board",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 280,
  width: 0,
  height: 0,
};

export const REVERSI_SIZE = 8;
export const REV_EMPTY = 0;
export const REV_BLACK = 1;
export const REV_WHITE = 2;
export type ReversiWinner = 0 | 1 | 2 | "draw";

export interface ReversiState {
  board: number[];
  over: boolean;
  winner: ReversiWinner;
}

const DIRS8: readonly (readonly [number, number])[] = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];
const CORNERS = new Set([0, 7, 56, 63]);
const CORNER_NEIGHBORS = new Set([1, 8, 9, 6, 14, 15, 48, 49, 57, 54, 55, 62]);

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < REVERSI_SIZE && c >= 0 && c < REVERSI_SIZE;
}

/** 标准开局：d4/e5 黑，e4/d5 白（index = r*8+c）。 */
export function createReversiBoard(): number[] {
  const board = Array.from({ length: REVERSI_SIZE * REVERSI_SIZE }, () => REV_EMPTY);
  board[3 * 8 + 3] = REV_BLACK;
  board[4 * 8 + 4] = REV_BLACK;
  board[3 * 8 + 4] = REV_WHITE;
  board[4 * 8 + 3] = REV_WHITE;
  return board;
}

export function createReversiState(): ReversiState {
  return { board: createReversiBoard(), over: false, winner: 0 };
}

/** 在空位 index 落 player 子后，会被夹住翻转的对方棋子下标（无则空数组）。 */
export function getFlips(board: readonly number[], index: number, player: number): number[] {
  if (index < 0 || index >= board.length || board[index] !== REV_EMPTY) return [];
  const r = Math.floor(index / REVERSI_SIZE);
  const c = index % REVERSI_SIZE;
  const opp = player === REV_BLACK ? REV_WHITE : REV_BLACK;
  const flips: number[] = [];
  for (const [dr, dc] of DIRS8) {
    const line: number[] = [];
    let rr = r + dr;
    let cc = c + dc;
    while (inBounds(rr, cc) && board[rr * REVERSI_SIZE + cc] === opp) {
      line.push(rr * REVERSI_SIZE + cc);
      rr += dr;
      cc += dc;
    }
    if (line.length > 0 && inBounds(rr, cc) && board[rr * REVERSI_SIZE + cc] === player) {
      flips.push(...line);
    }
  }
  return flips;
}

export function legalMoves(board: readonly number[], player: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < board.length; i++) {
    if (board[i] === REV_EMPTY && getFlips(board, i, player).length > 0) out.push(i);
  }
  return out;
}

/** 落子并翻转；非法落子返回 null。 */
export function applyMove(
  board: readonly number[],
  index: number,
  player: number
): number[] | null {
  const flips = getFlips(board, index, player);
  if (flips.length === 0) return null;
  const next = [...board];
  next[index] = player;
  for (const i of flips) next[i] = player;
  return next;
}

export function countStones(board: readonly number[]): { black: number; white: number } {
  let black = 0;
  let white = 0;
  for (const v of board) {
    if (v === REV_BLACK) black++;
    else if (v === REV_WHITE) white++;
  }
  return { black, white };
}

export function isGameOver(board: readonly number[]): boolean {
  return legalMoves(board, REV_BLACK).length === 0 && legalMoves(board, REV_WHITE).length === 0;
}

/** AI 贪心 + 角权重：翻子数 + 角 +20、角邻位 -2；同分取较靠前的下标。 */
export function chooseReversiMove(board: readonly number[], ai: number = REV_WHITE): number | null {
  let best: number | null = null;
  let bestScore = -Infinity;
  for (const index of legalMoves(board, ai)) {
    let score = getFlips(board, index, ai).length;
    if (CORNERS.has(index)) score += 20;
    else if (CORNER_NEIGHBORS.has(index)) score -= 2;
    if (score > bestScore) {
      bestScore = score;
      best = index;
    }
  }
  return best;
}

function finalWinner(board: readonly number[]): ReversiWinner {
  const { black, white } = countStones(board);
  if (black > white) return REV_BLACK;
  if (white > black) return REV_WHITE;
  return "draw";
}

/** 玩家黑子在 index 落子，随后 AI 白子按规则连续行动（玩家无子可下时白继续）；终局判定胜负。 */
export function playMove(state: ReversiState, index: number): ReversiState {
  if (state.over) return state;
  let board = applyMove(state.board, index, REV_BLACK);
  if (board === null) return state;
  let guard = 0;
  while (!isGameOver(board) && guard < 64) {
    guard++;
    const aiMove = chooseReversiMove(board, REV_WHITE);
    if (aiMove === null) break;
    const afterAi = applyMove(board, aiMove, REV_WHITE);
    if (afterAi === null) break;
    board = afterAi;
    if (isGameOver(board)) break;
    if (legalMoves(board, REV_BLACK).length > 0) break;
  }
  const over = isGameOver(board);
  return { board, over, winner: over ? finalWinner(board) : 0 };
}

export function scoreReversi(winner: ReversiWinner): number {
  if (winner === REV_BLACK) return 100;
  if (winner === "draw") return 50;
  return 10;
}

function resultKey(winner: ReversiWinner): string {
  if (winner === REV_BLACK) return "games.ui.youWin";
  if (winner === REV_WHITE) return "games.ui.aiWins";
  if (winner === "draw") return "games.ui.draw";
  return "";
}

export default function ReversiGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<ReversiState>(createReversiState);
  const stateRef = useRef<ReversiState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const recordedRef = useRef(false);

  const handleCell = (index: number): void => {
    const cur = stateRef.current;
    if (cur.over) return;
    const next = playMove(cur, index);
    if (next === cur) return;
    stateRef.current = next;
    setState(next);
    if (next.over && !recordedRef.current) {
      recordedRef.current = true;
      const score = scoreReversi(next.winner);
      setFinalScore(score);
      api.recordScore(score);
    }
  };

  const reset = (): void => {
    const fresh = createReversiState();
    stateRef.current = fresh;
    recordedRef.current = false;
    setFinalScore(null);
    setState(fresh);
  };

  const onKey = (key: string): void => {
    if (api.actionOf(key) === "restart") reset();
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  const legal = state.over ? [] : legalMoves(state.board, REV_BLACK);
  const { black, white } = countStones(state.board);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-2 p-sp-4 focus:outline-none"
      data-game="reversi"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="reversi-status">
          {state.over ? t(resultKey(state.winner)) : t("games.ui.yourTurn")}
        </span>
        <span data-testid="reversi-count">{t("games.reversi.count", { black, white })}</span>
        <span data-testid="reversi-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div
        className="grid grid-cols-8 gap-0 rounded-[var(--radius-sm)] bg-[#14532d] p-1"
        data-testid="reversi-board"
      >
        {state.board.map((value, index) => {
          const isLegal = legal.includes(index);
          const bg = value === REV_BLACK ? "#111827" : "#f8fafc";
          return (
            <button
              key={index}
              type="button"
              data-testid={`reversi-cell-${index}`}
              data-value={value}
              data-legal={isLegal ? "true" : "false"}
              onClick={() => handleCell(index)}
              disabled={state.over}
              className="flex h-10 w-10 items-center justify-center border border-[#052e16] disabled:cursor-default"
            >
              {value === REV_EMPTY ? (
                isLegal && <span className="block h-2.5 w-2.5 rounded-full bg-[#86efac]" />
              ) : (
                <span className="block h-7 w-7 rounded-full" style={{ background: bg }} />
              )}
            </button>
          );
        })}
      </div>
      <Button variant="ghost" size="sm" data-testid="reversi-reset" onClick={reset}>
        {t("games.restart")}
      </Button>
      {state.over && (
        <div
          data-testid="reversi-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t(resultKey(state.winner))}</div>
          <div className="text-fs-13">{t("games.reversi.count", { black, white })}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0} · {t("games.best")}{" "}
            {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="reversi-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
