# my-chat 0.6.0 迁移契约（frozen）

> 适用范围：`v0.5.0` 旧数据（`%APPDATA%\com.my-chat\`：sled 19 棵树 + 磁盘 JSON 目录 + localStorage 24 类键 + DPAPI 密文）
> 全量迁移到 `v6\` 的全部冻结接口、判据与已知边界。
>
> 来源（契约以设计冻结稿为准，本文件只做**落盘摘录 + 已裁决实现边界的登记**，不改语义）：
> - `design/00-FREEZE.md` §3.2（host RPC 管道）、§4（凭据 FR-CRED-1..7）、§5（数据 C1–C7 与 §5.1 33 域终稿表）、§8.3（`v6_*` 命令）、§10.2（门禁）
> - `design/02-data-migration.md` §5–§8（C1–C7 原文、D1–D6 判据、§7 执行器、§11 测试）
> - `reports/W4-A-rust-vault-migration.md`（Rust 侧实现要点与冻结偏差）、`reports/W4-B-kernel-credentials-migrate.md`（Node CLI / credentials 实现要点）、`reports/W4-C-fixtures-tests.md`（合成 fixture 与集成断言）
> - `reports/W3-fix-storage-json.md`（vendored per-record 加载器 EMFILE 补丁）
> - 测试与运行说明：**[`tests/README.md`](../tests/README.md)**（fixture 覆盖、断言↔判据对照、怎么跑、前置依赖）
> - 相邻文档：`docs/kernel-protocol.md`（sidecar↔Rust 管道与内核协议）

---

## 1. C1 · 数据根与路径（frozen）

| 名称 | 值 |
|---|---|
| `OLD_ROOT` | `%APPDATA%\com.my-chat\`（**只读**；唯一例外 `components\` 由 0.6.0 共享复用）。Tauri identifier 保持 `com.my-chat.app`，旧 WebView2 localStorage 因而仍可读 |
| `NEW_ROOT` | `%APPDATA%\com.my-chat\v6\` |
| `DSH_HOME` | `v6\dsh-home`（`DSH_AGENTS_HOME=v6\dsh-home\agents`） |
| `SESSIONS_ROOT` | `v6\dsh-home\sessions` |
| `STORAGE_ROOT` | `v6\dsh-home\data` |
| `ATTACH_ROOT` | `v6\dsh-home\attachments` |
| `VAULT` | `v6\secrets\vault.json` |
| `FILES_ROOT` | `v6\files` |
| `MIG_ROOT` | `v6\migration` |
| 其它 | `v6\workspace`、`v6\logs`、`v6\reports`、`v6\updates`、`v6\backups`、`v6\settings\ui-kv.json` |

- 迁移期间旧根**逐字节不变**（含 `sled_db\db`、`sled_db\conf`、`sled_db\snap.*`）：旧 sled 一律先整体复制到 `%TEMP%\my-chat-sled-snap-<pid>-<uuid>` 再打开副本（sled 0.34 打开即做恢复并重写 `snap.*`/建 `blobs\`，直接打开会改旧根字节）。代价：preflight / dump / verify / 指纹各复制一次（真机大库有数次线性拷贝耗时，W10 性能演练可评估合并，未优化）。
- 回滚只改 `v6\` 的名字，不动旧根（见 §7.3）。

---

## 2. C5 · 凭据契约（frozen；FR-CRED-1..7）

### 2.1 vault 文件（FR-CRED-1）

`v6\secrets\vault.json`：

```json
{
  "v": 1,
  "scope": "dpapi-user",
  "entries": { "<REF>": { "ct": "<base64 DPAPI blob>", "k": "model-key|setting|mcp-env|template-key|route-key", "src": "可选来源标识" } },
  "records": { "<key>": { "ct": "<base64 DPAPI blob>" } }
}
```

- `ct = base64(CryptProtectData(utf8(value)))`（`UI_FORBIDDEN`、当前用户、无熵，经 `platform::protect`）。
- 原子写：同目录 `.vault.json.tmp-<pid>-<uuid>` → `fsync` → `rename`；失败回滚内存态并清临时文件。
- 载入校验 `v/scope`；损坏/版本不符 → 报错且**不覆盖**。
- 错误/`Debug` 输出永不含值或密文。`records` 存整条 JSON 字符串（`CredentialKey` 空间，由 `kernel-credentials` 读写）。

### 2.2 引用名（FR-CRED-2 / R18）

- 形态：`MYCHAT_MODEL_<ROUTE>`、`MYCHAT_TPL_<ADAPTER>`、`MYCHAT_SETTING_<KEY>`、`MYCHAT_MCP_<ID>_<VAR>`；正则 `^MYCHAT_(MODEL|TPL|SETTING|MCP)_[A-Z0-9_]+$`，长度 ≤ 64；超长/冲突追加 `_<sha1[:6] 大写>`。
- `routeId = mc-<slug(name)>-<sha1(name)[:6]>`（slug：小写 ASCII 字母数字，其它→`-`，折叠/去首尾，空→`model`，≤32）。
- `sanitize`：非 `[A-Za-z0-9]`→`_`、折叠/去首尾。冲突消解：同 `src` 幂等复用、异 `src` 加后缀（上限 16 次）。
- 迁移阶段的敏感值在 staging 中**一律**以占位串 `@@secret:<REF>` 出现；Node 迁移器只见占位符，从不见明文。

### 2.3 CredentialProvider（FR-CRED-3；`@mychat/kernel-credentials`）

- 替换 `dsh-credentials-local`（不挂载后者）。实现 `ctx.credentials` 全接口：`resolve/describe/set/unset` + `readRecord/describeRecord/listRecords/modifyRecord/deleteRecord`；提交后发 `credentials/reference-updated` / `credentials/record-updated`。
- 全部经 `@mychat/dsh-host` 的**进程级 NDJSON 管道**（`mychat-req/mychat-res`）调用 Rust `vault.*`；**不缓存**（每次 `resolve` 实时取）；`describe` 永不回值（`configured` + `masked`：≥8 字符 `••••`+末 4 位，否则 `••••`）。
- 对端不可用（`vault/unavailable`/`host/timeout`/`host/closed`/`pipe.closed`；首访探测超时 `MYCHAT_CREDENTIALS_PROBE_TIMEOUT_MS` 默认 600ms）→ **仅限此情形** records 落进程内 `MemoryRecords`、引用一律未配置（保证内核冒烟与 `real_kernel_smoke` 能启动）；写操作抛 `vault is unavailable`。
- 无 `vault.resolve` Tauri 命令（不暴露给前端）。

### 2.4 管道方法（FREEZE §3.2，frozen）

| method | 入参 | 返回 |
|---|---|---|
| `vault.resolve` | `{ref}` | `{value:string\|null}` |
| `vault.describe` | `{ref}` | `{configured:boolean, masked?:string}` |
| `vault.set` / `vault.unset` / `vault.list` | `{ref,value}` / `{ref}` / `{}` | `{}` / `{}` / `[{ref,k}]` |
| `vault.record.get` / `.list` / `.put` / `.delete` | `{key}` / `{}` / `{key,value:string}` / `{key}` | `{value:string\|null}` / `[{key}]` / `{}` / `{}` |
| `kernel.configChanged` | `{reason:'providers'\|'mcp'}` | `{}`（异步：重编译 overlay → 重启 sidecar） |
| `host.call` | `{fn, params}`，白名单 9 个：`components.status` `components.install` `components.start` `components.stop` `voice.transcribe` `tts.speak` `notify` `llama.status` `sd.status` | 同 Tauri 命令语义；非白名单 → `host/forbidden` |

- 错误码：`vault/invalid-ref` `vault/invalid-arguments` `vault/locked` `vault/conflict` `vault/corrupt` `vault/io` `vault/crypto` `vault/unavailable` `rpc/arguments-invalid` `host/unavailable` `host/unsupported` `host/failed` `host/forbidden`。
- `host.call` 具体参数名（W4-A 实现，W5-F/W6-F 按此调用）：`components.install {id,url,sha256}`；`components.start {component:'llama',config}` / `{component:'sdcpp',config}`（config 为 camelCase `LlamaConfig`/`SdConfig`）/ `{component:'whisper'}` → `host/unsupported`；`components.stop {component}`；`voice.transcribe {audioPath|audio_path}`；`tts.speak {text,rate?,volume?,voice?}`（阻塞管道泵直到完成）；`notify {title,body}`；`llama.status {}` / `sd.status {}`。
- `vault.resolve` 的返回值只出现在 sidecar 内存与发往厂商的请求头；不得写日志/域/报告。

### 2.5 禁写面（FR-CRED-6，硬约束）

- **禁止写 `dsh-home/.credentials.yaml` / `~/.dsh/.credentials.yaml` 用户密钥**（`dsh-credentials-local` 不 vendor、不挂载；`kernel-smoke` 与 W4-B 测试断言 `$DSH_HOME` 下无任何 `/credentials/i` 文件）。
- 禁止 env 注入 provider key；禁止写 `$DSH_HOME/agents`、`~/.dsh`；禁止明文进日志/ledger/report/progress/staging/域数据。
- 备份白名单排除 `v6\secrets\`。

---

## 3. C2 / C3 · 数据契约（frozen）

### 3.1 DSH 原生用法（C2）

- 会话：`dsh-session-persistence-jsonl`（root=`SESSIONS_ROOT`，zstd，v4；写前必经 `validateSessionLog`；`create + append + flush + close`）；`workspace` 行不参与迁移会话。
- 附件：`ctx.attachments.saveFile`（知识原文）；角色卡 PNG 走字节拷贝、不入 attachment-local。
- 存储：`dsh-storage-json`（root=`STORAGE_ROOT`）+ `dsh-storage-domain`（backend json）；全部 `mychat_*` 域 `version:1`。
- 凭据：见 §2。

### 3.2 迁移域 16 个（C3；全部 `mychat_` 前缀、`version:1`；域/表名 `^[a-z][a-z0-9_]*$`，per-record 键 `^[a-zA-Z0-9_-]+$`，`k()` 转义）

| # | 域 | 布局 | 表（迁移范围） |
|---|---|---|---|
| 1 | `mychat_meta` | single | （仅 global：schemaVersion/createdAt/completedAt/source/migrationRunId/counts/retiredModules） |
| 2 | `mychat_settings` | single | settings（作用域键原样保留；含 `plain` / `secret{ref,present,locked?}` / `moved{to}` 三类值） |
| 3 | `mychat_models` | single | models, legacy_adapters（`+routes, defaults, auxiliary, runtime` 为 0.6.0 追加新表，不参与迁移往返） |
| 4 | `mychat_chat` | per-record | conversations, projects, bookmarks, conv_kb, quick_replies, prompt_chains + global |
| 5 | `mychat_knowledge` | per-record | bases, documents, chunks + global |
| 6 | `mychat_memory` | per-record | memories + global |
| 7 | `mychat_skills` | single | skills |
| 8 | `mychat_mcp` | single | servers, policies, grants, audit, lite_tools |
| 9 | `mychat_teams` | single | teams, messages（`+agentTeams` 新表） |
| 10 | `mychat_draw` | single | history（仅旧数据权威；新绘图入 gallery，R15） |
| 11 | `mychat_tavern` | per-record | conversations, lorebooks, personas + global |
| 12 | `mychat_sim` | per-record | conversations + global |
| 13 | `mychat_games` | single | scores, saves, keybinds + global |
| 14 | `mychat_plugins` | single | plugins, legacy_v1, kv |
| 15 | `mychat_prefs` | single | prefs |
| 16 | `mychat_legacy` | per-record | records（**全量 raw 归档**：全部 sled 行 + 全部 localStorage 键 + manifest 中旧根文本文件；键 = `k(ns+'/'+oldKey)`，超长以 `_007E+sha1[:10]` 截断） |

> 其余 17 个新增域（`mychat_shell` … `mychat_characters`，0.6.0 运行期写入、无迁移负担）见 `design/00-FREEZE.md` §5.1 B 表（共 33 域）。`mychat_characters` 等新域本轮**不写**。

### 3.3 关键形状（实现已对齐 `tests/README.md`）

- `mychat_chat` 是 **per-record** 域（无 `mychat_chat.json`；`conversations/<k(sessionId)>.json`、`projects/<项目名>.json = {name, order, members:[convId…]}`、`bookmarks/…`、`conv_kb/…`、`quick_replies/…`、`prompt_chains/…`、`global.json`）。`projects[].members` 保留源 map 插入序（含无会话记录的孤儿 convId），D2 由它精确往返。
- single 域表键同样走 `k()` 转义（如 `mychat_settings` 的 `active_model#chat` → `active_005Fmodel` 形式）；per-record 记录文件为 `{"version":1,"record":…}\n`。
- `mychat_games.saves[gameId] = {state: <旧存档值>}`、`keybinds[gameId] = {binds: <旧 {action:string[]}>}`、`scores` 裸 `{best,plays,updatedAt}`。
- `mychat_knowledge`：`bases/documents/chunks` 按旧键原样搬运（不重切块）；文档正文 `ctx.attachments.saveFile`；`embedding = {encoding:'f32le-b64', dim, data}`（keyword 256 维 / openai 384 维）。
- `mychat_legacy.records` 的写入/读取在 kernel-migrate 内走**直读直写**（每记录一文件，恒定 1 个句柄），不经 `dsh-storage-json` 的整表加载（见 §9.5）。
- 敏感值占位串恒为 `@@secret:<REF>`（REF 判定语法放宽为 `[A-Za-z_][A-Za-z0-9_.-]*` 以兼容合成 fixture 的 `MYCHAT_MODEL_MC_LOCAL-ECHO-000001`；Rust 生成的 REF 仍严格满足 FR-CRED-2 正则）。
- 未脱敏保护：敏感 settings 键 / `models.api_key_encrypted` / `mcp env` / adapter `api_key_encrypted` 若出现「非空且非 `@@secret:` 标记」→ 不写 typed 域，rawArchived + warning `staging-unredacted-sensitive`。

