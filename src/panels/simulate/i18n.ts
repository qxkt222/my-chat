// panels/simulate/i18n.ts — 推演面板文案查询（W8-C）。
// 优先走壳注入的 PanelProps.i18n.t；若该 key 尚未在全局 i18n 注册（共享文件 index.ts 由 W8 收尾统一合入），
// 则回退到本分片 simulateV6Messages 直接取值——接线前后面板文案都完整可用。只用 PanelProps.i18n，不直接依赖壳内部。

import { simulateV6Messages } from "@/lib/i18n/v6/simulate";
import type { PanelI18n } from "../types";
import { errorNeedsModelsCta } from "./logic";
import type { SimErrorInfo, SimErrorKind } from "./types";

export type SimT = (key: string, vars?: Record<string, string | number>) => string;

/** 与 lib/i18n 一致的 `{name}` 插值（函数替换：替换值里的 `$&` 等按字面输出）。 */
export function interpolateSim(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

/** 从本分片查一条文案（zh-CN 默认、en 兜底；缺 key 返回 key 本身）。 */
export function lookupSimulateMessage(
  key: string,
  locale: PanelI18n["locale"],
  vars?: Record<string, string | number>
): string {
  const entry = simulateV6Messages[key];
  if (entry === undefined) return key;
  const primary = locale === "en" ? (entry["en"] ?? "") : (entry["zh"] ?? "");
  const fallback = locale === "en" ? (entry["zh"] ?? "") : (entry["en"] ?? "");
  const template = primary !== "" ? primary : fallback;
  if (template === "") return key;
  return interpolateSim(template, vars);
}

/** 生成绑定到 PanelI18n 的翻译函数：壳已注册则用壳的，否则回退本分片。 */
export function createSimulateT(i18n: PanelI18n): SimT {
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key) return fromHost;
    return lookupSimulateMessage(key, i18n.locale, vars);
  };
}

const KIND_KEY: Record<SimErrorKind, string> = {
  "missing-credential": "missingCredential",
  "no-model": "noModel",
  "rate-limit": "rateLimit",
  "schema-too-new": "schemaTooNew",
  quota: "quota",
  "context-window": "contextWindow",
  provider: "provider",
  "not-found": "notFound",
  "not-resumable": "notResumable",
  archived: "archived",
  storage: "storage",
  "not-ready": "notReady",
  generic: "generic",
};

export interface SimErrorView {
  /** 本地化标题（已知类别给具体人话；generic 给通用标题）。 */
  title: string;
  /** 本地化建议/下一步。 */
  hint: string;
  /** 已知类别的原始消息补充细节（generic 已并入 hint，这里为空串）。 */
  detail: string;
  /** 原始错误码（无则空串）。 */
  code: string;
  /** 是否显示「去模型与服务商配置」CTA。 */
  ctaModels: boolean;
}

/** 把结构化错误映射为展示文本（标题 / 建议 / 细节 / 错误码 / CTA）。 */
export function describeSimError(t: SimT, err: SimErrorInfo): SimErrorView {
  const name = KIND_KEY[err.kind];
  const title = t(`panel.simulate.error.${name}.title`);
  const message = err.message.trim();
  if (err.kind === "generic") {
    return {
      title,
      hint: t(`panel.simulate.error.${name}.hint`, {
        message: message !== "" ? message : err.code,
      }),
      detail: "",
      code: err.code,
      ctaModels: false,
    };
  }
  return {
    title,
    hint: t(`panel.simulate.error.${name}.hint`),
    detail: message,
    code: err.code,
    ctaModels: errorNeedsModelsCta(err.kind),
  };
}
