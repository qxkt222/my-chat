// games/builtin/runner.tsx — 跑酷（契约 docs/games-contract.md §9，order 120）
//
// Canvas 560×240：角色自动向右跑、速度随距离递增；地面障碍要跳过，低空横杆要蹲下
// （下蹲时碰撞盒变矮）；距离换算分数（每 10px 1 分）；撞到障碍结束。
// 纯逻辑 createInitialState / jump / setDuck / stepRunner / runnerSpeed 导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import { useRafLoop } from "@/games/engine/useRafLoop";
import { clear as clearCanvas, fitCanvas } from "@/games/engine/canvas";
import { normalizeKey } from "@/games/keymap";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "runner",
  titleKey: "games.runner.title",
  descKey: "games.runner.desc",
  category: "arcade",
  controls: {
    action: ["Space", "ArrowUp", "w"],
    secondary: ["ArrowDown", "s"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 120,
  width: 560,
  height: 240,
};

export const RUN_W = 560;
export const RUN_H = 240;
export const GROUND_Y = 200;
export const PLAYER_X = 60;
export const PLAYER_W = 28;
export const STAND_H = 44;
export const DUCK_H = 26;
export const GRAVITY = 1500;
export const JUMP_VY = -520;
export const BASE_SPEED = 220;
export const LOW_W = 24;
export const LOW_H = 34;
export const HIGH_W = 40;
export const HIGH_H = 30;
export const HIGH_Y = GROUND_Y - 70;

export type Rng = () => number;
export type ObstacleKind = "low" | "high";
export interface RunnerObstacle {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: ObstacleKind;
}
export interface RunnerState {
  y: number;
  vy: number;
  ducking: boolean;
  obstacles: RunnerObstacle[];
  distance: number;
  score: number;
  spawnTimer: number;
  over: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(0.999, value));
}

/** 当前速度：基础 220 px/s，随距离最多再加快 180 px/s。 */
export function runnerSpeed(distance: number): number {
  return BASE_SPEED + Math.min(180, Math.max(0, distance) / 40);
}

export function createInitialState(): RunnerState {
  return {
    y: GROUND_Y,
    vy: 0,
    ducking: false,
    obstacles: [],
    distance: 0,
    score: 0,
    spawnTimer: 600,
    over: false,
  };
}

/** 起跳：只在地面时生效，并取消下蹲。 */
export function jump(state: RunnerState): RunnerState {
  if (state.over || state.y < GROUND_Y - 0.001) return state;
  return { ...state, vy: JUMP_VY, ducking: false };
}

/** 下蹲开关（松开下蹲键时传 false）。 */
export function setDuck(state: RunnerState, on: boolean): RunnerState {
  if (state.over || state.ducking === on) return state;
  return { ...state, ducking: on };
}

function playerBox(state: RunnerState): {
  left: number;
  right: number;
  top: number;
  bottom: number;
} {
  return {
    left: PLAYER_X,
    right: PLAYER_X + PLAYER_W,
    top: state.y - (state.ducking ? DUCK_H : STAND_H),
    bottom: state.y,
  };
}

/** 推进一帧（dtMs 毫秒）：前进计分、重力、障碍左移与生成、碰撞判定。 */
export function stepRunner(state: RunnerState, dtMs: number, rng: Rng = Math.random): RunnerState {
  if (state.over) return state;
  const ms = clamp(dtMs, 0, 100);
  if (ms <= 0) return state;
  const dt = ms / 1000;

  const speed = runnerSpeed(state.distance);
  const distance = state.distance + speed * dt;
  const score = Math.floor(distance / 10);

  const vy = state.vy + GRAVITY * dt;
  let y = state.y + vy * dt;
  let vyOut = vy;
  if (y >= GROUND_Y) {
    y = GROUND_Y;
    vyOut = 0;
  }

  let obstacles = state.obstacles
    .map((o) => ({ ...o, x: o.x - speed * dt }))
    .filter((o) => o.x + o.w > -20);

  let spawnTimer = state.spawnTimer - ms;
  while (spawnTimer <= 0) {
    spawnTimer += 650 + clamp01(rng()) * 450;
    const kind: ObstacleKind = clamp01(rng()) < 0.55 ? "low" : "high";
    obstacles = [
      ...obstacles,
      kind === "low"
        ? { x: RUN_W + 10, y: GROUND_Y - LOW_H, w: LOW_W, h: LOW_H, kind }
        : { x: RUN_W + 10, y: HIGH_Y, w: HIGH_W, h: HIGH_H, kind },
    ];
  }

  const box = playerBox({ ...state, y });
  const hit = obstacles.some(
    (o) => box.right > o.x && box.left < o.x + o.w && box.top < o.y + o.h && box.bottom > o.y
  );
  return {
    y,
    vy: vyOut,
    ducking: state.ducking,
    obstacles,
    distance,
    score,
    spawnTimer,
    over: hit,
  };
}

function drawRunner(ctx: CanvasRenderingContext2D, state: RunnerState): void {
  clearCanvas(ctx, RUN_W, RUN_H, "#0f172a");
  ctx.fillStyle = "#334155";
  ctx.fillRect(0, GROUND_Y, RUN_W, RUN_H - GROUND_Y);
  ctx.fillStyle = "#64748b";
  ctx.fillRect(0, GROUND_Y, RUN_W, 2);
  for (const o of state.obstacles) {
    ctx.fillStyle = o.kind === "low" ? "#ef4444" : "#f97316";
    ctx.fillRect(o.x, o.y, o.w, o.h);
  }
  const height = state.ducking ? DUCK_H : STAND_H;
  ctx.fillStyle = "#38bdf8";
  ctx.fillRect(PLAYER_X, state.y - height, PLAYER_W, height);
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(PLAYER_X + PLAYER_W - 10, state.y - height + 6, 5, 5);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "bold 16px sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(String(state.score), 12, 24);
}

interface Hud {
  score: number;
  over: boolean;
}

export default function RunnerGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(createInitialState);
  const stateRef = useRef<RunnerState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => ({ score: initial.score, over: initial.over }));
  const hudRef = useRef<Hud>(hud);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, RUN_W, RUN_H);
    ctxRef.current = ctx;
    if (ctx) drawRunner(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: RunnerState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawRunner(ctx, next);
      if (hudRef.current.score !== next.score || hudRef.current.over !== next.over) {
        const h: Hud = { score: next.score, over: next.over };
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
    sync(createInitialState());
  }, [sync]);

  useRafLoop((dt) => {
    const cur = stateRef.current;
    if (cur.over) return;
    const next = stepRunner(cur, dt);
    if (next !== cur) sync(next);
  }, !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "restart") {
        reset();
        return;
      }
      const cur = stateRef.current;
      if (action === "action") {
        const next = jump(cur);
        if (next !== cur) sync(next);
      } else if (action === "secondary") {
        const next = setDuck(cur, true);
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

  const onKeyUp = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (api.actionOf(normalizeKey(e.key)) !== "secondary") return;
      const cur = stateRef.current;
      const next = setDuck(cur, false);
      if (next !== cur) sync(next);
    },
    [api, sync]
  );

  const onBlur = useCallback(() => {
    const cur = stateRef.current;
    if (cur.over || !cur.ducking) return;
    sync({ ...cur, ducking: false });
  }, [sync]);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={onBlur}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="runner"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={RUN_W}
          height={RUN_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="runner-canvas"
        />
        {hud.over && (
          <div
            data-testid="runner-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="runner-restart" onClick={reset}>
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
