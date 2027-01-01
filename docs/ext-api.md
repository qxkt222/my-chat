# 对外 API / SDK / 诊断契约（ext-api · W6-B，0.6.0）

> 冻结来源：`design/00-FREEZE.md` FC-09 / R21 / §5.1 #1 #30 / §5.2 #20 #21；`design/03-product-ui-ecosystem.md` §6.3。
> 实现：`sidecar/plugins/kernel-ext-api/`（`@mychat/kernel-ext-api`，ns `extTokens`）、`sidecar/plugins/kernel-diagnostics/`（`@mychat/kernel-diagnostics`，ns `diagnostics`）、`sdk/ts/mychat-sdk.ts`、`sdk/python/mychat_sdk.py`。
> 测试：`sidecar/plugins/kernel-ext-api/test/ext-api.test.mjs`（22）、`sidecar/plugins/kernel-diagnostics/test/diagnostics.test.mjs`（13）、`kernel-tests/w6-ext-api.test.mjs`（6，真内核 + 桩 LLM + Python SDK 冒烟 + 真 kernel-notes/kernel-todo 往返）。

## 1. 外部 API（`/ext/v1`）总览

- 传输：`node:http`，**仅**绑定 `127.0.0.1:<extPort>`（OS 分配随机端口，`0`）。**默认关闭**（`mychat_ext.config.enabled=false`）：关闭时不存在任何监听 socket，内核常驻监听仍只有 `dshPort`。
- 开关与端口：`extTokens/setConfig {patch:{enabled:true}}` → 开始监听，端口写入 `mychat_ext.config.port`；`{patch:{enabled:false}}` → 关闭监听并把 `port` 置 `null`。进程重启时若 `config.enabled=true` 会在内核初始化后自动重新监听（新 OS 端口）。
- 鉴权：`Authorization: Bearer mcx_<43 base64url 字符>`（`mcx_` + 32 随机字节 base64url）。服务端只存 `sha256(token)`（hex）与用于展示的前 6 位前缀；明文只在 `extTokens/createToken` 返回一次，不落盘、不写日志。吊销即失效（之后请求 401）。
- 作用域（互不隐含）：`read`、`write`、`chat`、`admin`。`health` 只需任意有效 token（无 scope 要求）；`admin` 与 `write` 分离。
- 回环与来源：
  - `req.socket.remoteAddress` 必须是回环（`127.0.0.0/8`、`::1`、`::ffff:127.0.0.1`），否则 `403 forbidden_remote`。
  - 浏览器请求（任何 `Origin` 头）默认 `403 forbidden_origin`；仅当该 origin 在 `mychat_ext.config.allowOrigins` 中**且** token 含 `admin` 时放行并回 CORS 头（`Access-Control-Allow-Origin`、`Vary: Origin`、`Access-Control-Expose-Headers: X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After`）。`OPTIONS` 预检对允许的 origin 回 `204`。
- 限流：每 token 滑动窗口 `rateLimitPerMin`（默认 **60** req/min，可配 1..6000）；超限 `429 rate_limited`，带 `Retry-After` 与 `X-RateLimit-Limit/-Remaining/-Reset`。失败的鉴权（401）不计入。
- 请求体：≤ **10 MB**（`MAX_BODY_BYTES = 10 * 1024 * 1024`）；`Content-Length` 或实际读取超限 → `413 payload_too_large`（`Connection: close`）。体必须是 JSON 对象（空体视为 `{}`）；非 JSON → `400 invalid_json`，非对象 → `400 invalid_argument`。
- 响应：`Content-Type: application/json; charset=utf-8`；`X-Request-Id` 总是回显（客户端提供合法 `[A-Za-z0-9._:-]{1,64}` 时原样，否则生成 `req_<16 hex>`）。
- 错误信封（所有非 2xx，含 SSE/WS 握手拒绝）：`{"error":{"code":"…","message":"…","requestId":"…","details"?:{…}}}`。
- `Idempotency-Key`（仅 POST，24 h，按 token 隔离，内存）：同 key 重放首次的 2xx 响应并加 `Idempotent-Replayed: true`，不再调用后端。
- 分页：`limit`（默认/上限见下）+ `cursor`（不透明；当前实现为 `base64url("off:<offset>")`，非法 → `400 invalid_argument`）。

### 1.1 端点表（v1 冻结；`/ext/v1` 前缀）

