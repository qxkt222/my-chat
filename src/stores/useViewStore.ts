// stores/useViewStore.ts — 旧视图 API 的过渡适配层。
//
// 为什么还留着：B0 阶段 AppShell / Header / StatusBar / CommandPalette 仍按
// `useViewStore((s) => s.view)` 工作，而真正的导航状态已经搬到 useNavStore。
// 这里把旧形状映射到新 store：
//   · 读：nav.panel → ViewMode（只有 chat/team/translate/draw 有旧视图）
//   · 写 setView(v)：写 nav（进而写 hash），再同步本地 view
// B2 迁移完所有调用点后，本文件与 ViewMode 一起删除。

import { create } from "zustand";
import { PANEL_TO_VIEW, VIEW_TO_PANEL, type ViewMode } from "@/router/routes";
import { useNavStore } from "@/router/useNavStore";

export type { ViewMode };

interface ViewState {
  view: ViewMode;
  setView: (v: ViewMode) => void;
}

// 从当前 hash 推导初始 view；初始 hash 是 dashboard 时回落 chat（保持旧默认）。
const initialView: ViewMode = PANEL_TO_VIEW[useNavStore.getState().panel] ?? "chat";

export const useViewStore = create<ViewState>((set) => ({
  view: initialView,
  setView: (v) => {
    // 先写本地，让同一帧里的旧代码立刻看到新 view；navigate 会同步 nav 状态。
    set({ view: v });
    useNavStore.getState().navigate(VIEW_TO_PANEL[v]);
  },
}));

// nav 变化（快捷键、深链、浏览器后退）时把 panel 映射回旧 view。
// 没有旧视图的面板（dashboard/资源/工具/系统）保持上一个 view ——
// 旧壳看不懂它们，强行改写只会让旧界面闪到不相干的页面。
useNavStore.subscribe((state) => {
  const next = PANEL_TO_VIEW[state.panel];
  if (!next) return;
  if (useViewStore.getState().view !== next) useViewStore.setState({ view: next });
});
