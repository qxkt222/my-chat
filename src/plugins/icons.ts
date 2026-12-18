// plugins/icons.ts — 插件图标名 → LucideIcon 映射
//
// 内置 19 个 lucide 图标名；未知/缺省（含 emoji 等非图标名，由 UI 直接显示原文）回退 Puzzle。

import {
  BookOpen,
  Brain,
  Dices,
  Gamepad2,
  Languages,
  LayoutDashboard,
  Library,
  Martini,
  MessageSquare,
  Palette,
  Plug,
  Puzzle,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

export const PLUGIN_ICONS: Record<string, LucideIcon> = {
  LayoutDashboard,
  MessageSquare,
  Users,
  Languages,
  Palette,
  Martini,
  Dices,
  Gamepad2,
  UserRound,
  BookOpen,
  Library,
  Sparkles,
  Brain,
  Plug,
  Puzzle,
  Search,
  SlidersHorizontal,
  Server,
  Settings,
};

export function resolvePluginIcon(name?: string): LucideIcon {
  if (!name) return Puzzle;
  if (!Object.prototype.hasOwnProperty.call(PLUGIN_ICONS, name)) return Puzzle;
  return PLUGIN_ICONS[name] ?? Puzzle;
}