---

## 4. C4 · 会话转换契约（frozen）

- sessionId：`mc-work-<legacyId>` / `mc-tavern-<legacyId>` / `mc-sim-<legacyId>`；`agentPreset`：`mychat-work` / `mychat-tavern` / `mychat-sim`；header `{version:4, id, createdAt, cwd, isSeeded:false, agentPreset}`，其中 `cwd = <v6>/workspace`（应用标准工作区：Rust `paths.rs::workspace_dir()` = DSH sidecar 启动 cwd = `dsh-api-session-controller` 的 `defaultCwd = process.cwd()`；DSH 对 `cwd === undefined` 的会话在 resume/events/state/list 一律返回 `session/not-found`），故日志落在 `sessions/<projectKey(cwd)>/<encoded>/`（不再落 `_no-cwd`）；无 parent/origin/delegationDepth。
- 事件信封：`{type, seq, time, data, surfaceOp?, ignorable?}`；`mychat/message-meta` 恒 `ignorable:true` 且**永不带 `surfaceOp`**。
- 规范顺序：timestamp 原始字符串序（UTF-16 码元，`"not-a-date"` 排最后）→ seq asc → dump 序；事件 `time` 单调不减（不可解析 → 沿用上一游标，`meta.timeParsed:false` + 原串）；id 缺失/重复 → `uuidv5('mychat:message:'+sessionId+':'+sortedIndex)`。
- 每 turn 语法：`turn/start → [session/title(≤80 字节 UTF-8，空则不发)] → [model/selection(仅日志首条)] → step/start → [system/message 节点 0，仅首 turn] → user/message → (assistant/message → mychat/message-meta)* → step/end → turn/end`；一问多答同一 turn 内第 2..N 条 assistant 各占一步；中段/前导 system、前导 assistant 各按 `design/02` §5.2 处理。
- `assistant/message.data = {turn, step, message:{content:[reasoning?, text?], source:{kind:'model', provider, model}, stream:[]}}`；两内容皆空 → `[{type:'text',text:''}]`。
- `mychat/message-meta` v1 字段：`{v:1, kind, messageId, legacyTimestamp, tokenCount?, model?, legacySeq?, error?, errorKind?, reasoning?, translation?, variants?, variantIndex?, contentDrift?, legacyRole?, timeParsed?}`；普通 user 消息默认不发，仅当 timestamp 不可由事件 time 还原或存在非默认字段时补发以保无损。
- `turn/end.data.reason`：最后一条 assistant `error` 非空 → `{kind:'error', error:{code,message}}`（`rate_limit→RATE_LIMIT`、`timeout→TIMEOUT`、`auth→AUTH`、`overload→SERVER`、`rejected→INVALID_REQUEST`、其余 `MYCHAT_LEGACY_ERROR`）；user 后无任何 assistant/system → `MYCHAT_LEGACY_NO_REPLY`；否则 `{kind:'completed'}`。
- 写路径：`validateSessionLog` → `create` → `append`（一批）→ `flush` → `close` → `open('read')` 回读比对；`toLegacy(readEvents, {kind, legacyId, record, bookmarks})` 是**唯一逆函数**（D2 往返依据，与正向同版本一起改）。
- 已提交日志不重写：相同 → skipped；不同 → 失败 `session-exists-different`；若为**严格前缀**（上次 convert 中断的半成品）→ `persistence.reserveDeletion(id).delete()` 后整批重写（与无中断运行逐字节相同）；读取抛错（撕裂帧）同样处理。

