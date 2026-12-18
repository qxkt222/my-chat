// games/builtin/aim.tsx — 瞄准训练（契约 docs/games-contract.md §9，order 340）
//
// DOM 相对定位区域 560×360：30 秒内随机位置出现靶点，点中 +1 分并换位置（尽量不与上一个重合）；
// 倒计时结束显示命中数。分数 = 命中数。纯逻辑 randomTarget / isAimHit / aimRemainingSeconds 导出供单测
// （测试不依赖真实计时）。

import { useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "aim",
  titleKey: "games.aim.title",
  descKey: "games.aim.desc",
  category: "casual",
  controls: {},
  hasScore: true,
  hasSave: false,
  order: 340,
  width: 0,
  height: 0,
};

export const AIM_DURATION_MS = 30_000;
export const AIM_WIDTH = 560;
export const AIM_HEIGHT = 360;
export const AIM_RADIUS = 26;
export const AIM_MIN_GAP = 80;
export type Rng = () => number;
export type AimPhase = "idle" | "playing" | "over";

export interface AimPoint {
  x: number;
  y: number;
}

/** 在区域内随机取一点（留出半径边距）；传入 prev 时尽量与它相距 ≥ AIM_MIN_GAP。 */
export function randomTarget(rng: Rng = Math.random, prev: AimPoint | null = null): AimPoint {
  const minX = AIM_RADIUS;
  const maxX = AIM_WIDTH - AIM_RADIUS;
  const minY = AIM_RADIUS;
  const maxY = AIM_HEIGHT - AIM_RADIUS;
  let point: AimPoint = { x: AIM_WIDTH / 2, y: AIM_HEIGHT / 2 };
  for (let attempt = 0; attempt < 12; attempt++) {
    const rx = Math.min(0.999999, Math.max(0, rng()));
    const ry = Math.min(0.999999, Math.max(0, rng()));
    const x = minX + Math.floor(rx * (maxX - minX + 1));
    const y = minY + Math.floor(ry * (maxY - minY + 1));
    point = { x, y };
    if (prev === null) break;
    const dx = x - prev.x;
    const dy = y - prev.y;
    if (dx * dx + dy * dy >= AIM_MIN_GAP * AIM_MIN_GAP) break;
  }
  return point;
}

/** 点击点是否落在靶点半径内。 */
export function isAimHit(point: AimPoint, target: AimPoint, radius: number = AIM_RADIUS): boolean {
  const dx = point.x - target.x;
  const dy = point.y - target.y;
  return dx * dx + dy * dy <= radius * radius;
}

export function aimRemainingSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}

export default function AimGame({ api, best }: GameProps) {
  const t = useT();
  const [phase, setPhase] = useState<AimPhase>("idle");
  const [hits, setHits] = useState(0);
  const [target, setTarget] = useState<AimPoint>(() => ({ x: AIM_WIDTH / 2, y: AIM_HEIGHT / 2 }));
  const [remainingMs, setRemainingMs] = useState(AIM_DURATION_MS);
  const [finalScore, setFinalScore] = useState<number | null>(null);

  const startRef = useRef<number | null>(null);
  const hitsRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const recordedRef = useRef(false);

  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    },
    []
  );

  const start = (): void => {
    clearTimer();
    recordedRef.current = false;
    hitsRef.current = 0;
    startRef.current = Date.now();
    setHits(0);
    setTarget(randomTarget(Math.random));
    setRemainingMs(AIM_DURATION_MS);
    setFinalScore(null);
    setPhase("playing");
    timerRef.current = window.setInterval(() => {
      const begin = startRef.current;
      if (begin === null) return;
      const left = Math.max(0, AIM_DURATION_MS - (Date.now() - begin));
      setRemainingMs(left);
      if (left <= 0) {
        clearTimer();
        startRef.current = null;
        const total = hitsRef.current;
        setFinalScore(total);
        setPhase("over");
        if (!recordedRef.current) {
          recordedRef.current = true;
          api.recordScore(total);
        }
      }
    }, 100);
  };

  const reset = (): void => {
    clearTimer();
    startRef.current = null;
    hitsRef.current = 0;
    recordedRef.current = false;
    setPhase("idle");
    setHits(0);
    setRemainingMs(AIM_DURATION_MS);
    setFinalScore(null);
  };

  const handleTargetClick = (): void => {
    if (phase !== "playing") return;
    const next = hitsRef.current + 1;
    hitsRef.current = next;
    setHits(next);
    setTarget(randomTarget(Math.random, target));
  };

  const onKey = (key: string): void => {
    if (api.actionOf(key) === "restart") reset();
  };
  const { ref: stageRef, onKeyDown } = useGameInput(onKey);

  return (
    <div
      ref={stageRef}
      onKeyDown={onKeyDown}
      tabIndex={0}
      className="flex h-full w-full flex-col items-center justify-center gap-sp-2 p-sp-4 focus:outline-none"
      data-game="aim"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="aim-time">⏱ {aimRemainingSeconds(remainingMs)}s</span>
        <span data-testid="aim-hits">{t("games.aim.hits", { hits })}</span>
        <span data-testid="aim-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div
        data-testid="aim-area"
        className="relative overflow-hidden rounded-[var(--radius-md)] border border-line bg-[#0f172a]"
        style={{ width: AIM_WIDTH, height: AIM_HEIGHT, maxWidth: "100%" }}
      >
        {phase === "playing" && (
          <button
            type="button"
            data-testid="aim-target"
            aria-label="target"
            onClick={handleTargetClick}
            className="absolute rounded-full bg-[#ef4444] shadow-[0_0_0_4px_rgba(239,68,68,0.35)]"
            style={{
              left: target.x - AIM_RADIUS,
              top: target.y - AIM_RADIUS,
              width: AIM_RADIUS * 2,
              height: AIM_RADIUS * 2,
            }}
          >
            <span className="pointer-events-none block text-fs-16">🎯</span>
          </button>
        )}
        {phase === "idle" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 text-white">
            <div className="text-fs-13 text-ink-dim">{t("games.aim.hint")}</div>
            <Button size="sm" variant="primary" data-testid="aim-start" onClick={start}>
              {t("games.start")}
            </Button>
          </div>
        )}
        {phase === "over" && (
          <div
            data-testid="aim-over"
            className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
          >
            <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
            <div className="text-fs-13">
              {t("games.score")} {finalScore ?? 0}
            </div>
            <div className="text-fs-12">
              {t("games.best")} {Math.max(best, finalScore ?? 0)}
            </div>
            <Button size="sm" variant="primary" data-testid="aim-restart" onClick={start}>
              {t("games.restart")}
            </Button>
          </div>
        )}
      </div>
      {phase !== "over" && (
        <Button size="sm" variant="ghost" data-testid="aim-reset" onClick={reset}>
          {t("games.restart")}
        </Button>
      )}
    </div>
  );
}
