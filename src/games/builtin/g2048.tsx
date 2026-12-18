// games/builtin/g2048.tsx — 2048（契约 docs/games-contract.md §9，order 20）
//
// DOM 4×4 棋盘：方向键/WASD 滑动合并；随机生成 2（90%）/4（10%）；
// 无可行移动结束；达到 2048 胜利但可继续。纯逻辑 slide / move 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "g2048",
  titleKey: "games.g2048.title",
  descKey: "games.g2048.desc",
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
  order: 20,
  width: 0,
  height: 0,
};

export const SIZE_2048 = 4;
const WIN_VALUE = 2048;
export type Dir2048 = "up" | "down" | "left" | "right";
export type Grid2048 = number[][];
export type Rng = () => number;

export interface State2048 {
  grid: Grid2048;
  score: number;
  over: boolean;
  won: boolean;
}

export interface SlideResult {
  row: number[];
  gained: number;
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

export function emptyGrid(): Grid2048 {
  return Array.from({ length: SIZE_2048 }, () => [0, 0, 0, 0]);
}

/** 一行向左滑动：压缩 → 相邻同值合并（每格只合并一次）→ 补零。 */
export function slide(row: readonly number[]): SlideResult {
  const nums = row.filter((v) => v !== 0);
  const out: number[] = [];
  let gained = 0;
  for (let i = 0; i < nums.length; i++) {
    const cur = nums[i] ?? 0;
    const next = nums[i + 1];
    if (next !== undefined && next === cur) {
      const merged = cur * 2;
      out.push(merged);
      gained += merged;
      i++;
    } else {
      out.push(cur);
    }
  }
  while (out.length < SIZE_2048) out.push(0);
  return { row: out.slice(0, SIZE_2048), gained };
}

function transpose(grid: Grid2048): Grid2048 {
  return grid.map((row, r) => row.map((_, c) => grid[c]?.[r] ?? 0));
}

function reverseRows(grid: Grid2048): Grid2048 {
  return grid.map((row) => [...row].reverse());
}

function sameGrid(a: Grid2048, b: Grid2048): boolean {
  for (let r = 0; r < SIZE_2048; r++) {
    for (let c = 0; c < SIZE_2048; c++) {
      if ((a[r]?.[c] ?? 0) !== (b[r]?.[c] ?? 0)) return false;
    }
  }
  return true;
}

function slideLeft(grid: Grid2048): { grid: Grid2048; gained: number } {
  let gained = 0;
  const next = grid.map((row) => {
    const res = slide(row);
    gained += res.gained;
    return res.row;
  });
  return { grid: next, gained };
}

/** 在随机空格生成 2（90%）或 4（10%）；满盘返回原 grid。 */
export function addRandomTile(grid: Grid2048, rng: Rng): Grid2048 {
  const empties: Array<{ r: number; c: number }> = [];
  for (let r = 0; r < SIZE_2048; r++) {
    for (let c = 0; c < SIZE_2048; c++) {
      if ((grid[r]?.[c] ?? 0) === 0) empties.push({ r, c });
    }
  }
  if (empties.length === 0) return grid;
  const pos = empties[Math.min(empties.length - 1, Math.floor(rng() * empties.length))];
  if (!pos) return grid;
  const value = rng() < 0.9 ? 2 : 4;
  return grid.map((row, r) => row.map((v, c) => (r === pos.r && c === pos.c ? value : v)));
}

export function hasWon(grid: Grid2048): boolean {
  return grid.some((row) => row.some((v) => v >= WIN_VALUE));
}

/** 是否还有空格或可合并的相邻格。 */
export function canMove(grid: Grid2048): boolean {
  for (let r = 0; r < SIZE_2048; r++) {
    for (let c = 0; c < SIZE_2048; c++) {
      const v = grid[r]?.[c] ?? 0;
      if (v === 0) return true;
      if (c + 1 < SIZE_2048 && (grid[r]?.[c + 1] ?? 0) === v) return true;
      if (r + 1 < SIZE_2048 && (grid[r + 1]?.[c] ?? 0) === v) return true;
    }
  }
  return false;
}

export function createInitialState(rng: Rng = Math.random): State2048 {
  let grid = emptyGrid();
  grid = addRandomTile(grid, rng);
  grid = addRandomTile(grid, rng);
  return { grid, score: 0, over: false, won: false };
}

/** 朝 dir 滑动一次；棋盘没变时返回原 state（不生成新块）。 */
export function move(state: State2048, dir: Dir2048, rng: Rng = Math.random): State2048 {
  if (state.over) return state;
  let working = state.grid;
  if (dir === "right") working = reverseRows(working);
  if (dir === "up" || dir === "down") working = transpose(working);
  if (dir === "down") working = reverseRows(working);
  const res = slideLeft(working);
  let out = res.grid;
  if (dir === "down") out = reverseRows(out);
  if (dir === "up" || dir === "down") out = transpose(out);
  if (dir === "right") out = reverseRows(out);
  if (sameGrid(out, state.grid)) return state;
  const grid = addRandomTile(out, rng);
  return {
    grid,
    score: state.score + res.gained,
    won: state.won || hasWon(grid),
    over: !canMove(grid),
  };
}

function isRow(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === SIZE_2048 &&
    value.every((cell: unknown) => typeof cell === "number" && Number.isFinite(cell) && cell >= 0)
  );
}

