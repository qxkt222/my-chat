// panels/settings/i18n.ts — 面板翻译器：优先壳注入的 i18n.t；分片尚未注册（返回 key）时回退本面板分片。
import { settingsV6Messages } from "@/lib/i18n/v6/settings";
import type { PanelI18n } from "../types";

export type SettingsT = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let s = template;
  for (const [k, v] of Object.entries(vars)) {
    // 函数替换：值按字面插入（不解析 $& / $' 等替换模式）。
    s = s.replace(new RegExp(`\\{${k}\\}`, "g"), () => String(v));
  }
  return s;
}

export function createSettingsT(i18n: PanelI18n): SettingsT {
  const locale = i18n.locale.startsWith("en") ? "en" : "zh";
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key) return fromHost;
    const entry = settingsV6Messages[key];
    if (entry === undefined) return key;
    return interpolate(entry[locale], vars);
  };
}
