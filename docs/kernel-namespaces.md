# 内核命名空间（kernel-namespaces）· 骨架

- 状态：W3-A 建表（骨架）；**各命名空间 owner 在自己波次往对应小节追加方法/入参/事件**（只追加不删，FREEZE §11）。真相源：`design/00-FREEZE.md` §5.2（28 ns ↔ 27 包 ↔ 域）、§5.1（33 域）。
- 表内「W3 探针」= W3-A 桩已通过真实调用验证的端点（见 `kernel-tests/w3-protocol-args.test.mjs` 的 `PROTOCOL_CALLS`）。
- W5 收尾（2027-01-01）：补齐 W5-A..F 已实装 ns 的方法表节（`providers` / `knowledge` / `memory` / `skillStore` / `presets` / `chat` / `mcpPolicy` / `characters` / `teams` / `games` / `prefs`；`media` / `runtimes` / `translate` / `searchWeb` 由 W5-F 追加），内容摘录自各 owner 报告与源码（wire 实参名 = 方法形参名，SRC 模式 marker；`kernel-tests/w3-protocol-args.test.mjs` 的 `PROTOCOL_CALLS` 追加属可选、本波未动）。
- W6 收尾（2027-01-01）：补齐 W6-A..F 已实装 13 个 ns 的方法表节（`workflows` / `scripts` / `extTokens` / `diagnostics` / `plugins` / `market` / `notes` / `todo` / `rss` / `music` / `video` / `gallery` / `companion`），内容摘录自同波契约文档（`docs/workflow-contract.md` / `docs/script-contract.md` / `docs/ext-api.md` / `docs/plugin-v3-contract.md` / `docs/plugin-market-contract.md`）与各 owner 报告，并对照源码 `markRemoteMethods` 与类方法形参名核对（wire 实参名 = 形参名，SRC 模式 marker；`kernel-tests/w3-protocol-args.test.mjs` 的 `PROTOCOL_CALLS` 追加属可选、本波未动）。

## 1. 28 个 my-chat Remote 命名空间（冻结）

| # | ns | 内核包（`sidecar/plugins/…`） | 主要域/资源 | 使用面板 | 实现波 | owner | W3 探针 |
|---|---|---|---|---|---|---|---|
| 1 | `chat` | `kernel-chat` | mychat_chat | chat、dashboard | W5-D | mcp-chat-characters | `chat/ping` ✅ |
| 2 | `presets` | `kernel-presets` | mychat_settings(4 键) + files/presets + tokenMeter | presets | W5-C | memory-skills-presets | `presets/ping` ✅ |
| 3 | `skillStore` | `kernel-skills` | mychat_skills + dsh-home/skills | skills | W5-C | memory-skills-presets | `skillStore/ping` ✅ |
| 4 | `teams` | `kernel-teams` | mychat_teams(+agentTeams) | team | W5-E | rp-sim-teams-games-prefs | `teams/ping` ✅ |
| 5 | `games` | `kernel-games` | mychat_games | games | W5-E | rp-sim-teams-games-prefs | `games/ping` ✅ |
| 6 | `prefs` | `kernel-prefs` | mychat_shell（一次性读 mychat_prefs） | shell、settings | W5-E | rp-sim-teams-games-prefs | `prefs/ping` ✅ |
| 7 | `plugins` | `kernel-plugins` | mychat_plugins, mychat_plugin_storage, mychat_plugin_audit, v6\files\plugins | plugins | W6-C | （W6 表） | `plugins/ping` ✅ |
| 8 | `market` | `kernel-market` | mychat_market | plugins(市场) | W6-C | （W6 表） | `market/ping` ✅ |
| 9 | `mcpPolicy` | `kernel-mcp` | mychat_mcp（+overlay 输入 servers） | mcp | W5-D | mcp-chat-characters | `mcpPolicy/ping` ✅ |
| 10 | `characters` | `kernel-characters` | mychat_characters + v6\files\characters | characters、lorebook、roleplay、companion | W5-D | mcp-chat-characters | `characters/ping` ✅ |
| 11 | `providers` | `kernel-providers` | mychat_models(routes/defaults/auxiliary/runtime) + vault | models、settings | W5-A | models | `providers/ping` ✅ |
| 12 | `knowledge` | `kernel-knowledge` | mychat_knowledge + attachments | knowledge、chat、notes/rss | W5-B | knowledge | `knowledge/ping` ✅ |
| 13 | `memory` | `kernel-memory` | mychat_memory | memory、companion、roleplay、chat | W5-C | memory-skills-presets | `memory/ping` ✅ |
| 14 | `workflows` | `kernel-workflows` | mychat_workflows | todo(自动化 tab)、settings | W6-A | （W6 表） | `workflows/ping` ✅ |
| 15 | `scripts` | `kernel-scripts` | mychat_scripts, mychat_script_storage, mychat_script_logs | plugins(脚本)、todo(自动化) | W6-A | （W6 表） | `scripts/ping` ✅ |
| 16 | `media` | `kernel-media` | sd 图生成/探测（`sd-local|sdwebui|comfyui|openai-images`） | draw、gallery、video | W5-F | web-translate-media | `media/ping` ✅ |
| 17 | `runtimes` | `kernel-media`（同包第二 ns） | host.call(`components.*`,`llama.status`,`sd.status`) | models、draw、settings | W5-F | web-translate-media | `runtimes/ping` ✅ |
| 18 | `translate` | `kernel-translate` | vault + mychat_settings `translate_*` + auxiliary-model | translate | W5-F | web-translate-media | `translate/ping` ✅ |
| 19 | `searchWeb` | `kernel-web` | DSH `ctx.web` search provider + mychat_settings `search_*` + vault | search、chat(web_search) | W5-F | web-translate-media | `searchWeb/ping` ✅ |
| 20 | `extTokens` | `kernel-ext-api` | mychat_ext | settings(外部接口) | W6-B | （W6 表） | `extTokens/ping` ✅ |
| 21 | `diagnostics` | `kernel-diagnostics` | mychat_meta + v6\reports + v6\logs | settings(诊断) | W6-B | （W6 表） | `diagnostics/ping` ✅；`diagnostics/pingStream` ✅（mux 流，argNames `['count']`，yield `{seq,namespace,package,stub}` 1..16 条后 end） |
| 22 | `notes` | `kernel-notes` | mychat_notes | notes | W6-D | （W6 表） | `notes/ping` ✅ |
| 23 | `todo` | `kernel-todo` | mychat_tasks + `ctx.schedule` | todo | W6-D | （W6 表） | `todo/ping` ✅ |
| 24 | `rss` | `kernel-rss` | mychat_rss | rss | W6-D | （W6 表） | `rss/ping` ✅ |
| 25 | `music` | `kernel-music` | mychat_music | music | W6-E | （W6 表） | `music/ping` ✅ |
| 26 | `video` | `kernel-video` | mychat_video | video | W6-E | （W6 表） | `video/ping` ✅ |
| 27 | `gallery` | `kernel-gallery` | mychat_gallery（读 mychat_draw 旧记录） | gallery、draw | W6-E | （W6 表） | `gallery/ping` ✅ |
| 28 | `companion` | `kernel-companion` | mychat_companion（+mychat_memory） | companion | W6-F | （W6 表） | `companion/ping` ✅ |

> W3 owner 列以 04-waves W5/W6 表未全部点名者写「（W6 表）」，由对应波任务书确定；包 `package.json` 的 `mychat.kernel.owner` 在 W3-A 生成时已按包名填写（`providers`/`overlay`/`llm-template`→W5-A，`knowledge`→W5-B，`memory`/`skills`/`presets`→W5-C，`chat`/`mcp`/`characters`→W5-D，`rp`/`sim`/`teams`/`games`/`prefs`→W5-E，`media`/`translate`/`web`→W5-F，`workflows`/`scripts`→W6-A，`ext-api`/`diagnostics`→W6-B，`plugins`/`market`→W6-C，`notes`/`todo`/`rss`→W6-D，`music`/`video`/`gallery`→W6-E，`companion`→W6-F，`credentials`/`migrate`→W4-B）。

## 2. 非命名空间内核包

| 包 | 角色 | 实现波 | W3 状态 |
|---|---|---|---|
| `@mychat/dsh-kernel-bundle` | bundle（`cordis.patch.yml`） | W3-A | 终稿（F5） |
| `@mychat/dsh-host` | `mychat-ready` 行（F3）+ host RPC 管道 `mychatHost`（§3.2） | W3-A | 完成 |
| `@mychat/kernel-credentials` | `ctx.credentials`（CredentialProvider；不挂 `dsh-credentials-local`） | W4-B | 桩：内存 records + 未配置 refs；不落盘 |
| `@mychat/kernel-migrate` | migrate CLI `lib/cli.js`（C6） | W4-B | 函数插件空桩 |
| `@mychat/kernel-overlay` | 预启动 overlay 编译器 CLI `lib/cli.js`（R19） | W5-A | 函数插件空桩 |
| `@mychat/kernel-llm-template` | 旧 ApiTemplate → LlmAdapter 桥 | W5-A | 函数插件空桩 |
| `@mychat/kernel-rp` | 角色扮演注入（`agent/pre-step`） | W5-E | 函数插件空桩 |
| `@mychat/kernel-sim` | 推演注入 | W5-E | 函数插件空桩 |

## 3. 新增方法的写法（所有 owner 通用）

- 在 `sidecar/plugins/kernel-<x>/src/index.ts` 写 `class … extends TypertRemoteService`，`super(ctx, '<ns>')`，公开方法用普通标识符形参（wire 参数名 = 形参名，顺序即 `argNames`）；流方法 `async *name(args)` 并在 `markRemoteMethods` 里加 `mode: 'stream'`；取消用最后一个形参 `signal`。
- 每次新增/改名 `(ns, method, argNames[])`：① 在本文件对应 ns 小节追加一行；② 在 `kernel-tests/w3-protocol-args.test.mjs` 的 `PROTOCOL_CALLS` 加一行（并在 `SAMPLE_ARGS` 放真实入参样例）；③ 若前端 `src/kernel/remote/registry.ts` 收编了该方法，则两边 `argNames` 必须逐项相同（`scripts/audit.mjs` 对账）。
- 细节与约束见 `docs/kernel-protocol.md` §5。

## 4. DSH 原生命名空间（W3 起用到的端点与 wire 参数名）

| ns / method | wire `args` 键（顺序） | W3 调用点 |
|---|---|---|
| `permissionPresets/catalog` | `[]`（`{}`） | smoke ③、protocol-args；W9：code 面板 |
| `agentPresets/list` | `[]`（`{}`） | smoke（7 presets） |
| `agentPresets/read` | `['agentPreset']` | smoke（preset 内容）、protocol-args |
| `session/list` | `['_request']` | smoke、protocol-args |
| `session/create` | `['request']` | smoke、protocol-args；W9：code 面板（preset `mychat-code`，cwd=工作区） |
| `session/rename` | `['request']` | smoke、protocol-args |
| `schedule/list` | `['request']` | smoke、protocol-args |
| `session/prompt` | `['request']`（`signal` 末参） | W8：chat/roleplay/simulate/team 面板；W9：code 面板 |
| `session/cancel` | `['request']`（`signal` 末参） | W8：chat/roleplay/simulate 面板；W9：code 面板 |
| `session/wait` | `['request']`（`signal` 末参） | W8：roleplay/simulate 面板 |
| `session/events` | `['request']`（`signal` 末参） | W8：roleplay/simulate/team 面板 |
| `session/state` | `['request']`（`signal` 末参） | W8：team 面板 |
| `session/projections` | `['request']`（`signal` 末参） | W8：team 面板 |
| `session/selectModel` | `['request']` | W8：chat 面板；W9：code 面板 |
| `session/fork` | `['request']` | W8：chat 面板 |
| `session/follow` | `['request']`（stream，`signal` 末参） | W8：chat 面板；W9：code 面板 |
| `session/observeEvent` | `['request']`（stream，`signal` 末参） | W8：roleplay/simulate/team 面板 |
| `session/observeProjections` | `['request']`（stream，`signal` 末参） | W8：chat 面板 |
| `session/searchStream` | `['request']`（stream，`signal` 末参） | W8：chat 面板 |
| `skills/list` | `['request']`（`signal` 末参） | W8：skills 面板 |
| `llm/listProviders` | `[]` | W8：chat/models 面板；W9：code 面板 |
| `commands/list` | `['agentId']` | W8：chat 面板（typert 形参 `agent`，`wire:'agentId'`） |
| `commands/execute` | `['agentId','line','submittedAttachments']`（`signal` 末参） | W8：chat 面板（typert 形参 `agent`，`wire:'agentId'`） |
| `permissionPresets/set` | `['request']` | W8：chat 面板；W9：code 面板 |
| `agentTeams/setEnabled` | `['agentId','enabled']`（`signal` 末参） | W8：team 面板（typert 形参 `agent`，`wire:'agentId'`） |
| `subagents/interruptByUser` | `['childSessionId']` | W8：chat/team 面板 |
| `subagents/prompt` | `['request']`（`signal` 末参） | W8：team 面板 |
| `subagents/selectModelByUser` | `['request']`（`signal` 末参） | W8：team 面板 |
| `job/list` | `['request']`（stream，`signal` 末参） | W8：dashboard 面板；W9：code 面板 |
| `$events/result` | `['clientId','eventId','outcome']`（RemoteEventResult 本身） | W8：chat 审批/提问回执（gateway 专派，非 typert 方法；`dsh-api-gateway/lib/index.js` `parseRemoteEventResult` 校验 exact keys）；W9：code 面板（审批卡/提问卡回执） |
| `directoryPicker/pick` | `[]`（`signal` 末参） | W9：code 面板（「浏览…」选择工作区目录 → `workspace/create`） |
| `workspace/follow` | `[]`（stream，`signal` 末参） | W9：code 面板（工作区注册表 baseline + 增量帧） |
| `workspace/create` | `['request']`（`request={path}`） | W9：code 面板（添加工作区） |
| `workspaceFiles/list` | `['workspaceFileScopeId','location']`（`signal` 末参；lookup 形参 `workspaceFileScope` 的 wire 名 = 会话 id） | W9：code 面板（文件树） |
| `workspaceFiles/read` | `['workspaceFileScopeId','location','range']`（`signal` 末参） | W9：code 面板（打开文件 / 变更预览读取原文件） |
| `workspaceFiles/stat` | `['workspaceFileScopeId','location']`（`signal` 末参） | W9：code 面板（保存后刷新版本令牌） |
| `workspaceFiles/search` | `['workspaceFileScopeId','location','request']`（`signal` 末参） | W9：code 面板（快速打开） |
| `workspaceFiles/changes` | `['workspaceFileScopeId','location']`（stream，`signal` 末参） | W9：code 面板（根目录与打开文件的外部修改监视） |
| `terminal/list` | `['sessionId']` | W9：code 面板（终端列表） |
| `terminal/create` | `['agentId','request']`（`signal` 末参；`request={id,cols,rows,shellPath?}`） | W9：code 面板（新建终端；typert 形参 `agent`，`wire:'agentId'`） |
| `terminal/attach` | `['agentId','id']`（stream，`signal` 末参；输出只读：上行 `write`/`resize` 需 mux item 帧，当前 KernelClient 未暴露） | W9：code 面板（终端输出） |
| `terminal/close` | `['agentId','id']` | W9：code 面板（关闭终端） |
| `job/follow` | `['request']`（stream，`signal` 末参） | W9：code 面板（单个作业输出：opened/output/status） |
| `job/kill` | `['request']` | W9：code 面板（终止作业） |

（其余 DSH 原生 ns 由 owner 在用到时追加；`$events` 为 mux 保留端点：`open{endpoint:'$events',payload:{args:{}}}` → 首帧 `{type:'item',value:{type:'ready',clientId,host:{home}}}`。）

> W8 收尾补录（2027-01-01）：上表新增行逐项对照 vendored `sidecar/vendor/@deepseek-ai/*/lib/typert.host.js` 的 `$remote = createTypertRemoteInfo({...})` 声明（wire 参数名 = `parameters[].wire ?? parameters[].name`，`cancellation.parameter` 的 `signal` 不计入 wire args，表中以「`signal` 末参」备注；`mode:'stream'` 标 stream）；`$events/result` 未进 typert，对照 `dsh-api-gateway/lib/index.js` 的 `parseRemoteEventResult`（exact keys `clientId`/`eventId`/`outcome`）。未列入的功能（如 `session/control`、`session/attachment`、`session/observeState`、`session/resumeQueue`、`session/updateQueue`、`settings/*`、`credentials/*` 等）当前前端/面板未调用。

## 5. 各 ns 方法表（owner 追加区）

### chat（owner W5-D）— `@mychat/kernel-chat`（W5-D 实现；`package.json` stub=false）
三域惰性 `storageDomain.open(spec)`（memoize；失败重置重试，dispose 时 close）：`mychat_chat`、`mychat_tavern`、`mychat_sim`（与 W4 迁移 `domains/specs.ts` 同名/同版本/同表、全部 `.passthrough()`；键 `k(sessionId)`/`k(id)`）。`chat.tavern.*` / `chat.sim.*` 为含点方法名（HTTP `/api/chat/tavern.getConversation`；进程内 `ctx.get('chat')['tavern.getConversation'](…)` 同一实现；W8-B/C 只经 `chat` ns 读写 tavern/sim 域，已与 W5-E 对齐）。`ping` 保留 W3 线协议契约。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `chat/ping` | `[]` | `{pong:true, namespace:'chat', package:'@mychat/kernel-chat', stub:false}` |
| `chat/listConversations` | `[]` | `mychat_chat.conversations` 记录数组（新旧会话通用元数据） |
| `chat/getConversation` | `['sessionId']` | 记录或 null |
| `chat/putConversation` | `['record']` | `record.id` 必填；upsert 合并既有记录（保 `createdAt`/未知字段；套旧默认 `workMode:'work'`、`agentPreset:'mychat-work'`；同步 `pinnedOrder`/`archivedOrder`）→ 合并后的记录 |
| `chat/patchConversation` | `['sessionId','patch']` | 浅合并；缺 → `chat/not-found`；禁改 id → `chat/invalid-argument` |
| `chat/deleteConversation` | `['sessionId']` | `{deleted}`；级联删 bookmarks(sessionId)、conv_kb、orders、projects.members |
| `chat/pinConversation` | `['sessionId','pinned']` | 更新记录并同步 `pinnedOrder` |
| `chat/archiveConversation` | `['sessionId','archived']` | 更新记录并同步 `archivedOrder` |
| `chat/setConversationProject` | `['sessionId','project']` | `project: string\|null`（新项目名按需创建并记 members） |
| `chat/getGlobal` | `[]` | `{schemaVersion, active:{work,chat}, pinnedOrder, archivedOrder, updatedAt}` |
| `chat/setActiveConversation` | `['mode','sessionId']` | `mode:'work'\|'chat'`；更新 `active[mode]` |
| `chat/listProjects` | `[]` | 项目数组（order,name 排序） |
| `chat/putProject` | `['project']` | 新项目 order 追加末尾；保留既有 members |
| `chat/deleteProject` | `['name']` | `{deleted}`；会话 `project` 置 null |
| `chat/renameProject` | `['oldName','newName']` | 会话跟随；撞名 `chat/conflict` |
| `chat/reorderProjects` | `['names']` | 重排后的项目数组 |
| `chat/listBookmarks` | `[]` | `[{messageId, sessionId, bookmarked:true}]`（key=`k(messageId)`） |
| `chat/listBookmarksBySession` | `['sessionId']` | `string[]`（messageId） |
| `chat/setBookmark` | `['messageId','sessionId','bookmarked']` | `{bookmarked}` |
| `chat/getConversationKb` | `['sessionId']` | `{sessionId, kbIds}` |
| `chat/setConversationKb` | `['sessionId','kbIds']` | `{sessionId, kbIds}`（去重+校验；`kernel-knowledge` 的 `agent/pre-step` 读此挂载） |
| `chat/listQuickReplies` | `[]` | `quick_replies` 记录数组 |
| `chat/putQuickReply` | `['reply']` | upsert → 记录 |
| `chat/deleteQuickReply` | `['id']` | `{deleted}` |
| `chat/listPromptChains` | `[]` | `prompt_chains` 记录数组 |
| `chat/putPromptChain` | `['chain']` | upsert → 记录 |
| `chat/deletePromptChain` | `['id']` | `{deleted}` |
| `chat/tavern.listConversations` | `[]` | `[{sessionId, ...record}]` |
| `chat/tavern.getConversation` | `['sessionId']` | `{sessionId, ...record}\|null` |
| `chat/tavern.putConversation` | `['record']` | `record.sessionId` 必填；存储时去 `sessionId`（缺 `id` 时 `id=sessionId`）→ `{sessionId, ...record}` |
| `chat/tavern.patchConversation` | `['sessionId','patch']` | 浅合并；缺 → `chat/not-found` |
| `chat/tavern.deleteConversation` | `['sessionId']` | `{deleted}` |
| `chat/tavern.listLorebooks` | `[]` | 世界书数组 |
| `chat/tavern.getLorebook` | `['id']` | 记录或 null |
| `chat/tavern.putLorebook` | `['record']` | `record.id` 必填；upsert → 记录 |
| `chat/tavern.deleteLorebook` | `['id']` | `{deleted}` |
| `chat/tavern.listPersonas` | `[]` | Persona 数组 |
| `chat/tavern.getPersona` | `['id']` | 记录或 null |
| `chat/tavern.putPersona` | `['record']` | `record.id` 必填；upsert → 记录 |
| `chat/tavern.deletePersona` | `['id']` | `{deleted}` |
| `chat/tavern.getGlobal` | `[]` | `{schemaVersion:1, activePersonaId, enabledLorebookIds, globalLorebook}` |
| `chat/tavern.patchGlobal` | `['patch']` | 顶层浅合并 + 类型校验 |
| `chat/sim.listConversations` | `[]` | `[{sessionId, ...record}]` |
| `chat/sim.getConversation` | `['sessionId']` | `{sessionId, ...record}\|null` |
| `chat/sim.putConversation` | `['record']` | 同 `tavern.putConversation` 语义 |
| `chat/sim.patchConversation` | `['sessionId','patch']` | 浅合并；缺 → `chat/not-found` |
| `chat/sim.deleteConversation` | `['sessionId']` | `{deleted}` |
| `chat/sim.getGlobal` | `[]` | `{schemaVersion:1, defaults}` |
| `chat/sim.patchGlobal` | `['patch']` | 顶层浅合并 + 类型校验 |

