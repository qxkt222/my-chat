// games/builtin/reaction.tsx — 反应测试（契约 docs/games-contract.md §9，order 330）
//
// DOM：点击开始 → 1.2–3s 随机延迟后变绿 → 尽快点击 / 按 Space / Enter。记录毫秒 ms；
// 提前点算失败重开。分数 = max(0, 1000 - round(ms / 2))（越快越高），同时显示 ms；
// 最佳 ms 用 api.saveState({ bestMs }) 存本地。纯逻辑 reactionDelay / reactionScore /
// nextPhase 导出供单测（测试不依赖真实计时）。

import { useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameApi, GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "reaction",
  titleKey: "games.reaction.title",
  descKey: "games.reaction.desc",
  category: "casual",
  controls: { action: ["Space", "Enter"] },
  hasScore: true,
  hasSave: true,
  order: 330,
  width: 0,
  height: 0,
};

export const REACTION_MIN_MS = 1200;
export const REACTION_MAX_MS = 3000;
export type Rng = () => number;
export type ReactionPhase = "idle" | "waiting" | "ready" | "result" | "early";
export type ReactionEvent = "start" | "tap" | "go";

export interface SavedReaction {
  bestMs?: number;
}

export function reactionDelay(rng: Rng = Math.random): number {
  const span = REACTION_MAX_MS - REACTION_MIN_MS + 1;
  return REACTION_MIN_MS + Math.floor(rng() * span);
}

/** 毫秒 → 分数：0ms = 1000 分，每 2ms 扣 1 分，下限 0。 */
export function reactionScore(ms: number): number {
  return Math.max(0, 1000 - Math.round(ms / 2));
}

/** 纯状态机：start（开始/重来）、tap（点击/按键）、go（绿灯亮）。 */
export function nextPhase(phase: ReactionPhase, event: ReactionEvent): ReactionPhase {
  if (event === "go") return phase === "waiting" ? "ready" : phase;
  if (event === "start") {
    return phase === "idle" || phase === "early" || phase === "result" ? "waiting" : phase;
  }
  if (phase === "waiting") return "early";
  if (phase === "ready") return "result";
  if (phase === "idle" || phase === "early" || phase === "result") return "waiting";
  return phase;
}

function readBestMs(api: GameApi): number | null {
  const saved = api.loadState<SavedReaction>();
  const value = saved?.bestMs;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

const PAD_BG: Record<ReactionPhase, string> = {
  idle: "#334155",
  waiting: "#b91c1c",
  ready: "#16a34a",
  result: "#1d4ed8",
  early: "#c2410c",
};

export default function ReactionGame({ api, best }: GameProps) {
  const t = useT();
  const [phase, setPhase] = useState<ReactionPhase>("idle");
  const [ms, setMs] = useState<number | null>(null);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const [bestMs, setBestMs] = useState<number | null>(() => readBestMs(api));

  const timerRef = useRef<number | null>(null);
  const readyAtRef = useRef<number | null>(null);
  const recordedRef = useRef(false);

  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const begin = (): void => {
    clearTimer();
    recordedRef.current = false;
    setMs(null);
    setFinalScore(null);
    setPhase("waiting");
    const delay = reactionDelay(Math.random);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      readyAtRef.current = Date.now();
      setPhase("ready");
    }, delay);
  };

  const handleTap = (): void => {
    if (phase === "waiting") {
      clearTimer();
      setPhase("early");
      return;
    }
    if (phase === "ready") {
      const start = readyAtRef.current;
      const elapsed = Math.max(0, start === null ? 0 : Date.now() - start);
      const score = reactionScore(elapsed);
      setMs(elapsed);
      setFinalScore(score);
      setPhase("result");
      if (!recordedRef.current) {
        recordedRef.current = true;
        api.recordScore(score);
      }
      if (bestMs === null || elapsed < bestMs) {
        setBestMs(elapsed);
        api.saveState({ bestMs: elapsed });
      }
      return;
    }
    begin();
  };

  const reset = (): void => {
    clearTimer();
    recordedRef.current = false;
    readyAtRef.current = null;
    setMs(null);
    setFinalScore(null);
    setPhase("idle");
  };

  const onKey = (key: string): void => {
    const action = api.actionOf(key);
    if (action === "restart") {
      reset();
      return;
    }
    if (action === "action") handleTap();
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="reaction"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="reaction-best-ms">
          {t("games.reaction.bestMs", { value: bestMs === null ? "—" : `${bestMs} ms` })}
        </span>
        <span data-testid="reaction-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div
        role="button"
        tabIndex={-1}
        data-testid="reaction-pad"
        data-phase={phase}
        onClick={handleTap}
        className="flex h-56 w-[420px] max-w-full cursor-pointer select-none flex-col items-center justify-center gap-sp-2 rounded-[var(--radius-md)] text-center text-white"
        style={{ background: PAD_BG[phase] }}
      >
        {phase === "idle" && (
          <>
            <div className="text-fs-18 font-semibold">{t("games.ui.tapToStart")}</div>
            <div className="text-fs-12 opacity-80">{t("games.reaction.idleHint")}</div>
          </>
        )}
        {phase === "waiting" && (
          <>
            <div className="text-fs-18 font-semibold">{t("games.reaction.waiting")}</div>
            <div className="text-fs-12 opacity-80">{t("games.reaction.waitingHint")}</div>
          </>
        )}
        {phase === "ready" && (
          <div className="text-fs-18 font-semibold">{t("games.reaction.go")}</div>
        )}
        {phase === "early" && (
          <>
            <div className="text-fs-18 font-semibold">{t("games.reaction.early")}</div>
            <div className="text-fs-12 opacity-80">{t("games.reaction.tryAgain")}</div>
          </>
        )}
        {phase === "result" && (
          <>
            <div className="text-fs-18 font-semibold" data-testid="reaction-ms">
              {ms ?? 0} ms
            </div>
            <div className="text-fs-13">
              {t("games.score")} {finalScore ?? 0}
            </div>
            <div className="text-fs-12 opacity-80">{t("games.reaction.tryAgain")}</div>
          </>
        )}
      </div>
      <div className="flex items-center gap-sp-2 text-fs-12 text-ink-mute">
        {phase === "result" && (
          <span className="text-fs-13 text-ink-dim">
            {t("games.score")} {finalScore ?? 0}
          </span>
        )}
        <Button size="sm" variant="ghost" data-testid="reaction-reset" onClick={reset}>
          {t("games.restart")}
        </Button>
      </div>
    </div>
  );
}
