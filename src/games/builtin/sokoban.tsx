// games/builtin/sokoban.tsx — 推箱子（契约 docs/games-contract.md §9，order 190）
//
// DOM 网格；3 关固定关卡：方向键/WASD 推箱，全目标达成自动进入下一关，
// 3 关全通即胜；secondary（z）撤销一步；restart（r）重开当前关。
// 分数 = 通关累计：每关 max(0, 500 - 本关步数 * 5) 求和。支持存档（hasSave）。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "sokoban",
  titleKey: "games.sokoban.title",
  descKey: "games.sokoban.desc",
  category: "puzzle",
  controls: {
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    restart: ["r"],
    secondary: ["z"],
  },
  hasScore: true,
  hasSave: true,
  order: 190,
  width: 0,
  height: 0,
};

export type DirBox = "up" | "down" | "left" | "right";
export type SokobanRows = readonly string[];

/** 3 关固定关卡：# 墙、. 目标、$ 箱、* 箱在目标、@ 玩家、+ 玩家在目标。 */
export const SOKOBAN_LEVELS: readonly SokobanRows[] = [
  ["#######", "#     #", "# .$@ #", "#     #", "#######"],
  ["########", "#  .   #", "#  $   #", "#  @   #", "#  $   #", "#  .   #", "########"],
  ["#########", "#   #   #", "# $ # . #", "# @     #", "#   #   #", "#   #   #", "#########"],
];

export interface SokobanLevel {
  width: number;
  height: number;
  walls: boolean[];
  goals: number[];
  boxes: number[];
  player: number;
}

export interface SokobanSnapshot {
  player: number;
  boxes: number[];
  moves: number;
}

export interface SokobanState {
  level: number;
  player: number;
  boxes: number[];
  moves: number;
  history: SokobanSnapshot[];
  /** 已过关的每关得分（通关累计） */
  scores: number[];
  won: boolean;
}

export function parseLevel(rows: SokobanRows): SokobanLevel {
  const height = rows.length;
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const walls: boolean[] = [];
  const goals: number[] = [];
  const boxes: number[] = [];
  let player = 0;
  for (let r = 0; r < height; r++) {
    const row = rows[r] ?? "";
    for (let c = 0; c < width; c++) {
      const ch = row[c] ?? " ";
      const idx = r * width + c;
      walls.push(ch === "#");
      if (ch === "." || ch === "*" || ch === "+") goals.push(idx);
      if (ch === "$" || ch === "*") boxes.push(idx);
      if (ch === "@" || ch === "+") player = idx;
    }
  }
  return { width, height, walls, goals, boxes, player };
}

function neighbor(pos: number, dir: DirBox, width: number, height: number): number | null {
  const r = Math.floor(pos / width);
  const c = pos % width;
  const dr = dir === "up" ? -1 : dir === "down" ? 1 : 0;
  const dc = dir === "left" ? -1 : dir === "right" ? 1 : 0;
  const nr = r + dr;
  const nc = c + dc;
  if (nr < 0 || nr >= height || nc < 0 || nc >= width) return null;
  return nr * width + nc;
}

export function createSokobanState(level = 0): SokobanState {
  const lv = parseLevel(SOKOBAN_LEVELS[level] ?? []);
  return {
    level,
    player: lv.player,
    boxes: [...lv.boxes],
    moves: 0,
    history: [],
    scores: [],
    won: false,
  };
}

export function scoreSokobanLevel(moves: number): number {
  return Math.max(0, 500 - moves * 5);
}

export function totalSokobanScore(scores: readonly number[]): number {
  return scores.reduce((sum, s) => sum + s, 0);
}

/** 推一步：撞墙/推不动返回原 state；全目标覆盖则过关（下一关或全通胜利）。 */
export function moveSokoban(
  state: SokobanState,
  dir: DirBox,
  levels: readonly SokobanRows[] = SOKOBAN_LEVELS
): SokobanState {
  if (state.won) return state;
  const rows = levels[state.level];
  if (rows === undefined) return state;
  const lv = parseLevel(rows);
  const target = neighbor(state.player, dir, lv.width, lv.height);
  if (target === null || lv.walls[target] === true) return state;
  let boxes = state.boxes;
  if (state.boxes.includes(target)) {
    const beyond = neighbor(target, dir, lv.width, lv.height);
    if (beyond === null || lv.walls[beyond] === true || state.boxes.includes(beyond)) return state;
    boxes = state.boxes.map((b) => (b === target ? beyond : b));
  }
  const moves = state.moves + 1;
  const history = [
    ...state.history,
    { player: state.player, boxes: [...state.boxes], moves: state.moves },
  ];
  if (lv.goals.every((g) => boxes.includes(g))) {
    const scores = [...state.scores, scoreSokobanLevel(moves)];
    const nextRows = levels[state.level + 1];
    if (nextRows === undefined) {
      return { level: state.level, player: target, boxes, moves, history, scores, won: true };
    }
    const nextLevel = parseLevel(nextRows);
    return {
      level: state.level + 1,
      player: nextLevel.player,
      boxes: [...nextLevel.boxes],
      moves: 0,
      history: [],
      scores,
      won: false,
    };
  }
  return {
    level: state.level,
    player: target,
    boxes,
    moves,
    history,
    scores: state.scores,
    won: false,
  };
}

