// games/builtin/frogger.tsx — 青蛙过河（契约 docs/games-contract.md §9，order 140）
//
// Canvas 网格 9×11（每格 40px）：自下而上依次是起点草地、4 条车道（躲车）、
// 中间安全带、4 条河道（踩浮木）、对岸草地。方向键每次跳一格；被车撞或落水结束；
// 到达对岸 +1 分并回到起点重来（可反复刷分）。
// 纯逻辑 createInitialState / hop / stepFrogger / laneItemXs / hazardAt 导出供单测。

import { useCallback, useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import { useRafLoop } from "@/games/engine/useRafLoop";
import { clear as clearCanvas, fitCanvas } from "@/games/engine/canvas";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "frogger",
  titleKey: "games.frogger.title",
  descKey: "games.frogger.desc",
  category: "arcade",
  controls: {
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
    restart: ["r"],
  },
  hasScore: true,
  hasSave: false,
  order: 140,
  width: 360,
  height: 440,
};

export const FROG_COLS = 9;
export const FROG_ROWS = 11;
export const FROG_CELL = 40;
export const FROG_W = FROG_COLS * FROG_CELL;
export const FROG_H = FROG_ROWS * FROG_CELL;
export const FROG_START_COL = 4;
export const FROG_START_ROW = FROG_ROWS - 1;
const LANE_GAP = 50;
const FROG_HALF = 11;
const LOG_MARGIN = 4;
const CAR_COLORS = ["#f97316", "#ef4444", "#facc15", "#a855f7"];

export type FrogDir = "up" | "down" | "left" | "right";
export type Hazard = "hit" | "drown";
export interface FrogPos {
  col: number;
  row: number;
}
export interface FroggerLane {
  row: number;
  kind: "road" | "river";
  dir: 1 | -1;
  speed: number;
  count: number;
  itemW: number;
  offset: number;
}
export interface FroggerState {
  frog: FrogPos;
  lanes: FroggerLane[];
  score: number;
  over: boolean;
}

interface LaneDef {
  row: number;
  kind: "road" | "river";
  dir: 1 | -1;
  speed: number;
  count: number;
  itemW: number;
}
const LANE_DEFS: readonly LaneDef[] = [
  { row: 1, kind: "river", dir: 1, speed: 50, count: 2, itemW: 104 },
  { row: 2, kind: "river", dir: -1, speed: 65, count: 2, itemW: 120 },
  { row: 3, kind: "river", dir: 1, speed: 80, count: 3, itemW: 88 },
  { row: 4, kind: "river", dir: -1, speed: 95, count: 3, itemW: 96 },
  { row: 6, kind: "road", dir: 1, speed: 110, count: 2, itemW: 56 },
  { row: 7, kind: "road", dir: -1, speed: 130, count: 3, itemW: 48 },
  { row: 8, kind: "road", dir: 1, speed: 160, count: 2, itemW: 64 },
  { row: 9, kind: "road", dir: -1, speed: 95, count: 3, itemW: 56 },
];

function mod(value: number, m: number): number {
  return ((value % m) + m) % m;
}
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 一条车道的循环周期长度（像素）。 */
export function laneSpan(itemW: number): number {
  return FROG_W + itemW + LANE_GAP;
}

/** 车道内各车/浮木的左边 x（均匀分布在循环周期上，offset 递增即整体移动）。 */
export function laneItemXs(lane: FroggerLane): number[] {
  const span = laneSpan(lane.itemW);
  const period = span / lane.count;
  const xs: number[] = [];
  for (let i = 0; i < lane.count; i++) xs.push(mod(lane.offset + i * period, span) - lane.itemW);
  return xs;
}

export function createInitialState(): FroggerState {
  const lanes: FroggerLane[] = LANE_DEFS.map((def, index) => ({
    ...def,
    offset: mod(index * 97, laneSpan(def.itemW)),
  }));
  return {
    frog: { col: FROG_START_COL, row: FROG_START_ROW },
    lanes,
    score: 0,
    over: false,
  };
}

/** 青蛙所在格子中心与当前车道的碰撞结果：撞车 hit / 落水 drown / 安全 null。 */
export function hazardAt(frog: FrogPos, lanes: readonly FroggerLane[]): Hazard | null {
  const lane = lanes.find((l) => l.row === frog.row);
  if (!lane) return null;
  const cx = frog.col * FROG_CELL + FROG_CELL / 2;
  const xs = laneItemXs(lane);
  if (lane.kind === "river") {
    const onLog = xs.some((x) => cx >= x + LOG_MARGIN && cx <= x + lane.itemW - LOG_MARGIN);
    return onLog ? null : "drown";
  }
  const hitCar = xs.some((x) => cx + FROG_HALF > x && cx - FROG_HALF < x + lane.itemW);
  return hitCar ? "hit" : null;
}

