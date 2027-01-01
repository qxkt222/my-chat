// lib/i18n/v6/mcp.ts — 0.6.0 mcp 面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 key 不删）。
// 范围：src/panels/mcp/**（服务器 CRUD / 工具与策略矩阵 / 授权 / 对话白名单 / 审计）。
// 前缀 panel.mcp.* 与旧分片（mcp.* / settings.mcp / chat.mcp*）无冲突；键只增不删；zh-CN 默认、en 兜底。

export const mcpV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板头 / 通用 ──
  "panel.mcp.title": { zh: "MCP 服务器", en: "MCP servers" },
  "panel.mcp.subtitle": {
    zh: "管理 MCP 服务器、工具策略、授权、对话白名单与调用审计",
    en: "Manage MCP servers, tool policies, grants, chat whitelist and call audit",
  },
  "panel.mcp.tabsLabel": { zh: "MCP 分区", en: "MCP sections" },
  "panel.mcp.tab.servers": { zh: "服务器", en: "Servers" },
  "panel.mcp.tab.tools": { zh: "工具与策略", en: "Tools & policy" },
  "panel.mcp.tab.grants": { zh: "授权", en: "Grants" },
  "panel.mcp.tab.lite": { zh: "对话白名单", en: "Chat whitelist" },
  "panel.mcp.tab.audit": { zh: "审计", en: "Audit" },
  "panel.mcp.refresh": { zh: "刷新", en: "Refresh" },
  "panel.mcp.retry": { zh: "重试", en: "Retry" },
  "panel.mcp.loading": { zh: "正在加载 MCP 配置…", en: "Loading MCP configuration…" },
  "panel.mcp.loadFailed": { zh: "加载失败", en: "Failed to load" },
  "panel.mcp.cancel": { zh: "取消", en: "Cancel" },
  "panel.mcp.save": { zh: "保存", en: "Save" },
  "panel.mcp.saveBusy": { zh: "保存中…", en: "Saving…" },
  "panel.mcp.actionFailed": { zh: "操作失败：{message}", en: "Action failed: {message}" },
  "panel.mcp.none": { zh: "—", en: "—" },

  // ── 内核降级 ──
  "panel.mcp.kernel.connecting": { zh: "正在连接内核…", en: "Connecting to the kernel…" },
  "panel.mcp.kernel.down": {
    zh: "内核暂不可用，MCP 面板暂不可用",
    en: "Kernel unavailable; the MCP panel is unavailable",
  },
  "panel.mcp.kernel.degraded": { zh: "内核响应较慢（降级）", en: "Kernel is slow (degraded)" },
  "panel.mcp.kernel.retryHint": {
    zh: "内核恢复后会自动重新加载；也可以手动重试",
    en: "The panel reloads automatically when the kernel recovers, or retry manually",
  },
  "panel.mcp.kernel.retry": { zh: "重试连接", en: "Retry connection" },

  // ── 错误码 / 只读 ──
  "panel.mcp.schemaTooNewTitle": {
    zh: "数据由更新版本写入",
    en: "Data written by a newer version",
  },
  "panel.mcp.schemaTooNew": {
    zh: "数据由更新版本写入（SCHEMA_TOO_NEW），面板已切换为只读",
    en: "Data was written by a newer version (SCHEMA_TOO_NEW); the panel is read-only",
  },
  "panel.mcp.err.invalidArgument": {
    zh: "参数不合法：{message}",
    en: "Invalid arguments: {message}",
  },
  "panel.mcp.err.conflict": {
    zh: "serverName 已被其它服务器占用：{message}",
    en: "serverName is already used by another server: {message}",
  },
  "panel.mcp.err.notFound": {
    zh: "服务器不存在（可能已被删除）：{message}",
    en: "Server not found (it may have been deleted): {message}",
  },
  "panel.mcp.err.credentialsUnavailable": {
    zh: "凭据服务不可用，无法安全保存敏感值：{message}",
    en: "Credentials service unavailable; cannot store secrets safely: {message}",
  },
  "panel.mcp.err.storageUnavailable": {
    zh: "MCP 存储暂不可用：{message}",
    en: "MCP storage unavailable: {message}",
  },
  "panel.mcp.err.schemaTooNew": {
    zh: "数据由更新版本写入（SCHEMA_TOO_NEW），面板已切换为只读",
    en: "Data was written by a newer version (SCHEMA_TOO_NEW); the panel is read-only",
  },
  "panel.mcp.err.kernelUnavailable": {
    zh: "内核暂不可用：{message}",
    en: "Kernel unavailable: {message}",
  },
  "panel.mcp.err.generic": { zh: "操作失败：{message}", en: "Action failed: {message}" },

  // ── 服务器 tab ──
  "panel.mcp.servers.count": { zh: "共 {n} 台服务器", en: "{n} servers" },
  "panel.mcp.servers.new": { zh: "添加服务器", en: "Add server" },
  "panel.mcp.servers.empty": { zh: "还没有 MCP 服务器", en: "No MCP servers yet" },
  "panel.mcp.servers.emptyHint": {
    zh: "添加一台 stdio MCP 服务器（command + args + env）",
    en: "Add a stdio MCP server (command + args + env)",
  },
  "panel.mcp.servers.enabled": { zh: "已启用", en: "Enabled" },
  "panel.mcp.servers.disabled": { zh: "已停用", en: "Disabled" },
  "panel.mcp.servers.enable": { zh: "启用", en: "Enable" },
  "panel.mcp.servers.disable": { zh: "停用", en: "Disable" },
  "panel.mcp.servers.enabledDone": { zh: "已启用服务器「{name}」", en: "Enabled server “{name}”" },
  "panel.mcp.servers.disabledDone": {
    zh: "已停用服务器「{name}」",
    en: "Disabled server “{name}”",
  },
  "panel.mcp.servers.edit": { zh: "编辑", en: "Edit" },
  "panel.mcp.servers.delete": { zh: "删除", en: "Delete" },
  "panel.mcp.servers.confirmDelete": { zh: "确认删除", en: "Confirm delete" },
  "panel.mcp.servers.deleteConfirm": {
    zh: "删除服务器「{name}」及其策略、授权与对话白名单（审计记录保留）？",
    en: "Delete server “{name}” with its policies, grants and chat whitelist (audit history is kept)?",
  },
  "panel.mcp.servers.deleted": { zh: "已删除服务器「{name}」", en: "Deleted server “{name}”" },
  "panel.mcp.servers.reconnect": { zh: "重连", en: "Reconnect" },
  "panel.mcp.servers.reconnecting": { zh: "重连中…", en: "Reconnecting…" },
  "panel.mcp.servers.reconnected": {
    zh: "已请求重连「{name}」",
    en: "Reconnect requested for “{name}”",
  },
  "panel.mcp.servers.reconnectUnavailable": {
    zh: "mcpManager 服务不可用，无法重连",
    en: "mcpManager service unavailable; cannot reconnect",
  },
  "panel.mcp.servers.reconnectFailed": {
    zh: "重连失败：{message}",
    en: "Reconnect failed: {message}",
  },
  "panel.mcp.servers.probe": { zh: "探测工具", en: "Probe tools" },
  "panel.mcp.servers.probing": { zh: "探测中…", en: "Probing…" },
  "panel.mcp.servers.probeUpdated": { zh: "探测完成：{n} 个工具", en: "Probe finished: {n} tools" },
  "panel.mcp.servers.probeFailed": { zh: "探测失败：{message}", en: "Probe failed: {message}" },
  "panel.mcp.servers.probeUnavailable": {
    zh: "mcpManager 服务不可用，无法探测工具",
    en: "mcpManager service unavailable; cannot probe tools",
  },
  "panel.mcp.servers.transport": { zh: "传输", en: "Transport" },
  "panel.mcp.servers.transportStdioOnly": {
    zh: "本版本内核 mcpPolicy 仅支持 stdio 传输",
    en: "This kernel version's mcpPolicy supports stdio transport only",
  },
  "panel.mcp.servers.command": { zh: "命令", en: "Command" },
  "panel.mcp.servers.args": { zh: "参数", en: "Arguments" },
  "panel.mcp.servers.argsCount": { zh: "{n} 个参数", en: "{n} args" },
  "panel.mcp.servers.envCount": { zh: "{n} 个环境变量", en: "{n} env vars" },
  "panel.mcp.servers.env": { zh: "环境变量", en: "Environment" },
  "panel.mcp.servers.envHint": {
    zh: "敏感值只显示凭据引用（credential ref）与掩码，明文永不回显",
    en: "Sensitive values show only the credential ref and a mask; plaintext is never echoed",
  },
  "panel.mcp.servers.envRef": { zh: "凭据引用", en: "Credential ref" },
  "panel.mcp.servers.envMasked": { zh: "已保存（掩码）", en: "Stored (masked)" },
  "panel.mcp.servers.envEmpty": { zh: "（空）", en: "(empty)" },
  "panel.mcp.servers.envHidden": { zh: "已隐藏", en: "Hidden" },
  "panel.mcp.servers.envKey": { zh: "变量名", en: "Variable" },
  "panel.mcp.servers.envValue": { zh: "新值", en: "New value" },
  "panel.mcp.servers.envValuePlaceholder": {
    zh: "输入新密钥（将写入凭据库）或 ${credential:REF} 模板",
    en: "Enter a new secret (stored in the vault) or a ${credential:REF} template",
  },
  "panel.mcp.servers.envKeepHint": {
    zh: "留空表示保持已保存的引用不变；填新值会覆盖为新的凭据引用",
    en: "Leave empty to keep the stored reference; a new value replaces it with a fresh credential ref",
  },
  "panel.mcp.servers.envAdd": { zh: "添加变量", en: "Add variable" },
  "panel.mcp.servers.envRemove": { zh: "移除", en: "Remove" },
  "panel.mcp.servers.envBlocked": {
    zh: "环境变量 {name} 不允许覆盖（高危变量）",
    en: "Environment variable {name} may not be overridden (blocked key)",
  },
  "panel.mcp.servers.form.newTitle": { zh: "添加 MCP 服务器", en: "Add MCP server" },
  "panel.mcp.servers.form.editTitle": { zh: "编辑服务器：{name}", en: "Edit server: {name}" },
  "panel.mcp.servers.form.name": { zh: "显示名称", en: "Display name" },
  "panel.mcp.servers.form.namePlaceholder": { zh: "例如 filesystem", en: "e.g. filesystem" },
  "panel.mcp.servers.form.serverName": { zh: "serverName", en: "serverName" },
  "panel.mcp.servers.form.serverNamePlaceholder": {
    zh: "可选；留空自动生成",
    en: "Optional; auto-generated when empty",
  },
  "panel.mcp.servers.form.serverNameHint": {
    zh: "工具名前缀 mcp__<serverName>__<tool>；只能包含字母、数字、_ 和 -，最长 32",
    en: "Tool name prefix mcp__<serverName>__<tool>; letters, digits, _ and - only, up to 32",
  },
  "panel.mcp.servers.form.command": { zh: "命令", en: "Command" },
  "panel.mcp.servers.form.commandPlaceholder": { zh: "例如 npx 或 node", en: "e.g. npx or node" },
  "panel.mcp.servers.form.args": { zh: "参数（每行一个）", en: "Arguments (one per line)" },
  "panel.mcp.servers.form.argsPlaceholder": {
    zh: "每行一个参数，例如 -y",
    en: "One argument per line, e.g. -y",
  },
  "panel.mcp.servers.form.env": { zh: "环境变量", en: "Environment" },
  "panel.mcp.servers.form.envKeyPlaceholder": {
    zh: "变量名，如 API_KEY",
    en: "Variable, e.g. API_KEY",
  },
  "panel.mcp.servers.form.errName": { zh: "名称不能为空", en: "Name is required" },
  "panel.mcp.servers.form.errCommand": { zh: "命令不能为空", en: "Command is required" },
  "panel.mcp.servers.form.errServerName": {
    zh: "serverName 只能包含字母、数字、_ 和 -，长度 1–32",
    en: "serverName must match [A-Za-z0-9_-]{1,32}",
  },
  "panel.mcp.servers.form.errEnvKey": {
    zh: "环境变量名不能为空",
    en: "Environment variable name is required",
  },
  "panel.mcp.servers.form.errEnvDup": {
    zh: "环境变量名重复：{name}",
    en: "Duplicate environment variable: {name}",
  },
  "panel.mcp.servers.form.errEnvBlocked": {
    zh: "环境变量 {name} 不允许覆盖（高危变量）",
    en: "Environment variable {name} may not be overridden (blocked key)",
  },
  "panel.mcp.servers.form.secretNote": {
    zh: "新输入的密钥只经内核写入凭据库并保存为引用，不会回显",
    en: "New secrets are written to the vault by the kernel and stored as references only; they are never echoed",
  },
  "panel.mcp.servers.form.saved": {
    zh: "已保存服务器「{name}」（serverName：{serverName}）",
    en: "Saved server “{name}” (serverName: {serverName})",
  },

  // ── 运行状态（mcpManager 透传） ──
  "panel.mcp.status.label": { zh: "运行状态", en: "Runtime status" },
  "panel.mcp.status.connected": { zh: "已连接（{n} 个工具）", en: "Connected ({n} tools)" },
  "panel.mcp.status.connecting": { zh: "连接中…", en: "Connecting…" },
  "panel.mcp.status.reconnecting": {
    zh: "重连中（第 {attempt} 次）",
    en: "Reconnecting (attempt {attempt})",
  },
  "panel.mcp.status.failed": { zh: "连接失败", en: "Failed" },
  "panel.mcp.status.waitingCredentials": { zh: "等待凭据", en: "Waiting for credentials" },
  "panel.mcp.status.waitingAuthorization": { zh: "等待授权", en: "Waiting for authorization" },
  "panel.mcp.status.disabled": { zh: "已停用", en: "Disabled" },
  "panel.mcp.status.closed": { zh: "已关闭", en: "Closed" },
  "panel.mcp.status.unknown": { zh: "未知状态（{state}）", en: "Unknown state ({state})" },
  "panel.mcp.status.lastError": { zh: "最近错误：{message}", en: "Last error: {message}" },
  "panel.mcp.status.managerUnavailable": {
    zh: "mcpManager 原生服务不可用：仅显示配置，无法探测或重连",
    en: "mcpManager native service unavailable: configuration only, probing and reconnecting are disabled",
  },
  "panel.mcp.status.stale": {
    zh: "该服务器尚未被 mcpManager 识别（配置变更后需重启内核生效）",
    en: "Not yet known to mcpManager (restart the kernel for config changes to take effect)",
  },

  // ── 工具与策略 tab ──
  "panel.mcp.tools.title": { zh: "工具浏览与策略矩阵", en: "Tool browser & policy matrix" },
  "panel.mcp.tools.hint": {
    zh: "工具名形如 mcp__<serverName>__<tool>；未设置时默认 ask，工具级策略优先于 *",
    en: "Tool names look like mcp__<serverName>__<tool>; unset defaults to ask, tool-level policy beats *",
  },
  "panel.mcp.tools.server": { zh: "服务器", en: "Server" },
  "panel.mcp.tools.noServers": { zh: "还没有服务器", en: "No servers yet" },
  "panel.mcp.tools.probe": { zh: "探测工具", en: "Probe tools" },
  "panel.mcp.tools.probing": { zh: "正在探测…", en: "Probing…" },
  "panel.mcp.tools.probeFailed": { zh: "探测失败：{message}", en: "Probe failed: {message}" },
  "panel.mcp.tools.probeEmpty": { zh: "服务器未返回任何工具", en: "The server returned no tools" },
  "panel.mcp.tools.truncated": {
    zh: "工具列表已被截断，仅显示前 {n} 个",
    en: "Tool list truncated, showing the first {n}",
  },
  "panel.mcp.tools.serverInfo": { zh: "来自 {name} {version}", en: "via {name} {version}" },
  "panel.mcp.tools.toolColumn": { zh: "工具", en: "Tool" },
  "panel.mcp.tools.policyColumn": {
    zh: "策略（未设置 = 默认 ask）",
    en: "Policy (unset = default ask)",
  },
  "panel.mcp.tools.wildcard": { zh: "整台服务器（*）", en: "Entire server (*)" },
  "panel.mcp.tools.actInherit": { zh: "默认", en: "Default" },
  "panel.mcp.tools.actAllow": { zh: "allow", en: "allow" },
  "panel.mcp.tools.actAsk": { zh: "ask", en: "ask" },
  "panel.mcp.tools.actDeny": { zh: "deny", en: "deny" },
  "panel.mcp.tools.policySaved": {
    zh: "已设置 mcp__{server}__{tool} 策略为 {action}",
    en: "Policy for mcp__{server}__{tool} set to {action}",
  },
  "panel.mcp.tools.wildcardSaved": {
    zh: "已设置服务器 {server} 的 * 策略为 {action}",
    en: "Policy * for server {server} set to {action}",
  },
  "panel.mcp.tools.policyCleared": {
    zh: "已清除 mcp__{server}__{tool} 的策略",
    en: "Policy for mcp__{server}__{tool} cleared",
  },
  "panel.mcp.tools.wildcardCleared": {
    zh: "已清除服务器 {server} 的 * 策略",
    en: "Policy * for server {server} cleared",
  },
  "panel.mcp.tools.addToolLabel": { zh: "添加自定义工具名", en: "Add custom tool name" },
  "panel.mcp.tools.addToolPlaceholder": {
    zh: "工具原始名（不含 mcp__ 前缀）",
    en: "Raw tool name (without the mcp__ prefix)",
  },
  "panel.mcp.tools.addTool": { zh: "添加", en: "Add" },
  "panel.mcp.tools.addToolInvalid": { zh: "工具名不能为空", en: "Tool name is required" },
  "panel.mcp.tools.evalTitle": { zh: "决策预览", en: "Decision preview" },
  "panel.mcp.tools.evalPlaceholder": {
    zh: "完整工具名，如 mcp__filesystem__read_file",
    en: "Full tool name, e.g. mcp__filesystem__read_file",
  },
  "panel.mcp.tools.evalButton": { zh: "预览裁决", en: "Evaluate" },
  "panel.mcp.tools.evalBusy": { zh: "正在求值…", en: "Evaluating…" },
  "panel.mcp.tools.evalEmpty": { zh: "请输入工具名", en: "Enter a tool name" },
  "panel.mcp.tools.evalNotMcp": {
    zh: "不是 MCP 工具（非 mcp__ 前缀）",
    en: "Not an MCP tool (no mcp__ prefix)",
  },
  "panel.mcp.tools.evalResult": {
    zh: "裁决：{decision}（{source}）",
    en: "Decision: {decision} ({source})",
  },
  "panel.mcp.tools.evalViaGrant": { zh: "来自授权", en: "via grant" },
  "panel.mcp.tools.evalViaPolicy": { zh: "来自策略", en: "via policy" },
  "panel.mcp.tools.evalUnknownServer": {
    zh: "（serverName 未配置）",
    en: "(serverName not configured)",
  },
  "panel.mcp.tools.evalFailed": {
    zh: "决策预览失败：{message}",
    en: "Evaluation failed: {message}",
  },

  // ── 授权 tab ──
  "panel.mcp.grants.title": { zh: "授权（grants）", en: "Grants" },
  "panel.mcp.grants.hint": {
    zh: "有效授权让对应工具在策略裁决时直接放行；过期授权自动忽略",
    en: "Active grants allow the matching tool during policy evaluation; expired grants are ignored",
  },
  "panel.mcp.grants.empty": { zh: "暂无有效授权", en: "No active grants" },
  "panel.mcp.grants.permanent": { zh: "永久", en: "Permanent" },
  "panel.mcp.grants.oneTime": {
    zh: "一次性（下次调用消费）",
    en: "One-time (consumed by the next call)",
  },
  "panel.mcp.grants.expired": { zh: "已过期", en: "Expired" },
  "panel.mcp.grants.expiresAt": {
    zh: "过期时间：{time}（剩余 {minutes} 分钟）",
    en: "Expires {time} ({minutes} min left)",
  },
  "panel.mcp.grants.revoke": { zh: "撤销", en: "Revoke" },
  "panel.mcp.grants.revoked": {
    zh: "已撤销 mcp__{server}__{tool} 的授权",
    en: "Revoked grant for mcp__{server}__{tool}",
  },
  "panel.mcp.grants.allTools": { zh: "全部工具（*）", en: "All tools (*)" },
  "panel.mcp.grants.serverColumn": { zh: "服务器", en: "Server" },
  "panel.mcp.grants.toolColumn": { zh: "工具", en: "Tool" },
  "panel.mcp.grants.expiryColumn": { zh: "过期", en: "Expiry" },
  "panel.mcp.grants.actionsColumn": { zh: "操作", en: "Actions" },
  "panel.mcp.grants.form.title": { zh: "添加授权", en: "Add grant" },
  "panel.mcp.grants.form.server": { zh: "服务器", en: "Server" },
  "panel.mcp.grants.form.tool": { zh: "工具", en: "Tool" },
  "panel.mcp.grants.form.minutes": {
    zh: "有效期（分钟；0 = 永久；1–525600）",
    en: "Duration (minutes; 0 = permanent; 1–525600)",
  },
  "panel.mcp.grants.form.grant": { zh: "授权", en: "Grant" },
  "panel.mcp.grants.form.grantOnce": { zh: "一次性授权", en: "Grant once" },
  "panel.mcp.grants.form.needServer": { zh: "请先选择服务器", en: "Pick a server first" },
  "panel.mcp.grants.form.errMinutes": {
    zh: "有效期必须是 0–525600 的整数",
    en: "Duration must be an integer between 0 and 525600",
  },
  "panel.mcp.grants.form.granted": {
    zh: "已授权 mcp__{server}__{tool}（{duration}）",
    en: "Granted mcp__{server}__{tool} ({duration})",
  },
  "panel.mcp.grants.form.grantedOnce": {
    zh: "已写入一次性授权 mcp__{server}__{tool}",
    en: "One-time grant written for mcp__{server}__{tool}",
  },
  "panel.mcp.grants.form.durationPermanent": { zh: "永久", en: "permanent" },
  "panel.mcp.grants.form.durationMinutes": { zh: "{minutes} 分钟", en: "{minutes} min" },

  // ── 对话（lite）白名单 tab ──
  "panel.mcp.lite.title": { zh: "对话（lite）白名单", en: "Chat (lite) whitelist" },
  "panel.mcp.lite.hint": {
    zh: "lite 会话（chat 预设或对话子模式）只允许白名单内的 MCP 工具；显式排除优先于 *",
    en: "Lite sessions (chat preset or chat sub-mode) only allow whitelisted MCP tools; explicit excludes beat *",
  },
  "panel.mcp.lite.server": { zh: "服务器", en: "Server" },
  "panel.mcp.lite.noServers": { zh: "还没有服务器", en: "No servers yet" },
  "panel.mcp.lite.allowed": { zh: "已允许", en: "Allowed" },
  "panel.mcp.lite.excluded": { zh: "已排除", en: "Excluded" },
  "panel.mcp.lite.unset": { zh: "未设置", en: "Not set" },
  "panel.mcp.lite.effectiveOn": { zh: "对话模式：可用", en: "Chat mode: available" },
  "panel.mcp.lite.effectiveOff": { zh: "对话模式：不可用", en: "Chat mode: unavailable" },
  "panel.mcp.lite.allow": { zh: "允许", en: "Allow" },
  "panel.mcp.lite.disallow": { zh: "禁用", en: "Disable" },
  "panel.mcp.lite.wildcard": { zh: "整台服务器（*）", en: "Entire server (*)" },
  "panel.mcp.lite.updated": { zh: "已更新对话白名单", en: "Chat whitelist updated" },
  "panel.mcp.lite.tombstoneNote": {
    zh: "在 * 已允许时禁用单个工具会留下显式排除墓碑",
    en: "Disabling a single tool while * is allowed leaves an explicit exclude tombstone",
  },
  "panel.mcp.lite.addToolLabel": { zh: "添加自定义工具名", en: "Add custom tool name" },
  "panel.mcp.lite.addToolPlaceholder": {
    zh: "工具原始名（不含 mcp__ 前缀）",
    en: "Raw tool name (without the mcp__ prefix)",
  },
  "panel.mcp.lite.addTool": { zh: "添加", en: "Add" },
  "panel.mcp.lite.addToolInvalid": { zh: "工具名不能为空", en: "Tool name is required" },

  // ── 审计 tab ──
  "panel.mcp.audit.title": { zh: "调用审计", en: "Call audit" },
  "panel.mcp.audit.hint": {
    zh: "滚动保留最近 500 条；参数摘要已由内核自动脱敏",
    en: "Rolling window of the latest 500 entries; argument previews are redacted by the kernel",
  },
  "panel.mcp.audit.count": { zh: "共 {n} 条（最多 500）", en: "{n} entries (up to 500)" },
  "panel.mcp.audit.empty": { zh: "暂无调用记录", en: "No calls yet" },
  "panel.mcp.audit.ok": { zh: "OK", en: "OK" },
  "panel.mcp.audit.fail": { zh: "拒绝", en: "DENIED" },
  "panel.mcp.audit.reload": { zh: "刷新审计", en: "Refresh audit" },
  "panel.mcp.audit.time": { zh: "时间", en: "Time" },
  "panel.mcp.audit.args": { zh: "参数摘要", en: "Args preview" },
  "panel.mcp.audit.unknownServer": { zh: "未知服务器", en: "Unknown server" },
};
