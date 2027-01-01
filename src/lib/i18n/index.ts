// lib/i18n/index.ts — 汇总各分组文案，对外 API 与原拆分前一致（t / useT），并注册 0.6.0 v6/ 分片（FC-15）。
// 0.6.0（W3-C 接线）：不再依赖已删除的旧 @/stores/useAppConfigStore —— 语言状态由本模块自持
// （切语言经 setLocale / 壳的 locale 控制器），并可用 useSyncExternalStore 订阅。
// NOTE: plugin built-in command outputs and model system prompts are "content"
// rather than UI copy — they intentionally stay in their authored language.

import { useCallback, useSyncExternalStore } from "react";
import { shellMessages } from "./shell";
import { chatMessages } from "./chat";
import { tavernMessages } from "./tavern";
import { settingsMessages } from "./settings";
import { knowledgeMessages } from "./knowledge";
import { miscMessages } from "./misc";
import { teamMessages } from "./team";
import { searchMessages } from "./search";
import { categoryMessages } from "./category";
import { gamesMessages } from "./games";
import { performanceMessages } from "./performance";
import { pluginsEcoMessages } from "./plugins-eco";
import { shellV6Messages } from "./v6/shell";
import { drawV6Messages } from "./v6/draw";
import { gamesV6Messages } from "./v6/games";
import { charactersV6Messages } from "./v6/characters";
import { lorebookV6Messages } from "./v6/lorebook";
import { translateV6Messages } from "./v6/translate";
import { searchV6Messages } from "./v6/search";
import { presetsV6Messages } from "./v6/presets";
import { dashboardV6Messages } from "./v6/dashboard";
import { chatV6Messages } from "./v6/chat";
import { roleplayV6Messages } from "./v6/roleplay";
import { simulateV6Messages } from "./v6/simulate";
import { teamV6Messages } from "./v6/team";
import { knowledgeV6Messages } from "./v6/knowledge";
import { memoryV6Messages } from "./v6/memory";
import { skillsV6Messages } from "./v6/skills";
import { mcpV6Messages } from "./v6/mcp";
import { modelsV6Messages } from "./v6/models";
import { settingsV6Messages } from "./v6/settings";
import { onboardingV6Messages } from "./v6/onboarding";
import { pluginsV6Messages } from "./v6/plugins";
import { notesV6Messages } from "./v6/notes";
import { rssV6Messages } from "./v6/rss";
import { todoV6Messages } from "./v6/todo";
import { galleryV6Messages } from "./v6/gallery";
import { musicV6Messages } from "./v6/music";
import { videoV6Messages } from "./v6/video";
import { codeV6Messages } from "./v6/code";
import { companionV6Messages } from "./v6/companion";

/** 内部语言码（与旧分片的 zh / en 键一致）；对外契约值见 LocaleTag（zh-CN | en）。 */
export type Locale = "zh" | "en";
/** PanelProps.i18n.locale 的契约值（03 §3.2）。 */
export type LocaleTag = "zh-CN" | "en";

export type TFunction = (key: string, vars?: Record<string, string | number>) => string;

const translations: Record<string, Record<string, string>> = {
  ...shellMessages,
  ...chatMessages,
  ...tavernMessages,
  ...settingsMessages,
  ...knowledgeMessages,
  ...miscMessages,
  ...teamMessages,
  ...searchMessages,
  ...categoryMessages,
  ...gamesMessages,
  ...performanceMessages,
  ...pluginsEcoMessages,
  // 0.6.0 v6 分片（key 只增不删；分片间/与旧 key 无冲突——单测钉住）
  // 注册清单（W7-A 统一接线）：壳 + 各面板 owner 的 v6/<area>.ts；新分片由对应 owner 落盘后在此登记。
  ...shellV6Messages,
  ...drawV6Messages,
  ...gamesV6Messages,
  ...charactersV6Messages,
  ...lorebookV6Messages,
  ...translateV6Messages,
  ...searchV6Messages,
  ...presetsV6Messages,
  ...dashboardV6Messages,
  // W8 面板/运行时 v6 分片（12 个：chat/roleplay/simulate/team/knowledge/memory/skills/mcp/models/settings/onboarding/plugins）
  ...chatV6Messages,
  ...roleplayV6Messages,
  ...simulateV6Messages,
  ...teamV6Messages,
  ...knowledgeV6Messages,
  ...memoryV6Messages,
  ...skillsV6Messages,
  ...mcpV6Messages,
  ...modelsV6Messages,
  ...settingsV6Messages,
  ...onboardingV6Messages,
  ...pluginsV6Messages,
  // W9 面板 v6 分片（8 个：notes/rss/todo/gallery/music/video/code/companion）
  ...notesV6Messages,
  ...rssV6Messages,
  ...todoV6Messages,
  ...galleryV6Messages,
  ...musicV6Messages,
  ...videoV6Messages,
  ...codeV6Messages,
  ...companionV6Messages,
};

