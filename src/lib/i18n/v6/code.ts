// lib/i18n/v6/code.ts — 0.6.0 code 面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 key 不删）。
// 范围：src/panels/code/**（IDE 风格工作区：工作区/文件树/多标签编辑器/终端/输出/作业/变更/AI 编码助手）。
// 前缀 panel.code.* 与旧分片无冲突；键只增不删；zh-CN 默认、en 兜底。

export const codeV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板头 / 通用 ──
  "panel.code.loading": { zh: "加载中…", en: "Loading…" },
  "panel.code.kernel.title": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.code.kernel.starting": {
    zh: "内核正在启动或重启，稍候会自动恢复。",
    en: "The kernel is starting or restarting; the panel will recover automatically.",
  },
  "panel.code.kernel.failed": {
    zh: "内核已停止运行，请重启内核后重试。",
    en: "The kernel has stopped. Restart the kernel and try again.",
  },

  // ── 顶栏 ──
  "panel.code.topbar.label": { zh: "工作区顶栏", en: "Workspace top bar" },
  "panel.code.topbar.breadcrumb": { zh: "路径", en: "Path" },
  "panel.code.topbar.run": { zh: "运行", en: "Run" },
  "panel.code.topbar.runTitle": {
    zh: "让编码助手运行或检查当前文件",
    en: "Ask the coding assistant to run or check the current file",
  },
  "panel.code.topbar.runDisabledNoFile": {
    zh: "没有打开的文件",
    en: "No file is open",
  },
  "panel.code.topbar.runDisabledNoSession": {
    zh: "编码会话尚未就绪",
    en: "The coding session is not ready",
  },
  "panel.code.topbar.runPrompt": {
    zh: "请运行或检查当前文件 {path}，把命令输出与结论告诉我。",
    en: "Please run or check the current file {path} and tell me the command output and conclusion.",
  },
  "panel.code.topbar.permission": { zh: "权限预设", en: "Permission preset" },

  // ── 工作区切换 ──
  "panel.code.workspace.label": { zh: "工作区", en: "Workspace" },
  "panel.code.workspace.defaultTitle": { zh: "默认工作区", en: "Default workspace" },
  "panel.code.workspace.selectLabel": { zh: "切换工作区", en: "Switch workspace" },
  "panel.code.workspace.pathPlaceholder": {
    zh: "输入文件夹绝对路径（如 D:\\project）",
    en: "Absolute folder path (e.g. D:\\project)",
  },
  "panel.code.workspace.pathLabel": { zh: "工作区路径", en: "Workspace path" },
  "panel.code.workspace.add": { zh: "添加", en: "Add" },
  "panel.code.workspace.browse": { zh: "浏览…", en: "Browse…" },
  "panel.code.workspace.invalidPath": {
    zh: "请输入绝对路径",
    en: "Enter an absolute path",
  },
  "panel.code.workspace.files": { zh: "文件", en: "Files" },
  "panel.code.workspace.refresh": { zh: "刷新目录", en: "Refresh folder" },
  "panel.code.workspace.empty": { zh: "尚无工作区", en: "No workspace yet" },
  "panel.code.workspace.localBadge": { zh: "本地", en: "Local" },

  // ── 快速打开 ──
  "panel.code.quick.label": { zh: "快速打开", en: "Quick open" },
  "panel.code.quick.placeholder": {
    zh: "快速打开文件…（按文件名搜索）",
    en: "Quick open file… (search by name)",
  },
  "panel.code.quick.empty": { zh: "输入文件名搜索", en: "Type a file name to search" },
  "panel.code.quick.noResults": { zh: "没有匹配的文件", en: "No matching files" },
  "panel.code.quick.searching": { zh: "搜索中…", en: "Searching…" },
  "panel.code.quick.failed": { zh: "搜索失败：{message}", en: "Search failed: {message}" },
  "panel.code.quick.hint": {
    zh: "回车打开第一个结果，Esc 关闭",
    en: "Enter opens the first result, Esc closes",
  },

  // ── 文件树 ──
  "panel.code.tree.label": { zh: "文件树", en: "File tree" },
  "panel.code.tree.loading": { zh: "正在读取目录…", en: "Reading folder…" },
  "panel.code.tree.loadingShort": { zh: "加载中…", en: "Loading…" },
  "panel.code.tree.empty": { zh: "空目录", en: "Empty folder" },
  "panel.code.tree.error": { zh: "目录读取失败", en: "Failed to read folder" },
  "panel.code.tree.retry": { zh: "重试", en: "Retry" },
  "panel.code.tree.truncated": {
    zh: "条目过多，已截断显示",
    en: "Too many entries; the list is truncated",
  },
  "panel.code.tree.expand": { zh: "展开 {name}", en: "Expand {name}" },
  "panel.code.tree.collapse": { zh: "折叠 {name}", en: "Collapse {name}" },
  "panel.code.tree.changed": { zh: "已变更", en: "Changed" },

  // ── 编辑器 ──
  "panel.code.editor.tabsLabel": { zh: "打开的文件", en: "Open files" },
  "panel.code.editor.empty": { zh: "没有打开的文件", en: "No file open" },
  "panel.code.editor.emptyHint": {
    zh: "在左侧文件树或快速打开中选择文件。",
    en: "Pick a file in the file tree or quick open.",
  },
  "panel.code.editor.loading": { zh: "正在读取文件…", en: "Reading file…" },
  "panel.code.editor.error": { zh: "打开文件失败", en: "Failed to open file" },
  "panel.code.editor.save": { zh: "保存", en: "Save" },
  "panel.code.editor.saving": { zh: "保存中…", en: "Saving…" },
  "panel.code.editor.saveShortcut": { zh: "保存（Ctrl+S）", en: "Save (Ctrl+S)" },
  "panel.code.editor.unsaved": { zh: "未保存", en: "Unsaved" },
  "panel.code.editor.close": { zh: "关闭 {name}", en: "Close {name}" },
  "panel.code.editor.closeConfirm": {
    zh: "“{name}”有未保存的更改，关闭前要保存吗？",
    en: "“{name}” has unsaved changes. Save before closing?",
  },
  "panel.code.editor.closeSave": { zh: "保存并关闭", en: "Save and close" },
  "panel.code.editor.closeDiscard": { zh: "不保存并关闭", en: "Close without saving" },
  "panel.code.editor.closeCancel": { zh: "取消", en: "Cancel" },
  "panel.code.editor.externalChanged": {
    zh: "文件已被外部修改。",
    en: "The file was changed externally.",
  },
  "panel.code.editor.externalDeleted": {
    zh: "文件已被外部删除。",
    en: "The file was deleted externally.",
  },
  "panel.code.editor.reload": { zh: "重新加载", en: "Reload" },
  "panel.code.editor.ignore": { zh: "忽略", en: "Ignore" },
  "panel.code.editor.readOnlyTruncated": {
    zh: "文件过大，仅显示前 {lines} 行（只读）。",
    en: "File is large; showing the first {lines} lines only (read-only).",
  },
  "panel.code.editor.readOnlyBinary": {
    zh: "检测到二进制内容，已切换为只读。",
    en: "Binary content detected; opened read-only.",
  },
  "panel.code.editor.saveFailed": { zh: "保存失败", en: "Save failed" },
  "panel.code.editor.saveFailedHint": {
    zh: "宿主只允许写入应用数据目录内的文件；外部工作区请让编码助手写入。",
    en: "The host only writes inside the app data folder; for external workspaces ask the coding assistant to write.",
  },
  "panel.code.editor.path": { zh: "文件路径", en: "File path" },

  // ── 面板区 ──
  "panel.code.bottom.label": { zh: "面板区", en: "Bottom panel" },
  "panel.code.bottom.tabsLabel": { zh: "面板区标签", en: "Bottom panel tabs" },
  "panel.code.bottom.terminal": { zh: "终端", en: "Terminal" },
  "panel.code.bottom.output": { zh: "输出", en: "Output" },
  "panel.code.bottom.jobs": { zh: "作业", en: "Jobs" },
  "panel.code.bottom.changes": { zh: "变更", en: "Changes" },

  // ── 终端 ──
  "panel.code.terminal.new": { zh: "新建终端", en: "New terminal" },
  "panel.code.terminal.newTitle": { zh: "终端", en: "Terminal" },
  "panel.code.terminal.tabsLabel": { zh: "终端会话", en: "Terminal sessions" },
  "panel.code.terminal.empty": { zh: "还没有终端", en: "No terminal yet" },
  "panel.code.terminal.emptyHint": {
    zh: "点击“新建终端”启动一个 DSH 终端（输出只读）。",
    en: "Click “New terminal” to start a DSH terminal (read-only output).",
  },
  "panel.code.terminal.close": { zh: "关闭终端", en: "Close terminal" },
  "panel.code.terminal.readOnlyNote": {
    zh: "只读：当前内核客户端未暴露流上行通道，可在下方把命令交给编码助手执行。",
    en: "Read-only: the kernel client does not expose a stream uplink; hand commands to the coding assistant below.",
  },
  "panel.code.terminal.state.running": { zh: "运行中", en: "Running" },
  "panel.code.terminal.state.exited": { zh: "已退出", en: "Exited" },
  "panel.code.terminal.state.failed": { zh: "失败", en: "Failed" },
  "panel.code.terminal.state.creating": { zh: "创建中", en: "Creating" },
  "panel.code.terminal.state.closed": { zh: "已关闭", en: "Closed" },
  "panel.code.terminal.cmdPlaceholder": {
    zh: "输入命令，交给编码助手在终端执行…",
    en: "Type a command for the coding assistant to run…",
  },
  "panel.code.terminal.cmdLabel": { zh: "命令", en: "Command" },
  "panel.code.terminal.cmdRun": { zh: "交给助手运行", en: "Run via assistant" },
  "panel.code.terminal.cmdEmpty": { zh: "请输入命令", en: "Enter a command" },
  "panel.code.terminal.cmdPrompt": {
    zh: "请在终端中执行以下命令，并把输出结果告诉我：\n```\n{command}\n```",
    en: "Please run this command in the terminal and report the output:\n```\n{command}\n```",
  },
  "panel.code.terminal.shellHint": { zh: "shell：{name}", en: "shell: {name}" },
  "panel.code.terminal.noSession": {
    zh: "编码会话尚未就绪，无法创建终端",
    en: "The coding session is not ready; cannot create a terminal",
  },
  "panel.code.terminal.listFailed": {
    zh: "读取终端列表失败：{message}",
    en: "Failed to list terminals: {message}",
  },

  // ── 输出 ──
  "panel.code.output.empty": { zh: "暂无输出", en: "No output yet" },
  "panel.code.output.emptyHint": {
    zh: "打开文件、保存、终端与会话事件会记录在这里。",
    en: "File opens, saves, terminals and session events are logged here.",
  },
  "panel.code.output.listLabel": { zh: "输出日志", en: "Output log" },
  "panel.code.output.workspaceFollowFailed": {
    zh: "工作区订阅失败：{message}",
    en: "Workspace subscription failed: {message}",
  },
  "panel.code.output.workspaceSwitched": {
    zh: "已切换工作区：{path}",
    en: "Switched workspace: {path}",
  },
  "panel.code.output.workspaceAdded": {
    zh: "已添加工作区：{path}",
    en: "Added workspace: {path}",
  },
  "panel.code.output.sessionCreated": {
    zh: "已创建编码会话：{sessionId}",
    en: "Coding session created: {sessionId}",
  },
  "panel.code.output.sessionFailed": {
    zh: "创建编码会话失败：{message}",
    en: "Failed to create coding session: {message}",
  },
  "panel.code.output.fileOpened": { zh: "已打开 {path}", en: "Opened {path}" },
  "panel.code.output.fileOpenedFailed": {
    zh: "打开 {path} 失败：{message}",
    en: "Failed to open {path}: {message}",
  },
  "panel.code.output.fileSaved": { zh: "已保存 {path}", en: "Saved {path}" },
  "panel.code.output.fileSaveFailed": {
    zh: "保存 {path} 失败：{message}",
    en: "Failed to save {path}: {message}",
  },
  "panel.code.output.terminalCreated": { zh: "已创建终端 {id}", en: "Terminal created: {id}" },
  "panel.code.output.terminalFailed": {
    zh: "创建终端失败：{message}",
    en: "Failed to create terminal: {message}",
  },
  "panel.code.output.terminalClosed": { zh: "已关闭终端 {id}", en: "Terminal closed: {id}" },
  "panel.code.output.promptSent": { zh: "已发送给编码助手", en: "Sent to the coding assistant" },
  "panel.code.output.jobKilled": {
    zh: "已请求终止作业 {id}：{outcome}",
    en: "Requested job kill {id}: {outcome}",
  },
  "panel.code.output.jobKillFailed": {
    zh: "终止作业失败：{message}",
    en: "Failed to kill job: {message}",
  },
  "panel.code.output.externalChange": {
    zh: "检测到外部修改：{path}",
    en: "External change detected: {path}",
  },
  "panel.code.output.toolWrite": {
    zh: "助手改动文件：{path}",
    en: "Assistant touched file: {path}",
  },
  "panel.code.output.dirListingFailed": {
    zh: "读取目录失败：{message}",
    en: "Failed to read folder: {message}",
  },

  // ── 作业 ──
  "panel.code.jobs.empty": { zh: "没有后台作业", en: "No background jobs" },
  "panel.code.jobs.emptyHint": {
    zh: "编码助手的长命令转入后台后会显示在这里。",
    en: "Long-running commands moved to the background appear here.",
  },
  "panel.code.jobs.listLabel": { zh: "作业列表", en: "Job list" },
  "panel.code.jobs.open": { zh: "查看输出", en: "View output" },
  "panel.code.jobs.kill": { zh: "终止", en: "Kill" },
  "panel.code.jobs.killing": { zh: "终止中…", en: "Killing…" },
  "panel.code.jobs.outputTitle": { zh: "作业输出", en: "Job output" },
  "panel.code.jobs.outputEmpty": { zh: "该作业暂无输出", en: "No output for this job yet" },
  "panel.code.jobs.status.running": { zh: "运行中", en: "Running" },
  "panel.code.jobs.status.stopping": { zh: "终止中", en: "Stopping" },
  "panel.code.jobs.status.completed": { zh: "已完成", en: "Completed" },
  "panel.code.jobs.status.killed": { zh: "已终止", en: "Killed" },
  "panel.code.jobs.status.failed": { zh: "失败", en: "Failed" },
  "panel.code.jobs.status.unknown": { zh: "未知", en: "Unknown" },

  // ── 变更列表 ──
  "panel.code.changes.empty": { zh: "暂无变更", en: "No changes yet" },
  "panel.code.changes.emptyHint": {
    zh: "编辑器保存或助手写文件后，变更会列在这里。",
    en: "Editor saves and assistant file writes are listed here.",
  },
  "panel.code.changes.listLabel": { zh: "变更列表", en: "Change list" },
  "panel.code.changes.source.editor": { zh: "编辑器", en: "Editor" },
  "panel.code.changes.source.ai": { zh: "助手", en: "Assistant" },
  "panel.code.changes.source.watch": { zh: "外部", en: "External" },
  "panel.code.changes.kind.changed": { zh: "已变更", en: "Changed" },
  "panel.code.changes.kind.saved": { zh: "已保存", en: "Saved" },
  "panel.code.changes.kind.deleted": { zh: "已删除", en: "Deleted" },
  "panel.code.changes.kind.ai": { zh: "助手写入", en: "Assistant write" },
  "panel.code.changes.open": { zh: "打开 {path}", en: "Open {path}" },

  // ── AI 编码助手 ──
  "panel.code.assistant.title": { zh: "编码助手", en: "Coding assistant" },
  "panel.code.assistant.preset": { zh: "预设", en: "Preset" },
  "panel.code.assistant.model": { zh: "模型", en: "Model" },
  "panel.code.assistant.modelPlaceholder": { zh: "选择模型", en: "Choose a model" },
  "panel.code.assistant.permission": { zh: "权限", en: "Permission" },
  "panel.code.assistant.status.idle": { zh: "空闲", en: "Idle" },
  "panel.code.assistant.status.running": { zh: "执行中", en: "Running" },
  "panel.code.assistant.status.loading": { zh: "载入会话…", en: "Loading session…" },
  "panel.code.assistant.status.error": { zh: "会话异常", en: "Session error" },
  "panel.code.assistant.status.unavailable": { zh: "未就绪", en: "Not ready" },
  "panel.code.assistant.empty": {
    zh: "让编码助手帮你改代码",
    en: "Let the assistant edit code with you",
  },
  "panel.code.assistant.emptyHint": {
    zh: "例如：“读这个仓库，修这个 bug，并加测试”。写文件或执行命令前会请求审批。",
    en: "For example: “read this repo, fix this bug, and add tests”. File writes and commands ask for approval first.",
  },
  "panel.code.assistant.loading": { zh: "正在载入会话…", en: "Loading session…" },
  "panel.code.assistant.error": { zh: "会话加载失败", en: "Failed to load session" },
  "panel.code.assistant.retry": { zh: "重试", en: "Retry" },
  "panel.code.assistant.pendingTitle": {
    zh: "待处理请求（{count}）",
    en: "Pending requests ({count})",
  },
  "panel.code.assistant.questionTitle": { zh: "助手的提问", en: "Assistant question" },
  "panel.code.assistant.questionProgress": {
    zh: "已回答 {done}/{total}",
    en: "{done}/{total} answered",
  },
  "panel.code.assistant.approvalFailed": {
    zh: "回执失败：{message}",
    en: "Failed to respond: {message}",
  },
  "panel.code.assistant.questionFailed": {
    zh: "提交回答失败：{message}",
    en: "Failed to submit answer: {message}",
  },
  "panel.code.assistant.toolArgs": { zh: "参数", en: "Arguments" },
  "panel.code.assistant.toolResult": { zh: "结果", en: "Result" },
  "panel.code.assistant.toolExpand": { zh: "展开", en: "Expand" },
  "panel.code.assistant.toolCollapse": { zh: "折叠", en: "Collapse" },
  "panel.code.assistant.reasoning": { zh: "思考过程", en: "Reasoning" },
  "panel.code.assistant.diffTitle": { zh: "变更预览：{path}", en: "Change preview: {path}" },
  "panel.code.assistant.diffLoading": { zh: "正在准备变更预览…", en: "Preparing change preview…" },
  "panel.code.assistant.diffUnavailable": {
    zh: "无法读取原文件，仅显示新内容预览。",
    en: "Could not read the original file; showing the new content only.",
  },
  "panel.code.assistant.composerPlaceholder": {
    zh: "告诉编码助手要做什么…",
    en: "Tell the coding assistant what to do…",
  },
  "panel.code.assistant.composerLabel": { zh: "消息", en: "Message" },
  "panel.code.assistant.send": { zh: "发送", en: "Send" },
  "panel.code.assistant.sending": { zh: "发送中…", en: "Sending…" },
  "panel.code.assistant.stop": { zh: "停止", en: "Stop" },
  "panel.code.assistant.attachFile": { zh: "附当前文件", en: "Attach current file" },
  "panel.code.assistant.attachFileTitle": {
    zh: "发送时附带当前编辑器文件内容",
    en: "Include the current editor file content when sending",
  },
  "panel.code.assistant.attached": { zh: "已附带 {path}", en: "Attached {path}" },
  "panel.code.assistant.quickLabel": { zh: "快捷指令", en: "Quick actions" },
  "panel.code.assistant.quick.explain": { zh: "解释", en: "Explain" },
  "panel.code.assistant.quick.refactor": { zh: "重构", en: "Refactor" },
  "panel.code.assistant.quick.test": { zh: "写测试", en: "Write tests" },
  "panel.code.assistant.quick.explainPrompt": {
    zh: "请解释当前文件 {path} 的作用、结构与关键逻辑。",
    en: "Please explain what the current file {path} does, its structure and key logic.",
  },
  "panel.code.assistant.quick.refactorPrompt": {
    zh: "请重构当前文件 {path}，保持行为不变并说明改动。",
    en: "Please refactor the current file {path}, keeping behaviour unchanged and explaining the changes.",
  },
  "panel.code.assistant.quick.testPrompt": {
    zh: "请为当前文件 {path} 编写单元测试。",
    en: "Please write unit tests for the current file {path}.",
  },
  "panel.code.assistant.fileContextLabel": { zh: "当前文件：{path}", en: "Current file: {path}" },
  "panel.code.assistant.fileContextTruncated": {
    zh: "…（已截断，共 {chars} 字符）",
    en: "… (truncated, {chars} characters total)",
  },
  "panel.code.assistant.approvedLog": {
    zh: "已批准工具调用：{tool}",
    en: "Approved tool call: {tool}",
  },
  "panel.code.assistant.deniedLog": {
    zh: "已拒绝工具调用：{tool}",
    en: "Denied tool call: {tool}",
  },
  "panel.code.assistant.permissionFailed": {
    zh: "切换权限预设失败：{message}",
    en: "Failed to switch permission preset: {message}",
  },
  "panel.code.assistant.modelFailed": {
    zh: "切换模型失败：{message}",
    en: "Failed to switch model: {message}",
  },
  "panel.code.assistant.noSession": {
    zh: "编码会话尚未就绪",
    en: "The coding session is not ready",
  },
  "panel.code.assistant.role.user": { zh: "你", en: "You" },
  "panel.code.assistant.role.assistant": { zh: "助手", en: "Assistant" },
  "panel.code.assistant.role.tool": { zh: "工具", en: "Tool" },
  "panel.code.assistant.role.system": { zh: "系统", en: "System" },
  "panel.code.assistant.role.command": { zh: "命令", en: "Command" },
  "panel.code.assistant.dismiss": { zh: "关闭", en: "Dismiss" },
  "panel.code.assistant.interrupted": { zh: "已中断", en: "Interrupted" },
};
