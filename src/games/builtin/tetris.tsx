// games/builtin/tetris.tsx — 俄罗斯方块（契约 docs/games-contract.md §9，order 60）
//
// Canvas 10×20：7 种 tetromino 随机下落；旋转带简单踢墙；消行计分
// （1/2/3/4 行 = 100/300/500/800 × 等级）；每消 10 行升一级并加速；
// 新方块生成位置被占即结束。纯逻辑 createInitialState / stepTetris /
// clearLines / scoreForLines / collides 导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import { useRafLoop } from "@/games/engine/useRafLoop";
import { clear as clearCanvas, fitCanvas } from "@/games/engine/canvas";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "tetris",
  titleKey: "games.tetris.title",
  descKey: "games.tetris.desc",
  category: "arcade",
  controls: {
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    rotate: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    action: ["Space"],
    pause: ["p"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 60,
  width: 320,
  height: 480,
};

export const TETRIS_COLS = 10;
export const TETRIS_ROWS = 20;
export const TETRIS_CELL = 24;
export const TETRIS_TX = 4;
export const TETRIS_W = 320;
export const TETRIS_H = 480;

export type Tetromino = "I" | "O" | "T" | "S" | "Z" | "J" | "L";
export type Rng = () => number;
export const TETROMINOES: readonly Tetromino[] = ["I", "O", "T", "S", "Z", "J", "L"];
export const TETROMINO_COLORS: Record<Tetromino, string> = {
  I: "#22d3ee",
  O: "#facc15",
  T: "#a855f7",
  S: "#22c55e",
  Z: "#ef4444",
  J: "#3b82f6",
  L: "#f97316",
};
const SHAPE_ROWS: Record<Tetromino, string[]> = {
  I: ["0000", "1111", "0000", "0000"],
  O: ["11", "11"],
  T: ["010", "111", "000"],
  S: ["011", "110", "000"],
  Z: ["110", "011", "000"],
  J: ["100", "111", "000"],
  L: ["001", "111", "000"],
};
const LINE_SCORES = [0, 100, 300, 500, 800];

function shapeMatrix(type: Tetromino): number[][] {
  return SHAPE_ROWS[type].map((row) => [...row].map((ch) => (ch === "1" ? 1 : 0)));
}

export type Board = (Tetromino | null)[][];
export interface ActivePiece {
  type: Tetromino;
  matrix: number[][];
  x: number;
  y: number;
}
export interface TetrisState {
  board: Board;
  piece: ActivePiece;
  next: Tetromino;
  score: number;
  lines: number;
  level: number;
  over: boolean;
}
export type TetrisAction = "left" | "right" | "rotate" | "down" | "drop";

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

export function emptyBoard(): Board {
  return Array.from({ length: TETRIS_ROWS }, () =>
    Array.from<Tetromino | null>({ length: TETRIS_COLS }).fill(null)
  );
}

function randomType(rng: Rng): Tetromino {
  const raw = Math.floor(rng() * TETROMINOES.length);
  const index = Math.max(0, Math.min(TETROMINOES.length - 1, raw));
  return TETROMINOES[index] ?? "T";
}

/** 顺时针旋转矩阵：next[r][c] = matrix[n-1-c][r]。 */
export function rotateMatrix(matrix: readonly number[][]): number[][] {
  const size = matrix.length;
  return matrix.map((row, r) => row.map((_, c) => matrix[size - 1 - c]?.[r] ?? 0));
}

export function spawnPiece(type: Tetromino): ActivePiece {
  const matrix = shapeMatrix(type);
  const width = matrix[0]?.length ?? 4;
  return { type, matrix, x: Math.floor((TETRIS_COLS - width) / 2), y: 0 };
}

/** 形状在 (x, y) 是否撞墙、触底或压在已有方块上；y<0 的格子视为在棋盘上方。 */
export function collides(board: Board, matrix: readonly number[][], x: number, y: number): boolean {
  for (let r = 0; r < matrix.length; r++) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const bx = x + c;
      const by = y + r;
      if (bx < 0 || bx >= TETRIS_COLS || by >= TETRIS_ROWS) return true;
      if (by < 0) continue;
      if (board[by]?.[bx]) return true;
    }
  }
  return false;
}

