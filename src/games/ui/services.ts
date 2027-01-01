// games/ui/services.ts — GameShell / KeymapEditor 依赖注入面（0.6.0 W7-B 适配）
//
// 旧 GameShell / KeymapEditor 直接 import `@/stores/useGamesStore`（已删除）。0.6.0 起改为
// 由面板通过 props 注入本接口（生产 = `@/games/store` 的 kernel+host 适配；测试 = 内存 fake），
// 组件不持有任何全局单例，也不直接触碰 Tauri / 内核。

import type { UserGameModule } from "@/games/types";

export type GameToastKind = "success" | "error" | "info" | "warning";

export type GameTranslate = (key: string, vars?: Record<string, string | number>) => string;

export interface GameShellServices {
  /** 订阅状态变化（最高分 / 键位覆盖变化时重渲染）。 */
  subscribe(listener: () => void): () => void;
  /** 当前最高分（0 = 无记录）；返回值必须是稳定原始值（useSyncExternalStore 快照）。 */
  getBest(gameId: string): number;
  /** 当前键位覆盖（未覆盖返回 undefined）；未变化时对象引用必须稳定。 */
  getKeybinds(gameId: string): Record<string, string[]> | undefined;
  /** 提交分数：只升不降；返回是否新纪录。 */
  recordScore(gameId: string, score: number): boolean;
  saveState(gameId: string, state: unknown): void;
  loadState(gameId: string): unknown | null;
  clearSave(gameId: string): void;
  setKeybind(gameId: string, action: string, keys: string[]): void;
  resetKeybinds(gameId: string): void;
  /** 载入用户游戏入口 ESM 模块（读 `<filesRoot>/games/<id>/<entry>` → blob import）。 */
  loadUserModule(entryPath: string): Promise<UserGameModule>;
  toast(kind: GameToastKind, message: string): void;
  /** 文案（旧 games.* key 经面板 i18n 面解析）。 */
  t: GameTranslate;
}
