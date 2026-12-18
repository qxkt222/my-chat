// games/builtin/asteroids.tsx — 小行星（契约 docs/games-contract.md §9，order 90）
//
// Canvas 480×360：飞船左右旋转、推力加速、惯性滑行，四边环形穿越；子弹击碎
// 3 种大小的小行星（大→中→小分裂，越小越值钱）；飞船撞上小行星即结束。
// 纯逻辑 createInitialState / rotateShip / thrustShip / fireBullet /
// stepAsteroids / spawnWave 导出供单测。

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
  id: "asteroids",
  titleKey: "games.asteroids.title",
  descKey: "games.asteroids.desc",
  category: "arcade",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    action: ["Space"],
    secondary: ["ArrowUp", "w"],
    pause: ["p"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 90,
  width: 480,
  height: 360,
};

export const AST_W = 480;
export const AST_H = 360;
export const SHIP_R = 10;
export const SHIP_TURN = 3.6;
export const SHIP_THRUST = 260;
export const MAX_SPEED = 340;
const FRICTION = 0.6;
const BULLET_SPEED = 420;
const BULLET_LIFE = 0.9;
const BULLET_COOLDOWN = 0.18;
const RADIUS: Record<AsteroidSize, number> = { 1: 12, 2: 22, 3: 36 };
const SCORES: Record<AsteroidSize, number> = { 1: 100, 2: 50, 3: 20 };

export type Rng = () => number;
export type AsteroidSize = 1 | 2 | 3;
export interface Asteroid {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: AsteroidSize;
}
export interface ShipState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
}
export interface AsteroidBullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}
export interface AsteroidsState {
  ship: ShipState;
  bullets: AsteroidBullet[];
  asteroids: Asteroid[];
  score: number;
  cooldown: number;
  over: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
export function wrap(value: number, max: number): number {
  return ((value % max) + max) % max;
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

/** 生成一圈大型小行星（围绕中心、方向与速度由 seed 决定）。 */
export function spawnWave(seed = 1, count = 4): Asteroid[] {
  const rng = createRng(seed);
  const out: Asteroid[] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rng() * 0.8;
    const x = wrap(AST_W / 2 + Math.cos(a) * AST_W * 0.42, AST_W);
    const y = wrap(AST_H / 2 + Math.sin(a) * AST_H * 0.42, AST_H);
    const speed = 30 + rng() * 40;
    const dirA = rng() * Math.PI * 2;
    out.push({ x, y, vx: Math.cos(dirA) * speed, vy: Math.sin(dirA) * speed, size: 3 });
  }
  return out;
}

export function createInitialState(seed = 1): AsteroidsState {
  return {
    ship: { x: AST_W / 2, y: AST_H / 2, vx: 0, vy: 0, angle: -Math.PI / 2 },
    bullets: [],
    asteroids: spawnWave(seed),
    score: 0,
    cooldown: 0,
    over: false,
  };
}

/** 飞船旋转：dir -1 逆时针 / 1 顺时针，角速度 SHIP_TURN rad/s。 */
export function rotateShip(state: AsteroidsState, dir: -1 | 1, dtMs: number): AsteroidsState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  return { ...state, ship: { ...state.ship, angle: state.ship.angle + dir * SHIP_TURN * dt } };
}

/** 推力：沿船头方向加速，并把速度限制在 MAX_SPEED 内。 */
export function thrustShip(state: AsteroidsState, dtMs: number): AsteroidsState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  const s = state.ship;
  let vx = s.vx + Math.cos(s.angle) * SHIP_THRUST * dt;
  let vy = s.vy + Math.sin(s.angle) * SHIP_THRUST * dt;
  const speed = Math.hypot(vx, vy);
  if (speed > MAX_SPEED) {
    vx = (vx / speed) * MAX_SPEED;
    vy = (vy / speed) * MAX_SPEED;
  }
  return { ...state, ship: { ...s, vx, vy } };
}

/** 射击：冷却结束才能再开火，子弹从船头射出。 */
export function fireBullet(state: AsteroidsState): AsteroidsState {
  if (state.over || state.cooldown > 0) return state;
  const s = state.ship;
  const nose = SHIP_R * 1.6;
  const bullet: AsteroidBullet = {
    x: wrap(s.x + Math.cos(s.angle) * nose, AST_W),
    y: wrap(s.y + Math.sin(s.angle) * nose, AST_H),
    vx: Math.cos(s.angle) * BULLET_SPEED,
    vy: Math.sin(s.angle) * BULLET_SPEED,
    life: BULLET_LIFE,
  };
  return { ...state, bullets: [...state.bullets, bullet], cooldown: BULLET_COOLDOWN };
}

/** 大/中分裂为两块小一号的碎片；最小号直接消失。 */
export function splitAsteroid(ast: Asteroid): Asteroid[] {
  if (ast.size <= 1) return [];
  const nextSize: AsteroidSize = ast.size === 3 ? 2 : 1;
  const baseAngle = Math.atan2(ast.vy, ast.vx);
  const speed = Math.hypot(ast.vx, ast.vy) * 1.25 + 15;
  return [-0.6, 0.6].map((offset) => {
    const angle = baseAngle + offset;
    return {
      x: ast.x,
      y: ast.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: nextSize,
    };
  });
}

function hitsCircle(
  a: { x: number; y: number },
  b: { x: number; y: number },
  radius: number
): boolean {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy <= radius * radius;
}

