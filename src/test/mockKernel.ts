// src/test/mockKernel.ts — 内核面 mock（KernelClient + 最小 KernelRuntime）+ 可选 AppServices 组装（W7-A 初版；W9-I 扩展 e2e）。
// 用途：面板单测（mock kernel）、壳集成测试（Ctrl+K/降级 pill 等）、e2e 冒烟。
// 行为：
//   · rpc：记录调用 → 查 handle 表（`ns/method`）→ 返回常量/执行 handler；未注册 → 抛 KernelRpcError("mock/not-found")；
//     内核非 ready 时与真 client 一样抛 kernel/starting | kernel/not-ready；
//     W9-I：`options.useDefaults`（true/"empty"/"seeded"）启用 `./e2e/rpcDefaults` 的开箱应答表（27 面板 + DSH 原生 ns）；
//     优先级 显式 handler → options.defaultHandler → 默认表 →（启用时）`{}` 兜底；缺省关闭保持既有 mock/not-found 行为；
//   · stream：按注册的 items 数组或异步迭代器产出；未注册 → 空流（useDefaults 模式下查默认流表：workspace/follow、job/list、terminal/attach）；
//   · events：内存队列 + 等待者（按事件名 filter；ready/reset 总放行）；
//   · status/subscribeStatus：由 info + latency 经 deriveKernelStatus 派生；setState/setInfo/setLatency 通知订阅者；
//   · runtime：伪装 KernelRuntime（gateway 快照/订阅/restart；restart 记入 restarts 并在 ready 时转 restarting）；
//   · createMockServices：registry（27 个内置面板定义 + 轻量存根组件，不 import 真实面板模块）+ mock host + navigate。

import { createElement, type ReactElement } from "react";
import type { AppServices } from "@/app/services";
import { navigateHash } from "@/app/router/hashRouter";
import { deriveKernelStatus } from "@/kernel/status";
import {
  KERNEL_LOCAL_CODES,
  KernelRpcError,
  type JsonObject,
  type JsonValue,
  type KernelClient,
  type KernelEvent,
  type KernelInfo,
  type KernelState,
  type KernelStatus,
  type RemoteEventResultPayload,
} from "@/kernel/types";
import type { KernelRuntime } from "@/kernel/client";
import builtinPanels from "@/panels/builtin.panels.json";
import { createPanelRegistry } from "@/panels/registry";
import type { PanelDefV3, PanelModule, PanelProps, PanelRegistry } from "@/panels/types";
import { t } from "@/lib/i18n";
import { createMockHost, type MockHost, type MockHostOptions } from "./mockHost";
import {
  createDefaultRpcTable,
  createDefaultStreamTable,
  type DefaultRpcEntry,
  type DefaultRpcHandler,
  type DefaultRpcTable,
  type DefaultsMode,
  type DefaultStreamTable,
} from "./e2e/rpcDefaults";

export const MOCK_KERNEL_BASE_URL = "http://127.0.0.1:5555/g/mock";
export const MOCK_KERNEL_VERSION = "0.4.0-rc.2";

export interface MockKernelCall {
  ns: string;
  method: string;
  args: JsonObject;
}

export type MockKernelHandler = (args: JsonObject) => JsonValue | Promise<JsonValue>;

export type MockStreamSpec =
  readonly JsonValue[] | ((args: JsonObject, signal?: AbortSignal) => AsyncIterable<JsonValue>);

