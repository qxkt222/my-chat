// games/builtin/maze.tsx — 迷宫（契约 docs/games-contract.md §9，order 180）
//
// DOM 11×11 网格迷宫：DFS 随机生成（必然连通）；方向键/WASD 走一步；
// 从左上角走到右下角出口即胜；分数 = max(0, 1500 - steps * 5)。
// 纯逻辑 generateMaze / canMoveInMaze / moveInMaze / scoreMaze 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "maze",
  titleKey: "games.maze.title",
  descKey: "games.maze.desc",
  category: "puzzle",
  controls: {
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 180,
  width: 0,
  height: 0,
};

export const MAZE_SIZE = 11;
export type Rng = () => number;
export type DirMaze = "up" | "down" | "left" | "right";

/** walls[i] 位掩码：1 上、2 右、4 下、8 左（置位 = 有墙）。 */
export const WALL_UP = 1;
export const WALL_RIGHT = 2;
export const WALL_DOWN = 4;
export const WALL_LEFT = 8;
const ALL_WALLS = 15;

export interface Maze {
  size: number;
  walls: number[];
}

export interface MazeState {
  maze: Maze;
  /** 当前所在格（flat index） */
  pos: number;
  steps: number;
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

/** DFS 随机生成 size×size 的完美迷宫（从 0 号格出发，所有格连通）。 */
export function generateMaze(rng: Rng = Math.random, size = MAZE_SIZE): Maze {
  const total = size * size;
  const walls = Array.from({ length: total }, () => ALL_WALLS);
  const visited = Array.from({ length: total }, () => false);
  const stack: number[] = [0];
  visited[0] = true;
  while (stack.length > 0) {
    const cur = stack[stack.length - 1];
    if (cur === undefined) break;
    const r = Math.floor(cur / size);
    const c = cur % size;
    const neighbors: Array<{ idx: number; bit: number; back: number }> = [];
    if (r > 0) neighbors.push({ idx: cur - size, bit: WALL_UP, back: WALL_DOWN });
    if (c < size - 1) neighbors.push({ idx: cur + 1, bit: WALL_RIGHT, back: WALL_LEFT });
    if (r < size - 1) neighbors.push({ idx: cur + size, bit: WALL_DOWN, back: WALL_UP });
    if (c > 0) neighbors.push({ idx: cur - 1, bit: WALL_LEFT, back: WALL_RIGHT });
    const open = neighbors.filter((n) => !visited[n.idx]);
    if (open.length === 0) {
      stack.pop();
      continue;
    }
    const pick = open[Math.min(open.length - 1, Math.floor(rng() * open.length))];
    if (pick === undefined) {
      stack.pop();
      continue;
    }
    walls[cur] = (walls[cur] ?? ALL_WALLS) & ~pick.bit;
    walls[pick.idx] = (walls[pick.idx] ?? ALL_WALLS) & ~pick.back;
    visited[pick.idx] = true;
    stack.push(pick.idx);
  }
  return { size, walls };
}

/** 从 pos 朝 dir 是否可走（边界 + 无墙）。 */
export function canMoveInMaze(maze: Maze, pos: number, dir: DirMaze): boolean {
  const { size, walls } = maze;
  const r = Math.floor(pos / size);
  const c = pos % size;
  const wall = walls[pos] ?? ALL_WALLS;
  if (dir === "up") return r > 0 && (wall & WALL_UP) === 0;
  if (dir === "down") return r < size - 1 && (wall & WALL_DOWN) === 0;
  if (dir === "left") return c > 0 && (wall & WALL_LEFT) === 0;
  return c < size - 1 && (wall & WALL_RIGHT) === 0;
}

/** 走一步：被墙挡住返回原 state；到达右下角即胜。 */
export function moveInMaze(state: MazeState, dir: DirMaze): MazeState {
  if (state.won) return state;
  if (!canMoveInMaze(state.maze, state.pos, dir)) return state;
  const size = state.maze.size;
  const delta = dir === "up" ? -size : dir === "down" ? size : dir === "left" ? -1 : 1;
  const pos = state.pos + delta;
  const steps = state.steps + 1;
  return { maze: state.maze, pos, steps, won: pos === size * size - 1 };
}

export function createMazeState(rng: Rng = Math.random, size = MAZE_SIZE): MazeState {
  return { maze: generateMaze(rng, size), pos: 0, steps: 0, won: false };
}

export function scoreMaze(steps: number): number {
  return Math.max(0, 1500 - steps * 5);
}

function cellBorder(wall: number, bit: number, edge: string): string {
  return `2px solid ${(wall & bit) !== 0 ? edge : "transparent"}`;
}

export default function MazeGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<MazeState>(() => createMazeState(createRng(180)));
  const stateRef = useRef<MazeState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  const commit = useCallback(
    (next: MazeState) => {
      const cur = stateRef.current;
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.won && !cur.won) {
        const score = scoreMaze(next.steps);
        setFinalScore(score);
        api.recordScore(score);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createMazeState(createRng(seed));
    stateRef.current = fresh;
    setFinalScore(null);
    setState(fresh);
  }, []);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === null) return;
      if (action === "restart") {
        reset();
        return;
      }
      if (action === "up" || action === "down" || action === "left" || action === "right") {
        commit(moveInMaze(stateRef.current, action));
      }
    },
    [api, commit, reset]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.won });

  const exitPos = state.maze.size * state.maze.size - 1;
  const liveScore = scoreMaze(state.steps);
  const shownScore = finalScore ?? liveScore;

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="maze"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="maze-steps">👣 {state.steps}</span>
        <span data-testid="maze-score">
          {t("games.score")} {shownScore}
        </span>
        <span data-testid="maze-best">
          {t("games.best")} {Math.max(best, shownScore)}
        </span>
      </div>
      <div
        className="grid gap-0 rounded-[var(--radius-sm)] bg-[#0f172a]"
        style={{
          gridTemplateColumns: `repeat(${state.maze.size}, 26px)`,
          width: state.maze.size * 26,
        }}
        data-testid="maze-board"
      >
        {state.maze.walls.map((wall, index) => {
          const isPlayer = index === state.pos;
          const isExit = index === exitPos;
          const isStart = index === 0;
          return (
            <div
              key={index}
              data-testid={`maze-cell-${index}`}
              className="flex items-center justify-center text-fs-12"
              style={{
                width: 26,
                height: 26,
                background: isExit
                  ? "#065f46"
                  : isPlayer
                    ? "#1d4ed8"
                    : isStart
                      ? "#334155"
                      : "#0f172a",
                borderTop: cellBorder(wall, WALL_UP, "#64748b"),
                borderRight: cellBorder(wall, WALL_RIGHT, "#64748b"),
                borderBottom: cellBorder(wall, WALL_DOWN, "#64748b"),
                borderLeft: cellBorder(wall, WALL_LEFT, "#64748b"),
              }}
            >
              {isPlayer ? "🧑" : isExit ? "🏁" : ""}
            </div>
          );
        })}
      </div>
      {state.won && (
        <div
          data-testid="maze-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="maze-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
