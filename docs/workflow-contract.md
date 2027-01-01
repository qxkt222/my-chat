# 自动化工作流契约（`@mychat/kernel-workflows` · ns `workflows`）

> 00-FREEZE FC-07 / FR-FLOW-1、03 §6.2 的实现契约；owner W6-A。字段/方法/事件名**只增不改**；
> 变更规则见 00-FREEZE §9「只增」条款。实现：`sidecar/plugins/kernel-workflows/src/{core,spec,engine,index}.ts`。

## 1. 存储域 `mychat_workflows`（per-record）

| 表 | key | 值 | 说明 |
|---|---|---|---|
| `workflows` | `k(workflowId)` | `Workflow`（见 §2） | 工作流定义；`.passthrough()` 只增 |
| `runs` | `k(workflowId)__k(runId)` | `Run`（见 §2） | 每次运行一条；每工作流滚动保留最新 **200** 条（`LIMITS.maxRunsPerWorkflow`，可在插件 config 覆盖用于测试） |
| global | — | `{schemaVersion: 1, outboundDomains: string[]}` | `http.request` 的 `net:outbound` 白名单（FR-FLOW-1） |

`k(s)` 为 `_XXXX` 转义（`[0-9A-Za-z-]` 之外的字符 → `_` + 4 位大写十六进制），与 dsh-storage-json per-record
安全 key `/^[a-zA-Z0-9_-]+$/` 及 kernel-migrate / kernel-characters 约定一致。落盘示例：
`<DSH_HOME>/data/mychat_workflows/runs/wf-xxx__run-yyy.json` = `{version:1, record: Run}`。

## 2. 数据模型（FC-07 冻结）

```ts
type Trigger =
  | { kind: "schedule"; timing: ScheduleTiming; target?: ScheduleTarget }   // 委托 dsh-schedule（§4）
  | { kind: "manual" }
  | { kind: "event"; event: AppEventName; filter?: Record<string, string> }
  | { kind: "app-start" }
  | { kind: "inbox"; dir: string }       // 默认 "workflows/inbox/<wfId>"，必须位于 workflows/inbox/ 之下

interface Workflow { id: string; name: string; description?: string; enabled: boolean;
  trigger: Trigger; steps: Step[]; variables?: Record<string,string>;
  createdAt: number; updatedAt: number; scheduleId?: string; lastRun?: RunSummary; }

interface Step { id: string; name?: string; type: StepType; config: Record<string, unknown>;
  continueOnError?: boolean; when?: string; }

type StepType = "agent.prompt" | "tool.call" | "llm.transform" | "http.request"
  | "notes.append" | "notes.create" | "todo.add" | "todo.complete" | "rss.digest"
  | "notify" | "script.run" | "delay" | "run.workflow";

interface Run { id: string; workflowId: string; workflowName?: string; trigger: { kind: string; at: number; payload?: unknown };
  status: "queued"|"running"|"succeeded"|"failed"|"cancelled"|"skipped";
  startedAt: number; finishedAt?: number;
  steps: { stepId: string; status: "pending"|"running"|"succeeded"|"failed"|"skipped";
           output?: string; error?: string; startedAt?: number; finishedAt?: number; sessionId?: string; refs?: object }[]; }

interface RunSummary { runId: string; status: Run["status"]; startedAt: number; finishedAt: number|null; triggerKind: string }

// ScheduleTiming（与 dsh-schedule `validateTiming` 同构，严格键集）：
{ kind: "after", after_seconds: number /*>0 整数*/ }
{ kind: "at", at: string | { date, time, time_zone } }
{ kind: "every", every_seconds: number /*>=60 整数*/ }
{ kind: "daily", daily: { time: "HH:mm[:ss[.SSS]]", time_zone: string } }
{ kind: "weekly", weekly: { time, time_zone, weekdays: number[] /*1..7*/ } }
{ kind: "cron", cron: { expression: "<5 段 cron>", time_zone: string } }
{ kind: "rrule", rrule: { ... } }
// ScheduleTarget: { kind:"new_once"|"new", create?: { destination?, agentPreset? } } | { kind:"session", sessionId }
```