export const DEFAULT_LOCALE: Locale = "zh";

let currentLocale: Locale = DEFAULT_LOCALE;
const localeListeners = new Set<() => void>();

/** 归一任意输入（"en" / "en-US" → en；其余 → zh）。 */
export function normalizeLocale(raw: string | null | undefined): Locale {
  if (typeof raw !== "string") return DEFAULT_LOCALE;
  const lower = raw.trim().toLowerCase();
  if (lower === "en" || lower.startsWith("en-") || lower.startsWith("en_")) return "en";
  return "zh";
}

/** 当前语言（非 React 路径：t() / 事件回调）。 */
export function getLocale(): Locale {
  return currentLocale;
}

/** PanelProps.i18n.locale 的契约值。 */
export function getLocaleTag(): LocaleTag {
  return currentLocale === "en" ? "en" : "zh-CN";
}

/** 切语言；通知订阅者（useT 的组件重渲染）。相同值不触发。 */
export function setLocale(next: Locale | LocaleTag): void {
  const normalized: Locale = normalizeLocale(next);
  if (normalized === currentLocale) return;
  currentLocale = normalized;
  for (const listener of localeListeners) listener();
}

/** 订阅语言变化；返回取消订阅函数。 */
export function subscribeLocale(listener: () => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

/** 仅测试用：恢复默认语言并清空订阅。 */
export function resetLocaleForTests(): void {
  currentLocale = DEFAULT_LOCALE;
  localeListeners.clear();
}

/**
 * 插值。必须用**函数替换**：String.replace(regex, string) 会把替换值里的
 * `$&` / `$'` / "$`" / `$$` 当成替换模式(T-137)，标题含这些字符时会被改写。
 */
function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let s = template;
  for (const [k, v] of Object.entries(vars)) {
    // 函数替换：返回值按字面插入，不再解析 $ 模式
    s = s.replace(new RegExp(`\\{${k}\\}`, "g"), () => String(v));
  }
  return s;
}

function lookup(key: string, locale: Locale): string {
  const entry = translations[key];
  if (entry === undefined) return key;
  const localized = entry[locale];
  if (localized !== undefined && localized !== "") return localized;
  // zh-CN 默认、en 兜底（FC-15）：目标语言缺失时先回退 en，再回退 zh，最后 key 本身。
  const en = entry.en;
  if (en !== undefined && en !== "") return en;
  const zh = entry.zh;
  if (zh !== undefined && zh !== "") return zh;
  return key;
}

/** Non-reactive lookup — safe outside React (stores, event handlers) */
export function t(key: string, vars?: Record<string, string | number>): string {
  return interpolate(lookup(key, currentLocale), vars);
}

/** 指定语言查询（不依赖当前状态；测试/导出用）。 */
export function tIn(locale: string, key: string, vars?: Record<string, string | number>): string {
  return interpolate(lookup(key, normalizeLocale(locale)), vars);
}

/** 是否存在某 key（门禁 ui-contract 的 labelKey 校验用）。 */
export function hasMessage(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(translations, key);
}

/** 全部已注册 key（测试/诊断用；勿修改返回值）。 */
export function listMessageKeys(): string[] {
  return Object.keys(translations);
}

// Hook version for reactive components (stable reference — safe in memo/useMemo deps)
export function useT(): TFunction {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  return useCallback(
    (key: string, vars?: Record<string, string | number>) => interpolate(lookup(key, locale), vars),
    [locale]
  );
}

/** 订阅当前语言（壳的 locale 控制器/设置页用）。 */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}
