// panels/host/events.ts — 面板事件总线（PanelProps.events：on("activate"|"deactivate"|"params"|…)）。
// 每个面板实例一个独立 bus；壳在生命周期节点 emit。

import type { PanelEventBus, PanelEventMap } from "../types";

type Handler<T> = (payload: T) => void;

export interface MutablePanelEventBus extends PanelEventBus {
  clear(): void;
}

export function createPanelEventBus(): MutablePanelEventBus {
  const handlers = new Map<keyof PanelEventMap, Set<Handler<never>>>();

  return {
    on(event, handler) {
      let set = handlers.get(event);
      if (set === undefined) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(handler as Handler<never>);
      return () => {
        set?.delete(handler as Handler<never>);
      };
    },
    off(event, handler) {
      handlers.get(event)?.delete(handler as Handler<never>);
    },
    emit(event, payload) {
      const set = handlers.get(event);
      if (set === undefined) return;
      for (const handler of [...set]) (handler as Handler<typeof payload>)(payload);
    },
    clear() {
      handlers.clear();
    },
  };
}
