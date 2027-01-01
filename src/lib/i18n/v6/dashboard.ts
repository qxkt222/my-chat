// lib/i18n/v6/dashboard.ts — 0.6.0 dashboard 面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 key 不删）。
// 范围：src/panels/dashboard/**（widget 注册表：继续上次 / 最近团队 / 运行中任务 / 快捷新建 /
// 今日日程 / 最近笔记 / 伙伴问候）。前缀 panel.dashboard.* 与旧分片无冲突；键只增不删。

export const dashboardV6Messages: Record<string, { zh: string; en: string }> = {
  "panel.dashboard.title": { zh: "工作台", en: "Home" },
  "panel.dashboard.subtitle": {
    zh: "继续上次的工作，或看看今天有什么",
    en: "Pick up where you left off, or see what's on today",
  },
  "panel.dashboard.refresh": { zh: "刷新", en: "Refresh" },
  "panel.dashboard.refreshing": { zh: "刷新中…", en: "Refreshing…" },
  "panel.dashboard.loading": { zh: "正在加载工作台…", en: "Loading dashboard…" },
  "panel.dashboard.degraded": {
    zh: "内核未就绪，部分数据暂不可用；快捷入口仍可使用",
    en: "Kernel not ready — some data is unavailable; quick actions still work",
  },
  "panel.dashboard.retry": { zh: "重试", en: "Retry" },
  "panel.dashboard.widget.unknown": { zh: "插件组件", en: "Plugin widget" },
  "panel.dashboard.widget.unknownHint": {
    zh: "由插件提供的工作台组件",
    en: "A dashboard widget provided by a plugin",
  },
  "panel.dashboard.widget.error": { zh: "暂时无法加载", en: "Temporarily unavailable" },
  "panel.dashboard.widget.continue": { zh: "继续上次", en: "Continue" },
  "panel.dashboard.widget.running": { zh: "运行中任务", en: "Running tasks" },
  "panel.dashboard.widget.todaySchedule": { zh: "今日日程", en: "Today's schedule" },
  "panel.dashboard.widget.recentNotes": { zh: "最近笔记", en: "Recent notes" },
  "panel.dashboard.widget.companion": { zh: "伙伴问候", en: "Companion" },
  "panel.dashboard.widget.recentTeams": { zh: "最近团队", en: "Recent teams" },
  "panel.dashboard.widget.quickCreate": { zh: "快捷新建", en: "Quick create" },

  // ── 继续上次 ──
  "panel.dashboard.continue.empty": { zh: "还没有对话", en: "No conversations yet" },
  "panel.dashboard.continue.emptyHint": {
    zh: "开始一次新对话，记录你的想法",
    en: "Start a new chat to capture your ideas",
  },
  "panel.dashboard.continue.untitled": { zh: "未命名对话", en: "Untitled chat" },
  "panel.dashboard.continue.start": { zh: "新建对话", en: "New chat" },
  "panel.dashboard.continue.running": { zh: "运行中", en: "Running" },
  "panel.dashboard.continue.open": { zh: "继续会话 {title}", en: "Continue {title}" },

  // ── 最近团队 ──
  "panel.dashboard.teams.empty": { zh: "还没有团队", en: "No teams yet" },
  "panel.dashboard.teams.emptyHint": {
    zh: "把多个代理组成团队，分工完成目标",
    en: "Assemble agents into a team to split the work",
  },
  "panel.dashboard.teams.create": { zh: "新建团队", en: "New team" },
  "panel.dashboard.teams.members": { zh: "{n} 名成员", en: "{n} members" },
  "panel.dashboard.teams.open": { zh: "打开团队 {name}", en: "Open team {name}" },

  // ── 运行中任务 ──
  "panel.dashboard.running.empty": { zh: "没有运行中的任务", en: "Nothing running" },
  "panel.dashboard.running.emptyHint": {
    zh: "有会话、后台作业或工作流运行时，会显示在这里",
    en: "Running sessions, background jobs and workflow runs appear here",
  },
  "panel.dashboard.running.session": { zh: "会话运行中", en: "Session running" },
  "panel.dashboard.running.job": { zh: "后台作业", en: "Background job" },
  "panel.dashboard.running.workflow": { zh: "工作流", en: "Workflow" },
  "panel.dashboard.running.unknown": { zh: "进行中", en: "In progress" },

  // ── 快捷新建 ──
  "panel.dashboard.quick.chat": { zh: "新建对话", en: "New chat" },
  "panel.dashboard.quick.notes": { zh: "新建笔记", en: "New note" },
  "panel.dashboard.quick.todo": { zh: "新建待办", en: "New task" },
  "panel.dashboard.quick.team": { zh: "新建团队", en: "New team" },
  "panel.dashboard.quick.draw": { zh: "打开绘图", en: "Open Draw" },
  "panel.dashboard.quick.settings": { zh: "打开设置", en: "Open Settings" },

  // ── 今日日程 ──
  "panel.dashboard.schedule.empty": { zh: "今天没有日程", en: "Nothing scheduled today" },
  "panel.dashboard.schedule.emptyHint": {
    zh: "在日程待办里添加带时间的任务或提醒",
    en: "Add timed tasks or reminders in Planner",
  },
  "panel.dashboard.schedule.open": { zh: "打开日程待办", en: "Open Planner" },
  "panel.dashboard.schedule.today": { zh: "今天", en: "Today" },
  "panel.dashboard.schedule.kind.daily": { zh: "每天", en: "Daily" },
  "panel.dashboard.schedule.kind.weekly": { zh: "每周", en: "Weekly" },
  "panel.dashboard.schedule.kind.cron": { zh: "定时", en: "Cron" },
  "panel.dashboard.schedule.kind.every": { zh: "间隔重复", en: "Repeating" },
  "panel.dashboard.schedule.kind.rrule": { zh: "重复", en: "Recurring" },
  "panel.dashboard.schedule.kind.at": { zh: "一次性", en: "One-time" },
  "panel.dashboard.schedule.kind.after": { zh: "一次性", en: "One-time" },
  "panel.dashboard.schedule.kind.other": { zh: "日程", en: "Schedule" },
  "panel.dashboard.schedule.noTime": { zh: "全天", en: "Any time" },

  // ── 最近笔记 ──
  "panel.dashboard.notes.empty": { zh: "还没有笔记", en: "No notes yet" },
  "panel.dashboard.notes.emptyHint": {
    zh: "随手记下一闪而过的想法",
    en: "Jot down a quick thought",
  },
  "panel.dashboard.notes.create": { zh: "新建笔记", en: "New note" },
  "panel.dashboard.notes.untitled": { zh: "未命名笔记", en: "Untitled note" },
  "panel.dashboard.notes.pinned": { zh: "置顶", en: "Pinned" },
  "panel.dashboard.notes.open": { zh: "打开笔记 {title}", en: "Open note {title}" },

  // ── 伙伴问候 ──
  "panel.dashboard.companion.empty": { zh: "还没有 AI 伙伴", en: "No companion yet" },
  "panel.dashboard.companion.emptyHint": {
    zh: "创建一位伙伴，让它每天陪你聊聊",
    en: "Create a companion to check in with you",
  },
  "panel.dashboard.companion.create": { zh: "去创建伙伴", en: "Create companion" },
  "panel.dashboard.companion.line": {
    zh: "{name} · {level} · 此刻心情：{emotion}",
    en: "{name} · {level} · Feeling: {emotion}",
  },
  "panel.dashboard.companion.say": { zh: "打个招呼", en: "Say hi" },
  "panel.dashboard.companion.unknownEmotion": { zh: "平静", en: "Calm" },
  "panel.dashboard.companion.unknownLevel": { zh: "初识", en: "New friend" },
  "panel.dashboard.companion.open": { zh: "去找 {name} 聊聊", en: "Chat with {name}" },
};