| 方法 | 路径 | scope | 请求 / 查询 | 成功响应 |
|---|---|---|---|---|
| GET | `/health` | 无（仍要 token） | — | `{status:'ok', version:'0.6.0', dshVersion:'0.4.0-rc.2', uptimeMs, service:'@mychat/kernel-ext-api'}` |
| GET | `/models` | read | — | `{default:{provider,model}\|null, providers:[{id,name?,models:[{id,name?,contextWindow?,maxTokens?,inputModalities?}]}]}`（脱敏：无 key；来自 `llm.listProviders()/listModels()` + `agentDefaultModel.currentSelection()`） |
| GET | `/conversations` | read | `limit`(1..100 默认 20) `cursor` | `{items:[Conversation], nextCursor}`（DSH `sessionController.list` ⊕ `chat.listConversations` 元数据；pinned 优先、updatedAt 降序；无日志的元数据记录 `available:false`） |
| POST | `/conversations` | write | `{title?≤200, preset?^[a-z0-9][a-z0-9-]{0,39}$, model?:{provider,model}, cwd?≤1024, metadata?≤4KB}` | `201 {conversationId, conversation}`（`session.create` → 可选 `selectModel`/`rename` → `chat.putConversation{source:'ext-api'}`） |
| GET | `/conversations/:id` | read | — | `{conversation, messages:[{id,role:'user'\|'assistant'\|'tool',text,seq,time,type,toolCallId?,name?}]}`；不存在 `404 conversation_not_found` |
| POST | `/conversations/:id/messages` | chat | `{text(1..200000 且非空白), attachments?:[]（0.6.0 仅接受空数组，非空 → 400）, wait?:'none'\|'done'(默认 done), timeoutMs?:1000..600000(默认 60000)}` | 见 §1.2 |
| GET | `/runs/:runId/events` | chat | — | SSE 重放（见 §1.2）；未知/过期 `404 run_not_found` |
| POST | `/conversations/:id/cancel` | chat | `{}` | `{cancelled:boolean}`；取消当前 turn，进行中的 run 以 `done{status:'cancelled'}` 结束 |
| GET | `/notes` | read | `q? folder?\|folderId? tag? includeDeleted? limit?(1..500 默认 50) cursor?` | 无 `q`：`{items:[笔记摘要], total, nextCursor}`（摘要无正文，含 `excerpt`/`size`；`folder`→kernel-notes `folderId` 过滤；`tag`/`includeDeleted` 透传）；有 `q`：走 kernel-notes 全文搜索 → `{q, items:[{id,title,folderId,tags,pinned,updatedAt,score,snippet}], total, nextCursor, tookMs}`（窗口上限 100 条）。`limit`/`cursor` 由 ext-api 在端上切片分页 |
| POST | `/notes` | write | `{title?, content?\|contentMd?, folderId?\|folder?(名，不存在则建), tags?, pinned?, favorite?, id?}` | `201` **笔记对象**（`{note}` 已拆；`content` 别名映射为 `contentMd`） |
| GET | `/notes/:id` | read | — | **笔记对象** + 附加字段 `links:[{target,id,title,missing}]`、`backlinks:[{id,title,excerpt}]`（拆自 `{note,links,backlinks}`）；软删笔记仍可读（带 `deletedAt`）；缺 `404 note_not_found` |
| PATCH/PUT | `/notes/:id` | write | `{title?, content?\|contentMd?, folderId?, folder?(名→经 listFolders 解析为 folderId；未找到 → 400), tags?, pinned?, favorite?, reason?}` | **笔记对象** + 附加字段 `revisionId:string\|null`（拆自 `{note,revisionId}`）；`content`→`contentMd`；回收站中的笔记不可改 → 404 |
| DELETE | `/notes/:id` | write | query `permanent?=true` | 默认软删（进回收站）；`permanent=true` 永久删；`{deleted:true, id}`；缺 404 |
| GET | `/tasks` | read | `status?(单个或逗号分隔 → todo status string\|string[]) project?\|projectId? tag? hideDone? from? to?(dueAt ISO 区间) limit?(1..500 默认 100) cursor?` | `{items:[Task], total, nextCursor}`（`project`→todo `projectId`；`from/to`→`todo.list` 的 dueAt 区间过滤；`limit`/`cursor` 由 ext-api 切片分页） |
| POST | `/tasks` | write | Task 字段（`title` 必填；`project` 别名→`projectId`） | `201` **任务对象**（`{task}` 已拆） |
| GET | `/tasks/:id` | read | — | **任务对象**（`{task}` 已拆）；缺 `404 task_not_found` |
| PATCH/PUT | `/tasks/:id` | write | Task 补丁（`project` 别名→`projectId`） | **任务对象**；缺 404 |
| POST | `/tasks/:id/complete` | write | `{now?}`（可选；空体 `{}`） | **任务对象**（`status:'done'`、`completedAt`）+ 附加字段 `nextTask:Task\|null`（重复任务下一期）与 `alreadyDone:true`（重复完成时；首次完成不带该键）（拆自 `{task,nextTask,alreadyDone?}`）；缺 404 |
| DELETE | `/tasks/:id` | write | — | `{deleted:true, id}`；缺 404 |
| GET | `/workflows` | read | — | `{workflows:[…], total}` |
| POST | `/workflows/:id/run` | write | `{payload?:{…}}` | `{run}`（工作流 Run 记录）；缺 `404 workflow_not_found` |
| GET | `/events` | read | WS `Upgrade: websocket`，或 `Accept: text/event-stream` | 见 §1.3；两者都无 → `426 upgrade_required` |
| GET | `/openapi.json` | read | — | OpenAPI 3.1.0 文档（`openapiDocument()` 冻结表；SDK 生成源） |
| GET | `/admin/status` | admin | — | `extTokens.getState()` + `backend`（diagnostics `kernelStatus()`；无则 `null`）；不含凭据/原始日志 |
| GET | `/admin/tokens` | admin | — | `{tokens:[PublicTokenRecord], total}`（无 hash/明文） |
| POST | `/admin/tokens` | admin | `{label?≤80, scopes:[read\|write\|chat\|admin] 非空}` | `201 {token:'mcx_…'（仅此一次）, record}` |
| DELETE | `/admin/tokens/:id` | admin | — | `{revoked:true, id, alreadyRevoked?}`；缺 `404 token_not_found` |

