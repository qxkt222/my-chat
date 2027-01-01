# 脚本系统契约（`@mychat/kernel-scripts` · ns `scripts`）

> 00-FREEZE FC-08 / FR-SCRIPT-1、03 §6.4 的实现契约；owner W6-A。字段/方法/权限词表**只增不改**。
> 实现：`sidecar/plugins/kernel-scripts/src/{core,spec,sandbox,engine,index}.ts`。

## 1. 存储域

| 域 | 布局 | 表 | key → 值 |
|---|---|---|---|
| `mychat_scripts`（#26） | single（`<STORAGE_ROOT>/mychat_scripts.json`） | `scripts` | `scriptId` → `ScriptRecord`（含源码） |
| `mychat_script_storage`（#27） | per-record（`<STORAGE_ROOT>/mychat_script_storage/kv/<key>.json`） | `kv` | `<scriptId>__k(key)` → `{scriptId, key, value, updatedAt}` |
| `mychat_script_logs`（#28） | per-record（`<STORAGE_ROOT>/mychat_script_logs/logs/<key>.json`） | `logs` | `<scriptId>__<seq6>` → `{scriptId, seq, ts, level, message}` |
| `mychat_plugin_audit`（#32，owner kernel-plugins） | per-record | `audit` | `k(auditId)` → `{id, ts, pluginId, action, detail, actor, …}`（本包只写 `permission-deny`） |

- `k(s)`：`[0-9A-Za-z-]` 之外字符 → `_XXXX`（4 位大写十六进制）。`scriptId ∈ /^[a-z0-9][a-z0-9-]{0,63}$/`（不含 `_`，故 `__` 分隔无歧义）。
- 日志环形：每脚本最多 **200** 条（`LIMITS.logRing`），按 `seq` 递增，超出删除最旧；`seq` 持久递增不重用。
- 源码文件（R4 / FC-08）：`v6\files\scripts\<id>\script.json`（manifest）+ `v6\files\scripts\<id>\index.js`（entry，默认 `index.js`）。
  `save` 原子写这两份文件（tmp+rename，尽力而为）；源码同时存于 `mychat_scripts` 记录（`source`，≤256KB），域是权威副本。

**`ScriptRecord`**：`{id, schemaVersion:1, name, version, description, hooks[], declaredPermissions[], permissions[], entry, timeoutMs, enabled, installedAt, updatedAt, sourceBytes, source, command?, events?}`。
`permissions` 是**实际授权集**（`save` 时重置为 manifest 声明的 `declaredPermissions`；`setPermissions` 只能在其内收窄/恢复）。

## 2. 脚本格式与 manifest

```json
{ "schemaVersion": 1, "id": "daily-summary", "name": "回复后自动摘要", "version": "1.0.0",
  "description": "…", "hooks": ["chat.afterResponse"], "permissions": ["llm"],
  "entry": "index.js", "timeoutMs": 2000, "command": "ask", "events": ["task.completed"] }
```

```js
// ESM，default export = 钩子表；hook 名即属性名（command 钩子无点号）
export default {
  async "chat.beforeSend"(ctx, { text }) { return { addContext: "（提示：保持简洁）" }; },
  async "chat.afterResponse"(ctx, { text }) { return { displayText: text.trim() }; },
  async command(ctx) { const r = await ctx.llm.complete({ messages: [{ role: "user", content: ctx.args }] }); ctx.ui.setInput(r.text); },
  async event(ctx, { event, payload }) { /* 副作用 */ },
  async "workflow.step"(ctx, { input, vars }) { return { output: "…" }; },
};
```

- **hooks（5 个，冻结）**：`chat.beforeSend`、`chat.afterResponse`、`command`、`event`、`workflow.step`（`chat.streamChunk` 不做）。
- **command 名**：`command` 字段（`/^[A-Za-z][A-Za-z0-9_-]{0,31}$/`），省略时用 `id`（当 id 合法）；声明 `command` 钩子却给不出合法名字 → `scripts/invalid-input`。
- **`events`**（可选）：`event` 钩子的应用事件白名单；省略/空 = 所有 7 个冻结事件。
- **`timeoutMs`**：默认 **2000**，可声明到 **10000**（下限 50）；超出 → `scripts/invalid-input`。
- **源码约束**：必须含 `export default`（转成 `globalThis.__mychat_default__ = …` 后在 vm 中执行）；允许行首 `export const/let/var/function/async function/class`（去 `export` 关键字）；
  其他 `export` 形式（`export { … }`、`export *`、具名 re-export）→ `scripts/invalid-source`。源码 >256KB → `scripts/invalid-input`。

