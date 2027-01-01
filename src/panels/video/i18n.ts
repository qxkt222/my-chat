// panels/video/i18n.ts — 视频/播放器面板文案查询（W9-C）。
// 优先走壳注入的 PanelProps.i18n.t；若 key 尚未在全局 i18n 注册（共享文件 index.ts 由 W9 收尾统一登记），
// 回退到本分片 videoV6Messages 直接取值——登记前后面板文案都完整可用。只用 PanelProps.i18n。

import { videoV6Messages } from "@/lib/i18n/v6/video";
import type { PanelI18n } from "../types";

export type VideoT = (key: string, vars?: Record<string, string | number>) => string;

/** 与 lib/i18n 一致的 `{name}` 插值（函数替换：值里的 `$&` 按字面输出）。 */
export function interpolateVideo(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

/** 从本分片查一条文案（zh-CN 默认、en 兜底；缺 key 返回 key 本身）。 */
export function lookupVideoMessage(
  key: string,
  locale: PanelI18n["locale"],
  vars?: Record<string, string | number>
): string {
  const entry = videoV6Messages[key];
  if (entry === undefined) return key;
  const primary = locale === "en" ? (entry["en"] ?? "") : (entry["zh"] ?? "");
  const fallback = locale === "en" ? (entry["zh"] ?? "") : (entry["en"] ?? "");
  const template = primary !== "" ? primary : fallback;
  if (template === "") return key;
  return interpolateVideo(template, vars);
}

/** 生成绑定到 PanelI18n 的翻译函数：壳已注册则用壳的，否则回退本分片。 */
export function createVideoT(i18n: PanelI18n): VideoT {
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key && fromHost !== "") return fromHost;
    return lookupVideoMessage(key, i18n.locale, vars);
  };
}
