// panels/chat/i18n.ts — 面板翻译器：优先壳注入的 i18n.t；分片尚未注册（返回 key）时回退本面板分片。
// 分片 src/lib/i18n/v6/chat.ts 由 W8 收尾统一在 i18n/index.ts 登记；登记前后本封装行为一致。
import { chatV6Messages } from "@/lib/i18n/v6/chat";
import type { PanelI18n } from "../types";

export type ChatT = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let s = template;
  for (const [k, v] of Object.entries(vars)) {
    // 函数替换：值按字面插入（不解析 $& / $' 等替换模式）。
    s = s.replace(new RegExp(`\\{${k}\\}`, "g"), () => String(v));
  }
  return s;
}

export type ChatLocale = "zh" | "en";

export function chatLocaleOf(i18n: PanelI18n): ChatLocale {
  return i18n.locale.startsWith("en") ? "en" : "zh";
}

export function createChatT(i18n: PanelI18n, fixedLocale?: ChatLocale): ChatT {
  const locale = fixedLocale ?? chatLocaleOf(i18n);
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key) return fromHost;
    const entry = chatV6Messages[key];
    if (entry === undefined) return key;
    return interpolate(entry[locale], vars);
  };
}

/** 不经 React：按给定 locale 直接查分片（测试/导出用）。 */
export function chatMessageText(key: string, locale: ChatLocale): string {
  const entry = chatV6Messages[key];
  if (entry === undefined) return key;
  return locale === "en" ? entry.en : entry.zh;
}