## 3. 权限词表（03 §6.4，闭集只增）

| permission | 允许的 ctx 能力 | 等级提示 |
|---|---|---|
| `llm` | `ctx.llm.complete`（/ `ctx.llm.stream`） | 高（出网/计费） |
| `notes.read` | `ctx.notes.get` | 低 |
| `notes.write` | `ctx.notes.create`、`ctx.notes.append` | 中 |
| `todo.write` | `ctx.todo.add` | 中 |
| `storage` | `ctx.storage.get/set/delete/list`（每脚本 256KB） | 低 |
| `ui` | `ctx.ui.notify`、`ctx.ui.setInput`、`ctx.ui.navigate` | 中（写回输入框/导航） |
| `net:fetch:<origin>` | `ctx.http.fetch` 仅限该 origin（`scheme://host[:port]`，无路径/查询/凭据；`http` 仅回环；规范化小写） | 高（出网） |

- 未声明（或已被 `setPermissions` 撤销）而调用 → 该 RPC 被拒，抛给脚本的 `Error.code = "scripts/permission-denied"`；
  同时写审计：`mychat_plugin_audit` `action:"permission-deny"`，`pluginId:"script:<scriptId>"`，`detail:{capability, hook, message}`，`actor:"system"`，`ts` ISO-8601。
  写审计优先 `ctx.get('plugins').recordAudit({pluginId, action, detail, actor})`（W6-C kernel-plugins）；缺失/失败时退回自行借用或打开 `mychat_plugin_audit` 域写入（record 另带 `id:"script-<rand>"`、`scriptId`）。
- **授权顺序**：先查权限再做任何副作用；被拒的调用不会触达下层服务（例如被拒的 `ctx.llm.complete` 不会发出模型请求）。

## 4. 运行时（FR-SCRIPT-1）

- **每次调用新建隔离上下文**：一个全新 `worker_threads.Worker`（`eval:true`，`resourceLimits.maxOldGenerationSizeMb = 64`）+ 全新 `node:vm` 上下文
  （`codeGeneration: {strings:false, wasm:false}`）。模块级状态不跨调用保留；状态走 `ctx.storage`。
- **可用全局（白名单）**：`console.log/info/debug/warn/error`（→ `ctx.log`）、`setTimeout/clearTimeout`（受控：延迟钳制 0..10s，调用结束统一清理）、
  `URL`、`URLSearchParams`、`TextEncoder`、`TextDecoder`、`structuredClone`、`crypto`（WebCrypto，含 `subtle`）、`fetch`（= `ctx.http.fetch` 桥，受权限）、
  `atob`、`btoa`、`performance.now()`、`ctx`。
- **不可用**：`require`、`import`/动态 `import()`（`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`）、`process`、`Buffer`、`global`、`module`、`fs`、`child_process`、`eval`/`new Function`（`EvalError`）。
- **限额**（`LIMITS`）：超时 2s 默认 / 10s 最大（主线程计时，到点 `worker.terminate()`，错误码 `scripts/timeout`）；堆 64MB（超限 `ERR_WORKER_OUT_OF_MEMORY` → `scripts/memory-limit`）；
  存储 256KB/脚本（`scripts/storage-limit`）；`addContext` / `ui.setInput` ≤8KB；钩子返回值 / command 文本 / `workflow.step` 输出 ≤64KB；日志环 200 条/脚本（单次最多记录 200 条、每条 ≤2000 字符）。
- **取消**：`cancelRun(runId)`（或内部传入 AbortSignal）→ 向 worker 发 `abort`（`ctx.signal.aborted` 变 true，且 `signal.addEventListener('abort', fn)` 可用）；
  脚本若 300ms 宽限内未结束 → terminate，错误码 `scripts/cancelled`（合作式响应则正常返回，结果 `cancelled:true`）。
- **降级**：任何钩子失败/超时/取消/被拒都不会抛给主流程；`chat.*`/`event` 钩子降级为「跳过 + 写脚本日志」，错误行以 `[code] message` 记入日志环。
- **ctx API**（worker 内调用 → postMessage → 主线程鉴权执行）：

