// games/builtin/whack.tsx — 打地鼠（契约 docs/games-contract.md §9，order 150）
//
// DOM 3×3 九洞：每 ~600ms 随机在一个空着的洞里冒出一只地鼠，停留 ~800ms 后缩回；
// 点击打中 +1 分；30 秒倒计时结束显示得分与组件内重开按钮（鼠标游戏，无键盘动作）。
// 纯逻辑 createInitialState / tickWhack / hitMole 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useRafLoop } from "@/games/engine/useRafLoop";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "whack",
  titleKey: "games.whack.title",
  descKey: "games.whack.desc",
  category: "casual",
  controls: {},
  hasScore: true,
  hasSave: false,
  order: 150,
  width: 0,
  height: 0,
};

export const WHACK_HOLES = 9;
export const MOLE_SHOW_MS = 800;
export const MOLE_INTERVAL_MS = 600;
export const WHACK_DURATION_MS = 30000;

export type Rng = () => number;
export interface WhackMole {
  /** 所在洞的索引 0..8 */
  hole: number;
  /** 剩余停留时间（ms） */
  ttl: number;
}
export interface WhackState {
  moles: WhackMole[];
  score: number;
  timeLeftMs: number;
  spawnTimer: number;
  over: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(0.999, value));
}

export function createInitialState(): WhackState {
  return {
    moles: [],
    score: 0,
    timeLeftMs: WHACK_DURATION_MS,
    spawnTimer: MOLE_INTERVAL_MS,
    over: false,
  };
}

/** 推进 dtMs（上限 100ms）：倒计时、地鼠缩回、按间隔在随机空位冒出。 */
export function tickWhack(state: WhackState, dtMs: number, rng: Rng = Math.random): WhackState {
  if (state.over) return state;
  const ms = Math.max(0, Math.min(100, dtMs));
  if (ms <= 0) return state;

  const timeLeftMs = Math.max(0, state.timeLeftMs - ms);
  if (timeLeftMs === 0) {
    return { ...state, moles: [], timeLeftMs: 0, over: true };
  }

  let moles = state.moles.map((m) => ({ ...m, ttl: m.ttl - ms })).filter((m) => m.ttl > 0);
  let spawnTimer = state.spawnTimer - ms;
  while (spawnTimer <= 0) {
    spawnTimer += MOLE_INTERVAL_MS;
    const free: number[] = [];
    for (let i = 0; i < WHACK_HOLES; i++) {
      if (!moles.some((m) => m.hole === i)) free.push(i);
    }
    const picked = free[Math.min(free.length - 1, Math.floor(clamp01(rng()) * free.length))];
    if (picked !== undefined) moles = [...moles, { hole: picked, ttl: MOLE_SHOW_MS }];
  }
  return { ...state, moles, timeLeftMs, spawnTimer };
}

/** 点击某洞：有地鼠则打中 +1 分并移除，落空不变。 */
export function hitMole(state: WhackState, hole: number): WhackState {
  if (state.over) return state;
  if (!state.moles.some((m) => m.hole === hole)) return state;
  return {
    ...state,
    moles: state.moles.filter((m) => m.hole !== hole),
    score: state.score + 1,
  };
}

interface WhackView {
  moles: WhackMole[];
  score: number;
  seconds: number;
  over: boolean;
}

function toView(state: WhackState): WhackView {
  return {
    moles: state.moles,
    score: state.score,
    seconds: Math.ceil(state.timeLeftMs / 1000),
    over: state.over,
  };
}

function sameView(a: WhackView, b: WhackView): boolean {
  if (a.score !== b.score || a.seconds !== b.seconds || a.over !== b.over) return false;
  if (a.moles.length !== b.moles.length) return false;
  return a.moles.every((m, i) => m.hole === b.moles[i]?.hole);
}

export default function WhackGame({ api, best }: GameProps) {
  const t = useT();
  const [initial] = useState(createInitialState);
  const stateRef = useRef<WhackState>(initial);
  const [view, setView] = useState<WhackView>(() => toView(initial));
  const viewRef = useRef<WhackView>(view);
  const recordedRef = useRef(false);

  const commit = useCallback(
    (next: WhackState) => {
      stateRef.current = next;
      if (next.over && !recordedRef.current) {
        recordedRef.current = true;
        api.recordScore(next.score);
      }
      const v = toView(next);
      if (!sameView(viewRef.current, v)) {
        viewRef.current = v;
        setView(v);
      }
    },
    [api]
  );

  useRafLoop((dt) => {
    const cur = stateRef.current;
    if (cur.over) return;
    const next = tickWhack(cur, dt);
    if (next !== cur) commit(next);
  }, !view.over);

  const reset = useCallback(() => {
    recordedRef.current = false;
    commit(createInitialState());
  }, [commit]);

  const onHit = useCallback(
    (hole: number) => {
      const cur = stateRef.current;
      const next = hitMole(cur, hole);
      if (next !== cur) commit(next);
    },
    [commit]
  );

  return (
    <div
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="whack"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="whack-score">
          {t("games.score")} {view.score}
        </span>
        <span data-testid="whack-time">⏱ {view.seconds}s</span>
        <span data-testid="whack-best">
          {t("games.best")} {Math.max(best, view.score)}
        </span>
      </div>
      <div
        className="grid grid-cols-3 place-items-center gap-sp-2 rounded-[var(--radius-md)] bg-[#1f2937] p-sp-3"
        data-testid="whack-board"
      >
        {Array.from({ length: WHACK_HOLES }, (_, hole) => {
          const mole = view.moles.find((m) => m.hole === hole);
          return (
            <button
              key={hole}
              type="button"
              data-testid={`whack-hole-${hole}`}
              data-mole={mole ? "true" : "false"}
              onClick={() => onHit(hole)}
              disabled={view.over}
              className="flex items-center justify-center rounded-full bg-[#0f172a] text-3xl transition-transform active:scale-95 disabled:opacity-60"
              style={{ width: 88, height: 88 }}
            >
              {mole ? "🐹" : ""}
            </button>
          );
        })}
      </div>
      {view.over && (
        <div
          data-testid="whack-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
          <div className="text-fs-13">
            {t("games.score")} {view.score}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, view.score)}
          </div>
          <Button size="sm" variant="primary" data-testid="whack-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
