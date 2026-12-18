// games/builtin/invaders.tsx — 太空侵略者（契约 docs/games-contract.md §9，order 80）
//
// Canvas 480×400：玩家炮台左右移动并发射子弹；4×8 敌阵整体横移、碰到边缘下压并
// 加速；击毁按行计分（上行更值钱）；敌阵压到底线或玩家中弹即结束；清空敌阵胜利。
// 纯逻辑 createInitialState / movePlayer / fire / stepInvaders 导出供单测。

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
  id: "invaders",
  titleKey: "games.invaders.title",
  descKey: "games.invaders.desc",
  category: "arcade",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    action: ["Space"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 80,
  width: 480,
  height: 400,
};

export const INV_W = 480;
export const INV_H = 400;
export const INV_ROWS = 4;
export const INV_COLS = 8;
export const ALIEN_W = 26;
export const ALIEN_H = 18;
export const ALIEN_GAP_X = 18;
export const ALIEN_GAP_Y = 12;
export const FORMATION_X0 = (INV_W - (INV_COLS * ALIEN_W + (INV_COLS - 1) * ALIEN_GAP_X)) / 2;
export const FORMATION_Y0 = 44;
export const PLAYER_W = 36;
export const PLAYER_H = 14;
export const PLAYER_Y = INV_H - 28;
export const PLAYER_SPEED = 240;
const STEP_X = 8;
const DROP_Y = 14;
const EDGE = 8;
const BULLET_SPEED = 420;
const ENEMY_BULLET_SPEED = 170;
const FIRE_INTERVAL = 900;
const HIT_PAD = 4;
const ROW_COLORS = ["#f472b6", "#fb923c", "#facc15", "#4ade80"];

export type Rng = () => number;
export interface Invader {
  row: number;
  col: number;
  alive: boolean;
}
export interface Bullet {
  x: number;
  y: number;
}
export interface InvadersState {
  playerX: number;
  playerBullet: Bullet | null;
  enemyBullets: Bullet[];
  enemies: Invader[];
  formationX: number;
  formationY: number;
  dir: 1 | -1;
  stepTimer: number;
  fireTimer: number;
  score: number;
  over: boolean;
  won: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
function alienLeft(col: number, fx: number): number {
  return fx + col * (ALIEN_W + ALIEN_GAP_X);
}
function alienTop(row: number, fy: number): number {
  return fy + row * (ALIEN_H + ALIEN_GAP_Y);
}
/** 击毁得分：最上行 40，最下行 10。 */
export function scoreForRow(row: number): number {
  return 10 * (INV_ROWS - row);
}

export function createInitialState(): InvadersState {
  const enemies: Invader[] = [];
  for (let row = 0; row < INV_ROWS; row++) {
    for (let col = 0; col < INV_COLS; col++) enemies.push({ row, col, alive: true });
  }
  return {
    playerX: INV_W / 2,
    playerBullet: null,
    enemyBullets: [],
    enemies,
    formationX: FORMATION_X0,
    formationY: FORMATION_Y0,
    dir: 1,
    stepTimer: 0,
    fireTimer: 0,
    score: 0,
    over: false,
    won: false,
  };
}

export function movePlayer(state: InvadersState, dir: -1 | 1, dtMs: number): InvadersState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  const half = PLAYER_W / 2 + 6;
  const playerX = clamp(state.playerX + dir * PLAYER_SPEED * dt, half, INV_W - half);
  if (playerX === state.playerX) return state;
  return { ...state, playerX };
}

/** 发射子弹（同一时刻只允许一发）。 */
export function fire(state: InvadersState): InvadersState {
  if (state.over || state.playerBullet) return state;
  return { ...state, playerBullet: { x: state.playerX, y: PLAYER_Y - 4 } };
}