- **ID 规则**：`workflowId` / `runId` 匹配 `/^[a-z0-9][a-z0-9-]{0,63}$/`（`create` 省略时自动生成 `wf-<ts36>-<rand>`）；
  `stepId` 匹配 `/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/`（`id` 省略时自动 `step-1…`），同工作流内唯一。
- **事件名 7 个（冻结）**：`task.completed`、`task.created`、`note.saved`、`rss.items.fetched`、
  `session.finished`、`companion.mood_logged`、`app.start`。`event` 触发器只接受这 7 个名字（未知 → `workflows/invalid-trigger`）。
- **限额**：name ≤200、description ≤4000、steps 1..50、variables ≤100 键（名 `/^[A-Za-z_][A-Za-z0-9_]{0,63}$/`，值 ≤32KB 字符串）、
  单步 output 落库截断 256KB、outboundDomains ≤200、inbox 单文件读取 ≤1MB、`run.workflow` 嵌套深度 ≤4。

## 3. 模板与 `when`（无 eval）

- **模板**：`{{path}}` 取值 + 字符串化（缺失 → 空串；对象/数组 → JSON；**只读自有属性**，
  `{{constructor}}` / `{{__proto__}}` / `{{toString}}` → 空串）。`{{1+1}}`、`{{process.exit(1)}}` 等含非法字符的占位符原样保留，绝不求值。
- **可用变量（scope）**：
  - `trigger.kind`、`trigger.at`、`trigger.payload...`（事件触发时为 `{event, payload}`；日程触发时 `{scheduleId?}`；inbox 触发时 `{file, name, path, content}`；`run` RPC 可传任意 `payload`）
  - `steps.<stepId>.output`、`steps.<stepId>.status`、`steps.<stepId>.refs.<k>`、`steps.<stepId>.sessionId`（仅 agent.prompt）
  - `vars.<name>`（工作流 `variables`，其值本身也会先渲染）
  - `date`（本地 `YYYY-MM-DD`）、`now`（ISO 时间）、`workflow.id|name|description`
- **`when`**（步骤可选）：`&&` 连接的若干原子，每个原子 `path` 或 `path <op> literal`；`op ∈ == != contains startsWith endsWith > < >= <=`；
  `literal` 为 `'…'`/`"…"`/数字/`true`/`false`/`null`；支持前缀 `!` 取反；最多 8 个原子、500 字符。解析失败在保存时拒绝（`workflows/invalid-when`）；求值假 → 该步 `skipped`。
- 各步骤只对指定字段渲染：`agent.prompt.prompt`、`llm.transform.prompt|input`、`tool.call.args`（递归所有字符串）、`notify.title|body`、
  `notes.create.title|content|folder`、`notes.append.content|noteId|title|folder`、`todo.add.title|notesMd|dueAt|projectId|tags[]`、
  `todo.complete.taskId|title`、`http.request.url|headers.*|body`、`script.run.input`、`delay.until`、`rss.digest.feedIds[]`、`run.workflow.workflowId`。

## 4. 触发器语义

