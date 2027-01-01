// panels/characters/i18n.ts — 角色卡面板文案解析面（PanelProps.i18n + v6/characters 分片回退）。
// 先问壳的 i18n（旧 char.* / persona.* key 已注册在 lib/i18n/tavern.ts）；
// 壳返回 key 本身（未注册）时回退到本面板的 v6 分片（lib/i18n/v6/characters.ts）。

import { charactersV6Messages } from "@/lib/i18n/v6/characters";
import type { PanelI18n } from "../types";

export type CharactersTranslate = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (vars === undefined) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

export function makeCharactersT(i18n: PanelI18n): CharactersTranslate {
  return (key, vars) => {
    const fromShell = i18n.t(key, vars);
    if (fromShell !== key) return fromShell;
    const entry = charactersV6Messages[key];
    if (entry === undefined) return key;
    return interpolate(i18n.locale === "en" ? entry.en || entry.zh : entry.zh || entry.en, vars);
  };
}
