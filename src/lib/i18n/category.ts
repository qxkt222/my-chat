// lib/i18n/category.ts — 分类壳（category.*）文案分片
// 契约见 docs/category-shell-contract.md §4：key 与文案逐一对应，勿改。

export const categoryMessages: Record<string, { zh: string; en: string }> = {
  "category.work": { zh: "工作", en: "Work" },
  "category.entertain": { zh: "娱乐", en: "Entertainment" },
  "category.navLabel": { zh: "总功能导航", en: "Top function navigation" },
  "category.topSwitchAria": { zh: "切换总功能", en: "Switch top function" },
  "category.settingsTitle": { zh: "子功能设置", en: "Sub-feature settings" },
  "category.settingsFor": { zh: "{name} 设置", en: "{name} settings" },
  "category.scopeLabel": { zh: "通用程度", en: "Availability scope" },
  "category.scope.global": { zh: "全通用", en: "Global" },
  "category.scope.globalHint": {
    zh: "任何总功能下的子功能都可用，两边都出现",
    en: "Available under every top function, shown in both",
  },
  "category.scope.top": { zh: "子通用", en: "Top-wide" },
  "category.scope.topHint": {
    zh: "在所选总功能的所有子功能下可用",
    en: "Available across the chosen top function",
  },
  "category.scope.panel": { zh: "专用", en: "Dedicated" },
  "category.scope.panelHint": {
    zh: "仅在所选总功能的所选子功能下作为附加条目出现",
    en: "Shown only under the chosen sub-feature",
  },
  "category.scope.topField": { zh: "所属总功能", en: "Top function" },
  "category.scope.panelField": { zh: "所属子功能", en: "Sub-feature" },
  "category.scope.noSubfeature": {
    zh: "该总功能下没有可选的子功能",
    en: "No selectable sub-feature under this top function",
  },
  "category.save": { zh: "保存", en: "Save" },
  "category.cancel": { zh: "取消", en: "Cancel" },
  "category.reset": { zh: "恢复默认", en: "Reset to default" },
  "category.empty": {
    zh: "当前总功能下暂无可用子功能",
    en: "No available sub-features under this top function",
  },
  "category.savedToast": {
    zh: "已更新「{name}」的通用程度",
    en: 'Updated availability scope of "{name}"',
  },
  "category.resetToast": {
    zh: "已恢复「{name}」的默认通用程度",
    en: 'Reset "{name}" to default scope',
  },
};
