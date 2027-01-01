// panels/translate/i18n.ts — 翻译面板文案解析：优先全局 i18n（分片已在 src/lib/i18n/index.ts 注册时），
// 否则回退本面板 v6 分片（`src/lib/i18n/v6/translate.ts`）的本地表——分片注册前后文案都能正常显示。

import { useCallback } from "react";
import type { PanelI18n } from "../types";
import { translateV6Messages } from "@/lib/i18n/v6/translate";

export type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

/** 本地分片查词（不依赖全局注册；测试可直接用）。 */
export function lookupTranslateMessage(
  locale: "zh-CN" | "en",
  key: string,
  vars?: Record<string, string | number>
): string {
  const entry = translateV6Messages[key];
  if (entry === undefined) return key;
  const template = locale === "en" ? entry.en || entry.zh : entry.zh || entry.en;
  return interpolate(template, vars);
}

export function useTranslateT(i18n: PanelI18n): TranslateFn {
  const { locale } = i18n;
  return useCallback(
    (key: string, vars?: Record<string, string | number>): string => {
      const resolved = i18n.t(key, vars);
      if (resolved !== key) return resolved;
      return lookupTranslateMessage(locale, key, vars);
    },
    [i18n, locale]
  );
}
