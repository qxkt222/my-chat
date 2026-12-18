// router/useNavStore.ts — 导航状态唯一入口。
//
// 状态与地址栏是双向的：
//   navigate() → 立刻更新内存状态 + 写 hash + 记 localStorage；
//   hashchange（浏览器前进/后退、手改地址、中键新标签）→ 回填内存状态。
// 两边的收口都放在本模块，保证整个应用只有一个 hashchange 监听器。
//
// 持久化语义（重启后回到上次面板）：
//   初始 panel 优先级：hash 里的合法可用面板 → localStorage["nav_panel"] → dashboard。
//   hash 为空、靠 localStorage 恢复时**不改写 hash**——地址栏保持用户/系统给的
//   原样，避免初始化阶段触发一次多余的 hashchange。
//
// 插件运行时（src/stores/usePluginRuntimeStore）联动：被停用的面板等同于非法面板，
// 存储值 / hash / navigate 一律回退；当前面板被停用或被摘除时自动切回回退落点。
// 「可用」= 已注册 + enabled !== false + status 不是 failed / pending-restart。

import { create } from "zustand";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";
import { currentLocation, navigate as writeHash, subscribeHash } from "./hashRouter";
import {
  isPanelAvailable,
  isPanelAvailableWith,
  isPanelId,
  resolveFallbackPanel,
  type PanelId,
} from "./routes";

/** 上次浏览的面板。只存 panel id；参数不进持久化（会话 id 等会失效）。 */
const NAV_PANEL_KEY = "nav_panel";

export interface NavState {
  panel: PanelId;
  params: Record<string, string>;
  navigate: (panel: PanelId, params?: Record<string, string>) => void;
}

function sameParams(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((k) => a[k] === b[k]);
}

/** 从 localStorage 读上次面板。非法/已停用/存储不可用一律当「没有」。 */
function readStoredPanel(): PanelId | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(NAV_PANEL_KEY);
    return raw !== null && isPanelAvailable(raw) ? raw : null;
  } catch {
    // 隐私模式 / 存储被禁用：不影响导航，只是无法跨重启恢复。
    return null;
  }
}

/** 记住当前面板。写失败不应打断导航。 */
function persistPanel(panel: PanelId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(NAV_PANEL_KEY, panel);
  } catch {
    // 同上：配额/禁用时静默降级。
  }
}

interface HashInfo {
  /** 地址栏里明确写了、已注册且可用的面板；否则 null */
  panel: PanelId | null;
  /** 地址栏写的是已注册但不可用（被停用/失败）的面板 */
  blocked: boolean;
  params: Record<string, string>;
}

/**
 * 解析 hash 里的面板 token。
 * 注意不能用 parseHash 的结果判断：空 hash 也会被宽容地解析成 dashboard，
 * 那样就分不清「用户显式在 dashboard」和「没有 hash」了。
 */
function readHashInfo(): HashInfo {
  if (typeof window === "undefined") return { panel: null, blocked: false, params: {} };
  const raw = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  // noUncheckedIndexedAccess 下 [0] 可能是 undefined，显式兜底。
  const token = (raw.split("?")[0] ?? "").replace(/^\/+/, "").replace(/\/+$/, "");
  if (!isPanelId(token)) return { panel: null, blocked: false, params: {} };
  if (!isPanelAvailable(token)) {
    return { panel: null, blocked: true, params: currentLocation().params };
  }
  return { panel: token, blocked: false, params: currentLocation().params };
}

// 初始值：hash 有合法可用 panel 就用它；hash 指向已停用面板则回退落点；
// 没有 hash 时恢复上次面板；都没有就 dashboard（dashboard 不可用时取第一个可用面板）。
const hashInfo = readHashInfo();
const initialPanel: PanelId =
  hashInfo.panel ??
  (hashInfo.blocked ? resolveFallbackPanel() : (readStoredPanel() ?? resolveFallbackPanel()));
const initialParams: Record<string, string> =
  hashInfo.panel !== null || hashInfo.blocked ? hashInfo.params : {};

// 深链落地后立即记住，下一次纯本地启动也能回到同一面板。
persistPanel(initialPanel);

export const useNavStore = create<NavState>((set) => ({
  panel: initialPanel,
  params: initialParams,
  navigate: (panel, params) => {
    // 不可用面板（被停用/加载失败/未注册）不允许成为当前面板：回退到默认落点，
    // 且不携带原面板的参数（那些参数对被回退的面板没有意义）。
    const available = isPanelAvailable(panel);
    const target = available ? panel : resolveFallbackPanel();
    const nextParams = available ? (params ?? {}) : {};
    // 先改内存再写 hash：即使 hashchange 是异步派发的，UI 也能在同一帧切到目标面板。
    set({ panel: target, params: nextParams });
    persistPanel(target);
    writeHash(target, nextParams);
  },
}));

// 浏览器侧只改 hash 的路径统一在这里回填，同时把「最新的面板」记为下次启动的落点。
// parseHash 已把不可用/非法面板回退到 resolveFallbackPanel()；这里再兜一次，
// 防止 store 在 parseHash 与回调之间变化（例如 dashboard 被停用）。
subscribeHash((location) => {
  const panel = isPanelAvailable(location.panel) ? location.panel : resolveFallbackPanel();
  persistPanel(panel);
  const state = useNavStore.getState();
  if (state.panel === panel && sameParams(state.params, location.params)) return;
  useNavStore.setState({ panel, params: location.params });
});

// 当前面板被停用 / 加载失败 / 热开启失败 → 立刻回退，不等下一次渲染。
usePluginRuntimeStore.subscribe((state, prev) => {
  if (state.enabled === prev.enabled && state.status === prev.status) return;
  const current = useNavStore.getState().panel;
  if (isPanelAvailableWith(current, state)) return;
  const fallback = resolveFallbackPanel();
  if (fallback === current) return;
  useNavStore.getState().navigate(fallback);
});