- 错误码：`chat/invalid-argument`、`chat/not-found`、`chat/conflict`、`chat/storage-unavailable`。
- 测试：`sidecar/plugins/kernel-chat/test/chat.test.mjs`（11）+ `kernel-tests/w5-mcp-chat-characters.test.mjs`（HTTP 往返 + 落盘布局 + wire 实参严格）。
### presets（owner W5-C）— `@mychat/kernel-presets`（W5-C 实现；`package.json` stub=false）
共享域 `mychat_settings`（single；R14；`withSettings` 把操作串行化：优先借用他人已打开的域，否则 open → 运行 → close，不长期持有）；**存储键形 = 02 C3 `k()` 转义**（与 `kernel-migrate` 一致：`regex_rules`→`regex_005Frules`、`active_model#chat`→`active_005Fmodel_0023chat`；RPC 只收发逻辑键；W5-C §9 修复并加回归测试）。四键 `PRESET_SETTING_KEYS=['regex_rules','model_wrappers','presets','tavern_assistant']`（非空值须为合法 JSON 文本）。`v6/files/presets/*.json` 目录 = `MYCHAT_DATA_ROOT/files/presets`，否则 `<dirname(DSH_HOME)>/files/presets`（二者皆无 → `presets/files-root-unavailable`）。`usage()` 聚合 DSH tokenMeter（`sessionQuery.listSessions()` → `sessionProjections.getProjections(session,['tokenUsage','contextPressure'])`；无服务时全 0 不抛）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `presets/ping` | `[]` | `{pong:true, namespace:'presets', package:'@mychat/kernel-presets', stub:false}` |
| `presets/listSettings` | `[]` | `{settings:[{key,kind}], total}`（逻辑键、无 value） |
| `presets/getSetting` | `['key']` | `{key, kind:'plain'\|'secret'\|'moved'\|'missing', value, present, locked, to}`（secret 永不回值；moved 回 `to`） |
| `presets/putSetting` | `['key','value']` | 仅写 plain（落在转义键上，绝不产生未转义重复键）；四键非空须合法 JSON（否则 `presets/invalid-json`；空串=清空）；其余键为不透明纯文本；现存 `secret`/`moved` → `presets/setting-readonly`；key 校验：非空、≤256、无首尾空白/控制字符（`presets/invalid-key`）→ `{key,kind,value,…}` |
| `presets/listPresetFiles` | `[]` | `{dir, files:[{name, kind:'roster-index'\|'preset', bytes, mtimeMs, summary:{id,name,description,enabled,group,order}\|null, parseError}], total}`（忽略非 `.json` 与点文件） |
| `presets/readPresetFile` | `['name']` | `{name, content, bytes}`（≤2MB；缺 → `presets/file-not-found`） |
| `presets/writePresetFile` | `['name','content']` | `{name, bytes, created}`（必须合法 JSON、≤2MB、原子写） |
| `presets/deletePresetFile` | `['name']` | `{name, deleted}` |
| `presets/usage` | `[]` | `{generatedAt, sessions, totals:{uncachedInputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalTokens}, cacheHitRate(0..1 四位小数\|null), sessionList:[{sessionId,agentPreset,createdAt,totals,totalTokens,cacheHitRate,pressureTokens,contextWindow}]}`（按 totalTokens 降序，≤100 行） |

