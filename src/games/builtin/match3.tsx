// games/builtin/match3.tsx — 三消（契约 docs/games-contract.md §9，order 210）
//
// DOM 8×8 六色宝石：点两枚相邻交换，形成 ≥3 连线（横/竖）才生效并消耗一步；
// 消除 → 下落补位 → 连锁，按消除数计分（第 k 次连锁 ×k）；无可行交换自动重排。
// 30 步用完结束并记分。纯逻辑 swap / findMatches / collapse / resolveBoard 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "match3",
  titleKey: "games.match3.title",
  descKey: "games.match3.desc",
  category: "puzzle",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 210,
  width: 0,
  height: 0,
};

export const M3_SIZE = 8;
export const M3_COLORS = 6;
export const M3_MOVES = 30;
export type Rng = () => number;
export type Board = number[][];
export interface Pos {
  r: number;
  c: number;
}

const GEM_COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#ec4899"];
const GEM_GLYPHS = ["●", "▲", "■", "◆", "★", "✚"];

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

function randomColor(rng: Rng): number {
  return Math.min(M3_COLORS - 1, Math.floor(rng() * M3_COLORS));
}

/** 返回交换 a、b 两格后的新棋盘（不修改入参）。 */
export function swap(board: Board, a: Pos, b: Pos): Board {
  const next = board.map((row) => [...row]);
  const rowA = next[a.r];
  const rowB = next[b.r];
  if (!rowA || !rowB) return next;
  const av = rowA[a.c];
  const bv = rowB[b.c];
  if (av === undefined || bv === undefined) return next;
  rowA[a.c] = bv;
  rowB[b.c] = av;
  return next;
}

export function areAdjacent(a: Pos, b: Pos): boolean {
  return Math.abs(a.r - b.r) + Math.abs(a.c - b.c) === 1;
}

/** 找出所有横/竖 ≥3 连线的格（flat index，升序去重）。 */
export function findMatches(board: Board): number[] {
  const bad = new Set<number>();
  for (let r = 0; r < M3_SIZE; r++) {
    let run = 1;
    for (let c = 1; c <= M3_SIZE; c++) {
      const cur = board[r]?.[c] ?? -2;
      const prev = board[r]?.[c - 1] ?? -2;
      if (c < M3_SIZE && cur === prev && cur >= 0) run++;
      else {
        if (run >= 3 && prev >= 0) for (let k = c - run; k < c; k++) bad.add(r * M3_SIZE + k);
        run = 1;
      }
    }
  }
  for (let c = 0; c < M3_SIZE; c++) {
    let run = 1;
    for (let r = 1; r <= M3_SIZE; r++) {
      const cur = board[r]?.[c] ?? -2;
      const prev = board[r - 1]?.[c] ?? -2;
      if (r < M3_SIZE && cur === prev && cur >= 0) run++;
      else {
        if (run >= 3 && prev >= 0) for (let k = r - run; k < r; k++) bad.add(k * M3_SIZE + c);
        run = 1;
      }
    }
  }
  return [...bad].sort((a, b) => a - b);
}

/** 移除 matched 格 → 同列上方宝石下落 → 顶部用随机新宝石补满。 */
export function collapse(board: Board, matched: readonly number[], rng: Rng = Math.random): Board {
  const dead = new Set(matched);
  const next = board.map((row) => [...row]);
  for (let c = 0; c < M3_SIZE; c++) {
    const col: number[] = [];
    for (let r = M3_SIZE - 1; r >= 0; r--) {
      const v = next[r]?.[c] ?? -1;
      if (v >= 0 && !dead.has(r * M3_SIZE + c)) col.push(v);
    }
    for (let r = M3_SIZE - 1, k = 0; r >= 0; r--, k++) {
      const row = next[r];
      if (!row) continue;
      row[c] = col[k] ?? randomColor(rng);
    }
  }
  return next;
}

export interface ResolveResult {
  board: Board;
  cleared: number;
  gained: number;
  chains: number;
}

/** 反复消除 → 下落补位，直到无匹配；第 k 次连锁得分为 消除数 × 10 × k。 */
export function resolveBoard(board: Board, rng: Rng = Math.random): ResolveResult {
  let current = board;
  let cleared = 0;
  let gained = 0;
  let chains = 0;
  for (let guard = 0; guard < 64; guard++) {
    const matches = findMatches(current);
    if (matches.length === 0) break;
    chains++;
    cleared += matches.length;
    gained += matches.length * 10 * chains;
    current = collapse(current, matches, rng);
  }
  return { board: current, cleared, gained, chains };
}