/** 跳一格：到达对岸（row 0）+1 分并回到起点；否则做一次碰撞判定。 */
export function hop(state: FroggerState, dir: FrogDir): FroggerState {
  if (state.over) return state;
  let col = state.frog.col;
  let row = state.frog.row;
  if (dir === "up") row -= 1;
  else if (dir === "down") row += 1;
  else if (dir === "left") col -= 1;
  else col += 1;
  col = clamp(col, 0, FROG_COLS - 1);
  row = clamp(row, 0, FROG_ROWS - 1);
  if (row === 0) {
    return {
      ...state,
      frog: { col: FROG_START_COL, row: FROG_START_ROW },
      score: state.score + 1,
    };
  }
  const frog: FrogPos = { col, row };
  return { ...state, frog, over: hazardAt(frog, state.lanes) !== null };
}

/** 推进一帧（dtMs 毫秒）：车道移动，再检查青蛙当前位置是否撞车/落水。 */
export function stepFrogger(state: FroggerState, dtMs: number): FroggerState {
  if (state.over) return state;
  const ms = clamp(dtMs, 0, 100);
  if (ms <= 0) return state;
  const dt = ms / 1000;
  const lanes = state.lanes.map((lane) => ({
    ...lane,
    offset: mod(lane.offset + lane.dir * lane.speed * dt, laneSpan(lane.itemW)),
  }));
  return { ...state, lanes, over: hazardAt(state.frog, lanes) !== null };
}

function drawFrogger(ctx: CanvasRenderingContext2D, state: FroggerState): void {
  clearCanvas(ctx, FROG_W, FROG_H, "#0f172a");
  for (let row = 0; row < FROG_ROWS; row++) {
    const y = row * FROG_CELL;
    const isRiver = row >= 1 && row <= 4;
    const isRoad = row >= 6 && row <= 9;
    ctx.fillStyle =
      row === 0 || row === 10 ? "#14532d" : isRiver ? "#1e3a8a" : isRoad ? "#1f2937" : "#334155";
    ctx.fillRect(0, y, FROG_W, FROG_CELL);
    if (isRoad) {
      ctx.fillStyle = "#475569";
      ctx.fillRect(0, y + FROG_CELL - 2, FROG_W, 2);
    }
  }
  state.lanes.forEach((lane) => {
    const xs = laneItemXs(lane);
    const y = lane.row * FROG_CELL;
    if (lane.kind === "river") {
      ctx.fillStyle = "#92400e";
      for (const x of xs) ctx.fillRect(x, y + 8, lane.itemW, FROG_CELL - 16);
    } else {
      ctx.fillStyle = CAR_COLORS[lane.row % CAR_COLORS.length] ?? "#f97316";
      for (const x of xs) ctx.fillRect(x, y + 9, lane.itemW, FROG_CELL - 18);
    }
  });
  const fx = state.frog.col * FROG_CELL;
  const fy = state.frog.row * FROG_CELL;
  ctx.fillStyle = "#4ade80";
  ctx.fillRect(fx + 9, fy + 9, FROG_CELL - 18, FROG_CELL - 18);
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(fx + 13, fy + 13, 5, 5);
  ctx.fillRect(fx + FROG_CELL - 18, fy + 13, 5, 5);
}

interface Hud {
  score: number;
  over: boolean;
}

export default function FroggerGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(createInitialState);
  const stateRef = useRef<FroggerState>(initial);
  const recordedRef = useRef(false);
  const [hud, setHud] = useState<Hud>(() => ({ score: initial.score, over: initial.over }));
  const hudRef = useRef<Hud>(hud);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas, FROG_W, FROG_H);
    ctxRef.current = ctx;
    if (ctx) drawFrogger(ctx, stateRef.current);
  }, []);

  const sync = useCallback(
    (next: FroggerState) => {
      stateRef.current = next;
      const ctx = ctxRef.current;
      if (ctx) drawFrogger(ctx, next);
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
    const next = stepFrogger(cur, dt);
    if (next !== cur) sync(next);
  }, !hud.over);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "restart") {
        reset();
        return;
      }
      if (action === "up" || action === "down" || action === "left" || action === "right") {
        const cur = stateRef.current;
        const next = hop(cur, action);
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
      data-game="frogger"
    >
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <canvas
          ref={canvasRef}
          width={FROG_W}
          height={FROG_H}
          className="max-h-full max-w-full rounded-[var(--radius-sm)]"
          style={{ background: "#0f172a" }}
          data-testid="frogger-canvas"
        />
        {hud.over && (
          <div
            data-testid="frogger-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {hud.score}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, hud.score)}
            </div>
            <Button size="sm" variant="primary" data-testid="frogger-restart" onClick={reset}>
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
