// settings-pages/settings-index.ts — 设置面板的「子页 + 可搜索设置项」索引。
//
// 为什么单独成表：搜索框要跨「外观 / 生成 / 数据 / 快捷键 / 关于」检索，命中后
// 还要切页并滚动到目标。把「设置项 → 所在子页 → DOM id」放在一处，页面只负责
// 渲染带这些 id 的节点，搜索逻辑不需要知道任何页面内部结构。
//
// keywords 同时收录中英文，避免切语言后搜不到；labelKey 与页面上的可见标题同源。
//
// 页签 / 搜索项 = 内置静态 8 页 + registry 中「启用且未失败」插件的 settingsPage
// （插件契约 §4.2）。默认 17 个内置面板都没声明 settingsPage，所以结果与静态 8 页一致。

import { isPluginAvailableWith, listSettingsPagePlugins } from "@/plugins/registry";
import type { PluginRuntimeSnapshot } from "@/plugins/registry";
import type { BuiltinPlugin } from "@/plugins/types";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

/** 静态内置页签 id；插件设置页可贡献任意字符串 id（与静态 id 冲突时以静态为准）。 */
export type SettingsTabId = string;

export interface SettingsTabDef {
  id: SettingsTabId;
  labelKey: string;
  /** 插件设置页的所属插件 id；静态内置页缺省。 */
  pluginId?: string;
}

/** 左侧二级导航（内置静态 9 页）；顺序即展示顺序（docs/ui-redesign.md §7.8）。 */
export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  { id: "appearance", labelKey: "settings.page.appearance" },
  { id: "generation", labelKey: "settings.page.generation" },
  { id: "data", labelKey: "settings.page.data" },
  { id: "voice", labelKey: "settings.voice" },
  { id: "shortcuts", labelKey: "settings.page.shortcuts" },
  { id: "about", labelKey: "settings.page.about" },
  // 静态入口「应用插件」：plugins 面板被停用后仍可从 设置 → 应用插件 恢复（防自锁）
  { id: "app-plugins", labelKey: "plugins.app.title" },
  // 报告系统配置（docs/mode-protection-baseline-reports-contract.md §4.2）
  { id: "reports", labelKey: "settings.page.reports" },
  // 性能诊断（docs/ops-update-contract.md §2.5：启动耗时 / 包体构成 / 可选组件 / 自动更新）
  { id: "performance", labelKey: "settings.page.performance" },
];

export const DEFAULT_SETTINGS_TAB: SettingsTabId = "appearance";

function currentRuntime(): PluginRuntimeSnapshot {
  const state = usePluginRuntimeStore.getState();
  return { enabled: state.enabled, status: state.status };
}

/** 内置静态 8 页 + 启用且未失败插件的 settingsPage（按注册顺序，id 去重）。 */
export function getSettingsTabs(runtime?: PluginRuntimeSnapshot): SettingsTabDef[] {
  const rt = runtime ?? currentRuntime();
  const tabs: SettingsTabDef[] = [...SETTINGS_TABS];
  const seen = new Set(tabs.map((tab) => tab.id));
  for (const plugin of listSettingsPagePlugins()) {
    const pluginId = plugin.manifest.id;
    if (!isPluginAvailableWith(pluginId, rt)) continue;
    const page = plugin.manifest.settingsPage;
    if (page === undefined) continue;
    const id = page.id ?? pluginId;
    if (seen.has(id)) continue;
    seen.add(id);
    tabs.push({
      id,
      labelKey: page.labelKey ?? plugin.manifest.name,
      pluginId,
    });
  }
  return tabs;
}

export function isSettingsTabId(
  value: string | undefined,
  runtime?: PluginRuntimeSnapshot
): value is SettingsTabId {
  return value !== undefined && getSettingsTabs(runtime).some((tab) => tab.id === value);
}

/** 找到某页签对应的启用插件（静态页 / 不存在 / 未启用返回 undefined）。 */
export function findSettingsPagePlugin(
  tabId: string,
  runtime?: PluginRuntimeSnapshot
): BuiltinPlugin | undefined {
  // 与内置静态页 id 冲突时静态页优先（getSettingsTabs 也会去重跳过）
  if (SETTINGS_TABS.some((tab) => tab.id === tabId)) return undefined;
  const rt = runtime ?? currentRuntime();
  for (const plugin of listSettingsPagePlugins()) {
    if (!isPluginAvailableWith(plugin.manifest.id, rt)) continue;
    const page = plugin.manifest.settingsPage;
    if (page === undefined) continue;
    if ((page.id ?? plugin.manifest.id) === tabId) return plugin;
  }
  return undefined;
}

export interface SettingsSearchItem {
  /** DOM id；页面上的容器必须带同名 id。 */
  id: string;
  tab: SettingsTabId;
  labelKey: string;
  keywords: readonly string[];
}

