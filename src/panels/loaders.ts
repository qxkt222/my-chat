// panels/loaders.ts — 27 个内置面板的懒加载表（id → () => import("./<id>")）。
// 真相源：builtin.panels.json；scripts/ui-contract.mjs 校验「清单 id 集合 = loaders 键集合」且值形如
// `() => import("./<id>")`。每个 `<id>/index.tsx` 默认导出 PanelProps 组件（PanelModule.default）。
// 本对象只含 27 个面板键，不得夹带其他键。

import type { PanelLoader } from "./types";

/** 27 个内置面板 id（顺序 = builtin.panels.json 的顺序，旧 19 冻结 + 新 8 保留字）。 */
export const BUILTIN_PANEL_IDS = [
  "dashboard",
  "chat",
  "team",
  "translate",
  "draw",
  "notes",
  "todo",
  "code",
  "rss",
  "knowledge",
  "skills",
  "memory",
  "mcp",
  "plugins",
  "presets",
  "models",
  "settings",
  "roleplay",
  "simulate",
  "search",
  "games",
  "music",
  "video",
  "gallery",
  "companion",
  "characters",
  "lorebook",
] as const;

export type BuiltinPanelId = (typeof BUILTIN_PANEL_IDS)[number];

export const PANEL_LOADERS: Record<BuiltinPanelId, PanelLoader> = {
  dashboard: () => import("./dashboard"),
  chat: () => import("./chat"),
  team: () => import("./team"),
  translate: () => import("./translate"),
  draw: () => import("./draw"),
  notes: () => import("./notes"),
  todo: () => import("./todo"),
  code: () => import("./code"),
  rss: () => import("./rss"),
  knowledge: () => import("./knowledge"),
  skills: () => import("./skills"),
  memory: () => import("./memory"),
  mcp: () => import("./mcp"),
  plugins: () => import("./plugins"),
  presets: () => import("./presets"),
  models: () => import("./models"),
  settings: () => import("./settings"),
  roleplay: () => import("./roleplay"),
  simulate: () => import("./simulate"),
  search: () => import("./search"),
  games: () => import("./games"),
  music: () => import("./music"),
  video: () => import("./video"),
  gallery: () => import("./gallery"),
  companion: () => import("./companion"),
  characters: () => import("./characters"),
  lorebook: () => import("./lorebook"),
};
