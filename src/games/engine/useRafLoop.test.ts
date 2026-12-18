// @vitest-environment jsdom
// games/engine/useRafLoop.test.ts — rAF 循环：dt clamp、取消、最新回调、setTimeout 兜底
import { afterEach, describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useRafLoop } from "./useRafLoop";

let pendingFrame: FrameRequestCallback | null = null;

function stubRaf(id = 42) {
  const raf = vi.fn((cb: FrameRequestCallback): number => {
    pendingFrame = cb;
    return id;
  });
  const caf = vi.fn();
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", caf);
  pendingFrame = null;
  return { raf, caf };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  pendingFrame = null;
});

describe("useRafLoop", () => {
  it("running=true 用 rAF 驱动，dt 为间隔毫秒并 clamp 到 0..100", () => {
    const { raf, caf } = stubRaf(7);
    const onFrame = vi.fn();
    const { unmount } = renderHook(() => useRafLoop(onFrame, true));
    expect(raf).toHaveBeenCalledTimes(1);
    expect(onFrame).not.toHaveBeenCalled();

    const t0 = performance.now();
    act(() => {
      pendingFrame?.(t0 + 16);
    });
    expect(onFrame).toHaveBeenCalledTimes(1);
    const dt1 = onFrame.mock.calls[0]?.[0] as number;
    expect(dt1).toBeGreaterThan(0);
    expect(dt1).toBeLessThanOrEqual(100);
    expect(raf).toHaveBeenCalledTimes(2);

    // 隔了很久：clamp 到上限 100
    act(() => {
      pendingFrame?.(t0 + 5016);
    });
    expect(onFrame.mock.calls[1]?.[0]).toBe(100);

    // 时间戳倒退：clamp 到 0
    act(() => {
      pendingFrame?.(t0);
    });
    expect(onFrame.mock.calls[2]?.[0]).toBe(0);

    unmount();
    expect(caf).toHaveBeenCalledWith(7);
  });

  it("running=false 时不调度、不回调", () => {
    const { raf } = stubRaf();
    const onFrame = vi.fn();
    renderHook(() => useRafLoop(onFrame, false));
    expect(raf).not.toHaveBeenCalled();
    expect(onFrame).not.toHaveBeenCalled();
  });

  it("running 在 true/false 间切换：false 取消已排程帧，true 重新启动", () => {
    const { raf, caf } = stubRaf(9);
    const onFrame = vi.fn();
    const { rerender } = renderHook(({ running }) => useRafLoop(onFrame, running), {
      initialProps: { running: true },
    });
    expect(raf).toHaveBeenCalledTimes(1);

    rerender({ running: false });
    expect(caf).toHaveBeenCalledWith(9);
    // 取消后的旧帧即使被触发也不得再回调
    act(() => {
      pendingFrame?.(performance.now() + 16);
    });
    expect(onFrame).not.toHaveBeenCalled();

    rerender({ running: true });
    expect(raf).toHaveBeenCalledTimes(2);
    act(() => {
      pendingFrame?.(performance.now() + 16);
    });
    expect(onFrame).toHaveBeenCalledTimes(1);
  });

  it("回调更新后每帧调用最新回调", () => {
    stubRaf();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ cb }) => useRafLoop(cb, true), {
      initialProps: { cb: first },
    });
    act(() => {
      pendingFrame?.(performance.now() + 16);
    });
    expect(first).toHaveBeenCalledTimes(1);

    rerender({ cb: second });
    act(() => {
      pendingFrame?.(performance.now() + 32);
    });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("rAF 缺失时回退 setTimeout(…, 16)，卸载后停止", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", undefined);
    vi.stubGlobal("cancelAnimationFrame", undefined);
    const onFrame = vi.fn();
    const { unmount } = renderHook(() => useRafLoop(onFrame, true));
    expect(onFrame).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(16);
    });
    expect(onFrame).toHaveBeenCalledTimes(1);
    const dt = onFrame.mock.calls[0]?.[0] as number;
    expect(dt).toBeGreaterThanOrEqual(0);
    expect(dt).toBeLessThanOrEqual(100);

    act(() => {
      vi.advanceTimersByTime(48);
    });
    expect(onFrame).toHaveBeenCalledTimes(4);

    unmount();
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(onFrame).toHaveBeenCalledTimes(4);
  });
});