---

## 5. C6 · 迁移接口（frozen + W4 裁决增量）

### 5.1 Rust Tauri 命令 `v6_*`（7 条，FREEZE §8.3；异步 `spawn_blocking`）

| 命令 | 返回 | 语义 |
|---|---|---|
| `v6_preflight()` | `Inventory` | **只读**盘点旧根，不建目录不写文件。`ok = oldRootExists && sled.exists && sledOpens && spaceOk != false`。含 `sled.trees/totalKeys/unknownTrees`、`files.counts`、`dropped`、`freeBytes/requiredBytes/spaceOk`、`v6.exists/phase/runId`、`warnings[{code,detail}]` |
| `v6_dump_sled()` | `{path, counts, total, redacted, unknownTrees, secrets:{ok,locked}, warnings, inventoryOk}` | 先落盘 `staging/inventory.json`；dump 旧库**全部树**（19 已知 + 未知树，排除 `__sled__*`）→ `staging/sled/<tree>.jsonl`；敏感字段脱敏入 vault（旧密文 `ENC:`/`enc:v1:` → 同栈帧 unprotect→protect；旧明文→protect；解不开记 `locked`，只记 ref/src） |
| `v6_collect_files()` | `files-manifest` | 遍历旧根（排除 `components` `sled_db` `v6` `v6.rolledback-*`）；实体 `characters,presets,games,plugins,generated,exports` 字节拷贝到 `v6\files\…` 并回验 sha256（`characters/<id>.json` 为改写型，已存在即保留）；其余实体只列清单；`adapters/**` 明文 `api_key_encrypted` → vault（`MYCHAT_TPL_*`，`k=template-key`，`src=adapters:<rel>`）→ 写脱敏副本 `staging/adapters/…`；写 `staging/files-manifest.json` + 合并 `staging/secrets-index.json` + `ledger/secrets.jsonl`（只含 ref/k/src/status） |
| `v6_register_ls(entries)` | `{count}` | 接受 `[{key,value}]` 或 `[[key,value]]`，value 必须字符串（原样不解析）；按键排序去重 → `staging/localstorage.json`；推进 `collected` 并**按当前旧根 + localstorage.json 重算 `state.inputFingerprint`**（重基线，见 §6.2） |
| `v6_run(force?: boolean)` | `MigrationOutcome` | 编排 `kernel-migrate --phase convert` 子进程。**无参完全兼容**；`force=true` 语义见 §6.1 |
| `v6_verify()` | `VerifyReport` | 独立复核：跑 `kernel-migrate --phase verify` + Rust 独立检查 D1/D3/D5 + 泄漏扫描 + 合入 D2/D4/D6 → 写 `report.json`，state→`complete`/`failed`；返回 `Ok(report)` 即使校验不通过 |
| `v6_rollback()` | `{rolledBackTo, phase:'rolled_back'}` | 见 §7.3 |

