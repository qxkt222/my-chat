// kernel/gateway.ts — 内核网关（F11）：`kernel_info` / `kernel_restart` / `kernel_log_tail` + `kernel://status` 事件，
// 以及前端的内核启动态机（starting → ready ⇄ restarting → failed；failed → restarting（重试））。
// baseUrl 只来自 kernel_info（Rust 反代 `http://127.0.0.1:<gwPort>/g/<nonce>`）；token/cookie/dshPort 永不下发前端。

import { invokeTauri, listenTauri, type InvokeFn, type ListenFn } from "@/host/tauri";
import {
  KERNEL_LOCAL_CODES,
  KernelRpcError,
  isJsonObject,
  type KernelInfo,
  type KernelState,
} from "./types";

/** 内核控制命令（与 src/host/commands.ts 合计 66 条；audit 扫 src/kernel/** 可见这 3 个字面量）。 */
export const KERNEL_COMMANDS = {
  info: "kernel_info",
  restart: "kernel_restart",
  logTail: "kernel_log_tail",
} as const;

/** Rust → 前端的内核状态事件名（F11）。 */
export const KERNEL_STATUS_EVENT = "kernel://status";

/** 反代重换 cookie 后上游仍 401 时 Rust 上报的错误事件（F10；payload {generation}）。收到即重新拉 kernel_info。 */
export const KERNEL_AUTH_FAILED_EVENT = "kernel://auth-failed";

const KERNEL_STATES: readonly KernelState[] = ["starting", "ready", "restarting", "failed"];

/** 启动态机允许的转移（含自环）。ready → starting 非法（重启必经 restarting）。 */
export const KERNEL_STATE_TRANSITIONS: Record<KernelState, readonly KernelState[]> = {
  starting: ["starting", "ready", "restarting", "failed"],
  ready: ["ready", "restarting", "failed"],
  restarting: ["restarting", "ready", "failed", "starting"],
  failed: ["failed", "starting", "restarting", "ready"],
};

export function canTransitionKernelState(from: KernelState, to: KernelState): boolean {
  return KERNEL_STATE_TRANSITIONS[from].includes(to);
}

/** 校验并归一 `kernel_info` / `kernel://status` 载荷。 */
export function normalizeKernelInfo(raw: unknown): KernelInfo {
  if (!isJsonObject(raw)) {
    throw new KernelRpcError(
      KERNEL_LOCAL_CODES.badEnvelope,
      "kernel_info: payload is not an object"
    );
  }
  const state = raw.state;
  if (typeof state !== "string" || !(KERNEL_STATES as readonly string[]).includes(state)) {
    throw new KernelRpcError(KERNEL_LOCAL_CODES.badEnvelope, "kernel_info: invalid state");
  }
  const info: KernelInfo = {
    state: state as KernelState,
    generation:
      typeof raw.generation === "number" && Number.isFinite(raw.generation) ? raw.generation : 0,
    kernelVersion: typeof raw.kernelVersion === "string" ? raw.kernelVersion : "",
  };
  if (typeof raw.baseUrl === "string" && raw.baseUrl !== "") info.baseUrl = raw.baseUrl;
  if (typeof raw.error === "string" && raw.error !== "") info.error = raw.error;
  return info;
}

export const INITIAL_KERNEL_INFO: KernelInfo = {
  state: "starting",
  generation: 0,
  kernelVersion: "",
};

export interface KernelGatewayDeps {
  invoke?: InvokeFn;
  listen?: ListenFn;
  /** 等待就绪默认超时（F14：30s）。 */
  readyTimeoutMs?: number;
}

export interface KernelGateway {
  getSnapshot(): KernelInfo;
  subscribe(listener: () => void): () => void;
  /** 监听 kernel://status 并拉一次 kernel_info（幂等）。 */
  start(): Promise<void>;
  /** 重新拉 kernel_info（不监听）。 */
  refresh(): Promise<KernelInfo>;
  /** 请求 Rust 重启内核（计划内重启不计退避；generation 随后 +1）。 */
  restart(reason?: string): Promise<void>;
  logTail(n?: number): Promise<string[]>;
  /** 等内核进入 ready（带 baseUrl）；超时抛 KernelRpcError(kernel/timeout)。 */
  waitForReady(timeoutMs?: number): Promise<KernelInfo>;
  /** 就绪后再测延迟：由 client 的一元调用回报。 */
  markLatency(ms: number): void;
  getLatency(): number | null;
  /** generation 变化（新 ready 代际）回调：mux.reset() + 事件中心重建。 */
  setOnGenerationChange(cb: ((info: KernelInfo) => void) | null): void;
  dispose(): void;
}

