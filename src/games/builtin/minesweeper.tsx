// games/builtin/minesweeper.tsx — 扫雷（契约 docs/games-contract.md §9，order 50）
//
// DOM 9×9 / 10 雷：首击安全（首击后才布雷且点开区域）；左键翻开（0 自动扩散）、
// 右键或 flag 键标记；翻开全部非雷格胜利，踩雷结束。分数 = max(0, 999 - seconds)。
// 支持存档（hasSave）。纯逻辑 placeMines / revealCell / toggleFlag 导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "minesweeper",
  titleKey: "games.minesweeper.title",
  descKey: "games.minesweeper.desc",
  category: "puzzle",
  controls: { flag: ["f"], restart: ["r"] },
  hasScore: true,
  hasSave: true,
  order: 50,
  width: 0,
  height: 0,
};

export const MS_SIZE = 9;
export const MS_MINES = 10;
export const MS_CELLS = MS_SIZE * MS_SIZE;
const NUMBER_COLORS: Record<number, string> = {
  1: "#1d4ed8",
  2: "#15803d",
  3: "#b91c1c",
  4: "#6d28d9",
  5: "#9a3412",
  6: "#0e7490",
  7: "#1f2937",
  8: "#475569",
};

export type Rng = () => number;

export interface MsCell {
  mine: boolean;
  revealed: boolean;
  flagged: boolean;
  adjacent: number;
}

export interface MinesweeperState {
  cells: MsCell[];
  started: boolean;
  over: boolean;
  won: boolean;
  revealedCount: number;
  elapsedMs: number;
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

function neighborsOf(index: number): number[] {
  const row = Math.floor(index / MS_SIZE);
  const col = index % MS_SIZE;
  const out: number[] = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = row + dr;
      const nc = col + dc;
      if (nr < 0 || nr >= MS_SIZE || nc < 0 || nc >= MS_SIZE) continue;
      out.push(nr * MS_SIZE + nc);
    }
  }
  return out;
}

export function createEmptyState(): MinesweeperState {
  return {
    cells: Array.from({ length: MS_CELLS }, () => ({
      mine: false,
      revealed: false,
      flagged: false,
      adjacent: 0,
    })),
    started: false,
    over: false,
    won: false,
    revealedCount: 0,
    elapsedMs: 0,
  };
}

/** 首次点击后布雷：safeIndex 及其相邻格不埋雷，并计算每格邻雷数。 */
export function placeMines(state: MinesweeperState, safeIndex: number, rng: Rng): MinesweeperState {
  if (state.started) return state;
  const safe = new Set<number>([safeIndex, ...neighborsOf(safeIndex)]);
  const candidates: number[] = [];
  for (let i = 0; i < MS_CELLS; i++) {
    if (!safe.has(i)) candidates.push(i);
  }
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    const a = candidates[i];
    const b = candidates[j];
    if (a !== undefined && b !== undefined) {
      candidates[i] = b;
      candidates[j] = a;
    }
  }
  const mineSet = new Set(candidates.slice(0, Math.min(MS_MINES, candidates.length)));
  const cells = state.cells.map((cell, i) => ({ ...cell, mine: mineSet.has(i) }));
  for (let i = 0; i < MS_CELLS; i++) {
    const cell = cells[i];
    if (!cell) continue;
    let adjacent = 0;
    for (const n of neighborsOf(i)) {
      if (mineSet.has(n)) adjacent++;
    }
    cells[i] = { ...cell, adjacent };
  }
  return { ...state, cells, started: true };
}

/** 翻开一格：首次翻开先布雷；踩雷结束；0 格自动扩散；差一格赢则胜利。 */
export function revealCell(
  state: MinesweeperState,
  index: number,
  rng: Rng = Math.random
): MinesweeperState {
  if (state.over) return state;
  const target = state.cells[index];
  if (!target || target.flagged || target.revealed) return state;

  const base = placeMines(state, index, rng);
  const cells = base.cells.map((cell) => ({ ...cell }));
  const start = cells[index];
  if (!start) return state;

  if (start.mine) {
    for (const cell of cells) {
      if (cell.mine) cell.revealed = true;
    }
    const revealedCount = cells.filter((cell) => cell.revealed).length;
    return { ...base, cells, revealedCount, over: true, won: false };
  }

  const queue: number[] = [index];
  let revealedCount = base.revealedCount;
  while (queue.length > 0) {
    const cur = queue.pop();
    if (cur === undefined) break;
    const cell = cells[cur];
    if (!cell || cell.revealed || cell.flagged || cell.mine) continue;
    cell.revealed = true;
    revealedCount++;
    if (cell.adjacent === 0) {
      for (const n of neighborsOf(cur)) {
        const nb = cells[n];
        if (nb && !nb.revealed && !nb.flagged && !nb.mine) queue.push(n);
      }
    }
  }

  const won = revealedCount >= MS_CELLS - MS_MINES;
  return { ...base, cells, revealedCount, won, over: won };
}

/** 切换旗标（已翻开/已结束的格不可标记）。 */
export function toggleFlag(state: MinesweeperState, index: number): MinesweeperState {
  if (state.over) return state;
  const cell = state.cells[index];
  if (!cell || cell.revealed) return state;
  const cells = state.cells.map((c, i) => (i === index ? { ...c, flagged: !c.flagged } : c));
  return { ...state, cells };
}

export function countFlags(state: MinesweeperState): number {
  return state.cells.filter((cell) => cell.flagged).length;
}

