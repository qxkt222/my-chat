// lib/i18n/v6/simulate.ts — 0.6.0 推演面板（simulate）文案分片（FC-15；key 前缀 panel.simulate.*，只增不删）。
// 归属：W8-C。zh-CN 默认、en 兜底；与旧 `sim.*`（tavern.ts）key 不重叠——旧面板 key 原样保留。
// 接线：`src/lib/i18n/index.ts` 需 `import { simulateV6Messages } from "./v6/simulate"` 并展开进 translations
// （共享文件，由 W8 收尾 owner 统一合入；面板内 `i18n.ts` 在未注册时自带回退查询，接线前后均可用）。

export const simulateV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 通用 ──
  "panel.simulate.title": { zh: "推演", en: "Simulation" },
  "panel.simulate.subtitle": {
    zh: "回合推演、世界状态与时间线",
    en: "Turn-based simulation with world state and timeline",
  },
  "panel.simulate.loading": { zh: "正在加载推演…", en: "Loading simulations…" },
  "panel.simulate.action.save": { zh: "保存", en: "Save" },
  "panel.simulate.action.cancel": { zh: "取消", en: "Cancel" },
  "panel.simulate.action.close": { zh: "关闭", en: "Close" },
  "panel.simulate.action.delete": { zh: "删除", en: "Delete" },
  "panel.simulate.action.retry": { zh: "重试", en: "Retry" },
  "panel.simulate.action.creating": { zh: "创建中…", en: "Creating…" },
  "panel.simulate.action.saving": { zh: "保存中…", en: "Saving…" },
  "panel.simulate.action.syncing": { zh: "同步中…", en: "Syncing…" },

  // ── 侧栏 ──
  "panel.simulate.sidebar.label": { zh: "推演会话列表", en: "Simulation conversations" },
  "panel.simulate.sidebar.new": { zh: "新建推演", en: "New simulation" },
  "panel.simulate.sidebar.search": { zh: "搜索推演会话…", en: "Search simulations…" },
  "panel.simulate.sidebar.searchLabel": { zh: "搜索推演", en: "Search simulations" },
  "panel.simulate.sidebar.empty": { zh: "还没有推演会话", en: "No simulations yet" },
  "panel.simulate.sidebar.emptyHint": {
    zh: "点「新建推演」开始世界演化",
    en: "Create a simulation to start evolving a world",
  },
  "panel.simulate.sidebar.collapse": { zh: "收起推演侧栏", en: "Collapse sidebar" },
  "panel.simulate.sidebar.expand": { zh: "展开推演侧栏", en: "Expand sidebar" },
  "panel.simulate.sidebar.groupLabel": { zh: "{type}（{count}）", en: "{type} ({count})" },
  "panel.simulate.sidebar.noMatch": { zh: "没有匹配的推演", en: "No matching simulations" },
  "panel.simulate.archivedTag": { zh: "已归档", en: "Archived" },

  // ── 删除确认 ──
  "panel.simulate.delete.title": { zh: "删除推演", en: "Delete simulation" },
  "panel.simulate.delete.body": {
    zh: "确定删除「{title}」？推演元数据会被移除，对话日志保留在内核会话库中。",
    en: 'Delete "{title}"? Simulation metadata is removed; the conversation log stays in the kernel session store.',
  },
  "panel.simulate.delete.confirm": { zh: "确认删除", en: "Delete" },

  // ── 类型 ──
  "panel.simulate.type.story": { zh: "剧情推演", en: "Story" },
  "panel.simulate.type.sandbox": { zh: "世界沙盒", en: "World sandbox" },
  "panel.simulate.type.tactical": { zh: "战术行动", en: "Tactical" },
  "panel.simulate.typeDesc.story": {
    zh: "以剧情推进为主、回合制互动叙事；AI 扮演叙述者与所有配角。",
    en: "Turn-based interactive narrative; the AI narrates and plays every supporting character.",
  },
  "panel.simulate.typeDesc.sandbox": {
    zh: "世界随时间自主演化，适合经营与探索；可按时间步进或自动连续推演。",
    en: "A world that evolves on its own over time; step by time span or run automatically.",
  },
  "panel.simulate.typeDesc.tactical": {
    zh: "强调规则与数值裁定，带结构化状态表与掷骰判定。",
    en: "Rules and numeric adjudication with a structured state table and dice rolls.",
  },

  // ── 枚举标签 ──
  "panel.simulate.stateMode.text": { zh: "轻状态·状态文本", en: "Light — state text" },
  "panel.simulate.stateMode.table": { zh: "重状态·结构化表", en: "Heavy — state table" },
  "panel.simulate.stateMode.none": { zh: "纯叙事不跟踪", en: "None — narrative only" },
  "panel.simulate.pacing.turn": { zh: "回合制+可连续", en: "Turn-based + auto" },
  "panel.simulate.pacing.time": { zh: "时间步进", en: "Time-step" },
  "panel.simulate.pacing.auto": { zh: "自动连续推演", en: "Auto-run" },
  "panel.simulate.stateUpdate.every": { zh: "每轮自动更新", en: "Every turn" },
  "panel.simulate.stateUpdate.lazy": {
    zh: "惰性（手动 / 每 5 轮）",
    en: "Lazy (manual / 5 turns)",
  },
  "panel.simulate.stateUpdate.inline": { zh: "内嵌解析（省 token）", en: "Inline parse (cheap)" },

  // ── 新建推演 ──
  "panel.simulate.newModal.title": { zh: "新建推演", en: "New simulation" },
  "panel.simulate.newModal.subtitle": {
    zh: "选择推演形态，填写世界观设定",
    en: "Pick a simulation type and describe the world",
  },
  "panel.simulate.newModal.setupLabel": {
    zh: "世界观 / 背景 / 规则设定",
    en: "World setup / background / rules",
  },
  "panel.simulate.newModal.setupPlaceholder": {
    zh: "描述世界背景、势力、规则与初始局面（可留空，后续在推演中建立）…",
    en: "Describe the world, factions, rules and starting situation (optional)…",
  },
  "panel.simulate.newModal.advanced": { zh: "高级选项", en: "Advanced" },
  "panel.simulate.newModal.stateMode": { zh: "状态跟踪", en: "State tracking" },
  "panel.simulate.newModal.pacing": { zh: "推演节奏", en: "Pacing" },
  "panel.simulate.newModal.stateUpdate": { zh: "状态更新策略", en: "State update" },
  "panel.simulate.newModal.autoRounds": { zh: "自动推演轮数", en: "Auto rounds" },
  "panel.simulate.newModal.saveDefault": {
    zh: "设为新建推演的默认配置",
    en: "Use as defaults for new simulations",
  },
  "panel.simulate.newModal.create": { zh: "创建推演", en: "Create" },
  "panel.simulate.newModal.createFailed": { zh: "创建推演失败", en: "Failed to create simulation" },

  // ── 主区 ──
  "panel.simulate.welcome.title": { zh: "欢迎来到推演室", en: "Welcome to the simulation room" },
  "panel.simulate.welcome.hint": {
    zh: "新建一次推演，或从左侧选择一个已有推演开始。",
    en: "Create a simulation or pick an existing one from the sidebar.",
  },
  "panel.simulate.welcome.new": { zh: "新建推演", en: "New simulation" },
  "panel.simulate.time.label": { zh: "当前时间", en: "Current time" },
  "panel.simulate.topbar.config": { zh: "推演配置", en: "Simulation settings" },
  "panel.simulate.topbar.toggleState": { zh: "世界状态面板", en: "World state panel" },
  "panel.simulate.topbar.toggleTimeline": { zh: "时间线面板", en: "Timeline panel" },
  "panel.simulate.topbar.observer": { zh: "旁观模式", en: "Observer mode" },
  "panel.simulate.topbar.observerHint": {
    zh: "旁观模式：AI 自主推进世界演化，玩家只观察",
    en: "Observer mode: the AI advances the world on its own; you just watch",
  },
  "panel.simulate.topbar.sync": { zh: "同步状态", en: "Sync state" },
  "panel.simulate.topbar.syncHint": {
    zh: "从最近一条推演回复中提取【状态】/【状态表】/时间线标记并写回（无标记则仅清除待同步标记）",
    en: "Extract 【状态】/【状态表】/timeline markers from the latest reply and write them back (no markers = just clear the pending flag)",
  },

  // ── 待处理标记 ──
  "panel.simulate.due.state": { zh: "状态待同步", en: "State sync due" },
  "panel.simulate.due.anchor": { zh: "回锚待处理", en: "Anchor due" },
  "panel.simulate.due.summary": { zh: "摘要待处理", en: "Summary due" },
  "panel.simulate.due.editHint": {
    zh: "在推演配置中编辑并保存后自动清除",
    en: "Edit and save in simulation settings to clear",
  },
  "panel.simulate.sync.done": {
    zh: "已从最近回复同步世界状态",
    en: "World state synced from the latest reply",
  },
  "panel.simulate.sync.doneNoMarker": {
    zh: "未在最近回复中发现状态标记，已清除待同步标记；可在状态面板手动编辑",
    en: "No state markers found in the latest reply; pending-sync flag cleared. You can edit state manually.",
  },

  // ── 世界状态 / 时间线面板 ──
  "panel.simulate.state.title": { zh: "世界状态", en: "World state" },
  "panel.simulate.state.worldStatePlaceholder": { zh: "当前世界状态…", en: "Current world state…" },
  "panel.simulate.state.save": { zh: "保存状态", en: "Save state" },
  "panel.simulate.state.tableKey": { zh: "键（势力 / 资源）", en: "Key (faction / resource)" },
  "panel.simulate.state.tableValue": { zh: "值", en: "Value" },
  "panel.simulate.state.tableAdd": { zh: "添加行", en: "Add row" },
  "panel.simulate.state.tableRemove": { zh: "删除该行", en: "Remove row" },
  "panel.simulate.state.tableEmpty": {
    zh: "状态表为空，点「添加行」录入键值。",
    en: "The state table is empty; add a row to start.",
  },
  "panel.simulate.state.none": {
    zh: "纯叙事模式：不跟踪世界状态",
    en: "Narrative-only mode: no state tracking",
  },
  "panel.simulate.timeline.title": { zh: "事件时间线", en: "Timeline" },
  "panel.simulate.timeline.empty": { zh: "暂无事件记录", en: "No events yet" },
  "panel.simulate.timeline.time": { zh: "时间", en: "Time" },
  "panel.simulate.timeline.event": { zh: "事件…", en: "Event…" },
  "panel.simulate.timeline.add": { zh: "添加事件", en: "Add event" },
  "panel.simulate.timeline.remove": { zh: "删除该事件", en: "Remove event" },
  "panel.simulate.timeline.kind.milestone": { zh: "里程碑", en: "Milestone" },
  "panel.simulate.timeline.kind.log": { zh: "日志", en: "Log" },

  // ── 推演配置 ──
  "panel.simulate.config.title": { zh: "推演配置", en: "Simulation settings" },
  "panel.simulate.config.setup": { zh: "世界观 / 规则设定", en: "World setup / rules" },
  "panel.simulate.config.stateMode": { zh: "状态跟踪", en: "State tracking" },
  "panel.simulate.config.pacing": { zh: "推演节奏", en: "Pacing" },
  "panel.simulate.config.stateUpdate": { zh: "状态更新策略", en: "State update" },
  "panel.simulate.config.autoRounds": { zh: "自动推演轮数（1–10）", en: "Auto rounds (1–10)" },
  "panel.simulate.config.pinned": {
    zh: "钉住区（关键承诺 / 伏笔）",
    en: "Pinned (promises / foreshadowing)",
  },
  "panel.simulate.config.pinnedPlaceholder": {
    zh: "钉入常驻上下文，每轮都会携带…",
    en: "Always carried in context every turn…",
  },
  "panel.simulate.config.note": {
    zh: "作者注（近端控制）",
    en: "Author's note (near-prompt control)",
  },
  "panel.simulate.config.notePlaceholder": {
    zh: "靠近生成处的短程指令…",
    en: "Short steering instruction close to generation…",
  },
  "panel.simulate.config.summary": { zh: "对话摘要", en: "Conversation summary" },
  "panel.simulate.config.summaryPlaceholder": {
    zh: "记忆卡摘要（注入在状态块之后）…",
    en: "Memory-card summary (injected after the state block)…",
  },
  "panel.simulate.config.anchor": {
    zh: "既定事实锚点（防漂移）",
    en: "Established-facts anchor (anti-drift)",
  },
  "panel.simulate.config.anchorPlaceholder": {
    zh: "已经确立、不应被推翻的事实清单…",
    en: "Facts already established that must not be overturned…",
  },
  "panel.simulate.config.observer": { zh: "旁观模式", en: "Observer mode" },
  "panel.simulate.config.dueNote": {
    zh: "保存配置会清除已标记的回锚 / 摘要待处理项（记账到当前消息数）",
    en: "Saving clears pending anchor / summary flags (accounted at the current message count)",
  },
  "panel.simulate.config.saved": { zh: "推演配置已保存", en: "Simulation settings saved" },

  // ── 消息区 ──
  "panel.simulate.role.user": { zh: "玩家", en: "Player" },
  "panel.simulate.role.assistant": { zh: "推演", en: "Narrator" },
  "panel.simulate.messages.empty": {
    zh: "还没有对话。输入你的第一个行动或指令，推演引擎会依据世界观设定开始推演。",
    en: "No messages yet. Enter your first action or command and the engine will start simulating.",
  },
  "panel.simulate.messages.interrupted": { zh: "（回复被中断）", en: "(reply interrupted)" },
  "panel.simulate.messages.loading": { zh: "正在读取会话日志…", en: "Loading session log…" },
  "panel.simulate.messages.sessionMissing": {
    zh: "未找到该推演的内核会话日志（可能尚未开始或已被清理）；仍可编辑状态，发送时会重新建立会话。",
    en: "Kernel session log not found (not started yet or cleaned up). State editing still works; sending recreates the session.",
  },

  // ── 轮次 ──
  "panel.simulate.round.running": { zh: "推演中…", en: "Simulating…" },
  "panel.simulate.round.cancelling": { zh: "正在中断…", en: "Cancelling…" },
  "panel.simulate.round.cancelled": { zh: "已中断本轮推演", en: "Round cancelled" },
  "panel.simulate.live.step": { zh: "推演引擎正在生成…", en: "The engine is generating…" },
  "panel.simulate.live.assistant": { zh: "已收到推演回复", en: "Reply received" },
  "panel.simulate.live.turnEnd": { zh: "回合结束", en: "Turn ended" },
  "panel.simulate.live.retry": { zh: "模型重试中…", en: "Model retrying…" },
  "panel.simulate.continue": { zh: "继续推演", en: "Continue" },
  "panel.simulate.continueHint": {
    zh: "让推演引擎基于当前局面自主续写若干轮",
    en: "Let the engine continue the simulation for several rounds",
  },
  "panel.simulate.rounds.label": { zh: "轮数", en: "Rounds" },
  "panel.simulate.rounds.suffix": { zh: "轮", en: "rounds" },
  "panel.simulate.timeStep.placeholder": {
    zh: "时间跨度（如 3 天 / 1 年）…",
    en: "Time span (e.g. 3 days / 1 year)…",
  },
  "panel.simulate.timeStep.go": { zh: "时间推进", en: "Advance" },
  "panel.simulate.dice.label": { zh: "骰子", en: "Dice" },
  "panel.simulate.dice.threshold": { zh: "阈值（成功率）", en: "DC (success rate)" },
  "panel.simulate.dice.roll": { zh: "掷骰", en: "Roll" },
  "panel.simulate.dice.hint": {
    zh: "掷骰并把结构化结果插入输入框（战术行动模式）",
    en: "Roll dice and insert the structured result into the input (tactical mode)",
  },

  // ── 输入区 ──
  "panel.simulate.input.placeholder": {
    zh: "输入你的行动 / 指令…（Enter 发送，Shift+Enter 换行）",
    en: "Your action / command… (Enter to send, Shift+Enter for newline)",
  },
  "panel.simulate.input.send": { zh: "发送", en: "Send" },
  "panel.simulate.input.stop": { zh: "中断", en: "Stop" },

  // ── 横幅 / 提示 ──
  "panel.simulate.banner.archived": {
    zh: "该推演已归档，只读查看；不能发送新回合。",
    en: "This simulation is archived and read-only; new rounds cannot be sent.",
  },
  "panel.simulate.banner.readOnly": {
    zh: "数据由更新版本的 my-chat 写入（SCHEMA_TOO_NEW），当前为只读。",
    en: "Data was written by a newer my-chat (SCHEMA_TOO_NEW); read-only in this version.",
  },
  "panel.simulate.notFound.title": {
    zh: "推演不存在或已被删除",
    en: "Simulation not found or deleted",
  },
  "panel.simulate.notFound.hint": {
    zh: "找不到指定的推演（{id}）。请从左侧列表选择，或新建一个推演。",
    en: "The requested simulation ({id}) could not be found. Pick one from the sidebar or create a new one.",
  },
  "panel.simulate.notFound.back": { zh: "查看第一个推演", en: "Open first simulation" },
  "panel.simulate.notice.saveFailed": { zh: "保存失败：{message}", en: "Save failed: {message}" },
  "panel.simulate.notice.deleteFailed": {
    zh: "删除失败：{message}",
    en: "Delete failed: {message}",
  },

  // ── 错误（类型化错误码 → 人话）──
  "panel.simulate.error.missingCredential.title": {
    zh: "缺少模型凭据",
    en: "Model credential missing",
  },
  "panel.simulate.error.missingCredential.hint": {
    zh: "当前模型没有可用的 API Key，请在「模型与服务商」中配置后重试。",
    en: "The selected model has no API key. Configure it in Models & providers and retry.",
  },
  "panel.simulate.error.noModel.title": { zh: "未配置可用模型", en: "No model configured" },
  "panel.simulate.error.noModel.hint": {
    zh: "尚未选择默认模型，或模型路由不可用。请在「模型与服务商」中选择默认模型。",
    en: "No default model is selected, or its route is unavailable. Pick a default model in Models & providers.",
  },
  "panel.simulate.error.rateLimit.title": { zh: "请求过于频繁（限流）", en: "Rate limited" },
  "panel.simulate.error.rateLimit.hint": {
    zh: "模型服务商正在限流，请稍后重试。",
    en: "The model provider is rate limiting requests. Please retry shortly.",
  },
  "panel.simulate.error.schemaTooNew.title": {
    zh: "数据由更新版本的 my-chat 写入",
    en: "Data written by a newer my-chat",
  },
  "panel.simulate.error.schemaTooNew.hint": {
    zh: "当前版本只能只读查看（SCHEMA_TOO_NEW）；请升级应用后再修改。",
    en: "This version can only read the data (SCHEMA_TOO_NEW); upgrade the app to modify it.",
  },
  "panel.simulate.error.quota.title": { zh: "模型额度已用尽", en: "Model quota exhausted" },
  "panel.simulate.error.quota.hint": {
    zh: "账户余额或额度不足，请充值或更换模型后重试。",
    en: "The account balance or quota is exhausted. Top up or switch models and retry.",
  },
  "panel.simulate.error.contextWindow.title": {
    zh: "上下文超出模型窗口",
    en: "Context window exceeded",
  },
  "panel.simulate.error.contextWindow.hint": {
    zh: "本轮请求超出模型上下文长度；可在推演配置中精简设定 / 钉住区，或先概括摘要。",
    en: "The request exceeds the model context window. Trim setup / pinned text in settings or summarize first.",
  },
  "panel.simulate.error.provider.title": {
    zh: "模型服务暂不可用",
    en: "Model service unavailable",
  },
  "panel.simulate.error.provider.hint": {
    zh: "模型服务商返回错误或连接超时，请稍后重试。",
    en: "The provider returned an error or timed out. Please retry later.",
  },
  "panel.simulate.error.notFound.title": { zh: "推演不存在", en: "Simulation not found" },
  "panel.simulate.error.notFound.hint": {
    zh: "该推演或其会话日志不存在，可能已被删除。",
    en: "This simulation or its session log no longer exists; it may have been deleted.",
  },
  "panel.simulate.error.notResumable.title": {
    zh: "该会话无法续写",
    en: "This session cannot be resumed",
  },
  "panel.simulate.error.notResumable.hint": {
    zh: "会话日志存在但内核无法在原会话上恢复（例如迁移会话缺少工作目录）。可点侧栏「新建推演」继续；世界观与状态可在新推演中重新填入。",
    en: "The session log exists but the kernel cannot resume it (e.g. migrated sessions have no working directory). Create a new simulation from the sidebar to continue; you can re-enter the world setup and state there.",
  },
  "panel.simulate.error.archived.title": { zh: "推演已归档", en: "Simulation archived" },
  "panel.simulate.error.archived.hint": {
    zh: "已归档的推演为只读，不能继续推演。",
    en: "Archived simulations are read-only and cannot continue.",
  },
  "panel.simulate.error.storage.title": { zh: "存储暂不可用", en: "Storage unavailable" },
  "panel.simulate.error.storage.hint": {
    zh: "无法读取或写入推演数据，请稍后重试。",
    en: "Simulation data could not be read or written. Please retry later.",
  },
  "panel.simulate.error.notReady.title": { zh: "内核尚未就绪", en: "Kernel not ready" },
  "panel.simulate.error.notReady.hint": {
    zh: "内核正在启动或重连，就绪后会自动恢复。",
    en: "The kernel is starting or reconnecting; it recovers automatically when ready.",
  },
  "panel.simulate.error.generic.title": { zh: "操作失败", en: "Operation failed" },
  "panel.simulate.error.generic.hint": { zh: "{message}", en: "{message}" },
  "panel.simulate.error.goModels": { zh: "去模型与服务商配置", en: "Open Models & providers" },
  "panel.simulate.error.bootFailed": { zh: "加载推演失败", en: "Failed to load simulations" },

  // ── 内核降级 ──
  "panel.simulate.kernel.connecting": { zh: "内核连接中…", en: "Connecting to kernel…" },
  "panel.simulate.kernel.down": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.simulate.kernel.degraded": { zh: "内核降级中", en: "Kernel degraded" },
  "panel.simulate.kernel.retryHint": {
    zh: "内核就绪后推演会自动恢复；也可以手动重试。",
    en: "Simulations recover automatically once the kernel is ready; you can also retry manually.",
  },
  "panel.simulate.kernel.retry": { zh: "重试", en: "Retry" },
};
