// shell/state/shellStore.ts — 壳态单例（zustand）：空间、侧栏/检查器、主题、命令面板、固定/最近、通知、播放条。
// 仅壳与 kit 使用；面板不得直接 import 本模块（经 ui 面服务 @/shell/ui-services 与 PanelProps 交互）。
// 偏好持久化（mychat_shell 域）由 W5-E kernel-prefs 接管；W3-C/W7-A 在 localStorage 读写壳的最小键集（见 prefs.ts）。
// W7-A：spaceTone（按空间变气质）、paletteMode/paletteInitialQuery（Ctrl+Shift+F 直达搜索段）、activePanelId、
//       通知清除、NowPlaying 折叠、确认框多次请求串行（不静默吞前一个）。

import type { ReactNode } from "react";
import { create } from "zustand";
import type { Space } from "@/panels/types";
import {
  ACCENT_PRESET_LIST,
  THEME_PREFERENCE_LIST,
  applySpace,
  type AccentPreset,
  type ThemePreference,
} from "../domTheme";
import { saveShellPref } from "../prefs";

export type { AccentPreset, ThemePreference };

export const ACCENT_PRESETS: readonly AccentPreset[] = ACCENT_PRESET_LIST;
export const THEME_PREFERENCES: readonly ThemePreference[] = THEME_PREFERENCE_LIST;
export const MAX_PINNED = 9;
export const MAX_RECENT = 12;
export const MAX_NOTIFICATIONS = 50;
export const MAX_TOASTS = 8;

/** 打开命令面板时的初始段：default（三段混排）/ commands（> 命令）/ search（Ctrl+Shift+F 直达搜索段）。 */
export type PaletteOpenMode = "default" | "commands" | "search";

export interface InspectorSlot {
  id: string;
  title?: string;
  node: ReactNode;
}

export interface StatusBarItem {
  id: string;
  label: string;
  align?: "left" | "right";
  order?: number;
  tone?: "default" | "warning" | "error";
}

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  body?: string;
  createdAt: number;
  read: boolean;
}

export interface NowPlayingState {
  kind: "track" | "episode" | "video";
  title: string;
  subtitle?: string;
  playing: boolean;
  progressMs?: number;
  durationMs?: number;
}

export interface ConfirmRequest {
  id: string;
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

export interface ToastOptions {
  ttlMs?: number;
}

export interface ShellState {
  space: Space;
  /** 按空间变气质（true = 工作紧凑 / 娱乐宽松；false = 始终紧凑）。 */
  spaceTone: boolean;
  sidebarCollapsed: boolean;
  inspectorOpen: boolean;
  theme: ThemePreference;
  accent: AccentPreset;
  /** 当前路由面板 id（Ctrl+N 面板上下文新建用；由 ShellLayout 同步）。 */
  activePanelId: string | null;
  paletteOpen: boolean;
  /** 每次打开 +1（命令面板以它为 key 重置本地输入/选中态，避免 effect 里 setState）。 */
  paletteSeq: number;
  /** 打开时的模式：default 三段混排；commands = `>`；search = 直接进搜索段（Ctrl+Shift+F）。 */
  paletteMode: PaletteOpenMode;
  /** 打开时的初始输入（缺省按模式：commands → ">"；其余 ""）。 */
  paletteInitialQuery: string;
  pinned: string[];
  recent: string[];
  inspectorSlot: InspectorSlot | null;
  statusItems: Record<string, StatusBarItem>;
  toasts: ToastItem[];
  notifications: NotificationItem[];
  nowPlaying: NowPlayingState | null;
  nowPlayingCollapsed: boolean;
  confirm: ConfirmRequest | null;