export function scoreMinesweeper(seconds: number): number {
  return Math.max(0, 999 - seconds);
}

function isCell(value: unknown): value is MsCell {
  if (typeof value !== "object" || value === null) return false;
  const cell = value as Record<string, unknown>;
  return (
    typeof cell.mine === "boolean" &&
    typeof cell.revealed === "boolean" &&
    typeof cell.flagged === "boolean" &&
    typeof cell.adjacent === "number"
  );
}

/** 存档形状校验（loadState 返回 unknown）。 */
export function isValidState(value: unknown): value is MinesweeperState {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    Array.isArray(obj.cells) &&
    obj.cells.length === MS_CELLS &&
    obj.cells.every(isCell) &&
    typeof obj.started === "boolean" &&
    typeof obj.over === "boolean" &&
    typeof obj.won === "boolean" &&
    typeof obj.revealedCount === "number" &&
    typeof obj.elapsedMs === "number"
  );
}

function cellText(cell: MsCell): string {
  if (cell.revealed) {
    if (cell.mine) return "💣";
    return cell.adjacent > 0 ? String(cell.adjacent) : "";
  }
  return cell.flagged ? "🚩" : "";
}

export default function MinesweeperGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<MinesweeperState>(() => {
    const saved = api.loadState<unknown>();
    return isValidState(saved) ? saved : createEmptyState();
  });
  const stateRef = useRef<MinesweeperState>(state);
  const tickStartRef = useRef<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(() => Math.floor(state.elapsedMs / 1000));
  const [finalScore, setFinalScore] = useState<number | null>(null);

  // 读档继续：首个动作后需要从当前时刻累计用时
  useEffect(() => {
    if (stateRef.current.started && !stateRef.current.over && tickStartRef.current === null) {
      tickStartRef.current = Date.now();
    }
  }, []);

  useEffect(() => {
    if (!state.started || state.over) return;
    const id = setInterval(() => {
      const startedAt = tickStartRef.current;
      if (startedAt === null) return;
      setSeconds(Math.floor((stateRef.current.elapsedMs + Date.now() - startedAt) / 1000));
    }, 500);
    return () => clearInterval(id);
  }, [state.started, state.over]);

  const commit = useCallback(
    (next: MinesweeperState) => {
      const cur = stateRef.current;
      if (next === cur) return;
      const now = Date.now();
      let elapsedMs = cur.elapsedMs;
      if (cur.started) {
        const startedAt = tickStartRef.current ?? now;
        elapsedMs = cur.elapsedMs + (now - startedAt);
      }
      tickStartRef.current = next.started && !next.over ? now : null;
      const withTime: MinesweeperState = { ...next, elapsedMs };
      stateRef.current = withTime;
      setState(withTime);
      const totalSeconds = Math.floor(elapsedMs / 1000);
      setSeconds(totalSeconds);
      if (withTime.over) {
        api.clearSave();
        if (withTime.won) {
          const score = scoreMinesweeper(totalSeconds);
          setFinalScore(score);
          api.recordScore(score);
        } else {
          setFinalScore(0);
        }
      } else {
        api.saveState(withTime);
      }
    },
    [api]
  );

  const revealAt = useCallback(
    (index: number) => {
      setSelected(index);
      const cur = stateRef.current;
      if (cur.over) return;
      commit(revealCell(cur, index, Math.random));
    },
    [commit]
  );

  const flagAt = useCallback(
    (index: number) => {
      const cur = stateRef.current;
      if (cur.over) return;
      commit(toggleFlag(cur, index));
    },
    [commit]
  );

  const reset = useCallback(() => {
    const fresh = createEmptyState();
    stateRef.current = fresh;
    tickStartRef.current = null;
    setSelected(null);
    setFinalScore(null);
    setSeconds(0);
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
      if (action === "flag" && selected !== null) flagAt(selected);
    },
    [api, flagAt, reset, selected]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.over });

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="minesweeper"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="ms-flags">
          🚩 {countFlags(state)}/{MS_MINES}
        </span>
        <span data-testid="ms-time">⏱ {seconds}s</span>
        <span data-testid="ms-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div
        className="grid gap-[2px]"
        style={{ gridTemplateColumns: `repeat(${MS_SIZE}, 30px)` }}
        data-testid="ms-board"
      >
        {state.cells.map((cell, index) => {
          const open = cell.revealed;
          const background = open
            ? cell.mine
              ? "#dc2626"
              : "#e2e8f0"
            : cell.flagged
              ? "#92400e"
              : "#475569";
          const color = !open
            ? "#f8fafc"
            : cell.mine
              ? "#f8fafc"
              : (NUMBER_COLORS[cell.adjacent] ?? "#1f2937");
          return (
            <button
              key={index}
              type="button"
              data-testid={`ms-cell-${index}`}
              data-revealed={open ? "true" : "false"}
              data-flagged={cell.flagged ? "true" : "false"}
              className="flex h-[30px] w-[30px] items-center justify-center rounded-[4px] text-fs-13 font-bold"
              style={{ background, color }}
              disabled={state.over}
              onClick={() => revealAt(index)}
              onContextMenu={(e) => {
                e.preventDefault();
                flagAt(index);
              }}
            >
              {cellText(cell)}
            </button>
          );
        })}
      </div>
      {state.over && (
        <div
          data-testid="ms-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{state.won ? "🏆" : t("games.gameOver")}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="ms-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
