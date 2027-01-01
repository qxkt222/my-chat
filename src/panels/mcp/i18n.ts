// panels/mcp/i18n.ts — MCP 面板翻译器（W8-F）。
// 优先壳注入的 PanelProps.i18n.t；分片尚未在全局 i18n 注册（共享文件由 W8 收尾统一登记）时回退本面板分片，
// 未命中再回退到另一语种，最后返回 key 本身。只用 PanelProps.i18n，不直接依赖壳内部。

import { mcpV6Messages } from "@/lib/i18n/v6/mcp";
import type { PanelI18n } from "../types";

export type McpT = (key: string, vars?: Record<string, string | number>) => string;

/** 与 lib/i18n 一致的 `{name}` 插值（函数替换：值按字面插入，不解析 `$&` 等替换模式）。 */
export function interpolateMcp(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${name}\\}`, "g"), () => String(value));
  }
  return out;
}

export function createMcpT(i18n: PanelI18n): McpT {
  const locale = i18n.locale.startsWith("en") ? "en" : "zh";
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key) return fromHost;
    const entry = mcpV6Messages[key];
    if (entry === undefined) return key;
    const template = locale === "en" ? entry.en || entry.zh : entry.zh || entry.en;
    if (template === "") return key;
    return interpolateMcp(template, vars);
  };
}
