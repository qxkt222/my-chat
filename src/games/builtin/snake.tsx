// games/builtin/snake.tsx — 贪吃蛇（契约 docs/games-contract.md §9，order 10）
//
// Canvas 20×20 网格：吃食物 +1 分并变长、提速；撞墙或撞自己结束。
// 纯逻辑（createInitialState / queueDir / stepSnake / spawnFood）导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import { useRafLoop } from "@/games/engine/useRafLoop";
import { clear as clearCanvas, fitCanvas } from "@/games/engine/canvas";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "snake",
  titleKey: "games.snake.title",
  descKey: "games.snake.desc",
  category: "arcade",
  controls: {
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    pause: ["Space", "p"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 10,
  width: 480,
  height: 480,
};

export const SNAKE_GRID = 20;
export const SNAKE_CELL = 24;
export const SNAKE_WIDTH = SNAKE_GRID * SNAKE_CELL;
export const SNAKE_HEIGHT = SNAKE_WIDTH;
const BASE_TICK_MS = 120;
const MIN_TICK_MS = 60;
const SPEED_STEP_MS = 3;

export type SnakeDir = "up" | "down" | "left" | "right";
export interface Cell {
  x: number;
  y: number;
}
export type Rng = () => number;

export interface SnakeState {
  snake: Cell[];
  dir: SnakeDir;
  nextDir: SnakeDir | null;
  food: Cell;
  score: number;
  tickMs: number;
  over: boolean;
  won: boolean;
}

const DELTA: Record<SnakeDir, Cell> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
const OPPOSITE: Record<SnakeDir, SnakeDir> = {
  up: "down",
  down: "up",
  left: "right",
  right: "left",
};

/** 可复现的伪随机（mulberry32），测试传入固定 seed 即可得到确定结果。 */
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

/** 在空格里随机挑一个食物；棋盘已满返回 null。 */
export function spawnFood(snake: readonly Cell[], rng: Rng): Cell | null {
  const occupied = new Set(snake.map((c) => `${c.x},${c.y}`));
  const empty: Cell[] = [];
  for (let y = 0; y < SNAKE_GRID; y++) {
    for (let x = 0; x < SNAKE_GRID; x++) {
      if (!occupied.has(`${x},${y}`)) empty.push({ x, y });
    }
  }
  if (empty.length === 0) return null;
  const index = Math.min(empty.length - 1, Math.floor(rng() * empty.length));
  return empty[index] ?? null;
}

/** 初始状态：长 3 向右，食物由 seed 决定。 */
export function createInitialState(seed = 1): SnakeState {
  const snake: Cell[] = [
    { x: 5, y: 10 },
    { x: 4, y: 10 },
    { x: 3, y: 10 },
  ];
  const food = spawnFood(snake, createRng(seed)) ?? { x: 0, y: 0 };
  return {
    snake,
    dir: "right",
    nextDir: null,
    food,
    score: 0,
    tickMs: BASE_TICK_MS,
    over: false,
    won: false,
  };
}

/** 排队转向：忽略反向与重复方向。 */
export function queueDir(state: SnakeState, dir: SnakeDir): SnakeState {
  if (state.over) return state;
  const current = state.nextDir ?? state.dir;
  if (dir === current || dir === OPPOSITE[current]) return state;
  return { ...state, nextDir: dir };
}

/** 走一步：移动、吃食物、判撞墙/撞自己。 */
export function stepSnake(state: SnakeState, rng: Rng = Math.random): SnakeState {
  if (state.over) return state;
  const head = state.snake[0];
  if (!head) return state;
  const dir = state.nextDir ?? state.dir;
  const delta = DELTA[dir];
  const nextHead: Cell = { x: head.x + delta.x, y: head.y + delta.y };
  if (nextHead.x < 0 || nextHead.y < 0 || nextHead.x >= SNAKE_GRID || nextHead.y >= SNAKE_GRID) {
    return { ...state, dir, nextDir: null, over: true };
  }
  const eating = nextHead.x === state.food.x && nextHead.y === state.food.y;
  const body = eating ? state.snake : state.snake.slice(0, -1);
  if (body.some((c) => c.x === nextHead.x && c.y === nextHead.y)) {
    return { ...state, dir, nextDir: null, over: true };
  }
  const snake = [nextHead, ...body];
  if (!eating) return { ...state, snake, dir, nextDir: null };
  const score = state.score + 1;
  const food = spawnFood(snake, rng);
  const tickMs = Math.max(MIN_TICK_MS, BASE_TICK_MS - score * SPEED_STEP_MS);
  if (food === null) {
    return { ...state, snake, dir, nextDir: null, score, tickMs, over: true, won: true };
  }
  return { ...state, snake, dir, nextDir: null, food, score, tickMs };
}

function drawSnake(ctx: CanvasRenderingContext2D, state: SnakeState): void {
  clearCanvas(ctx, SNAKE_WIDTH, SNAKE_HEIGHT, "#111827");
  ctx.strokeStyle = "#1f2937";
  ctx.lineWidth = 1;
  for (let i = 1; i < SNAKE_GRID; i++) {
    ctx.beginPath();
    ctx.moveTo(i * SNAKE_CELL, 0);
    ctx.lineTo(i * SNAKE_CELL, SNAKE_HEIGHT);
    ctx.moveTo(0, i * SNAKE_CELL);
    ctx.lineTo(SNAKE_WIDTH, i * SNAKE_CELL);
    ctx.stroke();
  }
  ctx.fillStyle = "#ef4444";
  ctx.beginPath();
  ctx.arc(
    (state.food.x + 0.5) * SNAKE_CELL,
    (state.food.y + 0.5) * SNAKE_CELL,
    SNAKE_CELL * 0.36,
    0,
    Math.PI * 2
  );
  ctx.fill();
  for (let i = 0; i < state.snake.length; i++) {
    const cell = state.snake[i];
    if (!cell) continue;
    ctx.fillStyle = i === 0 ? "#22c55e" : "#4ade80";
    ctx.fillRect(cell.x * SNAKE_CELL + 2, cell.y * SNAKE_CELL + 2, SNAKE_CELL - 4, SNAKE_CELL - 4);
  }
}

export default function SnakeGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<SnakeState>(() => createInitialState());
  const [paused, setPaused] = useState(false);
  const stateRef = useRef<SnakeState>(state);
  const rngRef = useRef<Rng>(() => Math.random());
  const accRef = useRef(0);
  const recordedRef = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    ctxRef.current = fitCanvas(canvas, SNAKE_WIDTH, SNAKE_HEIGHT);
  }, []);

  useEffect(() => {
    const ctx = ctxRef.current;
    if (ctx) drawSnake(ctx, state);
  }, [state]);

  useEffect(() => {
    if (!state.over || recordedRef.current) return;
    recordedRef.current = true;
    api.recordScore(state.score);
  }, [state.over, state.score, api]);

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createInitialState(seed);
    stateRef.current = fresh;
    rngRef.current = createRng(seed + 1);
    accRef.current = 0;
    recordedRef.current = false;
    setPaused(false);
    setState(fresh);
  }, []);

  const running = !paused && !state.over;
  useRafLoop((dt) => {
    const current = stateRef.current;
    if (current.over) return;
    accRef.current += dt;
    let next = current;
    let steps = 0;
    while (accRef.current >= next.tickMs && !next.over && steps < 8) {
      accRef.current -= next.tickMs;
      next = stepSnake(next, rngRef.current);
      steps++;
    }
    if (next !== current) {
      stateRef.current = next;
      setState(next);
    }
  }, running);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === null) return;
      if (action === "restart") {
        reset();
        return;
      }
      if (action === "pause") {
        setPaused((p) => !p);
        return;
      }
      if (paused) return;
      if (action === "up" || action === "down" || action === "left" || action === "right") {
        stateRef.current = queueDir(stateRef.current, action);
      }
    },
    [api, reset, paused]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.over });

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="snake"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={SNAKE_WIDTH}
          height={SNAKE_HEIGHT}
          className="max-h-full max-w-full rounded-[var(--radius-sm)] bg-[#111827]"
          data-testid="snake-canvas"
        />
        {paused && !state.over && (
          <div
            data-testid="snake-paused"
            className="absolute inset-0 flex items-center justify-center text-fs-18 font-semibold text-white"
          >
            {t("games.action.pause")}
          </div>
        )}
        {state.over && (
          <div
            data-testid="snake-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{state.won ? "🏆" : t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {state.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, state.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="snake-restart" onClick={reset}>
              {t("games.restart")}
            </Button>
          </div>
        )}
      </div>
      <div className="shrink-0 text-fs-12 text-ink-mute">
        {t("games.score")} {state.score}
      </div>
    </div>
  );
}
