// kernel/status.ts — 内核连接状态派生（PanelProps.kernel.status() 的词表，03 §3.3-A）。
// 两套状态：Rust supervisor 的启动态机 KernelState（starting/ready/restarting/failed，F11）→
// 面向面板的连接状态 KernelConnState（connecting/ready/degraded/down）。

import type { KernelConnState, KernelInfo, KernelStatus, KernelState } from "./types";

/** 延迟超过该值视为 degraded（仅进程内提示，不是健康检查；健康检查由 Rust 15s×2 负责）。 */
export const DEGRADED_LATENCY_MS = 2000;

/** KernelState → KernelConnState（未测延迟时的基础映射）。 */
export function connStateFromKernelState(state: KernelState): KernelConnState {
  switch (state) {
    case "ready":
      return "ready";
    case "failed":
      return "down";
    case "starting":
    case "restarting":
      return "connecting";
  }
}

/** 派生对面板可见的 KernelStatus（version = kernelVersion；dshVersion 由 kernel_info 同源）。 */
export function deriveKernelStatus(info: KernelInfo, latencyMs: number | null): KernelStatus {
  let state = connStateFromKernelState(info.state);
  if (state === "ready" && latencyMs !== null && latencyMs > DEGRADED_LATENCY_MS) {
    state = "degraded";
  }
  return {
    state,
    version: info.kernelVersion,
    dshVersion: info.kernelVersion,
    latencyMs,
    generation: info.generation,
  };
}

/** KernelStatus 状态转移（degraded ⇄ ready；down → connecting(重试)；connecting → ready/down）。 */
export const KERNEL_CONN_TRANSITIONS: Record<KernelConnState, readonly KernelConnState[]> = {
  connecting: ["connecting", "ready", "degraded", "down"],
  ready: ["ready", "degraded", "connecting", "down"],
  degraded: ["degraded", "ready", "connecting", "down"],
  down: ["down", "connecting", "ready"],
};

export function canTransitionConn(from: KernelConnState, to: KernelConnState): boolean {
  return KERNEL_CONN_TRANSITIONS[from].includes(to);
}
