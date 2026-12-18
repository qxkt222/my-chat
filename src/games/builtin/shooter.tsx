// games/builtin/shooter.tsx — 打飞机（契约 docs/games-contract.md §9，order 130）
//
// Canvas 420×520：玩家四向移动 + 自动连射；敌机从上往下生成（1–2 点血量）；
// 击毁敌机得分（每点血量 10 分）；敌机漏过底线或撞上玩家扣 1 点血，血尽结束。
// 纯逻辑 createInitialState / movePlayer / stepShooter 导出供单测。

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
  id: "shooter",
  titleKey: "games.shooter.title",
  descKey: "games.shooter.desc",
  category: "arcade",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 130,
  width: 420,
  height: 520,
};

export const SHOT_W = 420;
export const SHOT_H = 520;
export const SHOT_PLAYER_SPEED = 260;
export const MAX_HP = 5;
export const ENEMY_W = 30;
export const ENEMY_H = 26;
export const FIRE_INTERVAL = 220;
const BULLET_SPEED = 520;
const SPAWN_BASE = 600;
const SPAWN_JITTER = 400;
const MIN_Y = 190;
const MAX_Y = SHOT_H - 30;
const HALF_X = 16;

export type Rng = () => number;
export interface ShooterEnemy {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  speed: number;
}
export interface ShooterBullet {
  x: number;
  y: number;
  vy: number;
}
export interface ShooterState {
  playerX: number;
  playerY: number;
  hp: number;
  bullets: ShooterBullet[];
  enemies: ShooterEnemy[];
  score: number;
  fireTimer: number;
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

export function createInitialState(): ShooterState {
  return {
    playerX: SHOT_W / 2,
    playerY: MAX_Y,
    hp: MAX_HP,
    bullets: [],
    enemies: [],
    score: 0,
    fireTimer: 0,
    spawnTimer: 300,
    over: false,
  };
}

/** 玩家四向移动（dx/dy 取 -1/0/1），夹在活动范围内。 */
export function movePlayer(
  state: ShooterState,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
  dtMs: number
): ShooterState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  const playerX = clamp(state.playerX + dx * SHOT_PLAYER_SPEED * dt, HALF_X, SHOT_W - HALF_X);
  const playerY = clamp(state.playerY + dy * SHOT_PLAYER_SPEED * dt, MIN_Y, MAX_Y);
  if (playerX === state.playerX && playerY === state.playerY) return state;
  return { ...state, playerX, playerY };
}

/** 推进一帧（dtMs 毫秒）：自动连射、敌机移动/生成、命中扣除血量、漏过/撞击扣血。 */
export function stepShooter(
  state: ShooterState,
  dtMs: number,
  rng: Rng = Math.random
): ShooterState {
  if (state.over) return state;
  const ms = clamp(dtMs, 0, 100);
  if (ms <= 0) return state;
  const dt = ms / 1000;

  // 自动连射
  let fireTimer = state.fireTimer - ms;
  let bullets: ShooterBullet[] = state.bullets;
  while (fireTimer <= 0) {
    fireTimer += FIRE_INTERVAL;
    bullets = [...bullets, { x: state.playerX, y: state.playerY - 18, vy: -BULLET_SPEED }];
  }
  bullets = bullets.map((b) => ({ ...b, y: b.y + b.vy * dt })).filter((b) => b.y > -10);

  // 敌机移动 + 生成
  let enemies: ShooterEnemy[] = state.enemies.map((e) => ({ ...e, y: e.y + e.speed * dt }));
  let spawnTimer = state.spawnTimer - ms;
  while (spawnTimer <= 0) {
    spawnTimer += SPAWN_BASE + clamp01(rng()) * SPAWN_JITTER;
    const maxHp = clamp01(rng()) < 0.35 ? 2 : 1;
    const speed = 70 + clamp01(rng()) * 60;
    const x = 30 + clamp01(rng()) * (SHOT_W - 60);
    enemies = [...enemies, { x, y: -20, hp: maxHp, maxHp, speed }];
  }

  // 子弹命中敌机
  let score = state.score;
  const remaining: ShooterBullet[] = [];
  for (const b of bullets) {
    const index = enemies.findIndex(
      (e) => Math.abs(b.x - e.x) <= ENEMY_W / 2 && Math.abs(b.y - e.y) <= ENEMY_H / 2
    );
    const hit = enemies[index];
    if (index < 0 || !hit) {
      remaining.push(b);
      continue;
    }
    if (hit.hp <= 1) {
      score += 10 * hit.maxHp;
      enemies = enemies.filter((_, i) => i !== index);
    } else {
      enemies = enemies.map((e, i) => (i === index ? { ...e, hp: e.hp - 1 } : e));
    }
  }
  bullets = remaining;

  // 撞击玩家 / 漏过底线 → 扣血
  let damage = 0;
  const alive: ShooterEnemy[] = [];
  for (const e of enemies) {
    const collided =
      Math.abs(e.x - state.playerX) <= ENEMY_W / 2 + 12 &&
      Math.abs(e.y - state.playerY) <= ENEMY_H / 2 + 12;
    if (collided || e.y - ENEMY_H / 2 > SHOT_H) {
      damage += 1;
      continue;
    }
    alive.push(e);
  }
  const hp = Math.max(0, state.hp - damage);
  return {
    ...state,
    bullets,
    enemies: alive,
    score,
    fireTimer,
    spawnTimer,
    hp,
    over: hp <= 0,
  };
}

