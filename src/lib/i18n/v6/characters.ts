// lib/i18n/v6/characters.ts — 0.6.0 角色卡面板新增文案分片（FC-15：新 key 进 v6/<area>.ts）。
// 通用旧 key（char.title / char.new / char.edit / char.description …）仍在 lib/i18n/tavern.ts（已注册）。
// 键前缀 characters.panel.* 与旧 char.* / persona.* 不冲突；zh 默认、en 兜底。

export const charactersV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板外壳 ──
  "characters.panel.loading": { zh: "正在加载角色卡…", en: "Loading character cards…" },
  "characters.panel.loadFailed": {
    zh: "加载角色卡失败：{error}",
    en: "Failed to load character cards: {error}",
  },
  "characters.panel.retry": { zh: "重试", en: "Retry" },
  "characters.panel.kernelUnavailable": {
    zh: "内核暂不可用，角色卡功能需要内核就绪",
    en: "Kernel unavailable; character cards need the kernel",
  },
  "characters.panel.readFailed": {
    zh: "读取角色卡文件失败：{error}",
    en: "Failed to read character card file: {error}",
  },
  "characters.panel.invalidFiles": {
    zh: "{n} 个角色卡文件无法解析",
    en: "{n} character card files could not be parsed",
  },

  // ── 标签页 ──
  "characters.panel.tabCards": { zh: "角色卡", en: "Cards" },
  "characters.panel.tabPersonas": { zh: "我的角色", en: "Personas" },
  "characters.panel.tabsLabel": { zh: "角色卡与我的角色", en: "Cards and personas" },

  // ── 列表 ──
  "characters.panel.searchPlaceholder": {
    zh: "搜索角色卡名称、标签或描述",
    en: "Search cards by name, tag or description",
  },
  "characters.panel.count": { zh: "{n} 张角色卡", en: "{n} cards" },
  "characters.panel.noMatch": { zh: "没有匹配的角色卡", en: "No matching cards" },
  "characters.panel.noMatchDesc": { zh: "换个关键词试试", en: "Try another keyword" },
  "characters.panel.backToList": { zh: "返回列表", en: "Back to list" },

  // ── 详情 / 操作 ──
  "characters.panel.favorite": { zh: "收藏", en: "Favorite" },
  "characters.panel.unfavorite": { zh: "取消收藏", en: "Remove favorite" },
  "characters.panel.favoriteBadge": { zh: "收藏", en: "Favorite" },
  "characters.panel.exportPng": { zh: "导出 PNG", en: "Export PNG" },
  "characters.panel.exportJson": { zh: "导出 JSON", en: "Export JSON" },
  "characters.panel.creator": { zh: "作者：{name}", en: "By {name}" },
  "characters.panel.creatorUnknown": { zh: "未填写作者", en: "Unknown author" },
  "characters.panel.version": { zh: "v{version}", en: "v{version}" },
  "characters.panel.specV1": { zh: "V1 卡", en: "V1 card" },
  "characters.panel.specV2": { zh: "V2 卡", en: "V2 card" },
  "characters.panel.specV3": { zh: "V3 卡", en: "V3 card" },
  "characters.panel.embeddedLoreCount": {
    zh: "内嵌世界书 · {n} 条",
    en: "Embedded lorebook · {n} entries",
  },
  "characters.panel.boundLoreCount": { zh: "绑定 {n} 本世界书", en: "{n} bound lorebooks" },

  // ── 删除 / 保存 ──
  "characters.panel.deleteConfirmTitle": { zh: "删除角色卡", en: "Delete character card" },
  "characters.panel.deleteConfirm": {
    zh: "确定删除角色卡「{name}」？此操作不可撤销。",
    en: 'Delete character card "{name}"? This cannot be undone.',
  },
  "characters.panel.deleted": {
    zh: "已删除角色卡「{name}」",
    en: 'Deleted character card "{name}"',
  },
  "characters.panel.deleteFailed": { zh: "删除角色卡失败：{error}", en: "Delete failed: {error}" },
  "characters.panel.saveFailed": { zh: "保存角色卡失败：{error}", en: "Save failed: {error}" },
  "characters.panel.favoriteFailed": {
    zh: "更新收藏失败：{error}",
    en: "Update favorite failed: {error}",
  },
  "characters.panel.exported": { zh: "已导出到 {path}", en: "Exported to {path}" },
  "characters.panel.exportFailed": { zh: "导出失败：{error}", en: "Export failed: {error}" },
  "characters.panel.exportedNote": {
    zh: "导出仅替换文件名中的非法字符，保留中文名",
    en: "Exports keep the display name and only sanitize illegal filename characters",
  },
  "characters.panel.imported": { zh: "已导入角色「{name}」", en: 'Imported character "{name}"' },
  "characters.panel.importing": { zh: "正在导入…", en: "Importing…" },
  "characters.panel.importFailed": { zh: "导入失败：{error}", en: "Import failed: {error}" },
  "characters.panel.delete": { zh: "删除", en: "Delete" },
  "characters.panel.versionLabel": { zh: "版本", en: "Version" },
  "characters.panel.untitledCard": { zh: "未命名角色", en: "Untitled character" },
  "characters.panel.moveUp": { zh: "上移", en: "Move up" },
  "characters.panel.moveDown": { zh: "下移", en: "Move down" },

  // ── 编辑器 ──
  "characters.panel.editorTitleNew": { zh: "新建角色卡", en: "New character card" },
  "characters.panel.editorTitleEdit": { zh: "编辑角色卡", en: "Edit character card" },
  "characters.panel.sectionBasic": { zh: "基本", en: "Basics" },
  "characters.panel.sectionPersona": { zh: "设定", en: "Profile" },
  "characters.panel.sectionDialogue": { zh: "对话", en: "Dialogue" },
  "characters.panel.sectionAdvanced": { zh: "高级", en: "Advanced" },
  "characters.panel.nameRequired": { zh: "请填写角色名称", en: "Name is required" },
  "characters.panel.creatorLabel": { zh: "作者", en: "Creator" },
  "characters.panel.tagsPlaceholder": {
    zh: "用逗号分隔，如：奇幻, 冒险",
    en: "Comma separated, e.g. fantasy, adventure",
  },
  "characters.panel.altGreetings": {
    zh: "备选开场白（每行一条）",
    en: "Alternate greetings (one per line)",
  },
  "characters.panel.embeddedLoreHint": {
    zh: "每行一条：关键词（逗号分隔）: 内容；留空则保留原有内嵌世界书条目",
    en: "One per line: keywords (comma separated): content; leave empty to keep existing entries",
  },
  "characters.panel.avatarUpload": { zh: "更换头像", en: "Change avatar" },
  "characters.panel.avatarClear": { zh: "移除头像", en: "Remove avatar" },
  "characters.panel.avatarHint": {
    zh: "支持 PNG / JPG / WebP，最大 5MB",
    en: "PNG / JPG / WebP, up to 5MB",
  },
  "characters.panel.avatarTooLarge": {
    zh: "头像文件过大（上限 5MB）",
    en: "Avatar is too large (max 5MB)",
  },
  "characters.panel.avatarSaved": { zh: "头像已更新", en: "Avatar updated" },
  "characters.panel.depthPromptDepth": {
    zh: "注入深度（第 N 条消息后）",
    en: "Depth (after message N)",
  },
  "characters.panel.depthPromptPlaceholder": {
    zh: "对话进行到第 N 条消息时注入该提示（留空 = 不启用）",
    en: "Injected once the chat reaches message N (empty = disabled)",
  },
  "characters.panel.cancel": { zh: "取消", en: "Cancel" },
  "characters.panel.save": { zh: "保存", en: "Save" },
  "characters.panel.saved": { zh: "角色卡已保存", en: "Character card saved" },

  // ── 我的角色（Persona） ──
  "characters.panel.personaEmpty": {
    zh: "还没有「我的角色」人设，创建一个来在角色扮演中代表你自己。",
    en: "No persona yet. Create one to represent yourself in role-play.",
  },
  "characters.panel.personaCreate": { zh: "新建人设", en: "New persona" },
  "characters.panel.personaEdit": { zh: "编辑人设", en: "Edit persona" },
  "characters.panel.personaNamePlaceholder": { zh: "人设名称", en: "Persona name" },
  "characters.panel.personaDescPlaceholder": {
    zh: "人设描述（外貌、身份、与角色的关系…）",
    en: "Persona description (looks, role, relationship…)",
  },
  "characters.panel.personaActive": { zh: "当前扮演", en: "Active" },
  "characters.panel.personaSetActive": { zh: "设为当前扮演", en: "Set as active" },
  "characters.panel.personaSaved": { zh: "人设已保存", en: "Persona saved" },
  "characters.panel.personaDeleted": { zh: "已删除人设「{name}」", en: 'Deleted persona "{name}"' },
  "characters.panel.personaDeleteConfirm": {
    zh: "确定删除人设「{name}」？",
    en: 'Delete persona "{name}"?',
  },
  "characters.panel.personaDelete": { zh: "删除人设", en: "Delete persona" },
  "characters.panel.personaNameRequired": { zh: "请填写人设名称", en: "Persona name is required" },
  "characters.panel.personaBindHint": {
    zh: "绑定的世界书会与角色卡、全局世界书合并注入",
    en: "Bound lorebooks are merged with the card and global lorebooks on send",
  },
};
