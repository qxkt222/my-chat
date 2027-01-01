# tests/ — 合成旧数据 fixtures + 全量迁移集成测试（W4-C）

> 设计依据：`design/02-data-migration.md` §11（测试与验收设计）、§7（迁移执行器）、§8（D1–D6 无损判据）；
> `design/00-FREEZE.md` §4（凭据）、§5（数据契约）、§12（禁止事项）；`design/04-waves.md` §3 W4。
>
> **全部数据都是合成的**（fixture 里的"密钥"是 `SYNTH_…` 前缀的假值，DPAPI 密文在测试运行时现造）。
> 测试只写 `os.tmpdir()` 下的临时目录，**不读**真机 `%APPDATA%\com.my-chat`、**不碰** `~/.dsh`、不联网。

## 目录

```
tests/
├─ README.md                         本文件
├─ fixtures/
│  ├─ legacy-v050/
│  │  ├─ minimal/                    02 §11.2 minimal：1 会话 / 2 消息 / 1 模型（空 key）/ 空 kb / 默认设置
│  │  │  ├─ fixture.json             sled 树（旧键→旧值原文）+ 元数据 + 合成秘密 + 期望计数
│  │  │  ├─ localstorage.json        localStorage 键→原始字符串值
│  │  │  └─ disk/                    materialize 时拷进旧根的文件（app_mode.txt、schema_version.txt）
│  │  └─ kitchen-sink/               02 §11.2 kitchen-sink：全量覆盖（见下）
│  │     ├─ fixture.json             （~110 KB）20 棵树（19 已知 + zzz_unknown）共 322 条合成旧记录
│  │     ├─ localstorage.json        49 键（全部已知键 + 3 个未知键）
│  │     └─ disk/                    63 个文件：characters/lorebooks/lorebook.json/presets/tavern/
│  │                                 simulation/adapters/games/plugins/knowledge/generated/exports/
│  │                                 reports/protection/plugin-mode/updates/components/根文件
│  ├─ authoring/gen-fixtures.mjs     确定性生成器（`--check` 校验入库产物与生成器一致）
│  └─ lib/fixture-builder.mjs        materialize 旧根（占位符解析 + 运行时 DPAPI + 写 sled seed 源/LS 文件）
└─ migration/
   ├─ index.js                       目录入口：让 `node --test tests/migration/` 在 Node 22 Windows 可用
   ├─ run.mjs                        便捷 runner（文件并行 / --serial / --perf / --require-ready）
   ├─ fixtures.test.mjs              L1：fixture 自检（纯 Node，不需要 Rust/CLI）
   ├─ migration-e2e.test.mjs         L4：kitchen-sink 端到端 → D1–D6、vault、域记录、会话日志
   ├─ migration-idempotent-resume.test.mjs   幂等重跑 + 转换中断后续跑
   ├─ migration-rollback-fingerprint.test.mjs 回滚（complete 前/后）+ 输入指纹保护 + --force
   ├─ migration-preflight-guards.test.mjs   旧根缺失 / 缺 sled_db / 空间不足 / 前置阶段守卫
   ├─ migration-cli-contract.test.mjs       kernel-migrate CLI 契约（手工合成 staging，独立于 Rust harness）
   ├─ migration-perf.test.mjs        10k 消息性能读数（仅 `MYCHAT_RUN_PERF=1` 时运行；只记录不设门）
   └─ lib/
      ├─ harness.mjs                 驱动 Rust harness（`w4_harness_entry`）+ kernel-migrate CLI
      ├─ checks.mjs                  report.json / verify-node.json 的 D1–D6 断言
      ├─ domains.mjs                 读 dsh-home/data 的 single / per-record 域文件 + `k()` 转义
      ├─ zstd.mjs                    独立的多帧 zstd 解码（DSH 会话日志 = 多帧拼接；Node 流只解第一帧）
      └─ synth-staging.mjs           手工合成 staging/（CLI-only 测试）
```

## 当前状态（2027-01-01 实测，W4-A W4-B 落地后）