| kind | 行为 |
|---|---|
| `manual` | 仅通过 `workflows/run` / `runWorkflow()` 触发 |
| `schedule` | **委托 DSH `schedule` 服务**（`ctx.get('schedule')`，`@deepseek-ai/dsh-schedule`）。create/update 且在 `enabled` 时调用 `schedule.create({title: <name≤80>, prompt: "[mychat-workflow-run] workflowId=<wfId>", timing, target})`，把返回的 `record.id` 存进 `workflow.scheduleId`；默认 `target = {kind:'new_once', create:{agentPreset:'minimal'}}`（插件 config `scheduleSessionPreset` 可改）。禁用/删除/改 trigger → `schedule.edit({id, action:'delete'})`；重新启用 → 新建任务（新 `scheduleId`）；改名等无关更新不重排。`armSchedule` 失败 → `workflows/schedule-failed` / `workflows/invalid-trigger`（若此前有旧任务会尽力回滚重挂）。 |
| schedule 到点 | dsh-schedule 把 `prompt` 套上其固定外框（`[SCHEDULE REMINDER] … reminder_prompt_json: "[mychat-workflow-run] workflowId=…"`，或 `[SCHEDULE REMINDER BATCH] … reminders_json`）作为 `source.kind='schedule'` 的用户消息投递到目标会话。kernel-workflows 的 `agent/pre-step`（prepend）识别外框内的标记 → 后台启动对应工作流 Run（`trigger.kind='schedule'`，`payload.scheduleId`）→ 返回 `{kind:'reject'}`，标记回合**不调用 LLM**（`turn/end` 记为 `blocked`；监听 `session.finished` 且无过滤的工作流也会看到该 `blocked` 回合）。**不带标记的日程提醒（todo/companion 自己创建的）原样放行**。 |
| `event` | 订阅两条通道：cordis `mychat/app-event`（`{name, payload, at?}`）与 7 个点号事件（`ctx.on('task.completed', …)`）；同一 payload 对象在 250ms 内只触发一次（防双发）。`filter` 对 payload 顶层字段做字符串完全匹配（子集）。触发时 `trigger.payload = {event: <name>, payload: <原 payload>}`。 |
| `app-start` | kernel 启动后（`Service.init` 之后一个 tick）运行一次所有 enabled 的 `app-start` 工作流；另外任何 `app.start` 应用事件（含 `emitEvent('app.start', …)`）也触发它们。 |
| `inbox` | 轮询 `<MYCHAT_DATA_ROOT>/workflows/inbox/<dir>`（默认 `workflows/inbox/<wfId>`；`dir` 必须是 `workflows/inbox/` 下的相对路径，禁 `..`），每 `inboxPollMs`（默认 250ms）扫描；启用/创建时已有文件为基线不触发；新增或 size/mtime 变化的文件 → 读取（≤1MB）为 `trigger.payload = {file, name, path, content}` 触发一次。 |

**`session.finished` 投影**：kernel 监听 DSH `session/event` 的 `turn/end`，发出 `mychat/app-event`
`{name:'session.finished', payload:{sessionId, status: reason.kind /* completed|error|aborted|blocked|max-tokens */, turn}}`。

**应用事件总线（跨插件约定，W6-B/D/F 已对齐）**：发布 `ctx.emit('mychat/app-event', {name, payload, at})`；
可同时 `ctx.emit(name, payload)`（同一 payload 对象，250ms 内去重）；或调用 `ctx.get('workflows').emitAppEvent(name, payload)`。
kernel-scripts 的 `event` hook 订阅同样两通道。

## 5. 执行语义

- **并发**：同一工作流串行 FIFO 队列（后到者排队等待，不并发）；不同工作流并行。
- **顺序**：步骤按数组顺序执行；`when` 假 → `skipped`；步骤失败默认终止（后续步骤 `skipped`，Run `failed`）；
  `continueOnError: true` → 后续继续执行，但只要有步骤 `failed`，Run 最终仍为 `failed`；全部成功/跳过 → `succeeded`。
- **超时**：确定性步骤默认 60s（插件 config `stepTimeoutMs`，测试用）；`agent.prompt` 默认 30 分钟（`config.timeoutMs` 1s..30min）；
  `delay` = 延时 + 30s 宽限；`http.request` = `config.timeoutMs`（默认 30s）+ 5s。超时 → 该步 `failed`，`error = "step timed out after N ms"`。
- **取消**：`workflows/cancel(runId)` / `cancelRun(runId)` → `{cancelled}`；排队中的 Run 直接以 `cancelled` 落库（步骤全 `skipped`）；
  运行中的 Run 中止当前步骤（LLM 流通过信号竞速立即返回；`agent.prompt` 调 `sessionController.cancel({sessionId})`；`delay`/`http` 立即中止），
  当前与剩余步骤 `skipped`，Run `cancelled`。
- **持久化**：Run 结束时 `runs.put`，滚动裁剪至最新 200 条；`workflows` 记录写 `lastRun = RunSummary`（不改 `updatedAt`）。
- **事件**：`workflows/run-finished {runId, workflowId, status}`；`notify` 步骤另发 `mychat/notify {title, body, workflowId, workflowName, runId, stepId, at}`
  并经 host 管道 `mychatHost.notify('mychat.notify', payload)` 通知 Rust（尽力而为）。