| API | 说明 |
|---|---|
| `ctx.hook` / `ctx.input` / `ctx.vars` / `ctx.args` / `ctx.session` | 只读上下文（`ctx.session = {id?, title?}` 或 null） |
| `ctx.log(...args)` / `console.*` | 写脚本日志（level: info/debug/warn/error；对象 JSON 化；≤2000 字符） |
| `ctx.signal` | `{aborted, addEventListener('abort', fn), removeEventListener}` |
| `ctx.llm.complete({messages:[{role:'system'\|'user'\|'assistant', content}], system?, model?, maxTokens?})` | → `{text, usage?, provider, model}`；`model` 可为 `{provider, model}`、`"provider/model"`、仅模型名（配 primary provider）或省略（读 `mychat_models.defaults.default`）；经 DSH `llm.prepareCall` |
| `ctx.llm.stream(opts)` | 兼容垫片：`async function*`，先把 `complete` 结果作为单个 `{text, done:false}` 产出再 `{text:'', done:true}`（P1 未做真流式） |
| `ctx.notes.get(id)` / `ctx.notes.create(input)` / `ctx.notes.append(target, text, options?)` | 调 kernel-notes（W6-D：`create({title, content, folder?})`、`append(noteIdOrTitle, text, {create?, title?, folder?})`、`get(id)`） |
| `ctx.todo.add(input)` | 调 kernel-todo `create({title, notesMd?, dueAt?, priority?, projectId?, tags?})` |
| `ctx.storage.get(key)` / `set(key, value)` / `delete(key)` / `list()` | 每脚本 KV（值需 JSON 可序列化；key ≤256 字符） |
| `ctx.http.fetch(url, {method?, headers?, body?})` | 仅声明 origin；https 或回环 http；15s 超时；响应体 ≤1MB；返回 `{status, ok, headers, body}` |
| `ctx.ui.notify(message)` | 记录通知 + 发 cordis `mychat/notify {title:<脚本名>, body, source:'script', scriptId}` |
| `ctx.ui.setInput(text)` | 记录 `inputText`（≤8KB）并出现在 `run`/`invoke` 结果中；发 `mychat/script-set-input {scriptId, text}` |
| `ctx.ui.navigate(panelId, params?)` | 记录导航并出现在结果中；发 `mychat/script-navigate {scriptId, panelId, params}` |

## 5. 钩子分发（built-in）

| hook | 触发（kernel 内） | input | 返回/合并 |
|---|---|---|---|
| `chat.beforeSend` | `agent/pre-step`（prepend，瀑布）：`next()` 之后检查本轮认领的用户消息（`role:'user'` 且 `source.kind` 为 `user` 或缺省） | `{sessionId, text, attachments?, meta?}`（`text` 截断 16KB 传给脚本） | 每个 enabled 且声明该 hook 的脚本按安装顺序运行；`{text?}`：最后一个非空值替换用户消息的文本块（非文本块/附件保留，消息 id 等不变）；`{addContext?}`：各脚本值按 `\n\n` 拼接并截到 **8KB**，作为**新增**一条 snapshot user 消息（`source.kind='mychat-script'`, `form:'snapshot'`, `sections`, `scriptIds`, `bytes`）追加在决策消息末尾。原始用户消息不被修改（除非显式返回 `text`）。异常/超时/拒绝 → 跳过该脚本。 |
| `chat.afterResponse` | `session/event` 的 `assistant/message`（助手消息落日志后） | `{sessionId, messageId, text, usage}` | 汇总最后一个非空 `{displayText?}`（≤64KB）；发 `mychat/script-after-response {sessionId, messageId, displayText, scriptId}`（展示层变换，不改日志）。异步执行，不阻塞 agent loop。 |
| `command` | `scripts/invoke(name, args, sessionId)`（壳的 `/命令` / 命令面板 / 测试台） | `{args, sessionId}`（`ctx.args` 同 `args`） | 脚本返回值：字符串或 `{text?}` → 结果 `text`；`ctx.ui.setInput` 的文本 → 结果 `inputText`；`notifications`、`navigations`、`logs` 同返回。只匹配 enabled 且 `commandNameOf(record) === name` 的脚本。 |
| `event` | cordis `mychat/app-event` 与 7 个点号事件（同 payload 对象 250ms 去重）；`events` 白名单过滤 | `{event, payload}` | 副作用；异常吞掉写日志。 |
| `workflow.step` | `ctx.get('scripts').runWorkflowStep(scriptId, input, {vars,…})`（kernel-workflows `script.run` 步骤） | `{input, vars}` | 返回 `{ok, output?(≤64KB 字符串), error?, runId?, scriptId}`；脚本须 enabled 且声明 `workflow.step`；`{output}` 非字符串则 JSON 化；超 64KB → `ok:false`。 |