- 文件名白名单 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$` 且禁 `/ \ ..` 与路径逃逸（resolved path 再校验）→ `presets/invalid-file-name`；超限 → `presets/file-too-large`。
- 错误码：`presets/invalid-key|invalid-argument|invalid-json|setting-readonly|invalid-file-name|file-not-found|file-too-large|files-root-unavailable|store-unavailable`。
- 其它内核插件可经 `ctx.get('presets')` 直接调 `getSetting/putSetting/listSettings`（同进程复用）。测试：`sidecar/plugins/kernel-presets/test/presets.test.mjs`（8，含 k() 转义键回归）+ `kernel-tests/w5-memory-skills-presets.test.mjs`。
### skillStore（owner W5-C）— `@mychat/kernel-skills`（W5-C 实现；`package.json` stub=false）
域 `mychat_skills` single（`skills` 表，key=`k(id)`；权威唯一 = 域，FR-AGENT-2；形状同 migrate spec + 可选 `tagsRaw/toolsRaw/memoryTagsRaw`）。**单向投影** `<DSH_HOME>/skills/<slug>/SKILL.md`（`DSH_HOME` 取 config → env；均缺失时不回退 `~/.dsh`，投影降级 `available:false`，域仍可读写）；`renderSkillMarkdown` 与 `kernel-migrate` 字节一致（frontmatter `name/description/whenToUse/metadata.mychat={legacyId,tags,liteEnabled,tools,memoryTags}`，正文=systemPrompt）；启动全量重生、save/delete 单条重生/删除；清理只限 manifest `<skillsRoot>/.mychat-projection.json` 记录的 slug（从不碰 foreign 目录）。legacy 字段适配：save 同时接受旧名 `system_prompt/tags_json/tools_json/memory_tags/lite_enabled/created_at/temperature/legacy`；`tools_json → 工具白名单`（`server/tool`→`mcp__<normalizeServerName(server)>__<tool>`、已 `mcp__…` 原样、`plugin/<id>/<tool> [args]`→`plugin/<id>/<tool>`、其余 `unmapped`）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `skillStore/ping` | `[]` | `{pong:true, namespace:'skillStore', package:'@mychat/kernel-skills', stub:false}` |
| `skillStore/list` | `[]` | `{skills, total}`（createdAt 降序） |
| `skillStore/get` | `['id']` | `{skill\|null}`（含 `legacy`） |
| `skillStore/save` | `['skill']` | upsert → `{skill, created, projection:{ok, written?, removedPrevious? \| error?}}`（投影失败不回滚域写入） |
| `skillStore/delete` | `['id']` | `{deleted, projectionRemoved}` |
| `skillStore/regenerate` | `[]` | `{written, unchanged, removed[], total}` |
| `skillStore/toolAllowlist` | `['id']` | `{skillId, tools, allow[], mapped:[{ref,kind,tool}], unmapped[]}` |
| `skillStore/projectionStatus` | `[]` | `{skillsRoot, available, manifest[], entries:[{id,slug,file,exists,bytes}], lastError}` |

- 错误码：`skillStore/invalid-argument|not-found|skills-home-unavailable|store-unavailable`。
- 与 DSH 原生 skills 互通：投影出的 SKILL.md 可被原生 `skills/list {request:{sessionId}}` 发现（kernel-tests 实证）。测试：`sidecar/plugins/kernel-skills/test/skills.test.mjs`（10）+ `kernel-tests/w5-memory-skills-presets.test.mjs`。
### teams（owner W5-E）— `@mychat/kernel-teams`（W5-E 实现；`package.json` stub=false）
> 勘误：本文件 §1 表 #4 与 FREEZE §5.1 #9 写作 `mychat_teams(+agentTeams)`；DSH `defineDomain` 表名正则 `^[a-z][a-z0-9_]*$` 不允许大写，**实际表名为 `agent_teams`**（主代理已接受，RUN W5-E 裁决①；W10 文档收口统一改 FREEZE/02）。ns 方法与 JSON 字段仍叫 agent team / `agentTeams` 服务。

域 `mychat_teams`：表 `teams`（`k(id)`，迁移原样 TeamConfig，**只读**）、`messages`（`k(teamId)__<seq6>`，只读）、`agent_teams`（`k(teamId)`，0.6.0 新增 `AgentTeam`）、`global{schemaVersion:1}`。`AgentTeam`：`{id, name, description, rootSessionId:string|null, rootPreset(默认 'mychat-work'), members:[{id,name,preset,role,prompt,enabled(默认 true),budget:{maxTokens,maxTurns,maxCostUsd}|null,skills[],tools[]}], budget:{maxTokens,maxTurns,maxCostUsd}, launchTemplate, createdAt, updatedAt}`；`effectiveBudget.total.maxTokens = min(团队上限, 启用成员之和)`（null=不限）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `teams/ping` | `[]` | `{pong:true, namespace:'teams', package:'@mychat/kernel-teams'}`（无 `stub` 字段） |
| `teams/listLegacyTeams` | `[]` | 迁移 legacy 团队数组（只读） |
| `teams/getLegacyTeam` | `['teamId']` | 记录或 null |
| `teams/listLegacyMessages` | `['teamId']` | legacy 消息数组（只读） |
| `teams/listAgentTeams` | `[]` | `AgentTeam[]` |
| `teams/getAgentTeam` | `['teamId']` | `AgentTeam\|null` |
| `teams/putAgentTeam` | `['team']` | upsert + 校验 → `AgentTeam`；错误 `teams/invalid-{team,id,preset,member,budget,field}`（网关保留 code） |
| `teams/deleteAgentTeam` | `['teamId']` | `{deleted}` |
| `teams/listPresets` | `[]` | 投影 `agentPresets.list()`（7 个冻结 preset） |
| `teams/getTaskboard` | `['rootSessionId']` | `{available, reason, sessionId, enabled, teamId, config, budget:{team,members,total}, taskCount, tasks, members, memberPresets}`；冷会话/未挂载服务永不抛错（`reason:'session-not-live'\|'agentTeams-unavailable'\|'teams/invalid-session-id'`）；成员树来自 `subagents.listDescendants`、任务板来自 `agentTeams.listTasks/isEnabled`（best-effort JSON-safe 投影；tokenMeter 留给 W8-D 走原生 ns） |

- 错误码：`teams/invalid-{team,id,preset,member,budget,field,session-id}`、`teams/internal`。
- 测试：`sidecar/plugins/kernel-teams/test/teams.test.mjs`（12）+ `kernel-tests/w5-rp-sim-teams-games-prefs.test.mjs`。
### games（owner W5-E）— `@mychat/kernel-games`（W5-E 实现；`package.json` stub=false）
域 `mychat_games`（表 `scores`/`saves`/`keybinds` + `global.windowMode`，与 02 §4.13 及 kernel-migrate 写入形状完全一致；scores 不含 gameId 字段，靠 `unk(key)` 还原）。`recordScore` 语义与 v0.5 `computeScore` 逐行一致（best=max、plays+1、isNewBest 严格大于）。`getLegacyMaps` 返回旧 localStorage 三键形状，供 W7-B `src/games/storage.ts` 适配。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `games/ping` | `[]` | `{pong:true, namespace:'games', package:'@mychat/kernel-games'}`（无 `stub` 字段） |
| `games/listScores` | `[]` | `Array<{gameId} & GameScoreRecord>` |
| `games/getScore` | `['gameId']` | `({gameId} & GameScoreRecord)\|null` |
| `games/recordScore` | `['gameId','score']` | `{record: {best, plays, updatedAt}, isNewBest}` |
| `games/listSaves` | `[]` | `[{gameId, state}]` |
| `games/getSave` | `['gameId']` | `{gameId, state}\|null` |
| `games/putSave` | `['gameId','state']` | `{gameId, state}`（JSON 往返归一，undefined→null） |
| `games/deleteSave` | `['gameId']` | `{deleted}` |
| `games/listKeybinds` | `[]` | `[{gameId, binds}]` |
| `games/getKeybinds` | `['gameId']` | `{gameId, binds}\|null` |
| `games/putKeybinds` | `['gameId','binds']` | `{gameId, binds}`（校验 `games/invalid-keybinds`） |
| `games/deleteKeybinds` | `['gameId']` | `{deleted}` |
| `games/removeGame` | `['gameId']` | `{gameId, removed:{score, save, keybinds}}`（移除该游戏全部数据） |
| `games/getGlobal` | `[]` | `{schemaVersion:1, windowMode}` |
| `games/getWindowMode` | `[]` | `string\|null` |
| `games/setWindowMode` | `['windowMode']` | `{schemaVersion:1, windowMode}`（校验 `games/invalid-window-mode`） |
| `games/getLegacyMaps` | `[]` | `{games_scores_v1: Record<gameId, GameScoreRecord>, games_saves_v1: Record<gameId, unknown>, games_keybinds_v1: Record<gameId, Record<string,string[]>>}` |

- 错误码：`games/invalid-game-id`、`games/invalid-keybinds`、`games/invalid-window-mode`、`games/internal`。
- 测试：`sidecar/plugins/kernel-games/test/games.test.mjs`（11）+ `kernel-tests/w5-rp-sim-teams-games-prefs.test.mjs`。
### prefs（owner W5-E）— `@mychat/kernel-prefs`（W5-E 实现；`package.json` stub=false）
域 `mychat_shell`（single，表 `shell`，记录键 `default`，zod `.strict()`）：`{spaceLayout:object|null, pinned:string[](≤9 去重), recent:string[](≤12 去重), keymap:Record<string,string>, layout:{space:'work'|'entertain'|null, navPanel:string|null, sidebarCollapsed, chatConvlistCollapsed, inspectorOpen}, appearance:{theme:'light'|'dark'|'system', accent:'blue'|'cyan'|'purple'|'orange'|'green', accentHue:number|null(0..360), fontSize:'small'|'medium'|'large', locale:'zh'|'en'}, codePrefs:object|null, importedFromPrefsAt:string|null, importedFromPrefs:{source:'mychat_prefs',at,keys}|null, createdAt, updatedAt}`；另只读打开 `mychat_prefs`（首启一次性导入源，R17）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `prefs/ping` | `[]` | `{pong:true, namespace:'prefs', package:'@mychat/kernel-prefs', recordKey:'default'}`（无 `stub` 字段） |
| `prefs/getShell` | `[]` | 规范 shell 记录（缺省值填充后的 `ShellPrefs`） |
| `prefs/patchShell` | `['patch']` | 白名单字段浅合并 → `ShellPrefs`；未知字段/非法值 → `prefs/unknown-field` / `prefs/invalid-*`（`invalid-patch/space-layout/keymap/layout/appearance/key/code-prefs`） |
| `prefs/importLegacy` | `[]` | R17 一次性：`importedFromPrefsAt` 为空时把 `mychat_prefs.prefs` 的 8 个壳键折入并打标（原子串行；空快照也打标）→ `{imported:true, alreadyImported:false, importedAt, keys[], shell}`；之后 → `{imported:false, alreadyImported:true, importedAt, keys[], shell}` 且不覆盖后续 `patchShell` |
| `prefs/listLegacyPrefs` | `[]` | `LegacyPrefRecord[]`（`mychat_prefs` 快照记录 `{key,value,used}`，按 key 排序） |
| `prefs/getLegacyPref` | `['key']` | `string\|null` |
| `prefs/getLegacyShell` | `[]` | 8 个旧键的 localStorage 字符串形态 `Record<string,string\|null>`（`importedFromPrefsAt===null` 前回落快照值，之后以 `mychat_shell` 为准；其余键如 `search_history_v1`/`tavern_auto_swipe`/`work_sub_mode` 直读快照） |

- 错误码：`prefs/unknown-field`、`prefs/invalid-patch|space-layout|keymap|layout|appearance|key|code-prefs`、`prefs/internal`。
- 测试：`sidecar/plugins/kernel-prefs/test/prefs.test.mjs`（13）+ `kernel-tests/w5-rp-sim-teams-games-prefs.test.mjs`（含迁移形态 `mychat_prefs.json` 预置后 `importLegacy` 一次性实测）。

> 非 ns 内核包（W5-E 已实装）：`@mychat/kernel-rp`（`agent/pre-step`：`mychat-tavern` 角色卡+Persona+世界书激活+宏+变量+摘要+置顶+作者注+深度提示+群聊编排，≤8192B，`source.kind='mychat-rp'`，经 `chat.tavern.*` 读写）与 `@mychat/kernel-sim`（`agent/pre-step` 推演注入 `source.kind='mychat-sim'` + `agent/turn-stopping` 每轮后处理：inline 解析 / every·lazy 置 `stateSyncDue` / `anchorDue` / `summaryDue` 记账，经 `chat.sim.*` 读写；同步/回锚/摘要由 W8-C 面板驱动辅助模型后写回）。回执位置 = 注入消息的 `source.injections`（RUN W5-E 裁决②）。
### plugins（owner W6-C）— `@mychat/kernel-plugins`（W6-C 实现；`package.json` stub=false；契约全文 = `docs/plugin-v3-contract.md`）
域：`mychat_plugins`（single 迁移域 #14；表 `plugins`/`legacy_v1`/`kv` + global `{schemaVersion:1}`；v3 行 `source:'v3'`，与 v2 行只读共存）、`mychat_plugin_storage`（per-record 新域 #31，表 `kv`，每插件 ≤1MB 配额）、`mychat_plugin_audit`（per-record 新域 #32，表 `audit`，环形 ≤5000；`ts` 为 ISO 字符串）。目录 `<v6>/files/plugins/**`（`<id>/`、`.staging/<id>/`、`.trash/<name>-<stamp>/`、`plugin_state.json`）；overlay 片段 `$DSH_HOME/plugins-overlay/<id>.yml`（仅 Host 半启用时存在；写/删后发 `kernel.configChanged{reason:'plugins'}`——W6-C 裁决 D1，W4-A 已在 host_rpc 白名单放行并返回 `restartRequired` 兜底）。路径来源 env `MYCHAT_DATA_ROOT`（v6 根）/ `DSH_HOME`（`<v6>/dsh-home`）；缺两者 → `plugins/paths-unavailable`；绝不回退 `~/.dsh`。v3 归档：`plugin.json / ui/ / host/ / assets/`；zip ≤20MB、解压 ≤50MB、≤2000 文件、拒路径穿越/符号链接/加密/ZIP64；`engines.mychat` 满足 `>=0.6.0 <0.7.0`；id ≤64 字符（W6-C 裁决 D3）；Host insert 行 `name` = 入口**文件**绝对路径（FREEZE FR-PLUG-2 勘误）。全部写操作经同一 Promise 链串行化。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `plugins/ping` | `[]` | `{pong:true, namespace:'plugins', package:'@mychat/kernel-plugins', stub:false, appVersion:'0.6.0'}` |
| `plugins/inspectZip` | `['input']` | `input={zipBase64?\|zipPath?, expectedSha256?}` → `{id,name,version,description,author,license,homepage,engines,engineSatisfied,engineMessage?,permissions,risks,ui,host:{present,permissions,rows,packageName,hostVersion}\|null,scripts,manifest,sha256,sizeBytes,extractedBytes,fileCount}`；只校验不落盘（结构非法即抛错；引擎不满足不抛错，返 `engineSatisfied:false`） |
| `plugins/installFromZip` | `['input']` | `input={zipBase64?\|zipPath?, expectedSha256?, confirmHost?, origin?, actor?}` → 注册表记录 + `format:'v3'` + `restartRequired`；已装 → `plugins/already-installed`；含 Host 且无 `confirmHost:true` → `plugins/host-confirmation-required`（details 带 `hostPermissions/risks`）；校验 sha256/engines/限额/路径安全 → staging → swap → 注册 → 写片段 → 发 `kernel.configChanged{plugins}`；审计写入 |
| `plugins/updateFromZip` | `['input']` | 同上（`id` 取自 ZIP 内 manifest）→ 记录 + `format` + `restartRequired` + `hostChanged`；必须新版本 > 旧版本（`plugins/not-an-update`）；旧目录备份 `.trash`，任一失败回滚目录+片段+记录 |
| `plugins/uninstall` | `['id','options']` | `options?={purgeData?, actor?}` → `{uninstalled:true, id, previousVersion, trashedTo, purgedData, restartRequired}`；仅 v3 |
| `plugins/listInstalled` | `[]` | 记录数组（v3+v2，`format` 标记；按 id 排序） |
| `plugins/getPlugin` | `['id']` | 记录 \| `null` |
| `plugins/setEnabled` | `['id','enabled']` | UI 半启停 → 记录 + `format:'v3'`（即时生效由壳层插件运行时负责）；审计 `enable/disable {half:'ui'}` |
| `plugins/setHostEnabled` | `['id','enabled']` | 写/删 `plugins-overlay/<id>.yml` + 发 `kernel.configChanged{reason:'plugins'}` → 记录 + `format:'v3'` + `restartRequired:true`；审计 `{half:'host', rows}`；无 Host 半 → `plugins/no-host-half` |
| `plugins/repairOverlay` | `[]` | `{written:string[], removed:string[], unchanged:string[], warnings:string[]}`（启动时自动跑一次；也可手动） |
| `plugins/kvGet` | `['id','key']` | `string \| null` |
| `plugins/kvSet` | `['id','key','value']` | `value: string` → `{pluginId, key, bytes, quota, updatedAt}`；超限 → `plugins/storage-quota-exceeded` |
| `plugins/kvDelete` | `['id','key']` | `{pluginId, key, deleted, bytes, quota}` |
| `plugins/kvList` | `['id']` | `{pluginId, keys:string[], entries, bytes, quota, updatedAt}` |
| `plugins/kvClear` | `['id']` | `{pluginId, cleared, bytes:0, quota}` |
| `plugins/listAudit` | `['options']` | `options={limit?≤500(默认 100), pluginId?}` → 审计记录数组（新→旧） |

- **非 Remote**：`recordAudit(input)`（`{pluginId, action, detail?, actor?, id?, ts?, …}`，不在 marker 表，RPC 调不到；同进程 `ctx.get('plugins').recordAudit(...)`，非法 action/pluginId → `plugins/invalid-argument`；kernel-scripts 的 `permission-deny` 审计优先经它写入）。
- 错误码：`plugins/invalid-argument`、`plugins/paths-unavailable`、`plugins/storage-unavailable`、`plugins/invalid-zip`、`plugins/zip-too-large`、`plugins/zip-unsupported`、`plugins/zip-corrupt`、`plugins/unsafe-path`、`plugins/too-many-files`、`plugins/extracted-too-large`、`plugins/invalid-layout`、`plugins/invalid-manifest`、`plugins/invalid-permission`、`plugins/reserved-id`、`plugins/invalid-host-bundle`、`plugins/engine-unsatisfied`、`plugins/zip-not-found`、`plugins/sha256-mismatch`、`plugins/host-confirmation-required`、`plugins/already-installed`、`plugins/id-conflict`、`plugins/not-found`、`plugins/not-managed`、`plugins/no-host-half`、`plugins/not-an-update`、`plugins/storage-quota-exceeded`、`plugins/io`、`plugins/internal`。
- 测试：`sidecar/plugins/kernel-plugins/test/plugins.test.mjs`（26）+ `kernel-tests/w6-plugins-market.test.mjs` A+B/D（真内核：合成 v3 zip 安装→sha256/engines/审计/overlay 片段→W5-A 真 overlay CLI 编译含 insert 行；同 DSH_HOME 重启 gen2 持久且 DSH 真 import+apply 两个 Host 半）。契约 `docs/plugin-v3-contract.md`。
### market（owner W6-C）— `@mychat/kernel-market`（W6-C 实现；`package.json` stub=false；契约全文 = `docs/plugin-market-contract.md`）
域 `mychat_market`（single 新域 #29，`version:1`，global `{schemaVersion:1}`；表 `sources`（key `k(id)`，id 形如 `src-<8hex>`）、`installed`（key `k(id)`））；只写 `mychat_market`（插件文件/注册表/审计/overlay 全由 kernel-plugins 写；无自有临时目录；索引缓存仅内存）。委派 `ctx.get('plugins')`：`installFromZip / updateFromZip / uninstall / setEnabled / getPlugin / listInstalled`；不可用 → `market/plugins-unavailable`。索引格式 `mychat-market-index@1`（JSON 静态文件；`source.type` 0.6.0 只实现 `url` 与 `local`，`npm`/`git` 为 P1 标记不可安装）；无内置官方源、不 phone-home（不添加源则零网络请求）；网络面只对用户显式添加的索引源/包地址发 GET（无 Authorization/cookie/query 凭据）；https 强制，仅本机回环放行 http（FC-06 例外）；索引 ≤16MiB/10s、包 ≤20MiB/60s、`sha256`（url 版本必填）+ `sizeBytes` 双校验；无静默自动更新。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `market/ping` | `[]` | `{pong:true, namespace:'market', package:'@mychat/kernel-market', stub:false, appVersion:'0.6.0'}` |
| `market/listSources` | `[]` | 源数组（`addedAt,id` 升序） |
| `market/addSource` | `['input']` | `input={url?\|path?, title?}` → 源记录（重复 → `market/source-exists`；非法 → `market/invalid-source` / `market/insecure-url`） |
| `market/removeSource` | `['id']` | `{removed, id}` |
| `market/setSourceEnabled` | `['id','enabled']` | 源记录 |
| `market/fetchIndex` | `['input']` | `input={sourceId}` → `{sourceId, title, description, updatedAt, metadata, fetchedAt, bytes, plugins, warnings}`（强制刷新） |
| `market/browse` | `['input']` | `input={sourceId?, q?, category?, tag?, refresh?}` → `{items, sources, errors, warnings}`（items 跨源按 id 去重，含 `latestInstallableVersion/installed/updateAvailable/versions[]`；无任何源时零请求返空；未给 `sourceId` 时单源失败入 `errors` 不整体失败） |
| `market/getPlugin` | `['input']` | `input={id, sourceId?, refresh?}` → browse item + `problem`（`string\|null`）\| `null` |
| `market/checkUpdates` | `[]` | `{updates:[{id, name, installedVersion, latestVersion, sourceId, sourceTitle, host, permissions, sizeBytes, sha256}], errors, warnings, checkedSources}`（只读，只列比已装更新且可安装且引擎兼容的版本） |
| `market/install` | `['input']` | `input={id, version?, sourceId?, confirmHost?, refresh?}` → `{installed, restartRequired, host, permissions, sha256}`；索引声明 host 且未 `confirmHost:true` → `market/host-confirmation-required`（下载前）；下载/校验后委派 `plugins.installFromZip`；失败不写 installed |
| `market/update` | `['input']` | `input={id, version?, sourceId?, confirmHost?, refresh?}` → `{installed, previousVersion, restartRequired, host, sha256}`；必须已装 v3 且更高版本（`market/not-an-update`）；委派 `plugins.updateFromZip` |
| `market/uninstall` | `['input']` | `input={id, purgeData?}` → `{...plugins.uninstall 结果, removedRecord}` |
| `market/listInstalled` | `[]` | 对账后的市场安装记录数组 |
| `market/setEnabled` | `['id','enabled']` | 委派 `plugins.setEnabled` 并同步 installed 记录 |

- 错误码：`market/invalid-argument`、`market/invalid-source`、`market/insecure-url`、`market/invalid-url`、`market/source-not-found`、`market/source-exists`、`market/fetch-failed`、`market/timeout`、`market/index-too-large`、`market/invalid-index`、`market/local-index-not-found`、`market/plugin-not-found`、`market/version-not-found`、`market/no-compatible-version`、`market/version-not-installable`、`market/host-confirmation-required`、`market/zip-too-large`、`market/zip-not-found`、`market/size-mismatch`、`market/sha256-mismatch`、`market/already-installed`、`market/id-conflict`、`market/not-installed`、`market/not-managed`、`market/not-an-update`、`market/plugins-unavailable`、`market/storage-unavailable`、`market/internal`；委派给 kernel-plugins 的错误（如 `plugins/already-installed`、`plugins/invalid-zip`、`plugins/engine-unsatisfied`、`plugins/host-confirmation-required`、`plugins/invalid-manifest`）原样透传。
- 测试：`sidecar/plugins/kernel-market/test/market.test.mjs`（16）+ `kernel-tests/w6-plugins-market.test.mjs` C/D（真内核 + 回环索引桩：addSource/fetchIndex/browse/install/update/uninstall/removeSource；重启持久）。契约 `docs/plugin-market-contract.md`。
### mcpPolicy（owner W5-D）— `@mychat/kernel-mcp`（W5-D 实现；`package.json` stub=false）
域 `mychat_mcp` single（servers/policies/grants/lite_tools/audit 表）。R24 全套：
- **策略裁决优先级**（`decidePermission`，沿用旧 Rust `permissions.rs`）：工具级 deny / `*` deny → deny；工具级 allow → allow；工具级 ask → ask；`*` allow → allow；`*` ask → ask；有效 grant（工具级或 `*`）→ allow；其余（含无策略）→ **ask**。grant 有效 = `expiresAt===0`（永久）或 `expiresAt>now`（临时）或 `oneTime===true`；过期忽略。
- **`tools/pre-execute` 强制**：仅处理 `mcp__<serverName>__<tool>`（取最长已配置 serverName 前缀；非 `mcp__*` 直接放行）；**fail-closed**（求值异常 → deny + 审计）。allow → 写审计 ok=true（`tools/result` 到达后按 `result.isError` 回写）；deny → `{kind:'deny', reason}` + 审计 ok=false；ask → `ctx.approval.request({agent, toolName, callId, reason, signal})`，`allowed-once` → **写一次性 grant `{serverId, tool, expiresAt:0, oneTime:true, grantedAt}` 并由本次调用消费**（= 旧「允许一次」；永久/临时走 `grantTool(…,0|N)` / `setPolicy(allow)`，RUN W5-D 裁决①），`rejected/cancelled/unavailable/抛错/无 approval 服务/无 agent` → deny + 审计。
- **lite → `tools.restrict`**：lite 会话 = `agentPreset==='chat'` **或** `mychat_chat.conversations[sessionId].workMode==='chat'`（RUN W5-D 裁决②）；`agent/created` 安装、每个 `agent/pre-step` 重算（`tools.names(agent).restrictable` 减去未在白名单的 `mcp__*` → `agent.ctx.tools.restrict({allow})`，变更才重装）、`agent/disposed` 释放，`tools/pre-execute` 再按同规则检查。
- **审计环形 500**：key=`k('<ts13>_<seq6>_<tool>')`；每次决策写一条，排序后删最旧至 ≤500；参数摘要 `redactArgsPreview` 脱敏（敏感键名 key/token/secret/password/auth → `***`；值特征 `bearer `、`sk-`/`ghp_`+≥8、≥40 连续 base64、`scheme://user:pass@` → `***`；递归对象/数组；截断 200 字符）。
- **配置桥 → overlay 输入**：`mychat_mcp.servers` 含 `serverName`（归一 `[A-Za-z0-9_-]{1,32}`，同 migrate `normalizeServerName`，冲突 `mcp/conflict`）、`env` 只存 `@@secret:REF`/空串。`putServer` 收到明文 env → `ctx.credentials.set(ref, value)`（`mcpRef` 逐字节对齐 Rust `legacy_migration/util.rs::mcp_ref`：`MYCHAT_MCP_<ID>_<VARHASH>`，≤64 超长加 `_<sha1[:6]>`）→ 只存 `@@secret:REF`；`${credential:REF}` 转 marker；`@@secret:REF` 透传。任何 servers 表变化（put/delete/setServerEnabled）→ `mychatHost.notify('kernel.configChanged', {reason:'mcp'})`。`deleteServer` 级联删该 server 的 policies/grants/lite_tools，保留 audit。校验移植旧 `BLOCKED_ENV_KEYS`（大小写不敏感 + `DYLD_*` 前缀）与空 command。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `mcpPolicy/ping` | `[]` | `{pong:true, namespace:'mcpPolicy', package:'@mychat/kernel-mcp', stub:false}` |
| `mcpPolicy/putServer` | `['server']` | upsert（env 明文→vault、只存 `@@secret:REF`；触发 configChanged）→ 服务器记录（无明文） |
| `mcpPolicy/setServerEnabled` | `['id','enabled']` | 更新 enabled（触发 configChanged） |
| `mcpPolicy/deleteServer` | `['id']` | `{deleted}`（级联 policies/grants/lite_tools；触发 configChanged） |
| `mcpPolicy/listServers` | `[]` | 服务器数组 |
| `mcpPolicy/getServer` | `['id']` | 记录或 null |
| `mcpPolicy/overlayServers` | `[]` | `Record<serverName, {transport, command, args, env:{VAR:'${credential:REF}'}, enabled, expandTemplates}>`（overlay `config.servers` 投影；disabled 不输出） |
| `mcpPolicy/listPolicies` | `[]` | 策略记录数组 |
| `mcpPolicy/setPolicy` | `['serverId','tool','action']` | `action:'allow'\|'ask'\|'deny'` → 策略记录；`action:'clear'` → 删除该 (serverId, tool) 策略并返回 `null`（内核源码 `kernel-mcp/src/index.ts` setPolicy 已支持） |
| `mcpPolicy/listGrants` | `[]` | 有效 grant（过滤过期） |
| `mcpPolicy/grantTool` | `['serverId','tool','grantMinutes']` | 0=永久；1..525600=临时；越界/非整数/溢出 → `mcp/invalid-argument` |
| `mcpPolicy/grantOnce` | `['serverId','tool']` | 写一次性 grant `{oneTime:true, expiresAt:0}` |
| `mcpPolicy/revokeTool` | `['serverId','tool']` | `{revoked}` |
| `mcpPolicy/listLiteTools` | `[]` | `{allows:[{serverId,tool}], excludes:[{serverId,tool}]}` |
| `mcpPolicy/setLiteTool` | `['serverId','tool','allowed']` | 更新 lite 白名单（`allowed:false` 为墓碑，优先于 `*`）→ 同 listLiteTools 形状 |
| `mcpPolicy/listAudit` | `['limit']` | 审计新→旧（默认 100，上限 500） |
| `mcpPolicy/evaluateTool` | `['toolName']` | 决策预览：`{isMcp:false, decision:'not-mcp'}` 或 `{isMcp:true, serverName, serverId, serverNameKnown, tool, decision, viaGrant}` |
| `mcpPolicy/managerList` | `[]` | `ctx.get('mcpManager').list()`；无服务 → `{available:false, servers:[]}` |
| `mcpPolicy/managerRestart` | `['name']` | `{available, ok, error?}` |
| `mcpPolicy/managerProbe` | `['name']` | `{available, result?, error?}`（`probeFromClient` + 20s AbortSignal） |

- 错误码：`mcp/invalid-argument`、`mcp/conflict`、`mcp/not-found`、`mcp/credentials-unavailable`、`mcp/storage-unavailable`。
- 测试：`sidecar/plugins/kernel-mcp/test/mcp.test.mjs`（16）+ `kernel-tests/w5-mcp-chat-characters.test.mjs`（R24 全链 + **S8**：手写 overlay `mcp-manager config.servers` → 本地 stdio 桩 MCP → `managerList` connected/toolCount=1、`managerProbe` 含 echo、`managerRestart` 重连；`dsh-mcp-manager` 接受 overlay `config.servers`，无需回退）。
### characters（owner W5-D）— `@mychat/kernel-characters`（W5-D 实现；`package.json` stub=false）
角色卡文件真相源 `<v6>/files/characters/<id>.json`（`charactersDir()`：`MYCHAT_DATA_ROOT/files/characters`，退回 `DSH_HOME/../files/characters`，二者皆无 → `characters/files-unavailable`，绝不回退 cwd）；id 语法 `[A-Za-z0-9_-]{1,128}`（禁 `/ \ .` 与穿越，写前再做 `path.resolve` 目录校验）；读写直接 `node:fs/promises`（sidecar 侧，host 无新命令）；写 = 原子 tmp+rename；`avatars/**` 等非 `.json` 无视、不删；**PNG 角色卡解析与头像字节仍归前端 lib / host.fs**。索引域 `mychat_characters` single（表 `index`，键 `k(id)`）：`{id, order, favorite, updatedAt?}`；`list()`/`scan()` 每次扫目录并与索引合并（索引 order 升序，未入索引者排后按 name,id；overlay `favorite`/`order`）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `characters/ping` | `[]` | `{pong:true, namespace:'characters', package:'@mychat/kernel-characters', stub:false}` |
| `characters/list` | `[]` | 合并排序后的角色卡数组 |
| `characters/get` | `['id']` | 角色卡或 null（缺文件 → null；坏 JSON → `characters/invalid-argument`） |
| `characters/save` | `['card']` | upsert `<id>.json` + 入索引末尾（保留既有 favorite/order；`normalizeCharacterCard` 透传全部 V1/V2/V3/legacy 字段）→ 角色卡 |
| `characters/remove` | `['id']` | `{deleted}`（删文件+索引项；不动 avatars） |
| `characters/setFavorite` | `['id','favorite']` | 缺卡 → `characters/not-found` |
| `characters/reorder` | `['ids']` | 列出的 0..n-1，未列出的接后 → 索引数组 |
| `characters/scan` | `[]` | `{cards, invalid:[{file,error}], files:[{name,size,mtimeMs}]}` |
| `characters/getIndex` | `[]` | 索引项数组 |

- 错误码：`characters/invalid-argument`、`characters/not-found`、`characters/files-unavailable`、`characters/io-error`、`characters/storage-unavailable`。
- 测试：`sidecar/plugins/kernel-characters/test/characters.test.mjs`（8）+ `kernel-tests/w5-mcp-chat-characters.test.mjs`。
### providers（owner W5-A）— `@mychat/kernel-providers`（W5-A 实现；`package.json` stub=false；契约全文 = `docs/models-contract.md` §5）
`POST /api/providers/<method>`，`payload.args` 键 = 下列形参名（SRC 模式逐名契约；`kernel-tests/w5-models.test.mjs` 实调）。域 `mychat_models`（single，`<DSH_HOME>/data/mychat_models.json`；唯一打开者；6 表 spec：`models`/`legacy_adapters`/`routes`/`defaults`/`auxiliary`/`runtime`；`kernel-migrate` 的 `modelsSpec` 亦已声明这 4 张宽松表（W5-A 请求，RUN W5-A 裁决②），重跑迁移不丢）。路由记录 `routes[routeId]`、`defaults`、`auxiliary` 4 槽、`runtime.llamaPort`、凭据引用名（R18）与 16 家预设卡片见 `docs/models-contract.md` §1–§3。写路由/默认/辅助/runtime → `mychatHost.notify('kernel.configChanged',{reason:'providers'})`（Rust 重编译 overlay + 计划内重启 sidecar；`credentials.set/unset` 不重启，R5）；`providers` 不自行编辑 `cordis.patch.yml`（R19 单写者 = overlay CLI）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `providers/ping` | `[]` | `{pong:true, namespace:'providers', package, stub:false}`（存活探针，W3 契约保持） |
| `providers/presets` | `[]` | `{presets[16], extra[local-llama], template, credentialRefRule, templateRefRule, auxiliarySlots, protocols, presetCount}`（03 §7.1 卡片数据） |
| `providers/reload` | `[]` | W8-fix2：关闭并从磁盘重开 `mychat_models` 域 + 重跑 legacy bootstrap（自动导入 + 桥注册）→ `{reloaded:true, imported[], restartRequired, models, routes, defaults}`；`imported` 非空时已发 `kernel.configChanged{reason:'providers'}`（Rust 重编译 overlay + 计划内重启）；`routes` 非空/无旧模型时幂等无副作用；失败 → `providers/storage-unavailable`；查询面（`routes.list` 等）在检测到 `mychat_models.json` 磁盘指纹变化时也会先重开域（不导入、不发事件） |
| `providers/routes.list` | `[]` | `{routes[], templateProviderId}`（全部路由记录，按 routeId 排序） |
| `providers/routes.get` | `['routeId']` | `{route}`；不存在 → `providers/route-not-found` |
| `providers/routes.put` | `['request']` | 建/改路由（`request={routeId, presetId?, displayName?, api, baseURL, models[], compat?, reasoningEffort?, credentialRef?, builtin?, enabled?, source?, legacyModelIds?, …}`；自定义路由须 `api+baseURL+非空 models`；`presetId` 可作底稿）→ `{route, restartRequired:true}`；无默认时首条可用路由自动成为默认；停用当前默认路由则清空默认；之后发 `kernel.configChanged{reason:'providers'}` |
| `providers/routes.delete` | `['request']` | `request={routeId}` → `{deleted, routeId, restartRequired}`；幂等；默认指向它 → 清空；`auxiliary` specific 指向它 → 该槽改 `primary`；有变更才通知重启 |
| `providers/routes.importLegacy` | `['request']` | `request={dryRun?}` → `{dryRun, applied, restartRequired, summary{total,imported,routes,skipped}, createdRouteIds, updatedRouteIds, skipped[], routes[]}`；FR-MODEL-1 旧 `models`→`routes` 幂等导入（保留迁移的 `MYCHAT_MODEL_MC_*` 引用名）；不改 `models`/`legacy_adapters` |
| `providers/legacy.list` | `[]` | `{adapters[], models[], templateProviderId}`（迁移来的旧适配器/旧模型概览；无密钥值；`@@secret:` 标记不出现在摘要字段） |
| `providers/defaults.get` | `[]` | `{defaults}` |
| `providers/defaults.set` | `['request']` | `request={defaultRoute, defaultModel, reasoningEffort?, maxTokens?, temperature?, topP?, stop?}` → `{defaults, restartRequired:true}`；`defaultRoute:null` 清空；路由须存在且启用；非模板路由的 model 须在 `models[]` 内（或 builtin 空 models 目录路由）；通知重启 |
| `providers/auxiliary.get` | `[]` | `{slots:{<4 槽>}, slotNames}`；未设置槽 `{slot, mode:'auto', routeId:null, model:null}` |
| `providers/auxiliary.set` | `['request']` | `request={slot, mode, routeId?, model?, reasoningEffort?}` → `{slot, record, restartRequired:true}`；`mode ∈ auto\|primary\|specific`；specific 须 routeId+model |
| `providers/auxiliary.clear` | `['request']` | `request={slot}` → `{slot, cleared, restartRequired}`（缺失槽记录，overlay 不再发射） |
| `providers/runtime.get` | `[]` | `{llamaPort, stored}`（生效端口：表 → env `MYCHAT_LLAMA_PORT` → 8143） |
| `providers/runtime.set` | `['request']` | `request={llamaPort?}`（1..65535；省略保留现值）→ `{runtime, llamaPort, restartRequired:true}` |
| `providers/credentials.describe` | `['request']` | `request={routeId?,adapterId?}` → `{ref, kind:'model'\|'template', configured, writable, masked?}`（经 `ctx.credentials.describe`，永不回值） |
| `providers/credentials.set` | `['request']` | `request={routeId?,adapterId?,value}` → `{ref, kind, configured:true}`；value 非空字符串；直达 vault 管道；**不**通知重启 |
| `providers/credentials.unset` | `['request']` | `request={routeId?,adapterId?}` → `{ref, kind, configured:false}`；**不**通知重启 |
| `providers/discoverModels` | `['request']` | `request={routeId?\|provider?, baseURL?, api?, apiKey?}` → `{models:[{id,name?,contextWindow?,maxTokens?,inputModalities?}]}`；代理 `ctx.llm.discoverModels('llm-pi-ai', {provider?,baseURL?,api?,apiKey?})`；传 `routeId` 时按存储路由补全 provider/baseURL/api（`local-llama` 用计算的 baseURL）；模板路由 → `providers/discover-unsupported`；上游失败 → `providers/discover-failed`（`details.upstreamCode`） |
| `providers/testConnection` | `['request']` | `request={routeId?\|provider?, baseURL?, api?, apiKey?}` → `{ok, kind:'pi-ai'\|'template', provider?, models?, latencyMs, error?:{code,message}}`；**仅用户触发**（无任何内置联网/自动探测）；pi-ai=discoverModels 探活；模板=`listProviders/listModels` 是否存在桥；上游失败也返回 `ok:false`（不抛） |

- 错误码：`providers/invalid-route|invalid-default|invalid-auxiliary|invalid-runtime|invalid-argument|route-not-found|not-found|no-credential-ref|storage-unavailable|llm-unavailable|discover-failed|discover-unsupported|credential-failed|template-bridge-inactive|internal`。
- 内部方法（非 Remote，`@mychat/kernel-llm-template` 用）：`ready()`、`readLegacyAdapters()`、`readLegacyModels()`。
- overlay 编译器 `@mychat/kernel-overlay`：CLI `lib/cli.js --home <DSH_HOME> [--data-root <v6>] [--stdout]`（与 Rust `host_rpc.rs::OverlayCliSpec` 调用规格一致）；读 `mychat_models.{routes,defaults,auxiliary,runtime}` + `mychat_mcp.servers` + `plugins-overlay/*.yml`，原子写 `$DSH_HOME/cordis.patch.yml`（头部 `# GENERATED by @mychat/kernel-overlay — do not edit`；坏 JSON → exit 1 且旧 overlay 原样保留）。行覆盖 = `llm-pi-ai`、`mcp-manager`、`agent-default-model`、`auxiliary-model`/`auxiliary-model-<slot>` 四类 + plugin insert（RUN W5-A 裁决① 勘误 FREEZE §3.1）；`local-llama.baseURL` 由 `runtime.llamaPort` 生成。
- 模板桥 `@mychat/kernel-llm-template`：`legacy_adapters` 非空时注册 provider `mychat-llm-template`（model id `tpl/<encodeURIComponent(adapterId)>/<model>`）；旧 ApiTemplate 渲染 + SSE 解析逐条移植自 0.5.0 Rust；`{{api_key}}` = `MYCHAT_TPL_<ADAPTER>`（或 legacy `credentialRef`）实时经 `ctx.credentials.resolve`（多 key 逗号轮转）；`api_key_encrypted` 的 `@@secret:REF` 标记从不使用；忽略 `options.tools`。细节见 `docs/models-contract.md` §7。
- 测试：`sidecar/plugins/kernel-overlay/test/overlay.test.mjs`（16）+ `kernel-providers/test/providers.test.mjs`（21）+ `kernel-llm-template/test/template.test.mjs`（16）；`kernel-tests/w5-models.test.mjs`（2：overlay CLI 编译；**S7** 桩 LLM 全链 `routes.put → configChanged → 重编译 → 重启 generation 2 → session/create mychat-work → session/prompt → 桩 /v1/chat/completions → assistant/message` + 模板桥 `session/selectModel provider mychat-llm-template → 桩 /tpl/chat → assistant/message`）。
### knowledge（owner W5-B）— `@mychat/kernel-knowledge`（W5-B 实现；`package.json` stub=false，`implemented:true`）
域 `mychat_knowledge` per-record（`bases`/`documents`/`chunks` + global `{schemaVersion:1}`；与 `kernel-migrate` 的 `knowledgeSpec` 逐字段一致 `.passthrough()`）；键 `k(id)`；文档 id = `<kbId>__<k(filename)>`；向量 `embedding:{encoding:'f32le-b64', dim, provider, data}`。`keyword_embed` 256 维为旧 Rust 逐位移植（11 条 Rust 黄金向量逐 bits 一致）；BM25（CJK 相邻 bigram + 词 unigram，k1=1.2 b=0.75）+ cosine + RRF（k=60，理论满分 2/61）+ 归一到 0..1。嵌入 provider：`keyword`（默认）/`openai`|`openai-compatible`（`POST <baseURL>/embeddings {model, input}`，`credentialRef` 经 `ctx.credentials.resolve`，不缓存不落盘不进错误消息；429/5xx/网络错误 3 次 500ms 起指数退避；存储 provider 名 `openai`）。**向量空间隔离**：块仅在其 `embedding.dim === queryDim` 且 `effective provider === queryProvider` 时进入向量轨（绝不 0 分进 RRF）；旧数据缺 provider/dim → 视为 `keyword`/256。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `knowledge/ping` | `[]` | `{pong:true, namespace:'knowledge', package:'@mychat/kernel-knowledge', stub:false, implemented:true, tool:'knowledge_search'\|null}` |
| `knowledge/keywordEmbed` | `['text']` | `{dim:256, provider:'keyword', vector:number[256]}`（Rust 黄金逐位一致） |
| `knowledge/search` | `['query','options?']` | `SearchResult[]`：`{chunk_id, content, score(0..1), score_kind:'bm25'\|'cosine'\|'rrf', kb_name(显示名), kb_id, file_name}`；`options={kbIds?(缺省/空=全部库), mode?:'hybrid'(默认)\|'keyword'\|'bm25'\|'vector', topK?(默认 5，钳 1..50), provider?, embed?:{baseURL?, model?, credentialRef?, retryBaseMs?, retryMaxAttempts?, timeoutMs?}}` |
| `knowledge/buildContext` | `['query','options?']` | `{text, bytes, truncated, sources: SearchResult[]}`（同一渲染器，≤8192 UTF-8 字节，按码点截断带截断标记；检索调试台/预检用） |
| `knowledge/listBases` | `[]` | base 记录数组 |
| `knowledge/getBase` | `['kbId']` | base 或 null |
| `knowledge/createBase` | `['input']` | `input={name, description?, meta?}` → base |
| `knowledge/updateBase` | `['kbId','patch']` | 更新后的 base |
| `knowledge/deleteBase` | `['kbId']` | `{kbId, deletedBase, deletedDocuments, deletedChunks}`（幂等；级联） |
| `knowledge/listDocuments` | `['kbId?']` | 文档摘要数组（**不含 content**；含 `chunkCount/embeddedChunks/contentChars`） |
| `knowledge/getDocument` | `['docId']` | 完整 document 或 null |
| `knowledge/listChunks` | `['kbId?','fileId?']` | chunk 元数据数组（含 `hasEmbedding/embeddingDim/embeddingProvider`，不含 embedding 字节） |
| `knowledge/indexDocument` | `['kbId','fileId','content','options?']` | `options={chunkSize=500, overlap=50, provider='keyword'\|'openai'\|'openai-compatible', embed?:{baseURL, model, credentialRef?, …}}` → `{kbId, fileId, docId, chunkCount, chunkIds, provider, dim}`；先算完所有 embedding 再写库（失败在写库前抛出，旧索引一字节不动）；重索引=先写新块再删旧块；新文档 `source:'disk'`（复用迁移枚举） |
| `knowledge/deleteDocument` | `['kbId','fileId']` | `{docId, deletedDocument, deletedChunks}`（连带删除 `fileId===filename` 或 `legacyFileId` 的旧块） |
| `knowledge/reembedKeyword` | `['kbId?']` | `{updated, skipped}`（keyword 空间重算；openai 块跳过） |
| `knowledge/stats` | `[]` | `{bases, documents, chunks, embeddedChunks, chunksByProvider}` |
| `knowledge/sessionKnowledge` | `['sessionId']` | `{sessionId, kbIds}`（只读 `mychat_chat.conv_kb` 挂载） |

- 错误码：`knowledge/invalid-argument`、`knowledge/base-not-found`、`knowledge/embed-failed`、`knowledge/internal`（网关错误如 `gateway/arguments-invalid` 原样透传）。
- 工具：`knowledge_search`（参数 `kbIds` required array、`query` required string、`mode?`、`topK?`；`kbIds:[]` 搜全部库；输出 `{results:[{chunk_id,content,score,score_kind,kb_id,kb_name,file_name}]}`）经 `ctx.inject(['tools'])` 注册到根工具表（`ping.tool === 'knowledge_search'` 实时证明）。
- `agent/pre-step` 自动注入（FR-AGENT-3，对齐旧 `conv_kb`）：仅当本步认领**真实用户消息**（`role:'user' && source.kind==='user'` 且文本非空）；读 `mychat_chat.conv_kb`（key=`k(sessionId)`；优先已打开的 `mychat_chat` 域，否则只读 `<STORAGE_ROOT>/mychat_chat/conv_kb/<key>.json`）；`search(query,{kbIds, mode:'hybrid', topK:5})` → `renderKnowledgeContext(…, 8192)`；追加 1 条 `createUserMessage`（`content:[{type:'text', text}]`，`source:{kind:'knowledge', form:'snapshot', sections:[{name:'knowledge', text}]}`）；注入回执 `appendPluginRecord(session, 'plugin:mychat/message-meta', {v:1, kind:'injections', sessionId, turn, step, injections:[{type:'knowledge', kbIds, chunkIds, mode, bytes, truncated}]})`（DSH ignorable plugin-record；RUN W5-B 裁决①；迁移日志里的 `mychat/message-meta` 保持原样）；任何失败只 warn 并返回原 decision。
- 测试：`sidecar/plugins/kernel-knowledge/test/knowledge-engine.test.mjs`（22，含 `golden-keyword-embed.json` 11 条 Rust 黄金向量）+ `knowledge-domain.test.mjs`（10）+ `kernel-tests/w5-knowledge.test.mjs`（8：预置 8513 chunks/4 bases 重开读回、keyword/hybrid/vector 检索、384 维过滤、CRUD、buildContext ≤8192B、线契约、第二实例重开读回）。
### memory（owner W5-C）— `@mychat/kernel-memory`（W5-C 实现；`package.json` stub=false）
域 `mychat_memory` per-record（`memories` 表 + `{schemaVersion:1}` global；key=`k(id)`，与 migrate spec 逐字段一致；启动即预热，失败只 warn）；embedding = 旧 Rust `keyword_embed` 的逐位 TS 移植（Unicode 码点 bigram + 空白分词 unigram，djb2 mod 256，f32 L2 归一；wire 形 `{encoding:'f32le-b64', dim:256, provider:'keyword', data}`；6 条 Rust 黄金向量 sha256 钉进单测）；RPC 返回永不带 embedding blob（与旧 `MemoryDto` 一致）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `memory/ping` | `[]` | `{pong:true, namespace:'memory', package:'@mychat/kernel-memory', stub:false}` |
| `memory/list` | `[]` | `{memories: MemoryView[], total}`（updatedAt 降序、id 升序；View=`{id,content,tags,enabled,weight,createdAt,updatedAt,hasEmbedding}`） |
| `memory/get` | `['id']` | `{memory\|null}` |
| `memory/save` | `['memory']` | upsert `{id?,content,tags?,enabled?,weight?,createdAt?}` → `{memory, created}`；每次按 content 重算 keyword 向量；保留未知 passthrough 字段；`normalize_weight`（非正/非法→1.0）、标签 trim/去重 |
| `memory/create` | `['content','tags']` | 同 save |
| `memory/delete` | `['id']` | `{deleted}` |
| `memory/search` | `['query','options']` | `options={topK?,tags?,includeDisabled?}` → `{query, results:[{id,content,tags,weight,updatedAt,similarity,score}], total}`；score = `cosine × freshness(0.5+0.5*(1-idx/total)) × importance(weight>1?1.2:1)`，sim≤0 丢弃，topK 夹 1..100 |
| `memory/tags` | `[]` | `{tags:[{tag,count}]}` |
| `memory/reembed` | `[]` | `{total,updated,skipped}`（修复缺失/非 keyword/非 256 维嵌入） |

- 工具（全局 `ctx.tools.register`；`mychat-work`/`mychat-code` 的 native root 可见，`chat`/`mychat-tavern|sim|companion` 按 bundle 的 `tool-registry-native allow` 不可见，RUN W5-C 裁决 D3）：`memory_search(query, topK?, tags?)` → `{results:[{id,content,tags,score,weight}], count}`；`memory_write(content, tags?)` → `{id,content,tags,createdAt,updatedAt,weight}`。
- `agent/pre-step` 注入（FR-AGENT-3）：`ctx.on('agent/pre-step', handler, {prepend:true})`；取 `role==='user' && source.kind==='user'` 文本 → 同打分 topK=5 → `【长期记忆】\n…`（UTF-8 ≤8192 字节硬上限）→ 追加 1 条 `createUserMessage`，`source={kind:'mychat-memory', form:'snapshot', sections:[{name:'mychat-memory', text}], memoryIds, bytes}`（RUN W5-C 裁决 D1/D2）；默认跳过 preset `chat`/`minimal`（插件 config `inject.{enabled,topK,maxBytes,skipPresets}` 可覆盖）；任何失败只 warn 并返回原 decision。
- 错误码：`memory/invalid-argument|store-unavailable`。测试：`sidecar/plugins/kernel-memory/test/memory.test.mjs`（11，含转义键回归）+ `kernel-tests/w5-memory-skills-presets.test.mjs`。
### workflows（owner W6-A）— `@mychat/kernel-workflows`（W6-A 实现；`package.json` stub=false；契约全文 = `docs/workflow-contract.md`）
域 `mychat_workflows`（per-record 新域 #25）：表 `workflows`（key `k(workflowId)`）、`runs`（key `k(workflowId)__k(runId)`；每工作流滚动保留最新 **200** 条）+ global `{schemaVersion:1, outboundDomains:string[]}`。触发器 5 种（冻结）：`schedule`（委托 DSH `ctx.get('schedule')`；到点由 `agent/pre-step` 拦截标记回合并后台起 Run，标记回合 `turn/end=reason blocked` → 发 `session.finished{status:'blocked'}`）/ `manual` / `event`（7 个冻结事件）+ `app-start` / `inbox`（轮询 `workflows/inbox/<dir>`，默认 250ms）。步骤类型 13 种（冻结）：P0 实装 8 —— `agent.prompt`（走 `sessionController` 真会话）、`llm.transform`、`tool.call`、`notify`、`notes.create`、`notes.append`、`todo.add`、`todo.complete`；P1 经 `features.{httpRequest,scriptRun,delay,rssDigest,runWorkflow}` 开关（默认全 `true`）—— `http.request`（默认拒绝：主机须在 `outboundDomains` 白名单，仅 `https:`，回环 `http://127.0.0.1|localhost|::1` 放行）、`script.run`、`delay`、`rss.digest`、`run.workflow`。冻结事件 7 个：`task.completed`、`task.created`、`note.saved`、`rss.items.fetched`、`session.finished`、`companion.mood_logged`、`app.start`（发布/订阅两通道：cordis `mychat/app-event`（`{name,payload,at?}`）+ 同名点号事件 `ctx.emit/ctx.on`，同 payload 对象 250ms 内去重）。模板 `{{path}}` 无 eval；`when` 假 → 跳过；`continueOnError` 有失败步 Run 终态仍 `failed`（RUN 裁决③）；同一工作流串行 FIFO、可取消、超时。事件：`workflows/run-finished {runId, workflowId, status}`（cordis 内部）；`notify` 步骤发 `mychat/notify {title, body, workflowId, workflowName, runId, stepId, at}` + host 管道 `mychat.notify`。插件 config `{now?, features?, scheduleSessionPreset?, stepTimeoutMs?, inboxPollMs?, maxRunsPerWorkflow?, fetchImpl?, dataRoot?, defaultModel?}`。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `workflows/ping` | `[]` | `{pong, namespace:'workflows', package, stub:false, implemented:true, triggerKinds[5], stepTypes[13], eventNames[7]}` |
| `workflows/list`（impl `listWorkflows`） | `[]` | `{workflows: Workflow[], total}` |
| `workflows/get`（impl `getWorkflow`） | `['id']` | `{workflow}`；不存在 → `workflows/not-found` |
| `workflows/create`（impl `createWorkflow`） | `['input']` | `{workflow}`（校验失败 `workflows/invalid-*`；schedule 挂载失败 `workflows/schedule-*`） |
| `workflows/update`（impl `updateWorkflow`） | `['id','patch']` | `{workflow}`（部分字段；缺省字段沿用旧值；trigger 变更时删/建 schedule 任务） |
| `workflows/delete`（impl `deleteWorkflow`） | `['id']` | `{deleted:true}`（同时删 schedule 任务、inbox 监视、该工作流全部 runs） |
| `workflows/setEnabled`（impl `setWorkflowEnabled`） | `['id','enabled']` | `{workflow}` |
| `workflows/run`（impl `runWorkflow(id, trigger)`；别名 `trigger(id, payload?)`） | `['id','trigger']` | `trigger`：`null` \| kind 字符串 \| `{kind?, payload?}` → **Run**（等待完成后返回；步骤失败不抛错，Run `status:'failed'` 且 `steps[i].error` 为消息） |
| `workflows/cancel`（impl `cancelRun`） | `['runId']` | `{cancelled: boolean}`（未知/已结束 → false） |
| `workflows/runs`（impl `listRuns`） | `['workflowId','options']` | `options`：`null` \| `{limit?1..500, offset?, status?}` → `{runs: Run[], total}`（`startedAt` 倒序） |
| `workflows/getRun`（impl `getRun`） | `['runId']` | `{run: Run \| null}` |
| `workflows/clearRuns`（impl `clearRuns`） | `['workflowId']` | `{cleared: number}` |
| `workflows/emitEvent`（impl `emitAppEvent`） | `['name','payload']` | `{delivered: number, name}`（同时发往 `mychat/app-event` 与点号事件） |
| `workflows/listEvents`（impl `listEvents`） | `[]` | `{eventNames[7], triggerKinds[5], stepTypes[13], stepPhases}` |
| `workflows/getGlobal`（impl `getGlobal`） | `[]` | `{outboundDomains, eventNames, features}` |
| `workflows/setGlobal`（impl `setGlobal`） | `['patch']` | `patch={outboundDomains?, features?}` → `{outboundDomains, features}` |
| `workflows/previewTemplate`（impl `previewTemplate`） | `['template','scope']` | `{rendered}` |

- 错误码：`workflows/not-found`、`workflows/already-exists`、`workflows/invalid-input`、`workflows/invalid-trigger`、`workflows/invalid-when`、`workflows/invalid-outbound-domains`、`workflows/schedule-unavailable`、`workflows/schedule-failed`、`workflows/store-unavailable`、`workflows/outbound-denied`、`workflows/step-disabled`、`workflows/cycle`、`workflows/depth-exceeded`，以及 `-failed` 兜底码。
- 跨包：`scripts.runWorkflowStep(scriptId, input, vars)`（`ctx.get('scripts')`）；`notes/todo/rss` 服务对象经 `ctx.get(...)`；事件总线与 W6-B/W6-D/W6-F 共用。
- 测试：`sidecar/plugins/kernel-workflows/test/workflows.test.mjs`（22）+ `kernel-tests/w6-workflows-scripts.test.mjs` ①②③④（真内核：手动 run `llm.transform(桩)→notify` Run succeeded；schedule 落 `ctx.schedule` 并真投递；事件 `task.completed` 过滤；`agent.prompt` 桩会话；`tool.call`；`session.finished`）。契约 `docs/workflow-contract.md`。
### scripts（owner W6-A）— `@mychat/kernel-scripts`（W6-A 实现；`package.json` stub=false；契约全文 = `docs/script-contract.md`）
域：`mychat_scripts`（single 新域 #26；表 `scripts` key `scriptId` → `ScriptRecord`，含源码 ≤256KB），`mychat_script_storage`（per-record 新域 #27；表 `kv`，key `<scriptId>__k(key)`，每脚本 ≤256KB），`mychat_script_logs`（per-record 新域 #28；表 `logs`，key `<scriptId>__<seq6>`，每脚本环形 200 条，`seq` 持久递增不重用）；源码文件 `v6\files\scripts\<id>\{script.json, manifest + index.js}`（`save` 原子写）。权限拒绝审计写 `mychat_plugin_audit`（表 `audit`，`action:'permission-deny'`；优先 `ctx.get('plugins').recordAudit`，退回自行写同形记录——真内核实测经 kernel-plugins 落盘）。运行时：worker_threads 受限宿主（ESM `export default` 钩子表经改写后在 vm 上下文执行；超时默认 2000ms、声明上限 10000ms；内存 64MB；storage 256KB；日志 ≤200 条；单条 8KB/总 64KB 输出截断；禁 process/require/eval/import；每调用新上下文）。hooks 5 个（冻结）：`chat.beforeSend`（返回 `{addContext}` 经 `agent/pre-step` 注入模型请求）、`chat.afterResponse`（返回 `{displayText}`）、`command`、`event`（订阅 `mychat/app-event` + 7 个冻结事件两通道）、`workflow.step`（`runWorkflowStep(scriptId, input, vars)` 供 kernel-workflows 调）。未声明能力被拒 → 记审计 `permission-deny`。`ctx.llm.stream` 仅为兼容垫片（P1，RUN 裁决⑤）。插件 config `{now?, dataRoot?, defaultTimeoutMs?, memoryMb?, fetchImpl?, defaultModel?, hooks?: {beforeSend?, afterResponse?, events?}}`。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `scripts/ping` | `[]` | `{pong, namespace:'scripts', package, stub:false, implemented:true, hooks[5]}` |
| `scripts/list`（impl `listScripts`） | `[]` | `{scripts: ScriptView[]（无 source，含 hasSource）, total, hooks[5], permissions[词表], limits}` |
| `scripts/get`（impl `getScript`） | `['id']` | `{script}`（含 `source`）；不存在 → `scripts/not-found` |
| `scripts/save`（impl `saveScript`） | `['input']` | `input` = `{manifest:{schemaVersion:1,id?,name,version,description?,hooks,permissions,entry?,timeoutMs?,command?,events?,enabled?}, source}` 或扁平同名字段 → `{script, created}`；更新时省略 `source` 保留旧源码；校验码 `scripts/invalid-input` / `scripts/invalid-permission` / `scripts/invalid-source` |
| `scripts/delete`（impl `deleteScript`） | `['id']` | `{deleted:true}`（删记录、`v6/files/scripts/<id>/`、该脚本 KV 与日志） |
| `scripts/setEnabled`（impl `setScriptEnabled`） | `['id','enabled']` | `{script}` |
| `scripts/setPermissions`（impl `setScriptPermissions`） | `['id','permissions']` | `{script}`；超出 manifest 声明 → `scripts/invalid-permission` |
| `scripts/run`（impl `runScript`） | `['id','hook','input','options']` | 测试台（disabled 也可运行；hook 须在 manifest `hooks` 内）；`options`: `null` \| `{vars?}` → `ScriptRunResult{ok, scriptId, hook, runId, value, output, logs[], notifications[], inputText, navigations[], denied[], error?, durationMs, timedOut, cancelled, missingHook?}`；hook 未声明 → `scripts/hook-not-declared` |
| `scripts/invoke`（impl `invokeCommand`） | `['name','args','sessionId']` | `args` 为字符串、`sessionId` 可为 `null` → `{found:false, name}` 或 `{found:true, scriptId, runId, ok, value?, text?, error?, inputText, notifications[], navigations[], logs[], durationMs}` |
| `scripts/cancelRun` | `['runId']` | `{cancelled: boolean}` |
| `scripts/logs`（impl `listLogs`） | `['id','options']` | `options`: `null` \| `{limit?1..200}` → `{logs:[{scriptId, seq, ts, level, message}]（seq 升序，取最新 limit 条）, total, ring:200}` |
| `scripts/clearLogs` | `['id']` | `{cleared: number}` |
| `scripts/storageList`（impl `storageSnapshot`） | `['id']` | `{entries:[{key, size}], bytes, limit:262144}` |
| `scripts/storageGet` | `['id','key']` | `{value, found}` |
| `scripts/listHooks` | `[]` | `{hooks[5], limits}` |
| `scripts/templates` | `[]` | `{templates:[{id, name, description, hooks, permissions, timeoutMs, source, command?}]}`（4 个：beforeSend 注入 / command 调 LLM / afterResponse 后处理 / workflow.step） |

- 错误码：`scripts/not-found`、`scripts/invalid-input`、`scripts/invalid-permission`、`scripts/invalid-source`、`scripts/hook-not-declared`、`scripts/permission-denied`、`scripts/storage-limit`、`scripts/timeout`、`scripts/memory-limit`、`scripts/cancelled`、`scripts/http-denied`、`scripts/service-unavailable`、`scripts/llm-unavailable`、`scripts/worker-exit`，以及 `-failed` 兜底码。
- 事件（脚本经 `ctx.ui`/内核发出，供前端 W8-H 对接）：`mychat/notify`（toast）、`mychat/script-set-input`、`mychat/script-navigate`、`mychat/script-after-response`、`mychat/app-event` + 7 个冻结事件。
- 测试：`sidecar/plugins/kernel-scripts/test/scripts.test.mjs`（20）+ `kernel-tests/w6-workflows-scripts.test.mjs` ⑤⑥⑦⑧（真内核：`chat.beforeSend` 进入桩模型请求且原消息完整、`afterResponse`→storage、`command`→桩 LLM→`setInput`、`workflow.step` via `script.run`、500ms 死循环被杀且内核仍应答 RPC、未声明能力被拒并写 `mychat_plugin_audit permission-deny`、重启持久）。契约 `docs/script-contract.md`。
### media / runtimes（owner W5-F）— `@mychat/kernel-media`（W5-F 实现；`package.json` stub=false）
配置：`mychat_settings` 的旧键 `draw_engine`（旧值 `openai`/`chat-model`/空 → `openai-images`，`sdwebui`/`comfyui`/`sd-local` 原样）、`draw_base_url`、`draw_model`、`draw_defaults`(JSON)、`draw_comfy_workflow`、`sd_server_path`、`sd_model_path`、`sd_port`；密钥 `draw_api_key` → vault ref `MYCHAT_SETTING_DRAW_API_KEY`（**仅 `openai-images` 从 vault 取值**；`sd-local`/`sdwebui`/`comfyui` 只在请求显式带 `apiKey` 时才发 Bearer，绝不把 OpenAI key 发给本机服务）。产物落盘：`<FILES_ROOT>/generated/gen-<uuid>.<ext>`（原子 tmp+rename；`FILES_ROOT` 由 `MYCHAT_DATA_ROOT/files` 推导，缺省取 `DSH_HOME` 父目录 `files`），返回绝对 `path` + `relPath: "generated/<name>"`。**`media` 不做音频转写（FC-11）**。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `media/ping` | `[]` | `{pong, namespace:'media', package, stub:true, implemented:true}`（`stub:true` 仅为兼容 w3-smoke 现有断言，`implemented:true` 标记真实实现） |
| `media/listProviders` | `[]` | `{providers:[{id:'sd-local'|'sdwebui'|'comfyui'|'openai-images', name, needsBaseUrl, needsKey, defaultBaseUrl?, description}], defaults, defaultComfyWorkflow, secretKeys}` |
| `media/getConfig` | `[]` | `{config:{provider, baseUrl, model, defaults:{size,steps,cfgScale,seed,sampler}, comfyWorkflow, sd:{serverPath,modelPath,port}}, keys:{draw_api_key:{configured,masked?}}}`（无明文） |
| `media/saveConfig` | `['request']` | `request={patch?:{provider?,baseUrl?,model?,defaults?,comfyWorkflow?,sd?:{serverPath?,modelPath?,port?}}, keys?:{draw_api_key?:string\|null}}` → `{config, keys}`；写 `mychat_settings` 明文记录；`draw_api_key` 走 `ctx.credentials.set/unset` + `{kind:'secret',ref,present}` 记录 |
| `media/imageGenerate` | `['request']`（`signal` 末参） | `request={provider?, prompt(必填), negativePrompt?, size?, steps?, cfgScale?, seed?, sampler?, model?, baseUrl?, apiKey?, workflowJson?, jobId?(^[A-Za-z0-9_-]{1,64}$), pollIntervalMs?(50..10000), timeoutMs?(1000..900000)}` → `{provider, jobId, seed\|null, images:[{path, relPath, mime, bytes}], elapsedMs}`。`sd-local`：`host.call('sd.status')` 取 port → `POST http://127.0.0.1:<port>/sdapi/v1/txt2img`（未运行 → `media/runtime-not-running`）；`sdwebui`：`POST {base}/sdapi/v1/txt2img`；`comfyui`：`POST {base}/prompt` → 轮询 `GET {base}/history/{id}` → `GET {base}/view`（渲染 `{{prompt}}` 等占位符，默认 20 步/CFG 7/euler）；`openai-images`：`POST {openaiImagesUrl(base)}`（`url` 下载或 `b64_json`）。错误码：`media/invalid-argument`、`media/not-configured`、`media/runtime-not-running`、`media/generate-failed`、`media/output-dir-unavailable`、`media/invalid-image`、`media/write-failed` |
| `media/imageProbe` | `['request']`（`signal` 末参） | `request={provider?, baseUrl?, apiKey?}` → `{provider, online, models[], samplers[], port?}`（离线返回 `online:false` 不抛；配置缺失抛 `media/not-configured`） |
| `media/imageProgress` | `['request']`（`signal` 末参；**stream**，mux） | `request={jobId?}`；item=`{jobId, provider, phase:'start'|'submitting'|'queued'|'polling'|'progress'|'downloading'|'saving'|'done'|'error', ts, step?, totalSteps?, attempt?, images?, message?, percent?}`。带 `jobId`：ring 回放已记录事件（最近 32 个 job、每 job ≤64 条）+ 实时事件，收到该 job 的 `done`/`error` 后 `end`（迟到订阅者也能拿到终止事件）；不带 `jobId`：转发所有 job 直到取消 |
| `runtimes/ping` | `[]` | 同 `media/ping`（`namespace:'runtimes'`） |
| `runtimes/componentsStatus` | `[]` | `host.call('components.status',{})` → `[{id, installed, path, bytes, bundled}]` |
| `runtimes/componentsInstall` | `['request']` | `request={id, url, sha256}` → 更新后的组件状态数组（长超时 30min） |
| `runtimes/componentsStart` | `['request']` | `request={component:'llama'|'sdcpp', config}` → `{running, port, pid, error}`（其余 component → `runtimes/invalid-argument`） |
| `runtimes/componentsStop` | `['request']` | `request={component:'llama'|'sdcpp'|'whisper'}` → `null` |
| `runtimes/llamaStatus` | `[]` | `host.call('llama.status',{})` → `{running, port\|null, pid\|null, error\|null}` |
| `runtimes/sdStatus` | `[]` | `host.call('sd.status',{})` → 同上 |
| `runtimes/voiceTranscribe` | `['request']` | `request={audioPath}` → `string`（转 Rust whisper 命令；`media` 本身不做转写，FC-11） |
| `runtimes/ttsSpeak` | `['request']` | `request={text, rate?, volume?, voice?}` → `null`（Rust `host_tts_speak` / SAPI） |

- `runtimes/*` 是 `host.call` 白名单的薄代理：Rust 侧错误码原样透传（`host/failed`、`host/unavailable`、`host/forbidden`、`rpc/arguments-invalid`、`host/timeout`、`host/closed`）；参数校验失败为 `runtimes/invalid-argument`。管道不可用（`mychatHost` 缺失）→ `host/unavailable`。
- 测试：`sidecar/plugins/kernel-media/test/media.test.mjs`（12 条单测，纯函数入口 `lib/pure.js`）+ `kernel-tests/w5-web-translate-media.test.mjs`（真内核 + 本地回环桩 + 测试侧 Rust peer）。
### translate（owner W5-F）— `@mychat/kernel-translate`（W5-F 实现；`package.json` stub=false）
配置：`mychat_settings` 旧键 `translate_engine`（`google|deepl|libre|local|auxiliary`，缺省/非法 → `google`）、`libre_url`、`translate_proxy`（仅保存；**Node 宿主 0.6.0 不应用 HTTP 代理**，生效时结果带 `proxyIgnored:true`）、`translate_local_url`、`translate_local_model`、`translate_local_prompt`、`translate_local_temperature`（0..2，默认 0.3）、`translate_local_timeout`（0=默认 120s，或 5..600）；密钥 `deepl_key` → `MYCHAT_SETTING_DEEPL_KEY`、`translate_local_key` → `MYCHAT_SETTING_TRANSLATE_LOCAL_KEY`（均经 `ctx.credentials`）。`local` 引擎地址/模型缺省时：`mychat_models.routes['local-llama']`（只读快照：已开的 `storageDomain.get('mychat_models')` 或 `<STORAGE_ROOT>/mychat_models.json`），端口 `runtime.llamaPort`/`MYCHAT_LLAMA_PORT`（默认 8143）。`auxiliary` 引擎：`ctx.llm.prepareCall/stream` 单次调用，路由取 `mychat_models.auxiliary.translation`，缺省回落 `mychat_models.defaults` 主模型（都没有 → `translate/not-configured`）。分块：公网引擎 `CHUNK_MAX=4500` 字节，模型引擎 `LOCAL_CHUNK_MAX=8000` 字节（按 UTF-8 字节在字符边界硬切、段落聚合）；分块并发 ≤3（可 `override.concurrency` 1..6，保序）；公网引擎每块 429/5xx/网络错误指数退避重试 3 次（400ms×2）；分块结果以 `\n\n` 连接。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `translate/ping` | `[]` | `{pong, namespace:'translate', package, stub:true, implemented:true}` |
| `translate/listEngines` | `[]` | `{engines:[{id:'google'|'deepl'|'libre'|'local'|'auxiliary', name, needsKey, needsUrl, description}], defaults, secretKeys}` |
| `translate/getConfig` | `[]` | `{config:{engine, libreUrl, proxyUrl, localBaseUrl, localModel, localSystemPrompt, localTemperature, localTimeoutSecs}, keys:{deepl_key:{configured,masked?}, translate_local_key:{configured,masked?}}}` |
| `translate/saveConfig` | `['request']` | `request={patch?:{engine?,libreUrl?,proxyUrl?,localBaseUrl?,localModel?,localSystemPrompt?,localTemperature?,localTimeoutSecs?}, keys?:{deepl_key?:string\|null, translate_local_key?:string\|null}}` → `{config, keys}` |
| `translate/translate` | `['request']`（`signal` 末参） | `request={text, targetLang(^[A-Za-z0-9_-]{1,24}$), engine?, override?:{deeplKey?, libreUrl?, proxyUrl?, local?:{baseUrl?,apiKey?,model?,systemPrompt?,temperature?,timeoutSecs?}, concurrency?}}` → `{engine, targetLang, text, chunks, elapsedMs, proxyIgnored?, route?}`（`route` 仅 auxiliary）。错误码：`translate/invalid-argument`、`translate/not-configured`、`translate/llm-unavailable`、`translate/llm-failed`、`translate/local-probe-failed`、`translate/engine-error`（引擎/上游失败，message 为引擎错误文案，key 绝不入 message）、`translate/internal` |
| `translate/probeLocal` | `['request']`（`signal` 末参） | `request={baseUrl?, apiKey?}` → `{models: string[], url}`（`GET {openaiApiUrl(base)}/models`；缺省用已存 `translate_local_url`，再缺省走 `local-llama` 路由） |

- Google：`POST https://translate.googleapis.com/translate_a/single`（form `client=gtx&sl=auto&tl=<target>&dt=t&q=<chunk>`），解析 `[0][n][0]`；DeepL：`POST https://api[-free].deepl.com/v2/translate`（key 以 `:fx` 结尾走 free），`Authorization: DeepL-Auth-Key <key>`，body `{text:[chunk], target_lang}`；Libre：`POST {libre_url}/translate` `{q, source:'auto', target, format:'text'}` → `translatedText`；local：`POST {openaiApiUrl(localUrl)}/chat/completions` `{model, messages:[system,user], temperature, stream:false}` → `choices[0].message.content`。
- 测试：`sidecar/plugins/kernel-translate/test/translate.test.mjs`（11 条单测）+ `kernel-tests/w5-web-translate-media.test.mjs`。
### searchWeb（owner W5-F）— `@mychat/kernel-web`（W5-F 实现；`package.json` stub=false）
配置：`mychat_settings` 旧键 `search_provider`（17 家，缺省 `duckduckgo`）、`search_mode`（`inline|jump`）、`search_searxng_url`、`search_searxng_username`、`search_searxng_engines`、`search_engine`（跳转引擎 id，缺省 `bing`）、`search_custom_engines`(JSON)、`search_ai_summary`（`'1'/'0'`）、`search_max_results`（1..50，缺省 10）；密钥 15 家 `search_<id>_key` → vault ref `MYCHAT_SETTING_SEARCH_<ID>_KEY`、`search_searxng_password` → `MYCHAT_SETTING_SEARCH_SEARXNG_PASSWORD`（经 `ctx.credentials`）。**同时注册 DSH `ctx.web` 搜索 provider**：`id='mychat'`、`title='my-chat 搜索聚合'`、`available()=true`、`ready()=true`；`web/listProviders` 的 `search` 含 `{id:'mychat'}`；内核未捆绑其它搜索 provider 时 `ctx.web.search()` 唯一可用 → 被 `dsh-tool-web` 的 `web_search` 工具选中（走当前设置的 provider + vault 密钥）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `searchWeb/ping` | `[]` | `{pong, namespace:'searchWeb', package, stub:true, implemented:true, webProvider:'mychat'}` |
| `searchWeb/listProviders` | `[]` | `{providers:[{id, name, needsKey, keyOptional, needsHost, defaultHost?, keySetting, keyRef}×17（固定序：zhipu,yuanbao,stepfun,deepseek,bocha,tavily,exa,jina,firecrawl,parallel,querit,searchapi,serply,serpkite,desearch,searxng,duckduckgo）], engines:[{id,name,group:'general'|'site',template}×11], secretKeys:[{key,setting}], defaults}` |
| `searchWeb/getConfig` | `[]` | `{config:{provider, mode, searxngUrl, searxngUsername, searxngEngines, engine, customEngines, aiSummary, maxResults}, keys:{<providerId>:{configured,masked?} for 15 keyed providers, searxng_password:{configured,masked?}}}`（describe 掩码，永不含明文） |
| `searchWeb/saveConfig` | `['request']` | `request={patch?:{provider?,mode?,searxngUrl?,searxngUsername?,searxngEngines?,engine?,customEngines?,aiSummary?,maxResults?}, keys?:{<providerId>_key?:string\|null, searxng_password?:string\|null}}` → `{config, keys}`；写 `mychat_settings` 明文记录；密钥走 `ctx.credentials.set/unset` + `{kind:'secret',ref,present}` 记录（unset 删除记录） |
| `searchWeb/search` | `['request']`（`signal` 末参） | `request={query(trim 后 1..1000 字), provider?, maxResults?(1..50), override?:{apiKey?, apiHost?, engines?, basicAuthUsername?, basicAuthPassword?}}` → `{provider, query, results:[{title,url,snippet}], rawCount, truncated, tookMs}`。结果只保留 http/https；title 空白折叠；snippet 段落空白归一 + 超 800 字截断加 `…`；错误码：`searchWeb/invalid-argument`（未知 provider / 缺 key / 空 query / 缺 SearXNG 地址）、`searchWeb/request-failed`（传输/超时/重定向过多/响应 >10MB）、`searchWeb/upstream-error`（非 2xx / 业务错误 / DDG 202 或异常页）；错误文案中 API key 一律替换为 `***` |

- HTTP 行为：同源重定向最多 4 跳（跨源 3xx 原样作为非 2xx 返回，`x-api-key` 等自定义鉴权头不外带）；响应体硬上限 10MB（Content-Length 预检 + 流式累计）；UTF-8（去 BOM）失败回退 GB18030；DuckDuckGo 用桌面 Chrome UA（`Mozilla/5.0 … Chrome/131.0.0.0 Safari/537.36`），其它 provider 用 `my-chat-search/1.0`；超时 25s。
- 测试：`sidecar/plugins/kernel-web/test/web.test.mjs`（12 条单测）+ `kernel-tests/w5-web-translate-media.test.mjs`（真内核 + 回环 SearXNG/Tavily 桩 + `web/listProviders` 断言 `mychat` 已注册）。
### extTokens（owner W6-B）— `@mychat/kernel-ext-api`（W6-B 实现；`package.json` stub=false，`implemented:true`；契约全文 = `docs/ext-api.md` §1–§2/§5）
域 `mychat_ext`（single 新域 #30）：表 `config`（key `config`：`{key:'config', enabled:false, port:null, allowOrigins:[], rateLimitPerMin:60}`；`port` 只由服务器写入，补丁里的 `port` 被忽略；`allowOrigins` 条目 `http(s)://host[:port]` 小写化去重 ≤16 条；`rateLimitPerMin` 1..6000；配置补丁未知字段 → 拒绝）、表 `tokens`（key `k(id)`：`{id, label, scopes, hash:'<sha256(mcx_…) hex>', prefix(随机段前 6 位), createdAt, lastUsedAt, requestCount, revokedAt}`；**只存 sha256，无明文**；吊销 = 记 `revokedAt` 墓碑并从鉴权索引移除，`listTokens` 仍可见 `revoked:true`；最多 64 个有效 token，超限 → `token_limit`（RPC `extTokens/token-limit`，HTTP 409））。HTTP 服务 `/ext/v1`（`node:http`）**默认关闭**；开启后仅监听 `127.0.0.1:<OS 分配端口>` 并把端口写回 `mychat_ext.config.port`；Bearer `mcx_…`；27 operations + `openapi.json` + SSE（`/ext/v1/runs/{id}/events`）+ `/ext/v1/events`（WS 或 SSE）；错 token 401 / 吊销即 401 / 外 Origin 403 / 权限不足 403；请求体 ≤10MB；限流按 token 每分钟。`ctx.provide('extApi', {version, publishEvent, getState})` 供兄弟插件发布应用事件。backend 全部经 `ctx.get(name)` 容错接 `sessionController/chat/llm/agentDefaultModel/notes/todo/workflows/diagnostics`（`docs/ext-api.md` §5；notes/todo 方法名候选表已在 W6 收尾核对，全部命中，见 `W6-close` 报告 §4）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `extTokens/ping` | `[]` | `{pong:true, namespace:'extTokens', package:'@mychat/kernel-ext-api', stub:false, implemented:true}` |
| `extTokens/getState` | `[]` | `{enabled, listening, port:number\|null, baseUrl:'http://127.0.0.1:<port>'\|null, allowOrigins[], rateLimitPerMin, tokenCount(有效), totalTokens, uptimeMs, version:'0.6.0', dshVersion, service}` |
| `extTokens/setConfig` | `['patch']` | `patch={enabled?, allowOrigins?, rateLimitPerMin?}` → 校验、持久化并启停监听 → 同 `getState`；错误 `extTokens/invalid-argument` |
| `extTokens/createToken` | `['request']` | `request={label?, scopes}` → `{token:'mcx_…'(仅此一次返回), record:PublicTokenRecord}`；错误 `extTokens/invalid-argument` / `extTokens/token-limit` |
| `extTokens/listTokens` | `[]` | `{tokens:[{id,label,scopes,prefix,createdAt,lastUsedAt,requestCount,revoked,revokedAt}], total}`（按 createdAt 降序；无 hash/明文） |
| `extTokens/revokeToken` | `['id']` | `{revoked:true, id, alreadyRevoked?}`；缺 → `extTokens/token-not-found` |

- 错误码映射：核心 `CodedError.code` 的 `_` → `-`，前缀 `extTokens/`（`invalid_argument→extTokens/invalid-argument`、`token_not_found→extTokens/token-not-found`、`internal_error→extTokens/internal-error`）；未初始化 → `extTokens/not-initialized`。
- HTTP 侧错误码（非 RPC）：`unauthorized`(401) `forbidden_remote`(403) `forbidden_origin`(403) `insufficient_scope`(403) `rate_limited`(429) `payload_too_large`(413) `invalid_json`(400) `invalid_argument`(400) `not_found`(404) `method_not_allowed`(405) `upgrade_required`(426) `conversation_not_found`(404) `run_not_found`(404) `note_not_found`(404) `task_not_found`(404) `workflow_not_found`(404) `token_not_found`(404) `token_limit`(409) `not_available`(501) `upstream_error`(502) `internal_error`(500)。
- 测试：`sidecar/plugins/kernel-ext-api/test/ext-api.test.mjs`（21）+ `kernel-tests/w6-ext-api.test.mjs`（5：默认不监听；开启→127.0.0.1:<port>；health 200/错 token 401/吊销 401/Origin 403/权限 403；openapi 27 operations 可解析；token 只存 sha256+前缀、明文只返一次；chat 全链桩模型 `Hello from the stub` + SSE delta…done 重放；Python SDK 冒烟 chat；关闭后端口不再监听；token/密钥不落 stdout/stderr/`.credentials.yaml`）。SDK：`sdk/ts/mychat-sdk.ts`、`sdk/python/mychat_sdk.py`。
### diagnostics（owner W6-B）— `@mychat/kernel-diagnostics`（W6-B 实现；`package.json` stub=false，`implemented:true`；契约全文 = `docs/ext-api.md` §4）
资源：`mychat_meta`（global `diagnostics` 槽：`{schemaVersion:1, panelErrors:[…≤100], updatedAt}`；`.passthrough()`，迁移写入的 `createdAt/source/migrationRunId/counts/retiredModules` 原样保留）+ `<MYCHAT_DATA_ROOT>/reports`（`v6\reports`）+ `<MYCHAT_DATA_ROOT>/logs`（`v6\logs`）。`MYCHAT_DATA_ROOT` 缺失时回退 `dirname(DSH_HOME)`；两者皆无 → 报告/日志操作 `diagnostics/paths-unavailable`（状态与面板错误仍可用）。诊断报告文件名 `diag-<YYYYMMDDTHHMMSSZ>-<6hex>.<json|md>`；JSON 结构 `{schemaVersion:1, kind, title, createdAt, app:{version, dshVersion, node, platform, arch}, body}`；Markdown 为 frontmatter + 正文。只暴露受控文件名（禁止 `..`、路径分隔符、控制字符）；绝不记录/返回凭据。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `diagnostics/ping` | `[]` | `{pong:true, namespace:'diagnostics', package:'@mychat/kernel-diagnostics', stub:false, implemented:true}` |
| `diagnostics/pingStream` | `['count']`（stream，`mode:'stream'`） | 产出 `count`（钳 0..16，默认 3）个 `{seq, namespace, package, stub:false, implemented:true}`（W3-A 线协议契约保持） |
| `diagnostics/kernelStatus` | `[]` | `{status:'ok', package, version:'0.6.0', dshVersion, node, platform, arch, pid, startedAt, uptimeMs, generation, memory:{rss,heapUsed,heapTotal,external}, storage:{dataRootAvailable, reportsDir:'ready'\|'unavailable', logsDir, reportCount, logFileCount}, panelErrorCount, services:{<内核服务名>:boolean}}`；ext-api `GET /ext/v1/admin/status` 的 `backend` 字段亦取此 |
| `diagnostics/listReports` | `[]` | `{dir, reports:[{name, kind:'diagnostics'\|'migration'\|'crash'\|'other', bytes, mtimeMs}], total}`（只列 `*.json/.md/.txt/.log/.ndjson` 且文件名白名单；mtime 降序；目录按需创建） |
| `diagnostics/getReport` | `['name']` | `{name, kind, bytes, mtimeMs, format:'json'\|'text', content?（JSON 解析成功且未截断）, text?, truncated}`；读取上限 2MB（超出取尾部并 `truncated:true`）；非法名 `diagnostics/invalid-argument`；缺 `diagnostics/report-not-found` |
| `diagnostics/saveReport` | `['request']` | `request={title?≤200, kind?^[a-z0-9][a-z0-9._-]{0,39}$, format?:'json'\|'markdown'(默认 json), body?≤1MB JSON}` → `{name, kind, format, bytes, createdAt}`；原子写（tmp→rename，无残留） |
| `diagnostics/deleteReport` | `['name']` | `{name, deleted:true}`；仅 `diag-*.json\|md` 可删；迁移/其它报告 → `diagnostics/report-not-deletable`；缺 → `diagnostics/report-not-found` |
| `diagnostics/listLogFiles` | `[]` | `{dir, files:[{name, bytes, mtimeMs}], total}`（仅 `*.log/*.txt`；mtime 降序） |
| `diagnostics/tailLogs` | `['request']` | `request={name?, lines?(1..2000 默认 200)}` → `{dir, name:string\|null, bytes, lines:[…], truncated, totalFiles}`；缺省取最新日志；自尾部最多读 1MB；非法名/行数 `diagnostics/invalid-argument`；缺 `diagnostics/log-not-found` |
| `diagnostics/reportPanelError` | `['request']` | `request={panelId ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$, message(1..2000 非空白), stack?≤8000, context?≤2KB JSON, source?≤40(默认 'manual'), appVersion?≤40}` → `{id:'pe_<16hex>', receivedAt, total}`；环形上限 100（丢最旧）；持久化到 `mychat_meta.global.diagnostics.panelErrors` |
| `diagnostics/listPanelErrors` | `['request']` | `request={limit?(1..200 默认 50), panelId?, since?(ISO 或 epoch ms)}` → `{errors:[…最新在前], total(过滤后), stored(总数)}` |
| `diagnostics/clearPanelErrors` | `['request']` | `request={panelId?}` → `{cleared, remaining}` |

- 错误码：`diagnostics/invalid-argument`、`diagnostics/paths-unavailable`、`diagnostics/report-not-found`、`diagnostics/report-not-deletable`、`diagnostics/log-not-found`、`diagnostics/too-large`、`diagnostics/internal`、`diagnostics/not-initialized`。
- 测试：`sidecar/plugins/kernel-diagnostics/test/diagnostics.test.mjs`（13）+ `kernel-tests/w6-ext-api.test.mjs`（报告读写删 / 日志尾 / panel-error 持久）。
### notes（owner W6-D）— `@mychat/kernel-notes`（W6-D 实现；`package.json` stub=false；报告 = `W6-D-notes-todo-rss.md` §2.1）
域 `mychat_notes`（per-record 新域 #18）：表 `notes`（key `k(id)`，软删 `deletedAt`；`delete(id, true)` 永久删并清修订）、`folders`（key `k(id)`，防环）、`revisions`（key `k(id)`，每笔记保留最近 20 版）+ global（`dailyTemplate`（默认 `# {{date}}\n\n`）、`autoSaveMs`、`welcomeSeeded`）；首启预置 1 条欢迎笔记 `note-welcome`。全文搜索 = 进程内倒排索引（ASCII 词 + CJK 二元组 strong；CJK 单字 weak 仅当查询无 strong 时回退；标题×3、标签×2、正文×1；BM25 风格 idf·(1+ln tf)；增量维护；排除回收站；返回 `tookMs`；5000 条热身查询实测 ≤100ms）。双链 `[[Title]]/[[Title|alias]]/[[Title#heading]]/[[id]]` 解析缓存到 `note.links`。修订：`update` 内容或标题变更时写 `NoteRevision`（`reason: edit|ai|import|restore`）；`restore` 恢复并追加 `restore` 修订。导入导出（YAML-ish front matter，文件夹路径 slug）。`aiAction`：`continue|rewrite|summarize|translate|extractTodos|qa` 走辅助模型（目标解析 `config.aiTarget` → `auxiliary.notes` → `auto-review` → `translation` → `defaults.primary` → routes 首个模型）；`continue/rewrite/summarize/translate` 默认 `apply:true` 写回并产生 `ai` 修订；`extractTodos` 返回 `todos:[{title,dueAt}]` 不直接写 todo 域；无模型 → `notes/llm-unavailable`，模型失败 → `notes/llm-failed`。事件：`note.saved`（create/update/import/restore/ai/append/daily，payload `{noteId,title,folderId,reason}`；经 `mychat/app-event` + 点号通道）。AI 动作走辅助会话/辅助槽（W6-D 设计口径）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `notes/ping` | `[]` | `{pong:true, namespace:'notes', package:'@mychat/kernel-notes', stub:false, implemented:true, tools:[5]}` |
| `notes/list` | `['options']` | `options?={folderId?, tag?, includeDeleted?}` → `{notes:[summary], total}`（summary 无正文，含 `excerpt`/`size`；pinned 优先再 updatedAt 降序） |
| `notes/get` | `['id']` | `{note, links, backlinks}` |
| `notes/create` | `['input']` | `input={title?, contentMd?\|content?, folderId?\|folder?(名，不存在则建), tags?, pinned?, favorite?, id?}` → `{note}`（缺标题取首标题否则「未命名笔记」） |
| `notes/update` | `['id','patch']` | `patch={title?, contentMd?, folderId?, tags?, pinned?, favorite?, reason?}` → `{note, revisionId\|null}` |
| `notes/delete` | `['id','permanent']` | `permanent?`（默认软删）→ `{deleted, permanent, alreadyDeleted?}` |
| `notes/append` | `['noteId','text','options']` | `options?={create?:false, title?, folderId?\|folder?}` → `{note, created, appended, revisionId?}`（先按 id 再按标题匹配；缺省 create-if-missing） |
| `notes/search` | `['query','options']` | `options?={folderId?, tag?, limit?=20(≤100), includeDeleted?}` → `{query, results:[{id,title,folderId,tags,pinned,updatedAt,score,snippet}], total, tookMs}` |
| `notes/backlinks` | `['id']` | `{id, title, links, backlinks}` |
| `notes/export`（impl `exportMarkdown`） | `['options']` | `options?={ids?, folderId?}` → `{files:[{path,content}], count}` |
| `notes/import`（impl `importMarkdown`） | `['input']` | `input={files:[{path?, name?, content}], folderId?, mode?:'duplicate'}` → `{imported, updated, skipped, foldersCreated, notes}` |
| `notes/revisions` | `['noteId','options']` | `options?={limit?}` → `{noteId, revisions:[{id,noteId,title,createdAt,reason,size}], total}` |
| `notes/restore` | `['noteId','revisionId']` | `{note, revisionId(新), restoredFrom}` |
| `notes/aiAction` | `['request']` | `request={action, noteId?, contentMd?, instruction?, question?, targetLang?, apply?}` → `{action, text, applied, route, note?, revisionId?, todos?}` |
| `notes/listFolders` | `[]` | `{folders:[{id,name,parentId,order,createdAt,updatedAt}]}` |
| `notes/createFolder` | `['input']` | `input={name, parentId?, order?, id?}` → `{folder}` |
| `notes/updateFolder` | `['id','patch']` | `patch={name?, parentId?, order?}` → `{folder}` |
| `notes/deleteFolder` | `['id','options']` | `options?={strategy?:'move'\|'delete'}` → `{deleted, deletedFolders, movedNotes, deletedNotes}` |
| `notes/dailyNote` | `['date']` | `date?` `'YYYY-MM-DD'` → `{note, created}`（id `daily-YYYY-MM-DD`，自动建顶层 `daily` 文件夹） |
| `notes/getSettings` | `[]` | `{dailyTemplate, autoSaveMs, welcomeSeeded}` |
| `notes/setGlobal` | `['patch']` | `patch={dailyTemplate?, autoSaveMs?}` → 同 `getSettings` |
| `notes/stats` | `[]` | `{notes, deleted, folders, revisions, bytes, tags:[{tag,count}], indexed, indexSize}` |

- 进程内别名（不占 wire，供 kernel-workflows / kernel-scripts / kernel-ext-api 调）：`createNote(input)`、`appendNote(noteId, text, options)`、`getNote(id)`（委托 `get`）。
- 错误码：`notes/invalid-argument|not-found|folder-not-found|revision-not-found|already-exists|llm-unavailable|llm-failed|internal`。
- 工具（5）：`note_search{query, folderId?, tag?, limit?}`、`note_read{id}`、`note_list{folderId?, tag?, limit?}`、`note_write{title, contentMd, id?, folderId?, tags?}`、`note_append{id, text}`。
- 测试：`sidecar/plugins/kernel-notes/test/notes.test.mjs`（17）+ `kernel-tests/w6-notes-todo-rss.test.mjs`（5000 条预热搜索 <100ms、CRUD/修订/双链/导出导入/文件夹/每日笔记、重启读回）。
### todo（owner W6-D）— `@mychat/kernel-todo`（W6-D 实现；`package.json` stub=false；报告 = `W6-D-notes-todo-rss.md` §2.2）
域 `mychat_tasks`（per-record 新域 #19）：表 `tasks`（key `k(id)`）、`projects`（key `k(id)`）、`reminders`（key `k(id)`，回执环形 500）+ global。`Task{id,title,notesMd,checklist[{id,text,done}],dueAt(ISO UTC)|null,tz,remindBeforeMin|null,rrule|null,priority 0..3,status inbox|todo|doing|done|cancelled,tags,projectId|null,links?,ai?,createdAt,updatedAt,completedAt|null,order}`。RRULE 引擎（零依赖）：`FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`、`INTERVAL`、`COUNT`、`UNTIL`、`BYDAY`、`BYMONTHDAY`（含 -1 月末）、`BYMONTH`、`WKST`、`DTSTART`；UTC 挂钟时间保留锚点时分秒。`complete`：置 done；重复 complete 幂等（`alreadyDone:true, nextTask:null`）；有 `rrule` 时以原 dueAt 为锚、`after=max(dueAt, now)` 求下一期生成新任务（新 id、`status:'todo'`、checklist 重置、`rruleCountOffset` 已完次数→COUNT 跨期严格不超）→ `nextTask`（耗尽/过期则 null）。提醒：`sweepReminders(now?)` 扫未完成且有 dueAt 的任务 → `lead`（`now ≥ dueAt−remindBeforeMin` 且未到 due）/ `due`（`now ≥ dueAt`）回执；同 `(taskId,dueAt,kind)` 只发一次；启动 `bootSweep` + 每 30s 轮询（unref）。AI 自动化经真实 DSH `ctx.get('schedule')`：任务带 `ai:{instruction, delivery:'session'|'new_once'|'new', sessionId?, scheduleId?, lastRunAt?, lastRunConversationId?, lastError?, runs?[20]}` 且有 `dueAt` 时，在 create/update/complete(next)/reopen/reschedule/armAi 后 `syncAiSchedule`（`schedule.create({timing:{kind:'at',at:dueAt}, target, title, prompt})` / 变更则 `schedule.edit(delete)` 重建；失败只写 `ai.lastError` 不抛）；`runAiNow` → `schedule.run({id})`（已消失则 `after:1s` 新建再 run）；`aiRuns` 读回 `schedule.history`。事件：`task.created`（递归生成的 next 带 `source:'recurrence', parentTaskId`）、`task.completed`（`{taskId,title,completedAt,nextTaskId,recurring,projectId}`）经 `mychat/app-event` + 点号通道。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `todo/ping` | `[]` | `{pong:true, namespace:'todo', package:'@mychat/kernel-todo', stub:false, implemented:true, tools:[4]}` |
| `todo/list` | `['options']` | `options?={status?:string\|string[], projectId?, tag?, hideDone?, from?, to?}` → `{tasks, total}`（dueAt 升序（无期限末尾）→ priority 降 → order → id） |
| `todo/get` | `['id']` | `{task}` |
| `todo/create` | `['input']` | `input={title(必填), notesMd?, checklist?, dueAt?, tz?, remindBeforeMin?, rrule?, priority?, status?, tags?, projectId?, links?, ai?, id?}` → `{task}` |
| `todo/update` | `['id','patch']` | 同上字段（`ai:null` 清空；改 rrule/dueAt 重置 recurrence anchor）→ `{task}` |
| `todo/complete` | `['id','options']` | `options?={now?}` → `{task, nextTask\|null, alreadyDone?}` |
| `todo/reopen` | `['id']` | `{task, unchanged?}` |
| `todo/delete` | `['id']` | `{deleted}`（同时删其 DSH schedule 与提醒回执） |
| `todo/move` | `['id','options']` | `options={projectId?, status?}` → `{task}` |
| `todo/reschedule` | `['id','dueAt','options']` | `options?={remindBeforeMin?, rrule?}` → `{task}` |
| `todo/setAi` | `['id','ai']` | `ai`（null 清空）→ `{task}` |
| `todo/armAi` | `['id','options']` | `options?={at?}` → `{task, ok, scheduleId, error}` |
| `todo/runAiNow` | `['id','options']` | `options?={now?}` → `{ok, task, run:{at,scheduleId,ok,conversationId,code}, scheduleId, error?}` |
| `todo/aiRuns` | `['id','options']` | `options?={limit?}` → `{task, available, scheduleId, runs, schedule:{id,title,kind,status,scheduledAt,target,lastDelivery}\|null, deliveries, nextAt}` |
| `todo/listProjects` | `[]` | `{projects}` |
| `todo/createProject` | `['input']` | `input={name, color?, order?, id?}` → `{project}` |
| `todo/updateProject` | `['id','patch']` | `patch={name?, color?, order?}` → `{project}` |
| `todo/deleteProject` | `['id','options']` | `options?={deleteTasks?}` → `{deleted, movedTasks, deletedTasks}` |
| `todo/reminders` | `['options']` | `options?={taskId?, limit?}` → `{receipts, total, lastSweepAt, missed}` |
| `todo/sweepReminders` | `['now']` | `now?` → `{now, firedCount, fired:[{id,taskId,title,kind,dueAt,firedAt}]}` |
| `todo/stats` | `[]` | `{total, counts, overdue, withReminders, projects, receipts, tags}` |

- 进程内别名（不占 wire）：`addTask(input)`、`createTask(input)`、`completeTask(id, options)`、`getTask(id)`。
- 错误码：`todo/invalid-argument|not-found|project-not-found|already-exists|no-ai-instruction|internal`。
- 工具（4）：`todo_add{title, notesMd?, dueAt?, priority?, tags?, projectId?, rrule?, remindBeforeMin?}`、`todo_list{scope? (inbox\|today\|upcoming\|overdue\|done\|all), projectId?, tag?, limit?}`、`todo_update{id, title?, notesMd?, dueAt?(""清空), status?, priority?, tags?, projectId?, rrule?, remindBeforeMin?}`、`todo_complete{id, reopen?}`。
- 测试：`sidecar/plugins/kernel-todo/test/todo.test.mjs`（15）+ `kernel-tests/w6-notes-todo-rss.test.mjs`（CRUD/RRULE/提醒回执/projects；`armAi` 进真 DSH schedule 并读回；重启读回）。
### rss（owner W6-D）— `@mychat/kernel-rss`（W6-D 实现；`package.json` stub=false；报告 = `W6-D-notes-todo-rss.md` §2.3）
域 `mychat_rss`（per-record 新域 #20）：表 `feeds`（key `k(id)`）、`items`（key `k(id)`；id = `item-<sha256(feedId|guid)[:24]>`）、`digests`（key `k(id)`，保留最近 100）+ global（retention、lastRefreshAt 等）。抓取 `httpGet`：仅 http/https，超时 12s、feed ≤5MiB / 文章 ≤4MiB，`If-None-Match`/`If-Modified-Since`（304 → `notModified`），重定向跟随，charset 解码；网络/HTTP/解析失败只写 `feed.lastError`（≤300）+`lastAttemptAt`/`lastStatus` 不抛。解析（fast-xml-parser + `XMLValidator` 严格良构、拒 DTD 自定义实体）：RSS 2.0 / Atom 1.0 / RSS 1.0(RDF)；publishedAt 归一化 UTC ISO；guid 去重 + `feed.seenGuids`（环形 1500）。HTML 净化（linkedom 白名单重建）：丢弃 `script/style/iframe/object/embed/form/input/button/svg/math/template/…`（连内容）；属性白名单；`on*/style/class/id` 全剥；URL 仅 `http/https`（`a` 加 `mailto:`；`img` 加 base64 png/jpeg/gif/webp `data:`，拒 svg data）；入库前全部净化。`getItem({extract:true})`：抓取条目 URL → linkedom + `@mozilla/readability` → 净化后写回。滚动保留：每源按 publishedAt 保留最近 `maxItemsPerFeed`（默认 500）且按 fetchedAt 计龄清理入库超过 `maxAgeDays`（默认 90）的条目（W9-fix：新抓取到的旧日期条目不在抓取当次被清理）；`starred`/`readLater` 豁免。`digest`：确定性 Markdown；`ai !== false` 且解析到辅助模型时用模型生成（`aiUsed:true`），无模型/失败回退确定性（`aiUsed:false, aiError`）。OPML 导入导出。定时刷新：`startRefreshTimer()` 每 60s 调 `refreshDue()`（仅 enabled 且距上次尝试 ≥ `fetchIntervalMin` 5..1440 默认 30；unref）。事件：`rss.items.fetched`（仅新增 >0，`{feedId,feedIds,feedTitle,count,items:[…≤50]}`）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `rss/ping` | `[]` | `{pong:true, namespace:'rss', package:'@mychat/kernel-rss', stub:false, implemented:true, tools:[3]}` |
| `rss/listFeeds` | `[]` | `{feeds:[feed+unreadCount+itemCount], total}` |
| `rss/getFeed` | `['id']` | `{feed}` |
| `rss/addFeed` | `['input','options']` | `input={url, title?, siteUrl?, iconUrl?, description?, fetchIntervalMin?, enabled?, id?}`，`options?={fetch?:false, allowDuplicate?, timeoutMs?, maxBytes?}` → `{feed, created, fetched:{…}\|null, existed?}`（同 URL 已存在 → `created:false, existed:true` 不重抓） |
| `rss/updateFeed` | `['id','patch']` | `patch={title?, siteUrl?, iconUrl?, fetchIntervalMin?, enabled?}`（不接受改 url）→ `{feed}` |
| `rss/removeFeed` | `['id','options']` | `options?={keepItems?}` → `{deleted, removedItems}` |
| `rss/refresh` | `['feedIds','options']` | `feedIds?`（数组/字符串；缺省=全部 enabled），`options?` → `{fetchedAt, refreshed, added, okCount, failCount, results:[…]}` |
| `rss/refreshFeed` | `['id','options']` | → `{feedId, ok, added, total, notModified, error?, code?, status?, pruned?, feedTitle?, feed}` |
| `rss/refreshDue` | `[]` | `{refreshed, added}` |
| `rss/listItems` | `['options']` | `options?={feedId?, filter?:'all'\|'unread'\|'starred'\|'readLater'\|'label', label?, query?, limit?=50(≤200), offset?, sort?:'newest'\|'oldest'}` → `{items:[summary+feedTitle+hasContent+readabilityAt], total, unread, limit, offset, hasMore, filter}` |
| `rss/getItem` | `['id','options']` | `options?={extract?, force?, timeoutMs?, fetchImpl?}` → `{item(含 contentHtml/contentText/summaryHtml), feed:{id,title,siteUrl,iconUrl}\|null, extracted, extractError?}` |
| `rss/markRead` | `['ids','read']` | `ids` 数组或单 id，`read?`=true → `{updated, read}` |
| `rss/markAllRead` | `['feedId']` | `feedId?` → `{updated}` |
| `rss/toggleStar` | `['id']` | `{id, starred}` |
| `rss/toggleReadLater` | `['id']` | `{id, readLater}` |
| `rss/setLabels` | `['id','labels']` | `{id, labels}` |
| `rss/search` | `['query','options']` | `options?={limit?=20(≤100), feedId?}` → `{query, results:[{id,feedId,feedTitle,title,url,author,publishedAt,read,starred,labels,score,snippet}], total}`（仅缓存条目，不联网） |
| `rss/digest` | `['options']` | `options?={feedIds?, sinceHours?=24, limit?=30, ai?=true, instruction?, title?, sessionId?}` → `{digest:{id,createdAt,title,itemIds,feedIds,markdown,sessionId,aiUsed}, markdown, aiUsed, aiError?}` |
| `rss/digestList` | `['options']` | `options?={limit?=20}` → `{digests:[{id,createdAt,title,itemCount,feedIds,aiUsed,sessionId,preview}], total}` |
| `rss/getDigest` | `['id']` | `{digest}` |
| `rss/deleteDigest` | `['id']` | `{deleted}` |
| `rss/importOpml` | `['xml','options']` | `options?={fetch?:boolean}` → `{parsed, added, skipped, invalid:0, feeds, results?}` |
| `rss/exportOpml` | `[]` | `{xml, count}` |
| `rss/stats` | `[]` | `{feeds, enabledFeeds, items, unread, starred, readLater, digests, labels, lastRefreshAt, retention}` |
| `rss/setRetention` | `['options']` | `options={maxItemsPerFeed?, maxAgeDays?}` → `{maxItemsPerFeed, maxAgeDays}` |

- 错误码：`rss/invalid-argument|invalid-url|not-found|already-exists|parse-failed|fetch-failed|too-large|internal`（抓取路径内失败只记 `lastError` 不抛）。
- 工具（3）：`rss_list_feeds{}`（无网络）、`rss_search{query, feedId?, limit?}`（仅缓存）、`rss_read_item{id}`（仅缓存正文 ≤8000 字符，无网络）。
- 测试：`sidecar/plugins/kernel-rss/test/rss.test.mjs`（15）+ `kernel-tests/w6-notes-todo-rss.test.mjs`（回环桩 addFeed/refresh、恶意 HTML 净化、已读/收藏/稍后读/标签、Readability、OPML、digest；重启后状态保留且 ETag 304）。
### music（owner W6-E）— `@mychat/kernel-music`（W6-E 实现；`package.json` stub=false；报告 = `W6-E-music-video-gallery.md` §3/§4）
域 `mychat_music`（per-record 新域 #21）：表 `tracks`、`playlists`、`shows`、`episodes`（key `k(id)`）+ global（`playerState`、`libraryRoots`）；文件在 `<FILES_ROOT>/media/...`（封面缓存、播客下载 `v6\files\media\podcasts`、歌词；`relPath` 均为 `<FILES_ROOT>` 相对 posix，供 `mcmedia://`）。扫描：`music-metadata` 解析，增量（同 size+mtimeMs 跳过；消失 → `missing:true` 保留；损坏/零字节跳过并记 errors；并发默认 4 范围 1–8；扫描中再调 → `music/scan-busy`）。播客：RSS 2.0 主 + Atom 最小；已订阅再 subscribe 不发请求直接返回既有 show；下载写 `media/podcasts`。`playerState` 增 `paused` 字段（W6-E 裁决⑤）；`updateEpisodeProgress` ≥90% 时长 → played；刷新保留 `playedMs/downloadedPath`。`ping().tools=[music_search, music_play, music_control]`。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `music/ping` | `[]` | `{pong, namespace:'music', package:'@mychat/kernel-music', stub:false, implemented:true, tools:[music_search, music_play, music_control]}` |
| `music/listLibraryRoots` | `[]` | `string[]`（已登记的库根目录） |
| `music/scanFolder` | `['folder','options']` | `options?={force?, concurrency?}` → `{folder, total, added, updated, unchanged, missing, skipped, errors[], durationMs, scannedAt}` |
| `music/scanStatus` | `[]` | `{running, folder, phase, processed, total, startedAt?, lastResult?, lastError?}` |
| `music/removeFolder` | `['folder','options']` | `options?={keepTracks?}` → `{folder, removedRoot, removedTracks}` |
| `music/listTracks` | `['options']` | `options?={query?, album?, artist?, playlistId?, includeMissing?, sort?('default'\|'title'\|'artist'\|'album'\|'addedAt'\|'duration')}` → `Track[]` |
| `music/getTrack` | `['id']` | `Track \| null` |
| `music/listAlbums` | `[]` | `[{name, artist, year, trackCount, durationMs, coverPath}]` |
| `music/listArtists` | `[]` | `[{name, albumCount, trackCount, durationMs}]` |
| `music/getAlbum` | `['album','options']` | `options?={artist?}` → `{name, artist, tracks, durationMs}` |
| `music/getLyrics` | `['trackId']` | `{trackId, lyricsPath, text, source:'lrc'\|'embedded'\|null}` |
| `music/listPlaylists` | `[]` | `Playlist[]` |
| `music/getPlaylist` | `['id']` | `Playlist \| null` |
| `music/createPlaylist` | `['name','options']` | `options?={trackIds?}` → `Playlist` |
| `music/updatePlaylist` | `['id','patch']` | `patch={name?, trackIds?}` → `Playlist` |
| `music/deletePlaylist` | `['id']` | `{id, deleted}` |
| `music/addPlaylistTracks` | `['id','trackIds']` | `Playlist` |
| `music/removePlaylistTracks` | `['id','trackIds']` | `Playlist` |
| `music/subscribePodcast` | `['feedUrl']` | `{show, created, episodesAdded}` |
| `music/refreshPodcast` | `['showId']` | `{show, added, updated, total}` |
| `music/listShows` | `[]` | `Show[]` |
| `music/listEpisodes` | `['showId']` | `showId?` → `Episode[]` |
| `music/getEpisode` | `['id']` | `Episode` |
| `music/downloadEpisode` | `['episodeId','options']` | `options?={force?}` → `Episode` |
| `music/updateEpisodeProgress` | `['episodeId','positionMs']` | `Episode`（≥90% 时长 → played） |
| `music/markEpisodePlayed` | `['episodeId','played']` | `Episode` |
| `music/unsubscribePodcast` | `['showId','options']` | `options?={deleteDownloads?}` → `{showId, removed, removedEpisodes, removedFiles}` |
| `music/getPlayerState` | `[]` | `PlayerState{current, positionMs, queue, queueIndex, mode:'order'\|'shuffle'\|'repeat-all'\|'repeat-one', volume, paused, updatedAt}` |
| `music/setPlayerState` | `['state']` | 局部 patch `{current\|positionMs\|queue\|queueIndex\|mode\|volume\|paused}` → `PlayerState` |