- `node --test tests/migration/` → **38 tests / 38 pass / 0 fail / 0 skip**（~75 s；W4-A `w4_harness_entry` + W4-B 装配后 `kernel-migrate/lib/cli.js`）。
  含 kitchen-sink 端到端 13/13（`report.status=complete`、32 实体 `unaccounted=0`、845/845 往返、9 会话、vault ok 16 + locked 2、泄漏扫描 0）、CLI 契约 5/5、回滚+指纹 4/4、幂等+崩溃续跑 2/2、preflight 守卫 4/4、fixture 自检 10/10。
- 可选性能读数（`MYCHAT_RUN_PERF=1 node --test tests/migration/migration-perf.test.mjs`）：**通过**。kitchen-sink 整链 ~7–8.3 s、幂等重跑 `run` ~0.12 s；10k 消息（200×50，200 会话，10,201 raw 记录）整链 `all` ≈ 40.3 s（02 §11.3-7 参考 <60 s，仅记录不设门），report `complete`（raw 10201/10201、d2 20411/0、d4 200、unaccounted 0）。该用例的 sanity 断言（必须 `complete`）在 W4-B 修复 `dsh-storage-json` Windows `EMFILE`（>~8190 per-record 文件）后被绕开（`mychat_legacy` 改直读直写），修复前曾报 `raw-missing` ~2017 条。
- **并发重建提醒**：其他 owner 重新运行 `scripts/assemble-kernel.mjs` 时会整体替换 `src-tauri/resources/kernel/`（短暂缺失 `kernel-migrate/lib/cli.js`）；此时跑本套件会出现 1–2 个用例 `verify: status=failed` 或 `SKIP 依赖未就绪 (kernel-migrate CLI)`。等装配稳定后复跑即可（`ls src-tauri/resources/kernel/app/node_modules/@mychat/kernel-migrate/lib/cli.js` 存在且 mtime 不变）。
- 与 W4-B 输出对齐后的实测形态（改测试前先看这里）：
  - `mychat_chat` 是 **per-record** 域（无 `mychat_chat.json`；`conversations/<k(sessionId)>.json`、`projects/<项目名>.json`（`{name,order,members[]}`）、`bookmarks/<k(msgId)>.json`、`conv_kb/…`、`quick_replies/…`、`prompt_chains/…`、`global.json`）。
  - single 域表键同样走 `k()` 转义（如 `mychat_settings` 的 `active_model` → `active_005Fmodel`；`mychat_lookup` 用 `storageKey(raw)` 取）。
  - `mychat_games.saves[gameId] = { state: <旧存档值> }`、`keybinds[gameId] = { binds: <旧 {action:string[]}> }`，仅 `scores` 裸 `{best,plays,updatedAt}`（02 §4.13）。
  - DSH v4 事件行信封：`{type,seq,time,data,surfaceOp?,ignorable?}`；`user/message.data` 是消息本体（`content[]` 直接在 data 上），`assistant/message`/`system/message` 的 `data = {turn,step,message:{…},stream?}`；`turn/end.data.reason = {kind:'completed'|'error', error?:{code,message}}`；`mychat/message-meta.data` 是 meta 字段本体。会话日志是多帧 zstd（`lib/zstd.mjs` 逐帧解）。
  - `turn/end` 的 error 只取决于该 turn **最后一条** assistant 是否带 error（02 §5.2-6）：tav-1 第 2 turn 为 t5(user)→t6(error timeout)→t7(ok) → `completed`，t6 的 `error/errorKind` 仍在 meta；sim-1 最后 turn 以 m-s6(error rejected) 结尾 → `error{code:'INVALID_REQUEST'}`。
  - `report.json` = W4-A 合并结果：`checks.d1..d6.ok` 全 true 且 `failures==[]` 才 `complete`；`report.warnings` 含 `unknown-trees`、`ls-unknown-key`/`localstorage-unknown-keys`、`corrupt-json`（每条坏记录/坏文件一条）等。CLI `--phase convert` 的独立 report 不含 `checks`（`checks.mjs` 在缺失时跳过该循环）。

## 怎么跑

环境（BRIEF）：Git Bash；`unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy`；
node ≥ 22.23（`node --version`）；cargo（W4-A harness）；Windows PowerShell（DPAPI 测试运行时现造密文）。