/** 推进一帧（dtMs 毫秒）：子弹、敌阵步进与下压、敌方开火、碰撞与胜负判定。 */
export function stepInvaders(
  state: InvadersState,
  dtMs: number,
  rng: Rng = Math.random
): InvadersState {
  if (state.over) return state;
  const ms = clamp(dtMs, 0, 100);
  const dt = ms / 1000;
  if (ms <= 0) return state;

  let enemies = state.enemies;
  let score = state.score;
  let bullet = state.playerBullet;

  // 玩家子弹上移与命中
  if (bullet) {
    const by = bullet.y - BULLET_SPEED * dt;
    if (by < -8) {
      bullet = null;
    } else {
      const moved: Bullet = { x: bullet.x, y: by };
      bullet = moved;
      const hit = enemies.find((e) => {
        if (!e.alive) return false;
        const ax = alienLeft(e.col, state.formationX);
        const ay = alienTop(e.row, state.formationY);
        return (
          moved.x >= ax - HIT_PAD &&
          moved.x <= ax + ALIEN_W + HIT_PAD &&
          moved.y >= ay - HIT_PAD &&
          moved.y <= ay + ALIEN_H + HIT_PAD
        );
      });
      if (hit) {
        enemies = enemies.map((e) =>
          e.row === hit.row && e.col === hit.col ? { ...e, alive: false } : e
        );
        score += scoreForRow(hit.row);
        bullet = null;
      }
    }
  }
  const aliveBefore = enemies.filter((e) => e.alive);
  if (aliveBefore.length === 0) {
    return { ...state, enemies, score, playerBullet: null, over: true, won: true };
  }

  // 敌阵步进：到左右边缘则反向并下压
  let { formationX, formationY, dir } = state;
  let stepTimer = state.stepTimer + ms;
  const killed = enemies.length - aliveBefore.length;
  const interval = Math.max(120, 600 - killed * 15);
  if (stepTimer >= interval) {
    stepTimer -= interval;
    let minLeft = Infinity;
    let maxRight = -Infinity;
    for (const e of aliveBefore) {
      const left = alienLeft(e.col, formationX);
      minLeft = Math.min(minLeft, left);
      maxRight = Math.max(maxRight, left + ALIEN_W);
    }
    const hitEdge = dir > 0 ? maxRight + STEP_X > INV_W - EDGE : minLeft - STEP_X < EDGE;
    if (hitEdge) {
      dir = dir > 0 ? -1 : 1;
      formationY += DROP_Y;
    } else {
      formationX += dir * STEP_X;
    }
  }
  const reachesPlayer = aliveBefore.some(
    (e) => alienTop(e.row, formationY) + ALIEN_H >= PLAYER_Y - 2
  );
  if (reachesPlayer) {
    return {
      ...state,
      enemies,
      score,
      playerBullet: bullet,
      formationX,
      formationY,
      dir,
      stepTimer,
      over: true,
      won: false,
    };
  }

  // 敌方子弹移动 + 随机敌机开火
  let enemyBullets = state.enemyBullets
    .map((b) => ({ x: b.x, y: b.y + ENEMY_BULLET_SPEED * dt }))
    .filter((b) => b.y <= INV_H + 8);
  let fireTimer = state.fireTimer - ms;
  if (fireTimer <= 0) {
    fireTimer += FIRE_INTERVAL;
    const raw = Math.floor(rng() * aliveBefore.length);
    const pick = aliveBefore[clamp(raw, 0, aliveBefore.length - 1)];
    if (pick) {
      let shooter = pick;
      for (const e of aliveBefore) {
        if (e.col === pick.col && e.row > shooter.row) shooter = e;
      }
      enemyBullets = [
        ...enemyBullets,
        {
          x: alienLeft(shooter.col, formationX) + ALIEN_W / 2,
          y: alienTop(shooter.row, formationY) + ALIEN_H + 2,
        },
      ];
    }
  }
  // 玩家中弹
  const playerHit = enemyBullets.some(
    (b) =>
      Math.abs(b.x - state.playerX) <= PLAYER_W / 2 + 4 &&
      b.y >= PLAYER_Y &&
      b.y <= PLAYER_Y + PLAYER_H
  );
  return {
    ...state,
    enemies,
    score,
    playerBullet: bullet,
    enemyBullets,
    formationX,
    formationY,
    dir,
    stepTimer,
    fireTimer,
    over: playerHit,
    won: false,
  };
}

function drawInvaders(ctx: CanvasRenderingContext2D, state: InvadersState): void {
  clearCanvas(ctx, INV_W, INV_H, "#0f172a");
  for (const e of state.enemies) {
    if (!e.alive) continue;
    ctx.fillStyle = ROW_COLORS[e.row % ROW_COLORS.length] ?? "#f472b6";
    const x = alienLeft(e.col, state.formationX);
    const y = alienTop(e.row, state.formationY);
    ctx.fillRect(x, y, ALIEN_W, ALIEN_H);
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(x + 5, y + 5, 4, 4);
    ctx.fillRect(x + ALIEN_W - 9, y + 5, 4, 4);
  }
  // 玩家炮台
  ctx.fillStyle = "#38bdf8";
  ctx.fillRect(state.playerX - PLAYER_W / 2, PLAYER_Y + 4, PLAYER_W, PLAYER_H - 4);
  ctx.fillRect(state.playerX - 4, PLAYER_Y - 4, 8, 8);
  // 子弹
  ctx.fillStyle = "#fde047";
  if (state.playerBullet) ctx.fillRect(state.playerBullet.x - 2, state.playerBullet.y - 8, 4, 10);
  ctx.fillStyle = "#f87171";
  for (const b of state.enemyBullets) ctx.fillRect(b.x - 2, b.y, 4, 8);
}

interface Hud {
  score: number;
  over: boolean;
  won: boolean;
}
function hudOf(state: InvadersState): Hud {
  return { score: state.score, over: state.over, won: state.won };
}
function sameHud(a: Hud, b: Hud): boolean {
  return a.score === b.score && a.over === b.over && a.won === b.won;
}

export default function InvadersGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(createInitialState);
  const stateRef = useRef<InvadersState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => hudOf(initial));
  const hudRef = useRef<Hud>(hud);
  const heldRef = useRef({ left: false, right: false });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, INV_W, INV_H);
    ctxRef.current = ctx;
    if (ctx) drawInvaders(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: InvadersState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawInvaders(ctx, next);
      const h = hudOf(next);
      if (!sameHud(hudRef.current, h)) {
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
    sync(createInitialState());
  }, [sync]);

  useRafLoop((dt) => {
    let next = stateRef.current;
    if (next.over) return;
    if (heldRef.current.left && !heldRef.current.right) next = movePlayer(next, -1, dt);
    if (heldRef.current.right && !heldRef.current.left) next = movePlayer(next, 1, dt);
    next = stepInvaders(next, dt);
    if (next !== stateRef.current) sync(next);
  }, !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "left") heldRef.current.left = true;
      else if (action === "right") heldRef.current.right = true;
      else if (action === "restart") reset();
      else if (action === "action") {
        const cur = stateRef.current;
        const next = fire(cur);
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
      data-game="invaders"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={INV_W}
          height={INV_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="invaders-canvas"
        />
        {hud.over && (
          <div
            data-testid="invaders-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{hud.won ? "🏆" : t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="invaders-restart" onClick={reset}>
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
