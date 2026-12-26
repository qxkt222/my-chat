// src/test/setup.ts — 全局测试 setup（vite.config.ts test.setupFiles）
//
// isolate: false 下 worker 跨测试文件复用同一个 jsdom / 模块图，但 Vitest 5 只在
// isolate: true 时于每个文件开头执行 mocker.reset() + resetModules()。由此有三类
// 跨文件串味，本文件在「每个测试文件开始前」统一兜住（setupFile 每文件都会重新求值）：
//
// 1. 模块缓存：前一个文件求值过的「消费者模块」（如 backup.ts 导入 @tauri-apps/api/core）
//    带着旧 mock 实例留在缓存里；后一个文件即使自己 vi.mock 了同一依赖，导入的消费者
//    仍绑定旧 mock。→ vi.resetModules()，与 isolate: true 的模块语义对齐。
// 2. window/document 上的事件监听：模块级安装的全局监听（如 useChatStore 顶层装的
//    Ctrl+N 捕获监听）在 resetModules 后旧闭包实例仍挂在 window 上，且 stopImmediatePropagation
//    会抢在新文件的监听器之前消费事件。→ 追踪并在文件边界摘除测试期间挂上的监听。
// 3. 进程级全局量：fake timers / stubGlobal / stubEnv / localStorage / DOM 残留。
//
// 测试约定：不要依赖跨文件共享的可变模块状态（与 isolate: true 保持一致）。
import { afterAll, afterEach, vi } from "vitest";

type TrackedListener = {
  type: string;
  listener: EventListenerOrEventListenerObject;
  capture: boolean;
  detach: () => void;
};

type ListenerTracker = {
  active: boolean;
  /** target（window/document/元素）→ 测试期间挂上的监听器 */
  targets: Map<EventTarget, TrackedListener[]>;
};

type PatchedEventTarget = typeof EventTarget.prototype & {
  __myChatOrigAdd__?: EventTarget["addEventListener"];
  __myChatOrigRemove__?: EventTarget["removeEventListener"];
};

const TRACKER_KEY = "__myChatTestListenerTracker__";

function getTracker(): ListenerTracker {
  const g = globalThis as unknown as Record<string, ListenerTracker | undefined>;
  const existing = g[TRACKER_KEY];
  if (existing) return existing;
  const created: ListenerTracker = { active: false, targets: new Map() };
  g[TRACKER_KEY] = created;
  return created;
}

function captureOf(options?: boolean | EventListenerOptions): boolean {
  return typeof options === "boolean" ? options : Boolean(options?.capture);
}

/** node 与 jsdom 的 EventTarget 原型可能不是同一个对象，按原型各自打补丁一次 */
function installListenerTracking(): void {
  if (typeof EventTarget === "undefined") return;
  const tracker = getTracker();
  const proto = EventTarget.prototype as PatchedEventTarget;
  if (proto.__myChatOrigAdd__) return;
  const origAdd = proto.addEventListener;
  const origRemove = proto.removeEventListener;
  proto.__myChatOrigAdd__ = origAdd;
  proto.__myChatOrigRemove__ = origRemove;

  proto.addEventListener = function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ) {
    if (tracker.active && listener) {
      const capture = captureOf(options);
      const list = tracker.targets.get(this) ?? [];
      const exists = list.some(
        (l) => l.type === type && l.listener === listener && l.capture === capture
      );
      if (!exists) {
        const target = this;
        list.push({
          type,
          listener,
          capture,
          detach: () => origRemove.call(target, type, listener, capture),
        });
        tracker.targets.set(this, list);
      }
    }
    return origAdd.call(this, type, listener, options);
  } as typeof proto.addEventListener;

  proto.removeEventListener = function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ) {
    if (listener) {
      const capture = captureOf(options);
      const list = tracker.targets.get(this);
      const idx = list?.findIndex(
        (l) => l.type === type && l.listener === listener && l.capture === capture
      );
      if (list && idx !== undefined && idx >= 0) list.splice(idx, 1);
    }
    return origRemove.call(this, type, listener, options);
  } as typeof proto.removeEventListener;
}

/**
 * 清掉 React 事件委托的「已监听」标记（`_reactListening<随机串>`）。
 * React 以标记位决定是否给容器/body 挂事件监听；我们摘掉它挂在旧文件容器上的监听后，
 * 标记若还在，新文件里 React（模块缓存复用、随机串不变）会以为 body 已监听而跳过重挂，
 * 导致 createPortal 到 body 的弹层（Dialog 等）点击全部失效。
 */
function clearReactListeningMarkers(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key.startsWith("_reactListening")) delete record[key];
  }
}

/** 摘除上一个测试文件遗留的 window/document 监听器（等价于 isolate: true 换新环境） */
function detachTrackedListeners(): void {
  const tracker = getTracker();
  for (const [target, list] of tracker.targets) {
    clearReactListeningMarkers(target);
    for (const item of list) item.detach();
  }
  tracker.targets.clear();
  if (typeof document !== "undefined") {
    clearReactListeningMarkers(document);
    clearReactListeningMarkers(document.documentElement);
    clearReactListeningMarkers(document.body);
  }
  if (typeof window !== "undefined") clearReactListeningMarkers(window);
}

installListenerTracking();
detachTrackedListeners();
vi.resetModules();
getTracker().active = true;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    // node 环境没有 Storage 实现，忽略
  }
});

afterAll(() => {
  detachTrackedListeners();
  getTracker().active = false;
});