- 错误码：`music/invalid-argument|folder-not-found|scan-busy|track-not-found|playlist-not-found|album-not-found|show-not-found|episode-not-found|feed-fetch-failed|feed-parse-failed|download-failed|files-root-unavailable|not-ready|internal`。
- 工具（3）：`music_search{query, limit?}`、`music_play{query}`（整张专辑/整档节目入队并置 `playerState.current`）、`music_control{action:'play'|'pause'|'toggle'|'stop'|'next'|'prev'|'seek'|'volume'|'mode', value?}`。
- 测试：`sidecar/plugins/kernel-music/test/music.test.mjs`（14）+ `kernel-tests/w6-music-video-gallery.test.mjs`（合成 WAV `scanFolder`；tracks/albums/artists/lyrics/playlists/playerState 往返；重启读回）。
### video（owner W6-E）— `@mychat/kernel-video`（W6-E 实现；`package.json` stub=false；报告 = `W6-E-music-video-gallery.md` §3/§4）
域 `mychat_video`（per-record 新域 #22）：表 `items`、`playlists`（key `k(id)`）+ global（`libraryRoots`）；缩略图 `media/video/thumbs/<id>.<ext>`、字幕登记、续看进度。ffprobe 为可选组件（`MYCHAT_FFPROBE` → `MYCHAT_COMPONENTS_DIR`/`%APPDATA%\com.my-chat\components` 下 `ffmpeg/ffprobe(.exe)`，R3 组件目录；缺失时**降级**仅登记不抛，`probed:false, available:false`；`execFile` 15s 超时）。缩略图无 sharp：由前端截帧调 `saveThumb` 生成（W9-F 负责）；字幕 `.srt`→WebVTT、`.vtt` 原样、`.ass/.ssa`→纯文本；同名 `<base>.<ext>` 与 `<base>.<lang>.<ext>`。`updateProgress`：≥90% 时长 → `watched:true`；从 0 或回 seeking → `playCount+1`；位置钳到时长；`markWatched(false)` 清位置。`ping().tools=[video_search, video_play]`。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `video/ping` | `[]` | `{pong, namespace:'video', package:'@mychat/kernel-video', stub:false, implemented:true, tools:[video_search, video_play]}` |
| `video/listLibraryRoots` | `[]` | `string[]`（已登记的库根目录） |
| `video/scan` | `['folder','options']` | `options?={force?, probe?, ffprobePath?}` → `{folder, total, added, updated, unchanged, missing, skipped, probed, degraded, errors[], durationMs, scannedAt}` |
| `video/add` | `['filePath','options']` | `options?={probe?}` → `{path, added, updated, item}`（目录→委托 scan；非视频→`video/unsupported-file`；不存在→`video/path-not-found`） |
| `video/remove` | `['id']` | `{id, removed, removedFromPlaylists}` |
| `video/removeFolder` | `['folder','options']` | `options?={keepTracks?}` → `{folder, removedRoot, removedItems}` |
| `video/get` | `['id']` | `VideoItem \| null` |
| `video/list` | `['options']` | `options?={filter?:'all'\|'recent'\|'continue'\|'watched'\|'unwatched', query?, playlistId?, tag?, sort?:'title'\|'addedAt'\|'lastPlayedAt'\|'duration'\|'size', order?('asc'\|'desc'), includeMissing?}` → `VideoItem[]`（默认 `sort=title` 升序；`recent`/`continue` 默认降序） |
| `video/update` | `['id','patch']` | `patch={title?, tags?}` → `VideoItem` |
| `video/probe` | `['id']` | `{available, probed, error, item}`（ffprobe 缺失不抛） |
| `video/updateProgress` | `['id','positionMs']` | `VideoItem` |
| `video/markWatched` | `['id','watched']` | `VideoItem`（`false` 清位置） |
| `video/saveThumb` | `['id','dataBase64','options']` | `options?={mime?}` → `VideoItem`（写 `media/video/thumbs/<id>.<ext>`，≤5MB） |
| `video/registerSubtitles` | `['id']` | `{id, subtitles:[{name, path, format, lang?}]}` |
| `video/listSubtitles` | `['id']` | `Subtitle[]` |
| `video/getSubtitle` | `['id','name']` | `{id, name, format:'vtt'\|'text', text}` |
| `video/listPlaylists` | `[]` | `VideoPlaylist[]`（`{id, name, itemIds, createdAt, updatedAt}`） |
| `video/getPlaylist` | `['id']` | `VideoPlaylist \| null` |
| `video/createPlaylist` | `['name','options']` | → `VideoPlaylist` |
| `video/updatePlaylist` | `['id','patch']` | → `VideoPlaylist` |
| `video/deletePlaylist` | `['id']` | `{id, deleted}` |
| `video/addPlaylistItems` | `['id','itemIds']` | `VideoPlaylist` |
| `video/removePlaylistItems` | `['id','itemIds']` | `VideoPlaylist` |

