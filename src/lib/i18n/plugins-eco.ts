// lib/i18n/plugins-eco.ts — 插件生态（权限 / 调试 / 向导 / 导入导出）文案分片
// 契约见 docs/plugins-ecosystem-contract.md §7；在 lib/i18n/index.ts 里合并进 translations。

export const pluginsEcoMessages: Record<string, { zh: string; en: string }> = {
  // ── Plugins 面板 Tabs / 来源 ──
  "plugins.tab.manage": { zh: "插件管理", en: "Plugins" },
  "plugins.tab.debug": { zh: "调试", en: "Debug" },
  "plugins.tab.wizard": { zh: "新建", en: "New" },
  "plugins.source.user": { zh: "用户", en: "User" },
  "plugins.source.builtin": { zh: "内置", en: "Builtin" },

  // ── 权限 ──
  "plugins.permission.notify": { zh: "通知", en: "Notifications" },
  "plugins.permission.navigate": { zh: "跳转面板", en: "Navigate to panel" },
  "plugins.permission.storage": { zh: "本地存储", en: "Local storage" },
  "plugins.permission.http": { zh: "HTTP 请求", en: "HTTP requests" },
  "plugins.permission.settings": { zh: "读取设置", en: "Settings access" },
  "plugins.permission.unknown": { zh: "未知权限", en: "Unknown permission" },

  // ── 导入 / 导出 / 删除 / 重新扫描 ──
  "plugins.importPlugin": { zh: "导入 .mychat-plugin", en: "Import .mychat-plugin" },
  "plugins.exportPlugin": { zh: "导出", en: "Export" },
  "plugins.deletePlugin": { zh: "删除", en: "Delete" },
  "plugins.deletePluginConfirm": {
    zh: "确定删除用户插件「{name}」？",
    en: 'Delete user plugin "{name}"?',
  },
  "plugins.deletePluginFailed": { zh: "删除失败：{error}", en: "Delete failed: {error}" },
  "plugins.exportSuccess": { zh: "已导出到 {path}", en: "Exported to {path}" },
  "plugins.exportFailed": { zh: "导出失败：{error}", en: "Export failed: {error}" },
  "plugins.importSuccess": { zh: "已导入插件「{name}」", en: 'Imported plugin "{name}"' },
  "plugins.importFailed": { zh: "导入失败：{error}", en: "Import failed: {error}" },
  "plugins.rescan": { zh: "重新扫描", en: "Rescan" },
  "plugins.rescanDone": { zh: "扫描到 {count} 个用户插件", en: "Found {count} user plugin(s)" },
  "plugins.rescanFailed": { zh: "扫描失败：{error}", en: "Scan failed: {error}" },

  // ── 调试面板 ──
  "plugins.debug.title": { zh: "插件调试", en: "Plugin debug" },
  "plugins.debug.commands": { zh: "已注册命令", en: "Registered commands" },
  "plugins.debug.tools": { zh: "已注册工具", en: "Registered tools" },
  "plugins.debug.reports": { zh: "最近插件报告", en: "Recent plugin reports" },
  "plugins.debug.empty": { zh: "暂无", en: "None" },

  // ── 新建向导 ──
  "plugins.wizard.title": { zh: "新建插件", en: "Create plugin" },
  "plugins.wizard.id": { zh: "插件 ID", en: "Plugin ID" },
  "plugins.wizard.name": { zh: "名称", en: "Name" },
  "plugins.wizard.description": { zh: "描述", en: "Description" },
  "plugins.wizard.category": { zh: "分类", en: "Category" },
  "plugins.wizard.scope": { zh: "通用程度", en: "Scope" },
  "plugins.wizard.scope.global": { zh: "全局通用", en: "Global" },
  "plugins.wizard.scope.top": { zh: "子通用", en: "Top-level" },
  "plugins.wizard.scope.panel": { zh: "面板专用", en: "Panel-specific" },
  "plugins.wizard.top": { zh: "所挂总功能", en: "Top category" },
  "plugins.wizard.panel": { zh: "所属面板", en: "Panel" },
  "plugins.wizard.withPanel": { zh: "面板入口", en: "Panel entry" },
  "plugins.wizard.withSettingsPage": { zh: "设置页", en: "Settings page" },
  "plugins.wizard.withCommand": { zh: "示例命令", en: "Sample command" },
  "plugins.wizard.withTool": { zh: "示例工具", en: "Sample tool" },
  "plugins.wizard.permissions": { zh: "声明权限", en: "Permissions" },
  "plugins.wizard.preview": { zh: "预览", en: "Preview" },
  "plugins.wizard.create": { zh: "生成并安装", en: "Create & install" },
  "plugins.wizard.created": {
    zh: "已创建插件「{name}」，请到「管理」开启",
    en: 'Created "{name}", enable it under Manage',
  },
  "plugins.wizard.createFailed": { zh: "创建失败：{error}", en: "Create failed: {error}" },
  "plugins.wizard.idInvalid": {
    zh: "id 只能是小写字母、数字、点、下划线、连字符，且以字母或数字开头",
    en: "ID may only contain lowercase letters, digits, dots, underscores and hyphens, and must start with a letter or digit",
  },
  "plugins.wizard.nameRequired": { zh: "名称必填", en: "Name is required" },
  "plugins.wizard.panelRequired": { zh: "请选择所属子功能", en: "Pick a sub-feature" },
  "plugins.wizard.exists": { zh: "插件 id 已存在", en: "Plugin id already exists" },
  "plugins.deletedPlugin": { zh: "已删除插件「{name}」", en: 'Deleted plugin "{name}"' },
  "plugins.modeHint": {
    zh: "写入插件目录需要先切换到插件模式",
    en: "Writing to the plugins folder requires plugin mode",
  },
  "plugins.wizard.nameTooLong": {
    zh: "名称不能超过 80 字符",
    en: "Name must be at most 80 characters",
  },
  "plugins.wizard.descTooLong": {
    zh: "描述不能超过 500 字符",
    en: "Description must be at most 500 characters",
  },
  "plugins.permissionCaveat": {
    zh: "提示：用户插件与宿主在同一窗口运行，权限声明只约束宿主提供的接口，不是安全沙箱；请只安装可信来源的插件。",
    en: "Note: user plugins run in the same window as the host. Permissions only gate the host-provided APIs and are not a sandbox — install only trusted plugins.",
  },
};
