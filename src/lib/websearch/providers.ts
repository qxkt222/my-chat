// lib/websearch/providers.ts — 17 家内嵌搜索服务商清单（契约 §2.2 冻结）
//
// 顺序即 UI 下拉与设置页展示顺序；Rust 侧按 id 分发协议实现（commands/search.rs）。
// 仅 duckduckgo 免费无 key；searxng 自填实例地址；其余 15 家（含 key 可选的 firecrawl）
// 使用 `search_<id>_key` 设置键（`_key` 后缀触发 Rust DPAPI 自动加解密）。

export interface SearchProvider {
  id: string;
  /** 需要 API key（firecrawl 为 false + keyOptional: true） */
  needsKey: boolean;
  keyOptional?: boolean;
  defaultHost?: string;
}

export const SEARCH_PROVIDERS: SearchProvider[] = [
  { id: "zhipu", needsKey: true, defaultHost: "https://open.bigmodel.cn" },
  { id: "yuanbao", needsKey: true, defaultHost: "https://api.wsa.cloud.tencent.com" },
  { id: "stepfun", needsKey: true, defaultHost: "https://api.stepfun.com" },
  { id: "deepseek", needsKey: true, defaultHost: "https://api.deepseek.com" },
  { id: "bocha", needsKey: true, defaultHost: "https://api.bochaai.com" },
  { id: "tavily", needsKey: true, defaultHost: "https://api.tavily.com" },
  { id: "exa", needsKey: true, defaultHost: "https://api.exa.ai" },
  { id: "jina", needsKey: true, defaultHost: "https://s.jina.ai" },
  {
    id: "firecrawl",
    needsKey: false,
    keyOptional: true,
    defaultHost: "https://api.firecrawl.dev",
  },
  { id: "parallel", needsKey: true, defaultHost: "https://api.parallel.ai" },
  { id: "querit", needsKey: true, defaultHost: "https://api.querit.ai" },
  { id: "searchapi", needsKey: true, defaultHost: "https://www.searchapi.io" },
  { id: "serply", needsKey: true, defaultHost: "https://api.serply.io" },
  { id: "serpkite", needsKey: true, defaultHost: "https://api.serpkite.com" },
  { id: "desearch", needsKey: true, defaultHost: "https://api.desearch.ai" },
  { id: "searxng", needsKey: false },
  { id: "duckduckgo", needsKey: false, defaultHost: "https://html.duckduckgo.com" },
];

export const SEARCH_PROVIDER_IDS: string[] = SEARCH_PROVIDERS.map((p) => p.id);

/** 有独立 API key 设置键的服务商（15 家：14 家必填 + firecrawl 可选）。 */
export const SEARCH_KEY_PROVIDER_IDS: string[] = SEARCH_PROVIDERS.filter(
  (p) => p.needsKey || p.keyOptional === true
).map((p) => p.id);

export function getSearchProvider(id: string): SearchProvider | undefined {
  return SEARCH_PROVIDERS.find((p) => p.id === id);
}

/** 服务商 API key 的设置键名（`_key` 后缀由 Rust 侧自动 DPAPI 加密/解密）。 */
export function providerKeySetting(id: string): string {
  return `search_${id}_key`;
}

/**
 * `searchWeb/saveConfig` 的 `request.keys` 补丁键名（`<providerId>_key`；与设置键 `search_<id>_key` 不同，
 * 后者是旧库记录名，前者是内核 saveConfig 的入参键——见 docs/kernel-namespaces.md §searchWeb）。
 */
export function providerKeyPatchKey(id: string): string {
  return `${id}_key`;
}

/** SearXNG basic-auth 密码在 `searchWeb/saveConfig request.keys` 里的补丁键名。 */
export const SEARXNG_PASSWORD_PATCH_KEY = "searxng_password";