- 错误码：`video/invalid-argument|not-found|path-not-found|unsupported-file|playlist-not-found|subtitle-not-found|files-root-unavailable|not-ready|internal`。
- 工具（2）：`video_search{query, limit?}`、`video_play{query}`（按 id→精确标题→子串；记 `lastPlayedAt`/`playCount`）。
- 测试：`sidecar/plugins/kernel-video/test/video.test.mjs`（14）+ `kernel-tests/w6-music-video-gallery.test.mjs`（无 ffprobe 降级扫描、progress/watched、thumbnail、subtitles `.srt→vtt`、playlists 往返；重启读回）。
### gallery（owner W6-E）— `@mychat/kernel-gallery`（W6-E 实现；`package.json` stub=false；报告 = `W6-E-music-video-gallery.md` §4/§5）
域 `mychat_gallery`（per-record 新域 #23）：表 `assets`（key `k(id)`）、`albums`（key `k(id)`）、`trash`（key `k(id)`）+ global；文件在 `<FILES_ROOT>/gallery/`（`orig/<sha2>/<sha>.<ext>`、`thumbs/<id>.webp`、`.trash/<id>/`（回收站可恢复，共享 orig 引用计数保护））；导出写 `v6\files\exports\gallery\<exportId>\`（W6-E 裁决①；`exports/gallery/<id>` 相对 `<FILES_ROOT>`）。`ingest`：魔数嗅探 png/jpg/webp/gif/bmp/avif、头解析宽高、sha256；同 sha 去重并合并 tags/albums。`ingestDraw` 对齐 W5-F `media.imageGenerate` 摘要 `relPath:'generated/<name>'`（`source:'draw'`；id=`draw-<legacyId>` 或 `drw-<sha16>`）。R15 legacy 合并：只读 `mychat_draw.history`（已开域优先，否则 `<DSH_HOME>/data/mychat_draw.json`）+ `<v6>/migration/derived/gallery-assets.json`（`relPath` 去 `files/` 前缀）；合并键 `legacyId` → `draw-<legacyId>`；查询期即时合并（`list/query/get/drawHistory` 未 sync 也可见）+ `syncLegacyDraw()` 幂等物化（boot 自动跑一次；用户编辑永不被 sync 覆盖；gallery 从不写 `mychat_draw`）。caption 用主默认模型（4 槽不加 caption 槽，可请求 `{provider, model}` 覆盖；W6-E 裁决③）：`ctx.attachments.saveImage` → `createUserMessage`（image+text）→ `ctx.llm.prepareCall({provider, model, maxTokens:1024}).stream` + `BlockAssembler` → `parseCaptionResponse`（容忍 ```json 围栏/纯文本回退）。`ping().tools=[gallery_search, gallery_tag]`。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `gallery/ping` | `[]` | `{pong, namespace:'gallery', package:'@mychat/kernel-gallery', stub:false, implemented:true, tools:[gallery_search, gallery_tag]}` |
| `gallery/syncLegacyDraw` | `[]` | `{imported, existing, total, derived, drawHistory, importedAt}`（幂等物化旧 draw 记录进 `mychat_gallery.assets`） |
| `gallery/ingest` | `['request']` | `request={path?\|dataBase64?, filename?, source?:'import'\|'screenshot'\|'avatar', tags?, albums?, sourceRef?, createdAt?, thumbBase64?, thumbMime?, dedupe?=true}` → `{asset, deduped}` |
| `gallery/ingestDraw` | `['request']` | `request={relPath?:'generated/<name>'\|path?\|dataBase64?, prompt, negative?, model?, steps?, cfg?, seed?, sessionId?, sampler?, size?, legacyId?, tags?, albums?, thumbBase64?, thumbMime?, createdAt?}` → `{asset, deduped}`（`source:'draw'`，`sourceRef` 存生成参数与 `generatedRelPath`） |
| `gallery/list` | `['options']` | `options?={q?, source?, albumId?, tag?, favorite?, kind?, from?, to?, includeLegacy?=true, sort?:'addedAt'\|'createdAt'\|'sizeBytes'\|'width'\|'height', order?, limit?(默认100,≤1000), offset?}` → `{items, total, offset, limit}` |
| `gallery/query` | `['options']` | 同 `list`（默认合并 legacy 投影，按 id 去重；`q` 匹配 tags/caption/prompt/model/source） |
| `gallery/get` | `['id']` | `Asset \| null` |
| `gallery/update` | `['id','patch']` | `patch={favorite?, caption?, captionModel?, tags?, albums?, sourceRef?}` → `Asset`（更新 legacy 投影会按需物化；用户编辑不被 sync 覆盖） |
| `gallery/setFavorite` | `['id','favorite']` | `Asset` |
| `gallery/addTags` | `['ids','tags']` | `{updated, ids}` |
| `gallery/removeTags` | `['ids','tags']` | `{updated, ids}` |
| `gallery/listTags` | `[]` | `[{tag, count}]` |
| `gallery/listAlbums` | `[]` | `(Album & {count})[]` |
| `gallery/getAlbum` | `['id']` | `Album & {count} \| null` |
| `gallery/createAlbum` | `['name','options']` | `options?={order?}` → `Album` |
| `gallery/renameAlbum` | `['id','name']` | `Album` |
| `gallery/deleteAlbum` | `['id']` | `{id, deleted, updatedAssets}` |
| `gallery/setAlbumCover` | `['albumId','assetId']` | `Album` |
| `gallery/addToAlbum` | `['albumId','assetIds']` | `{albumId, updated, count}` |
| `gallery/removeFromAlbum` | `['albumId','assetIds']` | `{albumId, updated, count}` |
| `gallery/deleteAssets` | `['ids']` | `{trashed, ids}`（移入 `.trash/<id>/`） |
| `gallery/listTrash` | `[]` | `[{assetId, deletedAt, asset}]` |
| `gallery/restoreAssets` | `['ids']` | `{restored, ids}` |
| `gallery/purgeTrash` | `['ids']` | `{purged, ids}`（缺省=清空） |
| `gallery/exportAssets` | `['ids','options']` | `options?={name?}` → `{dir:'exports/gallery/<id>', manifestRelPath, count, files[], missing[]}`（manifest 含 source/sourceRef/tags/caption/sha256…；单次 ≤5000） |
| `gallery/drawHistory` | `['options']` | `options?={limit?(默认200), offset?}` → `{items:[{id,legacyId,prompt,image_path,relPath,createdAt,origin:'legacy'\|'gallery',assetId,model?,favorite,asset?}], total}`（供 W7-D draw 面板「历史」合并视图） |
| `gallery/caption` | `['ids','options']` | `options?={mode?:'both'\|'caption'\|'tags', provider?, model?}` → `{updated, failed, results:[{id,ok,caption?,tags?,captionModel?,code?,error?}]}`（逐资产容错；无可用模型 → `gallery/model-unavailable`；无 llm/attachments → `gallery/llm-unavailable`） |