- 事件：
  - `migration://progress` → `{phase, entity, done, total, percent?}`（CLI 每行 progress 转发一条；节流 ~7Hz、实体边界必发）
  - `migration://done` → `v6_verify` 结束：`{status, runId, phase, reportPath, failures, secrets}`；`v6_run` 返回 `Err` 时也发 `{status:'failed', phase:'failed', error}`
- **`v6_run` / `v6_verify` 不主动停内核**：真窗里 Rust 监管器在应用启动时就拉起内核（generation=1，早于迁移写盘；前端 `runtime.start()` 只订阅状态、不控制 Rust 启动，W8-G 的「迁移期延后启动」对真窗无效——W8-fix2 查明）；迁移完成后同一会话内由前端调 `providers/reload` 重载 providers 域（`docs/models-contract.md` §1.3-3：域从磁盘重开 → 自动导入 legacy 路由 + `configChanged{reason:'providers'}` → Rust 重编译 overlay + 计划内重启 → gen2，无需重启应用）；`v6_rollback` 命令层在改名前来若网关 ready 会先 `stop_for_restore().await`（≤8s）。

### 5.2 `state.json` 阶段机（`<v6>/migration/state.json`，Rust 独占写；CLI 不写）

```
init → dumped → collected → converted → verified → complete | failed | rolled_back
```

- `{v, runId, phase, startedAt, updatedAt, inputFingerprint, cursor, error?}`（camelCase）；阶段**只前进不回退**（重跑 dump/collect 不会把 `complete` 打回 `collected`）。
- `failed` 可续跑（再次 `v6_run`）；`complete`/`verified` 在非 force 下直接短路返回 `{status, alreadyComplete:true, skipped:true, skippedTotal:srcTotal, srcTotal, runId, phase, entities, reportPath}`。
- `v6_run` 要求 state 存在且 `phase ∈ {collected, converted, failed}`（缺 `staging/sled` 或 `files-manifest.json` → 明确 Err）；`v6_verify` 要求 `phase ∈ {converted, verified, complete, failed}`。

### 5.3 staging 布局（`<v6>/migration/staging/**`，Rust dump 产物；CLI 只读）