- `Conversation`：`{id, title, preset, cwd:string|null, createdAt, updatedAt, running, pinned?, archived?, project?, messageCount?, source?, available?}`。
- 未知路径 `404 not_found`；路径存在但方法不符 `405 method_not_allowed` + `Allow` 头。
- 路径参数（`:id`/`:runId`）：非空、≤128、无控制字符；百分号编码的 `/` 不接受（`matchRoute` 拒绝）。

### 1.2 运行（run）与 SSE 事件

- `POST /conversations/:id/messages`：
  - 非流式（默认）：`wait:'none'` → 立即 `200 {runId, messageId, status:'accepted'}`；`wait:'done'` → 等待该 run 结束或 `timeoutMs`：`200 {runId, messageId, status:'completed'\|'failed'\|'cancelled'\|'timeout'\|'running', text, replyMessageId, userMessageId?, error?:{code,message}}`。`status:'running'` 表示等待超时但 run 仍在后台运行（可用 `/runs/:runId/events` 或 `GET /conversations/:id` 追）。
  - 流式（`Accept: text/event-stream`，无论 `wait` 值）→ `200 text/event-stream`：`event: delta|tool|error|done`，每帧 `id: <seq>`，`data: {runId, …}`。
  - `messageId`：用户消息在会话日志中可见时给出其 id（`user/message.data.id`）；即时返回（`wait:'none'`/SSE 首帧）时可能为 `null`，之后在 `done.userMessageId` 出现。`runId` 是运行的规范句柄。
- 事件语义（由 session 日志投影，见 `core.runSignalsFromEvents`）：
  - `delta`：`assistant/message` → `{runId, text, messageId, seq, turn?, step?}`；
  - `tool`：`tool/call` → `{phase:'call', callId, name, arguments, seq}`；`tool/result` → `{phase:'result', callId, name, text(≤4000), seq}`；
  - `error`：`{runId, error:{code,message}}`（run 失败时，先于 `done`）；
  - `done`：终态 `{runId, status:'completed'|'failed'|'cancelled'|'timeout', text, replyMessageId, userMessageId, error?}`。