## 6. 步骤类型（13 种）

| type | 阶段 | config | 调用的内核接口 | output / refs |
|---|---|---|---|---|
| `llm.transform` | P0 | `prompt`（system 指令，必填）、`input?`（用户内容；省略时用 prompt 作 user 消息）、`provider?`+`model?`（缺省读 `mychat_models.defaults.default` 的 `defaultRoute/defaultModel`；也接受 `"provider/model"` 单字段）、`maxTokens?`（默认 4096） | DSH `llm.prepareCall({provider, model, maxTokens})` → `stream({messages, system?, purpose:'mychat-workflow-llm-transform'})` + `BlockAssembler` | `output` = 文本；`refs = {provider, model, usage?}` |
| `agent.prompt` | P0 | `prompt`（必填）、`preset?`（默认 `mychat-work`）、`model?`（`"provider/model"` 或 `{provider, model}` → `sessionController.selectModel`）、`tools?: {allow?, deny?}`（对 agent scope `tools.restrict` 尽力而为，失败写入 `refs.warnings`）、`target: "new"\|"reuse"`（reuse 必填 `sessionId`，可模板）、`timeoutMs?` | DSH `sessionController.create({agentPreset})` → `.prompt({sessionId, requestId, mode:'queue', content:[{type:'text', text}]}, signal)` → 轮询 `.wait({sessionId, timeoutMs:2000, afterSeq})` 取最新 `assistant/message` 文本；取消时 `.cancel({sessionId})` | `output` = 助手文本；`step.sessionId`；`refs = {sessionId, warnings?}`；模板可用 `{{steps.<id>.sessionId}}` |
| `tool.call` | P0 | `tool`（已注册工具名）、`args`（对象，逐字符串渲染） | DSH `ctx.tools.get(name)` → `entry.execute(args, {name, arguments, signal, callId})`（确定性直调，不走审批）；对象结果序列化为 JSON 字符串 | `output` = 字符串或 JSON；`refs = {tool}` |
| `notify` | P0 | `title`、`body`（至少其一） | cordis `mychat/notify` + host 管道 `mychat.notify` | `output = "title — body"`；`refs = {title, body, notified:true}` |
| `notes.create` | P0 | `title`、`content`、`folder?` | `ctx.get('notes').create({title, content, folder?})`（W6-D kernel-notes） | `output` = noteId；`refs = {noteId, title}` |
| `notes.append` | P0 | `content`（必填）、`title?` 或 `noteId?`（至少其一）、`folder?` | `notes.append(target /*noteId 或 title*/, content, {create:true, title?, folder?})`（找不到则新建） | `output` = noteId；`refs = {noteId, created}` |
| `todo.add` | P0 | `title`（必填）、`notesMd?`、`dueAt?`、`priority?`(0..3)、`projectId?`、`tags?[]` | `ctx.get('todo').create({…})` | `output` = taskId；`refs = {taskId, title}` |
| `todo.complete` | P0 | `taskId?` 或 `title?`（至少其一；按 title 时经 `todo.list({query})` 精确匹配未完成任务） | `todo.complete(taskId)` → `{task, nextTask}` | `output` = taskId；`refs = {taskId, status, nextTaskId}` |
| `http.request` | P1 开关 `httpRequest` | `method?`(GET/POST/PUT/PATCH/DELETE/HEAD)、`url`（必填）、`headers?`、`body?`、`timeoutMs?`(100..120000) | 全局 `fetch`（信号 + 超时 + `redirect:'manual'`），响应体 ≤1MB | `output` = 响应文本；`refs = {status, ok, url, bytes, headers}`（4xx/5xx 仍是步骤成功，由 `when` 依据 `steps.x.refs.status` 判定） |
| `script.run` | P1 开关 `scriptRun` | `scriptId`（必填）、`input?`（模板） | `ctx.get('scripts').runWorkflowStep(scriptId, input, {vars, workflowId, runId, stepId, trigger})` → `{ok, output}` | `output`（≤64KB）；`refs = {scriptId, scriptRunId?}` |
| `delay` | P1 开关 `delay` | `seconds`(0< ≤3600) 或 `until`（ISO/可解析时间，互斥） | 插件内 `setTimeout`（可取消） | `output = "delayed Nms"`；`refs = {ms}` |
| `rss.digest` | P1 开关 `rssDigest` | `feedIds?[]`、`sinceHours?`(0< ≤720)、`markdown?` | `ctx.get('rss').digest({feedIds?, sinceHours?, markdown?})` → `{digest, markdown}` | `output` = markdown；`refs = {digestId?, length}` |
| `run.workflow` | P1 开关 `runWorkflow` | `workflowId`（必填，可模板） | 递归 `enqueueRun`（`trigger.kind='workflow'`，payload `{parentWorkflowId, parentRunId}`）；深度 >4 → `workflows/depth-exceeded`；自调用/环 → `workflows/cycle` | `output` = 子运行最后一个非空步骤 output；`refs = {workflowId, runId, status}`；子运行非 succeeded → 步骤失败 |

