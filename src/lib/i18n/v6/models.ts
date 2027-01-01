// lib/i18n/v6/models.ts — 0.6.0 模型与服务商面板（models）文案分片（FC-15；key 前缀 panel.models.*，只增不删）。
// 归属：W8-G。zh-CN 默认、en 兜底；与旧分片无 key 重叠（旧分片无 panel.models.* 前缀）。
// 接线：`src/lib/i18n/index.ts` 需登记 modelsV6Messages（共享文件，由 W8 收尾统一合入；
// 面板内 `src/panels/models/i18n.ts` 在未注册时自带回退查询，接线前后均可用）。

export const modelsV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板头 / 通用 ──
  "panel.models.title": { zh: "模型与服务商", en: "Models & Providers" },
  "panel.models.subtitle": {
    zh: "配置模型路由、默认模型、辅助模型、本地运行时与重试策略",
    en: "Configure model routes, default models, auxiliary models, local runtimes and retry policy",
  },
  "panel.models.tabsLabel": { zh: "模型与服务商分区", en: "Models and providers sections" },
  "panel.models.tab.providers": { zh: "提供商", en: "Providers" },
  "panel.models.tab.models": { zh: "模型", en: "Models" },
  "panel.models.tab.auxiliary": { zh: "辅助模型", en: "Auxiliary" },
  "panel.models.tab.runtime": { zh: "本地运行时", en: "Local runtimes" },
  "panel.models.tab.retry": { zh: "重试与超时", en: "Retry & timeouts" },
  "panel.models.loading": { zh: "正在加载…", en: "Loading…" },
  "panel.models.refresh": { zh: "刷新", en: "Refresh" },
  "panel.models.retry": { zh: "重试", en: "Retry" },
  "panel.models.save": { zh: "保存", en: "Save" },
  "panel.models.saving": { zh: "正在保存…", en: "Saving…" },
  "panel.models.cancel": { zh: "取消", en: "Cancel" },
  "panel.models.close": { zh: "关闭", en: "Close" },
  "panel.models.delete": { zh: "删除", en: "Delete" },
  "panel.models.add": { zh: "添加", en: "Add" },
  "panel.models.remove": { zh: "移除", en: "Remove" },
  "panel.models.saved": { zh: "已保存", en: "Saved" },
  "panel.models.savedRestart": {
    zh: "已保存；内核将按需重编译并重启以应用变更",
    en: "Saved; the kernel recompiles and restarts as needed to apply changes",
  },
  "panel.models.error.title": { zh: "出错了", en: "Something went wrong" },
  "panel.models.error.loadFailed": { zh: "加载失败：{message}", en: "Failed to load: {message}" },
  "panel.models.error.actionFailed": {
    zh: "操作失败：{message}",
    en: "Action failed: {message}",
  },
  "panel.models.error.retry": { zh: "重试", en: "Retry" },
  "panel.models.error.missingCredential.title": {
    zh: "缺少凭据（MISSING_CREDENTIAL）",
    en: "Missing credential (MISSING_CREDENTIAL)",
  },
  "panel.models.error.missingCredential.desc": {
    zh: "该服务商路由还没有可用的密钥。请在提供商页填写并保存密钥后重试。",
    en: "This provider route has no usable key yet. Enter and save a key on the Providers tab, then retry.",
  },
  "panel.models.error.missingCredential.cta": { zh: "去配置密钥", en: "Configure key" },
  "panel.models.error.noModel.title": {
    zh: "未配置默认模型（NO_MODEL）",
    en: "No default model (NO_MODEL)",
  },
  "panel.models.error.noModel.desc": {
    zh: "还没有可用的默认主模型。请在「模型」页选择服务商与模型并保存。",
    en: "There is no default primary model yet. Pick a provider route and model on the Models tab and save.",
  },
  "panel.models.error.noModel.cta": { zh: "去设置默认模型", en: "Set default model" },
  "panel.models.error.rateLimit.title": {
    zh: "请求过于频繁（RATE_LIMIT）",
    en: "Rate limited (RATE_LIMIT)",
  },
  "panel.models.error.rateLimit.desc": {
    zh: "服务商返回了限流错误；请稍后重试，或降低并发/频率。",
    en: "The provider throttled the request. Retry shortly, or slow down.",
  },
  "panel.models.error.rateLimit.cta": { zh: "稍后重试", en: "Retry" },
  "panel.models.error.schemaTooNew.title": {
    zh: "数据由更新版本的 my-chat 写入（SCHEMA_TOO_NEW）",
    en: "Data written by a newer my-chat (SCHEMA_TOO_NEW)",
  },
  "panel.models.error.schemaTooNew.desc": {
    zh: "当前版本只读；升级应用后才能修改模型配置。",
    en: "This version is read-only. Upgrade the app before changing model settings.",
  },
  "panel.models.error.readonlyBanner": {
    zh: "只读模式：数据 schema 高于当前版本，写操作已禁用。",
    en: "Read-only: the data schema is newer than this app; writes are disabled.",
  },
  "panel.models.empty.title": { zh: "暂无数据", en: "Nothing here yet" },
  "panel.models.empty.desc": { zh: "还没有可显示的内容。", en: "There is nothing to show yet." },

  // ── 提供商 tab ──
  "panel.models.providers.group.official": { zh: "官方", en: "Official" },
  "panel.models.providers.group.domestic": { zh: "国内", en: "China" },
  "panel.models.providers.group.aggregator": { zh: "聚合", en: "Aggregators" },
  "panel.models.providers.group.local": { zh: "本地", en: "Local" },
  "panel.models.providers.group.custom": { zh: "自定义", en: "Custom" },
  "panel.models.providers.configured": { zh: "已配置", en: "Configured" },
  "panel.models.providers.unconfigured": { zh: "未配置", en: "Not configured" },
  "panel.models.providers.noRoute": { zh: "未创建路由", en: "No route yet" },
  "panel.models.providers.enabled": { zh: "已启用", en: "Enabled" },
  "panel.models.providers.disabled": { zh: "已停用", en: "Disabled" },
  "panel.models.providers.open": { zh: "配置", en: "Configure" },
  "panel.models.providers.quickTest": { zh: "测试连接", en: "Test connection" },
  "panel.models.providers.testing": { zh: "正在测试连接…", en: "Testing connection…" },
  "panel.models.providers.testOk": {
    zh: "连接正常（{ms} ms，发现 {count} 个模型）",
    en: "Connection OK ({ms} ms, {count} models discovered)",
  },
  "panel.models.providers.testFail": {
    zh: "连接失败：{message}",
    en: "Connection failed: {message}",
  },
  "panel.models.providers.selectHint": {
    zh: "选择上方的服务商卡片查看或编辑路由配置。",
    en: "Pick a provider card above to view or edit its route.",
  },
  "panel.models.providers.createCustom": { zh: "新建自定义提供商", en: "New custom provider" },
  "panel.models.providers.customTitle": { zh: "自定义路由", en: "Custom route" },
  "panel.models.providers.importLegacy": { zh: "导入旧模型配置", en: "Import legacy models" },
  "panel.models.providers.importing": { zh: "正在导入…", en: "Importing…" },
  "panel.models.providers.importResult": {
    zh: "导入完成：新增路由 {created} 条，更新 {updated} 条，跳过 {skipped} 条",
    en: "Import finished: {created} created, {updated} updated, {skipped} skipped",
  },
  "panel.models.providers.legacyTitle": {
    zh: "迁移来的旧适配器与模型（只读）",
    en: "Migrated legacy adapters and models (read-only)",
  },
  "panel.models.providers.legacyEmpty": {
    zh: "没有迁移来的旧配置。",
    en: "No migrated legacy records.",
  },
  "panel.models.providers.legacyAdapters": {
    zh: "旧模板适配器：{n} 个",
    en: "Legacy template adapters: {n}",
  },
  "panel.models.providers.legacyModels": {
    zh: "旧模型记录：{n} 条",
    en: "Legacy model records: {n}",
  },
  "panel.models.providers.unverified": { zh: "未验证端点", en: "Unverified endpoint" },
  "panel.models.providers.apiAuto": { zh: "目录默认", en: "Catalog default" },

  // ── 路由编辑抽屉 ──
  "panel.models.editor.title": { zh: "路由配置：{route}", en: "Route: {route}" },
  "panel.models.editor.displayName": { zh: "显示名称", en: "Display name" },
  "panel.models.editor.enabled": { zh: "启用该路由", en: "Enable this route" },
  "panel.models.editor.api": { zh: "协议", en: "Protocol" },
  "panel.models.editor.apiCatalog": { zh: "由 pi-ai 目录决定", en: "From pi-ai catalog" },
  "panel.models.editor.baseURL": { zh: "端点地址 (baseURL)", en: "Endpoint (baseURL)" },
  "panel.models.editor.credentialRef": { zh: "凭据引用名", en: "Credential reference" },
  "panel.models.editor.builtin": { zh: "内置目录路由", en: "Built-in catalog route" },
  "panel.models.editor.models": { zh: "模型列表", en: "Models" },
  "panel.models.editor.addModel": { zh: "添加模型", en: "Add model" },
  "panel.models.editor.modelId": { zh: "模型 ID", en: "Model ID" },
  "panel.models.editor.contextWindow": { zh: "上下文窗口", en: "Context window" },
  "panel.models.editor.maxTokens": { zh: "最大输出", en: "Max output" },
  "panel.models.editor.discover": { zh: "从端点发现模型", en: "Discover models from endpoint" },
  "panel.models.editor.discovering": { zh: "正在发现模型…", en: "Discovering models…" },
  "panel.models.editor.discoverResult": {
    zh: "发现 {count} 个模型（已合并到列表）",
    en: "Discovered {count} models (merged into the list)",
  },
  "panel.models.editor.advanced": {
    zh: "高级项（compat / 上下文 / 输出）",
    en: "Advanced (compat / context / output)",
  },
  "panel.models.editor.compat": {
    zh: "兼容性开关 (compat)",
    en: "Compatibility switches (compat)",
  },
  "panel.models.editor.compat.supportsDeveloperRole": {
    zh: "支持 developer 角色",
    en: "Supports developer role",
  },
  "panel.models.editor.compat.supportsReasoningEffort": {
    zh: "支持 reasoning_effort",
    en: "Supports reasoning_effort",
  },
  "panel.models.editor.compat.thinkingFormat": { zh: "thinkingFormat", en: "thinkingFormat" },
  "panel.models.editor.compat.maxTokensField": { zh: "maxTokensField", en: "maxTokensField" },
  "panel.models.editor.compat.thinkingTokenBudgetField": {
    zh: "thinkingTokenBudgetField",
    en: "thinkingTokenBudgetField",
  },
  "panel.models.editor.defaultContextWindow": {
    zh: "默认上下文窗口",
    en: "Default context window",
  },
  "panel.models.editor.defaultMaxTokens": { zh: "默认最大输出", en: "Default max output" },
  "panel.models.editor.reasoningEffort": { zh: "路由默认思考强度", en: "Route reasoning effort" },
  "panel.models.editor.strength": { zh: "思考强度映射", en: "Reasoning efforts" },
  "panel.models.editor.strengthUnsupported": {
    zh: "该模型不支持思考强度 (false)",
    en: "Model does not support reasoning effort (false)",
  },
  "panel.models.editor.none": { zh: "不指定", en: "Unset" },
  "panel.models.editor.saveRoute": { zh: "保存路由", en: "Save route" },
  "panel.models.editor.setDefault": { zh: "设为默认", en: "Set as default" },
  "panel.models.editor.test": { zh: "测试连接", en: "Test connection" },
  "panel.models.editor.deleteRoute": { zh: "删除路由", en: "Delete route" },
  "panel.models.editor.noModels": {
    zh: "还没有模型；自定义路由至少需要一个模型。",
    en: "No models yet; a custom route needs at least one model.",
  },
  "panel.models.editor.customNote": {
    zh: "自定义路由必须填写协议、端点与至少一个模型；内置目录路由可留空由目录决定。",
    en: "A custom route needs protocol, endpoint and at least one model; catalog routes may stay empty.",
  },
  "panel.models.editor.routeId": { zh: "路由 ID", en: "Route ID" },
  "panel.models.editor.routeIdHint": {
    zh: "小写字母/数字/连字符，≤48 字符（如 my-gateway）",
    en: "Lowercase letters, digits and dashes, ≤48 chars (e.g. my-gateway)",
  },
  "panel.models.editor.invalid": { zh: "表单有误：{fields}", en: "Invalid form: {fields}" },
  "panel.models.editor.defaultSet": {
    zh: "已设为默认：{route} / {model}",
    en: "Default set to {route} / {model}",
  },
  "panel.models.editor.noModelToDefault": {
    zh: "该路由还没有模型，无法设为默认",
    en: "This route has no model yet; cannot set as default",
  },
  "panel.models.editor.saveFirstForDefault": {
    zh: "请先保存路由，再设为默认",
    en: "Save the route before setting it as default",
  },
  "panel.models.editor.deleteConfirm": {
    zh: "确认删除路由 {route}？该操作不可撤销。",
    en: "Delete route {route}? This cannot be undone.",
  },
  "panel.models.editor.discoverEmpty": {
    zh: "未从端点发现模型",
    en: "No models discovered from the endpoint",
  },
  "panel.models.providers.deleteDone": { zh: "已删除路由：{route}", en: "Route deleted: {route}" },
  "panel.models.providers.routeEditorHint": {
    zh: "内置目录路由的协议/端点可留空由 pi-ai 目录决定；自定义路由必须填写协议、端点与模型。",
    en: "Catalog routes may leave protocol/endpoint empty (pi-ai catalog decides); custom routes need protocol, endpoint and models.",
  },
  "panel.models.cred.saveFirst": {
    zh: "保存路由后再设置密钥（凭据引用名见上）。",
    en: "Save the route before setting a key (see the credential reference above).",
  },
  "panel.models.cred.needKey": { zh: "请先输入密钥", en: "Enter a key first" },

  // ── 凭据 ──
  "panel.models.cred.title": { zh: "凭据", en: "Credential" },
  "panel.models.cred.ref": { zh: "引用名", en: "Reference" },
  "panel.models.cred.status": { zh: "状态", en: "Status" },
  "panel.models.cred.masked": { zh: "已保存（掩码 {masked}）", en: "Saved (masked {masked})" },
  "panel.models.cred.maskedGeneric": { zh: "已保存（已掩码）", en: "Saved (masked)" },
  "panel.models.cred.unconfigured": { zh: "未设置密钥", en: "No key set" },
  "panel.models.cred.readonly": { zh: "只读（不可写）", en: "Read-only (not writable)" },
  "panel.models.cred.placeholder": {
    zh: "输入新密钥（保存后只显示掩码）",
    en: "Enter a new key (only a mask is shown after saving)",
  },
  "panel.models.cred.saveKey": { zh: "保存密钥", en: "Save key" },
  "panel.models.cred.clearKey": { zh: "清除密钥", en: "Clear key" },
  "panel.models.cred.saved": { zh: "密钥已保存（仅显示掩码）", en: "Key saved (mask only)" },
  "panel.models.cred.cleared": { zh: "密钥已清除", en: "Key cleared" },
  "panel.models.cred.hint": {
    zh: "密钥只写入系统凭据库；此处只显示引用名与掩码，绝不显示明文。",
    en: "Keys are stored in the OS credential vault; only the reference name and a mask are shown here.",
  },
  "panel.models.cred.required": {
    zh: "该服务商缺少密钥：填写并保存密钥后才能调用模型。",
    en: "This provider has no key. Enter and save a key before calling models.",
  },
  "panel.models.cred.localNone": {
    zh: "本地路由不需要密钥。",
    en: "Local routes need no key.",
  },

  // ── 模型 tab ──
  "panel.models.models.currentTitle": { zh: "默认主模型", en: "Default primary model" },
  "panel.models.models.noDefault": {
    zh: "尚未设置默认模型。",
    en: "No default model is set yet.",
  },
  "panel.models.models.route": { zh: "服务商路由", en: "Provider route" },
  "panel.models.models.model": { zh: "模型", en: "Model" },
  "panel.models.models.reasoning": { zh: "思考强度", en: "Reasoning effort" },
  "panel.models.models.reasoningAuto": { zh: "默认（不指定）", en: "Default (unset)" },
  "panel.models.models.reasoningUnsupported": {
    zh: "该模型不支持思考强度",
    en: "This model does not support reasoning effort",
  },
  "panel.models.models.maxTokens": { zh: "输出上限 (maxTokens)", en: "Max output (maxTokens)" },
  "panel.models.models.temperature": { zh: "温度 (temperature)", en: "Temperature" },
  "panel.models.models.topP": { zh: "Top P", en: "Top P" },
  "panel.models.models.stop": { zh: "停止词（逗号分隔）", en: "Stop sequences (comma separated)" },
  "panel.models.models.saveDefault": { zh: "保存默认", en: "Save default" },
  "panel.models.models.myModels": { zh: "我的模型", en: "My models" },
  "panel.models.models.use": { zh: "设为主模型", en: "Use as primary" },
  "panel.models.models.unnamed": { zh: "未命名路由", en: "Unnamed route" },
  "panel.models.models.builtinCatalog": {
    zh: "使用目录内置模型（手动填写模型 ID）",
    en: "Use catalog models (type a model id)",
  },
  "panel.models.models.pickRouteFirst": {
    zh: "请先选择服务商路由",
    en: "Pick a provider route first",
  },
  "panel.models.models.needModel": { zh: "请选择或填写模型", en: "Pick or type a model" },
  "panel.models.models.modelManual": { zh: "手动输入模型 ID", en: "Type a model id" },
  "panel.models.models.wrappersNote": {
    zh: "模型包装器在「预设」面板管理；项目指令对应工作区 AGENTS.md。",
    en: "Model wrappers live in the Presets panel; project instructions map to AGENTS.md in the workspace.",
  },

  // ── 辅助模型 tab ──
  "panel.models.aux.title": { zh: "辅助模型", en: "Auxiliary models" },
  "panel.models.aux.desc": {
    zh: "会话标题、翻译、时间线报告与自动审查各选：自动 / 跟随主模型 / 指定路由与模型。",
    en: "Session title, translation, timeline report and auto review each pick: automatic / follow primary / specific route and model.",
  },
  "panel.models.aux.slot.session-title": { zh: "会话标题", en: "Session title" },
  "panel.models.aux.slot.translation": { zh: "翻译", en: "Translation" },
  "panel.models.aux.slot.timeline-report": { zh: "时间线报告", en: "Timeline report" },
  "panel.models.aux.slot.auto-review": { zh: "自动审查", en: "Auto review" },
  "panel.models.aux.mode.auto": { zh: "自动", en: "Automatic" },
  "panel.models.aux.mode.primary": { zh: "跟随主模型", en: "Follow primary" },
  "panel.models.aux.mode.specific": { zh: "指定", en: "Specific" },
  "panel.models.aux.route": { zh: "路由", en: "Route" },
  "panel.models.aux.model": { zh: "模型", en: "Model" },
  "panel.models.aux.saveSlot": { zh: "保存", en: "Save" },
  "panel.models.aux.clearSlot": { zh: "清除", en: "Clear" },
  "panel.models.aux.cleared": { zh: "已清除：{slot}", en: "Cleared: {slot}" },
  "panel.models.aux.specificIncomplete": {
    zh: "「指定」模式需要选择路由与模型",
    en: "Specific mode needs a route and a model",
  },

  // ── 本地运行时 tab ──
  "panel.models.runtime.title": { zh: "本地运行时", en: "Local runtimes" },
  "panel.models.runtime.desc": {
    zh: "llama-server / sd-server / whisper / OCR 语言包的状态与启停（经 runtimes 命名空间）。",
    en: "Status and lifecycle of llama-server / sd-server / whisper / OCR data (via the runtimes namespace).",
  },
  "panel.models.runtime.comp.llama": {
    zh: "llama-server（本地 GGUF）",
    en: "llama-server (local GGUF)",
  },
  "panel.models.runtime.comp.sdcpp": {
    zh: "sd-server（本地绘图）",
    en: "sd-server (local images)",
  },
  "panel.models.runtime.comp.whisper": {
    zh: "whisper（本地转写）",
    en: "whisper (local transcription)",
  },
  "panel.models.runtime.comp.ocr-data": { zh: "OCR 语言包（tessdata）", en: "OCR data (tessdata)" },
  "panel.models.runtime.installed": { zh: "已安装", en: "Installed" },
  "panel.models.runtime.notInstalled": { zh: "未安装", en: "Not installed" },
  "panel.models.runtime.bundled": { zh: "随包内置", en: "Bundled" },
  "panel.models.runtime.path": { zh: "路径：{path}", en: "Path: {path}" },
  "panel.models.runtime.bytes": { zh: "体积：{bytes}", en: "Size: {bytes}" },
  "panel.models.runtime.running": { zh: "运行中（端口 {port}）", en: "Running (port {port})" },
  "panel.models.runtime.runningNoPort": { zh: "运行中", en: "Running" },
  "panel.models.runtime.stopped": { zh: "未运行", en: "Stopped" },
  "panel.models.runtime.start": { zh: "启动", en: "Start" },
  "panel.models.runtime.stop": { zh: "停止", en: "Stop" },
  "panel.models.runtime.starting": { zh: "正在启动…", en: "Starting…" },
  "panel.models.runtime.llamaPort": { zh: "llama-server 固定端口", en: "llama-server fixed port" },
  "panel.models.runtime.savePort": { zh: "保存端口", en: "Save port" },
  "panel.models.runtime.pickLlamaModel": { zh: "选择 GGUF 模型文件", en: "Pick a GGUF model file" },
  "panel.models.runtime.pickSdModel": { zh: "选择 SD 模型文件", en: "Pick an SD model file" },
  "panel.models.runtime.ctxSize": { zh: "上下文长度 (ctx)", en: "Context size (ctx)" },
  "panel.models.runtime.gpuLayers": { zh: "GPU 层数", en: "GPU layers" },
  "panel.models.runtime.noModelPicked": { zh: "未选择模型文件", en: "No model file picked" },
  "panel.models.runtime.modelPicked": { zh: "模型：{path}", en: "Model: {path}" },
  "panel.models.runtime.ensureOcr": { zh: "下载/校验 OCR 语言包", en: "Install OCR data" },
  "panel.models.runtime.ocrRequested": {
    zh: "已请求安装 OCR 语言包",
    en: "OCR data install requested",
  },
  "panel.models.runtime.kernelProviders": {
    zh: "内核已注册的提供方（llm/listProviders）",
    en: "Providers registered in the kernel (llm/listProviders)",
  },
  "panel.models.runtime.kernelProvidersEmpty": {
    zh: "内核未报告任何已注册提供方",
    en: "The kernel reports no registered providers",
  },
  "panel.models.runtime.whisperModel": { zh: "Whisper 模型", en: "Whisper model" },
  "panel.models.runtime.whisperPresent": { zh: "已就绪", en: "Ready" },
  "panel.models.runtime.whisperAbsent": { zh: "未下载", en: "Not downloaded" },
  "panel.models.runtime.unknown": { zh: "状态未知", en: "Unknown" },
  "panel.models.runtime.startRequested": {
    zh: "已请求启动本地运行时",
    en: "Local runtime start requested",
  },
  "panel.models.runtime.whisperDownloadRequested": {
    zh: "已开始下载 whisper {size} 模型",
    en: "Started downloading the whisper {size} model",
  },
  "panel.models.runtime.whisperDownload.tiny": { zh: "下载 tiny 模型", en: "Download tiny model" },
  "panel.models.runtime.whisperDownload.base": { zh: "下载 base 模型", en: "Download base model" },
  "panel.models.runtime.whisperDownload.small": {
    zh: "下载 small 模型",
    en: "Download small model",
  },
  "panel.models.runtime.unsupported": {
    zh: "当前宿主不支持该操作：{message}",
    en: "This host does not support the action: {message}",
  },
  "panel.models.runtime.portHint": {
    zh: "固定端口写入 providers/runtime（local-llama 路由的 baseURL 按它生成）。",
    en: "The fixed port is stored in providers/runtime (the local-llama route baseURL derives from it).",
  },

  // ── 重试与超时 tab ──
  "panel.models.retry.title": { zh: "重试与超时", en: "Retry & timeouts" },
  "panel.models.retry.desc": {
    zh: "按路由设置失败重试策略与流空闲超时；保存后内核会重编译 overlay 并重启。",
    en: "Set retry policy and stream idle timeout per route; saving makes the kernel recompile the overlay and restart.",
  },
  "panel.models.retry.route": { zh: "选择路由", en: "Route" },
  "panel.models.retry.maxRetries": { zh: "最大重试次数", en: "Max retries" },
  "panel.models.retry.retryableCodes": {
    zh: "可重试错误码（逗号分隔）",
    en: "Retryable codes (comma separated)",
  },
  "panel.models.retry.initialDelayMs": { zh: "初始退避 (ms)", en: "Initial delay (ms)" },
  "panel.models.retry.maxDelayMs": { zh: "最大退避 (ms)", en: "Max delay (ms)" },
  "panel.models.retry.jitterRatio": { zh: "抖动比例 (0..1)", en: "Jitter ratio (0..1)" },
  "panel.models.retry.streamIdleTimeoutMs": {
    zh: "流空闲超时 (ms)",
    en: "Stream idle timeout (ms)",
  },
  "panel.models.retry.save": { zh: "保存重试策略", en: "Save retry policy" },
  "panel.models.retry.saved": { zh: "重试策略已保存", en: "Retry policy saved" },
  "panel.models.retry.hint": {
    zh: "默认流空闲超时 300000 ms；留空表示使用内核默认。",
    en: "Default stream idle timeout is 300000 ms; leave empty to use the kernel default.",
  },
  "panel.models.retry.empty": {
    zh: "请至少填写一项重试策略或流空闲超时",
    en: "Fill in at least one retry policy field or the stream idle timeout",
  },
  "panel.models.retry.noRoutes": {
    zh: "还没有路由可配置；请先在「提供商」页创建路由。",
    en: "No routes to configure yet; create one on the Providers tab first.",
  },
};