- `text` 为该 run 内所有 `delta.text` 的拼接。
- 缓冲：每个 run 的全部事件从运行起点保留 **10 分钟**（`RUN_BUFFER_TTL_MS`，自结束时刻起算）；`/runs/:runId/events` 总是从起点重放并继续实时推送直到 `done`，过期/未知 → `404 run_not_found`。SSE 每 15 s 一行 `: keep-alive` 注释。
- 运行生命周期上限 10 分钟（`MAX_RUN_LIFETIME_MS`）→ `error{code:'run_timeout'}` + `done{status:'timeout'}`。
- 取消：`POST /conversations/:id/cancel` → 后端 `sessionController.cancel({sessionId})` 并中止 watcher → `done{status:'cancelled'}`。
- 并发：同一 run 的 watcher 每轮 `sessionController.wait({timeoutMs:750, afterSeq})` + 读 `sessionController.events` 投影；turn 以 `wait` 返回 `idle`/`input-required` 结束；未见任何 assistant 文本 → `failed{code:'run_no_output'}`。

### 1.3 `GET /events`（应用事件：WebSocket 或 SSE）

- 事件总线（内核内 cordis 事件，W6-A 契约）：`'mychat/app-event'`，载荷 `{name, payload, at?|ts?}`；冻结事件名 `task.completed, task.created, note.saved, rss.items.fetched, session.finished, companion.mood_logged, app.start`。`session.finished` 由 kernel-workflows 从 DSH `session/event turn/end` 派生并发布（ext-api 只转发，不重复发布）。
- 其它插件也可调用 `ctx.get('extApi').publishEvent(name, payload)`（会转发给 `/events` 订阅者并 `ctx.emit('mychat/app-event', {name, payload, at})`）。
- WebSocket：`GET /ext/v1/events` + `Upgrade: websocket` + `Authorization: Bearer …`（需 `read` scope；Origin 规则同上）。
  - 握手成功（101）后首帧：`{"type":"ready","ts":"…","version":"0.6.0","service":"@mychat/kernel-ext-api"}`；
  - 事件帧：`{"type":"event","event":"task.completed","name":"task.completed","payload":{…},"ts":<ms>,"seq":<n>}`；
  - 客户端可发文本帧：`{"type":"ping"}` → `{"type":"pong","ts":"…"}`；`{"type":"subscribe","events":["task.completed"]}` → `{"type":"subscribed","events":[…]}`（仅转发所列事件名）；`{"type":"unsubscribe"}` → `{"type":"subscribed","events":null}`；其它文本忽略。
  - 拒绝：未认证 401、缺 `read` 403、异源 403、限流 429、路径/方法错 404/405、缺 `Sec-WebSocket-Key`/版本非 13 → 400（均为 HTTP 拒绝后断开）。
  - 服务端停止/禁用时以 close code `1001` 关闭所有 WS，并结束所有 SSE。
- SSE（`Accept: text/event-stream` + Bearer）：首帧 `event: ready`，随后每个事件 `event: <name>`、`data: {name,payload,ts,seq}`；每 15 s `: keep-alive`。无 Origin 限制（非浏览器客户端）。

## 2. `mychat_ext` 存储域（single；00-FREEZE §5.1 #30）

```jsonc
// <DSH_HOME>/data/mychat_ext.json  （{unit:{name:'mychat_ext',version:1}, global, tables}）
{
  "tables": {
    "config": { "config": { "key": "config", "enabled": false, "port": null, "allowOrigins": [], "rateLimitPerMin": 60 } },
    "tokens": {
      // key = k(id)：'_' 等非 [A-Za-z0-9-] 字符 → _<4位大写hex>（tok_ab12cd → tok_005Fab12cd）
      "tok_005F…": { "id": "tok_…", "label": "…", "scopes": ["read"], "hash": "<sha256 hex>", "prefix": "<随机段前6位>",
                     "createdAt": "ISO", "lastUsedAt": "ISO|null", "requestCount": 0, "revokedAt": "ISO|null" }
    }
  }
}
```

- `hash` = `sha256('mcx_…')` hex；无明文。吊销 = 记 `revokedAt` 墓碑并从鉴权索引移除（`listTokens` 仍可见 `revoked:true`）。
- `allowOrigins` 条目须为 `http(s)://host[:port]`（小写化、去重、≤16 条）。`port` 只由服务器写入（补丁里的 `port` 被忽略）。
- 最多 64 个有效（未吊销）token；超限 → 代码 `token_limit`（RPC 映射 `extTokens/token-limit`，HTTP 409）。
- 配置补丁未知字段 → 拒绝（`invalid_argument`）。`rateLimitPerMin` 1..6000。

