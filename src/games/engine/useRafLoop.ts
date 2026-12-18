// games/engine/useRafLoop.ts — rAF 游戏循环（契约 §5）
//
// - running 为真时启动：优先 requestAnimationFrame，缺失（node / 老环境）用
//   setTimeout(…, 16) 兜底。
// - 每帧回调 dtMs = clamp(now - last, 0, 100)，单位毫秒；首帧 dt 为距启动的时长。
// - running 变 false 或卸载时取消（cancelAnimationFrame / clearTimeout）。
// - React StrictMode 安全：effect 清理函数取消已排程的帧；回调通过 ref 取最新值。

import { useEffect, useRef } from "react";

const MAX_DT_MS = 100;
const FALLBACK_INTERVAL_MS = 16;

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function useRafLoop(cb: (dtMs: number) => void, running: boolean): void {
  const cbRef = useRef(cb);

  useEffect(() => {
    cbRef.current = cb;
  }, [cb]);

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let last = nowMs();
    let rafId: number | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const hasRaf =
      typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function";

    const schedule = (): void => {
      if (cancelled) return;
      if (hasRaf) {
        rafId = requestAnimationFrame(tick);
      } else {
        timeoutId = setTimeout(() => {
          tick();
        }, FALLBACK_INTERVAL_MS);
      }
    };

    function tick(time?: number): void {
      if (cancelled) return;
      const current = typeof time === "number" ? time : nowMs();
      const dt = clamp(current - last, 0, MAX_DT_MS);
      last = current;
      cbRef.current(dt);
      schedule();
    }

    schedule();

    return () => {
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    };
  }, [running]);
}