/** 推进一帧（dtMs 毫秒）：惯性滑行、环形穿越、子弹碰撞分裂、撞船结束。 */
export function stepAsteroids(state: AsteroidsState, dtMs: number): AsteroidsState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  if (dt <= 0) return state;
  const s = state.ship;
  const damp = Math.exp(-FRICTION * dt);
  const ship: ShipState = {
    x: wrap(s.x + s.vx * dt, AST_W),
    y: wrap(s.y + s.vy * dt, AST_H),
    vx: s.vx * damp,
    vy: s.vy * damp,
    angle: s.angle,
  };

  let bullets: AsteroidBullet[] = [];
  for (const b of state.bullets) {
    const life = b.life - dt;
    if (life > 0) {
      bullets.push({
        x: wrap(b.x + b.vx * dt, AST_W),
        y: wrap(b.y + b.vy * dt, AST_H),
        vx: b.vx,
        vy: b.vy,
        life,
      });
    }
  }

  let asteroids: Asteroid[] = state.asteroids.map((a) => ({
    ...a,
    x: wrap(a.x + a.vx * dt, AST_W),
    y: wrap(a.y + a.vy * dt, AST_H),
  }));

  let score = state.score;
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    if (!b) continue;
    const index = asteroids.findIndex((a) => hitsCircle(a, b, RADIUS[a.size]));
    const hit = asteroids[index];
    if (index < 0 || !hit) continue;
    asteroids = [
      ...asteroids.slice(0, index),
      ...asteroids.slice(index + 1),
      ...splitAsteroid(hit),
    ];
    score += SCORES[hit.size];
    bullets = bullets.filter((_, idx) => idx !== i);
  }
  if (asteroids.length === 0) asteroids = spawnWave(score + 7);

  const crashed = asteroids.some((a) => hitsCircle(a, ship, RADIUS[a.size] + SHIP_R));
  return {
    ship,
    bullets,
    asteroids,
    score,
    cooldown: Math.max(0, state.cooldown - dt),
    over: crashed,
  };
}

function drawAsteroids(ctx: CanvasRenderingContext2D, state: AsteroidsState): void {
  clearCanvas(ctx, AST_W, AST_H, "#0b1020");
  for (const a of state.asteroids) {
    const r = RADIUS[a.size];
    ctx.strokeStyle = a.size === 3 ? "#94a3b8" : a.size === 2 ? "#cbd5e1" : "#e2e8f0";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.arc(a.x, a.y, r * 0.55, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#fde047";
  for (const b of state.bullets) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  const ship = state.ship;
  ctx.save();
  ctx.translate(ship.x, ship.y);
  ctx.rotate(ship.angle);
  ctx.strokeStyle = "#e2e8f0";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(13, 0);
  ctx.lineTo(-9, -8);
  ctx.lineTo(-5, 0);
  ctx.lineTo(-9, 8);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

interface Hud {
  score: number;
  over: boolean;
}
function hudOf(state: AsteroidsState): Hud {
  return { score: state.score, over: state.over };
}

export default function AsteroidsGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(() => createInitialState());
  const stateRef = useRef<AsteroidsState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => hudOf(initial));
  const hudRef = useRef<Hud>(hud);
  const [paused, setPaused] = useState(false);
  const heldRef = useRef({ left: false, right: false, thrust: false });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, AST_W, AST_H);
    ctxRef.current = ctx;
    if (ctx) drawAsteroids(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: AsteroidsState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawAsteroids(ctx, next);
      if (hudRef.current.score !== next.score || hudRef.current.over !== next.over) {
        const h = hudOf(next);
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
    heldRef.current = { left: false, right: false, thrust: false };
    recordedRef.current = false;
    setPaused(false);
    sync(createInitialState((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0));
  }, [sync]);

  useRafLoop((dt) => {
    let next = stateRef.current;
    if (next.over) return;
    if (heldRef.current.left && !heldRef.current.right) next = rotateShip(next, -1, dt);
    else if (heldRef.current.right && !heldRef.current.left) next = rotateShip(next, 1, dt);
    if (heldRef.current.thrust) next = thrustShip(next, dt);
    next = stepAsteroids(next, dt);
    if (next !== stateRef.current) sync(next);
  }, !paused && !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "left") heldRef.current.left = true;
      else if (action === "right") heldRef.current.right = true;
      else if (action === "secondary") heldRef.current.thrust = true;
      else if (action === "restart") reset();
      else if (action === "pause") setPaused((p) => !p);
      else if (action === "action") {
        const cur = stateRef.current;
        const next = fireBullet(cur);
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
      const action = api.actionOf(normalizeKey(e.key));
      if (action === "left") heldRef.current.left = false;
      else if (action === "right") heldRef.current.right = false;
      else if (action === "secondary") heldRef.current.thrust = false;
    },
    [api]
  );

  const onBlur = useCallback(() => {
    heldRef.current = { left: false, right: false, thrust: false };
  }, []);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={onBlur}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="asteroids"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={AST_W}
          height={AST_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0b1020" }}
          data-testid="asteroids-canvas"
        />
        {paused && !hud.over && (
          <div
            data-testid="asteroids-paused"
            className="absolute inset-0 flex items-center justify-center text-fs-18 font-semibold text-white"
          >
            {t("games.action.pause")}
          </div>
        )}
        {hud.over && (
          <div
            data-testid="asteroids-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="asteroids-restart" onClick={reset}>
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
