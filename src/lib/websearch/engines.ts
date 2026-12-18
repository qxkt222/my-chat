// lib/websearch/engines.ts — 跳转式引擎（通用 5 + 站内 6 + 自定义 URL 模板）与外部打开（契约 §2.3）
//
// - buildJumpUrl：把模板里的 {query} 替换为 encodeURIComponent(query)
// - parseCustomEngines：宽容解析 localStorage/设置里的自定义引擎 JSON，非法项丢弃
// - resolveJumpTemplate：预置优先，其次自定义；找不到返回 null
// - openExternalUrl：仅允许 http/https；@tauri-apps/plugin-opener 的 openUrl；失败 logDiag + toast

import { openUrl } from "@tauri-apps/plugin-opener";
import { logDiag } from "@/lib/ipc/diag";
import { showToast } from "@/components/ui/Toast";
import { t } from "@/lib/i18n";

export interface CustomEngine {
  id: string;
  name: string;
  template: string;
}

export interface JumpEngine {
  id: string;
  name: string;
  group: "general" | "site";
  template: string;
}

/** 通用 5 + 站内 6（契约 §2.3 冻结的 id/顺序/模板） */
export const JUMP_ENGINES: JumpEngine[] = [
  {
    id: "bing",
    name: "Bing",
    group: "general",
    template: "https://www.bing.com/search?q={query}",
  },
  {
    id: "google",
    name: "Google",
    group: "general",
    template: "https://www.google.com/search?q={query}",
  },
  {
    id: "duckduckgo",
    name: "DuckDuckGo",
    group: "general",
    template: "https://duckduckgo.com/?q={query}",
  },
  {
    id: "baidu",
    name: "百度",
    group: "general",
    template: "https://www.baidu.com/s?wd={query}",
  },
  {
    id: "sogou",
    name: "搜狗",
    group: "general",
    template: "https://www.sogou.com/web?query={query}",
  },
  {
    id: "github",
    name: "GitHub",
    group: "site",
    template: "https://github.com/search?q={query}",
  },
  {
    id: "bilibili",
    name: "哔哩哔哩",
    group: "site",
    template: "https://search.bilibili.com/all?keyword={query}",
  },
  {
    id: "zhihu",
    name: "知乎",
    group: "site",
    template: "https://www.zhihu.com/search?type=content&q={query}",
  },
  {
    id: "youtube",
    name: "YouTube",
    group: "site",
    template: "https://www.youtube.com/results?search_query={query}",
  },
  {
    id: "weibo",
    name: "微博",
    group: "site",
    template: "https://s.weibo.com/weibo?q={query}",
  },
  {
    id: "xiaohongshu",
    name: "小红书",
    group: "site",
    template: "https://www.xiaohongshu.com/search_result?keyword={query}",
  },
];

export const CUSTOM_ENGINE_NAME_MAX = 40;
export const CUSTOM_ENGINES_MAX = 20;
const CUSTOM_ENGINE_ID_RE = /^[a-z0-9_-]{1,32}$/;

/** 用编码后的 query 替换模板里的所有 {query} 占位符。 */
export function buildJumpUrl(template: string, query: string): string {
  const encoded = encodeURIComponent(query);
  return template.replace(/\{query\}/g, () => encoded);
}

function isValidTemplate(template: string): boolean {
  return (
    (template.startsWith("http://") || template.startsWith("https://")) &&
    template.includes("{query}")
  );
}

/**
 * 解析自定义引擎 JSON：坏 JSON / 非数组 → []；逐项校验，非法项丢弃：
 * - id 匹配 ^[a-z0-9_-]{1,32}$ 且唯一（重复的保留先出现项）
 * - name trim 后 1..40 字
 * - template trim 后以 http:// 或 https:// 开头且含 {query}
 * - 最多 20 条
 */
export function parseCustomEngines(raw: string): CustomEngine[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: CustomEngine[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (out.length >= CUSTOM_ENGINES_MAX) break;
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const template = typeof rec.template === "string" ? rec.template.trim() : "";
    if (!CUSTOM_ENGINE_ID_RE.test(id) || seen.has(id)) continue;
    if (name === "" || Array.from(name).length > CUSTOM_ENGINE_NAME_MAX) continue;
    if (!isValidTemplate(template)) continue;
    seen.add(id);
    out.push({ id, name, template });
  }
  return out;
}

/** 查跳转模板：预置引擎优先，其次自定义引擎；不存在返回 null。 */
export function resolveJumpTemplate(engineId: string, custom: CustomEngine[]): string | null {
  const builtin = JUMP_ENGINES.find((e) => e.id === engineId);
  if (builtin) return builtin.template;
  const customEngine = custom.find((e) => e.id === engineId);
  return customEngine ? customEngine.template : null;
}

/** 仅接受可被 URL 解析且协议为 http/https 的地址。 */
export function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 用系统浏览器打开外链。永不抛错：非法协议 / openUrl 失败都记 logDiag 并 toast。
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!isHttpUrl(url)) {
    logDiag(`openExternalUrl blocked non-http(s) url: ${String(url).slice(0, 200)}`);
    showToast("error", t("search.error.openFailed"));
    return;
  }
  try {
    await openUrl(url);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logDiag(`openExternalUrl failed: ${message}`);
    showToast("error", t("search.error.openFailed"));
  }
}
