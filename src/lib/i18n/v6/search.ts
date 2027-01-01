// lib/i18n/v6/search.ts — 0.6.0 搜索面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 1327 key 不删）。
// 范围：panels.search.*（W7-C search 面板）。键只增不删；zh-CN 默认、en 兜底。
// 注：旧 search.*（0.5.0 SearchPanel/useSearchStore）key 仍在 src/lib/i18n/search.ts 中保留不删；
// 服务商展示名由内核 searchWeb/listProviders 返回，不在此重复定义。

export const searchV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 标题 / 页签 / 三态 ──
  "panels.search.title": { zh: "搜索", en: "Search" },
  "panels.search.subtitle": {
    zh: "17 家服务商聚合搜索、一键跳转与 AI 摘要",
    en: "Aggregate search across 17 providers, jump engines and AI summary",
  },
  "panels.search.tab.search": { zh: "搜索", en: "Search" },
  "panels.search.tab.settings": { zh: "设置", en: "Settings" },
  "panels.search.tabsLabel": { zh: "搜索面板分区", en: "Search panel sections" },
  "panels.search.loading": { zh: "正在加载搜索配置…", en: "Loading search settings…" },
  "panels.search.loadFailed": { zh: "加载搜索配置失败", en: "Failed to load search settings" },
  "panels.search.retry": { zh: "重试", en: "Retry" },

  // ── 搜索栏 ──
  "panels.search.placeholder": { zh: "输入关键词…", en: "Enter a keyword…" },
  "panels.search.clearInput": { zh: "清除输入", en: "Clear input" },
  "panels.search.searchButton": { zh: "搜索", en: "Search" },
  "panels.search.searching": { zh: "正在搜索…", en: "Searching…" },
  "panels.search.modeLabel": { zh: "搜索模式", en: "Search mode" },
  "panels.search.mode.inline": { zh: "内嵌聚合", en: "Inline results" },
  "panels.search.mode.jump": { zh: "跳转式", en: "Jump to engine" },
  "panels.search.providerLabel": { zh: "服务商", en: "Provider" },
  "panels.search.engineLabel": { zh: "引擎", en: "Engine" },
  "panels.search.engineGroup.general": { zh: "通用", en: "General" },
  "panels.search.engineGroup.site": { zh: "站内", en: "Site" },
  "panels.search.engineGroup.custom": { zh: "自定义", en: "Custom" },

  // ── 结果区 ──
  "panels.search.resultsLabel": { zh: "搜索结果", en: "Search results" },
  "panels.search.resultCount": { zh: "共 {n} 条结果", en: "{n} results" },
  "panels.search.truncated": { zh: "结果已按上限截断", en: "Results were truncated to the limit" },
  "panels.search.tookMs": { zh: "耗时 {ms} ms", en: "Took {ms} ms" },
  "panels.search.openInHost": { zh: "在 {host} 打开", en: "Open on {host}" },
  "panels.search.openFailed": { zh: "打开链接失败", en: "Failed to open link" },
  "panels.search.empty.title": {
    zh: "输入关键词开始搜索",
    en: "Enter a keyword to start searching",
  },
  "panels.search.empty.description": {
    zh: "内嵌聚合会在这里显示结果；跳转式会用系统浏览器打开。",
    en: "Inline mode shows results here; jump mode opens your system browser.",
  },
  "panels.search.noResults.title": { zh: "没有找到结果", en: "No results found" },
  "panels.search.noResults.description": { zh: "换个关键词试试", en: "Try a different keyword" },
  "panels.search.fallback.title": {
    zh: "内嵌搜索失败，已切换为跳转式",
    en: "Inline search failed; jump mode is available",
  },
  "panels.search.fallback.hint": {
    zh: "也可以直接用下面的引擎在浏览器中打开搜索：",
    en: "Or open the search directly with one of these engines:",
  },
  "panels.search.error.title": { zh: "搜索出错", en: "Search error" },
  "panels.search.error.noResults": {
    zh: "没有可摘要的搜索结果",
    en: "No search results to summarize",
  },
  "panels.search.error.engineMissing": {
    zh: "未找到跳转引擎，请检查设置",
    en: "Jump engine not found; check settings",
  },

  // ── AI 摘要 ──
  "panels.search.summary.title": { zh: "AI 摘要", en: "AI Summary" },
  "panels.search.summary.regenerate": { zh: "重新生成", en: "Regenerate" },
  "panels.search.summary.loading": { zh: "正在生成摘要…", en: "Generating summary…" },
  "panels.search.summary.failed": { zh: "摘要生成失败", en: "Summary generation failed" },

  // ── 搜索历史 ──
  "panels.search.history.title": { zh: "搜索历史", en: "Search history" },
  "panels.search.history.clear": { zh: "清空", en: "Clear" },
  "panels.search.history.remove": { zh: "删除历史「{q}」", en: 'Remove history "{q}"' },

  // ── 设置页 ──
  "panels.search.settings.providerList": {
    zh: "服务商一览（17 家）",
    en: "Providers (17)",
  },
  "panels.search.settings.currentProvider": { zh: "当前服务商", en: "Provider" },
  "panels.search.settings.apiKey": {
    zh: "{provider} · API Key",
    en: "{provider} · API key",
  },
  "panels.search.settings.keyPlaceholder": {
    zh: "输入新的 API Key（不会回显已保存的密钥）",
    en: "Enter a new API key (saved keys are never shown)",
  },
  "panels.search.settings.keyConfigured": { zh: "已配置 {masked}", en: "Configured {masked}" },
  "panels.search.settings.keyConfiguredNoMask": { zh: "已配置", en: "Configured" },
  "panels.search.settings.keyMissing": { zh: "未配置", en: "Not configured" },
  "panels.search.settings.keyFree": { zh: "免费 · 无需 Key", en: "Free · no key" },
  "panels.search.settings.keyOptional": { zh: "Key 可选", en: "Key optional" },
  "panels.search.settings.keyRequired": { zh: "需 API Key", en: "Needs API key" },
  "panels.search.settings.needsHost": { zh: "需实例地址", en: "Needs instance URL" },
  "panels.search.settings.firecrawlOptional": {
    zh: "可选，不填也可搜索",
    en: "Optional; search works without a key",
  },
  "panels.search.settings.freeNote": {
    zh: "DuckDuckGo 免费使用，无需 API key。",
    en: "DuckDuckGo is free and needs no API key.",
  },
  "panels.search.settings.searxngUrl": { zh: "SearXNG 实例地址", en: "SearXNG instance URL" },
  "panels.search.settings.searxngUrlPlaceholder": {
    zh: "https://searx.example",
    en: "https://searx.example",
  },
  "panels.search.settings.searxngUsername": { zh: "用户名（可选）", en: "Username (optional)" },
  "panels.search.settings.searxngPassword": { zh: "密码（可选）", en: "Password (optional)" },
  "panels.search.settings.searxngPasswordConfigured": {
    zh: "已保存密码 {masked}",
    en: "Password saved {masked}",
  },
  "panels.search.settings.searxngPasswordConfiguredNoMask": {
    zh: "已保存密码",
    en: "Password saved",
  },
  "panels.search.settings.searxngEngines": {
    zh: "搜索引擎（逗号分隔，可选）",
    en: "Engines (comma separated, optional)",
  },
  "panels.search.settings.maxResults": { zh: "最大结果数（1-50）", en: "Max results (1-50)" },
  "panels.search.settings.aiSummary": { zh: "启用 AI 摘要", en: "Enable AI summary" },
  "panels.search.settings.defaultEngine": { zh: "跳转默认引擎", en: "Default jump engine" },
  "panels.search.settings.customEngines": { zh: "自定义引擎", en: "Custom engines" },
  "panels.search.settings.customName": { zh: "名称", en: "Name" },
  "panels.search.settings.customTemplate": {
    zh: "URL 模板（含 {query}）",
    en: "URL template (with {query})",
  },
  "panels.search.settings.addEngine": { zh: "添加", en: "Add" },
  "panels.search.settings.removeEngine": {
    zh: "删除引擎 {name}",
    en: "Remove engine {name}",
  },
  "panels.search.settings.save": { zh: "保存", en: "Save" },
  "panels.search.settings.saved": { zh: "已保存", en: "Saved" },
  "panels.search.settings.saveFailed": { zh: "保存失败", en: "Failed to save" },
  "panels.search.settings.clearKey": { zh: "清除已保存的 Key", en: "Clear saved key" },
  "panels.search.settings.clearPassword": {
    zh: "清除已保存的密码",
    en: "Clear saved password",
  },
  "panels.search.settings.noKeyNeeded": {
    zh: "该服务商无需 API Key。",
    en: "This provider needs no API key.",
  },
  "panels.search.settings.hostDefault": {
    zh: "默认地址：{host}",
    en: "Default host: {host}",
  },
  "panels.search.error.invalidMaxResults": {
    zh: "最大结果数必须是 1 到 50 的整数",
    en: "Max results must be an integer between 1 and 50",
  },
  "panels.search.error.invalidSearxngUrl": {
    zh: "SearXNG 地址需以 http:// 或 https:// 开头",
    en: "SearXNG URL must start with http:// or https://",
  },
  "panels.search.error.customEngineInvalid": {
    zh: "自定义引擎无效：名称不能为空，模板须以 http:// 或 https:// 开头且包含 {query}",
    en: "Invalid custom engine: name is required; template must start with http:// or https:// and contain {query}",
  },
  "panels.search.error.configRejected": {
    zh: "配置被内核拒绝：{message}",
    en: "Config rejected by kernel: {message}",
  },
};