export interface MockKernelOptions {
  /** 初始 kernel_info 覆盖（state 缺省 ready，generation 缺省 1，kernelVersion 缺省 0.4.0-rc.2）。 */
  info?: Partial<KernelInfo>;
  /** 初始延迟读数（缺省 0）。 */
  latencyMs?: number | null;
  /** rpc 处理表：`ns/method` → 常量或 handler。 */
  rpc?: Record<string, MockKernelHandler | JsonValue>;
  /** 流处理表：`ns/method` → 预先产出的 items 或异步迭代器工厂。 */
  streams?: Record<string, MockStreamSpec>;
  /** 初始事件队列。 */
  events?: KernelEvent[];
  /** 未注册方法时的兜底 handler；缺省 undefined = 抛 mock/not-found。 */
  defaultHandler?: MockKernelHandler;
  /**
   * W9-I：启用开箱默认应答表（`./e2e/rpcDefaults`，覆盖 27 面板 + DSH 原生 ns）。
   *   · undefined / false = 关闭（既有行为：未注册方法抛 mock/not-found）；
   *   · true | "empty"    = 空态（列表为空、统计为 0）；
   *   · "seeded"          = 有数据态（每域带代表性数据，写操作落在表内内存 store）。
   * 优先级：显式 handle/options.rpc → options.defaultHandler → 默认表 →（启用时）`{}` 兜底。
   */
  useDefaults?: boolean | DefaultsMode;
  /** restart 被调用时的同步回调（测试可在此把状态改回 ready）。 */
  onRestart?: (reason: string | undefined) => void;
}

export interface MockKernel {
  client: KernelClient;
  runtime: KernelRuntime;
  /** 成功的 rpc 调用记录（含未命中 handler 的调用；失败调用也记录）。 */
  calls: MockKernelCall[];
  streamCalls: { ns: string; method: string; args: JsonObject }[];
  /** restart 原因记录（runtime.restart / gateway.restart）。 */
  restarts: (string | undefined)[];
  /** runtime.respondEvent 收到的回执（审批卡/提问卡）。 */
  respondedEvents: RemoteEventResultPayload[];
  handle(ns: string, method: string, handler: MockKernelHandler | JsonValue): void;
  unhandle(ns: string, method: string): void;
  setStream(ns: string, method: string, spec: MockStreamSpec): void;
  /** 下一次调用 `ns/method` 失败（FIFO，一次性）。 */
  failNext(ns: string, method: string, code?: string, message?: string): void;
  setInfo(patch: Partial<KernelInfo>): void;
  setState(state: KernelState, extra?: Partial<KernelInfo>): void;
  setLatency(ms: number | null): void;
  emit(event: KernelEvent): void;
  emitEvent(name: string, ...args: JsonValue[]): void;
  emitWaterfall(event: string, eventId: string, agentId: string, request: JsonObject): void;
  reset(): void;
}

interface Failure {
  code: string;
  message: string;
}

const EMPTY_OBJECT: JsonObject = {};

/** 默认表条目 → MockKernelHandler（函数直接调用；常量原样返回）；表里没有时按模式兜底。 */
function defaultHandlerFor(
  table: DefaultRpcTable,
  key: string,
  mode: DefaultsMode | null
): MockKernelHandler | undefined {
  const entry: DefaultRpcEntry | undefined = table[key];
  if (entry !== undefined) {
    if (typeof entry === "function") {
      return (args: JsonObject): JsonValue => (entry as DefaultRpcHandler)(args) as JsonValue;
    }
    return (): JsonValue => entry as JsonValue;
  }
  if (mode !== null) return (): JsonValue => ({});
  return undefined;
}

/** 默认流表条目 → MockStreamSpec（帧数组或按 args 产帧的工厂）。 */
function defaultStreamFor(table: DefaultStreamTable, key: string): MockStreamSpec | undefined {
  const entry = table[key];
  if (entry === undefined) return undefined;
  if (typeof entry === "function") {
    const factory = entry;
    return (args) =>
      (async function* () {
        for (const item of factory(args)) yield item;
      })();
  }
  return entry;
}