## 6. Remote 接口（wire：`POST /api/scripts/<method>`；参数名即类方法形参名）

| wire | 方法（`ctx.get('scripts')` 同名可调） | 参数（wire args） | 返回 |
|---|---|---|---|
| `scripts/ping` | `ping()` | — | `{pong, namespace:'scripts', package, stub:false, implemented:true, hooks[5]}` |
| `scripts/list` | `listScripts()` | — | `{scripts: ScriptView[]（无 source，含 hasSource）, total, hooks[5], permissions[词表], limits}` |
| `scripts/get` | `getScript(id)` | `id` | `{script}`（含 `source`）；不存在 → `scripts/not-found` |
| `scripts/save` | `saveScript(input)` | `input` = `{manifest:{schemaVersion:1,id?,name,version,description?,hooks,permissions,entry?,timeoutMs?,command?,events?,enabled?}, source}` 或扁平同名字段 | `{script, created}`；更新时省略 `source` 保留旧源码；校验码 `scripts/invalid-input` / `scripts/invalid-permission` / `scripts/invalid-source` |
| `scripts/delete` | `deleteScript(id)` | `id` | `{deleted:true}`（删记录、`v6/files/scripts/<id>/`、该脚本 KV 与日志） |
| `scripts/setEnabled` | `setScriptEnabled(id, enabled)` | `id`, `enabled` | `{script}` |
| `scripts/setPermissions` | `setScriptPermissions(id, permissions)` | `id`, `permissions[]` | `{script}`；超出 manifest 声明 → `scripts/invalid-permission` |
| `scripts/run` | `runScript(id, hook, input, options)`（测试台；即使脚本 disabled 也可运行；hook 必须在 manifest `hooks` 内） | `id`, `hook`, `input`, `options`（`null` \| `{vars?}`） | `ScriptRunResult`（§7）；hook 未声明 → `scripts/hook-not-declared` |
| `scripts/invoke` | `invokeCommand(name, args, sessionId)` | `name`, `args`, `sessionId`（`null` 允许） | `{found:false, name}` 或 `{found:true, scriptId, runId, ok, value?, text?, error?, inputText, notifications[], navigations[], logs[], durationMs}` |
| `scripts/cancelRun` | `cancelRun(runId)` | `runId` | `{cancelled: boolean}` |
| `scripts/logs` | `listLogs(id, options)` | `id`, `options`（`null` \| `{limit?1..200}`） | `{logs: [{scriptId, seq, ts, level, message}]（按 seq 升序，取最新 limit 条）, total, ring:200}` |
| `scripts/clearLogs` | `clearLogs(id)` | `id` | `{cleared: number}` |
| `scripts/storageList` | `storageSnapshot(id)` | `id` | `{entries: [{key, size}], bytes, limit:262144}` |
| `scripts/storageGet` | `storageGet(id, key)` | `id`, `key` | `{value, found}` |
| `scripts/listHooks` | `listHooks()` | — | `{hooks[5], limits}` |
| `scripts/templates` | `templates()` | — | `{templates: [{id, name, description, hooks, permissions, timeoutMs, source, command?}]}`（4 个：beforeSend 注入 / command 调 LLM / afterResponse 后处理 / workflow.step） |

**`ScriptRunResult`**（`scripts/run` 返回值；`invoke` 为精简视图）：
`{ok, scriptId, hook, runId /*srun-…*/, value, output, logs:[{level, message, ts}], notifications[], inputText, navigations[], denied[] /*被拒能力*/, error?:{code, message}, durationMs, timedOut, cancelled, missingHook?}`。
`output`：`value` 为字符串 → 本身；对象 `{output}`/`{text}` 字符串 → 该字段；否则 JSON。

