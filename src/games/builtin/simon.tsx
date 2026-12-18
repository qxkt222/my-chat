// games/builtin/simon.tsx — 记忆序列（契约 docs/games-contract.md §9，order 310）
//
// DOM 4 色灯（绿/红/黄/蓝）：每轮追加一个随机灯并回放闪烁（每灯 ~500ms，
// setTimeout 链，unmount / 序列变化时清理）；玩家按序点击复现，按错结束。
// 分数 = (level - 1) * 10。纯逻辑 randomColor / extendSequence / stepInput / simonScore 导出供单测。

import { useEffect, useRef, useState } from "react";
import { useGameInput } from "@/games/engine/useGameInput";
import type { GameMeta, GameProps } from "@/games/types";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n";

export const meta: Omit<GameMeta, "source"> = {
  id: "simon",
  titleKey: "games.simon.title",
  descKey: "games.simon.desc",
  category: "casual",
  controls: {},
  hasScore: true,
  hasSave: false,
  order: 310,
  width: 0,
  height: 0,
};

export const SIMON_COLORS = ["green", "red", "yellow", "blue"] as const;
export type SimonColor = (typeof SIMON_COLORS)[number];
export type SimonPhase = "idle" | "showing" | "input" | "over";
export type Rng = () => number;

export interface SimonStepResult {
  progress: number;
  status: "ok" | "complete" | "wrong";
}

const STEP_MS = 500;
const FLASH_MS = 320;

const PAD_COLOR: Record<SimonColor, string> = {
  green: "#22c55e",
  red: "#ef4444",
  yellow: "#eab308",
  blue: "#3b82f6",
};

export function randomColor(rng: Rng = Math.random): SimonColor {
  const index = Math.min(SIMON_COLORS.length - 1, Math.floor(rng() * SIMON_COLORS.length));
  return SIMON_COLORS[index] ?? "green";
}

export function extendSequence(seq: readonly SimonColor[], rng: Rng = Math.random): SimonColor[] {
  return [...seq, randomColor(rng)];
}

/** 玩家按下一个颜色：与序列第 progress 位比较，返回新进度与状态。 */
export function stepInput(
  seq: readonly SimonColor[],
  progress: number,
  color: SimonColor
): SimonStepResult {
  if (seq[progress] !== color) return { progress, status: "wrong" };
  const next = progress + 1;
  if (next >= seq.length) return { progress: next, status: "complete" };
  return { progress: next, status: "ok" };
}

export function simonScore(level: number): number {
  return Math.max(0, (level - 1) * 10);
}

export default function SimonGame({ api, best }: GameProps) {
  const t = useT();
  const [phase, setPhase] = useState<SimonPhase>("idle");
  const [sequence, setSequence] = useState<SimonColor[]>([]);
  const [level, setLevel] = useState(1);
  const [progress, setProgress] = useState(0);
  const [active, setActive] = useState<SimonColor | null>(null);
  const [finalScore, setFinalScore] = useState<number | null>(null);
  const recordedRef = useRef(false);

  // 回放序列：逐灯点亮 STEP_MS（亮 FLASH_MS），放完后进入 input。
  useEffect(() => {
    if (phase !== "showing") return;
    const seq = sequence;
    const timers: number[] = [];
    seq.forEach((color, i) => {
      timers.push(
        window.setTimeout(() => {
          setActive(color);
        }, i * STEP_MS)
      );
      timers.push(
        window.setTimeout(
          () => {
            setActive(null);
          },
          i * STEP_MS + FLASH_MS
        )
      );
    });
    timers.push(
      window.setTimeout(
        () => {
          setActive(null);
          setProgress(0);
          setPhase("input");
        },
        seq.length * STEP_MS + 150
      )
    );
    return () => {
      for (const id of timers) window.clearTimeout(id);
    };
  }, [phase, sequence]);

  const handleColor = (color: SimonColor): void => {
    if (phase !== "input") return;
    const res = stepInput(sequence, progress, color);
    if (res.status === "wrong") {
      const score = simonScore(level);
      setFinalScore(score);
      setPhase("over");
      if (!recordedRef.current) {
        recordedRef.current = true;
        api.recordScore(score);
      }
      return;
    }
    if (res.status === "complete") {
      const next = extendSequence(sequence, Math.random);
      setSequence(next);
      setLevel((l) => l + 1);
      setProgress(0);
      setPhase("showing");
      return;
    }
    setProgress(res.progress);
  };

  const start = (): void => {
    recordedRef.current = false;
    setFinalScore(null);
    setSequence(extendSequence([], Math.random));
    setLevel(1);
    setProgress(0);
    setActive(null);
    setPhase("showing");
  };

  const reset = (): void => {
    recordedRef.current = false;
    setFinalScore(null);
    setSequence([]);
    setLevel(1);
    setProgress(0);
    setActive(null);
    setPhase("idle");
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
      className="relative flex h-full w-full flex-col items-center justify-center gap-sp-3 p-sp-4 focus:outline-none"
      data-game="simon"
    >
      <div className="flex items-center gap-sp-4 text-fs-13 text-ink-dim">
        <span data-testid="simon-level">{t("games.simon.level", { level })}</span>
        <span data-testid="simon-score">
          {t("games.score")} {finalScore ?? simonScore(level)}
        </span>
        <span data-testid="simon-best">
          {t("games.best")} {Math.max(best, finalScore ?? 0)}
        </span>
      </div>
      <div className="text-fs-13 text-ink-dim" data-testid="simon-status" data-phase={phase}>
        {phase === "idle" && t("games.ui.tapToStart")}
        {phase === "showing" && t("games.ui.watch")}
        {phase === "input" && t("games.simon.yourTurn", { progress, total: sequence.length })}
        {phase === "over" && t("games.gameOver")}
      </div>
      <div className="grid grid-cols-2 gap-sp-2" data-testid="simon-pads">
        {SIMON_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            data-testid={`simon-pad-${color}`}
            data-active={active === color ? "true" : "false"}
            disabled={phase !== "input"}
            onClick={() => handleColor(color)}
            className="h-28 w-28 rounded-[var(--radius-md)] transition-opacity disabled:cursor-default"
            style={{
              background: PAD_COLOR[color],
              opacity: active === color ? 1 : 0.4,
            }}
          />
        ))}
      </div>
      {phase === "idle" && (
        <Button size="sm" variant="primary" data-testid="simon-start" onClick={start}>
          {t("games.start")}
        </Button>
      )}
      {(phase === "showing" || phase === "input") && (
        <Button size="sm" variant="ghost" data-testid="simon-reset" onClick={reset}>
          {t("games.restart")}
        </Button>
      )}
      {phase === "over" && (
        <div
          data-testid="simon-over"
          className="absolute inset-0 flex flex-col items-center justify-center gap-sp-2 bg-black/70 text-white"
        >
          <div className="text-fs-18 font-semibold">{t("games.gameOver")}</div>
          <div className="text-fs-13">
            {t("games.score")} {finalScore ?? 0}
          </div>
          <div className="text-fs-12">
            {t("games.best")} {Math.max(best, finalScore ?? 0)}
          </div>
          <Button size="sm" variant="primary" data-testid="simon-restart" onClick={start}>
            {t("games.restart")}
          </Button>
        </div>
      )}
    </div>
  );
}
