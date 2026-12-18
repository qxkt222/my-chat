/// <reference types="vite/client" />
// games/builtin/index.ts — 内置游戏自动登记（契约 docs/games-contract.md §2）
//
// import.meta.glob 在构建期把 ./ 下的 *.tsx（排除 *.test.tsx）全部收进来；
// 新增游戏只需要新增一个 <id>.tsx（导 meta + default 组件），不改本文件。
// 按 order 升序、再按 id 排；source 固定 "builtin"。

import type { ComponentType } from "react";
import type { GameEntry, GameMeta, GameProps } from "@/games/types";

const modules = import.meta.glob<{
  meta: Omit<GameMeta, "source">;
  default: ComponentType<GameProps>;
}>(["./*.tsx", "!./*.test.tsx"], { eager: true });

export const BUILTIN_GAMES: GameEntry[] = Object.entries(modules)
  .map(([, mod]) => ({
    meta: { ...mod.meta, source: "builtin" as const },
    Component: mod.default,
  }))
  .sort((a, b) => a.meta.order - b.meta.order || a.meta.id.localeCompare(b.meta.id));