export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: "setting-appearance-theme",
    tab: "appearance",
    labelKey: "settings.theme",
    keywords: ["主题", "外观", "深色", "浅色", "theme", "dark", "light", "system"],
  },
  {
    id: "setting-appearance-font-size",
    tab: "appearance",
    labelKey: "settings.fontSize",
    keywords: ["字号", "字体", "大小", "font", "size", "text"],
  },
  {
    id: "setting-appearance-language",
    tab: "appearance",
    labelKey: "settings.language",
    keywords: ["语言", "中文", "英文", "language", "locale", "zh", "en"],
  },
  {
    id: "setting-generation-thinking",
    tab: "generation",
    labelKey: "settings.thinking",
    keywords: ["思考", "推理", "thinking", "reasoning"],
  },
  {
    id: "setting-generation-effort",
    tab: "generation",
    labelKey: "settings.effort",
    keywords: ["思考强度", "推理强度", "effort", "reasoning"],
  },
  {
    id: "setting-generation-temperature",
    tab: "generation",
    labelKey: "settings.temperature",
    keywords: ["温度", "随机性", "temperature", "sampling"],
  },
  {
    id: "setting-generation-max-tokens",
    tab: "generation",
    labelKey: "settings.maxTokens",
    keywords: ["token", "最大", "长度", "max tokens"],
  },
  {
    id: "setting-generation-stopping-strings",
    tab: "generation",
    labelKey: "settings.stoppingStrings",
    keywords: ["停止串", "停止字符串", "stop", "stopping", "eos"],
  },
  {
    id: "setting-generation-auto-summarize",
    tab: "generation",
    labelKey: "settings.workAutoSummarize",
    keywords: ["记忆卡", "摘要", "自动", "memory", "summarize"],
  },
  {
    id: "setting-generation-temp-mode",
    tab: "generation",
    labelKey: "settings.workTempMode",
    keywords: ["临时会话", "免记忆", "temp", "temporary"],
  },
  {
    id: "setting-generation-sampler",
    tab: "generation",
    labelKey: "settings.sampler",
    keywords: ["采样器", "top p", "top k", "sampler", "penalty", "mirostat", "dry"],
  },
  {
    id: "setting-generation-budget",
    tab: "generation",
    labelKey: "settings.budget",
    keywords: ["预算", "上下文", "context", "budget", "token"],
  },
  {
    id: "setting-data-backup",
    tab: "data",
    labelKey: "data.localBackup",
    keywords: ["备份", "导出", "导入", "backup", "export", "import", "restore"],
  },
  {
    id: "setting-data-backup",
    tab: "data",
    labelKey: "data.webdavTitle",
    keywords: ["webdav", "云端", "上传", "cloud", "upload"],
  },
  {
    id: "setting-voice",
    tab: "voice",
    labelKey: "settings.voice",
    keywords: ["语音", "朗读", "转写", "whisper", "voice", "speech", "tts", "stt"],
  },
  {
    id: "setting-shortcuts",
    tab: "shortcuts",
    labelKey: "settings.page.shortcuts",
    keywords: ["快捷键", "shortcut", "keyboard", "ctrl"],
  },
  {
    id: "setting-about-version",
    tab: "about",
    labelKey: "settings.about.version",
    keywords: ["版本", "关于", "version", "about"],
  },
  {
    id: "setting-app-plugins",
    tab: "app-plugins",
    labelKey: "plugins.app.manage",
    keywords: ["应用插件", "插件", "启用", "停用", "plugin", "plugins", "app plugins"],
  },
  {
    id: "setting-reports-dir",
    tab: "reports",
    labelKey: "settings.reports.dirTitle",
    keywords: ["报告", "报告地址", "报告目录", "路径", "report", "reports", "directory", "path"],
  },
  {
    id: "setting-reports-keep",
    tab: "reports",
    labelKey: "settings.reports.keepTitle",
    keywords: [
      "报告",
      "最多报告文件数",
      "保留",
      "轮转",
      "基准测试",
      "report",
      "keep",
      "max",
      "baseline",
    ],
  },
  {
    id: "setting-reports-changes",
    tab: "reports",
    labelKey: "settings.reports.changesTitle",
    keywords: ["插件模式", "改动记录", "回滚", "plugin mode", "changes", "rollback"],
  },
  {
    id: "setting-performance",
    tab: "performance",
    labelKey: "settings.page.performance",
    keywords: ["性能", "启动", "包体", "更新", "组件", "perf", "update", "component"],
  },
];

/** 内置静态搜索项 + 启用且未失败插件的 settingsPage.searchItems。 */
export function getSettingsSearchItems(runtime?: PluginRuntimeSnapshot): SettingsSearchItem[] {
  const rt = runtime ?? currentRuntime();
  const items: SettingsSearchItem[] = [...SETTINGS_SEARCH_ITEMS];
  for (const plugin of listSettingsPagePlugins()) {
    const pluginId = plugin.manifest.id;
    if (!isPluginAvailableWith(pluginId, rt)) continue;
    const page = plugin.manifest.settingsPage;
    if (page === undefined) continue;
    const tab = page.id ?? pluginId;
    for (const item of page.searchItems ?? []) {
      items.push({
        id: item.id,
        tab,
        labelKey: item.labelKey,
        keywords: item.keywords ?? [],
      });
    }
  }
  return items;
}