> 04-waves 把 `run.workflow` 与 P1 同列（设计表标 P2）：实现为开关 `features.runWorkflow`（默认开）。
> **P1 开关**：插件 config `features.{httpRequest,scriptRun,delay,rssDigest,runWorkflow}` 默认全 `true`；
> `workflows/setGlobal({features})` 可在运行期改；关闭时该步失败 `error` 含 `feature switch`（code `workflows/step-disabled`）。
>
> **`http.request` 白名单（FR-FLOW-1，默认拒绝）**：`url` 主机必须在 `mychat_workflows.global.outboundDomains`
> 中（精确主机或子域，`host === d || host.endsWith('.' + d)`）；只允许 `https:`，`http:` 仅当主机为回环（`127.0.0.1` / `localhost` / `::1`）；
> 不在白名单 → `workflows/outbound-denied`。域名列表由 `workflows/setGlobal({outboundDomains})` 写入（纯小写主机名，无 scheme/端口/路径）。

## 7. Remote 接口（wire：`POST /api/workflows/<method>`；参数名即类方法形参名）

| wire | 方法（`ctx.get('workflows')` 同名可调） | 参数（wire args） | 返回 |
|---|---|---|---|
| `workflows/ping` | `ping()` | — | `{pong, namespace:'workflows', package, stub:false, implemented:true, triggerKinds[5], stepTypes[13], eventNames[7]}` |
| `workflows/list` | `listWorkflows()` | — | `{workflows: Workflow[], total}` |
| `workflows/get` | `getWorkflow(id)` | `id` | `{workflow}`；不存在 → `workflows/not-found` |
| `workflows/create` | `createWorkflow(input)` | `input` | `{workflow}`（校验失败 `workflows/invalid-*`；schedule 挂载失败 `workflows/schedule-*`） |
| `workflows/update` | `updateWorkflow(id, patch)` | `id`, `patch`（部分字段；缺省字段沿用旧值） | `{workflow}` |
| `workflows/delete` | `deleteWorkflow(id)` | `id` | `{deleted:true}`（同时删 schedule 任务、inbox 监视、该工作流全部 runs） |
| `workflows/setEnabled` | `setWorkflowEnabled(id, enabled)` | `id`, `enabled` | `{workflow}` |
| `workflows/run` | `runWorkflow(id, trigger)`（别名 `trigger(id, payload?)`） | `id`, `trigger`（`null` \| kind 字符串 \| `{kind?, payload?}`） | **Run**（等待完成后返回） |
| `workflows/cancel` | `cancelRun(runId)` | `runId` | `{cancelled: boolean}`（未知/已结束 → false） |
| `workflows/runs` | `listRuns(workflowId, options)` | `workflowId`, `options`（`null` \| `{limit?1..500, offset?, status?}`） | `{runs: Run[], total}`（按 `startedAt` 倒序） |
| `workflows/getRun` | `getRun(runId)` | `runId` | `{run: Run \| null}` |
| `workflows/clearRuns` | `clearRuns(workflowId)` | `workflowId` | `{cleared: number}` |
| `workflows/emitEvent` | `emitAppEvent(name, payload)` | `name`, `payload` | `{delivered: number, name}`（同时发往 `mychat/app-event` 与点号事件） |
| `workflows/listEvents` | `listEvents()` | — | `{eventNames[7], triggerKinds[5], stepTypes[13], stepPhases}` |
| `workflows/getGlobal` | `getGlobal()` | — | `{outboundDomains, eventNames, features}` |
| `workflows/setGlobal` | `setGlobal(patch)` | `patch`（`{outboundDomains?, features?}`） | `{outboundDomains, features}` |
| `workflows/previewTemplate` | `previewTemplate(template, scope)` | `template`, `scope` | `{rendered}` |