/** 撤销一步（仅当前关内；过关后历史清空）。 */
export function undoSokoban(state: SokobanState): SokobanState {
  if (state.won) return state;
  const last = state.history[state.history.length - 1];
  if (last === undefined) return state;
  return {
    ...state,
    player: last.player,
    boxes: [...last.boxes],
    moves: last.moves,
    history: state.history.slice(0, -1),
  };
}

/** 重开当前关（保留已过关得分）。 */
export function restartSokobanLevel(state: SokobanState): SokobanState {
  if (state.won) return state;
  const lv = parseLevel(SOKOBAN_LEVELS[state.level] ?? []);
  return {
    ...state,
    player: lv.player,
    boxes: [...lv.boxes],
    moves: 0,
    history: [],
  };
}

export function isValidSokobanState(value: unknown): value is SokobanState {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  const isNum = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
  const isNumArr = (v: unknown): v is number[] => Array.isArray(v) && v.every(isNum);
  const isSnap = (v: unknown): boolean => {
    if (typeof v !== "object" || v === null) return false;
    const s = v as Record<string, unknown>;
    return isNum(s.player) && isNumArr(s.boxes) && isNum(s.moves);
  };
  if (!isNum(obj.level) || obj.level >= SOKOBAN_LEVELS.length) return false;
  if (!isNum(obj.player) || !isNumArr(obj.boxes) || !isNum(obj.moves)) return false;
  if (!Array.isArray(obj.history) || !obj.history.every(isSnap)) return false;
  return isNumArr(obj.scores) && typeof obj.won === "boolean";
}

function cellText(wall: boolean, box: boolean, goal: boolean, player: boolean): string {
  if (wall) return "";
  if (box) return goal ? "✅" : "📦";
  if (player) return "🧑";
  return goal ? "·" : "";
}

export default function SokobanGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<SokobanState>(() => {
    const saved = api.loadState<unknown>();
    return isValidSokobanState(saved) ? saved : createSokobanState(0);
  });
  const stateRef = useRef<SokobanState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(() =>
    state.won ? totalSokobanScore(state.scores) : null
  );

  const commit = useCallback(
    (next: SokobanState) => {
      const cur = stateRef.current;
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.won && !cur.won) {
        const score = totalSokobanScore(next.scores);
        setFinalScore(score);
        api.recordScore(score);
        api.clearSave();
      } else if (!next.won) {
        api.saveState(next);
      }
    },
    [api]
  );

  const resetAll = useCallback(() => {
    const fresh = createSokobanState(0);
    stateRef.current = fresh;
    setFinalScore(null);
    api.clearSave();
    setState(fresh);
  }, [api]);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === null) return;
      const cur = stateRef.current;
      if (action === "restart") {
        commit(restartSokobanLevel(cur));
        return;
      }
      if (action === "secondary") {
        commit(undoSokoban(cur));
        return;
      }
      if (action === "up" || action === "down" || action === "left" || action === "right") {
        commit(moveSokoban(cur, action));
      }
    },
    [api, commit]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.won });

  const lv = parseLevel(SOKOBAN_LEVELS[state.level] ?? []);
  const cumulative = totalSokobanScore(state.scores);
  const shownScore = finalScore ?? cumulative;

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="sokoban"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="sokoban-level">
          {state.level + 1}/{SOKOBAN_LEVELS.length}
        </span>
        <span data-testid="sokoban-moves">👣 {state.moves}</span>
        <span data-testid="sokoban-score">
          {t("games.score")} {shownScore}
        </span>
        <span data-testid="sokoban-best">
          {t("games.best")} {Math.max(best, shownScore)}
        </span>
        <Button
          size="sm"
          variant="ghost"
          data-testid="sokoban-undo"
          disabled={state.won || state.history.length === 0}
          onClick={() => commit(undoSokoban(stateRef.current))}
        >
          ↩
        </Button>
      </div>
      <div
        className="grid gap-[2px] rounded-[var(--radius-sm)] bg-[#0f172a] p-sp-1"
        style={{ gridTemplateColumns: `repeat(${lv.width}, 40px)` }}
        data-testid="sokoban-board"
      >
        {lv.walls.map((wall, index) => {
          const box = state.boxes.includes(index);
          const goal = lv.goals.includes(index);
          const player = state.player === index;
          const background = wall ? "#334155" : goal ? "#78350f" : "#e2e8f0";
          return (
            <div
              key={index}
              data-testid={`sokoban-cell-${index}`}
              className="flex h-[40px] w-[40px] items-center justify-center rounded-[4px] text-fs-18"
              style={{ background, color: "#78350f" }}
            >
              {cellText(wall, box, goal, player)}
            </div>
          );
        })}
      </div>
      {state.won && (
        <div
          data-testid="sokoban-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="sokoban-restart" onClick={resetAll}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