| 文件 | 形态 |
|---|---|
| `inventory.json` | 同 `v6_preflight` 输出 |
| `sled/<tree>.jsonl` | 每行 `{"tree","key","value","encoding":"utf8"\|"base64","valueSha256":"<脱敏前原始值字节 sha256>","redacted":bool}`（非 UTF-8 key 加 `keyEncoding:"base64","keyB64"`）；被脱敏行由 `serde_json` 重序列化（键按字典序、紧凑；语义等价但不保证与旧串逐字节相同），未涉及秘密的记录逐字节原样 |
| `secrets-index.json` | `{v, secretPrefix, entries:[{ref,k,src,status:'ok'\|'locked'}], counts:{ok,locked}}`（无值无哈希） |
| `adapters/<rel>` | 已脱敏副本（`api_key_encrypted` → `@@secret:REF`）；Node 从不读旧根 `adapters/` |
| `files-manifest.json` | `{v, generatedAt, oldRoot, entries:[{path, entity, size, sha256, copiedTo?\|redactedCopy?}], counts, totals, dropped:[{entity,reason,count,bytes?}], warnings, stats}` |
| `localstorage.json` | `{v, capturedAt, entries:[{key,value}], count}` |

CLI 另有容错读取的 `state.json` / `inventory.json`。**`staging/` 全目录明文命中必须为 0**（明文集合 + `ENC:` + `enc:v1:`）。

### 5.4 kernel-migrate CLI 合同

```
<kernel>/node/node.exe <kernel>/app/node_modules/@mychat/kernel-migrate/lib/cli.js \
    --phase convert|verify --old-root <oldRoot> --new-root <v6> [--force]
```

- 路径全部由 `--new-root` 推导：`DSH_HOME=<v6>/dsh-home`、`DATA=<DSH_HOME>/data`、`SESSIONS=<DSH_HOME>/sessions`、`ATTACH=<DSH_HOME>/attachments`、`SKILLS=<DSH_HOME>/skills`、`FILES=<v6>/files`、`MIG=<v6>/migration`、`WORKSPACE=<v6>/workspace`（迁移会话 header `cwd`）。
- `resolvePaths` 拒绝：相同根、旧根在新根内、`~/.dsh`、外来 `DSH_HOME`（必须等于 `<v6>/dsh-home`）、外来 `MYCHAT_MIGRATION_DIR`。
- Rust 侧启动 env：剔除代理变量与 `supervisor::STRIPPED_ENV`，加 `MYCHAT_MIGRATION_DIR`、`MYCHAT_RUN_ID`、`DSH_HOME`、`DSH_AGENTS_HOME`、`MYCHAT_DATA_ROOT`、`NODE_ENV=production`、`DSH_TELEMETRY_DISABLED=1`、`NO_PROXY`/`no_proxy`；cwd=`<v6>`；stdin=piped 打开不写。
- stdout = **纯 NDJSON**：`{"type":"progress","phase","entity","done","total"}`（节流 ~7Hz，实体边界必发）+ 末行 `{"type":"result","phase","ok","status","reportPath"|"verifyPath","summary",["error"]}`。stderr = 人读日志（无秘密/无正文）；stdin 不读不阻塞。**exit 0 ⇔ ok**（convert: `complete|partial`；verify: `ok`）。
- 指纹保护：CLI 自算 staging 指纹（`sled/*.jsonl` + `adapters/*.json` + `secrets-index.json` + `files-manifest.json` + `localstorage.json` + `inventory.json` 的 `rel:sha256` 排序拼接再 sha256），写入 `report.fingerprint`；再次 convert 若 `report.fingerprint` 不同且未传 `--force` 且 `report.rustFingerprint` 未重基线 → 拒绝（exit 1，`error.code='fingerprint-mismatch'`，不动 report.json、不写任何数据）。`--force` 绕过并走幂等续跑语义。
- 致命输入错误（staging 缺失等）在创建任何 v6 数据前失败（`report.json` 也不写）。
- **convert 写**：`dsh-home/{data,sessions,attachments,skills}`、`v6/files`、`migration/ledger/{domains,sessions,files,attachments,secrets?}.jsonl`、`migration/progress.json`、`migration/report.json`、`migration/derived/gallery-assets.json`；**不写** `state.json`。
- **verify 只写** `migration/verify-node.json`：不读 report/ledger/progress、不 import 任何正向转换器、不动 report.json/state.json/任何域/会话（独立代码路径）。
- convert 顺序：raw → settings → models → adapters → skills → memories → knowledge → mcp → teams → draw → games → plugins → tavern → sim → chat → prefs(LocalStorage 记账) → files → sessions → moved-settings 复核 → meta(`mychat_meta` 最后)。逐实体幂等（相同 → skipped）。
- **报告形态**（CLI 独立 `report.json`）：`{v:1, runId, startedAt, finishedAt, status, fingerprint, rustFingerprint, source{appVersion:'0.5.0', sledSchema, appMode}, entities:[{entity, source, srcCount, dstCount, rawArchived, dropped, skipped, roundtripOk, roundtripFail, failed, failures}], secrets:{entries, locked:[{ref,src}], plaintextLeaks}, dropped, warnings, failures, unaccounted, derived:{galleryAssets}}`——**不含 `checks` 键**（`checks.{d1..d6}` 由 Rust `v6_verify` 合入）；`plaintextLeaks` = CLI 写出的 ledger/progress 中 `ENC:`/`enc:v1:`/`@@secret:` 命中数（应为 0）。报告只含键/哈希/计数，无正文、无秘密值。（注：此形态为 CLI 写出的中间报告；Rust `v6_verify` 最终重写后的 `<v6>/migration/report.json` 不含顶层 `unaccounted`/`fingerprint`/`rustFingerprint`，见 §7.2 W10 勘误。）

---

## 6. 指纹、force、register_ls 语义（W4 裁决，冻结）

### 6.1 `v6_run(force?)` 的 `--force` 语义：**先重跑 dump/collect，再 `--force` 调 convert**

