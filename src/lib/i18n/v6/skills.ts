// lib/i18n/v6/skills.ts — 0.6.0 skills 面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 key 不删）。
// 范围：src/panels/skills/**（技能库 CRUD / SKILL.md 预览 / 调用预览 / DSH 原生只读目录）。
// 前缀 panel.skills.* 与旧分片（skills.* / settings.skills / chat.skill*）无冲突；键只增不删；zh-CN 默认、en 兜底。

export const skillsV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板头 / 通用 ──
  "panel.skills.title": { zh: "技能", en: "Skills" },
  "panel.skills.subtitle": {
    zh: "可复用的系统提示词与能力绑定（skillStore 域 + SKILL.md 投影）",
    en: "Reusable system prompts with bound capabilities (skillStore domain + SKILL.md projection)",
  },
  "panel.skills.tabsLabel": { zh: "技能分区", en: "Skill sections" },
  "panel.skills.tab.store": { zh: "技能库", en: "Skill store" },
  "panel.skills.tab.native": { zh: "DSH 原生目录", en: "DSH catalog" },
  "panel.skills.refresh": { zh: "刷新", en: "Refresh" },
  "panel.skills.retry": { zh: "重试", en: "Retry" },
  "panel.skills.loading": { zh: "正在加载技能…", en: "Loading skills…" },
  "panel.skills.loadFailed": { zh: "加载失败", en: "Failed to load" },
  "panel.skills.saving": { zh: "保存中…", en: "Saving…" },
  "panel.skills.confirmDelete": { zh: "确认删除", en: "Confirm delete" },
  "panel.skills.cancel": { zh: "取消", en: "Cancel" },
  "panel.skills.none": { zh: "—", en: "—" },

  // ── 内核降级 ──
  "panel.skills.kernel.connecting": { zh: "正在连接内核…", en: "Connecting to the kernel…" },
  "panel.skills.kernel.down": {
    zh: "内核暂不可用，技能面板暂不可用",
    en: "Kernel unavailable; skills are unavailable",
  },
  "panel.skills.kernel.degraded": { zh: "内核响应较慢（降级）", en: "Kernel is slow (degraded)" },
  "panel.skills.kernel.retryHint": {
    zh: "内核恢复后会自动重新加载；也可以手动重试",
    en: "The panel reloads automatically when the kernel recovers, or retry manually",
  },
  "panel.skills.kernel.retry": { zh: "重试连接", en: "Retry connection" },

  // ── 错误码 ──
  "panel.skills.err.invalidArgument": {
    zh: "技能数据不合法：{message}",
    en: "Invalid skill data: {message}",
  },
  "panel.skills.err.notFound": {
    zh: "技能不存在（可能已被删除）",
    en: "Skill not found (it may have been deleted)",
  },
  "panel.skills.err.skillsHomeUnavailable": {
    zh: "SKILL.md 投影根目录不可用（未配置 DSH_HOME）；技能库仍可读写",
    en: "SKILL.md projection root unavailable (DSH_HOME not configured); the skill store still works",
  },
  "panel.skills.err.storeUnavailable": {
    zh: "技能存储暂不可用",
    en: "Skill storage is unavailable",
  },
  "panel.skills.err.schemaTooNew": {
    zh: "数据由更新版本写入（SCHEMA_TOO_NEW），技能面板已切换为只读",
    en: "Data was written by a newer version (SCHEMA_TOO_NEW); the skills panel is read-only",
  },
  "panel.skills.err.kernelUnavailable": {
    zh: "内核暂不可用：{message}",
    en: "Kernel unavailable: {message}",
  },
  "panel.skills.err.generic": { zh: "操作失败：{message}", en: "Action failed: {message}" },

  // ── 只读横幅 ──
  "panel.skills.schemaTooNew": {
    zh: "数据由更新版本写入（SCHEMA_TOO_NEW），当前为只读视图",
    en: "Data was written by a newer version (SCHEMA_TOO_NEW); this is a read-only view",
  },

  // ── 投影状态 ──
  "panel.skills.projectionOk": {
    zh: "SKILL.md 投影可用：{root}",
    en: "SKILL.md projection ready: {root}",
  },
  "panel.skills.projectionUnavailable": {
    zh: "SKILL.md 投影不可用（未配置 DSH_HOME），技能库仍可读写",
    en: "SKILL.md projection unavailable (DSH_HOME not configured); the skill store still works",
  },
  "panel.skills.projectionLastError": {
    zh: "最近投影错误：{message}",
    en: "Last projection error: {message}",
  },

  // ── 工具栏 / 列表 ──
  "panel.skills.searchLabel": { zh: "搜索技能", en: "Search skills" },
  "panel.skills.searchPlaceholder": {
    zh: "搜索技能（名称、描述、标签）…",
    en: "Search skills (name, description, tags)…",
  },
  "panel.skills.count": { zh: "共 {n} 个技能", en: "{n} skills" },
  "panel.skills.new": { zh: "新建技能", en: "New skill" },
  "panel.skills.regenerate": { zh: "重新生成投影", en: "Regenerate projection" },
  "panel.skills.regenerateDone": {
    zh: "已重新生成 SKILL.md：写入 {written}，未变 {unchanged}，移除 {removed}",
    en: "SKILL.md regenerated: written {written}, unchanged {unchanged}, removed {removed}",
  },
  "panel.skills.empty": { zh: "还没有技能", en: "No skills yet" },
  "panel.skills.emptyHint": {
    zh: "新建一条技能，作为可复用的系统提示词与工具白名单",
    en: "Create a skill as a reusable system prompt with a tool whitelist",
  },
  "panel.skills.noMatch": { zh: "没有匹配的技能", en: "No matching skills" },
  "panel.skills.noMatchHint": { zh: "换个关键词试试", en: "Try another keyword" },
  "panel.skills.selectHint": {
    zh: "选择左侧技能查看详情",
    en: "Select a skill on the left to see details",
  },
  "panel.skills.selectHintDesc": {
    zh: "或点击「新建技能」创建",
    en: "Or click “New skill” to create one",
  },
  "panel.skills.liteBadge": { zh: "对话可用", en: "Chat-ready" },
  "panel.skills.liteOffBadge": { zh: "对话不可用", en: "Chat-off" },
  "panel.skills.deleted": { zh: "已删除技能「{name}」", en: "Deleted skill “{name}”" },
  "panel.skills.deleteConfirm": { zh: "确定删除技能「{name}」？", en: "Delete skill “{name}”?" },
  "panel.skills.toggleLiteDone": {
    zh: "已更新「对话模式可用」",
    en: "Updated chat-mode availability",
  },

  // ── 详情 ──
  "panel.skills.detail.description": { zh: "描述", en: "Description" },
  "panel.skills.detail.prompt": { zh: "系统提示词", en: "System prompt" },
  "panel.skills.detail.promptEmpty": { zh: "（无内容）", en: "(empty)" },
  "panel.skills.detail.meta": { zh: "元数据", en: "Metadata" },
  "panel.skills.detail.slug": { zh: "标识（slug）", en: "Slug" },
  "panel.skills.detail.category": { zh: "分类（whenToUse）", en: "Category (whenToUse)" },
  "panel.skills.detail.model": { zh: "绑定模型", en: "Bound model" },
  "panel.skills.detail.temperature": { zh: "温度", en: "Temperature" },
  "panel.skills.detail.tags": { zh: "标签", en: "Tags" },
  "panel.skills.detail.memoryTags": { zh: "记忆标签", en: "Memory tags" },
  "panel.skills.detail.lite": { zh: "对话模式可用", en: "Available in chat mode" },
  "panel.skills.detail.liteHint": {
    zh: "仅影响对话（lite）模式；工作模式始终列出全部技能",
    en: "Only affects chat (lite) mode; work mode always lists every skill",
  },
  "panel.skills.detail.updatedAt": { zh: "更新于 {time}", en: "Updated {time}" },

  // ── 工具白名单 ──
  "panel.skills.tools.title": { zh: "工具白名单", en: "Tool whitelist" },
  "panel.skills.tools.loading": { zh: "正在解析工具白名单…", en: "Resolving tool whitelist…" },
  "panel.skills.tools.empty": { zh: "未绑定任何工具", en: "No tools bound" },
  "panel.skills.tools.mapped": { zh: "已映射为 DSH 工具名", en: "Mapped to DSH tool names" },
  "panel.skills.tools.unmapped": {
    zh: "未识别（不进入白名单）",
    en: "Unrecognized (excluded from allowlist)",
  },
  "panel.skills.tools.loadError": {
    zh: "工具白名单加载失败：{message}",
    en: "Failed to load tool whitelist: {message}",
  },
  "panel.skills.tools.kind.mcp": { zh: "旧 MCP 引用", en: "Legacy MCP ref" },
  "panel.skills.tools.kind.mcp-dsh": { zh: "DSH MCP 工具", en: "DSH MCP tool" },
  "panel.skills.tools.kind.plugin": { zh: "插件工具", en: "Plugin tool" },
  "panel.skills.tools.kind.other": { zh: "其它", en: "Other" },
  "panel.skills.tools.allowCount": { zh: "allow：{n} 个", en: "allow: {n}" },

  // ── 旧字段（迁移保留） ──
  "panel.skills.legacy.title": { zh: "旧字段（迁移保留）", en: "Legacy fields (migrated)" },
  "panel.skills.legacy.hint": {
    zh: "以下为旧版本技能记录的原始字段，随记录保留并随适配展示",
    en: "Raw fields from the legacy skill record, preserved with it and shown via adaptation",
  },
  "panel.skills.legacy.model": { zh: "model", en: "model" },
  "panel.skills.legacy.temperature": { zh: "temperature", en: "temperature" },
  "panel.skills.legacy.toolsJson": { zh: "tools_json", en: "tools_json" },
  "panel.skills.legacy.memoryTags": { zh: "memory_tags", en: "memory_tags" },
  "panel.skills.legacy.liteEnabled": { zh: "lite_enabled", en: "lite_enabled" },

  // ── SKILL.md 预览 ──
  "panel.skills.md.title": { zh: "SKILL.md 预览", en: "SKILL.md preview" },
  "panel.skills.md.hint": {
    zh: "与内核投影到 {file} 的 frontmatter + 正文一致",
    en: "Matches the frontmatter + body projected by the kernel to {file}",
  },

  // ── 调用预览 ──
  "panel.skills.invoke.title": { zh: "调用预览", en: "Invocation preview" },
  "panel.skills.invoke.slash": {
    zh: "会话内通过 /{slug} 调用",
    en: "Invoke with /{slug} inside a session",
  },
  "panel.skills.invoke.promptHint": {
    zh: "SKILL.md 正文作为系统提示注入会话；工具白名单按下方映射生效",
    en: "The SKILL.md body is injected as the system prompt; the tool whitelist applies as mapped below",
  },
  "panel.skills.invoke.liteOn": { zh: "对话（lite）模式：可用", en: "Chat (lite) mode: available" },
  "panel.skills.invoke.liteOff": {
    zh: "对话（lite）模式：不可用",
    en: "Chat (lite) mode: unavailable",
  },
  "panel.skills.invoke.tools": { zh: "允许工具：{n} 个", en: "Allowed tools: {n}" },
  "panel.skills.invoke.toolsNone": { zh: "允许工具：无", en: "Allowed tools: none" },
  "panel.skills.invoke.memory": { zh: "记忆标签：{tags}", en: "Memory tags: {tags}" },
  "panel.skills.invoke.model": { zh: "绑定模型：{model}", en: "Bound model: {model}" },
  "panel.skills.invoke.temperature": { zh: "温度：{value}", en: "Temperature: {value}" },
  "panel.skills.invoke.slugLine": { zh: "技能标识：{slug}", en: "Skill id: {slug}" },

  // ── 动作 ──
  "panel.skills.action.edit": { zh: "编辑", en: "Edit" },
  "panel.skills.action.delete": { zh: "删除", en: "Delete" },

  // ── 编辑器 ──
  "panel.skills.editor.newTitle": { zh: "新建技能", en: "New skill" },
  "panel.skills.editor.editTitle": { zh: "编辑：{name}", en: "Edit: {name}" },
  "panel.skills.editor.name": { zh: "名称", en: "Name" },
  "panel.skills.editor.namePlaceholder": { zh: "例如：写作助手", en: "e.g. Writing assistant" },
  "panel.skills.editor.description": { zh: "描述", en: "Description" },
  "panel.skills.editor.descriptionPlaceholder": {
    zh: "一句话说明这个技能做什么",
    en: "One line about what this skill does",
  },
  "panel.skills.editor.category": { zh: "分类（whenToUse）", en: "Category (whenToUse)" },
  "panel.skills.editor.categoryPlaceholder": { zh: "可选，如：写作", en: "Optional, e.g. writing" },
  "panel.skills.editor.model": { zh: "绑定模型（旧字段）", en: "Bound model (legacy)" },
  "panel.skills.editor.modelPlaceholder": {
    zh: "可选，留空表示跟随会话",
    en: "Optional; empty follows the session",
  },
  "panel.skills.editor.temperature": { zh: "温度（旧字段）", en: "Temperature (legacy)" },
  "panel.skills.editor.temperaturePlaceholder": { zh: "0–2，可留空", en: "0–2, optional" },
  "panel.skills.editor.tags": { zh: "标签（逗号分隔）", en: "Tags (comma separated)" },
  "panel.skills.editor.tagsPlaceholder": { zh: "写作, 总结", en: "writing, summary" },
  "panel.skills.editor.prompt": {
    zh: "系统提示词（SKILL.md 正文）",
    en: "System prompt (SKILL.md body)",
  },
  "panel.skills.editor.promptPlaceholder": {
    zh: "技能被调用时注入会话的系统提示词…",
    en: "System prompt injected when the skill is invoked…",
  },
  "panel.skills.editor.tools": {
    zh: "工具白名单（每行一条引用）",
    en: "Tool whitelist (one reference per line)",
  },
  "panel.skills.editor.toolsPlaceholder": {
    zh: "例如 server/tool、mcp__server__tool、plugin/<id>/<tool>",
    en: "e.g. server/tool, mcp__server__tool, plugin/<id>/<tool>",
  },
  "panel.skills.editor.memoryTags": {
    zh: "记忆标签（逗号分隔）",
    en: "Memory tags (comma separated)",
  },
  "panel.skills.editor.memoryTagsPlaceholder": {
    zh: "例如 偏好, 写作",
    en: "e.g. preferences, writing",
  },
  "panel.skills.editor.lite": { zh: "对话模式可用", en: "Available in chat mode" },
  "panel.skills.editor.liteHint": {
    zh: "仅影响对话（lite）模式；工作模式始终列出全部技能",
    en: "Only affects chat (lite) mode; work mode always lists every skill",
  },
  "panel.skills.editor.save": { zh: "保存", en: "Save" },
  "panel.skills.editor.saved": { zh: "已保存技能「{name}」", en: "Saved skill “{name}”" },
  "panel.skills.editor.savedProjectionFailed": {
    zh: "已保存技能「{name}」，但 SKILL.md 投影失败：{message}",
    en: "Saved “{name}”, but SKILL.md projection failed: {message}",
  },
  "panel.skills.editor.errName": { zh: "名称不能为空", en: "Name is required" },
  "panel.skills.editor.errTemperature": {
    zh: "温度必须是 0–2 之间的数字",
    en: "Temperature must be a number between 0 and 2",
  },

  // ── DSH 原生目录（只读） ──
  "panel.skills.native.title": {
    zh: "DSH 原生技能目录（只读）",
    en: "DSH native skill catalog (read-only)",
  },
  "panel.skills.native.hint": {
    zh: "来自当前会话的 skills/list；与技能库投影的 SKILL.md 互通",
    en: "From skills/list of the current session; shares SKILL.md files projected by the skill store",
  },
  "panel.skills.native.count": {
    zh: "当前会话可见 {n} 个原生技能",
    en: "{n} native skills visible to the session",
  },
  "panel.skills.native.empty": { zh: "原生技能目录为空", en: "Native skill catalog is empty" },
  "panel.skills.native.emptyHint": {
    zh: "保存技能后会自动投影为 SKILL.md 并出现在这里",
    en: "Skills appear here once projected to SKILL.md",
  },
  "panel.skills.native.unavailable": {
    zh: "DSH 原生技能目录不可用，已降级为仅显示技能库（skillStore）",
    en: "DSH native skill catalog unavailable; showing the skill store (skillStore) only",
  },
  "panel.skills.native.unavailableReason": { zh: "原因：{message}", en: "Reason: {message}" },
  "panel.skills.native.noSession": {
    zh: "当前没有可用的会话，无法读取原生目录",
    en: "No session is available to read the native catalog",
  },
  "panel.skills.native.modelInvocable": { zh: "模型可调用", en: "Model-invocable" },
  "panel.skills.native.whenToUse": { zh: "适用场景：{text}", en: "When to use: {text}" },
  "panel.skills.native.path": { zh: "文件：{path}", en: "File: {path}" },
  "panel.skills.native.backToStore": { zh: "返回技能库", en: "Back to skill store" },
  "panel.skills.native.loading": { zh: "正在读取原生目录…", en: "Reading the native catalog…" },
};
