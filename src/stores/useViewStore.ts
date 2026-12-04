import { create } from "zustand";

export type ViewMode = "chat" | "translation" | "drawing" | "team";

interface ViewState {
  view: ViewMode;
  setView: (v: ViewMode) => void;
}

/** 主工作区视图切换：对话 / 翻译 / 绘图 / 团队 */
export const useViewStore = create<ViewState>((set) => ({
  view: "chat",
  setView: (v) => set({ view: v }),
}));