- 错误码：`gallery/invalid-argument|unsupported-image|image-too-large|file-not-found|asset-not-found|album-not-found|trash-not-found|files-root-unavailable|model-unavailable|llm-unavailable|llm-failed|attachment-failed|not-ready|internal`。
- 工具（2）：`gallery_search{query?, source?, tag?, albumId?, limit?}`、`gallery_tag{id, tags}`。
- 测试：`sidecar/plugins/kernel-gallery/test/gallery.test.mjs`（13）+ `kernel-tests/w6-music-video-gallery.test.mjs`（ingest/去重/相册/标签/查询/回收站恢复/导出/`ingestDraw`；legacy draw + derived 合并物化 `draw-<legacyId>`；caption 桩 LLM；重启读回）。
### companion（owner W6-F）— `@mychat/kernel-companion`（W6-F 实现；`package.json` stub=false；报告 = `W6-F-companion.md` §2/§8）
域 `mychat_companion`（per-record 新域 #24）：表 `companions`、`diaries`、`mood_logs`、`proactive`（key 经 `k()` 转义）+ global `{schemaVersion:1, settings:{healthHintsEnabled, dailyAffinityCap(默认30,0=不限), lateNightStartHour, longSessionTurns, diaryAutoEnabled, memoryAutoEnabled}, daily:{date, gained, perCompanion, interactions}, activeCompanionId}`。**勘误**：FREEZE §5.1 #24 把心情表写作 `moodLogs`，DSH `dsh-storage-domain` 表名正则 `^[a-z][a-z0-9_]*$` 不允许大写，**实际表名 `mood_logs`**（同 W5-E `agent_teams` 先例；W6-F 裁决①，W10 文档收口统一改 FREEZE/02）；记录形状仍是 `MoodLog{id, companionId, date, label, score:-2..2, note?, createdAt}`。`agent/pre-step` 注入（仅 `agentPreset==='mychat-companion'` 且首步、决策非 reject、含人类输入或 `source.kind==='schedule'` 定时投递时注入**一条** snapshot `user` 消息，`source={kind:'mychat-companion', form:'snapshot', sections:[{name:'mychat-companion', text}], injections:[receipt]}`；段序 persona → emotion → affinity → health → memories（top5，`memory.search(query,{topK:5,tags:['companion:<id>']})`）；硬上限 **8192 UTF-8 字节**（整段保留→首段超限截断加 `…`→其后丢弃）；receipt `{plugin:'kernel-companion', kind:'companion', companionId, bytes, chars, hash(fnv1a32), sections, dropped, truncated, memoryIds, emotion, level, healthHint}`；异常只 warn 不阻断）。回合后自动管线（监听 `session/event`）：`turn/end`（companion 会话）→ ①自动亲密度 +1（受每日软上限 dailyAffinityCap 约束）；②`memoryAutoEnabled` 时对未抽取人类消息跑确定性启发式 `extractMemoryCandidates`（无 LLM/无网络；按句切分→丢问句/问候填充/<6 码点→≤3 条、≤160 字符/条）→ `memory.search` 精确去重 → `memory.save({content, tags:['companion:<id>']})`（即 W5-C `memory_write` 同路径，真实 `mychat_memory` 记录）；③`diaryEnabled && diaryAutoEnabled` 时 upsert 当日自动日记（`auto:true`）。`source.kind==='schedule'` 的用户消息（任意会话）解析 `schedule_id_json` 匹配 `proactive.scheduleId` → 记 `lastDeliveredAt / deliveryCount+1 / lastSessionId`。事件 `companion.mood_logged`（cordis 点号通道 `ctx.emit('companion.mood_logged', payload)`，payload `{companionId, companionName, moodLogId, date, label, score, at, reply}`；W6-A workflows `event` 触发器 `ctx.on` 订阅 + 按 payload 顶层字段 filter，已对账）。主动问候委托真实 DSH `ctx.get('schedule')`（timing 映射 `morning→daily 08:00:00` / `night→daily 22:30:00` / `anniversary→daily 09:00:00`；target 已绑会话 `{kind:'session'}` 否则 `{kind:'new_once', create:{agentPreset:'mychat-companion'}}`；`schedule.create` 返回扁平 entry `entry.id`）。TTS 经管道 `ctx.get('mychatHost').request('host.call', {fn:'tts.speak', params}, {timeoutMs:180000})`（SAPI 参数拼装对齐 Rust `host_tts_speak(text, rate?, volume?, voice?)`；`voice.engine==='none'` → `{spoken:false, reason:'voice-disabled'}` 不触管道；`'sherpa'` → `engine-unsupported`；不发音）。亲密度等级（affinity 0..100）：0 初识 / 10 熟悉 / 25 朋友 / 45 挚友 / 65 知己 / 85 羁绊；负向 delta 立即生效不耗每日预算；健康提示始终含基线句 + 达上限/长时互动/深夜追加句。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `companion/ping` | `[]` | `{pong:true, namespace:'companion', package:'@mychat/kernel-companion', stub:false}` |
| `companion/list` | `[]` | `{companions, total}` |
| `companion/get` | `['id']` | `{companion \| null}`（视图含 `levelLabel`） |
| `companion/create` | `['companion']` | `{companion, created:true}`；带 `characterId` 且缺 `name/personaPrompt` 时从 `characters.get(id)`（只读文件回落 `$MYCHAT_DATA_ROOT/files/characters/<id>.json`）派生；重复 id → `companion/already-exists` |
| `companion/update` | `['patch']` | `patch={id,...}` → `{companion}`；affinity/level/emotion/createdAt 归专用操作，update 忽略 |
| `companion/delete` | `['id']` | `{deleted, removed:{diaries, moodLogs, proactive, schedules}}`（级联删子记录 + 删 schedule 任务；记忆保留） |
| `companion/setEmotion` | `['id','emotion']` | `emotion={label?, valence?, arousal?}`（预设表 + 显式数值 clamp：valence −1..1、arousal 0..1）→ `{companion, emotion}` |
| `companion/addAffinity` | `['id','delta','reason']` | `{companion, requested, gained, capped, capReached, levelBefore, levelAfter, levelUp, milestone, healthHint, dailyGained, dailyCap, interactionsToday, reason}` |
| `companion/chatConfig` | `['request']` | `request={companionId, sessionId?, query?}` → 绑会话（`sessionId/sessionIds`）+ 置 active + `{companion, agentPreset:'mychat-companion', sessionId, greeting, voice, memoryAutoExtract, diaryEnabled, proactive, injectionMaxBytes:8192, healthHint}` |
| `companion/moodLog` | `['request']` | `request={companionId, label, score?, note?, date?, id?}` → 写 MoodLog + 伙伴模板回应 `reply` + 情绪镜像 + **发事件 `companion.mood_logged`** → `{moodLog, reply, companion}` |
| `companion/listMoodLogs` | `['request']` | `request={companionId?, from?, to?, limit?}` → `{moodLogs, total}`（日期倒序） |
| `companion/deleteMoodLog` | `['id']` | `{deleted}` |
| `companion/diaryGenerate` | `['request']` | `request={companionId, date?, summaryMd?, sessionId?, auto?}` → `{diary, created}`（id=`diary-<k(companionId)>-<date>` 幂等 upsert；无 `summaryMd` 时由当日心情 + 当日缓冲对话 + 当日 `companion:<id>` 记忆合成） |
| `companion/listDiaries` | `['request']` | `request={companionId?, limit?}` → `{diaries, total}` |
| `companion/getDiary` | `['id']` | `{diary \| null}` |
| `companion/deleteDiary` | `['id']` | `{deleted}` |
| `companion/proactiveCreate` | `['request']` | `request={companionId, kind, text?, title?, time?, timeZone?, timing?, enabled?, sessionId?}` → `{proactive, scheduled:true, scheduleId}`（经 DSH `schedule.create`；委托原生 schedule） |
| `companion/listProactive` | `['request']` | `request={companionId?}` → `{proactive, total}` |
| `companion/updateProactive` | `['request']` | `request={id, patch:{kind?, text?, title?, timing?\|time?\|timeZone?, enabled?, sessionId?}}` → `{proactive, scheduleUpdated}`（同步 `schedule.edit`；任务缺失重建） |
| `companion/deleteProactive` | `['id']` | `{deleted, scheduleRemoved}` |
| `companion/ttsSpeak` | `['request']` | `request={companionId?, text, rate?, volume?, voice?}` → `{spoken, engine, reason?, params, companionId}`（经 `host.call('tts.speak', params)`） |
| `companion/remember` | `['request']` | `request={companionId, content, tags?}` → `{memory, created, tags}`（tag 首位 `companion:<id>`） |
| `companion/recall` | `['request']` | `request={companionId, query, topK?, allCompanions?}` → `memory.search(query,{topK, tags:['companion:<id>']})` 结果 |
| `companion/extractMemory` | `['request']` | `request={companionId, text?, sessionId?, date?}` → `{candidates, written:[{id,content}], skipped[]}`（带 `text` 用 `text`，否则取该会话未抽取的人类消息） |
| `companion/getSettings` | `[]` | `{settings}` |
| `companion/updateSettings` | `['patch']` | `patch` → `{settings}`（`healthHintsEnabled/dailyAffinityCap/lateNightStartHour/longSessionTurns/diaryAutoEnabled/memoryAutoEnabled`） |
| `companion/healthStatus` | `['request']` | `request={companionId}` → `{companionId, name, affinity, level, levelLabel, nextThreshold, progress, emotion, dailyDate, dailyGained, dailyCap, capped, interactionsToday, lateNight, longSession, healthHint}` |
| `companion/previewInjection` | `['request']` | `request={companionId, query?}` → `{injection:{text,bytes,truncated,sections,dropped,memoryIds,receipt}\|null, healthHint}` |

