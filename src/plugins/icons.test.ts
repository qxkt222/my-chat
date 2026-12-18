// plugins/icons.test.ts — 19 个内置图标名解析与未知回退
import { describe, it, expect } from "vitest";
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
} from "lucide-react";
import { PLUGIN_ICONS, resolvePluginIcon } from "./icons";

const EXPECTED = {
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

describe("PLUGIN_ICONS", () => {
  it("恰好含 19 个内置图标且映射正确", () => {
    expect(Object.keys(PLUGIN_ICONS)).toHaveLength(19);
    expect(Object.keys(PLUGIN_ICONS).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const [name, icon] of Object.entries(EXPECTED)) {
      expect(PLUGIN_ICONS[name]).toBe(icon);
    }
  });
});

describe("resolvePluginIcon", () => {
  it("19 个名字都能解析到对应 LucideIcon", () => {
    for (const [name, icon] of Object.entries(EXPECTED)) {
      expect(resolvePluginIcon(name)).toBe(icon);
    }
  });

  it("缺省 / 未知 / emoji 等非图标名回退 Puzzle", () => {
    expect(resolvePluginIcon()).toBe(Puzzle);
    expect(resolvePluginIcon("")).toBe(Puzzle);
    expect(resolvePluginIcon("NotAnIcon")).toBe(Puzzle);
    expect(resolvePluginIcon("🎉")).toBe(Puzzle);
    expect(resolvePluginIcon("__proto__")).toBe(Puzzle);
  });
});
