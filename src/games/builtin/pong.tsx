// games/builtin/pong.tsx — 乒乓（契约 docs/games-contract.md §9，order 70）
//
// Canvas 480×320：左挡板由玩家控制（↑↓/W S 或鼠标移动），右挡板为限速跟随球心的 AI；
// 球碰上下壁反弹，左右出界对方得分，先到 7 分结束。
// 纯逻辑 createInitialState / movePlayer / setPlayerCenter / stepPong 导出供单测。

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
  id: "pong",
  titleKey: "games.pong.title",
  descKey: "games.pong.desc",
  category: "arcade",
  controls: {
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 70,
  width: 480,
  height: 320,
};

export const PONG_W = 480;
export const PONG_H = 320;
export const PADDLE_W = 10;
export const PADDLE_H = 64;
export const BALL_R = 6;
export const PLAYER_X = 16;
export const AI_X = PONG_W - 16 - PADDLE_W;
export const PLAYER_SPEED = 300;
export const AI_SPEED = 220;
export const BALL_SPEED = 260;
export const WIN_SCORE = 7;

export type Rng = () => number;
export type PongWinner = "player" | "ai";

export interface PongBall {
  x: number;
  y: number;
  vx: number;
  vy: number;
}
export interface PongState {
  playerY: number;
  aiY: number;
  ball: PongBall;
  playerScore: number;
  aiScore: number;
  over: boolean;
  winner: PongWinner | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function serveBall(vx: number, rng: Rng): PongBall {
  const raw = rng();
  const r = clamp(Number.isFinite(raw) ? raw : 0.5, 0, 0.999);
  return { x: PONG_W / 2, y: PONG_H / 2, vx, vy: (r - 0.5) * 180 };
}

/** 初始状态：球从中心发向玩家（向左），双方挡板居中。 */
export function createInitialState(): PongState {
  return {
    playerY: (PONG_H - PADDLE_H) / 2,
    aiY: (PONG_H - PADDLE_H) / 2,
    ball: { x: PONG_W / 2, y: PONG_H / 2, vx: -BALL_SPEED, vy: 0 },
    playerScore: 0,
    aiScore: 0,
    over: false,
    winner: null,
  };
}

/** 玩家挡板按方向移动（dir: -1 上 / 1 下）。 */
export function movePlayer(state: PongState, dir: -1 | 1, dtMs: number): PongState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  const playerY = clamp(state.playerY + dir * PLAYER_SPEED * dt, 0, PONG_H - PADDLE_H);
  if (playerY === state.playerY) return state;
  return { ...state, playerY };
}

/** 鼠标位置（画布逻辑 y）把玩家挡板中心对齐过去。 */
export function setPlayerCenter(state: PongState, centerY: number): PongState {
  if (state.over || !Number.isFinite(centerY)) return state;
  const playerY = clamp(centerY - PADDLE_H / 2, 0, PONG_H - PADDLE_H);
  if (playerY === state.playerY) return state;
  return { ...state, playerY };
}

function bounceBall(ball: PongBall, paddleY: number, dirX: 1 | -1): void {
  const rel = clamp((ball.y - (paddleY + PADDLE_H / 2)) / (PADDLE_H / 2), -1, 1);
  const speed = Math.min(460, Math.hypot(ball.vx, ball.vy) * 1.04);
  ball.vx = dirX * Math.cos(rel) * speed;
  ball.vy = Math.sin(rel) * speed;
}

/** 推进一帧（dtMs 毫秒）：AI 限速跟随、球移动与反弹、出界得分、先到 7 分结束。 */
export function stepPong(state: PongState, dtMs: number, rng: Rng = Math.random): PongState {
  if (state.over) return state;
  const dt = clamp(dtMs, 0, 100) / 1000;
  if (dt <= 0) return state;
  const ball: PongBall = { ...state.ball };

  // 右 AI：球朝自己飞来时追球心，否则回到中间；每帧位移不超过 AI_SPEED * dt
  const aiTarget = ball.vx > 0 ? ball.y - PADDLE_H / 2 : (PONG_H - PADDLE_H) / 2;
  const aiStep = clamp(aiTarget - state.aiY, -AI_SPEED * dt, AI_SPEED * dt);
  const aiY = clamp(state.aiY + aiStep, 0, PONG_H - PADDLE_H);

  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;
  if (ball.y - BALL_R < 0) {
    ball.y = BALL_R;
    ball.vy = Math.abs(ball.vy);
  }
  if (ball.y + BALL_R > PONG_H) {
    ball.y = PONG_H - BALL_R;
    ball.vy = -Math.abs(ball.vy);
  }

  // 左挡板（玩家）
  const hitsPlayer =
    ball.vx < 0 &&
    ball.x - BALL_R <= PLAYER_X + PADDLE_W &&
    ball.x + BALL_R >= PLAYER_X &&
    ball.y + BALL_R >= state.playerY &&
    ball.y - BALL_R <= state.playerY + PADDLE_H;
  if (hitsPlayer) {
    bounceBall(ball, state.playerY, 1);
    ball.x = PLAYER_X + PADDLE_W + BALL_R;
  }
  // 右挡板（AI）
  const hitsAi =
    ball.vx > 0 &&
    ball.x + BALL_R >= AI_X &&
    ball.x - BALL_R <= AI_X + PADDLE_W &&
    ball.y + BALL_R >= aiY &&
    ball.y - BALL_R <= aiY + PADDLE_H;
  if (hitsAi) {
    bounceBall(ball, aiY, -1);
    ball.x = AI_X - BALL_R;
  }

  if (ball.x + BALL_R < 0) {
    const aiScore = state.aiScore + 1;
    if (aiScore >= WIN_SCORE) {
      return { ...state, ball, aiY, aiScore, over: true, winner: "ai" };
    }
    return { ...state, ball: serveBall(-BALL_SPEED, rng), aiY, aiScore };
  }
  if (ball.x - BALL_R > PONG_W) {
    const playerScore = state.playerScore + 1;
    if (playerScore >= WIN_SCORE) {
      return { ...state, ball, aiY, playerScore, over: true, winner: "player" };
    }
    return { ...state, ball: serveBall(BALL_SPEED, rng), aiY, playerScore };
  }
  return { ...state, ball, aiY };
}

