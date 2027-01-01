// app/onboarding/i18n.ts — 首启向导翻译器：优先宿主 i18n.t；分片尚未注册（返回 key）时回退 onboardingV6Messages。
import { onboardingV6Messages } from "@/lib/i18n/v6/onboarding";
import type { PanelI18n } from "@/panels/types";

export type OnboardingT = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let s = template;
  for (const [k, v] of Object.entries(vars)) {
    // 函数替换：值按字面插入（不解析 $& / $' 等替换模式）。
    s = s.replace(new RegExp(`\\{${k}\\}`, "g"), () => String(v));
  }
  return s;
}

export function createOnboardingT(i18n: Pick<PanelI18n, "t" | "locale">): OnboardingT {
  const locale = i18n.locale.startsWith("en") ? "en" : "zh";
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key) return fromHost;
    const entry = onboardingV6Messages[key];
    if (entry === undefined) return key;
    return interpolate(entry[locale], vars);
  };
}
