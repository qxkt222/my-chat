// shell/paletteBuiltin.ts — 命令面板内置 provider（W7-A 全量）：
//   · builtin.panels     跳转：27 面板（固定(Pinned) 优先 → 最近访问 → 其余，按注册表分组序）
//   · builtin.search     搜索：设置项/设置页 + 「在会话、笔记与知识库中搜索 …」入口
//   · builtin.shell-commands  命令：壳命令（设置、侧栏、检查器、主题、空间、气质、强调色）
//   · builtin.slash-commands  `/` slash 命令（与壳命令同源，标题以 `/` 开头）
//   · builtin.references  `@` 引用（聚合 paletteReferences 引用源；面板/插件经 uiServices.registerReferenceSource 贡献）
// 外部 provider（面板上下文命令/插件命令/legacy `/命令`/脚本 command 钩子）经 uiServices.registerPaletteProvider 注册。

import { t } from "@/lib/i18n";
import { defaultRegistry } from "@/panels/registry";
import { isPanelAvailable } from "@/panels/registry";
import type { PanelRegistry, Space } from "@/panels/types";
import { ACCENT_PRESET_LIST as ACCENT_PRESETS, type AccentPreset } from "./domTheme";
import { referenceRegistry } from "./paletteReferences";
import {
  paletteItemMatches,
  paletteRegistry,
  type PaletteItem,
  type PaletteProvider,
} from "./paletteRegistry";
import { useShellStore } from "./state/shellStore";
import { uiServices } from "./ui-services";

/** 固定(Pinned) 伪组最大槽位（与 shellStore.MAX_PINNED 一致；Ctrl+Alt+1..9）。 */
const PINNED_SLOT = 9;

/** 命令面板可搜索的设置页（03 §1.5 新 9 页 + 旧 app-plugins 跨面板别名）。 */
export interface SettingsPalettePage {
  id: string;
  labelKey: string;
  /** 非 settings 面板的跨面板目标（旧 app-plugins → plugins?tab=installed）。 */
  hash: string;
}

export const SETTINGS_PALETTE_PAGES: readonly SettingsPalettePage[] = [
  {
    id: "appearance",
    labelKey: "shells.palette.settings.appearance",
    hash: "#/settings?tab=appearance",
  },
  {
    id: "generation",
    labelKey: "shells.palette.settings.generation",
    hash: "#/settings?tab=generation",
  },
  { id: "kernel", labelKey: "shells.palette.settings.kernel", hash: "#/settings?tab=kernel" },
  { id: "data", labelKey: "shells.palette.settings.data", hash: "#/settings?tab=data" },
  { id: "voice", labelKey: "shells.palette.settings.voice", hash: "#/settings?tab=voice" },
  {
    id: "shortcuts",
    labelKey: "shells.palette.settings.shortcuts",
    hash: "#/settings?tab=shortcuts",
  },
  {
    id: "extensions",
    labelKey: "shells.palette.settings.extensions",
    hash: "#/settings?tab=extensions",
  },
  { id: "about", labelKey: "shells.palette.settings.about", hash: "#/settings?tab=about" },
  { id: "reports", labelKey: "shells.palette.settings.reports", hash: "#/settings?tab=reports" },
  {
    id: "app-plugins",
    labelKey: "shells.palette.settings.appPlugins",
    hash: "#/plugins?tab=installed",
  },
];

/** 壳命令定义（命令段与 `/` slash 段共用同一份动作）。 */
interface ShellCommandDef {
  id: string;
  titleKey: string;
  keywords: string[];
  slash?: string;
  run: () => void;
}

function cycleTheme(): void {
  const store = useShellStore.getState();
  store.setTheme(store.theme === "light" ? "dark" : store.theme === "dark" ? "system" : "light");
}

function accentTitleKey(preset: AccentPreset): string {
  return `shells.accent.${preset}`;
}

/** 强调色命令的中英文关键词（含常见叫法：紫/紫色/紫罗兰 等）。 */
const ACCENT_KEYWORDS: Readonly<Record<AccentPreset, string[]>> = {
  blue: ["蓝", "蓝色", "默认", "blue", "default"],
  cyan: ["青", "青色", "蓝绿", "cyan", "teal"],
  purple: ["紫", "紫色", "紫罗兰", "purple", "violet"],
  orange: ["橙", "橙色", "橘", "橘色", "orange"],
  green: ["绿", "绿色", "green"],
};