```bash
# 1) 只跑 fixture 自检（无需构建任何东西；含 DPAPI 往返，~2 s）
node --test tests/migration/fixtures.test.mjs

# 2) 全套（等同于 04-waves W4 验收命令；Node 22 Windows 上目录参数经 tests/migration/index.js 解析）
node --test tests/migration/

# 3) 推荐：逐文件并行（更快；每个文件独立进程）
node --test "tests/migration/*.test.mjs"
node tests/migration/run.mjs

# 4) 性能读数（可选，只记录不设门）
node tests/migration/run.mjs --perf
```

### 前置依赖（缺失时各用例 `t.skip('依赖未就绪 …')`，不报红也不假装通过）

| 依赖 | 谁提供 | 怎么就绪 | 影响的用例 |
|---|---|---|---|
| Rust harness `w4_harness_entry`（`cargo test --lib`） | W4-A `src-tauri/src/legacy_migration/**` | 自动：`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-run` 编译并定位 `target/debug/deps/my_chat_lib-*.exe`，再 `--list` 确认存在该测试 | 除 `fixtures.test.mjs` / `migration-cli-contract.test.mjs` 外的全部 |
| 装配后的 `kernel-migrate` CLI | W4-B `sidecar/plugins/kernel-migrate/**` + W3-A 装配 | `node sidecar/build.mjs kernel-migrate && node scripts/assemble-kernel.mjs`（产物 `src-tauri/resources/kernel/{node/node.exe, app/node_modules/@mychat/kernel-migrate/lib/cli.js}`）；可用 `MYCHAT_KERNEL_DIR` 覆盖 kernel 目录 | 全部 `migration-*.test.mjs` |
| Windows DPAPI（PowerShell `System.Security.Cryptography.ProtectedData`） | 系统 | 自动探测；无则 `fixtures.test.mjs` 的 builder 用例 skip | `fixtures.test.mjs` 第 9 条 |

`node tests/migration/run.mjs --require-ready` 在 CLI 缺失时直接 exit 1（给 CI/验收用，不 skip）。

### Rust harness 接口（W4-A 冻结，测试用的就是它）

`cargo test --manifest-path src-tauri/Cargo.toml --lib w4_harness_entry -- --nocapture`（或直接跑 exe）
→ stdout 恰好一行 `MYCHAT_HARNESS_RESULT {json}`（libtest 前缀可能在同行前面，`harness.mjs` 按标记子串截取）。

- `MYCHAT_W4_HARNESS` = `preflight | dump_sled | collect_files | register_ls | run | verify | rollback | all | seed_sled | dpapi_protect`
- `MYCHAT_OLD_ROOT`（旧根 = `<tmp>/com.my-chat`）、`MYCHAT_NEW_ROOT`（= `<old>/v6`）、`MYCHAT_HARNESS_FORCE=1`
- `MYCHAT_HARNESS_SLED_SRC`：`<dir>/<tree>.jsonl`，每行 `{"key":"<utf8>","value":"<utf8>"}`（fixture-builder 写）
- `MYCHAT_HARNESS_LS_FILE`：`[{key,value}]` JSON（fixture-builder 写）
- `MYCHAT_HARNESS_FREE_BYTES`：空间不足注入钩子（`cfg(test)`）：`1` → preflight `spaceOk=false`
- 判定以 `MYCHAT_HARNESS_RESULT` 的 `ok` 为准（不是测试进程退出码）

### kernel-migrate CLI（W4-B 契约）

`<kernel>/node/node.exe <kernel>/app/node_modules/@mychat/kernel-migrate/lib/cli.js --phase convert|verify --old-root <old> --new-root <v6> [--force]`
- 环境：`DSH_HOME=<v6>/dsh-home`（其它值一律拒绝）、`MYCHAT_DATA_ROOT=<v6>`、`MYCHAT_MIGRATION_DIR=<v6>/migration`、`MYCHAT_RUN_ID`
- stdout = NDJSON：`{"type":"progress","phase","entity","done","total"}` … 末行 `{"type":"result","phase","ok","status","reportPath"|"verifyPath","summary"}`；stderr 为人类日志；exit 0 ⇔ ok
- 输入 = `<v6>/migration/staging/**`（Rust dump 产物，或 `lib/synth-staging.mjs` 手工合成）
- 输出 = `<v6>/dsh-home/{data,sessions,attachments}`、`<v6>/files`、`<v6>/migration/{ledger,progress.json,report.json,verify-node.json}`