## 3. `extTokens` Remote 命名空间（owner W6-B；`@mychat/kernel-ext-api`，`stub:false implemented:true`）

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `extTokens/ping` | `[]` | `{pong:true, namespace:'extTokens', package:'@mychat/kernel-ext-api', stub:false, implemented:true}` |
| `extTokens/getState` | `[]` | `{enabled, listening, port:number\|null, baseUrl:'http://127.0.0.1:<port>'\|null, allowOrigins[], rateLimitPerMin, tokenCount(有效), totalTokens, uptimeMs, version:'0.6.0', dshVersion, service}` |
| `extTokens/setConfig` | `['patch']` | `patch={enabled?, allowOrigins?, rateLimitPerMin?}` → 校验、持久化并启停监听 → 同 `getState`；错误 `extTokens/invalid-argument` |
| `extTokens/createToken` | `['request']` | `request={label?, scopes}` → `{token:'mcx_…'(仅此一次), record:PublicTokenRecord}`；错误 `extTokens/invalid-argument` / `extTokens/token-limit` |
| `extTokens/listTokens` | `[]` | `{tokens:[{id,label,scopes,prefix,createdAt,lastUsedAt,requestCount,revoked,revokedAt}], total}`（按 createdAt 降序；无 hash/明文） |
| `extTokens/revokeToken` | `['id']` | `{revoked:true, id, alreadyRevoked?}`；缺 → `extTokens/token-not-found` |

- 错误码映射：核心 `CodedError.code` 的 `_` → `-`，前缀 `extTokens/`（`invalid_argument→extTokens/invalid-argument`、`token_not_found→extTokens/token-not-found`、`internal_error→extTokens/internal-error`）；未初始化 → `extTokens/not-initialized`。
- HTTP 侧错误码（非 RPC）：`unauthorized`(401) `forbidden_remote`(403) `forbidden_origin`(403) `insufficient_scope`(403) `rate_limited`(429) `payload_too_large`(413) `invalid_json`(400) `invalid_argument`(400) `not_found`(404) `method_not_allowed`(405) `upgrade_required`(426) `conversation_not_found`(404) `run_not_found`(404) `note_not_found`(404) `task_not_found`(404) `workflow_not_found`(404) `token_not_found`(404) `token_limit`(409) `not_available`(501) `upstream_error`(502) `internal_error`(500)。

## 4. `diagnostics` Remote 命名空间（owner W6-B；`@mychat/kernel-diagnostics`，`stub:false implemented:true`）

资源：`mychat_meta`（global `diagnostics` 槽：`{schemaVersion:1, panelErrors:[…≤100], updatedAt}`；`.passthrough()`，迁移写入的 `createdAt/source/migrationRunId/counts/retiredModules` 原样保留）+ `<MYCHAT_DATA_ROOT>/reports`（`v6\reports`）+ `<MYCHAT_DATA_ROOT>/logs`（`v6\logs`）。`MYCHAT_DATA_ROOT` 缺失时回退 `dirname(DSH_HOME)`；两者皆无 → 报告/日志操作 `diagnostics/paths-unavailable`（状态与面板错误仍可用）。

