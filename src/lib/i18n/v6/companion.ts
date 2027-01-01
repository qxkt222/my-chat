// lib/i18n/v6/companion.ts — 0.6.0 AI 伙伴面板（companion）文案分片（FC-15；key 前缀 panel.companion.*，只增不删）。
// 归属：W9-E。zh-CN 默认、en 兜底；与旧分片 key 不重叠。
// 接线：`src/lib/i18n/index.ts` 由 W9 收尾 owner 统一登记（`companionV6Messages`）；
// 面板内 `i18n.ts` 在未注册时自带回退查询（接线前后均可用）。

export const companionV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 通用 ──
  "panel.companion.title": { zh: "AI 伙伴", en: "Companion" },
  "panel.companion.subtitle": {
    zh: "可长期相处的沉浸式伙伴：记得你、有情绪、会主动来找你",
    en: "An immersive companion who remembers you, feels emotions and reaches out first",
  },
  "panel.companion.loading": { zh: "正在加载伙伴…", en: "Loading companions…" },
  "panel.companion.retry": { zh: "重试", en: "Retry" },
  "panel.companion.close": { zh: "关闭", en: "Close" },
  "panel.companion.cancel": { zh: "取消", en: "Cancel" },
  "panel.companion.save": { zh: "保存", en: "Save" },
  "panel.companion.saving": { zh: "保存中…", en: "Saving…" },
  "panel.companion.delete": { zh: "删除", en: "Delete" },
  "panel.companion.edit": { zh: "编辑", en: "Edit" },

  // ── 内核未就绪 ──
  "panel.companion.kernel.notReady": { zh: "内核暂未就绪", en: "Kernel is not ready" },
  "panel.companion.kernel.notReadyHint": {
    zh: "等待内核启动完成后会自动加载伙伴数据，无需手动刷新。",
    en: "Companion data will load automatically once the kernel is ready.",
  },
  "panel.companion.kernel.state": { zh: "当前状态：{state}", en: "Current state: {state}" },

  // ── 错误码 UI ──
  "panel.companion.error.code": { zh: "错误码：{code}", en: "Error code: {code}" },
  "panel.companion.error.generic": { zh: "操作失败：{message}", en: "Operation failed: {message}" },
  "panel.companion.error.title.kernel": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.companion.error.title.notFound": { zh: "伙伴不存在", en: "Companion not found" },
  "panel.companion.error.title.alreadyExists": { zh: "伙伴已存在", en: "Companion already exists" },
  "panel.companion.error.title.memoryUnavailable": {
    zh: "记忆服务不可用",
    en: "Memory service unavailable",
  },
  "panel.companion.error.title.scheduleUnavailable": {
    zh: "定时服务不可用",
    en: "Schedule service unavailable",
  },
  "panel.companion.error.title.hostUnavailable": {
    zh: "宿主语音管道不可用",
    en: "Host voice pipe unavailable",
  },
  "panel.companion.error.title.invalid": { zh: "参数有误", en: "Invalid input" },
  "panel.companion.error.title.model": {
    zh: "尚未配置可用模型",
    en: "No model configured",
  },
  "panel.companion.error.title.rateLimit": { zh: "请求过于频繁", en: "Rate limited" },
  "panel.companion.error.title.credential": {
    zh: "缺少模型凭据",
    en: "Model credential missing",
  },
  "panel.companion.error.title.sessionMissing": { zh: "会话不存在", en: "Session not found" },
  "panel.companion.error.title.generic": { zh: "操作失败", en: "Operation failed" },
  "panel.companion.error.hint.kernel": {
    zh: "内核连接中断，恢复后会自动重试。",
    en: "The kernel connection was interrupted; it will retry once restored.",
  },
  "panel.companion.error.hint.notFound": {
    zh: "该伙伴可能已被删除，请刷新伙伴列表。",
    en: "This companion may have been deleted; refresh the companion list.",
  },
  "panel.companion.error.hint.alreadyExists": {
    zh: "同 id 的伙伴已存在。",
    en: "A companion with the same id already exists.",
  },
  "panel.companion.error.hint.memoryUnavailable": {
    zh: "记忆内核未挂载，暂时无法读写记忆。",
    en: "The memory kernel is not mounted; memories cannot be read or written right now.",
  },
  "panel.companion.error.hint.scheduleUnavailable": {
    zh: "DSH 定时服务不可用，主动问候暂时无法创建。",
    en: "The DSH schedule service is unavailable; proactive greetings cannot be created.",
  },
  "panel.companion.error.hint.hostUnavailable": {
    zh: "内核语音管道不可用，将尝试直接调用宿主朗读。",
    en: "The kernel voice pipe is unavailable; falling back to host TTS.",
  },
  "panel.companion.error.hint.invalid": {
    zh: "请检查填写的内容后重试。",
    en: "Check the filled-in fields and try again.",
  },
  "panel.companion.error.hint.model": {
    zh: "请先在「模型与服务商」配置可用模型。",
    en: "Configure a model in Models & Providers first.",
  },
  "panel.companion.error.hint.rateLimit": {
    zh: "稍等片刻再试。",
    en: "Wait a moment and try again.",
  },
  "panel.companion.error.hint.credential": {
    zh: "请先在「模型与服务商」填写凭据。",
    en: "Fill in the credential in Models & Providers first.",
  },
  "panel.companion.error.hint.sessionMissing": {
    zh: "会话日志缺失；发送消息时会自动建立新会话。",
    en: "The session log is missing; a new session will be created when you send a message.",
  },
  "panel.companion.error.hint.generic": { zh: "请稍后重试。", en: "Please try again later." },
  "panel.companion.error.title.send": { zh: "发送失败", en: "Send failed" },
  "panel.companion.error.title.turn": { zh: "回复失败", en: "Reply failed" },
  "panel.companion.error.title.boot": { zh: "加载伙伴失败", en: "Failed to load companions" },
  "panel.companion.error.title.config": {
    zh: "初始化伙伴会话失败",
    en: "Failed to initialise the companion session",
  },
  "panel.companion.error.title.history": {
    zh: "读取对话记录失败",
    en: "Failed to read the conversation history",
  },
  "panel.companion.error.title.memory": { zh: "记忆操作失败", en: "Memory operation failed" },
  "panel.companion.error.title.diary": { zh: "日记操作失败", en: "Diary operation failed" },
  "panel.companion.error.title.mood": { zh: "心情记录失败", en: "Failed to log mood" },
  "panel.companion.error.title.settings": { zh: "设置保存失败", en: "Failed to save settings" },
  "panel.companion.error.title.proactive": {
    zh: "主动问候操作失败",
    en: "Proactive greeting operation failed",
  },
  "panel.companion.error.title.voice": { zh: "语音操作失败", en: "Voice operation failed" },
  "panel.companion.error.title.create": { zh: "创建伙伴失败", en: "Failed to create companion" },
  "panel.companion.error.title.delete": { zh: "删除伙伴失败", en: "Failed to delete companion" },

  // ── 顶栏 / 亲密 / 情绪 ──
  "panel.companion.header.switchLabel": { zh: "切换伙伴", en: "Switch companion" },
  "panel.companion.header.add": { zh: "＋ 新伙伴", en: "+ New companion" },
  "panel.companion.header.drawerOpen": { zh: "记忆与设置", en: "Memories & settings" },
  "panel.companion.header.drawerClose": { zh: "收起抽屉", en: "Hide drawer" },
  "panel.companion.header.autoRead": { zh: "自动朗读回复", en: "Auto-read replies" },
  "panel.companion.affinity.label": { zh: "亲密度", en: "Affinity" },
  "panel.companion.affinity.value": { zh: "亲密度 {value}/100", en: "Affinity {value}/100" },
  "panel.companion.affinity.level": { zh: "Lv.{level}", en: "Lv.{level}" },
  "panel.companion.affinity.hearts": { zh: "{filled} / 5 颗心", en: "{filled} / 5 hearts" },
  "panel.companion.level.l0": { zh: "初识", en: "New acquaintances" },
  "panel.companion.level.l1": { zh: "熟悉", en: "Familiar" },
  "panel.companion.level.l2": { zh: "朋友", en: "Friends" },
  "panel.companion.level.l3": { zh: "挚友", en: "Close friends" },
  "panel.companion.level.l4": { zh: "知己", en: "Confidants" },
  "panel.companion.level.l5": { zh: "羁绊", en: "Bonded" },
  "panel.companion.emotion.label": { zh: "情绪", en: "Mood" },
  "panel.companion.emotion.calm": { zh: "平静", en: "Calm" },
  "panel.companion.emotion.neutral": { zh: "淡然", en: "Neutral" },
  "panel.companion.emotion.happy": { zh: "开心", en: "Happy" },
  "panel.companion.emotion.excited": { zh: "兴奋", en: "Excited" },
  "panel.companion.emotion.affectionate": { zh: "亲昵", en: "Affectionate" },
  "panel.companion.emotion.shy": { zh: "害羞", en: "Shy" },
  "panel.companion.emotion.grateful": { zh: "感激", en: "Grateful" },
  "panel.companion.emotion.sad": { zh: "难过", en: "Sad" },
  "panel.companion.emotion.worried": { zh: "担心", en: "Worried" },
  "panel.companion.emotion.lonely": { zh: "寂寞", en: "Lonely" },
  "panel.companion.emotion.tired": { zh: "疲惫", en: "Tired" },
  "panel.companion.emotion.angry": { zh: "生气", en: "Angry" },
  "panel.companion.emotion.tone.positive": { zh: "情绪正向", en: "Positive mood" },
  "panel.companion.emotion.tone.neutral": { zh: "情绪平稳", en: "Steady mood" },
  "panel.companion.emotion.tone.negative": { zh: "情绪低落", en: "Low mood" },
  "panel.companion.emotion.aria": {
    zh: "{name} 当前情绪：{label}（愉悦度 {valence}，唤醒度 {arousal}）",
    en: "{name}'s current mood: {label} (valence {valence}, arousal {arousal})",
  },

  // ── 舞台 / 气泡 ──
  "panel.companion.stage.avatarAlt": { zh: "{name} 的头像", en: "{name}'s avatar" },
  "panel.companion.stage.loading": { zh: "正在准备舞台…", en: "Preparing the stage…" },
  "panel.companion.stage.speechStyle": { zh: "说话风格：{style}", en: "Speech style: {style}" },
  "panel.companion.bubble.you": { zh: "你", en: "You" },
  "panel.companion.bubble.companion": { zh: "伙伴", en: "Companion" },
  "panel.companion.bubble.greetingTag": { zh: "开场白", en: "Greeting" },
  "panel.companion.bubble.proactiveTag": { zh: "主动问候", en: "Proactive" },
  "panel.companion.bubble.speak": { zh: "朗读这条回复", en: "Read this reply aloud" },
  "panel.companion.bubble.speaking": { zh: "朗读中…", en: "Speaking…" },
  "panel.companion.bubble.pending": { zh: "正在送达…", en: "Sending…" },
  "panel.companion.bubble.typing": { zh: "{name} 正在输入…", en: "{name} is typing…" },
  "panel.companion.chat.empty": {
    zh: "还没有对话，说点什么吧。",
    en: "No conversation yet — say something.",
  },
  "panel.companion.chat.placeholder": {
    zh: "和伙伴说点什么…（Enter 发送，Shift+Enter 换行）",
    en: "Say something to your companion… (Enter to send, Shift+Enter for a new line)",
  },
  "panel.companion.chat.inputLabel": { zh: "输入消息", en: "Message input" },
  "panel.companion.chat.send": { zh: "发送", en: "Send" },
  "panel.companion.chat.stop": { zh: "停止", en: "Stop" },
  "panel.companion.chat.cancelled": { zh: "已停止本轮回复。", en: "Stopped this reply." },
  "panel.companion.chat.sessionMissing": {
    zh: "原会话日志缺失；继续发送会自动开启新会话。",
    en: "The original session log is missing; sending a message will start a new session.",
  },

  // ── 快捷动作 / 心情 ──
  "panel.companion.quick.label": { zh: "快捷动作", en: "Quick actions" },
  "panel.companion.quick.hug": { zh: "抱抱", en: "Hug" },
  "panel.companion.quick.hugText": { zh: "抱抱", en: "Hug" },
  "panel.companion.quick.morning": { zh: "早安", en: "Good morning" },
  "panel.companion.quick.morningText": { zh: "早安", en: "Good morning" },
  "panel.companion.mood.label": { zh: "今日心情", en: "Today's mood" },
  "panel.companion.mood.veryHappy": { zh: "很开心", en: "Very happy" },
  "panel.companion.mood.happy": { zh: "还不错", en: "Pretty good" },
  "panel.companion.mood.calm": { zh: "平静", en: "Calm" },
  "panel.companion.mood.low": { zh: "有点低落", en: "A bit down" },
  "panel.companion.mood.sad": { zh: "很难过", en: "Very sad" },
  "panel.companion.mood.replyBadge": { zh: "心情回应", en: "Mood reply" },
  "panel.companion.mood.logged": { zh: "已记录今天的心情。", en: "Today's mood has been logged." },

  // ── 语音 ──
  "panel.companion.voice.button": { zh: "按住说话", en: "Hold to talk" },
  "panel.companion.voice.hint": {
    zh: "按住说话：本地 whisper 转写（当前无浏览器录音管线时改为选择音频文件转写）",
    en: "Hold to talk: local whisper transcription (falls back to picking an audio file when no recorder pipeline exists)",
  },
  "panel.companion.voice.checking": { zh: "检查语音…", en: "Checking voice…" },
  "panel.companion.voice.whisperMissing": {
    zh: "语音输入需要先在「设置 → 语音」下载 whisper 模型。",
    en: "Speech input needs the whisper model — download it in Settings → Voice first.",
  },
  "panel.companion.voice.transcribed": {
    zh: "已转写为文字并填入输入框。",
    en: "Transcribed into the input box.",
  },
  "panel.companion.voice.emptyTranscript": {
    zh: "没有识别到语音内容。",
    en: "No speech was recognised.",
  },
  "panel.companion.voice.spoken": { zh: "正在朗读（SAPI）。", en: "Reading aloud (SAPI)." },
  "panel.companion.voice.spokenHost": {
    zh: "内核语音管道不可用，已改用宿主 SAPI 朗读。",
    en: "Kernel voice pipe unavailable; read aloud through host SAPI instead.",
  },
  "panel.companion.voice.disabled": {
    zh: "伙伴声线已关闭（engine = none），未朗读。",
    en: "The companion voice is disabled (engine = none); nothing was read.",
  },
  "panel.companion.voice.unsupported": {
    zh: "sherpa 声线暂不支持朗读。",
    en: "The sherpa voice engine is not supported for speech yet.",
  },
  "panel.companion.voice.notSpoken": { zh: "未朗读。", en: "Not read aloud." },

  // ── 健康提示 ──
  "panel.companion.health.title": { zh: "健康提示", en: "Healthy-use tip" },
  "panel.companion.health.daily": {
    zh: "今日亲密度 +{gained}/{cap}",
    en: "Today's affinity +{gained}/{cap}",
  },
  "panel.companion.health.uncapped": {
    zh: "今日亲密度 +{gained}（不设上限）",
    en: "Today's affinity +{gained} (uncapped)",
  },
  "panel.companion.health.capped": { zh: "已达今日上限", en: "Daily cap reached" },
  "panel.companion.health.interactions": {
    zh: "今日互动 {count} 次",
    en: "Today's interactions: {count}",
  },

  // ── 空态 / 创建 ──
  "panel.companion.empty.title": { zh: "认识一位新伙伴", en: "Meet a new companion" },
  "panel.companion.empty.desc": {
    zh: "从角色卡挑选一位熟悉的角色，或亲手写下名字、性格与说话风格——TA 会记得你，也会有自己的小情绪。",
    en: "Pick a familiar character card, or write down a name, personality and speech style — they will remember you and have moods of their own.",
  },
  "panel.companion.create.title": { zh: "认识一位新伙伴", en: "Meet a new companion" },
  "panel.companion.create.subtitle": {
    zh: "选一张角色卡，或新建一位专属伙伴",
    en: "Pick a character card or create a brand-new companion",
  },
  "panel.companion.create.modeCard": { zh: "从角色卡选择", en: "From a character card" },
  "panel.companion.create.modeNew": { zh: "新建伙伴", en: "Create new" },
  "panel.companion.create.cardHint": {
    zh: "选择一张角色卡作为伙伴底稿（名字与设定取自角色卡）。",
    en: "Pick a character card as the base (name and persona come from the card).",
  },
  "panel.companion.create.noCards": { zh: "还没有角色卡。", en: "No character cards yet." },
  "panel.companion.create.goCharacters": { zh: "去角色卡面板", en: "Open Characters" },
  "panel.companion.create.pick": { zh: "选择", en: "Pick" },
  "panel.companion.create.selected": { zh: "已选择：{name}", en: "Selected: {name}" },
  "panel.companion.create.fromCard": {
    zh: "以这张角色卡创建伙伴",
    en: "Create a companion from this card",
  },
  "panel.companion.create.creating": { zh: "创建中…", en: "Creating…" },
  "panel.companion.create.name": { zh: "名字", en: "Name" },
  "panel.companion.create.namePlaceholder": {
    zh: "给伙伴起个名字",
    en: "Give your companion a name",
  },
  "panel.companion.create.nameRequired": {
    zh: "请先填写伙伴的名字。",
    en: "Please enter a name first.",
  },
  "panel.companion.create.avatar": { zh: "头像路径（可选）", en: "Avatar path (optional)" },
  "panel.companion.create.avatarPlaceholder": {
    zh: "如 v6/files/companions/avatar.png",
    en: "e.g. v6/files/companions/avatar.png",
  },
  "panel.companion.create.persona": { zh: "性格 / 人设", en: "Personality / persona" },
  "panel.companion.create.personaPlaceholder": {
    zh: "TA 是怎样的人？有什么习惯、经历与说话的样子？",
    en: "Who are they? Habits, history and the way they talk.",
  },
  "panel.companion.create.speech": { zh: "说话风格", en: "Speech style" },
  "panel.companion.create.speechPlaceholder": {
    zh: "如：温柔、简短、爱用语气词",
    en: "e.g. gentle, concise, fond of filler words",
  },
  "panel.companion.create.catchphrase": { zh: "口头禅 / 问候语", en: "Catchphrase / greeting" },
  "panel.companion.create.catchphrasePlaceholder": {
    zh: "如：今天也要好好的呀",
    en: "e.g. Take good care of yourself today",
  },
  "panel.companion.create.voice": { zh: "声线", en: "Voice" },
  "panel.companion.create.engine": { zh: "引擎", en: "Engine" },
  "panel.companion.create.voiceId": { zh: "声线名（可选）", en: "Voice name (optional)" },
  "panel.companion.create.voiceIdPlaceholder": {
    zh: "SAPI 声线名，留空用系统默认",
    en: "SAPI voice name; leave empty for the system default",
  },
  "panel.companion.create.rate": { zh: "语速（-10..10）", en: "Rate (-10..10)" },
  "panel.companion.create.submit": { zh: "创建伙伴", en: "Create companion" },

  // ── 右抽屉 ──
  "panel.companion.drawer.title": { zh: "伙伴抽屉", en: "Companion drawer" },
  "panel.companion.drawer.close": { zh: "关闭抽屉", en: "Close drawer" },
  "panel.companion.drawer.tab.memory": { zh: "记忆", en: "Memories" },
  "panel.companion.drawer.tab.diary": { zh: "日记", en: "Diary" },
  "panel.companion.drawer.tab.mood": { zh: "心情记录", en: "Mood log" },
  "panel.companion.drawer.tab.settings": { zh: "设置", en: "Settings" },
  "panel.companion.drawer.loading": { zh: "加载中…", en: "Loading…" },

  // ── 记忆 ──
  "panel.companion.memory.title": { zh: "长期记忆", en: "Long-term memories" },
  "panel.companion.memory.desc": {
    zh: "每轮对话后，伙伴会自动把要点记在这里（标签 companion:{id}）。",
    en: "After every turn the companion saves key points here (tag companion:{id}).",
  },
  "panel.companion.memory.addPlaceholder": {
    zh: "手动记一条：关于你的喜好、约定或重要的事…",
    en: "Remember something: preferences, promises or important things…",
  },
  "panel.companion.memory.add": { zh: "记住", en: "Remember" },
  "panel.companion.memory.searchPlaceholder": {
    zh: "检索记忆（向量 + 标签）…",
    en: "Search memories (vector + tag)…",
  },
  "panel.companion.memory.recall": { zh: "检索", en: "Search" },
  "panel.companion.memory.clearSearch": { zh: "清除检索", en: "Clear search" },
  "panel.companion.memory.empty": { zh: "还没有关于你的记忆", en: "No memories about you yet" },
  "panel.companion.memory.emptyHint": {
    zh: "多聊几句，或在上面手动记一条。",
    en: "Chat a little, or add one manually above.",
  },
  "panel.companion.memory.loading": { zh: "正在读取记忆…", en: "Loading memories…" },
  "panel.companion.memory.edit": { zh: "编辑", en: "Edit" },
  "panel.companion.memory.save": { zh: "保存", en: "Save" },
  "panel.companion.memory.cancel": { zh: "取消", en: "Cancel" },
  "panel.companion.memory.delete": { zh: "删除", en: "Delete" },
  "panel.companion.memory.similarity": { zh: "相似度 {score}", en: "Similarity {score}" },
  "panel.companion.memory.extract": {
    zh: "从最近对话提取记忆",
    en: "Extract memories from recent chat",
  },
  "panel.companion.memory.extracting": { zh: "提取中…", en: "Extracting…" },
  "panel.companion.memory.extractResult": {
    zh: "已写入 {written} 条记忆，跳过 {skipped} 条重复/无效内容。",
    en: "Wrote {written} memories, skipped {skipped} duplicates/empty items.",
  },
  "panel.companion.memory.recallEmpty": {
    zh: "没有检索到相关记忆。",
    en: "No related memories were found.",
  },
  "panel.companion.memory.recallSection": {
    zh: "检索结果（{count}）",
    en: "Search results ({count})",
  },
  "panel.companion.memory.listSection": { zh: "全部记忆（{count}）", en: "All memories ({count})" },
  "panel.companion.memory.added": { zh: "已记住。", en: "Remembered." },
  "panel.companion.memory.saved": { zh: "记忆已更新。", en: "Memory updated." },
  "panel.companion.memory.deleted": { zh: "记忆已删除。", en: "Memory deleted." },
  "panel.companion.memory.contentRequired": {
    zh: "内容不能为空。",
    en: "Content cannot be empty.",
  },

  // ── 日记 ──
  "panel.companion.diary.generate": { zh: "生成今日日记", en: "Generate today's diary" },
  "panel.companion.diary.generating": { zh: "生成中…", en: "Generating…" },
  "panel.companion.diary.empty": { zh: "还没有日记", en: "No diary entries yet" },
  "panel.companion.diary.emptyHint": {
    zh: "每天聊完会自动生成，也可以手动生成今天的日记。",
    en: "One is written automatically each day; you can also generate today's diary manually.",
  },
  "panel.companion.diary.delete": { zh: "删除", en: "Delete" },
  "panel.companion.diary.auto": { zh: "自动", en: "Auto" },
  "panel.companion.diary.generated": {
    zh: "今日日记已生成。",
    en: "Today's diary has been generated.",
  },
  "panel.companion.diary.deleted": { zh: "日记已删除。", en: "Diary deleted." },

  // ── 心情记录 ──
  "panel.companion.moodLog.empty": { zh: "还没有心情记录", en: "No mood logs yet" },
  "panel.companion.moodLog.emptyHint": {
    zh: "点舞台下方的今日心情按钮记录今天的心情，伙伴会回应你。",
    en: "Tap a today's-mood button under the stage; your companion will reply.",
  },
  "panel.companion.moodLog.delete": { zh: "删除", en: "Delete" },
  "panel.companion.moodLog.deleted": { zh: "心情记录已删除。", en: "Mood log deleted." },

  // ── 设置 ──
  "panel.companion.settings.profileTitle": { zh: "伙伴资料", en: "Companion profile" },
  "panel.companion.settings.name": { zh: "名字", en: "Name" },
  "panel.companion.settings.speech": { zh: "说话风格", en: "Speech style" },
  "panel.companion.settings.catchphrase": { zh: "口头禅 / 问候语", en: "Catchphrase / greeting" },
  "panel.companion.settings.profileSave": { zh: "保存资料", en: "Save profile" },
  "panel.companion.settings.voiceTitle": { zh: "声线与朗读", en: "Voice & speech" },
  "panel.companion.settings.engine": { zh: "朗读引擎", en: "Engine" },
  "panel.companion.settings.engine.sapi": {
    zh: "Windows SAPI（本地）",
    en: "Windows SAPI (local)",
  },
  "panel.companion.settings.engine.sherpa": {
    zh: "sherpa（暂不支持朗读）",
    en: "sherpa (not supported yet)",
  },
  "panel.companion.settings.engine.none": { zh: "关闭朗读", en: "Speech off" },
  "panel.companion.settings.voiceId": { zh: "声线名", en: "Voice name" },
  "panel.companion.settings.voiceIdPlaceholder": {
    zh: "留空用系统默认声线",
    en: "Leave empty for the system default",
  },
  "panel.companion.settings.rate": { zh: "语速（-10..10）", en: "Rate (-10..10)" },
  "panel.companion.settings.volume": { zh: "音量（0..100）", en: "Volume (0..100)" },
  "panel.companion.settings.voiceSave": { zh: "保存声线", en: "Save voice" },
  "panel.companion.settings.togglesTitle": { zh: "陪伴与健康", en: "Companionship & wellbeing" },
  "panel.companion.settings.proactive": { zh: "主动问候开关", en: "Proactive greetings" },
  "panel.companion.settings.memoryExtract": {
    zh: "自动记忆抽取（每轮后）",
    en: "Auto memory extraction (after each turn)",
  },
  "panel.companion.settings.diary": { zh: "自动日记（每日）", en: "Auto diary (daily)" },
  "panel.companion.settings.healthHints": { zh: "健康提示开关", en: "Healthy-use tips" },
  "panel.companion.settings.memoryAuto": { zh: "自动记忆开关（全局）", en: "Auto memory (global)" },
  "panel.companion.settings.diaryAuto": { zh: "自动日记开关（全局）", en: "Auto diary (global)" },
  "panel.companion.settings.saved": { zh: "设置已保存。", en: "Settings saved." },
  "panel.companion.settings.proactiveTitle": { zh: "主动问候", en: "Proactive greetings" },
  "panel.companion.settings.proactiveDesc": {
    zh: "通过 DSH 定时任务在应用运行时送达消息，并触发系统通知。",
    en: "Delivered by DSH schedule while the app is running, with a system notification.",
  },
  "panel.companion.settings.proactiveKind": { zh: "类型", en: "Kind" },
  "panel.companion.settings.proactiveKind.morning": {
    zh: "早安问候（默认 08:00）",
    en: "Morning (default 08:00)",
  },
  "panel.companion.settings.proactiveKind.night": {
    zh: "晚安问候（默认 22:30）",
    en: "Night (default 22:30)",
  },
  "panel.companion.settings.proactiveKind.anniversary": {
    zh: "纪念日（默认 09:00）",
    en: "Anniversary (default 09:00)",
  },
  "panel.companion.settings.proactiveKind.remind": {
    zh: "到点提醒（需填时间）",
    en: "Reminder (time required)",
  },
  "panel.companion.settings.proactiveKind.custom": {
    zh: "自定义（需填时间）",
    en: "Custom (time required)",
  },
  "panel.companion.settings.proactiveText": { zh: "问候语", en: "Greeting text" },
  "panel.companion.settings.proactiveTextPlaceholder": {
    zh: "留空则使用默认问候语",
    en: "Leave empty for the default greeting",
  },
  "panel.companion.settings.proactiveTime": { zh: "时间（HH:MM）", en: "Time (HH:MM)" },
  "panel.companion.settings.proactiveCreate": { zh: "创建主动问候", en: "Create greeting" },
  "panel.companion.settings.proactiveEmpty": {
    zh: "还没有主动问候",
    en: "No proactive greetings yet",
  },
  "panel.companion.settings.proactiveEnable": { zh: "启用", en: "Enable" },
  "panel.companion.settings.proactiveDisable": { zh: "停用", en: "Disable" },
  "panel.companion.settings.proactiveDelete": { zh: "删除", en: "Delete" },
  "panel.companion.settings.proactiveCreated": {
    zh: "主动问候已创建并登记到定时任务。",
    en: "Proactive greeting created and registered with the scheduler.",
  },
  "panel.companion.settings.proactiveTimeRequired": {
    zh: "到点提醒 / 自定义类型需要填写时间（HH:MM）。",
    en: "Reminder / custom greetings need a time (HH:MM).",
  },
  "panel.companion.settings.proactiveDeleted": {
    zh: "主动问候已删除。",
    en: "Proactive greeting deleted.",
  },
  "panel.companion.settings.proactiveDelivery": {
    zh: "已送达 {count} 次",
    en: "Delivered {count} times",
  },
  "panel.companion.settings.dangerTitle": { zh: "危险的角落", en: "Danger zone" },
  "panel.companion.settings.dangerDesc": {
    zh: "删除伙伴会级联删除其日记、心情记录与主动问候（记忆保留）。",
    en: "Deleting a companion cascades to its diary, mood logs and proactive greetings (memories are kept).",
  },
  "panel.companion.settings.deleteCompanion": { zh: "删除这位伙伴", en: "Delete this companion" },
  "panel.companion.settings.deleteConfirm": { zh: "确认删除", en: "Confirm delete" },
  "panel.companion.settings.deleteCancel": { zh: "再想想", en: "Cancel" },
  "panel.companion.settings.deleted": { zh: "伙伴已删除。", en: "Companion deleted." },
};