  setSpace(space: Space): void;
  setSpaceTone(follow: boolean): void;
  toggleSidebar(): void;
  setSidebarCollapsed(collapsed: boolean): void;
  toggleInspector(): void;
  setInspectorOpen(open: boolean): void;
  setTheme(theme: ThemePreference): void;
  setAccent(accent: AccentPreset): void;
  setActivePanel(panelId: string | null): void;
  openPalette(opts?: {
    commandsOnly?: boolean;
    mode?: PaletteOpenMode;
    initialQuery?: string;
  }): void;
  closePalette(): void;
  togglePalette(): void;
  setInspectorSlot(slot: InspectorSlot | null): void;
  setStatusItem(item: StatusBarItem): void;
  removeStatusItem(id: string): void;
  pushToast(kind: ToastKind, message: string, opts?: ToastOptions): string;
  dismissToast(id: string): void;
  pushNotification(input: { title: string; body?: string }): string;
  markNotificationsRead(): void;
  dismissNotification(id: string): void;
  clearNotifications(): void;
  setNowPlaying(np: NowPlayingState | null): void;
  setNowPlayingCollapsed(collapsed: boolean): void;
  toggleNowPlayingCollapsed(): void;
  requestConfirm(req: Omit<ConfirmRequest, "id" | "resolve">): Promise<boolean>;
  resolveConfirm(ok: boolean): void;
  togglePinned(id: string): void;
  pushRecent(id: string): void;
}

let seq = 0;

function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

function applySpaceToneToDocument(follow: boolean, space: Space): void {
  if (typeof document === "undefined") return;
  applySpace(document, follow ? space : "work");
}

export const useShellStore = create<ShellState>()((set, get) => ({
  space: "work",
  spaceTone: true,
  sidebarCollapsed: false,
  inspectorOpen: false,
  theme: "system",
  accent: "blue",
  activePanelId: null,
  paletteOpen: false,
  paletteSeq: 0,
  paletteMode: "default",
  paletteInitialQuery: "",
  pinned: [],
  recent: [],
  inspectorSlot: null,
  statusItems: {},
  toasts: [],
  notifications: [],
  nowPlaying: null,
  nowPlayingCollapsed: false,
  confirm: null,

  setSpace: (space) => {
    set({ space });
  },
  setSpaceTone: (follow) => {
    set({ spaceTone: follow });
    saveShellPref("spaceTone", follow ? "1" : "0");
    applySpaceToneToDocument(follow, get().space);
  },
  toggleSidebar: () => {
    set({ sidebarCollapsed: !get().sidebarCollapsed });
  },
  setSidebarCollapsed: (sidebarCollapsed) => {
    set({ sidebarCollapsed });
  },
  toggleInspector: () => {
    set({ inspectorOpen: !get().inspectorOpen });
  },
  setInspectorOpen: (inspectorOpen) => {
    set({ inspectorOpen });
  },
  setTheme: (theme) => {
    set({ theme });
  },
  setAccent: (accent) => {
    set({ accent });
  },
  setActivePanel: (activePanelId) => {
    if (get().activePanelId !== activePanelId) set({ activePanelId });
  },
  openPalette: (opts) => {
    const mode: PaletteOpenMode =
      opts?.mode ?? (opts?.commandsOnly === true ? "commands" : "default");
    set({
      paletteOpen: true,
      paletteMode: mode,
      paletteInitialQuery: opts?.initialQuery ?? (mode === "commands" ? ">" : ""),
      paletteSeq: get().paletteSeq + 1,
    });
  },
  closePalette: () => {
    set({ paletteOpen: false, paletteMode: "default", paletteInitialQuery: "" });
  },
  togglePalette: () => {
    if (get().paletteOpen)
      set({ paletteOpen: false, paletteMode: "default", paletteInitialQuery: "" });
    else
      set({
        paletteOpen: true,
        paletteMode: "default",
        paletteInitialQuery: "",
        paletteSeq: get().paletteSeq + 1,
      });
  },
  setInspectorSlot: (inspectorSlot) => {
    set({ inspectorSlot, ...(inspectorSlot === null ? {} : { inspectorOpen: true }) });
  },
  setStatusItem: (item) => {
    set({ statusItems: { ...get().statusItems, [item.id]: item } });
  },
  removeStatusItem: (id) => {
    const next = { ...get().statusItems };
    delete next[id];
    set({ statusItems: next });
  },
  pushToast: (kind, message, opts) => {
    const id = nextId("toast");
    set({ toasts: [...get().toasts, { id, kind, message }].slice(-MAX_TOASTS) });
    const ttl = opts?.ttlMs ?? (kind === "error" ? 6000 : 3000);
    if (ttl > 0 && typeof window !== "undefined") {
      window.setTimeout(() => {
        get().dismissToast(id);
      }, ttl);
    }
    return id;
  },
  dismissToast: (id) => {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
  pushNotification: (input) => {
    const id = nextId("notif");
    const item: NotificationItem = {
      id,
      title: input.title,
      createdAt: Date.now(),
      read: false,
      ...(input.body === undefined ? {} : { body: input.body }),
    };
    set({ notifications: [item, ...get().notifications].slice(0, MAX_NOTIFICATIONS) });
    return id;
  },
  markNotificationsRead: () => {
    set({ notifications: get().notifications.map((n) => (n.read ? n : { ...n, read: true })) });
  },
  dismissNotification: (id) => {
    set({ notifications: get().notifications.filter((n) => n.id !== id) });
  },
  clearNotifications: () => {
    set({ notifications: [] });
  },
  setNowPlaying: (nowPlaying) => {
    set({ nowPlaying, ...(nowPlaying === null ? { nowPlayingCollapsed: false } : {}) });
  },
  setNowPlayingCollapsed: (nowPlayingCollapsed) => {
    set({ nowPlayingCollapsed });
  },
  toggleNowPlayingCollapsed: () => {
    set({ nowPlayingCollapsed: !get().nowPlayingCollapsed });
  },
  requestConfirm: (req) => {
    // 新请求到来时，前一个未决请求按「取消」结算，避免调用方永久挂起。
    const prev = get().confirm;
    if (prev !== null) prev.resolve(false);
    return new Promise<boolean>((resolve) => {
      set({ confirm: { ...req, id: nextId("confirm"), resolve } });
    });
  },
  resolveConfirm: (ok) => {
    const current = get().confirm;
    if (current === null) return;
    set({ confirm: null });
    current.resolve(ok);
  },
  togglePinned: (id) => {
    const pinned = get().pinned;
    if (pinned.includes(id)) set({ pinned: pinned.filter((p) => p !== id) });
    else if (pinned.length < MAX_PINNED) set({ pinned: [...pinned, id] });
  },
  pushRecent: (id) => {
    const recent = [id, ...get().recent.filter((r) => r !== id)].slice(0, MAX_RECENT);
    set({ recent });
  },
}));

/** 仅测试用：把壳态恢复到初始值。 */
export function resetShellStoreForTests(): void {
  useShellStore.setState({
    space: "work",
    spaceTone: true,
    sidebarCollapsed: false,
    inspectorOpen: false,
    theme: "system",
    accent: "blue",
    activePanelId: null,
    paletteOpen: false,
    paletteSeq: 0,
    paletteMode: "default",
    paletteInitialQuery: "",
    pinned: [],
    recent: [],
    inspectorSlot: null,
    statusItems: {},
    toasts: [],
    notifications: [],
    nowPlaying: null,
    nowPlayingCollapsed: false,
    confirm: null,
  });
}