- 无 `force`：`state.inputFingerprint` 与当前旧根重算值不一致 → **拒绝**（Err 消息含 `fingerprint`），v6 不动。
- `force=true` 时 Rust 依次：
  1. **重跑 `v6_dump_sled` + `v6_collect_files`**——刷新 `staging/sled/*`、`files-manifest.json` 与 `v6\files` 拷贝（幂等；vault 不重加密；`staging/localstorage.json` 保持调用方给定内容不动；改写型 `characters/<id>.json` 不覆盖）；
  2. **重基线** `state.inputFingerprint`（按当前旧根重算）；
  3. 把 `--force` 传给 CLI（绕过 CLI 侧 `report.fingerprint` 比对与 `report.rustFingerprint` 比对，走幂等续跑语义）。
- 因此：`force` 之后 `v6/files`、manifest 与旧根不会漂移。**未 force 时**若旧文件/旧 sled/localStorage 有变更 → 一律拒绝；用户要强制重跑就调 `v6_run(true)`（或先 `v6_collect_files` / `v6_register_ls` 再调）。
- 指纹公式（`state::compute_fingerprint`）：`sha256(canonical{ sled:{tree:旧库当前键数(快照重数)}, files:[{path,size,sha256}(旧根当前磁盘内容重新哈希)], ls:[{key,sha256(value)}] })`——每次从旧根重算。

### 6.2 `v6_register_ls(entries)`：每次调用**重新基线**

- 每次 `register_ls` 都写 `staging/localstorage.json` 并按**当前旧根 + 最新 localstorage.json** 重算并写入 `state.inputFingerprint`（即「重新基线」）。W4 裁决：维持现状 + 文档写明（本段）。
- 推论：迁移流程必须「**最后**一次变更旧源之后**最后**调 `register_ls`」；之后再改旧根（文件/sled/localStorage 任一项）→ `v6_run` 指纹拒绝。测试里 LS 漂移用「直接改 `staging/localstorage.json`」模拟（改 localStorage 后若重调 `register_ls` 会重基线，不再算漂移）。
- 阶段推进：写 `collected`（不把 `complete` 打回）。

---

## 7. verify 判据 D1–D6 与报告

### 7.1 D1–D6（`design/02` §8.1，frozen）

| 判据 | 内容 | 由谁校验 |
|---|---|---|
| **D1 覆盖** | 源清点每一项的处置 ∈ {migrated, derived-dropped(白名单), archived-raw}；`report.entities[*].srcCount == dstCount + dropped + rawArchived` 逐项；`unaccounted = srcCount − (dstCount + dropped + rawArchived)` 合计必须 0（`accounted > srcCount` 记 over-accounted） | Node verify 给出逐实体计数（`verify-node.json`）；Rust `v6_verify` 独立重算 D1 并合入 `report.checks.d1` |
| **D2 往返恒等** | `sha256(canonical(reconstruct(目标))) === sha256(canonical(源))`：域记录（`toLegacy()`/逆变换）+ 会话（`toLegacy(readEvents,…)` 逐条消息）；`roundtripFail === 0` | Node `--phase verify`（独立路径）→ `checks.d2.{ok,checked,failed}`；Rust 透传 |
| **D3 字节相等** | 非改写件：目标 sha256 === 源；改写型 `characters/<id>.json`（`avatarPath` 投影到 `<v6>/files/characters/…`）：按 `ledger/files.jsonl` 的 `{path,copiedTo,srcSha256,dstSha256,kind:'copy'\|'rewrite'}` 核 `dstSha256`（无 ledger 时接受未改写的源 sha） | Rust 独立逐个核 manifest `copiedTo` 的 sha256 → `checks.d3.{ok,copied,rewritten,okCount,mismatches}` |
| **D4 DSH 合法** | 100% 会话过 `validateSessionLog` 且 `open('read')` 回读事件数/哈希 = 期望 | Node verify → `checks.d4.{ok,sessions,failed}`；Rust 透传 |
| **D5 秘密守恒 + 零泄漏** | 旧密文解出的明文条数 = vault 条目数 + `locked` 数；ok 条目 `sha256(vault.resolve(ref)) == sha256(旧明文)`；locked 不入库；泄漏扫描：`migration/**`（不含 `v6/secrets/`）+ `logs/**` 中旧明文（≥4 字节）子串命中数 + `ENC:`/`enc:v1:` 前缀命中数 = `plaintextLeaks`（须 0） | Rust 独立（快照重解密 + 内存比对）→ `checks.d5.{ok,checked,entries,locked,mismatches,leaks,plaintextHits,patternHits}` + `report.secrets.{entries,locked[],plaintextLeaks}` |
| **D6 语义可用** | 抽样会话经 DSH 读路径 + 知识库查询可用 | Node verify 报告 `checks.d6`（若 CLI 给了 `checks` 则透传，否则 `{ok: status ok}`）；Rust：`d6 = verify-node.checks.d6 ?? {ok: status ok}` |

> **W4 裁决**：verify-node（Node CLI）只产出 `d2`、`d4` 两项（外加逐实体计数供 Rust 的 D1 用）；**d1 / d3 / d5 / d6 由 Rust `v6_verify` 产出/合入**。

### 7.2 `report.json`（`<v6>/migration/report.json`，Rust `v6_verify` 最终写入）

`{v, runId, startedAt, finishedAt, status:'complete'|'failed', source:{appVersion:'0.5.0', sledSchema, appMode}, entities:[{entity, source?, srcCount, dstCount, skipped, rawArchived, dropped, unaccounted, roundtripOk, roundtripFail, failures}], derived, checks:{d1:{ok,unaccounted,overAccounted,entities}, d2:{ok,checked,failed}, d3:{ok,copied,rewritten,okCount,mismatches}, d4:{ok,…}, d5:{ok,checked,entries,locked,mismatches,leaks,plaintextHits,patternHits}, d6:{ok,…}}, secrets:{entries, locked:[{ref,src}], plaintextLeaks}, files:{manifestEntries, copied, rewritten, verified, mismatches}, dropped:[…], warnings:[…], failures:[{entity,key,code,message}]}`