| ns / method | wire `args`（顺序） | 返回 / 说明 |
|---|---|---|
| `diagnostics/ping` | `[]` | `{pong:true, namespace:'diagnostics', package:'@mychat/kernel-diagnostics', stub:false, implemented:true}` |
| `diagnostics/pingStream` | `['count']` stream | 产出 `count`（钳 0..16，默认 3）个 `{seq, namespace, package, stub:false, implemented:true}`（W3-A 契约保持） |
| `diagnostics/kernelStatus` | `[]` | `{status:'ok', package, version:'0.6.0', dshVersion, node, platform, arch, pid, startedAt, uptimeMs, generation, memory:{rss,heapUsed,heapTotal,external}, storage:{dataRootAvailable, reportsDir:'ready'\|'unavailable', logsDir, reportCount, logFileCount}, panelErrorCount, services:{<33 个内核服务名>:boolean}}` |
| `diagnostics/listReports` | `[]` | `{dir, reports:[{name, kind:'diagnostics'\|'migration'\|'crash'\|'other', bytes, mtimeMs}], total}`（只列 `*.json/.md/.txt/.log/.ndjson` 且文件名白名单；mtime 降序；目录按需创建） |
| `diagnostics/getReport` | `['name']` | `{name, kind, bytes, mtimeMs, format:'json'\|'text', content?（JSON 解析成功且未截断）, text?, truncated}`；读取上限 2 MB（超出取尾部并 `truncated:true`）；非法名 `diagnostics/invalid-argument`；缺 `diagnostics/report-not-found` |
| `diagnostics/saveReport` | `['request']` | `request={title?≤200, kind?^[a-z0-9][a-z0-9._-]{0,39}$, format?:'json'\|'markdown'(默认 json), body?≤1MB JSON}` → `{name:'diag-<UTC时间戳>-<6hex>.(json\|md)', kind, format, bytes, createdAt}`；原子写（tmp→rename，无残留） |
| `diagnostics/deleteReport` | `['name']` | `{name, deleted:true}`；仅 `diag-*.json\|md` 可删；迁移/其它报告 → `diagnostics/report-not-deletable`；缺 → `diagnostics/report-not-found` |
| `diagnostics/listLogFiles` | `[]` | `{dir, files:[{name, bytes, mtimeMs}], total}`（仅 `*.log/*.txt`；mtime 降序） |
| `diagnostics/tailLogs` | `['request']` | `request={name?, lines?(1..2000 默认 200)}` → `{dir, name:string\|null, bytes, lines:[…], truncated, totalFiles}`；缺省取最新日志；自尾部最多读 1 MB；非法名/行数 `diagnostics/invalid-argument`；缺 `diagnostics/log-not-found` |
| `diagnostics/reportPanelError` | `['request']` | `request={panelId ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$, message(1..2000 非空白), stack?≤8000, context?≤2KB JSON, source?≤40(默认 'manual'), appVersion?≤40}` → `{id:'pe_<16hex>', receivedAt, total}`；环形上限 100（丢最旧）；持久化到 `mychat_meta.global.diagnostics.panelErrors` |
| `diagnostics/listPanelErrors` | `['request']` | `request={limit?(1..200 默认 50), panelId?, since?(ISO 或 epoch ms)}` → `{errors:[…最新在前], total(过滤后), stored(总数)}` |
| `diagnostics/clearPanelErrors` | `['request']` | `request={panelId?}` → `{cleared, remaining}` |

- 错误码：`diagnostics/invalid-argument`、`diagnostics/paths-unavailable`、`diagnostics/report-not-found`、`diagnostics/report-not-deletable`、`diagnostics/log-not-found`、`diagnostics/too-large`、`diagnostics/internal`、`diagnostics/not-initialized`。
- 诊断报告文件名 `diag-<YYYYMMDDTHHMMSSZ>-<6hex>.<json|md>`；JSON 结构 `{schemaVersion:1, kind, title, createdAt, app:{version, dshVersion, node, platform, arch}, body}`；Markdown 为 frontmatter（title/kind/createdAt/app）+ 正文。
- 只暴露受控文件名（禁止 `..`、路径分隔符、控制字符）；绝不记录/返回凭据。

## 5. 对其它内核服务的依赖（`src/backend.ts`，全部经 `ctx.get(name)` 容错接入）