export function createMockKernel(options: MockKernelOptions = {}): MockKernel {
  let info: KernelInfo = {
    state: "ready",
    generation: 1,
    kernelVersion: MOCK_KERNEL_VERSION,
    baseUrl: MOCK_KERNEL_BASE_URL,
    ...options.info,
  };
  if (info.state === "ready" && info.baseUrl === undefined) info.baseUrl = MOCK_KERNEL_BASE_URL;
  // 真实 kernel_info 仅在 ready 时带 baseUrl：非 ready 且未显式提供时去掉（与 F11 同构）。
  if (info.state !== "ready" && options.info?.baseUrl === undefined) {
    const { baseUrl: _drop, ...rest } = info;
    void _drop;
    info = rest;
  }
  let latencyMs: number | null = options.latencyMs === undefined ? 0 : options.latencyMs;

  const calls: MockKernelCall[] = [];
  const streamCalls: MockKernelCall[] = [];
  const restarts: (string | undefined)[] = [];
  const respondedEvents: RemoteEventResultPayload[] = [];
  const handlers = new Map<string, MockKernelHandler>();
  const streams = new Map<string, MockStreamSpec>();
  const defaultsMode: DefaultsMode | null =
    options.useDefaults === true
      ? "empty"
      : options.useDefaults === "empty" || options.useDefaults === "seeded"
        ? options.useDefaults
        : null;
  const defaultRpc: DefaultRpcTable =
    defaultsMode === null ? {} : createDefaultRpcTable(defaultsMode);
  const defaultStreams: DefaultStreamTable =
    defaultsMode === null ? {} : createDefaultStreamTable(defaultsMode);
  const failures = new Map<string, Failure[]>();
  const gatewayListeners = new Set<() => void>();
  const statusListeners = new Set<(s: KernelStatus) => void>();
  const generation = () => info.generation;

  // ── 事件队列 ──
  const eventQueue: KernelEvent[] = (options.events ?? []).map((e) => e);
  type Waiter = {
    filter: string[] | undefined;
    resolve: (result: IteratorResult<KernelEvent>) => void;
  };
  const waiters: Waiter[] = [];

  const matchesFilter = (event: KernelEvent, filter: string[] | undefined): boolean => {
    if (filter === undefined || filter.length === 0) return true;
    if (event.kind === "emit" || event.kind === "waterfall") return filter.includes(event.event);
    return true;
  };

  const pushEvent = (event: KernelEvent): void => {
    const idx = waiters.findIndex((w) => matchesFilter(event, w.filter));
    if (idx >= 0) {
      const [w] = waiters.splice(idx, 1);
      w?.resolve({ value: event, done: false });
      return;
    }
    eventQueue.push(event);
  };

  const keyOf = (ns: string, method: string): string => `${ns}/${method}`;

  for (const [key, value] of Object.entries(options.rpc ?? {})) {
    handlers.set(key, typeof value === "function" ? (value as MockKernelHandler) : () => value);
  }
  for (const [key, spec] of Object.entries(options.streams ?? {})) streams.set(key, spec);

  const currentStatus = (): KernelStatus => deriveKernelStatus(info, latencyMs);
  const notifyGateway = (): void => {
    for (const l of [...gatewayListeners]) l();
  };
  const notifyStatus = (): void => {
    const next = currentStatus();
    for (const l of [...statusListeners]) l(next);
  };
  const applyInfo = (next: KernelInfo): void => {
    info = next;
    notifyGateway();
    notifyStatus();
  };

  const doRestart = async (reason?: string): Promise<void> => {
    restarts.push(reason);
    options.onRestart?.(reason);
    // 与真 gateway 一致：ready / restarting / failed 时先乐观转 restarting；starting 保持不变。
    if (info.state === "ready" || info.state === "restarting" || info.state === "failed") {
      applyInfo({ ...info, state: "restarting" });
    }
  };

  const client: KernelClient = {
    async rpc<T = JsonValue>(
      ns: string,
      method: string,
      args: JsonObject = EMPTY_OBJECT
    ): Promise<T> {
      calls.push({ ns, method, args });
      if (info.state !== "ready" || info.baseUrl === undefined) {
        const code =
          info.state === "starting" || info.state === "restarting"
            ? KERNEL_LOCAL_CODES.starting
            : KERNEL_LOCAL_CODES.notReady;
        throw new KernelRpcError(code, `kernel is ${info.state}`);
      }
      const key = keyOf(ns, method);
      const queued = failures.get(key);
      if (queued !== undefined && queued.length > 0) {
        const failure = queued.shift();
        if (failure !== undefined) throw new KernelRpcError(failure.code, failure.message);
      }
      const handler =
        handlers.get(key) ??
        options.defaultHandler ??
        defaultHandlerFor(defaultRpc, key, defaultsMode);
      if (handler === undefined) {
        throw new KernelRpcError("mock/not-found", `mockKernel: no handler for ${key}`);
      }
      const value = await handler(args);
      return value as T;
    },
    stream(
      ns: string,
      method: string,
      args: JsonObject = EMPTY_OBJECT,
      opts: { signal?: AbortSignal } = {}
    ): AsyncIterable<JsonValue> {
      streamCalls.push({ ns, method, args });
      const key = keyOf(ns, method);
      const spec = streams.get(key) ?? defaultStreamFor(defaultStreams, key);
      const ready = info.state === "ready" && info.baseUrl !== undefined;
      async function* gen(): AsyncGenerator<JsonValue, void, undefined> {
        if (!ready) {
          throw new KernelRpcError(KERNEL_LOCAL_CODES.starting, `kernel is ${info.state}`);
        }
        if (spec === undefined) return;
        if (typeof spec === "function") {
          for await (const item of spec(args, opts.signal)) {
            if (opts.signal?.aborted === true) return;
            yield item;
          }
          return;
        }
        for (const item of spec) {
          if (opts.signal?.aborted === true) return;
          yield item;
        }
      }
      return gen();
    },
    events(filter?: string[]): AsyncIterable<KernelEvent> {
      const filterCopy = filter === undefined ? undefined : [...filter];
      async function* gen(): AsyncGenerator<KernelEvent, void, undefined> {
        for (;;) {
          const idx = eventQueue.findIndex((e) => matchesFilter(e, filterCopy));
          if (idx >= 0) {
            const [ev] = eventQueue.splice(idx, 1);
            if (ev !== undefined) yield ev;
            continue;
          }
          const next = await new Promise<IteratorResult<KernelEvent>>((resolve) => {
            waiters.push({ filter: filterCopy, resolve });
          });
          if (next.done === true) return;
          if (next.value !== undefined) yield next.value;
        }
      }
      return gen();
    },
    status(): KernelStatus {
      return currentStatus();
    },
    subscribeStatus(fn: (s: KernelStatus) => void): () => void {
      statusListeners.add(fn);
      return () => {
        statusListeners.delete(fn);
      };
    },
  };

  const gateway = {
    getSnapshot: () => info,
    subscribe(listener: () => void): () => void {
      gatewayListeners.add(listener);
      return () => {
        gatewayListeners.delete(listener);
      };
    },
    start: async () => undefined,
    refresh: async () => info,
    restart: doRestart,
    logTail: async () => [],
    waitForReady: async () => info,
    markLatency: (ms: number) => {
      latencyMs = ms;
      notifyStatus();
    },
    getLatency: () => latencyMs,
    setOnGenerationChange: () => undefined,
    dispose: () => undefined,
  };

  const runtime = {
    gateway,
    // mux / hub 仅供类型完整；mock 不经过它们（events/stream 由 client 直接实现）。
    mux: {},
    hub: {},
    client,
    start: async () => undefined,
    restart: doRestart,
    respondEvent: async (payload: RemoteEventResultPayload) => {
      respondedEvents.push(payload);
    },
    dispose: () => undefined,
  } as unknown as KernelRuntime;

  return {
    client,
    runtime,
    calls,
    streamCalls,
    restarts,
    respondedEvents,
    handle(ns, method, handler) {
      handlers.set(keyOf(ns, method), typeof handler === "function" ? handler : () => handler);
    },
    unhandle(ns, method) {
      handlers.delete(keyOf(ns, method));
    },
    setStream(ns, method, spec) {
      streams.set(keyOf(ns, method), spec);
    },
    failNext(ns, method, code = "mock/failure", message = "mock failure") {
      const key = keyOf(ns, method);
      const list = failures.get(key) ?? [];
      list.push({ code, message });
      failures.set(key, list);
    },
    setInfo(patch) {
      applyInfo({ ...info, ...patch });
    },
    setState(state, extra = {}) {
      const next: KernelInfo = { ...info, ...extra, state };
      if (state === "ready") {
        next.baseUrl = extra.baseUrl ?? info.baseUrl ?? MOCK_KERNEL_BASE_URL;
        if (extra.generation === undefined) next.generation = info.generation + 0;
      }
      applyInfo(next);
    },
    setLatency(ms) {
      latencyMs = ms;
      // 换新快照引用：useSyncExternalStore 以 Object.is 比较 getSnapshot()，同引用不会触发重渲染。
      applyInfo({ ...info });
    },
    emit(event) {
      pushEvent(
        event.kind === "ready" || event.kind === "reset"
          ? event
          : { ...event, generation: generation() }
      );
    },
    emitEvent(name, ...args) {
      pushEvent({ kind: "emit", event: name, args, generation: generation() });
    },
    emitWaterfall(event, eventId, agentId, request) {
      pushEvent({ kind: "waterfall", event, eventId, agentId, request, generation: generation() });
    },
    reset() {
      calls.length = 0;
      streamCalls.length = 0;
      restarts.length = 0;
      respondedEvents.length = 0;
      failures.clear();
      eventQueue.length = 0;
      waiters.length = 0;
    },
  };
}