function drawShooter(ctx: CanvasRenderingContext2D, state: ShooterState): void {
  clearCanvas(ctx, SHOT_W, SHOT_H, "#0f172a");
  ctx.fillStyle = "#fde047";
  for (const b of state.bullets) ctx.fillRect(b.x - 2, b.y - 8, 4, 10);
  for (const e of state.enemies) {
    ctx.fillStyle = e.maxHp > 1 ? "#a855f7" : "#ef4444";
    ctx.beginPath();
    ctx.moveTo(e.x, e.y + ENEMY_H / 2);
    ctx.lineTo(e.x - ENEMY_W / 2, e.y - ENEMY_H / 2);
    ctx.lineTo(e.x + ENEMY_W / 2, e.y - ENEMY_H / 2);
    ctx.closePath();
    ctx.fill();
    if (e.maxHp > 1) {
      ctx.fillStyle = e.hp > 1 ? "#4ade80" : "#facc15";
      ctx.fillRect(e.x - ENEMY_W / 2, e.y - ENEMY_H / 2 - 5, (ENEMY_W * e.hp) / e.maxHp, 3);
    }
  }
  ctx.fillStyle = "#38bdf8";
  ctx.beginPath();
  ctx.moveTo(state.playerX, state.playerY - 18);
  ctx.lineTo(state.playerX - 14, state.playerY + 12);
  ctx.lineTo(state.playerX, state.playerY + 6);
  ctx.lineTo(state.playerX + 14, state.playerY + 12);
  ctx.closePath();
  ctx.fill();
}

interface Hud {
  score: number;
  hp: number;
  over: boolean;
}

export default function ShooterGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(createInitialState);
  const stateRef = useRef<ShooterState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => ({
    score: initial.score,
    hp: initial.hp,
    over: initial.over,
  }));
  const hudRef = useRef<Hud>(hud);
  const heldRef = useRef({ left: false, right: false, up: false, down: false });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, SHOT_W, SHOT_H);
    ctxRef.current = ctx;
    if (ctx) drawShooter(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: ShooterState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawShooter(ctx, next);
      if (
        hudRef.current.score !== next.score ||
        hudRef.current.hp !== next.hp ||
        hudRef.current.over !== next.over
      ) {
        const h: Hud = { score: next.score, hp: next.hp, over: next.over };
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
    heldRef.current = { left: false, right: false, up: false, down: false };
    recordedRef.current = false;
    sync(createInitialState());
  }, [sync]);

  useRafLoop((dt) => {
    let next = stateRef.current;
    if (next.over) return;
    const h = heldRef.current;
    const dx: -1 | 0 | 1 = h.right && !h.left ? 1 : h.left && !h.right ? -1 : 0;
    const dy: -1 | 0 | 1 = h.down && !h.up ? 1 : h.up && !h.down ? -1 : 0;
    if (dx !== 0 || dy !== 0) next = movePlayer(next, dx, dy, dt);
    next = stepShooter(next, dt);
    if (next !== stateRef.current) sync(next);
  }, !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "left") heldRef.current.left = true;
      else if (action === "right") heldRef.current.right = true;
      else if (action === "up") heldRef.current.up = true;
      else if (action === "down") heldRef.current.down = true;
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
      else if (action === "up") heldRef.current.up = false;
      else if (action === "down") heldRef.current.down = false;
    },
    [api]
  );

  const onBlur = useCallback(() => {
    heldRef.current = { left: false, right: false, up: false, down: false };
  }, []);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={onBlur}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="shooter"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={SHOT_W}
          height={SHOT_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="shooter-canvas"
        />
        {hud.over && (
          <div
            data-testid="shooter-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="shooter-restart" onClick={reset}>
              {t("games.restart")}
            </Button>
          </div>
        )}
      </div>
      <div className="shrink-0 text-fs-12 text-ink-mute">
        {t("games.score")} {hud.score} · HP {hud.hp} · {t("games.best")} {Math.max(best, hud.score)}
      </div>
    </div>
  );
}
