// games/builtin/sudoku.tsx — 数独（契约 docs/games-contract.md §9，order 200）
//
// DOM 9×9；3 题固定题库（唯一解）；点击或方向键选格，1-9 键/按钮填数，
// 0/Backspace/清除按钮清空；与解冲突标红并记失误；填满且正确即胜。
// 分数 = max(0, 5000 - seconds * 5 - mistakes * 50)。支持存档（hasSave）。

import { useCallback, useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "sudoku",
  titleKey: "games.sudoku.title",
  descKey: "games.sudoku.desc",
  category: "puzzle",
  controls: {
    up: ["ArrowUp"],
    down: ["ArrowDown"],
    left: ["ArrowLeft"],
    right: ["ArrowRight"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: true,
  order: 200,
  width: 0,
  height: 0,
};

export const SUDOKU_CELLS = 81;

export interface SudokuPuzzle {
  puzzle: string;
  solution: string;
}

/** 3 题固定题库（每题为 81 字符，0 = 空格；均由回溯生成并校验唯一解）。 */
export const SUDOKU_PUZZLES: readonly SudokuPuzzle[] = [
  {
    puzzle: "320710000095630070700090368900801053100003400070000800500307104000006035201900007",
    solution: "326718549895634271714592368942861753158273496673459812569387124487126935231945687",
  },
  {
    puzzle: "300000000000300504060287013002570009059003087837040201905600108003010690400050000",
    solution: "321495876798361524564287913142578369659123487837946251975632148283714695416859732",
  },
  {
    puzzle: "962000034000004502700003610020008905010490270305060000103006080200109057509007000",
    solution: "962581734831674592754923618427318965618495273395762841173256489286149357549837126",
  },
];

export interface SudokuState {
  puzzleIndex: number;
  values: number[];
  mistakes: number;
  elapsedMs: number;
  /** 当前选中格 0..80，-1 = 未选 */
  selected: number;
  won: boolean;
}

export function parseSudoku(text: string): number[] {
  return Array.from({ length: SUDOKU_CELLS }, (_, i) => Number(text[i] ?? "0") || 0);
}

/** 行/列/宫中有重复数字的格（flat index，升序）。 */
export function findConflicts(values: readonly number[]): number[] {
  const bad = new Set<number>();
  const check = (indices: readonly number[]): void => {
    const seen = new Map<number, number>();
    for (const i of indices) {
      const v = values[i] ?? 0;
      if (v === 0) continue;
      const prev = seen.get(v);
      if (prev === undefined) seen.set(v, i);
      else {
        bad.add(prev);
        bad.add(i);
      }
    }
  };
  for (let i = 0; i < 81; i += 9) check(Array.from({ length: 9 }, (_, k) => i + k));
  for (let i = 0; i < 9; i++) check(Array.from({ length: 9 }, (_, k) => k * 9 + i));
  for (let br = 0; br < 3; br++) {
    for (let bc = 0; bc < 3; bc++) {
      const base = br * 27 + bc * 3;
      check(Array.from({ length: 9 }, (_, k) => base + Math.floor(k / 3) * 9 + (k % 3)));
    }
  }
  return [...bad].sort((a, b) => a - b);
}

export function isCompleteSudoku(values: readonly number[], solution: readonly number[]): boolean {
  if (values.length !== SUDOKU_CELLS || solution.length !== SUDOKU_CELLS) return false;
  return values.every((v, i) => v === solution[i]);
}

export function scoreSudoku(seconds: number, mistakes: number): number {
  return Math.max(0, 5000 - seconds * 5 - mistakes * 50);
}

export function createSudokuState(puzzleIndex = 0): SudokuState {
  const n = SUDOKU_PUZZLES.length;
  const index = ((puzzleIndex % n) + n) % n;
  return {
    puzzleIndex: index,
    values: parseSudoku(SUDOKU_PUZZLES[index]?.puzzle ?? ""),
    mistakes: 0,
    elapsedMs: 0,
    selected: -1,
    won: false,
  };
}

export function selectCell(state: SudokuState, index: number): SudokuState {
  if (state.won) return state;
  return { ...state, selected: index >= 0 && index < SUDOKU_CELLS ? index : -1 };
}

export function moveSelection(
  state: SudokuState,
  dir: "up" | "down" | "left" | "right"
): SudokuState {
  if (state.won) return state;
  if (state.selected < 0) return { ...state, selected: 0 };
  const r = Math.floor(state.selected / 9);
  const c = state.selected % 9;
  const nr = dir === "up" ? (r + 8) % 9 : dir === "down" ? (r + 1) % 9 : r;
  const nc = dir === "left" ? (c + 8) % 9 : dir === "right" ? (c + 1) % 9 : c;
  return { ...state, selected: nr * 9 + nc };
}

/** 填数（0 = 清空）：题目给定格不可改；填错记一次失误；填满且全对即胜。 */
export function placeNumber(
  state: SudokuState,
  index: number,
  value: number,
  puzzle: readonly number[],
  solution: readonly number[]
): SudokuState {
  if (state.won || index < 0 || index >= SUDOKU_CELLS) return state;
  if ((puzzle[index] ?? 0) !== 0) return state;
  if (!Number.isInteger(value) || value < 0 || value > 9) return state;
  if (state.values[index] === value) return state;
  const values = [...state.values];
  values[index] = value;
  const wrong = value !== 0 && value !== solution[index];
  const mistakes = state.mistakes + (wrong ? 1 : 0);
  return { ...state, values, mistakes, won: isCompleteSudoku(values, solution) };
}

/** 存档校验：题目下标合法、棋盘 0..9、给定格与题面一致、selected 合法。 */
export function isValidSudokuState(value: unknown): value is SudokuState {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  if (typeof obj.puzzleIndex !== "number" || !Number.isInteger(obj.puzzleIndex)) return false;
  const pz = SUDOKU_PUZZLES[obj.puzzleIndex];
  if (pz === undefined) return false;
  if (!Array.isArray(obj.values) || obj.values.length !== SUDOKU_CELLS) return false;
  const clue = parseSudoku(pz.puzzle);
  for (let i = 0; i < SUDOKU_CELLS; i++) {
    const v: unknown = obj.values[i];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 9) return false;
    if ((clue[i] ?? 0) !== 0 && v !== clue[i]) return false;
  }
  const isInt = (v: unknown, min: number, max: number): boolean =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  return (
    isInt(obj.mistakes, 0, Number.MAX_SAFE_INTEGER) &&
    isInt(obj.elapsedMs, 0, Number.MAX_SAFE_INTEGER) &&
    isInt(obj.selected, -1, SUDOKU_CELLS - 1) &&
    typeof obj.won === "boolean"
  );
}

export default function SudokuGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<SudokuState>(() => {
    const saved = api.loadState<unknown>();
    return isValidSudokuState(saved) ? saved : createSudokuState(0);
  });
  const stateRef = useRef<SudokuState>(state);
  const startedRef = useRef<number | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  useEffect(() => {
    if (startedRef.current === null) startedRef.current = Date.now();
  }, []);

  useEffect(() => {
    if (state.won) return;
    const id = setInterval(() => {
      const start = startedRef.current;
      if (start === null) return;
      const elapsed = stateRef.current.elapsedMs + Date.now() - start;
      setSeconds(Math.floor(elapsed / 1000));
    }, 500);
    return () => clearInterval(id);
  }, [state.won]);

  const pz = SUDOKU_PUZZLES[state.puzzleIndex] ?? SUDOKU_PUZZLES[0];
  const puzzle = parseSudoku(pz?.puzzle ?? "");
  const solution = parseSudoku(pz?.solution ?? "");

  const setSelected = useCallback((next: SudokuState) => {
    if (next === stateRef.current) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const fill = useCallback(
    (value: number) => {
      const cur = stateRef.current;
      if (cur.won || cur.selected < 0) return;
      const curPz = SUDOKU_PUZZLES[cur.puzzleIndex];
      if (curPz === undefined) return;
      const nextRaw = placeNumber(
        cur,
        cur.selected,
        value,
        parseSudoku(curPz.puzzle),
        parseSudoku(curPz.solution)
      );
      if (nextRaw === cur) return;
      const now = Date.now();
      const start = startedRef.current ?? now;
      const elapsedMs = cur.elapsedMs + (now - start);
      startedRef.current = now;
      const next: SudokuState = { ...nextRaw, elapsedMs };
      stateRef.current = next;
      setState(next);
      if (next.won && !cur.won) {
        const totalSeconds = Math.floor(elapsedMs / 1000);
        const score = scoreSudoku(totalSeconds, next.mistakes);
        setSeconds(totalSeconds);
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
    const nextIndex = (stateRef.current.puzzleIndex + 1) % SUDOKU_PUZZLES.length;
    const fresh = createSudokuState(nextIndex);
    stateRef.current = fresh;
    startedRef.current = Date.now();
    setSeconds(0);
    setFinalScore(null);
    api.clearSave();
    setState(fresh);
  }, [api]);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "restart") {
        reset();
        return;
      }
      if (action === "up" || action === "down" || action === "left" || action === "right") {
        setSelected(moveSelection(stateRef.current, action));
        return;
      }
      if (key.length === 1 && key >= "1" && key <= "9") {
        fill(Number(key));
        return;
      }
      if (key === "0" || key === "Backspace" || key === "Delete") fill(0);
    },
    [api, fill, reset, setSelected]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.won });

  const conflicts = new Set(findConflicts(state.values));
  const liveScore = finalScore ?? scoreSudoku(seconds, state.mistakes);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="sudoku"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="sudoku-mistakes">❌ {state.mistakes}</span>
        <span data-testid="sudoku-time">⏱ {seconds}s</span>
        <span data-testid="sudoku-score">
          {t("games.score")} {liveScore}
        </span>
        <span data-testid="sudoku-best">
          {t("games.best")} {Math.max(best, liveScore)}
        </span>
      </div>
      <div
        className="grid grid-cols-9 rounded-[4px] border-2 border-[#64748b]"
        data-testid="sudoku-board"
      >
        {state.values.map((value, index) => {
          const r = Math.floor(index / 9);
          const c = index % 9;
          const given = (puzzle[index] ?? 0) !== 0;
          const wrong = value !== 0 && value !== solution[index];
          const bad = wrong || conflicts.has(index);
          const selected = state.selected === index;
          const right = c === 2 || c === 5 ? "2px solid #64748b" : "1px solid #334155";
          const bottom = r === 2 || r === 5 ? "2px solid #64748b" : "1px solid #334155";
          return (
            <button
              key={index}
              type="button"
              data-testid={`sudoku-cell-${index}`}
              data-given={given ? "true" : "false"}
              data-wrong={wrong ? "true" : "false"}
              onClick={() => setSelected(selectCell(stateRef.current, index))}
              disabled={state.won}
              className="flex h-[34px] w-[34px] items-center justify-center text-fs-15 font-semibold"
              style={{
                borderRight: c === 8 ? "none" : right,
                borderBottom: r === 8 ? "none" : bottom,
                background: selected ? "#1d4ed8" : given ? "#1e293b" : "#0f172a",
                color: selected ? "#ffffff" : bad ? "#f87171" : given ? "#cbd5e1" : "#fbbf24",
              }}
            >
              {value > 0 ? value : ""}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-sp-1">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <button
            key={n}
            type="button"
            data-testid={`sudoku-pad-${n}`}
            onClick={() => fill(n)}
            disabled={state.won || state.selected < 0}
            className="h-7 w-7 rounded-[4px] bg-[#334155] text-fs-13 text-white disabled:opacity-40"
          >
            {n}
          </button>
        ))}
        <button
          type="button"
          data-testid="sudoku-clear"
          onClick={() => fill(0)}
          disabled={state.won || state.selected < 0}
          className="h-7 rounded-[4px] bg-[#475569] px-2 text-fs-12 text-white disabled:opacity-40"
        >
          ⌫
        </button>
      </div>
      {state.won && (
        <div
          data-testid="sudoku-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="sudoku-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
