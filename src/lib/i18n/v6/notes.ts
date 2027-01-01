// lib/i18n/v6/notes.ts — 0.6.0 笔记面板（notes）文案分片（FC-15；key 前缀 panel.notes.*，只增不删）。
// 归属：W9-A。zh-CN 默认、en 兜底；与旧分片 key 不重叠。
// 接线：`src/lib/i18n/index.ts` 由 W9 收尾 owner 统一登记（`notesV6Messages`）；面板内 `i18n.ts` 在未注册时自带回退查询。

export const notesV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 通用 ──
  "panel.notes.title": { zh: "笔记", en: "Notes" },
  "panel.notes.subtitle": {
    zh: "本地 Markdown 笔记、双向链接与 AI 写作",
    en: "Local Markdown notes, wiki-links and AI writing",
  },
  "panel.notes.loading": { zh: "正在加载笔记…", en: "Loading notes…" },
  "panel.notes.retry": { zh: "重试", en: "Retry" },
  "panel.notes.untitled": { zh: "未命名笔记", en: "Untitled note" },
  "panel.notes.sidebar.label": { zh: "笔记导航", en: "Notes navigation" },
  "panel.notes.sidebar.hint": {
    zh: "「置顶 / 收藏」为客户端筛选；切换筛选不会改变当前打开的笔记。",
    en: "Pinned/Favorite are client-side filters; switching filters keeps the open note.",
  },

  // ── 内核未就绪 ──
  "panel.notes.kernel.notReady": { zh: "内核暂未就绪", en: "Kernel is not ready" },
  "panel.notes.kernel.notReadyHint": {
    zh: "等待内核启动完成后会自动加载笔记数据，无需手动刷新。",
    en: "Notes will load automatically once the kernel is ready.",
  },
  "panel.notes.kernel.state": { zh: "当前状态：{state}", en: "Current state: {state}" },

  // ── 错误码 UI ──
  "panel.notes.error.code": { zh: "错误码：{code}", en: "Error code: {code}" },
  "panel.notes.error.generic": { zh: "操作失败：{message}", en: "Operation failed: {message}" },
  "panel.notes.error.goModels": { zh: "去模型与服务商", en: "Open Models & Providers" },
  "panel.notes.error.generic.title": { zh: "笔记操作失败", en: "Notes operation failed" },
  "panel.notes.error.saveTitle": { zh: "保存失败", en: "Save failed" },
  "panel.notes.error.kernel.title": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.notes.error.kernel.hint": {
    zh: "内核连接中断，恢复后会自动重试。",
    en: "The kernel connection was interrupted; it will retry once restored.",
  },
  "panel.notes.error.llmUnavailable.title": {
    zh: "未配置辅助模型",
    en: "No auxiliary model configured",
  },
  "panel.notes.error.llmUnavailable.hint": {
    zh: "请先在「模型与服务商」中配置可用模型或辅助模型槽，再使用 AI 动作。",
    en: "Configure a model or auxiliary slot in Models & Providers before using AI actions.",
  },
  "panel.notes.error.llmFailed.title": { zh: "AI 生成失败", en: "AI generation failed" },
  "panel.notes.error.llmFailed.hint": {
    zh: "辅助模型调用失败，请稍后重试。",
    en: "The auxiliary model call failed; please try again later.",
  },
  "panel.notes.error.notFound.title": { zh: "笔记不存在", en: "Note not found" },
  "panel.notes.error.notFound.hint": {
    zh: "该笔记可能已被删除，或链接指向了不存在的条目。",
    en: "The note may have been deleted, or the link points to a missing item.",
  },
  "panel.notes.error.invalid.title": { zh: "请求无效", en: "Invalid request" },
  "panel.notes.error.invalid.hint": {
    zh: "参数未通过内核校验，请检查输入后重试。",
    en: "The kernel rejected the arguments; check the input and try again.",
  },

  // ── 顶栏动作 ──
  "panel.notes.action.new": { zh: "新建笔记", en: "New note" },
  "panel.notes.action.daily": { zh: "每日笔记", en: "Daily note" },
  "panel.notes.action.import": { zh: "导入 .md", en: "Import .md" },
  "panel.notes.action.export": { zh: "导出 .md", en: "Export .md" },
  "panel.notes.action.refresh": { zh: "刷新", en: "Refresh" },
  "panel.notes.action.save": { zh: "保存", en: "Save" },
  "panel.notes.action.saving": { zh: "保存中…", en: "Saving…" },
  "panel.notes.action.delete": { zh: "删除笔记", en: "Delete note" },
  "panel.notes.action.deleteConfirm": { zh: "确定删除这篇笔记？", en: "Delete this note?" },
  "panel.notes.action.confirmDelete": { zh: "确认删除", en: "Delete" },
  "panel.notes.action.cancel": { zh: "取消", en: "Cancel" },
  "panel.notes.action.dismiss": { zh: "关闭提示", en: "Dismiss" },

  // ── 搜索 ──
  "panel.notes.search.label": { zh: "搜索笔记", en: "Search notes" },
  "panel.notes.search.placeholder": {
    zh: "全文搜索标题、正文、标签…",
    en: "Full-text search title, body, tags…",
  },
  "panel.notes.search.heading": { zh: "搜索结果", en: "Search results" },
  "panel.notes.search.resultsLabel": { zh: "笔记搜索结果", en: "Note search results" },
  "panel.notes.search.loading": { zh: "正在搜索…", en: "Searching…" },
  "panel.notes.search.meta": {
    zh: "找到 {total} 条 · {tookMs} ms",
    en: "{total} results · {tookMs} ms",
  },
  "panel.notes.search.empty": { zh: "没有匹配的笔记", en: "No matching notes" },
  "panel.notes.search.emptyDesc": {
    zh: "换个关键词试试，标题、正文与标签都会参与检索。",
    en: "Try another keyword; title, body and tags are all indexed.",
  },
  "panel.notes.search.clear": { zh: "清除搜索", en: "Clear search" },

  // ── 侧栏：文件夹 / 标签 / 筛选 / 列表 ──
  "panel.notes.folders.label": { zh: "文件夹", en: "Folders" },
  "panel.notes.folders.all": { zh: "全部笔记", en: "All notes" },
  "panel.notes.folders.new": { zh: "+ 文件夹", en: "+ Folder" },
  "panel.notes.folders.namePlaceholder": { zh: "文件夹名称", en: "Folder name" },
  "panel.notes.folders.create": { zh: "创建", en: "Create" },
  "panel.notes.folders.delete": { zh: "删除", en: "Delete" },
  "panel.notes.folders.deleteAria": { zh: "删除文件夹「{name}」", en: "Delete folder “{name}”" },
  "panel.notes.folders.confirmDelete": {
    zh: "确认删除文件夹「{name}」？其中的笔记会移到根目录。",
    en: "Delete folder “{name}”? Notes inside move to the root.",
  },
  "panel.notes.folders.empty": { zh: "还没有文件夹", en: "No folders yet" },
  "panel.notes.tags.label": { zh: "标签", en: "Tags" },
  "panel.notes.tags.empty": { zh: "暂无标签", en: "No tags yet" },
  "panel.notes.filter.pinned": { zh: "置顶", en: "Pinned" },
  "panel.notes.filter.favorite": { zh: "收藏", en: "Favorites" },
  "panel.notes.list.heading": { zh: "笔记", en: "Notes" },
  "panel.notes.list.label": { zh: "笔记列表", en: "Notes list" },
  "panel.notes.list.empty.title": { zh: "还没有笔记", en: "No notes yet" },
  "panel.notes.list.empty.desc": {
    zh: "写下第一条笔记，或用「导入 .md」批量导入。",
    en: "Write your first note, or batch import with “Import .md”.",
  },
  "panel.notes.list.empty.cta": { zh: "写第一条笔记", en: "Write your first note" },
  "panel.notes.list.emptyFiltered": { zh: "当前筛选下没有笔记", en: "No notes match this filter" },
  "panel.notes.row.pin": { zh: "置顶笔记", en: "Pin note" },
  "panel.notes.row.unpin": { zh: "取消置顶", en: "Unpin note" },
  "panel.notes.row.pinShort": { zh: "置顶", en: "Pin" },
  "panel.notes.row.unpinShort": { zh: "已置顶", en: "Pinned" },
  "panel.notes.row.favorite": { zh: "收藏笔记", en: "Favorite note" },
  "panel.notes.row.unfavorite": { zh: "取消收藏", en: "Unfavorite note" },
  "panel.notes.row.pinned": { zh: "置顶", en: "Pinned" },

  // ── 编辑器 ──
  "panel.notes.editor.paneLabel": { zh: "笔记编辑器", en: "Note editor" },
  "panel.notes.editor.empty.title": {
    zh: "选择一篇笔记开始编辑",
    en: "Select a note to start editing",
  },
  "panel.notes.editor.empty.desc": {
    zh: "或者点击下方「新建笔记」。",
    en: "Or create a new note below.",
  },
  "panel.notes.editor.loading": { zh: "正在打开笔记…", en: "Opening note…" },
  "panel.notes.editor.titleLabel": { zh: "标题", en: "Title" },
  "panel.notes.editor.titlePlaceholder": { zh: "笔记标题", en: "Note title" },
  "panel.notes.editor.contentLabel": { zh: "Markdown 编辑区", en: "Markdown editor" },
  "panel.notes.editor.placeholder": {
    zh: "开始用 Markdown 写作…（输入 [[标题]] 创建双链）",
    en: "Start writing in Markdown… (type [[Title]] to create a wiki-link)",
  },
  "panel.notes.editor.previewEmpty": {
    zh: "没有可预览的内容。",
    en: "Nothing to preview yet.",
  },
  "panel.notes.editor.modeLabel": { zh: "视图模式", en: "View mode" },
  "panel.notes.editor.mode.edit": { zh: "编辑", en: "Edit" },
  "panel.notes.editor.mode.split": { zh: "分屏", en: "Split" },
  "panel.notes.editor.mode.preview": { zh: "预览", en: "Preview" },
  "panel.notes.toolbar.label": { zh: "格式工具栏", en: "Format toolbar" },
  "panel.notes.toolbar.bold": { zh: "加粗", en: "Bold" },
  "panel.notes.toolbar.heading": { zh: "标题", en: "Heading" },
  "panel.notes.toolbar.list": { zh: "列表", en: "List" },
  "panel.notes.toolbar.quote": { zh: "引用", en: "Quote" },
  "panel.notes.toolbar.code": { zh: "代码", en: "Code" },
  "panel.notes.toolbar.link": { zh: "链接", en: "Link" },
  "panel.notes.toolbar.table": { zh: "表格", en: "Table" },
  "panel.notes.tags.placeholder": { zh: "添加标签后回车", en: "Add a tag and press Enter" },
  "panel.notes.tags.add": { zh: "添加标签", en: "Add tag" },
  "panel.notes.tags.remove": { zh: "移除标签 {tag}", en: "Remove tag {tag}" },

  // ── 状态条 ──
  "panel.notes.status.words": {
    zh: "{words} 词 · {chars} 字",
    en: "{words} words · {chars} chars",
  },
  "panel.notes.status.cursor": { zh: "第 {line} 行，第 {col} 列", en: "Ln {line}, Col {col}" },
  "panel.notes.status.idle": { zh: "已就绪", en: "Ready" },
  "panel.notes.status.unsaved": { zh: "有未保存的更改", en: "Unsaved changes" },
  "panel.notes.status.saving": { zh: "正在保存…", en: "Saving…" },
  "panel.notes.status.saved": { zh: "已保存 {time}", en: "Saved {time}" },
  "panel.notes.status.savedNoTime": { zh: "已保存", en: "Saved" },
  "panel.notes.status.error": { zh: "保存失败：{message}", en: "Save failed: {message}" },

  // ── 提示 ──
  "panel.notes.notice.created": { zh: "已创建笔记「{title}」", en: "Created note “{title}”" },
  "panel.notes.notice.deleted": { zh: "已删除笔记「{title}」", en: "Deleted note “{title}”" },
  "panel.notes.notice.dailyCreated": {
    zh: "已创建今日笔记 {date}",
    en: "Created today’s note {date}",
  },
  "panel.notes.notice.dailyOpened": {
    zh: "已打开今日笔记 {date}",
    en: "Opened today’s note {date}",
  },
  "panel.notes.notice.importCancelled": { zh: "未选择文件", en: "No file selected" },
  "panel.notes.notice.imported": {
    zh: "已导入 {imported} 篇（更新 {updated}，跳过 {skipped}，新建文件夹 {foldersCreated}）",
    en: "Imported {imported} note(s) (updated {updated}, skipped {skipped}, folders created {foldersCreated})",
  },
  "panel.notes.notice.exportEmpty": { zh: "没有可导出的笔记", en: "No notes to export" },
  "panel.notes.notice.exported": {
    zh: "已导出 {count} 篇到 {dir}（并复制到剪贴板）",
    en: "Exported {count} note(s) to {dir} (also copied to clipboard)",
  },
  "panel.notes.notice.exportedClipboard": {
    zh: "已导出 {count} 篇并复制到剪贴板（写入文件失败）",
    en: "Exported {count} note(s) and copied to clipboard (writing files failed)",
  },
  "panel.notes.notice.folderCreated": {
    zh: "已创建文件夹「{name}」",
    en: "Created folder “{name}”",
  },
  "panel.notes.notice.folderDeleted": {
    zh: "已删除文件夹「{name}」",
    en: "Deleted folder “{name}”",
  },
  "panel.notes.notice.pinned": { zh: "已置顶「{title}」", en: "Pinned “{title}”" },
  "panel.notes.notice.unpinned": { zh: "已取消置顶「{title}」", en: "Unpinned “{title}”" },
  "panel.notes.notice.favorited": { zh: "已收藏「{title}」", en: "Favorited “{title}”" },
  "panel.notes.notice.unfavorited": { zh: "已取消收藏「{title}」", en: "Unfavorited “{title}”" },
  "panel.notes.notice.restored": { zh: "已恢复到修订 {id}", en: "Restored to revision {id}" },
  "panel.notes.notice.todoAdded": {
    zh: "已写入 {count} 条待办",
    en: "Added {count} task(s) to Todo",
  },
  "panel.notes.notice.todosPartial": {
    zh: "已写入 {added} 条待办，{failed} 条失败",
    en: "Added {added} task(s); {failed} failed",
  },

  // ── Inspector：大纲 / 链接 / 修订 ──
  "panel.notes.inspector.label": { zh: "笔记检查器", en: "Note inspector" },
  "panel.notes.outline.label": { zh: "大纲", en: "Outline" },
  "panel.notes.outline.empty": {
    zh: "输入 # 标题后这里会显示大纲",
    en: "Headings (#) will appear here as an outline",
  },
  "panel.notes.outline.jump": { zh: "跳转到「{title}」", en: "Jump to “{title}”" },
  "panel.notes.links.label": { zh: "双向链接", en: "Wiki-links" },
  "panel.notes.links.backlinks": { zh: "反链", en: "Backlinks" },
  "panel.notes.links.outgoing": { zh: "出链", en: "Outgoing links" },
  "panel.notes.links.missing": { zh: "未创建", en: "not created" },
  "panel.notes.links.none": { zh: "暂无链接", en: "No links yet" },
  "panel.notes.links.backlinkEmpty": {
    zh: "还没有笔记链接到这里",
    en: "No notes link here yet",
  },
  "panel.notes.revisions.label": { zh: "修订历史", en: "Revisions" },
  "panel.notes.revisions.empty": { zh: "暂无修订", en: "No revisions yet" },
  "panel.notes.revisions.restore": { zh: "恢复到此版本", en: "Restore this version" },
  "panel.notes.revisions.restoring": { zh: "恢复中…", en: "Restoring…" },
  "panel.notes.revisions.reason.edit": { zh: "手动编辑", en: "Manual edit" },
  "panel.notes.revisions.reason.ai": { zh: "AI 生成", en: "AI generated" },
  "panel.notes.revisions.reason.import": { zh: "导入", en: "Import" },
  "panel.notes.revisions.reason.restore": { zh: "恢复", en: "Restore" },

  // ── Inspector：AI 动作 ──
  "panel.notes.ai.label": { zh: "AI 动作", en: "AI actions" },
  "panel.notes.ai.instructionLabel": { zh: "AI 指令（可选）", en: "AI instruction (optional)" },
  "panel.notes.ai.instructionPlaceholder": {
    zh: "可选指令，如：改得更简洁",
    en: "Optional instruction, e.g. make it more concise",
  },
  "panel.notes.ai.continue": { zh: "续写", en: "Continue" },
  "panel.notes.ai.rewrite": { zh: "改写", en: "Rewrite" },
  "panel.notes.ai.summarize": { zh: "摘要", en: "Summarize" },
  "panel.notes.ai.translate": { zh: "翻译", en: "Translate" },
  "panel.notes.ai.targetLang": { zh: "目标语言", en: "Target language" },
  "panel.notes.ai.todos": { zh: "提取待办", en: "Extract todos" },
  "panel.notes.ai.qa": { zh: "问答", en: "Ask" },
  "panel.notes.ai.questionLabel": { zh: "问题", en: "Question" },
  "panel.notes.ai.questionPlaceholder": {
    zh: "针对当前笔记提问…",
    en: "Ask a question about this note…",
  },
  "panel.notes.ai.busy": { zh: "正在生成…", en: "Generating…" },
  "panel.notes.ai.result.applied": {
    zh: "已写回笔记并生成修订 {revision}",
    en: "Written back to the note (revision {revision})",
  },
  "panel.notes.ai.result.notApplied": {
    zh: "结果已生成，但写回失败",
    en: "Generated, but writing back failed",
  },
  "panel.notes.ai.result.empty": { zh: "模型没有返回内容", en: "The model returned no content" },
  "panel.notes.ai.result.qa": { zh: "回答", en: "Answer" },
  "panel.notes.ai.result.todos": { zh: "提取到 {count} 条待办", en: "Extracted {count} todo(s)" },
  "panel.notes.ai.result.todosEmpty": { zh: "没有提取到待办", en: "No todos extracted" },
  "panel.notes.ai.todoAdd": { zh: "写入待办", en: "Add to Todo" },
  "panel.notes.ai.todoAdded": { zh: "已写入", en: "Added" },
  "panel.notes.ai.todoDue": { zh: "截止 {time}", en: "Due {time}" },
  "panel.notes.ai.todosAddAll": { zh: "全部写入待办", en: "Add all to Todo" },
  "panel.notes.lang.zh": { zh: "中文", en: "Chinese" },
  "panel.notes.lang.en": { zh: "English", en: "English" },
};
