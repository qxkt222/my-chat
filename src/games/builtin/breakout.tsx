// games/builtin/breakout.tsx — 打砖块（契约 docs/games-contract.md §9，order 30）
//
// Canvas 480×360：挡板（←→ 或鼠标移动）+ 球 + 5×10 砖；清空全部砖块胜利，
// 球落底结束；分数 = 打掉砖数 × 10。纯逻辑 stepBreakout / movePaddle 导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import { useRafLoop } from "@/games/engine/useRafLoop";
import { clear as clearCanvas, fitCanvas } from "@/games/engine/canvas";
import { normalizeKey } from "@/games/keymap";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "breakout",
  titleKey: "games.breakout.title",
  descKey: "games.breakout.desc",
  category: "arcade",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    pause: ["p"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 30,
  width: 480,
  height: 360,
};

export const BREAKOUT_WIDTH = 480;
export const BREAKOUT_HEIGHT = 360;
export const PADDLE_W = 80;
export const PADDLE_H = 12;
export const PADDLE_Y = BREAKOUT_HEIGHT - 28;
export const PADDLE_SPEED = 360;
export const BALL_R = 6;
export const BRICK_ROWS = 5;
export const BRICK_COLS = 10;
export const BRICK_TOP = 44;
export const BRICK_H = 18;
export const BRICK_GAP = 4;
export const BRICK_MARGIN = 16;
const INITIAL_VX = 130;
const INITIAL_VY = -170;
const MAX_SPEED = 420;
const BRICK_COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#3b82f6"];

export interface Brick {
  x: number;
  y: number;
  w: number;
  h: number;
  row: number;
  alive: boolean;
}

export interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface BreakoutState {
  paddleX: number;
  ball: Ball;
  bricks: Brick[];
  score: number;
  over: boolean;
  won: boolean;
}

export function createBricks(): Brick[] {
  const usable = BREAKOUT_WIDTH - BRICK_MARGIN * 2 - BRICK_GAP * (BRICK_COLS - 1);
  const w = usable / BRICK_COLS;
  const bricks: Brick[] = [];
  for (let row = 0; row < BRICK_ROWS; row++) {
    for (let col = 0; col < BRICK_COLS; col++) {
      bricks.push({
        x: BRICK_MARGIN + col * (w + BRICK_GAP),
        y: BRICK_TOP + row * (BRICK_H + BRICK_GAP),
        w,
        h: BRICK_H,
        row,
        alive: true,
      });
    }
  }
  return bricks;
}

export function createInitialState(): BreakoutState {
  return {
    paddleX: (BREAKOUT_WIDTH - PADDLE_W) / 2,
    ball: { x: BREAKOUT_WIDTH / 2, y: PADDLE_Y - BALL_R - 1, vx: INITIAL_VX, vy: INITIAL_VY },
    bricks: createBricks(),
    score: 0,
    over: false,
    won: false,
  };
}

function clampDt(dtMs: number): number {
  if (!Number.isFinite(dtMs) || dtMs <= 0) return 0;
  return Math.min(dtMs, 50);
}

/** 挡板按方向移动 dir（-1 左 / 1 右），速度 PADDLE_SPEED px/s。 */
export function movePaddle(state: BreakoutState, dir: -1 | 1, dtMs: number): BreakoutState {
  if (state.over) return state;
  const dx = dir * PADDLE_SPEED * (clampDt(dtMs) / 1000);
  const paddleX = Math.max(0, Math.min(BREAKOUT_WIDTH - PADDLE_W, state.paddleX + dx));
  if (paddleX === state.paddleX) return state;
  return { ...state, paddleX };
}

/** 鼠标位置（画布逻辑坐标）设置挡板中心。 */
export function setPaddleCenter(state: BreakoutState, centerX: number): BreakoutState {
  if (state.over) return state;
  const paddleX = Math.max(0, Math.min(BREAKOUT_WIDTH - PADDLE_W, centerX - PADDLE_W / 2));
  if (paddleX === state.paddleX) return state;
  return { ...state, paddleX };
}