## fixture 覆盖清单（对照 02 §11.2）

**kitchen-sink sled（20 棵树，322 条；值全部是 v0.5.0 旧键/旧值原文 JSON 文本）**

| 树 | 条数 | 覆盖点 |
|---|---:|---|
| `conversations` | 4 | `conv-alpha`（长中文标题 >80 字节、`work_mode=work`、system_prompt、summary）；`conv-beta`（**旧版缺字段**：无 work_mode/summary/character_id/persona_id → serde 缺省）；`conv-gamma`（`work_mode=chat`、绑 persona）；`conv-空会话`（中文 id、0 消息） |
| `messages` | 18 | 一问多答（同毫秒靠 `seq` 定序）、reasoning、bookmarked、`error`+`error_kind`（timeout / rate_limit）、消息 id 含中文与 `%`、**前导 assistant**、旧行缺可选字段、对话中段 system、时间戳不可解析（`timeParsed:false`）、无回复 turn（`MYCHAT_LEGACY_NO_REPLY`）、孤儿消息（`conv-ghost`）、**坏 JSON 记录** |
| `models` | 5 | 2 个 `ENC:`+DPAPI（DeepSeek 主力 / OpenAI 兼容）、空 key 的 Ollama、**解不开的密文** `Locked Key Model`（`ENC:`+非 DPAPI 字节 → locked）、坏 JSON |
| `settings` | 29 | 作用域键 `active_model#chat`、`default_parameters#chat`、`thinking_config#chat`、`global_instruction#chat`；plain JSON（regex_rules/model_wrappers/presets/tavern_assistant）；`personas`/`active_persona_id`/`enabled_lorebooks`/`games_window_mode`（→ moved 墓碑）；6 个 `ENC:` 敏感键 + 1 个**明文**敏感键 `translate_local_key`（旧惰性迁移没跑）+ 1 个 locked `ENC:`（`legacy_cloud_secret`）；空值/中文值 |
| `knowledge_bases` | 4 | `kb-sled-only`（只在 sled）、`kb-both`（sled+目录）、`kb-big`（205 块）、坏 JSON |
| `knowledge_files` | 6 | 仅 sled 原文、与磁盘**不一致**的 `guide.md`（旧版正文 v1 vs 磁盘 v2）、`legacy-gen.md`（生成 id 旧键布局）、坏记录 |
| `knowledge_chunks` | 213 | kb-big **205 块**（>200）：0–199 无 embedding 且省略 provider/dim 字段（旧形状）、200–202 keyword 256 维（1024 B，serde `Vec<u8>` = 整数数组）、203 openai **384 维**（1536 B）、204 无 embedding + metadata_json；kb-both 5 块 + 旧键布局 1 块（键带 filename、载荷 `file_id` 是生成 id）+ 孤儿块 `ghost.md#0`；1 条坏 JSON |
| `memories` | 5 | keyword 256 维 + weight 1.5；缺 embedding/weight + `tags_json` 非法（→ `tagsRaw`）；openai 384 维 + weight 2；中文 id；坏 JSON |
| `skills` | 4 | 全字段技能；旧版缺 `tools_json/memory_tags/lite_enabled`；中文+符号 id/name（slug 归一）；坏 JSON |
| `mcp_servers` | 3 | `enc:v1:`+DPAPI 的 env、**旧明文 env 值**（`API_BASE`）、空值、`enabled:false`、中文 id/name（serverName 归一）、坏 JSON |
| `mcp_permissions` | 5 | US(0x1F) 新键（`read_file`、`*`）、**旧冒号键** `mp:mcp-中文-2:search`、tool 含 `:`（`web:fetch`）、坏 JSON |
| `mcp_grants` | 3 | 永不过期（`expires_at:0`）、未来过期、旧冒号键 |
| `mcp_audit` | 3 | 成功/失败、多 server、13 位毫秒+6 位序号键 |
| `mcp_lite_tools` | 3 | 无前缀 US 键；原始值 `"1"`/`"0"`（显式排除） |
| `teams` | 2 | 全字段 TeamConfig（manager+2 workers+budget+skills+mcp_tools）；（manager 缺省字段）；中文+`%` id |
| `team_messages` | 5 | `tm:<escaped>:<20 位 seq>`、`%`→`%25` 转义；**`!seq` 计数器键**（非 `tm:` 前缀）；坏 JSON |
| `draw_history` | 4 | 正常（image_path 指向旧根 generated 文件）；**图片缺失**；id 含 `:`（`dh:draw%3A3`）；坏 JSON |
| `plugins` | 3 | 声明式 v1 全字段；id 含中文/`%`/`:`（键转义）；坏 JSON |
| `db_meta` | 1 | `meta:version = "3"` |
| `zzz_unknown` | 2 | **未知树**（JSON 值 + 纯文本值、中文键）→ raw 归档 + 警告 |

