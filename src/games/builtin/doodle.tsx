// games/builtin/doodle.tsx — 跳跳（契约 docs/games-contract.md §9，order 110）
//
// Canvas 360×520：角色自动弹跳、左右移动；落到平台上弹起，越往高处的平台弹一次
// 得分越高（10 + 已爬高度/50）；画面随高度上滚并不断在上方生成新平台；掉出屏幕结束。
// 纯逻辑 createInitialState / movePlayer / stepDoodle / bounceScore 导出供单测。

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
  id: "doodle",
  titleKey: "games.doodle.title",
  descKey: "games.doodle.desc",
  category: "arcade",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 110,
  width: 360,
  height: 520,
};

export const DOODLE_W = 360;
export const DOODLE_H = 520;
export const PLAYER_W = 30;
export const PLAYER_H = 30;
export const PLATFORM_W = 72;
export const PLATFORM_H = 12;
export const GRAVITY = 1400;
export const JUMP_VY = -620;
export const MOVE_SPEED = 280;
const TOP_SHIFT = 150;
const GAP_MIN = 70;
const GAP_MAX = 110;

export type Rng = () => number;
export interface DoodlePlatform {
  x: number;
  y: number;
  w: number;
  scored: boolean;
}
export interface DoodleState {
  playerX: number;
  playerY: number;
  vy: number;
  platforms: DoodlePlatform[];
  distance: number;
  score: number;
  over: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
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

/** 平台得分：基础 10 分 + 已爬高度每 50px 加 1 分（越高越值钱）。 */
export function bounceScore(distance: number): number {
  return 10 + Math.floor(Math.max(0, distance) / 50);
}

export function createInitialState(seed = 1): DoodleState {
  const rng = createRng(seed);
  const ground: DoodlePlatform = {
    x: (DOODLE_W - PLATFORM_W) / 2,
    y: 390,
    w: PLATFORM_W,
    scored: true,
  };
  const platforms: DoodlePlatform[] = [ground];
  let top = ground.y;
  for (let i = 0; i < 8; i++) {
    top -= GAP_MIN + clamp01(rng()) * (GAP_MAX - GAP_MIN);
    platforms.push({
      x: clamp01(rng()) * (DOODLE_W - PLATFORM_W),
      y: top,
      w: PLATFORM_W,
      scored: false,
    });
  }
  return {
    playerX: (DOODLE_W - PLAYER_W) / 2,
    playerY: 360,
    vy: JUMP_VY,
    platforms,
    distance: 0,
    score: 0,
    over: false,
  };
}

/** 左右移动角色（夹在画布内）。 */
export function movePlayer(state: DoodleState, dir: -1 | 1, dtMs: number): DoodleState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  const playerX = clamp(state.playerX + dir * MOVE_SPEED * dt, 0, DOODLE_W - PLAYER_W);
  if (playerX === state.playerX) return state;
  return { ...state, playerX };
}