/** 消除所有满行，上方行整体下移，顶部补空行。 */
export function clearLines(board: Board): { board: Board; cleared: number } {
  const kept = board.filter((row) => row.some((cell) => cell === null));
  const cleared = TETRIS_ROWS - kept.length;
  const fresh = Array.from({ length: cleared }, () =>
    Array.from<Tetromino | null>({ length: TETRIS_COLS }).fill(null)
  );
  return { board: [...fresh, ...kept.map((row) => [...row])], cleared };
}

/** 消行得分：1/2/3/4 行 = 100/300/500/800 × 等级。 */
export function scoreForLines(cleared: number, level: number): number {
  const count = Math.max(0, Math.min(4, Math.floor(cleared)));
  const base = LINE_SCORES[count] ?? 0;
  return base * Math.max(1, Math.floor(level));
}

/** 等级对应的下落间隔（ms）：等级越高越快，下限 80ms。 */
export function gravityMs(level: number): number {
  return Math.max(80, 800 - (Math.max(1, Math.floor(level)) - 1) * 70);
}

export function createInitialState(seed = 1): TetrisState {
  const rng = createRng(seed);
  return {
    board: emptyBoard(),
    piece: spawnPiece(randomType(rng)),
    next: randomType(rng),
    score: 0,
    lines: 0,
    level: 1,
    over: false,
  };
}

function lockPiece(state: TetrisState, rng: Rng): TetrisState {
  const board = state.board.map((row) => [...row]);
  const { matrix, x, y, type } = state.piece;
  for (let r = 0; r < matrix.length; r++) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const by = y + r;
      const bx = x + c;
      const target = board[by];
      if (target && by >= 0 && bx >= 0 && bx < TETRIS_COLS) target[bx] = type;
    }
  }
  const result = clearLines(board);
  const lines = state.lines + result.cleared;
  const level = Math.floor(lines / 10) + 1;
  const score = state.score + scoreForLines(result.cleared, state.level);
  const next = randomType(rng);
  const piece = spawnPiece(state.next);
  const over = collides(result.board, piece.matrix, piece.x, piece.y);
  return { board: result.board, piece, next, score, lines, level, over };
}

/** 执行一个动作：左右移动 / 旋转（踢墙 0,-1,1,-2,2）/ 软降 / 硬降。 */
export function stepTetris(
  state: TetrisState,
  action: TetrisAction,
  rng: Rng = Math.random
): TetrisState {
  if (state.over) return state;
  const { piece, board } = state;
  if (action === "left" || action === "right") {
    const x = piece.x + (action === "left" ? -1 : 1);
    if (collides(board, piece.matrix, x, piece.y)) return state;
    return { ...state, piece: { ...piece, x } };
  }
  if (action === "rotate") {
    const matrix = rotateMatrix(piece.matrix);
    for (const kick of [0, -1, 1, -2, 2]) {
      if (!collides(board, matrix, piece.x + kick, piece.y)) {
        return { ...state, piece: { ...piece, matrix, x: piece.x + kick } };
      }
    }
    return state;
  }
  if (action === "down") {
    if (!collides(board, piece.matrix, piece.x, piece.y + 1)) {
      return { ...state, piece: { ...piece, y: piece.y + 1 } };
    }
    return lockPiece(state, rng);
  }
  let y = piece.y;
  while (!collides(board, piece.matrix, piece.x, y + 1)) y++;
  return lockPiece({ ...state, piece: { ...piece, y } }, rng);
}

