// games/builtin/fifteen.tsx — 数字华容道（契约 docs/games-contract.md §9，order 160）
//
// DOM 4×4 滑块（1..15 + 空格）：方向键/WASD 或点击相邻块滑入空格；
// 还原 1..15 顺序即胜；分数 = max(0, 2000 - moves * 10)。
// 支持存档（hasSave）。纯逻辑 createFifteenState / slideTile / slideDir / scoreFifteen 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "fifteen",
  titleKey: "games.fifteen.title",
  descKey: "games.fifteen.desc",
  category: "puzzle",
  controls: {
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: true,
  order: 160,
  width: 0,
  height: 0,
};

export const FIFTEEN_SIZE = 4;
export const FIFTEEN_CELLS = FIFTEEN_SIZE * FIFTEEN_SIZE;
export type Rng = () => number;
export type Dir15 = "up" | "down" | "left" | "right";

export interface FifteenState {
  /** 16 格，0 表示空格 */
  board: number[];
  moves: number;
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

export function createSolvedBoard(): number[] {
  return [...Array.from({ length: FIFTEEN_CELLS - 1 }, (_, i) => i + 1), 0];
}

export function isSolvedBoard(board: readonly number[]): boolean {
  if (board.length !== FIFTEEN_CELLS) return false;
  return board.every((v, i) => (i === FIFTEEN_CELLS - 1 ? v === 0 : v === i + 1));
}

function swapCells(board: readonly number[], a: number, b: number): number[] {
  const next = [...board];
  const x = next[a];
  const y = next[b];
  if (x === undefined || y === undefined) return next;
  next[a] = y;
  next[b] = x;
  return next;
}

/** 该格是否与空格上下左右相邻（相邻才可滑入）。 */
export function canSlide(board: readonly number[], index: number): boolean {
  const blank = board.indexOf(0);
  if (blank < 0 || index < 0 || index >= FIFTEEN_CELLS || index === blank) return false;
  const br = Math.floor(blank / FIFTEEN_SIZE);
  const bc = blank % FIFTEEN_SIZE;
  const r = Math.floor(index / FIFTEEN_SIZE);
  const c = index % FIFTEEN_SIZE;
  return Math.abs(r - br) + Math.abs(c - bc) === 1;
}

/** 点击一个格子：与空格相邻则滑入，步数 +1；还原即胜。 */
export function slideTile(state: FifteenState, index: number): FifteenState {
  if (state.won || !canSlide(state.board, index)) return state;
  const blank = state.board.indexOf(0);
  const board = swapCells(state.board, blank, index);
  const moves = state.moves + 1;
  return { board, moves, won: isSolvedBoard(board) };
}

/**
 * 方向键：把该方向上的相邻块滑入空格（空格朝反方向移动）。
 * 例如 ArrowUp 表示空格下方的那块向上滑。
 */
export function slideDir(state: FifteenState, dir: Dir15): FifteenState {
  if (state.won) return state;
  const blank = state.board.indexOf(0);
  if (blank < 0) return state;
  const r = Math.floor(blank / FIFTEEN_SIZE);
  const c = blank % FIFTEEN_SIZE;
  const dr = dir === "up" ? 1 : dir === "down" ? -1 : 0;
  const dc = dir === "left" ? 1 : dir === "right" ? -1 : 0;
  const nr = r + dr;
  const nc = c + dc;
  if (nr < 0 || nr >= FIFTEEN_SIZE || nc < 0 || nc >= FIFTEEN_SIZE) return state;
  return slideTile(state, nr * FIFTEEN_SIZE + nc);
}

/** 从还原态随机走 walk 步生成可解初始局面（保证非已还原）。 */
export function createFifteenState(rng: Rng = Math.random, walk = 120): FifteenState {
  let board = createSolvedBoard();
  let blank = FIFTEEN_CELLS - 1;
  let prev = -1;
  for (let i = 0; i < walk; i++) {
    const r = Math.floor(blank / FIFTEEN_SIZE);
    const c = blank % FIFTEEN_SIZE;
    const opts: number[] = [];
    if (r > 0) opts.push(blank - FIFTEEN_SIZE);
    if (r < FIFTEEN_SIZE - 1) opts.push(blank + FIFTEEN_SIZE);
    if (c > 0) opts.push(blank - 1);
    if (c < FIFTEEN_SIZE - 1) opts.push(blank + 1);
    const filtered = opts.filter((v) => v !== prev);
    const pick =
      filtered[Math.min(filtered.length - 1, Math.floor(rng() * filtered.length))] ?? blank;
    board = swapCells(board, blank, pick);
    prev = blank;
    blank = pick;
  }
  if (isSolvedBoard(board)) {
    const neighbor = blank >= FIFTEEN_SIZE ? blank - FIFTEEN_SIZE : blank + FIFTEEN_SIZE;
    board = swapCells(board, blank, neighbor);
  }
  return { board, moves: 0, won: false };
}

export function scoreFifteen(moves: number): number {
  return Math.max(0, 2000 - moves * 10);
}

/** 存档形状校验：0..15 各出现一次，moves 为非负有限数，won 为布尔。 */
export function isValidFifteenState(value: unknown): value is FifteenState {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  if (!Array.isArray(obj.board) || obj.board.length !== FIFTEEN_CELLS) return false;
  const nums = obj.board.filter(
    (v: unknown): v is number => typeof v === "number" && Number.isInteger(v)
  );
  if (nums.length !== FIFTEEN_CELLS) return false;
  const sorted = [...nums].sort((a, b) => a - b);
  if (!sorted.every((v, i) => v === i)) return false;
  return (
    typeof obj.moves === "number" &&
    Number.isFinite(obj.moves) &&
    obj.moves >= 0 &&
    typeof obj.won === "boolean"
  );
}

export default function FifteenGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<FifteenState>(() => {
    const saved = api.loadState<unknown>();
    return isValidFifteenState(saved) ? saved : createFifteenState(createRng(160));
  });
  const stateRef = useRef<FifteenState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(() =>
    state.won ? scoreFifteen(state.moves) : null
  );