/** 创建内核网关（每个窗口一个；测试注入 invoke/listen）。 */
export function createKernelGateway(deps: KernelGatewayDeps = {}): KernelGateway {
  const invoke: InvokeFn = deps.invoke ?? invokeTauri;
  const listen: ListenFn = deps.listen ?? listenTauri;
  const readyTimeoutMs = deps.readyTimeoutMs ?? 30_000;

  let snapshot: KernelInfo = INITIAL_KERNEL_INFO;
  let latencyMs: number | null = null;
  let generationCb: ((info: KernelInfo) => void) | null = null;
  let unlisten: (() => void) | null = null;
  let unlistenAuth: (() => void) | null = null;
  let started = false;
  let disposed = false;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const l of listeners) l();
  };

  const applyInfo = (next: KernelInfo): KernelInfo => {
    if (!canTransitionKernelState(snapshot.state, next.state)) {
      // 非法转移（如 ready → starting）：忽略该载荷，保留当前快照。
      return snapshot;
    }
    const prev = snapshot;
    const newGeneration =
      next.state === "ready" && (next.generation !== prev.generation || prev.state !== "ready");
    snapshot = next;
    notify();
    if (newGeneration) generationCb?.(next);
    return snapshot;
  };

  const gateway: KernelGateway = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async start() {
      if (started) return;
      started = true;
      if (unlisten === null) {
        try {
          unlisten = await listen<KernelInfo>(KERNEL_STATUS_EVENT, (payload) => {
            if (disposed) return;
            try {
              applyInfo(normalizeKernelInfo(payload));
            } catch {
              // 非法事件载荷：忽略，等待下一次
            }
          });
        } catch {
          unlisten = null;
        }
        if (unlistenAuth === null) {
          try {
            unlistenAuth = await listen<{ generation?: number }>(KERNEL_AUTH_FAILED_EVENT, () => {
              if (disposed) return;
              // 认证失败后 Rust 会另行发出 kernel://status；这里主动拉一次 kernel_info 兜底同步态机。
              void gateway.refresh().catch(() => undefined);
            });
          } catch {
            unlistenAuth = null;
          }
        }
      }
      await gateway.refresh();
    },
    async refresh() {
      const raw = await invoke(KERNEL_COMMANDS.info, {});
      return applyInfo(normalizeKernelInfo(raw));
    },
    async restart(reason) {
      const current = snapshot;
      if (
        current.state === "ready" ||
        current.state === "restarting" ||
        current.state === "failed"
      ) {
        const optimistic: KernelInfo = {
          state: "restarting",
          generation: current.generation,
          kernelVersion: current.kernelVersion,
        };
        applyInfo(optimistic);
      }
      await invoke(KERNEL_COMMANDS.restart, reason === undefined ? {} : { reason });
      try {
        await gateway.refresh();
      } catch {
        // 重启中 kernel_info 可能仍为 restarting；等待 kernel://status 事件。
      }
    },
    async logTail(n) {
      const raw = await invoke(KERNEL_COMMANDS.logTail, n === undefined ? {} : { n });
      if (Array.isArray(raw)) return raw.map((line) => String(line));
      if (typeof raw === "string") return raw === "" ? [] : raw.split(/\r?\n/);
      return [];
    },
    waitForReady(timeoutMs) {
      const limit = timeoutMs ?? readyTimeoutMs;
      const readyNow = (): boolean => snapshot.state === "ready" && snapshot.baseUrl !== undefined;
      if (readyNow()) return Promise.resolve(snapshot);
      return new Promise<KernelInfo>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          fn();
        };
        const unsubscribe = gateway.subscribe(() => {
          if (readyNow())
            finish(() => {
              resolve(snapshot);
            });
          else if (snapshot.state === "failed") {
            finish(() => {
              reject(
                new KernelRpcError(KERNEL_LOCAL_CODES.notReady, snapshot.error ?? "kernel failed")
              );
            });
          }
        });
        const timer = setTimeout(() => {
          finish(() => {
            reject(new KernelRpcError(KERNEL_LOCAL_CODES.timeout, "kernel start timed out"));
          });
        }, limit);
      });
    },
    markLatency(ms) {
      latencyMs = ms;
      // 不可变替换 snapshot 引用：useSyncExternalStore 以 Object.is 比较快照，原地不换引用时
      // StatusBar / KernelGate 等订阅者不会因 latency / degraded 变化重渲染（W7-A 反馈）。
      snapshot = { ...snapshot };
      notify();
    },
    getLatency: () => latencyMs,
    setOnGenerationChange(cb) {
      generationCb = cb;
    },
    dispose() {
      disposed = true;
      if (unlisten !== null) {
        unlisten();
        unlisten = null;
      }
      if (unlistenAuth !== null) {
        unlistenAuth();
        unlistenAuth = null;
      }
      listeners.clear();
      generationCb = null;
    },
  };

  return gateway;
}
