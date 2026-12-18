// games/types.ts — 小游戏共享类型（契约 docs/games-contract.md §2，冻结）
//
// 这里只放类型，不放运行时逻辑：内置游戏、用户游戏、引擎 hook、store、
// 面板外壳与测试辅助都从这里取类型。

import type { ComponentType } from "react";

export type GameCategory = "arcade" | "puzzle" | "board" | "word" | "card" | "casual";

export const GAME_CATEGORIES: readonly GameCategory[] = [
  "arcade",
  "puzzle",
  "board",
  "word",
  "card",
  "casual",
];

export interface GameMeta {
  /** ^[a-z0-9][a-z0-9-]{0,31}$，全局唯一（内置与用户游戏同一命名空间） */
  id: string;
  /** 内置：i18n key（games.<id>.title）；用户游戏：manifest.name 原文 */
  titleKey: string;
  /** 内置：games.<id>.desc；用户游戏：manifest.description 原文（可空串） */
  descKey: string;
  category: GameCategory;
  /** 动作名 → 默认键位（归一化键名，见 keymap.ts）；无键盘游戏给 {} */
  controls: Record<string, string[]>;
  hasScore: boolean;
  hasSave: boolean;
  /** 列表排序（内置按 order 升序，再按 id）；用户游戏 order 固定 1000 */
  order: number;
  /** 画布逻辑宽（DOM 类游戏填 0） */
  width: number;
  height: number;
  source: "builtin" | "user";
}

export interface GameProps {
  api: GameApi;
  /** 当前最高分（0 = 无记录） */
  best: number;
}

export interface GameApi {
  /** 提交本局分数：只升不降；返回是否新纪录（宿主同时更新 store 与 toast 由 GameShell 做） */
  recordScore(score: number): boolean;
  /** 存/读/清当前游戏的存档（games_saves_v1[gameId]） */
  saveState(state: unknown): void;
  loadState<T = unknown>(): T | null;
  clearSave(): void;
  /** 归一化键 → 动作名（基于 meta.controls 合并用户覆盖）；无匹配返回 null */
  actionOf(key: string): string | null;
  /** 当前有效键位（动作名 → 键数组） */
  keyList(action: string): string[];
  /** 返回列表（应用内模式）/ 关闭当前窗口（独立窗口） */
  exit(): void;
}

export interface UserGameManifest {
  schemaVersion: 1;
  /** 同 GameMeta.id 规则；不能与内置 id 冲突 */
  id: string;
  /** 1..80 */
  name: string;
  /** ≤300 */
  description?: string;
  /** 缺省 "casual" */
  category?: GameCategory;
  controls?: Record<string, string[]>;
  /** 缺省 false */
  hasScore?: boolean;
  /** 缺省 false */
  hasSave?: boolean;
  /** 缺省 "game.js"；必须相对路径、在游戏目录内、以 .js/.mjs 结尾 */
  entry: string;
}

/** 用户游戏入口 ESM 模块（game.js）的形态 */
export interface UserGameModule {
  mount: (container: HTMLElement, api: GameApi) => void | (() => void);
}

/** 用户游戏信息（磁盘目录 / 入口 / 归一化后的 manifest） */
export interface UserGameEntry {
  meta: GameMeta;
  /** <app_dir>/games/<id> */
  dir: string;
  /** <dir>/<entry> */
  entryPath: string;
  manifest: UserGameManifest;
}

/**
 * 宿主列表项：内置游戏带 Component；用户游戏带 user（由 UserGameHost 载入）。
 * W4-G-SHELL 的 BUILTIN_GAMES 产出 { meta, Component }[]，可直接赋给 GameEntry[]。
 */
export interface GameEntry {
  meta: GameMeta;
  /** 内置游戏组件；用户游戏无（用 UserGameHost） */
  Component?: ComponentType<GameProps>;
  /** 用户游戏信息 */
  user?: UserGameEntry;
  /** 载入失败原因（外壳展示用；正常为 undefined） */
  loadError?: string;
}