| 能力 | 服务（`ctx.get`） | 用到的成员 |
|---|---|---|
| 会话/运行 | `sessionController`（DSH `session` ns） | `list({}, signal)`、`create({cwd, agentPreset})`、`rename({sessionId,title})`、`selectModel({sessionId,provider,model})`、`state({sessionId}, signal)`、`events({address:{kind:'session',sessionId}}, signal)`、`prompt({requestId,sessionId,mode:'queue',content}, signal)`、`wait({sessionId,timeoutMs,afterSeq,maxMessages}, signal)`、`cancel({sessionId})`（**必须传 AbortSignal**；`getConversation` 等对冷/缺会话返回 `null`/404） |
| 会话元数据 | `chat`（kernel-chat） | `listConversations()`、`getConversation(id)`、`putConversation({id, kind:'work', title, agentPreset, source:'ext-api', extMetadata?})` |
| 模型 | `llm`、`agentDefaultModel` | `listProviders()`、`listModels(provider)`（3 s 超时、失败降级 `[]`）；`currentSelection()` |
| 待办/笔记 | `todo`、`notes`（W6-D，契约已核对 docs/kernel-namespaces.md §notes/§todo） | **笔记**：`list({folderId?, tag?, includeDeleted?})`→`{notes,total}`；`search(query, {folderId?, tag?, limit?≤100, includeDeleted?})`→`{query,results,total,tookMs}`；`get(id)`→`{note,links,backlinks}`；`create({title?, contentMd?\|content?, folderId?\|folder?, …})`→`{note}`；`update(id, {title?, contentMd?, folderId?, tags?, pinned?, favorite?, reason?})`→`{note,revisionId}`；`delete(id, permanent?)`→`{deleted,permanent?}`；`listFolders()`→`{folders}`（仅用于 `PATCH folder=<名>` 解析）。**待办**：`list({status?, projectId?, tag?, hideDone?, from?, to?})`→`{tasks,total}`；`get(id)`→`{task}`；`create/update`→`{task}`；`complete(id, {now?})`→`{task,nextTask,alreadyDone?}`；`delete(id)`→`{deleted}`。**映射**：ext-api query `folder`→`folderId`、`project`→`projectId`、`status=a,b`→`['a','b']`、`hideDone`/`from`/`to`/`tag`/`includeDeleted` 同名；正文别名 `content`→`contentMd`（create/update）；`project`→`projectId`（任务 create/update）；`limit`/`cursor` 由 ext-api 在结果上切片。**解包**（`primaryResult`）：`{note,links,backlinks}`→`{...note,links,backlinks}`、`{note,revisionId}`→`{...note,revisionId}`、`{task,nextTask,alreadyDone?}`→`{...task,nextTask,alreadyDone?}`、`{note}`/`{task}`→裸对象。服务错误 `*/invalid-*`/`*/project-not-found`/`*/folder-not-found` → 400 `invalid_argument`；`*/not-found` → 404（get/update/complete）或 `{deleted:false}`→404（delete）；服务/方法不存在 → `501 not_available`。`get`/`update` 的 `note` 包装：kernel-notes `get` 用 `requireNote`（回收站笔记仍可读，带 `deletedAt`）；`update` 用 `liveNote`（回收站笔记 → not-found）。 |
| 工作流 | `workflows`（W6-A 最终契约） | `listWorkflows()` → `{workflows,total}`（别名 `list`）；`runWorkflow(id, {kind:'api', payload?})`（别名 `run`/`trigger`）→ Run 记录；`workflows/not-found` → `workflow_not_found`(404) |
| 诊断状态 | `diagnostics`（本波） | `kernelStatus()`（供 `GET /admin/status` 的 `backend` 字段） |
| 应用事件 | cordis 事件 `'mychat/app-event'` + `ctx.emit` | 监听并转发（`{name,payload,at?|ts?}`）；`ctx.provide('extApi', {version, publishEvent, getState})` 供兄弟插件发布 |

> notes/todo 方法名与选项名已按 W6-D 落地实现逐项核对（见上表与 docs/kernel-namespaces.md §notes/§todo）；`createDshBackend` 仅保留少量进程内别名候选（如 `create|createTask|addTask`），主路径为 `list/get/create/update/delete/search/listFolders/complete`。`backend.ts` 另作为独立构建入口（`lib/backend.js`）供单测直接驱动（`ext-api.test.mjs` 用例 22：以类真实形状的严格假服务验证别名映射与解包）。

## 6. SDK

- `sdk/ts/mychat-sdk.ts`（零依赖，`fetch` + Web Streams；导出 `MychatClient`、`MychatError`、`parseSseStream`、`createSseParser` 与类型）。方法：`health/models/openapi/listConversations/createConversation/getConversation/sendMessage/chat/ask/stream/runEvents/cancelConversation/events`、notes/tasks/workflows CRUD、admin（`adminStatus/listTokens/createToken/revokeToken`）。
- `sdk/python/mychat_sdk.py`（标准库 `urllib.request` + `json` + 手写 SSE 解析；`MychatClient(base_url, token)`，同步；`chat`/`chat_text`/`ask`/`stream` 生成器/`run_events`/`events` 生成器 + 同名 snake_case 方法 + `__main__` CLI：`health|models|chat|ask|stream`）。
- `sdk/README.md`：用法与 curl 片段。TS SDK 通过 `tsc --strict` 类型检查并经临时 esbuild 转译对 `ExtApiServer` 假后端冒烟（health/chat/stream/runEvents/notes/workflows/admin/events/401 错误信封全过，见 W6-B 报告）；Python SDK 在 `kernel-tests/w6-ext-api.test.mjs` 对真内核 + 桩模型完成 `chat()/stream()/get_conversation()` 冒烟与 CLI `health`。
- `sdk/python/mychat_sdk.py` 的 `stream(conversation_id, text)` 以 `POST …/messages`（`Accept: text/event-stream`）逐帧产出 `{"event","data","id"?}`；`events(filter=…)` 以 `GET /events`（SSE）产出 `{"name","payload","ts","seq"}`。

## 7. 兼容与边界（0.6.0 明确不做 / 未验证）