function drawPong(ctx: CanvasRenderingContext2D, state: PongState): void {
  clearCanvas(ctx, PONG_W, PONG_H, "#0f172a");
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 10]);
  ctx.beginPath();
  ctx.moveTo(PONG_W / 2, 0);
  ctx.lineTo(PONG_W / 2, PONG_H);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#e2e8f0";
  ctx.fillRect(PLAYER_X, state.playerY, PADDLE_W, PADDLE_H);
  ctx.fillRect(AI_X, state.aiY, PADDLE_W, PADDLE_H);
  ctx.fillStyle = "#fbbf24";
  ctx.beginPath();
  ctx.arc(state.ball.x, state.ball.y, BALL_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#94a3b8";
  ctx.font = "bold 22px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(String(state.playerScore), PONG_W / 2 - 40, 34);
  ctx.fillText(String(state.aiScore), PONG_W / 2 + 40, 34);
}

interface Hud {
  playerScore: number;
  aiScore: number;
  over: boolean;
  winner: PongWinner | null;
}

function hudOf(state: PongState): Hud {
  return {
    playerScore: state.playerScore,
    aiScore: state.aiScore,
    over: state.over,
    winner: state.winner,
  };
}

function sameHud(a: Hud, b: Hud): boolean {
  return (
    a.playerScore === b.playerScore &&
    a.aiScore === b.aiScore &&
    a.over === b.over &&
    a.winner === b.winner
  );
}

export default function PongGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(createInitialState);
  const stateRef = useRef<PongState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => hudOf(initial));
  const hudRef = useRef<Hud>(hud);
  const heldRef = useRef({ up: false, down: false });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, PONG_W, PONG_H);
    ctxRef.current = ctx;
    if (ctx) drawPong(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: PongState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawPong(ctx, next);
      const h = hudOf(next);
      if (!sameHud(hudRef.current, h)) {
        hudRef.current = h;
        setHud(h);
      }
      if (next.over && !recordedRef.current) {
        recordedRef.current = true;
        api.recordScore(next.playerScore);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    heldRef.current = { up: false, down: false };
    recordedRef.current = false;
    sync(createInitialState());
  }, [sync]);

  useRafLoop((dt) => {
    let next = stateRef.current;
    if (next.over) return;
    if (heldRef.current.up && !heldRef.current.down) next = movePlayer(next, -1, dt);
    if (heldRef.current.down && !heldRef.current.up) next = movePlayer(next, 1, dt);
    next = stepPong(next, dt);
    if (next !== stateRef.current) sync(next);
  }, !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "up") heldRef.current.up = true;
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
      if (action === "up") heldRef.current.up = false;
      else if (action === "down") heldRef.current.down = false;
    },
    [api]
  );

  const onBlur = useCallback(() => {
    heldRef.current = { up: false, down: false };
  }, []);

  const onMouseMove = useCallback(
    (e: ReactMouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas || stateRef.current.over) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.height <= 0) return;
      const logicalY = ((e.clientY - rect.top) / rect.height) * PONG_H;
      const next = setPlayerCenter(stateRef.current, logicalY);
      if (next !== stateRef.current) sync(next);
    },
    [sync]
  );

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={onBlur}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 focus:outline-none"
      data-game="pong"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={PONG_W}
          height={PONG_H}
          onMouseMove={onMouseMove}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="pong-canvas"
        />
        {hud.over && (
          <div
            data-testid="pong-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">
              {hud.winner === "player" ? "🏆" : "💀"} {t("games.gameOver")}
            </div>
            <div className="text-fs-13">
              {t("games.score")} {hud.playerScore} : {hud.aiScore}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.playerScore)}
            </div>
            <Button size="sm" variant="primary" data-testid="pong-restart" onClick={reset}>
              {t("games.restart")}
            </Button>
          </div>
        )}
      </div>
      <div className="shrink-0 text-fs-12 text-ink-mute">
        {t("games.score")} {hud.playerScore} : {hud.aiScore}
      </div>
    </div>
  );
}
