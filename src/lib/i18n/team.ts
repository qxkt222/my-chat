// 团队工作区文案。key 统一 `team.` 前缀。

export const teamMessages: Record<string, Record<string, string>> = {
  "team.title": { zh: "团队", en: "Team" },
  "team.newTeam": { zh: "新建团队", en: "New team" },
  "team.teamName": { zh: "团队名称", en: "Team name" },
  "team.noTeams": { zh: "还没有团队", en: "No teams yet" },
  "team.noTeamsHint": {
    zh: "新建一个团队，先给经理选模型，再添加子智能体。",
    en: "Create a team: pick a model for the manager, then add workers.",
  },
  "team.manager": { zh: "经理", en: "Manager" },
  "team.managerHint": {
    zh: "经理只负责理解你的话和派活，自己不干活。",
    en: "The manager only parses your request and delegates; it does no work itself.",
  },
  "team.workers": { zh: "子智能体", en: "Workers" },
  "team.addWorker": { zh: "添加子智能体", en: "Add worker" },
  "team.editWorker": { zh: "编辑子智能体", en: "Edit worker" },
  "team.deleteWorker": { zh: "删除", en: "Delete" },
  "team.emptyWorkers": {
    zh: "还没有子智能体。经理至少需要一个才能干活。",
    en: "No workers yet. The manager needs at least one.",
  },
  "team.persistent": { zh: "常驻", en: "Persistent" },
  "team.temporary": { zh: "一次性", en: "One-shot" },

  "team.placeholder": {
    zh: "告诉经理你要什么，它会自己拆活派人……",
    en: "Tell the manager what you need; it will split the work and delegate…",
  },
  "team.send": { zh: "发送", en: "Send" },
  "team.stop": { zh: "停止", en: "Stop" },
  "team.emptyChat": {
    zh: "跟经理说一句话开始。子智能体你看不到，展开卡片可以查看它们的产出。",
    en: "Say something to start. Workers stay hidden; expand a card to see their output.",
  },

  "team.workerRunning": { zh: "正在执行", en: "Running" },
  "team.workerSuccess": { zh: "完成", en: "Done" },
  "team.workerPartial": { zh: "部分完成", en: "Partial" },
  "team.workerFailed": { zh: "失败", en: "Failed" },
  "team.steps": { zh: "{n} 步", en: "{n} steps" },
  "team.tokens": { zh: "{n} tokens", en: "{n} tokens" },
  "team.expandDetail": { zh: "展开详情", en: "Show detail" },
  "team.collapseDetail": { zh: "收起详情", en: "Hide detail" },
  "team.task": { zh: "任务", en: "Task" },
  "team.execution": { zh: "执行过程", en: "Execution" },
  "team.toolArgs": { zh: "参数", en: "Arguments" },
  "team.toolResult": { zh: "结果", en: "Result" },
  "team.toolPending": { zh: "执行中", en: "Running" },
  "team.toolFailed": { zh: "调用失败", en: "Call failed" },
  "team.summary": { zh: "产出", en: "Output" },
  "team.missing": { zh: "缺少：{items}", en: "Missing: {items}" },
  "team.stoppedByStepLimit": {
    zh: "已达到步数上限，本轮提前停止。",
    en: "Stopped early: step limit reached.",
  },
  "team.stoppedByBudget": {
    zh: "已达到 token 预算，本轮提前停止。",
    en: "Stopped early: token budget reached.",
  },
  "team.stoppedByTimeout": {
    zh: "已超时，本轮提前停止。",
    en: "Stopped early: timed out.",
  },
  "team.stoppedByLoop": {
    zh: "检测到循环，本轮提前停止。",
    en: "Stopped early: loop detected.",
  },

  "team.proposalTitle": {
    zh: "经理建议转正子智能体「{name}」",
    en: 'Manager suggests keeping "{name}" permanently',
  },
  "team.proposalReason": { zh: "理由：{reason}", en: "Reason: {reason}" },
  "team.proposalAccept": { zh: "同意", en: "Accept" },
  "team.proposalReject": { zh: "不用", en: "No" },

  "team.field.name": { zh: "名字", en: "Name" },
  "team.field.description": {
    zh: "能力描述（经理据此决定派什么活）",
    en: "Capability description (the manager uses this to delegate)",
  },
  "team.field.prompt": { zh: "人设 / 额外设定", en: "Persona / extra instructions" },
  "team.field.model": { zh: "模型（留空跟随经理）", en: "Model (empty = follow manager)" },
  "team.field.tools": { zh: "可用的 MCP 工具", en: "Allowed MCP tools" },
  "team.field.toolsHint": {
    zh: "一个都不勾选的话，这个子智能体只能靠自己的知识回答。",
    en: "If nothing is checked, this worker can only answer from its own knowledge.",
  },
  "team.field.budget": { zh: "运行预算", en: "Run budget" },
  "team.field.maxTokens": { zh: "token 上限", en: "Token limit" },
  "team.field.maxSteps": { zh: "步数上限", en: "Step limit" },
  "team.field.timeout": { zh: "超时（秒）", en: "Timeout (s)" },

  "team.save": { zh: "保存", en: "Save" },
  "team.cancel": { zh: "取消", en: "Cancel" },
  "team.delete": { zh: "删除", en: "Delete" },
  "team.noModels": {
    zh: "还没有配置任何模型，先去设置里加一个。",
    en: "No models configured yet. Add one in Settings first.",
  },
  "team.managerModelMissing": {
    zh: "经理还没有选模型，点「经理」设置。",
    en: "The manager has no model yet. Click Manager to set one.",
  },
  "team.loadFailed": { zh: "加载团队失败：{error}", en: "Failed to load teams: {error}" },
  "team.saveFailed": { zh: "保存失败：{error}", en: "Save failed: {error}" },

  "team.collapseAside": { zh: "收起配置栏", en: "Collapse settings panel" },
  "team.expandAside": { zh: "展开配置栏", en: "Expand settings panel" },
  "team.disabled": { zh: "已禁用", en: "Disabled" },
  "team.enabledToggle": {
    zh: "启用或禁用子智能体「{name}」",
    en: 'Enable or disable worker "{name}"',
  },
  "team.deleteTeamConfirm": {
    zh: "确定删除团队「{name}」？此操作不可撤销。",
    en: 'Delete team "{name}"? This cannot be undone.',
  },
  "team.deleteWorkerConfirm": {
    zh: "确定删除子智能体「{name}」？此操作不可撤销。",
    en: 'Delete worker "{name}"? This cannot be undone.',
  },
  "team.serverDisabled": { zh: "已禁用", en: "Disabled" },

  "team.field.skills": { zh: "技能", en: "Skills" },
  "team.field.skillsEmpty": {
    zh: "还没有技能，去 设置 → 技能 里创建",
    en: "No skills yet. Create one in Settings → Skills.",
  },
  "team.field.toolSearch": { zh: "搜索工具名…", en: "Search tool names…" },
  "team.field.noToolMatch": { zh: "没有匹配的工具", en: "No matching tools" },
  "team.field.peers": { zh: "可联系的子体", en: "Reachable workers" },
  "team.field.peersEmpty": { zh: "没有其他子体", en: "No other workers" },
  "team.field.peersHint": {
    zh: "选中的子体可以被它主动提问。不选 = 只能对经理汇报。",
    en: "Selected workers can be asked directly. None selected = report to the manager only.",
  },
};
