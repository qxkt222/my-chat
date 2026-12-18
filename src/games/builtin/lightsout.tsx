// games/builtin/lightsout.tsx — 关灯游戏（契约 docs/games-contract.md §9，order 170）
//
// DOM 5×5 灯阵：点一格翻转自身与上下左右（十字邻域）；全灭即胜。
// 初始局面从全灭出发随机按若干次生成（必然可解）。分数 = max(0, 1000 - moves * 20)。
// 纯逻辑 toggleCross / pressLight / createLightsOutState / scoreLightsOut 导出供单测。

import { useCallback, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "lightsout",
  titleKey: "games.lightsout.title",
  descKey: "games.lightsout.desc",
  category: "puzzle",
  controls: { restart: ["r"] },
  hasScore: true,
  hasSave: false,
  order: 170,
  width: 0,
  height: 0,
};

export const LIGHTS_SIZE = 5;
export const LIGHTS_CELLS = LIGHTS_SIZE * LIGHTS_SIZE;
export type Rng = () => number;

export interface LightsOutState {
  /** 25 格，true = 亮 */
  lights: boolean[];
  moves: number;
  won: boolean;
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

/** 翻转 index 及其上下左右邻格（返回新数组；越界/非法 index 原样返回副本）。 */
export function toggleCross(lights: readonly boolean[], index: number): boolean[] {
  const next = [...lights];
  if (index < 0 || index >= LIGHTS_CELLS) return next;
  const r = Math.floor(index / LIGHTS_SIZE);
  const c = index % LIGHTS_SIZE;
  const targets: Array<readonly [number, number]> = [
    [r, c],
    [r - 1, c],
    [r + 1, c],
    [r, c - 1],
    [r, c + 1],
  ];
  for (const [tr, tc] of targets) {
    if (tr < 0 || tr >= LIGHTS_SIZE || tc < 0 || tc >= LIGHTS_SIZE) continue;
    const i = tr * LIGHTS_SIZE + tc;
    next[i] = !(next[i] ?? false);
  }
  return next;
}

export function isAllOff(lights: readonly boolean[]): boolean {
  return lights.every((v) => !v);
}

/** 按一格：翻转十字邻域，步数 +1；全灭即胜。 */
export function pressLight(state: LightsOutState, index: number): LightsOutState {
  if (state.won || index < 0 || index >= LIGHTS_CELLS) return state;
  const lights = toggleCross(state.lights, index);
  const moves = state.moves + 1;
  return { lights, moves, won: isAllOff(lights) };
}

/**
 * 生成必然可解的初始局面：从全灭出发随机按 clicks 次。
 * 若恰好回到全灭（概率极低），再按一次中心灯，保证不是已通关状态。
 */
export function createLightsOutState(rng: Rng = Math.random, clicks = 10): LightsOutState {
  let lights: boolean[] = Array.from({ length: LIGHTS_CELLS }, () => false);
  for (let i = 0; i < clicks; i++) {
    const idx = Math.min(LIGHTS_CELLS - 1, Math.floor(rng() * LIGHTS_CELLS));
    lights = toggleCross(lights, idx);
  }
  if (isAllOff(lights)) lights = toggleCross(lights, Math.floor(LIGHTS_CELLS / 2));
  return { lights, moves: 0, won: false };
}

export function scoreLightsOut(moves: number): number {
  return Math.max(0, 1000 - moves * 20);
}

export default function LightsOutGame({ api, best }: GameProps) {
  const t = useT();
  const [state, setState] = useState<LightsOutState>(() => createLightsOutState(createRng(170)));
  const stateRef = useRef<LightsOutState>(state);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  const commit = useCallback(
    (next: LightsOutState) => {
      const cur = stateRef.current;
      if (next === cur) return;
      stateRef.current = next;
      setState(next);
      if (next.won && !cur.won) {
        const score = scoreLightsOut(next.moves);
        setFinalScore(score);
        api.recordScore(score);
      }
    },
    [api]
  );

  const reset = useCallback(() => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    const fresh = createLightsOutState(createRng(seed));
    stateRef.current = fresh;
    setFinalScore(null);
    setState(fresh);
  }, []);

  const onKey = useCallback(
    (key: string) => {
      const action = api.actionOf(key);
      if (action === "restart") reset();
    },
    [api, reset]
  );
  const { ref: stageRef, onKeyDown } = useGameInput(onKey, { enabled: !state.won });

  const liveScore = scoreLightsOut(state.moves);
  const shownScore = finalScore ?? liveScore;
  const litCount = state.lights.filter(Boolean).length;

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="lightsout"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="lightsout-moves">👣 {state.moves}</span>
        <span data-testid="lightsout-lit">💡 {litCount}</span>
        <span data-testid="lightsout-score">
          {t("games.score")} {shownScore}
        </span>
        <span data-testid="lightsout-best">
          {t("games.best")} {Math.max(best, shownScore)}
        </span>
      </div>
      <div
        className="grid grid-cols-5 gap-sp-2 rounded-[var(--radius-md)] bg-[#1f2937] p-sp-2"
        style={{ width: 320, height: 320 }}
        data-testid="lightsout-board"
      >
        {state.lights.map((on, index) => (
          <button
            key={index}
            type="button"
            data-testid={`lightsout-cell-${index}`}
            data-on={on ? "true" : "false"}
            aria-pressed={on}
            onClick={() => commit(pressLight(stateRef.current, index))}
            disabled={state.won}
            className="rounded-[var(--radius-sm)] text-fs-18 transition-colors"
            style={{
              background: on ? "#fde047" : "#334155",
              color: on ? "#713f12" : "#94a3b8",
              boxShadow: on ? "0 0 12px #fde04788" : "none",
            }}
          >
            {on ? "💡" : ""}
          </button>
        ))}
      </div>
      {state.won && (
        <div
          data-testid="lightsout-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">🏆</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="lightsout-restart" onClick={reset}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