- `status = 'complete'` ⇔ `node ok && d1..d6 全 ok && failures 为空 && plaintextLeaks == 0`；否则 `failed`（state.error 写明 `verify failed: node=… d1=… …`）。校验不通过仍返回 `Ok(report)`。
- **W10 勘误（2027-01-01，gate-owner 文档收口；W10-D 验收 A P2）**：最终 `report.json` **没有顶层 `unaccounted` 字段**——D1 未处置计数只出现在 `checks.d1.unaccounted`（应为 0）与各实体行 `entities[*].unaccounted`；最终报告顶层键即 `{v, runId, startedAt, finishedAt, status, source, entities, derived, checks, secrets, files, dropped, warnings, failures}`（`fingerprint`/`rustFingerprint` 只在 CLI 中间报告里，Rust `v6_verify` 重写后不保留）。上文 §5「报告形态（CLI 独立 report.json）」描述的是 CLI 中间形态（含顶层 `unaccounted`/`fingerprint`/`rustFingerprint`），最终文件以本节为准。
- `verify-node.json` 形态：`{v:1, status:'ok'|'failed', checks:{d2:{ok,checked,failed}, d4:{ok,sessions,failed}}, runId, verifiedAt, fingerprint, entities:[{entity, srcCount, dstCount, roundtripOk, roundtripFail, skipped:0, rawArchived, dropped, failures}], failures, warnings, unaccounted, derived:{galleryAssets}}`。

### 7.3 `v6_rollback()` 语义

- `v6` 不存在 → Err；`phase == complete` → Err（含 `"complete"`；旧根从未被改，回退旧版即可）；内核 `ready` 且停不下来 → Err。
- 否则：state 写 `rolled_back` 后 `rename(v6 → <old_root>/v6.rolledback-<unixms>[-n])`，返回 `{rolledBackTo, phase:'rolled_back'}`。命令层在改名前来若网关 ready 会先 `stop_for_restore().await`（≤8s）。
- 旧根字节在 rollback 前后保持一致（测试断言）。

---

## 8. 预检与守卫

- 预检空间公式：`requiredBytes = (旧根文件字节 + sled_db 字节) × 1.2 + 32 MiB`；`freeBytes` 取旧根所在盘可用字节（kernel32 `GetDiskFreeSpaceExW`）；`spaceOk=false` → `preflight.ok=false`（`v6_dump_sled` 直接调用不强制拦截，`inventoryOk` 如实回传；前端向导应以 `preflight.ok` 为准）。
- `preflight` warning 码：`old-root-missing` `sled-missing` `sled-open-failed` `space-insufficient` `space-unknown` `unknown-trees` `legacy-plugin-mode` `symlink-skipped`。
- 旧根缺失 / 缺 `sled_db` / 空间不足 / 前置阶段未满足：preflight 或 run 失败且**不创建** v6 数据（`migration-preflight-guards` 断言）。

---

## 9. 已知边界与已裁决偏差（实现现状登记）

1. **force 先重跑 dump/collect**：见 §6.1。`v6_run(force)` 是 FREEZE C6 `v6_run()` 的可选参数增量（无参完全兼容）。
2. **register_ls 重基线**：见 §6.2。
3. **R15 gallery 派生文件位置**：W4 裁决「不直接写 `mychat_gallery` 域」（该域 schema 归 W6-E）。旧的 `draw_history` 只作为 `mychat_draw.history` 搬运；派生投影写 **`<v6>/migration/derived/gallery-assets.json`**（`{id:'draw-<legacyId>', source:'draw', legacyId, sourceRef, relPath}`）并计入 `report.derived.galleryAssets`；**W6-E 实现 `mychat_gallery` 时负责从该文件导入/并入该域**。kitchen-sink 实测 `derived.galleryAssets === 3`。
4. **禁止 `.credentials.yaml`**：见 §2.5。凭据只落 `<v6>/secrets/vault.json`（DPAPI），经管道实时取，不缓存、不注入进程 env、不写 `dsh-home/.credentials.yaml`；`~/.dsh` 不读不写。
5. **>8k per-record 表的 EMFILE 与 vendor 补丁**：
   - 缺陷：vendored `@deepseek-ai/dsh-storage-json` 的 `loadTableRecords` 对整表所有 `.json` 记录文件做一次无上限 `Promise.all(files.map(readFile))`；Windows 单表 >~8190 文件触发 **EMFILE**，而 `readRecord` 的 `catch {}` 把错误吞成 `undefined` → 记录被静默视为不存在（实测 10,201 文件只读出 8,189，丢 2,012）。影响**所有**经该 loader 的 >8k 记录 per-record 域（如 `mychat_knowledge.chunks`）。
   - 修复（W3-fix-storage-json）：`scripts/vendor-kernel.mjs` 新增 **post-copy patch** 机制（`VENDOR_PATCHES`，锚点必须存在且唯一，否则 vendor 失败；补丁记录进 `vendor-manifest.json` 的 `patches`，包 integrity 覆盖补丁后字节）。补丁内容（`storage-json-bounded-record-load`）：① `loadTableRecords` 改为分批并发，`LOAD_RECORD_BATCH = 128`，同时打开的句柄 ≤128；② `readRecord` 对 `ENOENT` 照旧静默；对瞬态错误（`EMFILE/ENFILE/EAGAIN/EBUSY`，win32 另含 `EPERM/EACCES`）指数退避重试 4 次（20/40/80/160 ms）；仍失败或其它非 ENOENT 错误 → `process.emitWarning`（`code:'MYCHAT_STORAGE_RECORD_READ'`，按 (code,path) 每进程只报一次）后仍按上游契约返回 `undefined`（不 rethrow，避免一条坏文档砖整个 unit）。补丁后 10,201/10,201 读出、0 缺失、0 warning。
   - **W4-B 的迁移器另外绕开**：kernel-migrate 不经 storage-domain 打开 `mychat_legacy`，raw 归档走 `src/convert/legacy-archive.ts` 直读直写（恒定 1 个句柄）；verify 的 `verifyRaw` 同。因此即使不依赖补丁，迁移本身也不会触发该缺陷；补丁保护的是运行期（W5+）经 loader 打开的大表。
   - 升级 DSH 若改动该函数文本 → vendor 因锚点不匹配失败（有意）；先确认上游是否已修，再更新/删除 `VENDOR_PATCHES` 条目。