**kitchen-sink 磁盘（63 文件，旧根）**：角色卡（现代 + V1 旧卡；`avatarPath` 为 `@@OLDROOT@@` 占位，materialize 时替换为真实临时旧根路径）、PNG 头像（含 `chara` tEXt 块，验证字节拷贝不过 attachment-local）+ `persona-<id>.png` + `emotions/<charId>/*.png`；`lorebooks/*.json`（含坏 JSON 与中文文件名）与根 `lorebook.json`；`presets/*.json` + `roster-index.json`；`tavern/*.json`（variants/variantIndex/contentDrift、translation、群聊 groupCharIds、system 消息、error 消息、中文文件名、坏 JSON）；`simulation/*.json`（全字段 + 旧版缺字段 + 坏 JSON）；`adapters/*.json`（3 个**明文** `api_key_encrypted` + 1 个空 key + 坏 JSON）；`games/<id>/{manifest.json,入口 js,assets}`（2 个）；`plugins/<id>/{manifest.json,入口}`（2 个 + 坏 manifest）；`knowledge/{kb-both,direct-only-kb}`（与 sled 不一致样例 + 仅目录库）；`generated/**`（含子目录）；`exports/**`（PNG/文本/假 zip/中文文件名）；`reports/**`（4 类 + baseline/extra.json）；`protection/{protected,status}.json`；`plugin-mode/{pending,changes,snapshots}`；`app_mode.txt=plugin`、`schema_version.txt`、`startup.marker`、`chat_errors.log`；`updates/*.part`、`components/**`（不迁移）；空目录 `conversations/`、`skills/`。

**kitchen-sink localStorage（49 键）**：02 §3.5 全部已知键（`fav_convs`/`arc_convs` 有交集、`chat_projects` 含孤儿会话、`conv_kb:<id>`、`quick_replies`、`prompt_chains`、主题/偏好、`voice.modelTier`、`my-chat.backupDir`、`search_history_v1`、`bg_tasks`、`work_*`/`tavern_auto_*`/`sim_auto_summarize`、`kb_meta`、`games_*_v1`（含一条坏分数条目）、`sim_defaults`、`app_plugins_enabled_v1`、`app_plugin_storage_v1:<id>:<key>`、`plugin_setting:<id>:<key>`、`plugin_enabled`/`plugin_records_v1`/`plugin_deleted_ids_v1`/`plugin_http_grants_v1`）+ 派生缓存 3 键（`fetched_models_cache`/`cache_stats`/`__baseline_probe__`）+ **3 个未知键**（`zz_unknown_key_1`、`实验性开关`、`some.third.party.cache`）。

**合成秘密（全部 `SYNTH_…`，登记在 `fixture.json.secrets.probes`）**：9 个 DPAPI 明文（模型 2、设置 6 含 `connection_profiles` 整串 JSON、MCP 2 + LOG_LEVEL）→ 实际 `secrets-index`：**ok 16 条**（model-key 2 / setting 7 / mcp-env 4 / template-key 3）+ **locked 2 条**（`Locked Key Model`、`legacy_cloud_secret`）；明文探针：`translate_local_key`、MCP 旧明文 env `API_BASE`、3 个 adapter 明文 key、`connection_profiles` 内层 `api_key`。迁移后这些字符串在 `<v6>` 任何文件里命中数必须为 **0**（含 `staging/`、`ledger/`、`report.json`、`progress.json`、域数据、拷入文件、会话日志——日志是 zstd 压缩，探针扫描按字节查，见下"已知局限"）。

## 断言覆盖（哪条测试证哪条判据）