// ── AppServices 组装（壳/面板集成测试用）──────────────────────────────────

export interface MockServicesOptions {
  kernel?: MockKernel;
  kernelOptions?: MockKernelOptions;
  host?: MockHost;
  hostOptions?: MockHostOptions;
  registry?: PanelRegistry;
  /** 不注册内置 27 面板存根（要手工注册时传 true）。 */
  skipBuiltinPanels?: boolean;
  /** 自定义 navigate 记录方式（缺省：记录到 navigations 并调 navigateHash）。 */
  navigate?: (hash: string, opts?: { replace?: boolean }) => void;
}

export interface MockServices {
  services: AppServices;
  kernel: MockKernel;
  host: MockHost;
  registry: PanelRegistry;
  /** 每次 navigate 调用的 hash 列表（按调用顺序）。 */
  navigations: string[];
}

/** 内置面板存根组件：只渲染 `panel-<id>` + 参数串（不 import 真实 src/panels/<id> 模块）。 */
function stubPanelModule(): PanelModule {
  function StubPanel(props: PanelProps): ReactElement {
    return createElement(
      "div",
      { "data-testid": `panel-${props.panelId}`, "data-panel-id": props.panelId },
      props.params.toString()
    );
  }
  return { default: StubPanel };
}

/** 创建一个带 27 个内置面板存根的注册表（不加载真实面板代码）。 */
export function createStubRegistry(): PanelRegistry {
  const registry = createPanelRegistry();
  for (const def of builtinPanels as unknown as PanelDefV3[]) {
    registry.register(def, stubPanelModule());
  }
  return registry;
}

/** 组装一套 mock AppServices（内核 ready、宿主内存版、27 面板存根、navigate 记录）。 */
export function createMockServices(options: MockServicesOptions = {}): MockServices {
  // W9-I：自建 kernel 时默认启用开箱应答表（空态）；显式传 kernelOptions.useDefaults 可覆盖（false 关闭）。
  const kernel =
    options.kernel ?? createMockKernel({ useDefaults: true, ...options.kernelOptions });
  const host = options.host ?? createMockHost(options.hostOptions ?? {});
  const registry =
    options.registry ??
    (options.skipBuiltinPanels === true ? createPanelRegistry() : createStubRegistry());
  const navigations: string[] = [];
  const navigate =
    options.navigate ??
    ((hash: string, opts?: { replace?: boolean }): void => {
      navigations.push(hash);
      navigateHash(hash, opts ?? {});
    });
  const services: AppServices = {
    runtime: kernel.runtime,
    host: host.host,
    registry,
    navigate,
    i18n: { t, locale: "zh-CN" },
  };
  return { services, kernel, host, registry, navigations };
}
