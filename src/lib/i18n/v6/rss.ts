// lib/i18n/v6/rss.ts — 0.6.0 阅读面板（rss）文案分片（FC-15；key 前缀 panel.rss.*，只增不删）。
// 归属：W9-A。zh-CN 默认、en 兜底；与旧分片 key 不重叠。
// 接线：`src/lib/i18n/index.ts` 由 W9 收尾 owner 统一登记（`rssV6Messages`）；面板内 `i18n.ts` 在未注册时自带回退查询。

export const rssV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 通用 ──
  "panel.rss.title": { zh: "阅读", en: "Reader" },
  "panel.rss.subtitle": {
    zh: "RSS / Atom 订阅、稍后读与 AI 摘要",
    en: "RSS / Atom feeds, read later and AI digests",
  },
  "panel.rss.loading": { zh: "正在加载订阅与条目…", en: "Loading feeds and items…" },
  "panel.rss.retry": { zh: "重试", en: "Retry" },
  "panel.rss.sidebar.label": { zh: "阅读导航", en: "Reader navigation" },

  // ── 内核未就绪 ──
  "panel.rss.kernel.notReady": { zh: "内核暂未就绪", en: "Kernel is not ready" },
  "panel.rss.kernel.notReadyHint": {
    zh: "等待内核启动完成后会自动加载订阅与条目，无需手动刷新。",
    en: "Feeds and items load automatically once the kernel is ready.",
  },
  "panel.rss.kernel.state": { zh: "当前状态：{state}", en: "Current state: {state}" },

  // ── 错误码 UI ──
  "panel.rss.error.code": { zh: "错误码：{code}", en: "Error code: {code}" },
  "panel.rss.error.generic": { zh: "操作失败：{message}", en: "Operation failed: {message}" },
  "panel.rss.error.goModels": { zh: "去模型与服务商", en: "Open Models & Providers" },
  "panel.rss.error.goKnowledge": { zh: "去知识库", en: "Open Knowledge" },
  "panel.rss.error.generic.title": { zh: "阅读操作失败", en: "Reader operation failed" },
  "panel.rss.error.kernel.title": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.rss.error.kernel.hint": {
    zh: "内核连接中断，恢复后会自动重试。",
    en: "The kernel connection was interrupted; it retries once restored.",
  },
  "panel.rss.error.invalidUrl.title": { zh: "订阅地址无效", en: "Invalid feed URL" },
  "panel.rss.error.invalidUrl.hint": {
    zh: "请填写以 http:// 或 https:// 开头的 RSS / Atom 地址。",
    en: "Enter an RSS / Atom URL that starts with http:// or https://.",
  },
  "panel.rss.error.invalid.title": { zh: "请求无效", en: "Invalid request" },
  "panel.rss.error.invalid.hint": {
    zh: "参数未通过内核校验，请检查输入后重试。",
    en: "The kernel rejected the arguments; check the input and try again.",
  },
  "panel.rss.error.notFound.title": { zh: "条目不存在", en: "Item not found" },
  "panel.rss.error.notFound.hint": {
    zh: "该条目可能已被清理或被删除。",
    en: "The item may have been pruned or deleted.",
  },
  "panel.rss.error.alreadyExists.title": { zh: "已存在", en: "Already exists" },
  "panel.rss.error.alreadyExists.hint": {
    zh: "同一条目或订阅源已存在。",
    en: "The same item or feed already exists.",
  },
  "panel.rss.error.parseFailed.title": { zh: "订阅解析失败", en: "Feed parsing failed" },
  "panel.rss.error.parseFailed.hint": {
    zh: "该地址返回的内容不是合法的 RSS / Atom / OPML。",
    en: "The returned document is not valid RSS / Atom / OPML.",
  },
  "panel.rss.error.fetchFailed.title": { zh: "抓取失败", en: "Fetch failed" },
  "panel.rss.error.fetchFailed.hint": {
    zh: "无法访问该地址，请检查网络或订阅源是否可用。",
    en: "The address is unreachable; check the network or the feed.",
  },
  "panel.rss.error.tooLarge.title": { zh: "内容过大", en: "Content too large" },
  "panel.rss.error.tooLarge.hint": {
    zh: "订阅源或文章体积超过上限，已拒绝读取。",
    en: "The feed or article exceeds the size limit and was rejected.",
  },
  "panel.rss.error.llmUnavailable.title": {
    zh: "未配置辅助模型",
    en: "No auxiliary model configured",
  },
  "panel.rss.error.llmUnavailable.hint": {
    zh: "请先在「模型与服务商」中配置可用模型或辅助模型槽，再使用 AI 摘要。",
    en: "Configure a model or auxiliary slot in Models & Providers before using AI summaries.",
  },
  "panel.rss.error.llmFailed.title": { zh: "AI 生成失败", en: "AI generation failed" },
  "panel.rss.error.llmFailed.hint": {
    zh: "辅助模型调用失败，请稍后重试。",
    en: "The auxiliary model call failed; please try again later.",
  },
  "panel.rss.error.translateUnavailable.title": { zh: "翻译不可用", en: "Translation unavailable" },
  "panel.rss.error.translateUnavailable.hint": {
    zh: "请在「模型与服务商」或翻译设置中配置可用的翻译引擎后重试。",
    en: "Configure a translation engine in Models & Providers or translation settings first.",
  },
  "panel.rss.error.kbUnavailable.title": { zh: "知识库不可用", en: "Knowledge base unavailable" },
  "panel.rss.error.kbUnavailable.hint": {
    zh: "无法访问知识库服务，请前往知识库面板检查。",
    en: "The knowledge service is unavailable; check the Knowledge panel.",
  },

  // ── 顶栏动作 ──
  "panel.rss.action.cancel": { zh: "取消", en: "Cancel" },
  "panel.rss.action.dismiss": { zh: "关闭提示", en: "Dismiss" },
  "panel.rss.action.generateDigest": { zh: "生成今日摘要", en: "Generate digest" },
  "panel.rss.action.refreshAll": { zh: "刷新全部", en: "Refresh all" },
  "panel.rss.action.markAllRead": { zh: "全部已读", en: "Mark all read" },
  "panel.rss.action.markRead": { zh: "标为已读", en: "Mark read" },
  "panel.rss.action.markUnread": { zh: "标为未读", en: "Mark unread" },
  "panel.rss.action.star": { zh: "收藏", en: "Star" },
  "panel.rss.action.readLater": { zh: "稍后读", en: "Read later" },
  "panel.rss.action.summarize": { zh: "AI 摘要", en: "AI summary" },
  "panel.rss.action.translate": { zh: "翻译", en: "Translate" },
  "panel.rss.action.translateTo": { zh: "目标语言", en: "Target language" },
  "panel.rss.action.saveNote": { zh: "存笔记", en: "Save to Notes" },
  "panel.rss.action.saveKb": { zh: "存知识库", en: "Save to Knowledge" },
  "panel.rss.action.openOriginal": { zh: "打开原文", en: "Open original" },
  "panel.rss.action.extract": { zh: "提取全文", en: "Extract full text" },
  "panel.rss.action.extracting": { zh: "提取中…", en: "Extracting…" },
  "panel.rss.actions.label": { zh: "文章动作", en: "Article actions" },
  "panel.rss.search.label": { zh: "搜索条目", en: "Search items" },
  "panel.rss.search.placeholder": {
    zh: "搜索已缓存条目的标题、摘要与作者…",
    en: "Search cached items by title, summary or author…",
  },

  // ── 筛选 / 标签 / 订阅源 / 摘要列表 ──
  "panel.rss.filter.label": { zh: "筛选", en: "Filters" },
  "panel.rss.filter.all": { zh: "全部", en: "All" },
  "panel.rss.filter.unread": { zh: "未读", en: "Unread" },
  "panel.rss.filter.starred": { zh: "收藏", en: "Starred" },
  "panel.rss.filter.readLater": { zh: "稍后读", en: "Read later" },
  "panel.rss.labels.label": { zh: "标签", en: "Labels" },
  "panel.rss.labels.placeholder": { zh: "添加标签", en: "Add label" },
  "panel.rss.labels.add": { zh: "添加", en: "Add" },
  "panel.rss.labels.remove": { zh: "移除标签 {label}", en: "Remove label {label}" },
  "panel.rss.feeds.label": { zh: "订阅源", en: "Feeds" },
  "panel.rss.feeds.empty": {
    zh: "还没有订阅源，粘贴 RSS / Atom 链接或导入 OPML 开始阅读。",
    en: "No feeds yet. Paste an RSS / Atom URL or import OPML to start reading.",
  },
  "panel.rss.feed.add": { zh: "添加", en: "Add" },
  "panel.rss.feed.urlLabel": { zh: "订阅源地址", en: "Feed URL" },
  "panel.rss.feed.urlPlaceholder": { zh: "粘贴 RSS / Atom 链接…", en: "Paste RSS / Atom URL…" },
  "panel.rss.feed.refreshOne": { zh: "刷新「{title}」", en: "Refresh “{title}”" },
  "panel.rss.feed.remove": { zh: "删除", en: "Remove" },
  "panel.rss.feed.removeAria": { zh: "删除订阅源「{title}」", en: "Remove feed “{title}”" },
  "panel.rss.feed.confirmRemove": {
    zh: "确认删除订阅源「{title}」？其已抓取的条目也会一并移除。",
    en: "Remove feed “{title}”? Its fetched items are removed too.",
  },
  "panel.rss.feed.lastError": { zh: "上次抓取失败：{error}", en: "Last fetch failed: {error}" },
  "panel.rss.opml.import": { zh: "导入 OPML", en: "Import OPML" },
  "panel.rss.opml.export": { zh: "导出 OPML", en: "Export OPML" },
  "panel.rss.digests.label": { zh: "今日摘要", en: "Digests" },
  "panel.rss.digests.empty": { zh: "还没有生成过摘要", en: "No digests yet" },
  "panel.rss.digests.meta": { zh: "{count} 条 · {mode}", en: "{count} items · {mode}" },
  "panel.rss.digests.aiBadge": { zh: "AI 生成", en: "AI" },
  "panel.rss.digests.deterministic": { zh: "确定性汇总", en: "deterministic" },
  "panel.rss.digests.delete": { zh: "删除摘要", en: "Delete digest" },
  "panel.rss.digest.useAi": { zh: "AI 生成摘要", en: "AI digest" },
  "panel.rss.digest.loading": { zh: "正在打开摘要…", en: "Opening digest…" },
  "panel.rss.digest.aiUsed": { zh: "由辅助模型生成", en: "Generated by auxiliary model" },
  "panel.rss.digest.deterministic": {
    zh: "确定性汇总（未使用模型）",
    en: "Deterministic summary (no model)",
  },

  // ── 条目列表 ──
  "panel.rss.items.label": { zh: "条目列表", en: "Items" },
  "panel.rss.items.count": {
    zh: "共 {total} 条 · 未读 {unread}",
    en: "{total} items · {unread} unread",
  },
  "panel.rss.items.empty.title": { zh: "没有条目", en: "No items" },
  "panel.rss.items.empty.desc": {
    zh: "试试切换筛选、添加订阅源，或点击「刷新全部」抓取新内容。",
    en: "Try another filter, add a feed, or click “Refresh all” to fetch new content.",
  },
  "panel.rss.items.untitled": { zh: "（无标题）", en: "(untitled)" },
  "panel.rss.items.unreadDot": { zh: "未读", en: "Unread" },
  "panel.rss.items.starredBadge": { zh: "已收藏", en: "Starred" },
  "panel.rss.items.readLaterBadge": { zh: "稍后读", en: "Read later" },

  // ── 阅读视图 ──
  "panel.rss.reading.label": { zh: "阅读视图", en: "Reading view" },
  "panel.rss.reading.loading": { zh: "正在读取条目…", en: "Opening item…" },
  "panel.rss.reading.empty.title": { zh: "选择一篇文章开始阅读", en: "Select an article to read" },
  "panel.rss.reading.empty.desc": {
    zh: "从中间列表点选条目，正文会显示在这里。",
    en: "Pick an item from the list and its content will appear here.",
  },

  // ── AI 摘要 / 翻译 ──
  "panel.rss.ai.summarizing": { zh: "正在生成摘要…", en: "Summarizing…" },
  "panel.rss.ai.translating": { zh: "正在翻译…", en: "Translating…" },
  "panel.rss.ai.summaryTitle": { zh: "AI 摘要", en: "AI summary" },
  "panel.rss.ai.translationTitle": { zh: "译文（{lang}）", en: "Translation ({lang})" },
  "panel.rss.lang.zh": { zh: "中文", en: "Chinese" },
  "panel.rss.lang.en": { zh: "English", en: "English" },

  // ── 知识库 ──
  "panel.rss.kb.loading": { zh: "正在加载知识库…", en: "Loading knowledge bases…" },
  "panel.rss.kb.selectLabel": { zh: "保存到知识库", en: "Save to base" },
  "panel.rss.kb.emptyHint": {
    zh: "还没有知识库：点击「存知识库」会新建一个「RSS 收藏」知识库并写入当前文章。",
    en: "No knowledge bases yet: “Save to Knowledge” creates a new “RSS Clippings” base and indexes this article.",
  },
  "panel.rss.kb.defaultName": { zh: "RSS 收藏", en: "RSS Clippings" },
  "panel.rss.kb.saving": { zh: "保存中…", en: "Saving…" },

  // ── 提示（notice）──
  "panel.rss.notice.errorWithCode": {
    zh: "操作失败（{code}）：{message}",
    en: "Failed ({code}): {message}",
  },
  "panel.rss.notice.errorWithMessage": { zh: "操作失败：{message}", en: "Failed: {message}" },
  "panel.rss.notice.feedAdded": {
    zh: "已添加订阅「{title}」，新抓取 {added} 条",
    en: "Added feed “{title}” with {added} new item(s)",
  },
  "panel.rss.notice.feedExisted": {
    zh: "订阅「{title}」已存在",
    en: "Feed “{title}” already exists",
  },
  "panel.rss.notice.feedAddedFetchFailed": {
    zh: "已添加订阅「{title}」，但首次抓取失败：{error}",
    en: "Added feed “{title}”, but the first fetch failed: {error}",
  },
  "panel.rss.notice.feedRemoved": {
    zh: "已删除订阅「{title}」（移除 {items} 条条目）",
    en: "Removed feed “{title}” ({items} item(s) removed)",
  },
  "panel.rss.notice.refreshed": {
    zh: "刷新完成：成功 {ok}，失败 {fail}，新增 {added} 条",
    en: "Refreshed: {ok} ok, {fail} failed, {added} new item(s)",
  },
  "panel.rss.notice.markedAllRead": {
    zh: "已把 {updated} 条标为已读",
    en: "Marked {updated} item(s) read",
  },
  "panel.rss.notice.opmlCancelled": { zh: "未选择 OPML 文件", en: "No OPML file selected" },
  "panel.rss.notice.opmlImported": {
    zh: "OPML 导入完成：解析 {parsed}，新增 {added}，跳过 {skipped}，无效 {invalid}",
    en: "OPML imported: {parsed} parsed, {added} added, {skipped} skipped, {invalid} invalid",
  },
  "panel.rss.notice.opmlExported": {
    zh: "已导出 {count} 个订阅到 {path}（并复制到剪贴板）",
    en: "Exported {count} feed(s) to {path} (also copied to clipboard)",
  },
  "panel.rss.notice.opmlExportedClipboard": {
    zh: "已导出 {count} 个订阅并复制到剪贴板（写入文件失败）",
    en: "Exported {count} feed(s) and copied to clipboard (writing the file failed)",
  },
  "panel.rss.notice.digestAi": {
    zh: "今日摘要已由辅助模型生成",
    en: "Digest generated by the auxiliary model",
  },
  "panel.rss.notice.digestDone": { zh: "今日摘要已生成", en: "Digest generated" },
  "panel.rss.notice.digestFallback": {
    zh: "AI 摘要不可用，已回退为确定性汇总：{reason}",
    en: "AI digest unavailable; fell back to deterministic summary: {reason}",
  },
  "panel.rss.notice.digestDeleted": { zh: "已删除摘要", en: "Digest deleted" },
  "panel.rss.notice.extracted": { zh: "已提取全文", en: "Full text extracted" },
  "panel.rss.notice.extractFailed": {
    zh: "提取全文失败：{error}",
    en: "Full-text extraction failed: {error}",
  },
  "panel.rss.notice.savedNote": {
    zh: "已保存为笔记「{title}」（{id}）",
    en: "Saved as note “{title}” ({id})",
  },
  "panel.rss.notice.savedKb": {
    zh: "已存入知识库「{name}」（{chunks} 个分块）",
    en: "Saved to knowledge base “{name}” ({chunks} chunks)",
  },
  "panel.rss.notice.kbNoBase": { zh: "没有可用的知识库", en: "No knowledge base available" },
  "panel.rss.notice.invalidUrl": {
    zh: "原文地址无效（仅支持 http/https）",
    en: "Invalid article URL (http/https only)",
  },
};