| 判据 / 要求 | 测试位置 |
|---|---|
| D1 覆盖（`srcCount == dstCount + rawArchived + dropped` 逐实体；`unaccounted === 0`；未知树/未知 localStorage 键/坏记录进 warnings；updates/components 不迁移） | `migration-e2e` D1；`lib/checks.mjs assertReportComplete` 也强制 `report.checks.d1.ok` |
| D2 往返恒等（`roundtripFail === 0`、`roundtripOk > 0`、`checks.d2.ok`）+ Node `--phase verify` 独立路径 | `migration-e2e` D2；`migration-cli-contract` verify 不改 report/独立 `verify-node.json` |
| D3 字节相等（非改写件 sha256 = 源；角色卡 JSON 是改写投影：`avatarPath` 指向 `v6/files/characters/avatars/…` 且存在，raw 保留旧路径文本；PNG tEXt 保留） | `migration-e2e` D3；`report.checks.d3.mismatches === 0` |
| D4 会话合法（9 个 v4 zstd 日志在 `sessions/<projectKey(<v6>/workspace)>/<encoded>/`（不落 `_no-cwd`）；header `version:4/id/agentPreset/isSeeded:false/cwd=<v6>/workspace`；seq 连续；事件语法与顺序；`mychat/message-meta` 恒 `ignorable:true` 且无 `surfaceOp`；标题截断 ≤80 字节而域内保留全文；一问多答多 step；错误码映射 `RATE_LIMIT`/`TIMEOUT`；`MYCHAT_LEGACY_NO_REPLY`；`timeParsed:false`；变体/contentDrift/translation/群聊） | `migration-e2e` D4（独立用 Node zstd 解压逐行解析，不走 W4-B 代码） |
| D5 秘密守恒 + 零泄漏（vault 结构/kind 计数/ref 正则/真 DPAPI blob/2 条 locked 且不入库；staging 只有 `@@secret:REF`；域数据无旧密文前缀；全 `<v6>` 探针扫描 0；无 `.credentials*`；settings/models/mcp 记录形态） | `migration-e2e` D5×2、settings、models；`report.checks.d5.*` |
| D6 语义抽样（`report.checks.d6.ok`；验收由 kernel-migrate verify 执行） | `migration-e2e` 末条 + `checks.mjs` |
| 幂等重跑（`alreadyComplete` 短路：`skippedTotal === srcTotal`；目标数据（域/会话/附件/files/vault，除 `mychat_meta` 记账）字节不变；记录数/会话数不增） | `migration-idempotent-resume` 第 1 条 |
| 断点续跑（手工跑 preflight→register_ls 后启动 CLI convert 并中途 kill；再 `run`+`verify` → 与不中断对照运行同哈希、同计数、同报告实体计数） | `migration-idempotent-resume` 第 2 条 |
| 回滚（complete 前：`v6` 改名 `v6.rolledback-<ts>`、state `rolled_back`、旧根字节与迁移前一致；complete 后拒绝且 v6 不动） | `migration-rollback-fingerprint` |
| 指纹保护（改 1 个旧文件或 1 个 localStorage 值 → `run` 拒绝并含 `fingerprint`、v6 不动；`MYCHAT_HARNESS_FORCE=1` / `--force` 覆盖并重新拷贝） | `migration-rollback-fingerprint` |
| 旧根缺失 / 缺 `sled_db` / 空间不足（`MYCHAT_HARNESS_FREE_BYTES=1`）/ 前置阶段未满足 → preflight 或 run 失败且**不创建** v6 数据 | `migration-preflight-guards` |
| CLI 契约（NDJSON 协议、exit code、`DSH_HOME` 必须 `<v6>/dsh-home`、缺 staging 致命失败、drift→force、二次 convert all-skipped 不重复） | `migration-cli-contract`（手工合成 staging，不依赖 Rust harness） |
| 性能读数（10k 消息 = 200 会话 × 50 消息；记录整链墙钟 + harness 进程峰值工作集；**不设门**） | `migration-perf`（`MYCHAT_RUN_PERF=1`） |

## 已知局限 / 说明

