// stores/useAppModeStore.ts — 双模式状态（已冻结 / 插件模式）
//
// 契约 docs/mode-protection-baseline-reports-contract.md §1.3：
//   - 单一真相是 Rust 的 <app_data>/app_mode.txt；本 store 只是前端镜像。
//   - load(): 启动时调 getAppMode()；失败静默保持 normal 并置 loaded=true（不阻塞启动）。
//   - setMode(): 调 setAppMode()；成功后更新 state；失败抛错并保持原值（由 UI 提示）。

import { create } from "zustand";
import { getAppMode, setAppMode, type AppMode } from "@/lib/tauri";

export interface AppModeState {
  mode: AppMode;
  loaded: boolean;
  load: () => Promise<void>;
  setMode: (mode: AppMode) => Promise<void>;
}

export const useAppModeStore = create<AppModeState>((set) => ({
  mode: "normal",
  loaded: false,

  load: async () => {
    try {
      const mode = await getAppMode();
      set({ mode, loaded: true });
    } catch {
      // 启动读取失败不阻塞：安全默认 normal，并标记已尝试
      set({ mode: "normal", loaded: true });
    }
  },

  setMode: async (mode) => {
    // 失败直接抛给调用方，state 保持原值
    await setAppMode(mode);
    set({ mode });
  },
}));
