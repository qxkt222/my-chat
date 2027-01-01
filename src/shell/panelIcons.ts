// shell/panelIcons.ts — 面板 icon 名（lucide）→ 图标组件映射（27 个内置面板用到的名字 + Puzzle 兜底）。

import {
  BookOpen,
  Brain,
  CalendarCheck,
  Clapperboard,
  Dices,
  Gamepad2,
  HeartHandshake,
  Images,
  Languages,
  LayoutDashboard,
  Library,
  Martini,
  MessageSquare,
  Music,
  NotebookPen,
  Palette,
  Plug,
  Puzzle,
  Rss,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

const PANEL_ICONS: Readonly<Record<string, LucideIcon>> = {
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
  NotebookPen,
  CalendarCheck,
  SquareTerminal,
  Rss,
  Music,
  Clapperboard,
  Images,
  HeartHandshake,
};

export function resolvePanelIcon(name: string | undefined): LucideIcon {
  if (name === undefined || name === "") return Puzzle;
  return PANEL_ICONS[name] ?? Puzzle;
}

export const PANEL_ICON_NAMES: readonly string[] = Object.keys(PANEL_ICONS);
