// games/builtin/flappy.tsx — 飞翔小鸟（契约 docs/games-contract.md §9，order 100）
//
// Canvas 360×480：每次按键给小鸟一个向上冲量，否则受重力下坠；管道间隙随机、
// 匀速左移；通过一对管道 +1 分；撞管道或落地即结束（首次操作才开始下落）。
// 纯逻辑 createInitialState / flap / stepFlappy / randomGap 导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import { useRafLoop } from "@/games/engine/useRafLoop";
import { clear as clearCanvas, fitCanvas } from "@/games/engine/canvas";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "flappy",
  titleKey: "games.flappy.title",
  descKey: "games.flappy.desc",
  category: "arcade",
  controls: {
    action: ["Space", "ArrowUp", "w"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 100,
  width: 360,
  height: 480,
};

export const FLAPPY_W = 360;
export const FLAPPY_H = 480;
export const GROUND_H = 40;
export const GROUND_Y = FLAPPY_H - GROUND_H;
export const BIRD_X = 90;
export const BIRD_R = 12;
export const PIPE_W = 52;
export const PIPE_GAP = 130;
export const PIPE_SPEED = 140;
export const PIPE_SPACING = 170;
export const GRAVITY = 1300;
export const FLAP_VY = -340;
export const MAX_FALL = 520;
const GAP_MIN = 50;
const GAP_MAX = GROUND_Y - PIPE_GAP - 50;

export type Rng = () => number;
export interface FlappyPipe {
  x: number;
  gapY: number;
  passed: boolean;
}
export interface FlappyState {
  birdY: number;
  birdVy: number;
  pipes: FlappyPipe[];
  score: number;
  started: boolean;
  over: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(0.999, value));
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

/** 随机间隙顶部 y：保证上下都留有可飞空间。 */
export function randomGap(rng: Rng): number {
  return GAP_MIN + clamp01(rng()) * (GAP_MAX - GAP_MIN);
}

export function createInitialState(seed = 1): FlappyState {
  const rng = createRng(seed);
  return {
    birdY: 200,
    birdVy: 0,
    pipes: [{ x: FLAPPY_W + 60, gapY: randomGap(rng), passed: false }],
    score: 0,
    started: false,
    over: false,
  };
}

/** 拍翅膀：首次操作才开始游戏；每次给一个向上的冲量。 */
export function flap(state: FlappyState): FlappyState {
  if (state.over) return state;
  return { ...state, started: true, birdVy: FLAP_VY };
}

/** 推进一帧（dtMs 毫秒）：重力、管道左移与生成、过管计分、碰撞判定。 */
export function stepFlappy(state: FlappyState, dtMs: number, rng: Rng = Math.random): FlappyState {
  if (state.over || !state.started) return state;
  const dt = Math.max(0, Math.min(100, dtMs)) / 1000;
  if (dt <= 0) return state;

  let birdVy = Math.min(MAX_FALL, state.birdVy + GRAVITY * dt);
  let birdY = state.birdY + birdVy * dt;
  if (birdY < BIRD_R) {
    birdY = BIRD_R;
    birdVy = 0;
  }

  let pipes: FlappyPipe[] = state.pipes.map((p) => ({ ...p, x: p.x - PIPE_SPEED * dt }));
  const last = pipes[pipes.length - 1];
  if (!last || last.x <= FLAPPY_W - PIPE_SPACING) {
    const nextX = last ? last.x + PIPE_SPACING : FLAPPY_W;
    pipes = [...pipes, { x: nextX, gapY: randomGap(rng), passed: false }];
  }

  let passedCount = 0;
  pipes = pipes.map((p) => {
    if (!p.passed && p.x + PIPE_W < BIRD_X - BIRD_R) {
      passedCount += 1;
      return { ...p, passed: true };
    }
    return p;
  });
  pipes = pipes.filter((p) => p.x + PIPE_W > -20);
  const score = state.score + passedCount;

  if (birdY + BIRD_R >= GROUND_Y) {
    return { birdY, birdVy, pipes, score, started: true, over: true };
  }
  const hitPipe = pipes.some((p) => {
    const overlapX = BIRD_X + BIRD_R > p.x && BIRD_X - BIRD_R < p.x + PIPE_W;
    if (!overlapX) return false;
    return birdY - BIRD_R < p.gapY || birdY + BIRD_R > p.gapY + PIPE_GAP;
  });
  return { birdY, birdVy, pipes, score, started: true, over: hitPipe };
}

function drawFlappy(ctx: CanvasRenderingContext2D, state: FlappyState): void {
  clearCanvas(ctx, FLAPPY_W, FLAPPY_H, "#0f172a");
  for (const p of state.pipes) {
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(p.x, 0, PIPE_W, p.gapY);
    ctx.fillRect(p.x, p.gapY + PIPE_GAP, PIPE_W, GROUND_Y - (p.gapY + PIPE_GAP));
    ctx.fillStyle = "#22c55e";
    ctx.fillRect(p.x - 4, p.gapY - 14, PIPE_W + 8, 14);
    ctx.fillRect(p.x - 4, p.gapY + PIPE_GAP, PIPE_W + 8, 14);
  }
  ctx.fillStyle = "#78350f";
  ctx.fillRect(0, GROUND_Y, FLAPPY_W, GROUND_H);
  ctx.fillStyle = "#facc15";
  ctx.beginPath();
  ctx.arc(BIRD_X, state.birdY, BIRD_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f97316";
  ctx.fillRect(BIRD_X + 6, state.birdY - 3, 10, 6);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "bold 24px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(String(state.score), FLAPPY_W / 2, 40);
}

interface Hud {
  score: number;
  started: boolean;
  over: boolean;
}

function hudOf(state: FlappyState): Hud {
  return { score: state.score, started: state.started, over: state.over };
}

export default function FlappyGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(() => createInitialState());
  const stateRef = useRef<FlappyState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => hudOf(initial));
  const hudRef = useRef<Hud>(hud);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, FLAPPY_W, FLAPPY_H);
    ctxRef.current = ctx;
    if (ctx) drawFlappy(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: FlappyState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawFlappy(ctx, next);
      const h = hudOf(next);
      if (
        hudRef.current.score !== h.score ||
        hudRef.current.started !== h.started ||
        hudRef.current.over !== h.over
      ) {
        hudRef.current = h;
        setHud(h);
      }
      if (next.over && !recordedRef.current) {
        recordedRef.current = true;
        api.recordScore(next.score);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    recordedRef.current = false;
    sync(createInitialState((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0));
  }, [sync]);

  useRafLoop((dt) => {
    const cur = stateRef.current;
    if (cur.over) return;
    const next = stepFlappy(cur, dt);
    if (next !== cur) sync(next);
  }, !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "restart") {
        reset();
        return;
      }
      if (action === "action") {
        const cur = stateRef.current;
        const next = flap(cur);
        if (next !== cur) sync(next);
      }
    },
    [api, reset, sync]
  );
  const { ref: stageRef, onKeyDown, focus } = useGameInput(onKey);
  // 点击组件内重开按钮后焦点留在被移除的按钮上：回到进行中时把焦点还给容器
  useEffect(() => {
    if (!hud.over) focus();
  }, [hud.over, focus]);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="flappy"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={FLAPPY_W}
          height={FLAPPY_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="flappy-canvas"
        />
        {!hud.over && !hud.started && (
          <div className="pointer-events-none absolute inset-x-0 bottom-6 text-center text-fs-12 text-ink-mute">
            {t("games.action.action")}
          </div>
        )}
        {hud.over && (
          <div
            data-testid="flappy-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="flappy-restart" onClick={reset}>
              {t("games.restart")}
            </Button>
          </div>
        )}
      </div>
      <div className="shrink-0 text-fs-12 text-ink-mute">
        {t("games.score")} {hud.score} · {t("games.best")} {Math.max(best, hud.score)}
      </div>
    </div>
  );
}