  const commit = useCallback(
    (next: FifteenState) => {
      const cur = stateRef.current;
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.won && !cur.won) {
        const score = scoreFifteen(next.moves);
        setFinalScore(score);
        api.recordScore(score);
        api.clearSave();
      } else if (!next.won) {
        api.saveState(next);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createFifteenState(createRng(seed));
    stateRef.current = fresh;
    setFinalScore(null);
    api.clearSave();
    setState(fresh);
  }, [api]);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === null) return;
      if (action === "restart") {
        reset();
        return;
      }
      if (action === "up" || action === "down" || action === "left" || action === "right") {
        commit(slideDir(stateRef.current, action));
      }
    },
    [api, commit, reset]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.won });

  const liveScore = scoreFifteen(state.moves);
  const shownScore = finalScore ?? liveScore;

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="fifteen"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="fifteen-moves">👣 {state.moves}</span>
        <span data-testid="fifteen-score">
          {t("games.score")} {shownScore}
        </span>
        <span data-testid="fifteen-best">
          {t("games.best")} {Math.max(best, shownScore)}
        </span>
      </div>
      <div
        className="grid grid-cols-4 gap-sp-2 rounded-[var(--radius-md)] bg-[#1f2937] p-sp-2"
        style={{ width: 320, height: 320 }}
        data-testid="fifteen-board"
      >
        {state.board.map((value, index) => {
          const correct = value > 0 && value === index + 1;
          return (
            <button
              key={index}
              type="button"
              data-testid={`fifteen-cell-${index}`}
              data-value={value}
              onClick={() => commit(slideTile(stateRef.current, index))}
              disabled={state.won || value === 0}
              className="flex items-center justify-center rounded-[var(--radius-sm)] text-fs-18 font-bold transition-colors"
              style={{
                background: value === 0 ? "#1f2937" : correct ? "#86efac" : "#f2b179",
                color: value === 0 ? "transparent" : "#1f2937",
              }}
            >
              {value > 0 ? value : ""}
            </button>
          );
        })}
      </div>
      {state.won && (
        <div
          data-testid="fifteen-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="fifteen-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
