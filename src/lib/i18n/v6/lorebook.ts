// lib/i18n/v6/lorebook.ts — 0.6.0 世界书面板新增文案分片（FC-15：新 key 进 v6/<area>.ts）。
// 通用旧 key（lore.title / lore.new / lore.keys / lore.constant / lore.content / lore.order …）
// 仍在 lib/i18n/tavern.ts（已注册）。键前缀 lorebook.panel.* 与旧 lore.* 不冲突；zh 默认、en 兜底。

export const lorebookV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板外壳 ──
  "lorebook.panel.loading": { zh: "正在加载世界书…", en: "Loading lorebooks…" },
  "lorebook.panel.loadFailed": {
    zh: "加载世界书失败：{error}",
    en: "Failed to load lorebooks: {error}",
  },
  "lorebook.panel.retry": { zh: "重试", en: "Retry" },
  "lorebook.panel.kernelUnavailable": {
    zh: "内核暂不可用，世界书功能需要内核就绪",
    en: "Kernel unavailable; lorebooks need the kernel",
  },
  "lorebook.panel.saveFailed": { zh: "保存世界书失败：{error}", en: "Save failed: {error}" },
  "lorebook.panel.booksLabel": { zh: "世界书列表", en: "Lorebooks" },
  "lorebook.panel.cancel": { zh: "取消", en: "Cancel" },
  "lorebook.panel.save": { zh: "保存", en: "Save" },
  "lorebook.panel.delete": { zh: "删除", en: "Delete" },
  "lorebook.panel.renamePlaceholder": { zh: "世界书名称", en: "Lorebook name" },
  "lorebook.panel.entriesSubtitle": { zh: "{n} 个条目", en: "{n} entries" },

  // ── 书列表 ──
  "lorebook.panel.mainSubtitle": {
    zh: "主世界书 · 始终对所有角色生效",
    en: "Main lorebook · always active for every character",
  },
  "lorebook.panel.newBook": { zh: "新建世界书", en: "New lorebook" },
  "lorebook.panel.newBookPlaceholder": { zh: "世界书名称", en: "Lorebook name" },
  "lorebook.panel.create": { zh: "创建", en: "Create" },
  "lorebook.panel.created": { zh: "已创建世界书「{name}」", en: 'Created lorebook "{name}"' },
  "lorebook.panel.rename": { zh: "重命名", en: "Rename" },
  "lorebook.panel.deleteBook": { zh: "删除世界书", en: "Delete lorebook" },
  "lorebook.panel.deleteBookConfirm": {
    zh: "确定删除世界书「{name}」？其中 {n} 个条目将一并删除。",
    en: 'Delete lorebook "{name}"? Its {n} entries will be removed too.',
  },
  "lorebook.panel.deleteBookConfirmTitle": { zh: "删除世界书", en: "Delete lorebook" },
  "lorebook.panel.bookDeleted": { zh: "已删除世界书「{name}」", en: 'Deleted lorebook "{name}"' },
  "lorebook.panel.deleteFailed": { zh: "删除世界书失败：{error}", en: "Delete failed: {error}" },
  "lorebook.panel.untitled": { zh: "未命名世界书", en: "Untitled lorebook" },

  // ── 启用状态 ──
  "lorebook.panel.enabled": { zh: "已启用", en: "Enabled" },
  "lorebook.panel.disabled": { zh: "已停用", en: "Disabled" },
  "lorebook.panel.enable": { zh: "启用", en: "Enable" },
  "lorebook.panel.disable": { zh: "停用", en: "Disable" },
  "lorebook.panel.enableFailed": { zh: "切换启用状态失败：{error}", en: "Toggle failed: {error}" },
  "lorebook.panel.mainAlwaysOn": {
    zh: "主世界书始终生效",
    en: "The main lorebook is always active",
  },

  // ── 条目列表 ──
  "lorebook.panel.entriesCount": { zh: "{n} 条", en: "{n} entries" },
  "lorebook.panel.searchPlaceholder": {
    zh: "搜索关键词或内容…",
    en: "Search keys or content…",
  },
  "lorebook.panel.noMatch": { zh: "没有匹配的条目", en: "No matching entries" },
  "lorebook.panel.entryConstantBadge": { zh: "常驻", en: "Constant" },
  "lorebook.panel.entryDisabledBadge": { zh: "已禁用", en: "Disabled" },
  "lorebook.panel.editEntry": { zh: "编辑条目", en: "Edit entry" },
  "lorebook.panel.entryNotFound": { zh: "条目不存在或已被删除", en: "Entry not found or removed" },

  // ── 条目编辑 ──
  "lorebook.panel.enabledToggle": { zh: "启用该条目", en: "Entry enabled" },
  "lorebook.panel.keysPlaceholder": {
    zh: "关键词，用逗号分隔（如：龙, 魔法, 王都）",
    en: "Keywords, comma separated (e.g. dragon, magic, capital)",
  },
  "lorebook.panel.contentPlaceholder": {
    zh: "命中关键词时注入的内容…",
    en: "Content injected when a keyword matches…",
  },
  "lorebook.panel.entryKeysRequired": {
    zh: "请填写关键词，或勾选「常驻」",
    en: "Enter keywords or mark the entry as constant",
  },
  "lorebook.panel.entryContentRequired": { zh: "请填写内容", en: "Content is required" },
  "lorebook.panel.entrySaved": { zh: "条目已保存", en: "Entry saved" },
  "lorebook.panel.entryDeleted": { zh: "条目已删除", en: "Entry deleted" },
  "lorebook.panel.entryDeleteConfirm": {
    zh: "确定删除该条目？此操作不可撤销。",
    en: "Delete this entry? This cannot be undone.",
  },
  "lorebook.panel.entryDeleteConfirmTitle": { zh: "删除条目", en: "Delete entry" },
  "lorebook.panel.moveUp": { zh: "上移", en: "Move up" },
  "lorebook.panel.moveDown": { zh: "下移", en: "Move down" },
  "lorebook.panel.addEntry": { zh: "新增条目", en: "Add entry" },
  "lorebook.panel.advanced": { zh: "高级选项", en: "Advanced options" },

  // ── 导入 / 导出 ──
  "lorebook.panel.export": { zh: "导出 JSON", en: "Export JSON" },
  "lorebook.panel.exported": { zh: "已导出到 {path}", en: "Exported to {path}" },
  "lorebook.panel.exportFailed": { zh: "导出失败：{error}", en: "Export failed: {error}" },
  "lorebook.panel.exportEmpty": { zh: "没有可导出的条目", en: "Nothing to export" },
  "lorebook.panel.importHint": {
    zh: "支持酒馆世界书 JSON、角色卡内嵌世界书，以及角色卡 JSON（提取其内嵌世界书）",
    en: "Supports Tavern lorebook JSON, cards with an embedded book, and character card JSON",
  },
};
