// lib/i18n/shell.ts — 由 i18n.ts 按 key 前缀拆出（自动生成，勿手工搬运 key）
// 条目数：56

export const shellMessages: Record<string, Record<string, string>> = {
  // ── Header ──
  "app.title": { zh: "我的 AI 助手", en: "My AI Chat" },
  "no.model": { zh: "未选择模型", en: "No Model" },
  "header.chat": { zh: "对话", en: "Chat" },
  "header.translate": { zh: "翻译", en: "Translate" },
  "header.draw": { zh: "绘图", en: "Draw" },
  "header.fetchModels": { zh: "从 API 获取最新模型", en: "Fetch latest models from API" },
  "header.providerHint": { zh: "切换服务商（Alt+↑/↓）", en: "Switch provider (Alt+↑/↓)" },
  "header.subModelHint": { zh: "切换子模型（Alt+←/→）", en: "Switch sub-model (Alt+←/→)" },
  // ── Sidebar ──
  "sidebar.new": { zh: "新建对话", en: "New Chat" },
  "sidebar.confirmDelete": {
    zh: "确定删除对话「{title}」？此操作不可撤销。",
    en: 'Delete conversation "{title}"? This cannot be undone.',
  },
  "dialog.ok": { zh: "确定", en: "OK" },
  // ── Command palette ──
  "palette.placeholder": { zh: "搜索对话、消息、命令…", en: "Search chats, messages, commands…" },
  "palette.noResults": { zh: "无结果", en: "No results" },
  "palette.newChat": { zh: "新建对话", en: "New Chat" },
  "palette.openTranslate": { zh: "打开翻译工作区", en: "Open Translation Workspace" },
  "palette.openDraw": { zh: "打开绘图工作区", en: "Open Drawing Workspace" },
  "palette.openSettings": { zh: "打开设置", en: "Open Settings" },
  "palette.switchModel": { zh: "切换到模型：{name}", en: "Switch to model: {name}" },
  "palette.convSub": { zh: "对话", en: "Conversation" },
  // ── Shortcuts ──
  "shortcut.closeTab": { zh: "关闭当前标签", en: "Close current tab" },
  "shortcut.nextTab": { zh: "切换标签", en: "Next tab" },
  "shortcut.prevTab": { zh: "切换标签（反向）", en: "Previous tab" },
  "shortcut.nextProvider": { zh: "下一个服务商", en: "Next provider" },
  "shortcut.prevProvider": { zh: "上一个服务商", en: "Previous provider" },
  "shortcut.nextSubModel": { zh: "下一个子模型", en: "Next sub-model" },
  "shortcut.prevSubModel": { zh: "上一个子模型", en: "Previous sub-model" },
  // ── 工作模式子模式(对话 / 工作)──
  "workSub.chat": { zh: "对话", en: "Chat" },
  "workSub.work": { zh: "工作", en: "Work" },
  // ── Nav（B0 路由表：只有现有文案对不上的面板才新增 key）──
  "nav.dashboard": { zh: "工作台", en: "Dashboard" },
  "nav.roleplay": { zh: "角色扮演", en: "Roleplay" },
  "nav.lorebook": { zh: "世界书", en: "Lorebook" },
  "nav.models": { zh: "模型与服务商", en: "Models & Providers" },
  // ── Nav / Shell（B1 新壳：六组标题、侧栏折叠、全局搜索）──
  "nav.brand": { zh: "回到工作台", en: "Back to dashboard" },
  "nav.search": { zh: "搜索或跳转", en: "Search or jump" },
  "nav.running": { zh: "运行中", en: "Running" },
  "nav.collapse": { zh: "收起侧栏", en: "Collapse sidebar" },
  "nav.expand": { zh: "展开侧栏", en: "Expand sidebar" },
  // ── 运行中任务（Topbar 指示 / StatusBar 中段）──
  "activity.teamRun": { zh: "团队运行中", en: "Team running" },
  "activity.streaming": { zh: "正在生成", en: "Generating" },
  // ── 工作台（dashboard）──
  "dashboard.subtitle": {
    zh: "继续上次的工作，或开始新的任务",
    en: "Pick up where you left off, or start something new",
  },
  "dashboard.recentChats": { zh: "继续上次", en: "Continue" },
  "dashboard.recentTeams": { zh: "最近团队", en: "Recent teams" },
  "dashboard.running": { zh: "运行中任务", en: "Running tasks" },
  "dashboard.quickCreate": { zh: "快捷新建", en: "Quick create" },
  "dashboard.noChats": { zh: "还没有对话", en: "No conversations yet" },
  "dashboard.noChatsHint": {
    zh: "新建一个对话开始；最近用过的会话会出现在这里。",
    en: "Start a conversation; the ones you used recently will show up here.",
  },
  "dashboard.noRunning": { zh: "没有运行中的任务", en: "No running tasks" },
  "dashboard.noRunningHint": {
    zh: "生成回复、团队运行或绘图启动时会显示在这里。",
    en: "Generating replies, team runs and drawing jobs will appear here.",
  },
  "dashboard.workers": { zh: "{n} 个子体", en: "{n} workers" },
  "dashboard.untitledChat": { zh: "未命名对话", en: "Untitled chat" },
  "dashboard.defaultTeamName": { zh: "新团队", en: "New team" },
  "dashboard.openSettings": { zh: "打开设置", en: "Open settings" },
  // ── App ──
  "app.loading": { zh: "加载中...", en: "Loading..." },
  "app.partialLoadFailed": {
    zh: "部分数据未能加载，可在日志中查看详情",
    en: "Some data failed to load — check the log for details",
  },
  // ── Error ──
  "error.title": { zh: "出错了", en: "Something went wrong" },
  "error.reload": { zh: "重新加载", en: "Reload" },
};
