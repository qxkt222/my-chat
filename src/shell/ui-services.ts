// shell/ui-services.ts — 壳内 ui 面服务（03 §3.3-C）：toast / confirm / navigate / palette / inspector / statusBar / nowPlaying。
// 面板与插件不直接改壳状态：一律调用这里的函数（ui.toast → pushToast 等）；导航由 app 启动时 bindNavigate 注入。
// W7-A 补齐：palette 引用源注册（@ 前缀）、快捷键用户覆盖读写（mychat_shell.keymap）、NowPlaying 控制回调注册
//          （播放控制器归 W9-E `src/shell/nowplaying/**`，本文件只定义壳 ↔ 控制器的接缝）。

import type { NowPlayingState, StatusBarItem, ToastKind, ToastOptions } from "./state/shellStore";
import { useShellStore } from "./state/shellStore";
import { paletteRegistry, type PaletteProvider } from "./paletteRegistry";
import type { InspectorSlot } from "./state/shellStore";
import { registerReferenceSource, type ReferenceSource } from "./paletteReferences";
import { getKeymapOverrides, resetKeymapBinding, setKeymapBinding } from "./keymapActions";
import type { KeymapEditResult } from "./keymap";

export type NavigateFn = (hash: string, opts?: { replace?: boolean }) => void;

let navigateImpl: NavigateFn = () => undefined;

/** app 层启动时把 hash 路由写函数绑定进来。 */
export function bindUiNavigate(fn: NavigateFn): void {
  navigateImpl = fn;
}

/** NowPlaying 控制动作（播放控制器经 registerNowPlayingControls 注入）。 */
export type NowPlayingAction = "prev" | "toggle" | "next";

export interface NowPlayingControls {
  prev?: () => void;
  toggle?: () => void;
  next?: () => void;
}

let nowPlayingControls: NowPlayingControls = {};

/** 注册播放控制回调（W9-E 播放控制器调用）；返回注销函数。 */
export function registerNowPlayingControls(controls: NowPlayingControls): () => void {
  nowPlayingControls = { ...controls };
  return () => {
    nowPlayingControls = {};
  };
}

/** 读取当前是否注册了某控制（NowPlayingBar 用来决定按钮可用性）。 */
export function hasNowPlayingControl(action: NowPlayingAction): boolean {
  return nowPlayingControls[action] !== undefined;
}

/** 触发播放控制动作；无控制器时返回 false。 */
export function dispatchNowPlayingAction(action: NowPlayingAction): boolean {
  const fn = nowPlayingControls[action];
  if (fn === undefined) return false;
  fn();
  return true;
}

export interface UiServices {
  toast(kind: ToastKind, message: string, opts?: ToastOptions): string;
  notify(title: string, body?: string): string;
  confirm(req: {
    title: string;
    message?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
  }): Promise<boolean>;
  navigate(hash: string, opts?: { replace?: boolean }): void;
  registerPaletteProvider(provider: PaletteProvider): () => void;
  /** `@` 引用源（会话/笔记/角色/知识库 → 命令面板与聊天输入框共用）。 */
  registerReferenceSource(source: ReferenceSource): () => void;
  /** 快捷键用户覆盖（FC-14 `mychat_shell.keymap`）。 */
  getKeymapOverrides(): Record<string, string>;
  setKeyBinding(bindingId: string, combo: string): KeymapEditResult;
  resetKeyBinding(bindingId: string): Record<string, string>;
  setInspector(slot: InspectorSlot | null): void;
  clearInspector(): void;
  setStatusBarItem(item: StatusBarItem): void;
  removeStatusBarItem(id: string): void;
  setNowPlaying(np: NowPlayingState | null): void;
  setNowPlayingCollapsed(collapsed: boolean): void;
  nowPlayingAction(action: NowPlayingAction): boolean;
}

export const uiServices: UiServices = {
  toast: (kind, message, opts) => useShellStore.getState().pushToast(kind, message, opts),
  notify: (title, body) =>
    useShellStore.getState().pushNotification(body === undefined ? { title } : { title, body }),
  confirm: (req) => useShellStore.getState().requestConfirm(req),
  navigate: (hash, opts) => {
    navigateImpl(hash, opts);
  },
  registerPaletteProvider: (provider) => paletteRegistry.registerProvider(provider),
  registerReferenceSource: (source) => registerReferenceSource(source),
  getKeymapOverrides: () => getKeymapOverrides(),
  setKeyBinding: (bindingId, combo) => setKeymapBinding(bindingId, combo),
  resetKeyBinding: (bindingId) => resetKeymapBinding(bindingId),
  setInspector: (slot) => {
    useShellStore.getState().setInspectorSlot(slot);
  },
  clearInspector: () => {
    useShellStore.getState().setInspectorSlot(null);
  },
  setStatusBarItem: (item) => {
    useShellStore.getState().setStatusItem(item);
  },
  removeStatusBarItem: (id) => {
    useShellStore.getState().removeStatusItem(id);
  },
  setNowPlaying: (np) => {
    useShellStore.getState().setNowPlaying(np);
  },
  setNowPlayingCollapsed: (collapsed) => {
    useShellStore.getState().setNowPlayingCollapsed(collapsed);
  },
  nowPlayingAction: (action) => dispatchNowPlayingAction(action),
};