function ballTouchesBrick(ball: Ball, brick: Brick): boolean {
  const cx = Math.max(brick.x, Math.min(ball.x, brick.x + brick.w));
  const cy = Math.max(brick.y, Math.min(ball.y, brick.y + brick.h));
  const dx = ball.x - cx;
  const dy = ball.y - cy;
  return dx * dx + dy * dy <= BALL_R * BALL_R;
}

/** 推进一帧（dtMs 毫秒）：球移动、墙壁/挡板/砖块反弹、胜负判定。 */
export function stepBreakout(state: BreakoutState, dtMs: number): BreakoutState {
  if (state.over) return state;
  const step = clampDt(dtMs) / 1000;
  if (step <= 0) return state;

  const ball: Ball = { ...state.ball };
  ball.x += ball.vx * step;
  ball.y += ball.vy * step;

  if (ball.x < BALL_R) {
    ball.x = BALL_R;
    ball.vx = Math.abs(ball.vx);
  }
  if (ball.x > BREAKOUT_WIDTH - BALL_R) {
    ball.x = BREAKOUT_WIDTH - BALL_R;
    ball.vx = -Math.abs(ball.vx);
  }
  if (ball.y < BALL_R) {
    ball.y = BALL_R;
    ball.vy = Math.abs(ball.vy);
  }

  // 挡板：球向下运动且进入挡板范围时按命中位置反弹
  const paddleHit =
    ball.vy > 0 &&
    ball.y + BALL_R >= PADDLE_Y &&
    ball.y - BALL_R <= PADDLE_Y + PADDLE_H &&
    ball.x >= state.paddleX - BALL_R &&
    ball.x <= state.paddleX + PADDLE_W + BALL_R;
  if (paddleHit) {
    const rel = Math.max(
      -1,
      Math.min(1, (ball.x - (state.paddleX + PADDLE_W / 2)) / (PADDLE_W / 2))
    );
    const speed = Math.min(MAX_SPEED, Math.hypot(ball.vx, ball.vy) * 1.03);
    const angle = rel * (Math.PI / 3);
    ball.vx = Math.sin(angle) * speed;
    ball.vy = -Math.cos(angle) * speed;
    ball.y = PADDLE_Y - BALL_R;
  }

  if (ball.y - BALL_R > BREAKOUT_HEIGHT) {
    return { ...state, ball, over: true };
  }

  let bricks = state.bricks;
  let score = state.score;
  for (let i = 0; i < bricks.length; i++) {
    const brick = bricks[i];
    if (!brick || !brick.alive) continue;
    if (!ballTouchesBrick(ball, brick)) continue;
    const cx = brick.x + brick.w / 2;
    const cy = brick.y + brick.h / 2;
    const nx = Math.abs(ball.x - cx) / (brick.w / 2 + BALL_R);
    const ny = Math.abs(ball.y - cy) / (brick.h / 2 + BALL_R);
    if (nx > ny) ball.vx = -ball.vx;
    else ball.vy = -ball.vy;
    bricks = bricks.map((item, idx) => (idx === i ? { ...item, alive: false } : item));
    score += 10;
    break;
  }

  const won = bricks !== state.bricks && bricks.every((b) => !b.alive);
  return { ...state, ball, bricks, score, won, over: won };
}

function drawBreakout(ctx: CanvasRenderingContext2D, state: BreakoutState): void {
  clearCanvas(ctx, BREAKOUT_WIDTH, BREAKOUT_HEIGHT, "#111827");
  for (const brick of state.bricks) {
    if (!brick.alive) continue;
    ctx.fillStyle = BRICK_COLORS[brick.row % BRICK_COLORS.length] ?? "#ef4444";
    ctx.fillRect(brick.x, brick.y, brick.w - 1, brick.h - 1);
  }
  ctx.fillStyle = "#e5e7eb";
  ctx.fillRect(state.paddleX, PADDLE_Y, PADDLE_W, PADDLE_H);
  ctx.fillStyle = "#fbbf24";
  ctx.beginPath();
  ctx.arc(state.ball.x, state.ball.y, BALL_R, 0, Math.PI * 2);
  ctx.fill();
}

