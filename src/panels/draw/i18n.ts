// panels/draw/i18n.ts — 面板内文案查询（W7-D）。
// 优先走壳注入的 PanelProps.i18n.t；若该 key 尚未在全局 i18n 注册（共享文件 index.ts 由收尾 owner 合入），
// 则回退到本分片 drawV6Messages 直接取值——接线前后面板文案都完整可用。只用 PanelProps.i18n，不直接依赖壳内部。

import { drawV6Messages } from "@/lib/i18n/v6/draw";
import type { PanelI18n } from "../types";
import { errorMessageKey, isGenericErrorKey } from "./logic";
import type { DrawError } from "./types";

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** 与 lib/i18n 一致的 `{name}` 插值（函数替换：替换值里的 `$&` 等按字面输出）。 */
export function interpolateDraw(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

/** 从本分片查一条文案（zh-CN 默认、en 兜底；缺 key 返回 key 本身）。 */
export function lookupDrawMessage(
  key: string,
  locale: PanelI18n["locale"],
  vars?: Record<string, string | number>
): string {
  const entry = drawV6Messages[key];
  if (entry === undefined) return key;
  const primary = locale === "en" ? (entry["en"] ?? "") : (entry["zh"] ?? "");
  const fallback = locale === "en" ? (entry["zh"] ?? "") : (entry["en"] ?? "");
  const template = primary !== "" ? primary : fallback;
  if (template === "") return key;
  return interpolateDraw(template, vars);
}

/** 生成绑定到 PanelI18n 的翻译函数：壳已注册则用壳的，否则回退本分片。 */
export function createDrawTranslator(i18n: PanelI18n): Translate {
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key) return fromHost;
    const fallback = lookupDrawMessage(key, i18n.locale, vars);
    return fallback === "" ? key : fallback;
  };
}

export interface ErrorDescription {
  /** 本地化标题（已知错误码给具体提示；未知给带原始消息的通用模板）。 */
  title: string;
  /** 错误码（无则空串）。 */
  code: string;
  /** 原始消息（仅已知错误码时作为补充细节展示）。 */
  detail: string;
}

/** 把结构化错误映射为展示文本（标题 / 错误码 / 原始消息）。 */
export function describeDrawError(t: Translate, err: DrawError | null): ErrorDescription {
  const code = err?.code ?? "";
  const message = err?.message ?? "";
  const key = errorMessageKey(code);
  const generic = isGenericErrorKey(key);
  const title = generic ? t(key, { message }) : t(key);
  const detail = generic || code === "" ? "" : message;
  return { title, code, detail };
}