function shellCommandDefs(): ShellCommandDef[] {
  const store = () => useShellStore.getState();
  const accents: ShellCommandDef[] = ACCENT_PRESETS.map((preset) => ({
    id: `cmd:accent-${preset}`,
    titleKey: accentTitleKey(preset),
    keywords: ["accent", "强调色", "主题色", "color", preset, ...ACCENT_KEYWORDS[preset]],
    run: () => {
      store().setAccent(preset);
    },
  }));
  return [
    {
      id: "cmd:settings",
      titleKey: "shells.command.goSettings",
      keywords: ["settings", "设置", "preferences"],
      slash: "settings",
      run: () => {
        uiServices.navigate("#/settings");
      },
    },
    {
      id: "cmd:sidebar",
      titleKey: "shells.command.toggleSidebar",
      keywords: ["sidebar", "侧栏", "collapse"],
      slash: "sidebar",
      run: () => {
        store().toggleSidebar();
      },
    },
    {
      id: "cmd:inspector",
      titleKey: "shells.command.toggleInspector",
      keywords: ["inspector", "检查器"],
      slash: "inspector",
      run: () => {
        store().toggleInspector();
      },
    },
    {
      id: "cmd:theme",
      titleKey: "shells.command.toggleTheme",
      keywords: ["theme", "dark", "light", "主题", "深浅色"],
      slash: "theme",
      run: cycleTheme,
    },
    {
      id: "cmd:space-work",
      titleKey: "shells.command.spaceWork",
      keywords: ["space", "work", "工作"],
      slash: "space work",
      run: () => {
        store().setSpace("work");
      },
    },
    {
      id: "cmd:space-entertain",
      titleKey: "shells.command.spaceEntertain",
      keywords: ["space", "entertain", "娱乐"],
      slash: "space entertain",
      run: () => {
        store().setSpace("entertain");
      },
    },
    {
      id: "cmd:space-tone",
      titleKey: "shells.command.toggleSpaceTone",
      keywords: ["tone", "density", "气质", "密度", "按空间变气质"],
      run: () => {
        store().setSpaceTone(!store().spaceTone);
      },
    },
    ...accents,
  ];
}

function panelJumpProvider(registry: PanelRegistry): PaletteProvider {
  return {
    id: "builtin.panels",
    section: "jump",
    search(query: string, signal: AbortSignal): PaletteItem[] {
      if (signal.aborted) return [];
      const store = useShellStore.getState();
      const records = registry
        .list({ includeDisabled: true })
        .filter((r) => isPanelAvailable(registry, r.def.id));
      const byId = new Map(records.map((r) => [r.def.id, r]));
      // 顺序：固定(Pinned) → 最近访问 → 其余（注册表序）。
      const ordered: typeof records = [];
      const seen = new Set<string>();
      const push = (id: string): void => {
        const rec = byId.get(id);
        if (rec !== undefined && !seen.has(id)) {
          seen.add(id);
          ordered.push(rec);
        }
      };
      store.pinned.slice(0, PINNED_SLOT).forEach(push);
      store.recent.forEach(push);
      records.forEach((r) => {
        push(r.def.id);
      });
      const items: PaletteItem[] = [];
      for (const record of ordered) {
        const { def } = record;
        const name = def.nameKey !== undefined ? t(def.nameKey) : def.name;
        const space: Space = def.space;
        const isPinned = store.pinned.includes(def.id);
        items.push({
          id: `jump:${def.id}`,
          section: "jump",
          title: t("shells.palette.jumpTo", { name }),
          subtitle: `${t(`shells.space.${space}`)} › ${t(`group.${def.group}`)}${
            isPinned ? ` · ${t("shells.sidebar.pinned")}` : ""
          }`,
          keywords: [def.id, name, ...(def.keywords ?? [])],
          ...(def.shortcut === undefined ? {} : { shortcut: def.shortcut }),
          run: () => {
            uiServices.navigate(`#/${def.id}`);
          },
        });
      }
      return items.filter((item) => paletteItemMatches(item, query));
    },
  };
}