**错误码**：`scripts/not-found`、`scripts/invalid-input`、`scripts/invalid-permission`、`scripts/invalid-source`、`scripts/hook-not-declared`、`scripts/permission-denied`、
`scripts/storage-limit`、`scripts/timeout`、`scripts/memory-limit`、`scripts/cancelled`、`scripts/http-denied`、`scripts/service-unavailable`、`scripts/llm-unavailable`、`scripts/worker-exit`，以及 `-failed` 兜底码。

**插件 config**：`{ now?, dataRoot?, defaultTimeoutMs?, memoryMb?, fetchImpl?, defaultModel?, hooks?: {beforeSend?, afterResponse?, events?} }`（`hooks.*: false` 可关闭对应分发，测试用）。

## 7. 跨包约定（已对齐）

- **审计（W6-C kernel-plugins）**：域 `mychat_plugin_audit`，表 `audit`，记录 `{id, ts(ISO), pluginId, action, detail, actor}`；本包优先 `ctx.get('plugins').recordAudit(payload)`，退回借用/自行打开写入同形记录（加 `scriptId`）。实测在真内核中记录经 kernel-plugins 写入并落盘。
- **notes/todo（W6-D）**：见 §4 表（`create/append/get`、`create/list/complete`）。
- **脚本存储/日志给 UI（W8-H 插件面板「脚本」tab）**：`scripts/{list,get,save,delete,setEnabled,setPermissions,run,invoke,cancelRun,logs,clearLogs,storageList,storageGet,listHooks,templates}`；事件 `mychat/notify`（toast）、`mychat/script-set-input`（写回输入框）、`mychat/script-navigate`、`mychat/script-after-response`（展示层变换）。
- **kernel-workflows**：`ctx.get('scripts').runWorkflowStep(scriptId, input, vars)`；事件钩子走 `mychat/app-event` + 7 个点号事件（与 workflows 相同的两通道去重）。
- **kernel-companion（W6-F）**：`ctx.emit('companion.mood_logged', payload)` 点号通道已确认可用。

## 8. 测试

- 单测（20 条）：`node --test sidecar/plugins/kernel-scripts/test/scripts.test.mjs`（真实 cordis + dsh-storage-domain + 真实 worker/vm 沙箱；本地回环 HTTP 桩；无外网）。
  覆盖：词表/限额/manifest 校验、CRUD+文件落盘、beforeSend 8KB 截断与 pre-step 注入/改文、afterResponse displayText、command+llm+setInput+权限拒绝与审计（recordAudit 与 fallback 域两种路径）、notes/todo 桥、storage 256KB 配额与持久、http.fetch origin 白名单与 1MB 截断、沙箱逃逸（process/require/eval/import 阻断、每调用新上下文）、死循环超时且内核仍响应、64MB 内存上限（`scripts/memory-limit`）、取消（合作/强杀）、日志环 200、event 钩子去重与 events 白名单、workflow.step 64KB 限制、Remote 表面积、templates 合法。
- 内核集成：`kernel-tests/w6-workflows-scripts.test.mjs` 的 ⑤⑥⑦⑧（真内核：beforeSend 上下文进入桩模型请求且原消息完整、afterResponse→storage、command→桩 LLM→setInput、script.run 步骤、死循环 500ms 终止期间 RPC 仍响应、未声明能力被拒并在 `mychat_plugin_audit` 落 `permission-deny` 记录、重启后脚本/存储/日志保留、无 `.credentials.yaml`、vault canary 不出现在 stdout/stderr）。

## 9. 已知边界 / 未验证

- `ctx.llm.stream` 仅为兼容垫片（非真流式，P1）。
- 脚本源码的 `export` 改写基于正则（`export default` 必须出现一次；字符串/注释里出现 `export default` 字样可能被误替换——文档约束脚本使用标准 `export default {…}` 形态）。
- `--experimental-vm-modules` 未启用：不使用 `vm.SourceTextModule`；因此不支持多文件脚本/相对 import（设计即「不装依赖」）。
- 内存上限测试用 `memoryMb: 32` 验证机制（生产默认 64）；64MB 下的具体 OOM 阈值未逐一实测。
- UI 的权限确认弹窗（三级）与 CodeMirror 编辑器属 W8-H 前端，不在本包；本包提供权限词表、limits 与模板数据。