**错误码**：`workflows/not-found`、`workflows/already-exists`、`workflows/invalid-input`、`workflows/invalid-trigger`、`workflows/invalid-when`、
`workflows/invalid-outbound-domains`、`workflows/schedule-unavailable`、`workflows/schedule-failed`、`workflows/store-unavailable`、
`workflows/outbound-denied`、`workflows/step-disabled`、`workflows/cycle`、`workflows/depth-exceeded`，以及 `-failed` 兜底码。
步骤失败不抛错给 RPC：`run` 正常返回 `status:'failed'` 的 Run，`steps[i].error` 为消息（含上述 code 文字）。

**插件 config**（kernel bundle 行默认 `{}`）：`{ now?, features?, scheduleSessionPreset?, stepTimeoutMs?, inboxPollMs?, maxRunsPerWorkflow?, fetchImpl?, dataRoot?, defaultModel? }`。

## 8. 跨包依赖（已对齐）

- `schedule`：DSH `ScheduleService`（`create/edit/list/run`，见 sidecar/vendor/@deepseek-ai/dsh-schedule）。
- `llm`、`tools`、`sessionController`：DSH 原生服务（`ctx.get`，缺失时该步失败并给出明确错误）。
- `notes` / `todo` / `rss`：W6-D kernel-notes/kernel-todo/kernel-rss 的服务对象（`create/append/get`、`create/list/complete`、`digest`，W6-D 已回执）。
- `scripts`：`ctx.get('scripts').runWorkflowStep(scriptId, input, vars)`（W6-A kernel-scripts，见 docs/script-contract.md）。
- 事件总线：`mychat/app-event` + 7 个点号事件（W6-B ext-api、W6-D、W6-F 共用）。
- 前端调用面（W9-B todo「自动化」tab / dashboard）：`workflows/{list,get,create,update,delete,setEnabled,run,cancel,runs,getRun,clearRuns,emitEvent,listEvents,getGlobal,setGlobal,previewTemplate}`；事件 `mychat/notify`（应用内 toast）、`workflows/run-finished`（cordis 内部事件，前端经 `runs` 轮询）。

## 9. 测试

- 单测（22 条）：`node --test sidecar/plugins/kernel-workflows/test/workflows.test.mjs`（真实 cordis + dsh-storage-domain；假 llm/tools/notes/todo/rss/scripts/schedule/sessionController）。
- 内核集成：`kernel-tests/w6-workflows-scripts.test.mjs` 的 ①②③④（真内核 + 本地 http 桩：手动 run、schedule 落库与到点投递、事件触发、session.finished、agent.prompt、tool.call）。

## 10. 已知边界 / 未验证

- `dsh-schedule` 的 `rrule` 字段细节原样透传给 `schedule.create`，由 dsh-schedule 校验（本包只校验其为对象）；非法 rrule 由 `armSchedule` 失败上报 `workflows/schedule-failed`。
- `agent.prompt` 的 `tools allow/deny` 仅对存活 agent 的 scope 调 `tools.restrict`（尽力而为；工作流新建的 minimal/tool 会话可被限制，失败写入 `refs.warnings`，不阻断步骤）。
- `agent.prompt` 取「最新一条含文本的 `assistant/message`」作为输出；纯工具调用且无文本的回合输出空串。
- `notify` 的「系统通知」由 Rust/壳消费 `mychat.notify` 事件决定；kernel 测试只断言事件发出与步骤输出。
- inbox 使用轮询（默认 250ms）而非 `fs.watch`（Windows 上更稳定；测试可注入 `inboxPollMs`）。