/** 是否存在任意一次相邻交换能形成消除。 */
export function hasPossibleMove(board: Board): boolean {
  for (let r = 0; r < M3_SIZE; r++) {
    for (let c = 0; c < M3_SIZE; c++) {
      for (const [dr, dc] of [
        [0, 1],
        [1, 0],
      ] as const) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= M3_SIZE || nc >= M3_SIZE) continue;
        if (findMatches(swap(board, { r, c }, { r: nr, c: nc })).length > 0) return true;
      }
    }
  }
  return false;
}

/** 初始棋盘：无现成三连且有可行交换（兜底为确定的无三连可玩盘面）。 */
export function createBoard(rng: Rng = Math.random): Board {
  for (let attempt = 0; attempt < 50; attempt++) {
    const board: Board = [];
    for (let r = 0; r < M3_SIZE; r++) {
      const row: number[] = [];
      for (let c = 0; c < M3_SIZE; c++) {
        let color = randomColor(rng);
        for (let tries = 0; tries < 30; tries++) {
          const twoLeft = c >= 2 && row[c - 1] === color && row[c - 2] === color;
          const twoUp = r >= 2 && board[r - 1]?.[c] === color && board[r - 2]?.[c] === color;
          if (!twoLeft && !twoUp) break;
          color = randomColor(rng);
        }
        row.push(color);
      }
      board.push(row);
    }
    if (findMatches(board).length === 0 && hasPossibleMove(board)) return board;
  }
  return Array.from({ length: M3_SIZE }, (_, r) =>
    Array.from({ length: M3_SIZE }, (_, c) => (Math.floor(r / 2) + c) % M3_COLORS)
  );
}

export interface Match3State {
  board: Board;
  score: number;
  movesLeft: number;
  over: boolean;
  selected: number | null;
}

export function createMatch3State(rng: Rng = Math.random): Match3State {
  return { board: createBoard(rng), score: 0, movesLeft: M3_MOVES, over: false, selected: null };
}

/** 点一格：选第一枚 → 点相邻格尝试交换；无效交换不扣步；成功则结算并扣 1 步。 */
export function attemptSwap(
  state: Match3State,
  index: number,
  rng: Rng = Math.random
): Match3State {
  if (state.over || index < 0 || index >= M3_SIZE * M3_SIZE) return state;
  if (state.selected === null) return { ...state, selected: index };
  if (state.selected === index) return { ...state, selected: null };
  const a: Pos = { r: Math.floor(state.selected / M3_SIZE), c: state.selected % M3_SIZE };
  const b: Pos = { r: Math.floor(index / M3_SIZE), c: index % M3_SIZE };
  if (!areAdjacent(a, b)) return { ...state, selected: index };
  const swapped = swap(state.board, a, b);
  if (findMatches(swapped).length === 0) return { ...state, selected: null };
  const res = resolveBoard(swapped, rng);
  let board = res.board;
  if (!hasPossibleMove(board)) board = createBoard(rng);
  const movesLeft = state.movesLeft - 1;
  return {
    board,
    score: state.score + res.gained,
    movesLeft,
    over: movesLeft <= 0,
    selected: null,
  };
}

export default function Match3Game({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<Match3State>(() => createMatch3State(createRng(210)));
  const stateRef = useRef<Match3State>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  const commit = useCallback(
    (next: Match3State) => {
      const cur = stateRef.current;
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.over && !cur.over) {
        setFinalScore(next.score);
        api.recordScore(next.score);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createMatch3State(createRng(seed));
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
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.over });

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="match3"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="match3-score">
          {t("games.score")} {state.score}
        </span>
        <span data-testid="match3-moves">👣 {state.movesLeft}</span>
        <span data-testid="match3-best">
          {t("games.best")} {Math.max(best, state.score)}
        </span>
      </div>
      <div
        className="grid grid-cols-8 gap-[2px] rounded-[var(--radius-md)] bg-[#1f2937] p-sp-2"
        style={{ width: 328, height: 328 }}
        data-testid="match3-board"
      >
        {state.board.flat().map((color, index) => {
          const selected = state.selected === index;
          return (
            <button
              key={index}
              type="button"
              data-testid={`match3-cell-${index}`}
              data-color={color}
              aria-pressed={selected}
              onClick={() => commit(attemptSwap(stateRef.current, index, Math.random))}
              disabled={state.over}
              className="flex items-center justify-center rounded-[4px] text-fs-13 text-black/50 transition-transform"
              style={{
                background: GEM_COLORS[color] ?? "#64748b",
                outline: selected ? "3px solid #ffffff" : "none",
                transform: selected ? "scale(0.9)" : "none",
              }}
            >
              {GEM_GLYPHS[color] ?? "●"}
            </button>
          );
        })}
      </div>
      {state.over && (
        <div
          data-testid="match3-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? state.score}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? state.score)}
          </div>
          <Button size="sm" variant="primary" data-testid="match3-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