- 错误码：`companion/invalid-argument|not-found|already-exists|storage-unavailable|memory-unavailable|schedule-unavailable|schedule-failed`、`schedule/input-invalid`（DSH ScheduleInputError 映射）、`host/unavailable|closed|failed|forbidden`（管道透传）。实测：SRC json 编解码对缺失字段传 `undefined`（由插件校验回 `companion/invalid-argument`），对多余字段网关回 `gateway/arguments-invalid`。
- 工具（5，全局注册 `ctx.tools.register`，写工具走 `tools/pre-execute` 审批）：`companion_status(companionId?)`、`companion_mood(companionId, label, score?, note?)`、`companion_remember(companionId, content, tags?)`、`companion_say(companionId, text)`、`companion_diaries(companionId, limit?)`。注：`mychat-companion` preset 的 `tool-registry-native allow: []` 使这些全局工具在该 preset 会话内不可见（与 W5-C memory 同口径，W6-F 裁决⑤）；伙伴会话的自动行为由内核代码完成。
- 测试：`sidecar/plugins/kernel-companion/test/companion.test.mjs`（21）+ `kernel-tests/w6-companion.test.mjs`（10：8 真内核契约 —— emotion/moodLog/diary/settings 往返、`memory_write` 路径写 `companion:<id>` 记忆、proactive 与 DSH schedule 同步/级联删、TTS 参数拼装、每日软上限与健康提示、同 DSH_HOME 重启读回；2 桩 LLM 端到端 —— ≤8192B snapshot 注入后内核抽记忆/upsert 当日日记/亲密度 +1、schedule 真投递记回执）。