- `attachments` 在 `/ext/v1` 0.6.0 **不支持**（传非空数组 → `400 invalid_argument`）；`POST /conversations` 的 `cwd` 原样交给 `session.create`（受 token 权限约束；默认 `<MYCHAT_DATA_ROOT>/workspace`）。
- 未做 `mychat mcp-serve`（P2）、`/admin/...` 以外的管理 API（如强制重启/清理日志）。
- `Idempotency-Key` 缓存、run 事件缓冲、限流窗口均在内存（内核重启后清空）；token/config 持久化于 `mychat_ext` 域。
- `GET /events` 的 WebSocket 仅支持文本帧（无分片重组超过单帧上限的巨型消息按 1009 关闭）；无 permessage-deflate。
- `/ext/v1/models` 的 `contextWindow/maxTokens` 仅在适配器目录提供时出现（当前 `llm.listModels` 只保证 `id/name/inputModalities`）；`listModels` 3 s 超时失败降级为空列表。
- 未在真机 WebView/浏览器跨域场景验证（浏览器需 admin token + allowOrigins，按 03 §6.3）。
- 测试环境：真内核测试仅本机回环（桩 LLM `127.0.0.1:0`），不联网；临时 `DSH_HOME` 在 `os.tmpdir()`，不触碰 `~/.dsh` 或真实用户数据。

## 8. 测试与验收对照

| 验收点（04-waves §5 W6-B） | 证据 |
|---|---|
| 默认不监听 | `extTokens.getState()` `enabled:false/listening:false/port:null`；`netstat` kernel pid 仅 `127.0.0.1:<dshPort>` LISTENING（kernel-test 用例 2） |
| 开启 → 建 token → `GET /ext/v1/health` 200 | kernel-test 用例 2（+ 单测 7/8/9） |
| 错 token 401 | kernel-test 用例 2（`mcx_AAA…` → 401 `unauthorized`）；单测 9/12 |
| 吊销即 401 | kernel-test 用例 2（`extTokens.revokeToken` 后同 token → 401；`mychat_ext.json` 留 `revokedAt`） |
| 关闭后不监听 | kernel-test 用例 4（关闭后旧端口连接被拒、`config.port:null`、netstat 仅 DSH 端口） |
| `openapi.json` 可解析 | kernel-test 用例 2（`openapi:3.1.0`、paths/securitySchemes）；单测 6/19 |
| `sdk/python` 冒烟对本地起服务 `chat()` 成功（桩模型） | kernel-test 用例 3（`sdk/python/mychat_sdk.py` → `chat/chat_text/stream/get_conversation`；桩 `/v1/chat/completions` 收到请求、Bearer vault key） |
| diagnostics 基本往返 | kernel-test 用例 1（ping/kernelStatus/listReports/getReport/saveReport/deleteReport/listLogFiles/tailLogs/reportPanelError/listPanelErrors/clearPanelErrors + `mychat_meta.json` 落盘校验） |
| 权限/限流/关闭状态单测 | `ext-api.test.mjs` 22 条（scope 矩阵、Origin/CORS、限流 429+Retry-After+窗口重置、10MB/413、幂等 24h、SSE 重放/过期、WS 事件过滤、revoke、**DSH 后端适配：notes/todo 查询别名→真实选项名 + `{note,links,backlinks}`/`{note,revisionId}`/`{task,nextTask,alreadyDone}` 解包**） |
| 每包 ≥10 单测 | kernel-ext-api 22；kernel-diagnostics 13 |
| notes/tasks 真服务往返 | kernel-test 用例 5（真 kernel-notes/kernel-todo：`folder`/`tag`/`q` 搜索/`includeDeleted` 过滤与分页；get/update 附加 `links/backlinks/revisionId`；`content`→`contentMd`；`folder` 名→`folderId`（update 支持、create 自动建夹）；软删/`permanent=true`；tasks `project`/`status=a,b`/`hideDone`/`from`/`to`/`tag` 过滤与分页；complete 拆包 + `nextTask`/`alreadyDone`） |

复跑命令：

```bash
node sidecar/build.mjs kernel-ext-api kernel-diagnostics
node --test sidecar/plugins/kernel-ext-api/test/ext-api.test.mjs sidecar/plugins/kernel-diagnostics/test/diagnostics.test.mjs
node scripts/assemble-kernel.mjs --skip-build   # 或完整 node scripts/assemble-kernel.mjs
node --test kernel-tests/w6-ext-api.test.mjs
```