- **会话日志 zstd 压缩**：全量明文探针扫描按字节在 `<v6>` 全树查找（`migration-e2e` D5 第 2 条），但压缩帧内理论上可能偶然出现探针字节（概率可忽略：探针是 `SYNTH_…` 长串）；W4-A 的 `leak_scan` 只扫 staging/ledger/report/progress/state/logs（不解压会话），与本测试互补。
- **`mychat_gallery.assets` 派生投影（R15）**：W4-B 把派生投影写成 sidecar `<v6>/migration/derived/gallery-assets.json`（`mychat_gallery` 域归 W6-E），`report.derived.galleryAssets === 3` 已实测；e2e 对 `mychat_gallery` 记录的断言仅在域存在时执行。
- **回滚/指纹/幂等测试里对 W4-A 报告字段的假设**来自 `src-tauri/src/legacy_migration/{pipeline,verify,rollback,inventory}.rs` 的实测行为（`report.checks.{d1..d6}`、`alreadyComplete/skippedTotal` 短路、`v6.rolledback-<ms>`、错误文案含 `fingerprint`/`complete`），并已在 W4-A/W4-B 落地后全量实跑验证通过。若后续改字段名，改 `tests/migration/lib/checks.mjs` 与相应断言即可，**判据本身不弱化**。
- **指纹与 `--force`**：W4-A 的 `v6_run` 在 force 时会先重跑 `dump_sled`+`collect_files`（刷新 manifest 与 `v6/files` 拷贝、不重加密 vault），再把 `--force` 传给 kernel-migrate；测试篡改的是非改写件 `exports/export-note.txt`（角色卡 JSON 是改写投影，collect 不覆盖）。`register_ls` 每次重算并写入 `state.inputFingerprint`（重新基线），因此 LS 漂移用「直接改 `staging/localstorage.json`」模拟。
- **断点续跑**：`runMigrateCliAndKillOnProgress` 在首个 progress 行或 450 ms 时 SIGKILL；实测 `killed=true after 1 lines`，W4-B 的 resume 会丢弃自己写了一半的会话日志前缀并整份重写 → 续跑后与会话对照运行**逐字节相同**（含 session 日志与 vault 之外的全部数据）。对照运行与中断运行共用同一旧根路径（旧记录里嵌入了旧根绝对路径）。
- **`gen-fixtures.mjs --check`** 证明入库 fixture 与生成器一致；改 fixture 必须改生成器并重跑 `node tests/fixtures/authoring/gen-fixtures.mjs`。
- **secret-scan 白名单**：`tests/**` 整体在白名单内（`scripts/secret-scan.mjs`）；fixture 仍刻意只用 `SYNTH_…` 合成值，不出现 `sk-`/`mvp_` 形态字面量（`fixtures.test.mjs` 第 10 条防御性断言）。
- **size-budget**：`tests/**` 计入代码量分区 `tests/fixtures` / `tests/migration`（`scripts/size-budget.mjs`）。2027-01-01 实测：`tests/migration 3567`、`tests/fixtures 2469`、`tests 155`（W3 基线 `scripts/size-budget.json` 无这些分区，缺失按 0 预算计 → **需 gate-owner 在 W4 收尾按实测上调**；同时 `kernel-tests` 实测 1837 / 预算 1065 超 732，属 W4-A/B 新增）。
- **`node --test tests/migration/`**：Node 22.23 Windows 不接受目录作为位置参数（会当模块解析）；`tests/migration/index.js` 让该命令原样可用（等价于在一个进程内串行跑全部文件）。`node --test "tests/migration/*.test.mjs"` 则逐文件并行（每文件独立进程各跑一次 cargo `--no-run` 定位 harness，约多 2–10 s）。
- **性能**：`migration-perf.test.mjs` 只记录：kitchen-sink `all` ≈ 7–8.3 s（seed ~90 ms）；10k 消息整链 `all` ≈ 40.3 s（`run` ≈ 23 s 为 W4-B 自测参考；参考 60 s 仅对照）；内存峰值 `harnessPeakWorkingSetBytes` 本机取不到（null；PowerShell `Start-Process -PassThru` 未返回 `PeakWorkingSet64`，且不含 node.exe 子进程）。perf 用例含 sanity 断言（10k 迁移必须 `complete`），不是阈值门。
- 未验证：真机 `%APPDATA%\com.my-chat` 数据、真机 DSH 内核会话读路径（D6 由 W4-B verify 的 vendored 库执行）、跨账户 DPAPI（locked 路径已用非法密文覆盖）。
