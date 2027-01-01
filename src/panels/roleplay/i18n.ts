// panels/roleplay/i18n.ts — 面板翻译器：优先壳注入的 i18n.t；分片尚未在壳注册（返回 key）时回退本面板分片。
// 分片：src/lib/i18n/v6/roleplay.ts（roleplayV6Messages，前缀 panel.roleplay.*，zh 默认 / en 兜底）。
import { roleplayV6Messages } from "@/lib/i18n/v6/roleplay";
import type { PanelI18n } from "../types";
import type { RoleplayT } from "./types";

export type { RoleplayT };

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (vars === undefined) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

/** 取分片条目（供纯函数/测试直接取文案）。 */
export function roleplayMessage(
  key: string,
  locale: "zh-CN" | "en",
  vars?: Record<string, string | number>
): string {
  const entry = roleplayV6Messages[key];
  if (entry === undefined) return key;
  return interpolate(locale === "en" ? entry.en || entry.zh : entry.zh || entry.en, vars);
}

export function createRoleplayT(i18n: PanelI18n): RoleplayT {
  return (key, vars) => {
    const fromShell = i18n.t(key, vars);
    if (fromShell !== key) return fromShell;
    return roleplayMessage(key, i18n.locale, vars);
  };
}
