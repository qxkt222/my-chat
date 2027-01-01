// panels/search/i18n.ts — 搜索面板文案解析：优先全局 i18n（分片已在 src/lib/i18n/index.ts 注册时），
// 否则回退本面板 v6 分片（`src/lib/i18n/v6/search.ts`）的本地表——分片注册前后文案都能正常显示。

import { useCallback } from "react";
import type { PanelI18n } from "../types";
import { searchV6Messages } from "@/lib/i18n/v6/search";

export type SearchT = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

/** 本地分片查词（不依赖全局注册；测试可直接用）。 */
export function lookupSearchMessage(
  locale: "zh-CN" | "en",
  key: string,
  vars?: Record<string, string | number>
): string {
  const entry = searchV6Messages[key];
  if (entry === undefined) return key;
  const template = locale === "en" ? entry.en || entry.zh : entry.zh || entry.en;
  return interpolate(template, vars);
}

export function useSearchT(i18n: PanelI18n): SearchT {
  const { locale } = i18n;
  return useCallback(
    (key: string, vars?: Record<string, string | number>): string => {
      const resolved = i18n.t(key, vars);
      if (resolved !== key) return resolved;
      return lookupSearchMessage(locale, key, vars);
    },
    [i18n, locale]
  );
}
