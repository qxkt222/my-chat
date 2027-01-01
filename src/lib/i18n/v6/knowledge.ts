// lib/i18n/v6/knowledge.ts — 0.6.0 knowledge 面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 key 不删）。
// 范围：src/panels/knowledge/**（知识库管理 / 文档导入与索引 / 检索调试台 / 会话挂载 conv_kb）。
// 前缀 panel.knowledge.* 与旧分片（kb.*）无冲突；键只增不删；zh-CN 默认、en 兜底。

export const knowledgeV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板头 / 通用 ──
  "panel.knowledge.title": { zh: "知识库", en: "Knowledge Base" },
  "panel.knowledge.subtitle": {
    zh: "知识库管理、文档索引、检索调试与会话挂载",
    en: "Knowledge bases, document indexing, retrieval debugging and session mounts",
  },
  "panel.knowledge.tabsLabel": { zh: "知识库分区", en: "Knowledge sections" },
  "panel.knowledge.tab.bases": { zh: "知识库", en: "Bases" },
  "panel.knowledge.tab.search": { zh: "检索调试", en: "Retrieval" },
  "panel.knowledge.tab.mount": { zh: "会话挂载", en: "Session mounts" },
  "panel.knowledge.loading": { zh: "正在加载…", en: "Loading…" },
  "panel.knowledge.retry": { zh: "重试", en: "Retry" },
  "panel.knowledge.refresh": { zh: "刷新", en: "Refresh" },
  "panel.knowledge.cancel": { zh: "取消", en: "Cancel" },
  "panel.knowledge.delete": { zh: "删除", en: "Delete" },
  "panel.knowledge.edit": { zh: "编辑", en: "Edit" },
  "panel.knowledge.actionFailed": { zh: "操作失败：{message}", en: "Action failed: {message}" },
  "panel.knowledge.loadFailed": { zh: "加载失败", en: "Failed to load" },
  "panel.knowledge.statusLabel": { zh: "知识库状态", en: "Knowledge status" },

  // ── 全局统计 ──
  "panel.knowledge.stats.bases": { zh: "知识库", en: "Bases" },
  "panel.knowledge.stats.documents": { zh: "文档", en: "Documents" },
  "panel.knowledge.stats.chunks": { zh: "分块", en: "Chunks" },
  "panel.knowledge.stats.embedded": { zh: "已嵌入", en: "Embedded" },
  "panel.knowledge.stats.providers": { zh: "向量来源", en: "Vector providers" },
  "panel.knowledge.stats.none": { zh: "无", en: "none" },

  // ── 降级 / 类型化错误 ──
  "panel.knowledge.degrade.kernel.title": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.knowledge.degrade.kernel.desc": {
    zh: "内核正在启动或已断开，稍后重试。",
    en: "The kernel is starting or disconnected. Try again shortly.",
  },
  "panel.knowledge.degrade.credential.title": {
    zh: "嵌入模型凭据未配置",
    en: "Embedding credential missing",
  },
  "panel.knowledge.degrade.credential.desc": {
    zh: "当前嵌入服务需要凭据但尚未配置。请到「模型与服务商」配置凭据，或改用本地关键词嵌入（keyword）。",
    en: "The embedding service needs a credential that is not configured. Configure it in Models & Providers, or switch to local keyword embeddings.",
  },
  "panel.knowledge.degrade.credential.action": {
    zh: "去模型与服务商配置",
    en: "Open Models & Providers",
  },
  "panel.knowledge.degrade.schemaTooNew.title": {
    zh: "数据由更新版本写入",
    en: "Data written by a newer version",
  },
  "panel.knowledge.degrade.schemaTooNew.desc": {
    zh: "只读模式：请升级应用后再修改知识库。",
    en: "Read-only: upgrade the app before modifying knowledge bases.",
  },

  // ── 知识库列表 ──
  "panel.knowledge.bases.title": { zh: "知识库列表", en: "Knowledge bases" },
  "panel.knowledge.bases.count": { zh: "{n} 个知识库", en: "{n} bases" },
  "panel.knowledge.bases.new": { zh: "新建知识库", en: "New base" },
  "panel.knowledge.bases.empty.title": { zh: "还没有知识库", en: "No knowledge bases yet" },
  "panel.knowledge.bases.empty.desc": {
    zh: "新建一个知识库后即可导入文档并建立索引。",
    en: "Create a base to import documents and build an index.",
  },
  "panel.knowledge.bases.selectHint": {
    zh: "从左侧选择一个知识库查看文档。",
    en: "Select a base on the left to view its documents.",
  },
  "panel.knowledge.bases.name": { zh: "名称", en: "Name" },
  "panel.knowledge.bases.description": { zh: "描述", en: "Description" },
  "panel.knowledge.bases.namePlaceholder": { zh: "例如：产品手册", en: "e.g. Product handbook" },
  "panel.knowledge.bases.descriptionPlaceholder": { zh: "可选说明", en: "Optional description" },
  "panel.knowledge.bases.nameRequired": { zh: "请填写知识库名称", en: "Name is required" },
  "panel.knowledge.bases.create": { zh: "创建", en: "Create" },
  "panel.knowledge.bases.saveEdit": { zh: "保存修改", en: "Save changes" },
  "panel.knowledge.bases.deleteConfirm": { zh: "确认删除", en: "Confirm delete" },
  "panel.knowledge.bases.created": { zh: "已创建知识库「{name}」", en: "Created base “{name}”" },
  "panel.knowledge.bases.updated": { zh: "已更新知识库「{name}」", en: "Updated base “{name}”" },
  "panel.knowledge.bases.deleted": {
    zh: "已删除知识库「{name}」（文档 {docs}，分块 {chunks}）",
    en: "Deleted base “{name}” (documents {docs}, chunks {chunks})",
  },
  "panel.knowledge.bases.createdAt": { zh: "创建于 {time}", en: "Created {time}" },
  "panel.knowledge.bases.verified": { zh: "已验证来源", en: "Verified source" },

  // ── 文档列表 / 分块 ──
  "panel.knowledge.docs.count": { zh: "{n} 篇文档", en: "{n} documents" },
  "panel.knowledge.docs.empty.title": { zh: "该知识库还没有文档", en: "No documents in this base" },
  "panel.knowledge.docs.empty.desc": {
    zh: "导入 .md / .txt 文本文件，或粘贴文本建立索引。",
    en: "Import .md / .txt text files or paste text to index.",
  },
  "panel.knowledge.docs.col.chunks": { zh: "分块", en: "Chunks" },
  "panel.knowledge.docs.col.chars": { zh: "字符", en: "Chars" },
  "panel.knowledge.docs.unnamed": { zh: "未命名文档", en: "Untitled document" },
  "panel.knowledge.docs.deleteConfirm": { zh: "确认删除", en: "Confirm delete" },
  "panel.knowledge.docs.deleted": {
    zh: "已删除文档「{name}」（分块 {chunks}）",
    en: "Deleted document “{name}” (chunks {chunks})",
  },
  "panel.knowledge.docs.reindex": { zh: "重建索引", en: "Reindex" },
  "panel.knowledge.docs.reindexing": { zh: "重建索引中…", en: "Reindexing…" },
  "panel.knowledge.docs.reindexed": {
    zh: "已重建「{name}」：{chunks} 块",
    en: "Reindexed “{name}”: {chunks} chunks",
  },
  "panel.knowledge.docs.reindexNoContent": {
    zh: "读取不到文档原文，未执行重建",
    en: "Document content is unavailable; reindex skipped",
  },
  "panel.knowledge.docs.chunksDetail": { zh: "查看分块", en: "View chunks" },
  "panel.knowledge.docs.chunksTitle": { zh: "分块预览（{name}）", en: "Chunks ({name})" },
  "panel.knowledge.docs.chunksEmpty": { zh: "该文档没有分块", en: "This document has no chunks" },
  "panel.knowledge.docs.chunksLoading": { zh: "正在加载分块…", en: "Loading chunks…" },
  "panel.knowledge.docs.chunkMeta": {
    zh: "块 #{index} · {chars} 字符 · {provider}",
    en: "Chunk #{index} · {chars} chars · {provider}",
  },
  "panel.knowledge.docs.embedded": { zh: "已嵌入", en: "Embedded" },
  "panel.knowledge.docs.notEmbedded": { zh: "未嵌入", en: "Not embedded" },
  "panel.knowledge.docs.source.disk": { zh: "磁盘", en: "Disk" },
  "panel.knowledge.docs.source.sled": { zh: "旧库迁移", en: "Legacy migrated" },
  "panel.knowledge.docs.source.both": { zh: "磁盘+迁移", en: "Disk + migrated" },

  // ── 导入 ──
  "panel.knowledge.import.title": { zh: "导入文档", en: "Import document" },
  "panel.knowledge.import.pick": { zh: "选择文件…", en: "Choose file…" },
  "panel.knowledge.import.pickHint": {
    zh: "支持文本文件（.md / .txt / .json / .csv / .log 等）直读；PDF / DOCX 经宿主提取；图片经本地 OCR。",
    en: "Plain-text files (.md / .txt / .json / .csv / .log …) are read directly; PDF / DOCX use host extraction; images use local OCR.",
  },
  "panel.knowledge.import.formatsHint": {
    zh: "PDF / DOCX 由宿主 extract_document_text 提取，图片（png / jpg / jpeg / webp / bmp / tif）由 ocr_image 本地 OCR（需 tesseract 组件）；文件须经「选择文件」对话框授权读取。",
    en: "PDF / DOCX are extracted by host extract_document_text; images (png / jpg / jpeg / webp / bmp / tif) use ocr_image local OCR (needs the tesseract component). Files must be authorised via the Choose file dialog.",
  },
  "panel.knowledge.import.filterName": {
    zh: "文档（文本 / PDF / DOCX / 图片）",
    en: "Documents (text / PDF / DOCX / images)",
  },
  "panel.knowledge.import.extractFailed": {
    zh: "文档提取失败：{message}",
    en: "Document extraction failed: {message}",
  },
  "panel.knowledge.import.ocrFailed": {
    zh: "图片 OCR 失败：{message}",
    en: "Image OCR failed: {message}",
  },
  "panel.knowledge.import.unsupportedByHost": {
    zh: "宿主不支持提取该格式：{message}。请转换为 .md / .txt，或使用「粘贴文本导入」。",
    en: "The host cannot extract this format: {message}. Convert to .md / .txt or use Paste text.",
  },
  "panel.knowledge.import.denied": {
    zh: "无权读取该文件：{message}。请通过「选择文件」对话框重新选择。",
    en: "Not allowed to read this file: {message}. Pick it again via the Choose file dialog.",
  },
  "panel.knowledge.import.noText": {
    zh: "未提取到文本内容（扫描件或图片可能无法识别）",
    en: "No text was extracted (scans or images may be unreadable)",
  },
  "panel.knowledge.import.paste": { zh: "粘贴文本导入", en: "Paste text" },
  "panel.knowledge.import.filename": { zh: "文件名", en: "File name" },
  "panel.knowledge.import.filenamePlaceholder": { zh: "例如 notes.md", en: "e.g. notes.md" },
  "panel.knowledge.import.content": { zh: "文本内容", en: "Content" },
  "panel.knowledge.import.contentPlaceholder": {
    zh: "粘贴要索引的文本…",
    en: "Paste text to index…",
  },
  "panel.knowledge.import.filenameRequired": { zh: "请填写文件名", en: "File name is required" },
  "panel.knowledge.import.contentRequired": { zh: "请填写文本内容", en: "Content is required" },
  "panel.knowledge.import.chunkSize": { zh: "分块大小", en: "Chunk size" },
  "panel.knowledge.import.overlap": { zh: "重叠", en: "Overlap" },
  "panel.knowledge.import.provider": { zh: "嵌入方式", en: "Embedding provider" },
  "panel.knowledge.import.providerKeyword": {
    zh: "关键词哈希（本地）",
    en: "Keyword hash (local)",
  },
  "panel.knowledge.import.providerOpenai": { zh: "OpenAI 兼容", en: "OpenAI-compatible" },
  "panel.knowledge.import.embedBaseUrl": { zh: "嵌入 API Base URL", en: "Embedding API base URL" },
  "panel.knowledge.import.embedModel": { zh: "嵌入模型", en: "Embedding model" },
  "panel.knowledge.import.embedCredentialRef": {
    zh: "凭据引用名（可选）",
    en: "Credential ref (optional)",
  },
  "panel.knowledge.import.index": { zh: "建立索引", en: "Index" },
  "panel.knowledge.import.indexing": { zh: "索引中…", en: "Indexing…" },
  "panel.knowledge.import.imported": {
    zh: "已导入「{name}」：{chunks} 块（{provider}，{dim} 维）",
    en: "Imported “{name}”: {chunks} chunks ({provider}, {dim} dims)",
  },
  "panel.knowledge.import.pickFailed": {
    zh: "读取文件失败：{message}",
    en: "Failed to read file: {message}",
  },
  "panel.knowledge.import.unsupported": {
    zh: "不支持的文件类型 {ext}：仅支持 {list}（PDF / DOCX 需要宿主提取能力）",
    en: "Unsupported file type {ext}: only {list} supported (PDF / DOCX need host extraction)",
  },
  "panel.knowledge.import.noBase": {
    zh: "请先选择或新建一个知识库",
    en: "Select or create a base first",
  },
  "panel.knowledge.import.invalidOptions": {
    zh: "分块参数无效（分块大小 ≥ 1，重叠 ≥ 0 且小于分块大小）",
    en: "Invalid chunk options (chunk size ≥ 1, overlap ≥ 0 and less than chunk size)",
  },
  "panel.knowledge.import.hostUnavailable": {
    zh: "宿主文件对话框不可用：{message}",
    en: "Host file dialog unavailable: {message}",
  },
  "panel.knowledge.reembed.button": { zh: "重算 keyword 向量", en: "Recompute keyword vectors" },
  "panel.knowledge.reembed.done": {
    zh: "keyword 向量已重算：更新 {updated}，跳过 {skipped}",
    en: "Keyword vectors: updated {updated}, skipped {skipped}",
  },

  // ── 检索调试台 ──
  "panel.knowledge.search.title": { zh: "检索调试台", en: "Retrieval debugger" },
  "panel.knowledge.search.subtitle": {
    zh: "查询 → 命中分块、分数与打分类型；可预览注入上下文（≤8192 字节）。",
    en: "Query → hit chunks, scores and score kind; preview the injected context (≤8192 bytes).",
  },
  "panel.knowledge.search.query": { zh: "查询", en: "Query" },
  "panel.knowledge.search.queryPlaceholder": {
    zh: "输入问题，例如：如何重置密码？",
    en: "Ask a question, e.g. how to reset a password",
  },
  "panel.knowledge.search.queryRequired": { zh: "请输入查询内容", en: "Enter a query" },
  "panel.knowledge.search.mode": { zh: "检索模式", en: "Mode" },
  "panel.knowledge.search.mode.hybrid": {
    zh: "混合（BM25 + 向量 RRF）",
    en: "Hybrid (BM25 + vector RRF)",
  },
  "panel.knowledge.search.mode.keyword": { zh: "关键词（BM25）", en: "Keyword (BM25)" },
  "panel.knowledge.search.mode.vector": { zh: "向量（余弦）", en: "Vector (cosine)" },
  "panel.knowledge.search.topK": { zh: "Top K", en: "Top K" },
  "panel.knowledge.search.kbFilter": { zh: "知识库范围", en: "Bases" },
  "panel.knowledge.search.kbAll": { zh: "未勾选 = 全部知识库", en: "None checked = all bases" },
  "panel.knowledge.search.provider": { zh: "查询嵌入", en: "Query embedding" },
  "panel.knowledge.search.run": { zh: "检索", en: "Search" },
  "panel.knowledge.search.running": { zh: "检索中…", en: "Searching…" },
  "panel.knowledge.search.results": { zh: "命中 {n} 条", en: "{n} hits" },
  "panel.knowledge.search.noHit": { zh: "未命中任何分块", en: "No chunk matched" },
  "panel.knowledge.search.score": { zh: "分数", en: "Score" },
  "panel.knowledge.search.scoreKind.bm25": { zh: "BM25", en: "BM25" },
  "panel.knowledge.search.scoreKind.cosine": { zh: "余弦", en: "Cosine" },
  "panel.knowledge.search.scoreKind.rrf": { zh: "RRF", en: "RRF" },
  "panel.knowledge.search.note": {
    zh: "内核仅返回归一化分数（0..1）与打分类型（bm25 / cosine / rrf）；BM25 与向量的中间量不随 wire 返回。",
    en: "The kernel returns normalised scores (0..1) and a score kind (bm25 / cosine / rrf); raw BM25/vector intermediates are not on the wire.",
  },
  "panel.knowledge.search.context": { zh: "预览注入上下文", en: "Preview injection context" },
  "panel.knowledge.search.contextRunning": { zh: "生成上下文中…", en: "Building context…" },
  "panel.knowledge.search.contextTitle": {
    zh: "注入上下文（{bytes} 字节，{sources} 条来源）",
    en: "Injection context ({bytes} bytes, {sources} sources)",
  },
  "panel.knowledge.search.contextTruncated": {
    zh: "已截断至 8192 字节上限",
    en: "Truncated at the 8192-byte limit",
  },
  "panel.knowledge.search.contextEmpty": { zh: "没有可注入的内容", en: "Nothing to inject" },
  "panel.knowledge.search.invalidOptions": {
    zh: "Top K 需为 1..50 的整数",
    en: "Top K must be an integer 1..50",
  },

  // ── 会话挂载（conv_kb）──
  "panel.knowledge.mount.title": { zh: "会话知识库挂载", en: "Session knowledge mounts" },
  "panel.knowledge.mount.subtitle": {
    zh: "为会话挂载知识库（conv_kb）：会话每回合自动检索并注入上下文（≤8192 字节）。",
    en: "Mount bases on a session (conv_kb): each turn retrieves and injects context automatically (≤8192 bytes).",
  },
  "panel.knowledge.mount.conversations": { zh: "会话", en: "Conversations" },
  "panel.knowledge.mount.noConversations": { zh: "暂无会话", en: "No conversations" },
  "panel.knowledge.mount.selectConversation": {
    zh: "选择一个会话查看其挂载的知识库。",
    en: "Select a conversation to view its mounted bases.",
  },
  "panel.knowledge.mount.mounted": { zh: "已挂载 {n} 个", en: "{n} mounted" },
  "panel.knowledge.mount.save": { zh: "保存挂载", en: "Save mounts" },
  "panel.knowledge.mount.saving": { zh: "保存中…", en: "Saving…" },
  "panel.knowledge.mount.saved": {
    zh: "已保存：挂载 {n} 个知识库",
    en: "Saved: {n} bases mounted",
  },
  "panel.knowledge.mount.emptyBases": { zh: "还没有可挂载的知识库", en: "No bases to mount yet" },
  "panel.knowledge.mount.loadConversationsFailed": {
    zh: "会话列表加载失败",
    en: "Failed to load conversations",
  },
  "panel.knowledge.mount.loadMountFailed": { zh: "挂载信息加载失败", en: "Failed to load mounts" },
  "panel.knowledge.mount.unnamedConversation": { zh: "未命名会话", en: "Untitled conversation" },
  "panel.knowledge.mount.basesLabel": { zh: "可挂载的知识库", en: "Bases to mount" },
};