/** 推进一帧（dtMs 毫秒）：重力、踩平台弹起计分、画面上滚、补新平台、掉出屏幕结束。 */
export function stepDoodle(state: DoodleState, dtMs: number, rng: Rng = Math.random): DoodleState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  if (dt <= 0) return state;

  const prevBottom = state.playerY + PLAYER_H;
  let vy = state.vy + GRAVITY * dt;
  let playerY = state.playerY + vy * dt;
  let platforms = state.platforms;
  let score = state.score;

  let hitIndex = -1;
  if (vy > 0) {
    for (let i = 0; i < platforms.length; i++) {
      const p = platforms[i];
      if (!p) continue;
      const overlapX = state.playerX + PLAYER_W > p.x + 4 && state.playerX < p.x + p.w - 4;
      if (!overlapX || prevBottom > p.y + 1) continue;
      if (playerY + PLAYER_H >= p.y) {
        playerY = p.y - PLAYER_H;
        vy = JUMP_VY;
        hitIndex = i;
        break;
      }
    }
  }
  if (hitIndex >= 0) {
    const prevScored = state.platforms[hitIndex]?.scored ?? true;
    platforms = platforms.map((p, i) => (i === hitIndex ? { ...p, scored: true } : p));
    if (!prevScored) score += bounceScore(state.distance);
  }

  let distance = state.distance;
  if (playerY < TOP_SHIFT) {
    const dy = TOP_SHIFT - playerY;
    playerY = TOP_SHIFT;
    distance += dy;
    platforms = platforms.map((p) => ({ ...p, y: p.y + dy }));
  }

  platforms = platforms.filter((p) => p.y < DOODLE_H + 20);
  let top = Infinity;
  for (const p of platforms) top = Math.min(top, p.y);
  if (!Number.isFinite(top)) top = DOODLE_H;
  const added: DoodlePlatform[] = [];
  while (top > -40) {
    top -= GAP_MIN + clamp01(rng()) * (GAP_MAX - GAP_MIN);
    added.push({
      x: clamp01(rng()) * (DOODLE_W - PLATFORM_W),
      y: top,
      w: PLATFORM_W,
      scored: false,
    });
  }
  if (added.length > 0) platforms = [...platforms, ...added];

  return {
    playerX: state.playerX,
    playerY,
    vy,
    platforms,
    distance,
    score,
    over: playerY > DOODLE_H + 10,
  };
}

function drawDoodle(ctx: CanvasRenderingContext2D, state: DoodleState): void {
  clearCanvas(ctx, DOODLE_W, DOODLE_H, "#0f172a");
  for (const p of state.platforms) {
    ctx.fillStyle = p.scored ? "#22c55e" : "#4ade80";
    ctx.fillRect(p.x, p.y, p.w, PLATFORM_H);
    ctx.fillStyle = "#166534";
    ctx.fillRect(p.x, p.y + PLATFORM_H - 3, p.w, 3);
  }
  ctx.fillStyle = "#facc15";
  ctx.fillRect(state.playerX, state.playerY, PLAYER_W, PLAYER_H);
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(state.playerX + 6, state.playerY + 9, 5, 5);
  ctx.fillRect(state.playerX + PLAYER_W - 11, state.playerY + 9, 5, 5);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "bold 16px sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(String(state.score), 12, 24);
}

interface Hud {
  score: number;
  over: boolean;
}

export default function DoodleGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(() => createInitialState());
  const stateRef = useRef<DoodleState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => ({ score: initial.score, over: initial.over }));
  const hudRef = useRef<Hud>(hud);
  const heldRef = useRef({ left: false, right: false });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, DOODLE_W, DOODLE_H);
    ctxRef.current = ctx;
    if (ctx) drawDoodle(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: DoodleState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawDoodle(ctx, next);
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
    heldRef.current = { left: false, right: false };
    recordedRef.current = false;
    sync(createInitialState((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0));
  }, [sync]);

  useRafLoop((dt) => {
    let next = stateRef.current;
    if (next.over) return;
    if (heldRef.current.left && !heldRef.current.right) next = movePlayer(next, -1, dt);
    if (heldRef.current.right && !heldRef.current.left) next = movePlayer(next, 1, dt);
    next = stepDoodle(next, dt);
    if (next !== stateRef.current) sync(next);
  }, !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "left") heldRef.current.left = true;
      else if (action === "right") heldRef.current.right = true;
      else if (action === "restart") reset();
    },
    [api, reset]
  );
  const { ref: stageRef, onKeyDown, focus } = useGameInput(onKey);
  // 点击组件内重开按钮后焦点留在被移除的按钮上：回到进行中时把焦点还给容器
  useEffect(() => {
    if (!hud.over) focus();
  }, [hud.over, focus]);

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

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={onBlur}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="doodle"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={DOODLE_W}
          height={DOODLE_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="doodle-canvas"
        />
        {hud.over && (
          <div
            data-testid="doodle-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="doodle-restart" onClick={reset}>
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
