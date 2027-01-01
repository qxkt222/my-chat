// panels/games/i18n.ts — 小游戏面板的文案解析面（PanelProps.i18n + v6/games 分片回退）。
// 面板一律经 makeGamesT(props.i18n) 取文案：先问壳的 i18n（旧 games.* key 已注册在 lib/i18n/games.ts），
// 壳返回 key 本身（未注册）时回退到本面板的 v6 分片（lib/i18n/v6/games.ts）。
// 这样 v6 分片在 lib/i18n/index.ts 完成统一注册前后都能正确显示。

import { gamesV6Messages } from "@/lib/i18n/v6/games";
import type { PanelI18n } from "../types";

export type GamesTranslate = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (vars === undefined) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    // 函数替换：替换值按字面插入（$& 等不解析），与 lib/i18n 的 interpolate 同口径。
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

/** 创建小游戏面板文案函数。 */
export function makeGamesT(i18n: PanelI18n): GamesTranslate {
  return (key, vars) => {
    const fromShell = i18n.t(key, vars);
    if (fromShell !== key) return fromShell;
    const entry = gamesV6Messages[key];
    if (entry === undefined) return key;
    return interpolate(i18n.locale === "en" ? entry.en || entry.zh : entry.zh || entry.en, vars);
  };
}
