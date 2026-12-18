// lib/i18n/search.ts — 搜索聚合（search.*）文案分片
// 基础层（lib/websearch + useSearchStore）与 SearchPanel 实际引用到的 key。
// 注：搜索面板 manifest 的 labelKey 用专用 key `search.title`（本文件下方定义：
// zh「搜索」/ en「Search」），不要复用 shell.ts 的 `nav.search`（那是 Topbar 全局
// 搜索按钮的「搜索或跳转 / Search or jump」）；这里也不重复定义 `nav.search`，
// 以免覆盖 shell.ts 的既有语义。

export const searchMessages: Record<string, Record<string, string>> = {
  // ── Panel / tabs ──
  "search.title": { zh: "搜索", en: "Search" },
  "search.subtitle": {
    zh: "多服务商聚合搜索与一键跳转",
    en: "Aggregate search across providers or jump to an engine",
  },
  "search.tab.search": { zh: "搜索", en: "Search" },
  "search.tab.settings": { zh: "设置", en: "Settings" },
  "search.tabsLabel": { zh: "搜索面板分区", en: "Search panel sections" },

  // ── Search page ──
  "search.placeholder": { zh: "输入关键词…", en: "Enter a keyword…" },
  "search.clearInput": { zh: "清除输入", en: "Clear input" },
  "search.searchButton": { zh: "搜索", en: "Search" },
  "search.searching": { zh: "正在搜索…", en: "Searching…" },
  "search.modeLabel": { zh: "搜索模式", en: "Search mode" },
  "search.mode.inline": { zh: "内嵌聚合", en: "Inline results" },
  "search.mode.jump": { zh: "跳转式", en: "Jump to engine" },
  "search.providerLabel": { zh: "服务商", en: "Provider" },
  "search.engineLabel": { zh: "引擎", en: "Engine" },
  "search.engine.group.general": { zh: "通用", en: "General" },
  "search.engine.group.site": { zh: "站内", en: "Site" },
  "search.engine.group.custom": { zh: "自定义", en: "Custom" },
  "search.resultsLabel": { zh: "搜索结果", en: "Search results" },
  "search.resultCount": { zh: "共 {n} 条结果", en: "{n} results" },
  "search.openInHost": { zh: "在 {host} 打开", en: "Open on {host}" },
  "search.empty.title": { zh: "输入关键词开始搜索", en: "Enter a keyword to start searching" },
  "search.empty.description": {
    zh: "内嵌聚合会在这里显示结果；跳转式会用系统浏览器打开。",
    en: "Inline mode shows results here; jump mode opens your system browser.",
  },
  "search.noResults.title": { zh: "没有找到结果", en: "No results found" },
  "search.noResults.description": { zh: "换个关键词试试", en: "Try a different keyword" },
  "search.fallback.title": {
    zh: "内嵌搜索失败，已切换为跳转式",
    en: "Inline search failed; use jump mode instead",
  },
  "search.fallback.hint": {
    zh: "也可以直接用下面的引擎在浏览器中打开搜索：",
    en: "Or open the search directly with one of these engines:",
  },
  "search.error.title": { zh: "搜索出错", en: "Search error" },

  // ── AI summary ──
  "search.summary.title": { zh: "AI 摘要", en: "AI Summary" },
  "search.summary.regenerate": { zh: "重新生成", en: "Regenerate" },
  "search.summary.loading": { zh: "正在生成摘要…", en: "Generating summary…" },

  // ── History ──
  "search.history.title": { zh: "搜索历史", en: "Search history" },
  "search.history.clear": { zh: "清空", en: "Clear" },
  "search.history.remove": { zh: "删除历史「{q}」", en: 'Remove history "{q}"' },

  // ── Settings page ──
  "search.settings.provider": { zh: "当前服务商", en: "Provider" },
  "search.settings.apiKey": { zh: "API Key", en: "API Key" },
  "search.settings.firecrawlOptional": {
    zh: "可选，不填也可搜索",
    en: "Optional; search works without a key",
  },
  "search.settings.freeNote": {
    zh: "DuckDuckGo 免费使用，无需 API key。",
    en: "DuckDuckGo is free and needs no API key.",
  },
  "search.settings.searxngUrl": { zh: "SearXNG 实例地址", en: "SearXNG instance URL" },
  "search.settings.searxngUsername": { zh: "用户名（可选）", en: "Username (optional)" },
  "search.settings.searxngPassword": { zh: "密码（可选）", en: "Password (optional)" },
  "search.settings.searxngEngines": {
    zh: "搜索引擎（逗号分隔，可选）",
    en: "Engines (comma separated, optional)",
  },
  "search.settings.maxResults": { zh: "最大结果数（1-50）", en: "Max results (1-50)" },
  "search.settings.aiSummary": { zh: "启用 AI 摘要", en: "Enable AI summary" },
  "search.settings.defaultEngine": { zh: "跳转默认引擎", en: "Default jump engine" },
  "search.settings.customEngines": { zh: "自定义引擎", en: "Custom engines" },
  "search.settings.customName": { zh: "名称", en: "Name" },
  "search.settings.customTemplate": {
    zh: "URL 模板（含 {query}）",
    en: "URL template (with {query})",
  },
  "search.settings.addEngine": { zh: "添加", en: "Add" },
  "search.settings.removeEngine": { zh: "删除引擎 {name}", en: "Remove engine {name}" },
  "search.settings.save": { zh: "保存", en: "Save" },
  "search.settings.saved": { zh: "已保存", en: "Saved" },
  "search.error.invalidMaxResults": {
    zh: "最大结果数必须是 1 到 50 的整数",
    en: "Max results must be an integer between 1 and 50",
  },
  "search.error.customEngineInvalid": {
    zh: "自定义引擎无效：名称不能为空，模板须以 http:// 或 https:// 开头且包含 {query}",
    en: "Invalid custom engine: name is required; template must start with http:// or https:// and contain {query}",
  },
  "search.error.saveFailed": { zh: "保存失败", en: "Failed to save" },
  "search.error.invalidSearxngUrl": {
    zh: "SearXNG 地址需以 http:// 或 https:// 开头",
    en: "SearXNG URL must start with http:// or https://",
  },

  // ── Provider names（17 家，order follows SEARCH_PROVIDERS）──
  "search.provider.zhipu": { zh: "智谱", en: "Zhipu" },
  "search.provider.yuanbao": { zh: "腾讯元宝", en: "Tencent Yuanbao" },
  "search.provider.stepfun": { zh: "阶跃星辰", en: "StepFun" },
  "search.provider.deepseek": { zh: "DeepSeek", en: "DeepSeek" },
  "search.provider.bocha": { zh: "博查", en: "Bocha" },
  "search.provider.tavily": { zh: "Tavily", en: "Tavily" },
  "search.provider.exa": { zh: "Exa", en: "Exa" },
  "search.provider.jina": { zh: "Jina", en: "Jina" },
  "search.provider.firecrawl": { zh: "Firecrawl", en: "Firecrawl" },
  "search.provider.parallel": { zh: "Parallel", en: "Parallel" },
  "search.provider.querit": { zh: "Querit", en: "Querit" },
  "search.provider.searchapi": { zh: "SearchApi", en: "SearchApi" },
  "search.provider.serply": { zh: "Serply", en: "Serply" },
  "search.provider.serpkite": { zh: "SerpKite", en: "SerpKite" },
  "search.provider.desearch": { zh: "Desearch", en: "Desearch" },
  "search.provider.searxng": { zh: "SearXNG", en: "SearXNG" },
  "search.provider.duckduckgo": { zh: "DuckDuckGo", en: "DuckDuckGo" },

  // ── Errors / prompts ──
  "search.error.openFailed": { zh: "打开链接失败", en: "Failed to open link" },
  "search.error.noModel": {
    zh: "请先在设置中选择模型",
    en: "Please select a model in Settings first",
  },
  "search.error.engineMissing": {
    zh: "未找到跳转引擎，请检查设置",
    en: "Jump engine not found, please check Settings",
  },
  "search.error.noResults": {
    zh: "没有可摘要的搜索结果",
    en: "No search results to summarize",
  },
  "search.error.badResponse": {
    zh: "搜索响应格式异常",
    en: "Invalid search response",
  },
  "search.error.summaryFailed": {
    zh: "摘要生成失败",
    en: "Failed to generate summary",
  },
};