interface Hud {
  score: number;
  over: boolean;
  won: boolean;
}

const EMPTY_HUD: Hud = { score: 0, over: false, won: false };

export default function BreakoutGame({ api, best }: GameProps) {
  const t = useT();
  const [initialState] = useState<BreakoutState>(createInitialState);
  const stateRef = useRef<BreakoutState>(initialState);
  const [hud, setHud] = useState<Hud>(EMPTY_HUD);
  const hudRef = useRef<Hud>(EMPTY_HUD);
  const [paused, setPaused] = useState(false);
  const heldRef = useRef({ left: false, right: false });
  const recordedRef = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, BREAKOUT_WIDTH, BREAKOUT_HEIGHT);
    ctxRef.current = ctx;
    if (ctx) drawBreakout(ctx, stateRef.current);
  }, []);

  const syncHud = useCallback(() => {
    const cur = stateRef.current;
    const prev = hudRef.current;
    if (prev.score === cur.score && prev.over === cur.over && prev.won === cur.won) return;
    const next: Hud = { score: cur.score, over: cur.over, won: cur.won };
    hudRef.current = next;
    setHud(next);
  }, []);

  const running = !paused && !hud.over;
  useRafLoop((dt) => {
    let next = stateRef.current;
    if (heldRef.current.left && !heldRef.current.right) next = movePaddle(next, -1, dt);
    if (heldRef.current.right && !heldRef.current.left) next = movePaddle(next, 1, dt);
    next = stepBreakout(next, dt);
    stateRef.current = next;
    const ctx = ctxRef.current;
    if (ctx) drawBreakout(ctx, next);
    if (next.over && !recordedRef.current) {
      recordedRef.current = true;
      api.recordScore(next.score);
    }
    syncHud();
  }, running);

  const reset = useCallback(() => {
    const fresh = createInitialState();
    stateRef.current = fresh;
    heldRef.current = { left: false, right: false };
    recordedRef.current = false;
    hudRef.current = EMPTY_HUD;
    setHud(EMPTY_HUD);
    setPaused(false);
    const ctx = ctxRef.current;
    if (ctx) drawBreakout(ctx, fresh);
  }, []);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "left") heldRef.current.left = true;
      else if (action === "right") heldRef.current.right = true;
      else if (action === "pause") setPaused((p) => !p);
      else if (action === "restart") reset();
    },
    [api, reset]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !hud.over });

  const onKeyUp = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const action = api.actionOf(normalizeKey(e.key));
      if (action === "left") heldRef.current.left = false;
      else if (action === "right") heldRef.current.right = false;
    },
    [api]
  );

  const onBlur = useCallback(() => {
    heldRef.current = { left: false, right: false };
  }, []);

  const onMouseMove = useCallback(
    (e: ReactMouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas || paused || hudRef.current.over) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const logicalX = ((e.clientX - rect.left) / rect.width) * BREAKOUT_WIDTH;
      const next = setPaddleCenter(stateRef.current, logicalX);
      if (next === stateRef.current) return;
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawBreakout(ctx, next);
    },
    [paused]
  );

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={onBlur}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="breakout"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={BREAKOUT_WIDTH}
          height={BREAKOUT_HEIGHT}
          onMouseMove={onMouseMove}
          className="max-h-full max-w-full rounded-[var(--radius-sm)] bg-[#111827]"
          data-testid="breakout-canvas"
        />
        {paused && !hud.over && (
          <div
            data-testid="breakout-paused"
            className="absolute inset-0 flex items-center justify-center text-fs-18 font-semibold text-white"
          >
            {t("games.action.pause")}
          </div>
        )}
        {hud.over && (
          <div
            data-testid="breakout-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{hud.won ? "🏆" : t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="breakout-restart" onClick={reset}>
              {t("games.restart")}
            </Button>
          </div>
        )}
      </div>
      <div className="shrink-0 text-fs-12 text-ink-mute">
        {t("games.score")} {hud.score}
      </div>
    </div>
  );
}
