import { invoke } from "@tauri-apps/api/core";

/** web_search 前端参数（契约 §2.1）。可选值未填时省略（Tauri 侧按 Option 处理）。 */
export interface WebSearchOptions {
  provider: string;
  apiKey?: string;
  maxResults?: number;
  apiHost?: string;
  engines?: string;
  basicAuthUsername?: string;
  basicAuthPassword?: string;
}

/**
 * 聚合搜索 IPC：成功返回 Rust 端拼好的 JSON 字符串
 * `{ provider, query, results: [{ title, url, snippet }] }`；失败 reject 可读错误信息。
 */
export function webSearch(query: string, opts: WebSearchOptions): Promise<string> {
  return invoke<string>("web_search", { query, ...opts });
}
