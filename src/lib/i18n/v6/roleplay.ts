// lib/i18n/v6/roleplay.ts — 0.6.0 角色扮演面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 key 不删）。
// 范围：src/panels/roleplay/**（TavernView + 侧栏 + 选卡 / 记忆 / 上下文 / 世界书 / Persona）。
// 前缀 panel.roleplay.* 与旧分片无冲突；键只增不删；zh-CN 默认、en 兜底。

export const roleplayV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 通用 ──
  "panel.roleplay.title": { zh: "角色扮演", en: "Roleplay" },
  "panel.roleplay.loading": { zh: "正在加载…", en: "Loading…" },
  "panel.roleplay.loadFailed": { zh: "加载角色扮演数据失败", en: "Failed to load roleplay data" },
  "panel.roleplay.retry": { zh: "重试", en: "Retry" },
  "panel.roleplay.refresh": { zh: "刷新", en: "Refresh" },
  "panel.roleplay.save": { zh: "保存", en: "Save" },
  "panel.roleplay.cancel": { zh: "取消", en: "Cancel" },
  "panel.roleplay.close": { zh: "关闭", en: "Close" },
  "panel.roleplay.edit": { zh: "编辑", en: "Edit" },
  "panel.roleplay.delete": { zh: "删除", en: "Delete" },
  "panel.roleplay.deleteConversation": { zh: "删除会话", en: "Delete conversation" },
  "panel.roleplay.you": { zh: "你", en: "You" },
  "panel.roleplay.unknownSpeaker": { zh: "未知角色", en: "Unknown character" },
  "panel.roleplay.unknownCharacter": { zh: "未命名角色", en: "Unnamed character" },

  // ── 内核未就绪占位 ──
  "panel.roleplay.kernel.title": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.roleplay.kernel.starting": {
    zh: "内核正在启动，角色扮演面板将在就绪后自动加载",
    en: "The kernel is starting; roleplay will load automatically once ready",
  },
  "panel.roleplay.kernel.down": {
    zh: "内核启动失败，请稍后重试或查看诊断",
    en: "The kernel failed to start; retry later or check diagnostics",
  },

  // ── 错误 / 降级态 ──
  "panel.roleplay.error.MISSING_CREDENTIAL": {
    zh: "缺少凭据（MISSING_CREDENTIAL）",
    en: "Missing credential (MISSING_CREDENTIAL)",
  },
  "panel.roleplay.error.NO_MODEL": {
    zh: "未配置默认模型（NO_MODEL）",
    en: "No default model (NO_MODEL)",
  },
  "panel.roleplay.error.RATE_LIMIT": {
    zh: "请求过于频繁（RATE_LIMIT）",
    en: "Rate limited (RATE_LIMIT)",
  },
  "panel.roleplay.error.SCHEMA_TOO_NEW": {
    zh: "数据由更新版本的 my-chat 写入（SCHEMA_TOO_NEW）",
    en: "Data written by a newer my-chat version (SCHEMA_TOO_NEW)",
  },
  "panel.roleplay.error.sessionMissing": {
    zh: "会话不存在（session/not-found）",
    en: "Session not found (session/not-found)",
  },
  "panel.roleplay.error.kernel": {
    zh: "内核暂不可用",
    en: "Kernel temporarily unavailable",
  },
  "panel.roleplay.error.generic": { zh: "操作失败", en: "Operation failed" },

  // ── 侧栏 ──
  "panel.roleplay.searchPlaceholder": {
    zh: "搜索会话或角色",
    en: "Search conversations or characters",
  },
  "panel.roleplay.newChat": { zh: "新对话", en: "New chat" },
  "panel.roleplay.newGroup": { zh: "新建群聊", en: "New group" },
  "panel.roleplay.emptyConversations": {
    zh: "还没有角色扮演会话，点「新对话」选一张角色卡开始",
    en: "No roleplay conversations yet — pick a character card to start",
  },
  "panel.roleplay.noMatch": { zh: "没有匹配的会话", en: "No matching conversations" },

  // ── 选卡对话框 ──
  "panel.roleplay.newChatTitle": { zh: "选择角色卡", en: "Pick a character card" },
  "panel.roleplay.pickHint": {
    zh: "选择一张角色卡开始新的角色扮演会话",
    en: "Pick a character card to start a new roleplay conversation",
  },
  "panel.roleplay.cardSearchPlaceholder": {
    zh: "搜索角色名称、描述或标签",
    en: "Search name, description or tags",
  },
  "panel.roleplay.noCards": {
    zh: "还没有角色卡，先到「角色卡」面板创建或导入一张",
    en: 'No character cards yet — create or import one in the "Characters" panel',
  },
  "panel.roleplay.noCardMatch": { zh: "没有匹配的角色卡", en: "No matching character cards" },
  "panel.roleplay.goCharacters": { zh: "去角色卡面板", en: "Open Characters panel" },

  // ── 群聊 ──
  "panel.roleplay.group.newTitle": { zh: "新建群聊", en: "New group chat" },
  "panel.roleplay.group.pickHint": {
    zh: "选择至少 2 张角色卡组成群聊（成员按顺序轮流发言）",
    en: "Pick at least 2 character cards for the group (members speak in turn)",
  },
  "panel.roleplay.group.create": { zh: "创建群聊（{n}）", en: "Create group ({n})" },
  "panel.roleplay.group.need2": { zh: "至少选择 2 个角色", en: "Pick at least 2 characters" },
  "panel.roleplay.group.badge": { zh: "群聊 · {n} 人", en: "Group · {n}" },
  "panel.roleplay.group.count": {
    zh: "群聊 {n} 人（已加载 {loaded} 张角色卡）",
    en: "Group of {n} ({loaded} cards loaded)",
  },
  "panel.roleplay.group.speaker": { zh: "发言角色", en: "Speaker" },
  "panel.roleplay.group.currentSpeaker": { zh: "当前发言者：{name}", en: "Now speaking: {name}" },
  "panel.roleplay.group.auto": { zh: "自动轮流回应", en: "Auto-rotate replies" },

  // ── 角色头 ──
  "panel.roleplay.mood": { zh: "心情：{mood}", en: "Mood: {mood}" },
  "panel.roleplay.cardMissing": { zh: "角色卡缺失：{id}", en: "Character card missing: {id}" },

  // ── 工具条 ──
  "panel.roleplay.tool.lorebook": { zh: "世界书（本会话 {n}）", en: "Lorebooks (session {n})" },
  "panel.roleplay.tool.context": { zh: "上下文", en: "Context" },
  "panel.roleplay.tool.memory": { zh: "记忆", en: "Memory" },
  "panel.roleplay.tool.persona": { zh: "Persona", en: "Persona" },
  "panel.roleplay.translation.toggle": { zh: "显示译文", en: "Show translations" },
  "panel.roleplay.translation.label": { zh: "译文", en: "Translation" },

  // ── 摘要折叠 ──
  "panel.roleplay.summary.title": { zh: "对话摘要", en: "Conversation summary" },

  // ── 历史加载 ──
  "panel.roleplay.history.loading": { zh: "正在读取会话记录…", en: "Loading session history…" },
  "panel.roleplay.history.loadEarlier": { zh: "加载更早的消息", en: "Load earlier messages" },
  "panel.roleplay.history.missingHint": {
    zh: "该会话的 DSH 日志不存在或无法恢复（例如迁移会话缺少工作目录）。可查看其他会话，或新建同角色会话。",
    en: "The DSH session log is missing or cannot be resumed (e.g. a migrated session without a working directory). Pick another conversation or start a new one.",
  },

  // ── 消息列表 ──
  "panel.roleplay.messagesLabel": { zh: "消息列表", en: "Messages" },
  "panel.roleplay.greeting.tag": { zh: "开场白", en: "Greeting" },
  "panel.roleplay.reasoning": { zh: "思考过程", en: "Reasoning" },
  "panel.roleplay.typing": { zh: "角色思考中…", en: "The character is thinking…" },
  "panel.roleplay.swipe.prev": { zh: "上一版本", en: "Previous variant" },
  "panel.roleplay.swipe.next": { zh: "下一版本", en: "Next variant" },
  "panel.roleplay.swipe.add": { zh: "＋变体", en: "+ Variant" },
  "panel.roleplay.swipe.delete": { zh: "删除此版本", en: "Delete variant" },
  "panel.roleplay.swipe.addInputLabel": { zh: "新变体正文", en: "New variant text" },

  // ── 输入区 ──
  "panel.roleplay.input.label": { zh: "输入消息", en: "Message" },
  "panel.roleplay.input.placeholder": {
    zh: "说点什么…（Enter 发送，Shift+Enter 换行）",
    en: "Say something… (Enter to send, Shift+Enter for a new line)",
  },
  "panel.roleplay.input.hint": {
    zh: "发送走内核会话（preset mychat-tavern，注入由 kernel-rp 完成）",
    en: "Sending uses the kernel session (preset mychat-tavern; injection by kernel-rp)",
  },
  "panel.roleplay.send": { zh: "发送", en: "Send" },
  "panel.roleplay.sending": { zh: "发送中…", en: "Sending…" },

  // ── 空态 ──
  "panel.roleplay.welcome.title": { zh: "角色扮演", en: "Roleplay" },
  "panel.roleplay.welcome.desc": {
    zh: "选一张角色卡，开始沉浸式对话；也可以创建多角色群聊",
    en: "Pick a character card to start an immersive chat, or create a multi-character group",
  },

  // ── Persona ──
  "panel.roleplay.persona.title": { zh: "Persona（我的角色）", en: "Personas" },
  "panel.roleplay.persona.desc": {
    zh: "Persona 是你在角色扮演中的身份（{{user}} 宏）；可设置全局激活与单会话绑定",
    en: "A persona is who you are in roleplay (the {{user}} macro); activate globally or bind per conversation",
  },
  "panel.roleplay.persona.new": { zh: "新建 Persona", en: "New persona" },
  "panel.roleplay.persona.newTitle": { zh: "新建 Persona", en: "New persona" },
  "panel.roleplay.persona.editTitle": { zh: "编辑 Persona", en: "Edit persona" },
  "panel.roleplay.persona.empty": { zh: "还没有 Persona", en: "No personas yet" },
  "panel.roleplay.persona.active": { zh: "当前扮演", en: "Active" },
  "panel.roleplay.persona.setActive": { zh: "设为当前扮演", en: "Set active" },
  "panel.roleplay.persona.namePlaceholder": { zh: "名称", en: "Name" },
  "panel.roleplay.persona.descPlaceholder": {
    zh: "描述（外貌、身份、与角色的关系…）",
    en: "Description (looks, role, relationship…)",
  },
  "panel.roleplay.persona.convLabel": { zh: "扮演", en: "Persona" },
  "panel.roleplay.persona.followActive": { zh: "跟随全局（{name}）", en: "Follow global ({name})" },
  "panel.roleplay.persona.followNone": { zh: "跟随全局（未设置）", en: "Follow global (none)" },
  "panel.roleplay.persona.activeLine": { zh: "当前 Persona：{name}", en: "Active persona: {name}" },
  "panel.roleplay.persona.none": { zh: "未设置", en: "none" },

  // ── 记忆面板 ──
  "panel.roleplay.memory.title": { zh: "记忆", en: "Memory" },
  "panel.roleplay.memory.desc": {
    zh: "长期记忆（mychat_memory 域）：检索 / 写入 / 启停 / 删除；注入由内核在对话前自动完成",
    en: "Long-term memory (mychat_memory domain): search, add, toggle, delete; injection is automatic in the kernel",
  },
  "panel.roleplay.memory.searchPlaceholder": { zh: "检索记忆…", en: "Search memories…" },
  "panel.roleplay.memory.search": { zh: "检索", en: "Search" },
  "panel.roleplay.memory.clearSearch": { zh: "清除结果", en: "Clear results" },
  "panel.roleplay.memory.resultsTitle": { zh: "检索结果（{n}）", en: "Results ({n})" },
  "panel.roleplay.memory.resultsEmpty": { zh: "没有命中的记忆", en: "No matching memories" },
  "panel.roleplay.memory.score": { zh: "相关度 {score}", en: "score {score}" },
  "panel.roleplay.memory.addTitle": { zh: "写入一条记忆", en: "Add a memory" },
  "panel.roleplay.memory.contentPlaceholder": { zh: "记忆内容", en: "Memory content" },
  "panel.roleplay.memory.tagsPlaceholder": { zh: "标签（逗号分隔）", en: "Tags (comma separated)" },
  "panel.roleplay.memory.weightLabel": { zh: "权重", en: "Weight" },
  "panel.roleplay.memory.weightValue": { zh: "权重 {weight}", en: "weight {weight}" },
  "panel.roleplay.memory.add": { zh: "写入记忆", en: "Save memory" },
  "panel.roleplay.memory.listTitle": { zh: "全部记忆（{n}）", en: "All memories ({n})" },
  "panel.roleplay.memory.empty": { zh: "还没有记忆", en: "No memories yet" },
  "panel.roleplay.memory.loadFailed": { zh: "记忆列表读取失败", en: "Failed to load memories" },
  "panel.roleplay.memory.enable": { zh: "启用", en: "Enable" },
  "panel.roleplay.memory.disable": { zh: "停用", en: "Disable" },
  "panel.roleplay.memory.disabled": { zh: "已停用", en: "Disabled" },

  // ── 上下文查看器 ──
  "panel.roleplay.context.title": { zh: "上下文查看器", en: "Context viewer" },
  "panel.roleplay.context.mode.single": {
    zh: "单角色 prompt 拼装预估",
    en: "Single-character prompt preview",
  },
  "panel.roleplay.context.mode.group": { zh: "群聊 prompt 拼装预估", en: "Group prompt preview" },
  "panel.roleplay.context.mode.none": {
    zh: "无可用的角色卡，无法预估 prompt",
    en: "No character card available for a prompt preview",
  },
  "panel.roleplay.context.totalTokens": { zh: "约 {n} tokens", en: "~{n} tokens" },
  "panel.roleplay.context.tokens": { zh: "{n} tokens", en: "{n} tokens" },
  "panel.roleplay.context.empty": { zh: "（空）", en: "(empty)" },
  "panel.roleplay.context.noCard": {
    zh: "角色卡缺失或群聊成员均不可用，无法拼装本地预估",
    en: "Character card missing or no group member cards available; local preview unavailable",
  },
  "panel.roleplay.context.seg.stable": {
    zh: "稳定前缀（系统 / 角色 / Persona）",
    en: "Stable prefix (system / card / persona)",
  },
  "panel.roleplay.context.seg.lorebook": {
    zh: "世界书命中（可变尾部）",
    en: "Lorebook hits (dynamic tail)",
  },
  "panel.roleplay.context.seg.summary": {
    zh: "对话摘要（可变尾部）",
    en: "Summary (dynamic tail)",
  },
  "panel.roleplay.context.seg.depth": { zh: "深度提示词", en: "Depth prompt" },
  "panel.roleplay.context.dynamic": { zh: "动态注入项", en: "Dynamic injections" },
  "panel.roleplay.context.activeLorebooks": {
    zh: "生效世界书：{n} 本",
    en: "Active lorebooks: {n}",
  },
  "panel.roleplay.context.pinned": { zh: "钉住区（pinned）：{n} 字", en: "Pinned: {n} chars" },
  "panel.roleplay.context.note": {
    zh: "作者注（Author's Note）：{n} 字",
    en: "Author's note: {n} chars",
  },
  "panel.roleplay.context.variables": { zh: "会话变量：{n} 个", en: "Variables: {n}" },
  "panel.roleplay.context.attachments": {
    zh: "数据银行附件：{n} 个",
    en: "Data-bank attachments: {n}",
  },
  "panel.roleplay.context.injections": {
    zh: "注入回执（最近 5 条）",
    en: "Injection receipts (latest 5)",
  },
  "panel.roleplay.context.injectionsEmpty": {
    zh: "暂无注入回执（新回合由 kernel-rp 注入后会在这里显示）",
    en: "No injection receipts yet (they appear after a kernel-rp turn)",
  },
  "panel.roleplay.context.injectionLine": {
    zh: "{plugin} · {kind} · {bytes}B / {chars} 字 · 世界书命中 {hits} · 段：{sections} {truncated}",
    en: "{plugin} · {kind} · {bytes}B / {chars} chars · lorebook hits {hits} · sections: {sections} {truncated}",
  },
  "panel.roleplay.context.truncated": { zh: "(已截断)", en: "(truncated)" },
  "panel.roleplay.context.disclaimer": {
    zh: "分段与 token 为本地预估（@/lib/rp-prompt），真实注入由 kernel-rp 完成，以注入回执为准",
    en: "Segments and tokens are a local estimate (@/lib/rp-prompt); real injection is done by kernel-rp — trust its receipts",
  },

  // ── 世界书激活预览 ──
  "panel.roleplay.lorebook.title": { zh: "世界书激活预览", en: "Lorebook activation preview" },
  "panel.roleplay.lorebook.meta": {
    zh: "生效 {active} / 候选 {total} 本",
    en: "{active} active of {total} candidates",
  },
  "panel.roleplay.lorebook.personaLine": { zh: "Persona：{name}", en: "Persona: {name}" },
  "panel.roleplay.lorebook.empty": {
    zh: "没有世界书（全局主世界书、独立世界书、角色卡内嵌世界书均为空）",
    en: "No lorebooks (no global book, standalone books or card-embedded books)",
  },
  "panel.roleplay.lorebook.active": { zh: "已激活", en: "Active" },
  "panel.roleplay.lorebook.inactive": { zh: "未激活", en: "Inactive" },
  "panel.roleplay.lorebook.counts": {
    zh: "条目 {enabled}/{total}",
    en: "entries {enabled}/{total}",
  },
  "panel.roleplay.lorebook.noHit": {
    zh: "（当前历史与输入未命中任何条目）",
    en: "(no entry matched the history and input)",
  },
  "panel.roleplay.lorebook.toggleGlobal": { zh: "全局启用", en: "Enable globally" },
  "panel.roleplay.lorebook.toggleConversation": {
    zh: "本会话绑定",
    en: "Bind to this conversation",
  },
  "panel.roleplay.lorebook.source.none": { zh: "无来源", en: "no source" },
  "panel.roleplay.lorebook.source.global": { zh: "主世界书", en: "global" },
  "panel.roleplay.lorebook.source.enabled": { zh: "全局启用", en: "enabled" },
  "panel.roleplay.lorebook.source.persona": { zh: "Persona 绑定", en: "persona" },
  "panel.roleplay.lorebook.source.conversation": { zh: "本会话", en: "conversation" },
  "panel.roleplay.lorebook.source.card": { zh: "角色卡", en: "card" },

  // ── 会话记忆槽（上下文查看器内编辑）──
  "panel.roleplay.slots.title": {
    zh: "会话记忆槽（mychat_tavern 记录）",
    en: "Session memory slots (mychat_tavern record)",
  },
  "panel.roleplay.slots.pinned": { zh: "钉住区（pinned）", en: "Pinned" },
  "panel.roleplay.slots.pinnedPlaceholder": {
    zh: "关键承诺 / 伏笔 / 人物关系（每轮注入，缓存友好）",
    en: "Key promises, foreshadowing, relationships (injected every turn)",
  },
  "panel.roleplay.slots.note": { zh: "作者注（Author's Note）", en: "Author's note" },
  "panel.roleplay.slots.notePlaceholder": {
    zh: "靠近生成处的当前指令（短程控制）",
    en: "Short-range instruction placed near the generation",
  },
  "panel.roleplay.slots.summary": { zh: "对话摘要（summary）", en: "Conversation summary" },
  "panel.roleplay.slots.summaryPlaceholder": {
    zh: "前情摘要（注入到动态尾部）",
    en: "Recap injected at the dynamic tail",
  },
  "panel.roleplay.slots.saveSlot": { zh: "保存此槽", en: "Save slot" },
  "panel.roleplay.slots.variables": {
    zh: "会话变量（{{var::name}} 宏）",
    en: "Variables ({{var::name}} macros)",
  },
  "panel.roleplay.slots.variablesEmpty": { zh: "暂无变量", en: "No variables" },
  "panel.roleplay.slots.varKeyPlaceholder": { zh: "变量名", en: "name" },
  "panel.roleplay.slots.varValuePlaceholder": { zh: "变量值", en: "value" },
  "panel.roleplay.slots.addVariable": { zh: "添加变量", en: "Add variable" },
  "panel.roleplay.slots.removeVariable": { zh: "删除变量 {name}", en: "Remove variable {name}" },
  "panel.roleplay.slots.attachments": { zh: "数据银行附件", en: "Data-bank attachments" },
  "panel.roleplay.slots.attachmentsEmpty": { zh: "暂无附件", en: "No attachments" },
  "panel.roleplay.slots.attNamePlaceholder": { zh: "附件名", en: "Attachment name" },
  "panel.roleplay.slots.attContentPlaceholder": {
    zh: "附件内容（注入上下文）",
    en: "Attachment content (injected)",
  },
  "panel.roleplay.slots.addAttachment": { zh: "添加附件", en: "Add attachment" },
  "panel.roleplay.slots.removeAttachment": {
    zh: "删除附件 {name}",
    en: "Remove attachment {name}",
  },
  "panel.roleplay.slots.timedLore": {
    zh: "定时世界书状态（kernel-rp 维护）：常驻 {sticky} 条 · 冷却中 {cooldown} 条",
    en: "Timed lore state (maintained by kernel-rp): {sticky} sticky · {cooldown} cooling down",
  },
};