/** 存档形状校验（loadState 返回 unknown）。 */
export function isValidState(value: unknown): value is State2048 {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.score === "number" &&
    Number.isFinite(obj.score) &&
    typeof obj.over === "boolean" &&
    typeof obj.won === "boolean" &&
    Array.isArray(obj.grid) &&
    obj.grid.length === SIZE_2048 &&
    obj.grid.every(isRow)
  );
}

function tileStyle(value: number): { background: string; color: string } {
  switch (value) {
    case 0:
      return { background: "#1f2937", color: "#94a3b8" };
    case 2:
      return { background: "#eee4da", color: "#1f2937" };
    case 4:
      return { background: "#ede0c8", color: "#1f2937" };
    case 8:
      return { background: "#f2b179", color: "#f8fafc" };
    case 16:
      return { background: "#f59563", color: "#f8fafc" };
    case 32:
      return { background: "#f67c5f", color: "#f8fafc" };
    case 64:
      return { background: "#f65e3b", color: "#f8fafc" };
    case 128:
      return { background: "#edcf72", color: "#f8fafc" };
    case 256:
      return { background: "#edcc61", color: "#f8fafc" };
    case 512:
      return { background: "#edc850", color: "#f8fafc" };
    default:
      return { background: "#3c3a32", color: "#f8fafc" };
  }
}

export default function G2048Game({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<State2048>(() => {
    const saved = api.loadState<unknown>();
    return isValidState(saved) ? saved : createInitialState(createRng(2048));
  });
  const stateRef = useRef<State2048>(state);
  const recordedWinRef = useRef(false);
  const recordedOverRef = useRef(false);

  const applyDir = useCallback(
    (dir: Dir2048) => {
      const cur = stateRef.current;
      if (cur.over || cur.won) return;
      const next = move(cur, dir, Math.random);
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.over) {
        if (!recordedOverRef.current) {
          recordedOverRef.current = true;
          api.recordScore(next.score);
        }
        api.clearSave();
        return;
      }
      if (next.won && !cur.won && !recordedWinRef.current) {
        recordedWinRef.current = true;
        api.recordScore(next.score);
      }
      api.saveState(next);
    },
    [api]
  );

  const continueGame = useCallback(() => {
    const cur = stateRef.current;
    if (!cur.won) return;
    const next: State2048 = { ...cur, won: false };
    stateRef.current = next;
    setState(next);
    api.saveState(next);
  }, [api]);

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createInitialState(createRng(seed));
    stateRef.current = fresh;
    recordedWinRef.current = false;
    recordedOverRef.current = false;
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
        applyDir(action);
      }
    },
    [api, applyDir, reset]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.over });

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="g2048"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="g2048-score">
          {t("games.score")} {state.score}
        </span>
        <span data-testid="g2048-best">
          {t("games.best")} {Math.max(best, state.score)}
        </span>
      </div>
      <div
        className="grid grid-cols-4 gap-sp-2 rounded-[var(--radius-md)] bg-[#1f2937] p-sp-2"
        style={{ width: 320, height: 320 }}
        data-testid="g2048-board"
      >
        {state.grid.flat().map((value, index) => (
          <div
            key={index}
            className="flex items-center justify-center rounded-[var(--radius-sm)] text-fs-18 font-bold"
            style={tileStyle(value)}
            data-testid={`g2048-cell-${index}`}
            data-value={value}
          >
            {value > 0 ? value : ""}
          </div>
        ))}
      </div>
      {state.over && (
        <div
          data-testid="g2048-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
          <div className="text-fs-13">
            {t("games.score")} {state.score}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, state.score)}
          </div>
          <Button size="sm" variant="primary" data-testid="g2048-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
      {state.won && !state.over && (
        <div
          data-testid="g2048-won"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆 2048</div>
          <div className="text-fs-13">
            {t("games.score")} {state.score}
          </div>
          <div className="flex items-center gap-sp-2">
            <Button size="sm" variant="primary" data-testid="g2048-continue" onClick={continueGame}>
              {t("games.action.confirm")}
            </Button>
            <Button size="sm" variant="ghost" data-testid="g2048-won-restart" onClick={reset}>
              {t("games.restart")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