6. **verify-node 只给 d2/d4**：见 §7.1 末注。
7. **重序列化 JSON 键序**：被脱敏的 `models`/`mcp_servers` 行由 Rust 用 `serde_json` 重序列化（键按字典序、紧凑），语义等价但字符串非逐字节等于旧值；未涉及秘密的记录逐字节原样。
8. **`v6_run` / `v6_verify` 不主动停内核**：内核在应用启动时即由 Rust 监管器启动（gen1），迁移器 `kernel-migrate` 与内核并跑（W8-fix2 真窗确认）。迁移写入 `mychat_models.json` 时内核内存里是迁移前的空快照：providers 域在每次读写前比对磁盘指纹（`mtimeNs:size`）不一致即先重开域，绝不把空快照整份回写覆盖迁移记录；迁移 `complete` 后前端调 `providers/reload` 同会话重载并自动导入（W8 accept-3 §5-1 修复）。迁移转换进程运行期间不要同时经界面编辑模型（两进程各自整份发布不互斥）。
9. **会话排序与 `turn/end` 错误**：消息按原始 timestamp 字符串序（UTF-16 码元）→ seq asc → 输入序；`turn/end.error` 只取决于该 turn **最后一条** assistant 是否带 `error`（更早 assistant 的 `error/errorKind` 仍保留在 `mychat/message-meta`）。
10. **其它已知局限**：`params_json` 不可解析为对象 → 该模型 `params:null`（原文仍在 raw 归档）；`personas`/`enabled_lorebooks` 的 D2 为顺序无关比较；`moved` 设置仅当源值可解析才墓碑；`localstorage` 实体在 convert 与 verify 的 dst/raw 计数可因坏 JSON 边缘略异（各自 D1 恒等）；`mychat_meta` 幂等重跑复用同一 `createdAt/completedAt`。
11. **打包**：`sidecar/plugins/kernel-migrate/lib/internal.js`（~1.04MB，仅测试/诊断入口）是否保留在安装包内由 W10 评估；`lib/cli.js`（~1.04MB）必须随包（Rust 迁移编排调用它；开发回退 `sidecar/plugins/kernel-migrate/lib/cli.js`）。
12. **host.call 参数名**：见 §2.4（FREEZE 只冻结 fn 名，具体参数名由 W4-A 报告 §2 给出，W5-F/W6-F 按此调用）。
13. **旧 sled 快照复制成本**：见 §1。

---

## 10. 测试与验收（↔ 判据对照见 `tests/README.md`）

| 命令 | 覆盖 | 2027-01-01 W4 收尾实测 |
|---|---|---|
| `node scripts/assemble-kernel.mjs` | 重建 `src-tauri/resources/kernel`（node 24.22.3 + app + 35 插件包） | exit 0；app 101.8 MB / 9618 文件；总计 191.8 MB |
| `node scripts/gate.mjs kernel-smoke`（`node kernel-tests/run.mjs`） | 内核冒烟 + W4 新增（vault 管道、kernel-migrate、`$DSH_HOME` 无 `.credentials.yaml`） | 21/21 |
| `node --test sidecar/plugins/kernel-*/test/*.test.mjs`（gate `plugin-unit`） | kernel-credentials 8 + kernel-migrate 31 | 39/39 |
| `node --test tests/migration/`（= `node tests/migration/run.mjs --require-ready`） | 合成旧数据 fixtures（minimal / kitchen-sink）+ 迁移集成（D1–D6、幂等、断点续跑、回滚、指纹、preflight 守卫、CLI 契约） | 38/38 pass、0 skip（kitchen-sink 端到端 13/13：src 873 / dst 845 / raw 28、unaccounted 0、d1–d6 全 ok、vault ok 16 + locked 2、泄漏 0） |
| `node tests/migration/run.mjs --perf`（`MYCHAT_RUN_PERF=1`，只记录不设门） | 10k 消息（200 会话 × 50 消息；10,201 raw 记录） | 整链 `all` ≈ 40.3 s；`verify ok`（raw 10201/10201、d2 20411/0、d4 200、unaccounted 0） |
| `cd src-tauri && cargo test` | vault DPAPI 往返、脱敏、locked、rollback 旧根哈希不变、合成旧根全流程 | 271 passed / 0 failed / 1 ignored |
| `node scripts/gate.mjs all` | FREEZE §10.2 全链（含 `plugin-unit` 断言） | exit 0（数字见 `reports/W4-close.md`） |

- 全部测试数据为合成（`tests/fixtures/legacy-v050/**`；"密钥"为 `SYNTH_…` 假值，DPAPI 密文运行时现造）；只写 `os.tmpdir()`；不读真机 `%APPDATA%\com.my-chat`、不碰 `~/.dsh`、不联网。
- **契约变更规则**：本文件的 C1–C7、FR-CRED-1..7、`v6_*` 命令名/事件名、CLI `--phase convert|verify` 契约、D1–D6 判据、§6 的 force/register_ls 语义均为**冻结**；任何改动必须先改 `design/00-FREEZE.md` 并经主代理裁决，再同步本文件、`tests/README.md` 与对应测试断言（不许为通过测试弱化断言）。