function settingsSearchProvider(): PaletteProvider {
  return {
    id: "builtin.search",
    section: "search",
    search(query: string, signal: AbortSignal): PaletteItem[] {
      if (signal.aborted) return [];
      const q = query.trim();
      const items: PaletteItem[] = [];
      // 设置项（10 页）：空查询也列出（Ctrl+Shift+F 全局搜索段首屏即见）。
      for (const page of SETTINGS_PALETTE_PAGES) {
        const label = t(page.labelKey);
        items.push({
          id: `search:settings:${page.id}`,
          section: "search",
          title: `${t("settings.title")} › ${label}`,
          subtitle: t("shells.palette.settings.subtitle"),
          keywords: ["设置", "settings", page.id, label],
          run: () => {
            uiServices.navigate(page.hash);
          },
        });
      }
      if (q !== "") {
        items.push({
          id: `search:everywhere:${q}`,
          section: "search",
          title: t("shells.palette.searchEverywhere", { query: q }),
          subtitle: t("shells.palette.searchEverywhere.subtitle"),
          keywords: ["搜索", "search", q],
          run: () => {
            uiServices.navigate(`#/search?q=${encodeURIComponent(q)}`);
          },
        });
        items.push({
          id: `search:notes:${q}`,
          section: "search",
          title: t("shells.palette.searchNotes", { query: q }),
          subtitle: t("shells.palette.searchNotes.subtitle"),
          keywords: ["笔记", "notes", "搜索", q],
          run: () => {
            uiServices.navigate(`#/notes?q=${encodeURIComponent(q)}`);
          },
        });
      }
      return items.filter((item) => paletteItemMatches(item, query));
    },
  };
}

function shellCommandProvider(): PaletteProvider {
  return {
    id: "builtin.shell-commands",
    section: "command",
    search(query: string, signal: AbortSignal): PaletteItem[] {
      if (signal.aborted) return [];
      const items: PaletteItem[] = shellCommandDefs().map((def) => ({
        id: def.id,
        section: "command",
        title: t(def.titleKey),
        keywords: def.keywords,
        run: def.run,
      }));
      return items.filter((item) => paletteItemMatches(item, query));
    },
  };
}

function slashCommandProvider(): PaletteProvider {
  return {
    id: "builtin.slash-commands",
    prefix: "/",
    section: "command",
    search(query: string, signal: AbortSignal): PaletteItem[] {
      if (signal.aborted) return [];
      const items: PaletteItem[] = [];
      for (const def of shellCommandDefs()) {
        if (def.slash === undefined) continue;
        items.push({
          id: `slash:${def.slash}`,
          section: "command",
          title: `/${def.slash}`,
          subtitle: t(def.titleKey),
          keywords: [def.slash, ...def.keywords],
          run: def.run,
        });
      }
      return items.filter((item) => paletteItemMatches(item, query));
    },
  };
}

function referenceProvider(): PaletteProvider {
  return {
    id: "builtin.references",
    prefix: "@",
    section: "search",
    async search(query: string, signal: AbortSignal): Promise<PaletteItem[]> {
      if (signal.aborted) return [];
      const sources = referenceRegistry.sources();
      const lists = await Promise.all(
        sources.map(async (source) => {
          try {
            return await source.search(query, signal);
          } catch {
            return [];
          }
        })
      );
      const items: PaletteItem[] = [];
      for (const ref of lists.flat()) {
        if (signal.aborted) break;
        const kindLabel = t(`shells.palette.referenceKind.${ref.kind}`);
        items.push({
          id: `ref:${ref.kind}:${ref.id}`,
          section: "search",
          title: `@${ref.title}`,
          subtitle: ref.subtitle ?? kindLabel,
          keywords: [ref.kind, kindLabel, ref.title, ...(ref.keywords ?? [])],
          run: ref.run,
        });
      }
      return items.filter((item) => paletteItemMatches(item, query));
    },
  };
}

let registeredFor: PanelRegistry | null = null;

/**
 * 注册内置 provider（幂等；命令面板首次打开或 app 启动时调用）。
 * registry 缺省 = 应用单例 defaultRegistry；测试可传独立注册表（同一注册表重复调用为 no-op，
 * 换注册表时重新注册同 id provider 覆盖旧的——paletteRegistry 按 id 建表）。
 */
export function ensureBuiltinPaletteProviders(registry: PanelRegistry = defaultRegistry): void {
  if (registeredFor === registry) return;
  registeredFor = registry;
  paletteRegistry.registerProvider(panelJumpProvider(registry));
  paletteRegistry.registerProvider(settingsSearchProvider());
  paletteRegistry.registerProvider(shellCommandProvider());
  paletteRegistry.registerProvider(slashCommandProvider());
  paletteRegistry.registerProvider(referenceProvider());
}

/** 仅测试用：允许重新注册（下次 ensure 会按当前注册表重绑）。 */
export function resetBuiltinPaletteProvidersForTests(): void {
  registeredFor = null;
}

export { PINNED_SLOT };