function drawTetris(ctx: CanvasRenderingContext2D, state: TetrisState): void {
  clearCanvas(ctx, TETRIS_W, TETRIS_H, "#0f172a");
  ctx.fillStyle = "#111827";
  ctx.fillRect(TETRIS_TX, 0, TETRIS_COLS * TETRIS_CELL, TETRIS_ROWS * TETRIS_CELL);
  const drawCell = (col: number, row: number, color: string): void => {
    ctx.fillStyle = color;
    ctx.fillRect(
      TETRIS_TX + col * TETRIS_CELL + 1,
      row * TETRIS_CELL + 1,
      TETRIS_CELL - 2,
      TETRIS_CELL - 2
    );
  };
  for (let r = 0; r < TETRIS_ROWS; r++) {
    const row = state.board[r];
    if (!row) continue;
    for (let c = 0; c < TETRIS_COLS; c++) {
      const cell = row[c];
      if (cell) drawCell(c, r, TETROMINO_COLORS[cell]);
    }
  }
  const m = state.piece.matrix;
  for (let r = 0; r < m.length; r++) {
    const row = m[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      const by = state.piece.y + r;
      if (row[c] && by >= 0) drawCell(state.piece.x + c, by, TETROMINO_COLORS[state.piece.type]);
    }
  }
  // 右侧面板：下一块预览 + 等级/行数
  const panelX = TETRIS_TX + TETRIS_COLS * TETRIS_CELL + 8;
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(panelX, 16, 60, 88);
  const nextMatrix = shapeMatrix(state.next);
  const cell = 12;
  const nextW = (nextMatrix[0]?.length ?? 4) * cell;
  const nx0 = panelX + 38 - nextW / 2;
  ctx.fillStyle = TETROMINO_COLORS[state.next];
  for (let r = 0; r < nextMatrix.length; r++) {
    const row = nextMatrix[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      if (row[c]) ctx.fillRect(nx0 + c * cell, 26 + r * cell, cell - 2, cell - 2);
    }
  }
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "12px sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(`LV ${state.level}`, panelX + 8, 136);
  ctx.fillText(`L${state.lines}`, panelX + 8, 156);
}

interface Hud {
  score: number;
  level: number;
  lines: number;
  next: Tetromino;
  over: boolean;
}

function hudOf(state: TetrisState): Hud {
  return {
    score: state.score,
    level: state.level,
    lines: state.lines,
    next: state.next,
    over: state.over,
  };
}

function sameHud(a: Hud, b: Hud): boolean {
  return (
    a.score === b.score &&
    a.level === b.level &&
    a.lines === b.lines &&
    a.next === b.next &&
    a.over === b.over
  );
}

export default function TetrisGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(() => createInitialState());
  const stateRef = useRef<TetrisState>(initial);
  const rngRef = useRef<Rng>(() => Math.random());
  const accRef = useRef(0);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => hudOf(initial));
  const hudRef = useRef<Hud>(hud);
  const [paused, setPaused] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, TETRIS_W, TETRIS_H);
    ctxRef.current = ctx;
    if (ctx) drawTetris(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: TetrisState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawTetris(ctx, next);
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
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createInitialState(seed);
    rngRef.current = createRng(seed + 1);
    accRef.current = 0;
    recordedRef.current = false;
    setPaused(false);
    sync(fresh);
  }, [sync]);

  const running = !paused && !hud.over;
  useRafLoop((dt) => {
    let next = stateRef.current;
    if (next.over) return;
    accRef.current += dt;
    let steps = 0;
    while (steps < 4 && !next.over) {
      const interval = gravityMs(next.level);
      if (accRef.current < interval) break;
      accRef.current -= interval;
      next = stepTetris(next, "down", rngRef.current);
      steps++;
    }
    if (next !== stateRef.current) sync(next);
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
      const cur = stateRef.current;
      if (cur.over) return;
      let next: TetrisState;
      if (action === "left" || action === "right") next = stepTetris(cur, action, rngRef.current);
      else if (action === "rotate") next = stepTetris(cur, "rotate", rngRef.current);
      else if (action === "down") next = stepTetris(cur, "down", rngRef.current);
      else if (action === "action") next = stepTetris(cur, "drop", rngRef.current);
      else return;
      accRef.current = 0;
      if (next !== cur) sync(next);
    },
    [api, reset, sync, paused]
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
      data-game="tetris"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={TETRIS_W}
          height={TETRIS_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="tetris-canvas"
        />
        {paused && !hud.over && (
          <div
            data-testid="tetris-paused"
            className="absolute inset-0 flex items-center justify-center text-fs-18 font-semibold text-white"
          >
            {t("games.action.pause")}
          </div>
        )}
        {hud.over && (
          <div
            data-testid="tetris-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="tetris-restart" onClick={reset}>
              {t("games.restart")}
            </Button>
          </div>
        )}
      </div>
      <div className="shrink-0 text-fs-12 text-ink-mute">
        {t("games.score")} {hud.score} · Lv {hud.level} · {t("games.action.next")} {hud.next}
      </div>
    </div>
  );
}
