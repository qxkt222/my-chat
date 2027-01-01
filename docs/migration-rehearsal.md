# 0.6.0 迁移演练记录（W10-C · migration-rehearsal）

> 日期：2027-01-01（HEAD `a73ba79`，工作树基线干净；与 W10-A/W10-D 并行执行）
> 依据：`design/02-data-migration.md` §11.4（预演 SOP 1–6）、§8.1（D1–D6 判据）、`docs/migration-contract.md`
> 对象：**合成 kitchen-sink 旧根**（`tests/fixtures/legacy-v050/kitchen-sink`，20 棵 sled 树 322 条、63 个磁盘文件、49 个 localStorage 键、17 个 `SYNTH_…` 明文探针；DPAPI 密文由 fixture-builder 运行时现造）。全部数据为合成，不读真机 `%APPDATA%\com.my-chat`、不碰 `~/.dsh`。
> 证据：`evidence/W10/migration/`（脚本 `scripts/`、读数 `reports/`、日志 `logs/`）。
> 结论：**演练通过**——D1–D6 全过、旧根逐字节不变、回滚/再迁移/幂等全部通过；未发现产品缺陷；仅一条入口文档口径差异（见 §8-1）。

---

## 1. 演练环境与离线入口

| 项 | 值 |
|---|---|
| 机器 | AMD Ryzen 7 5800H，16 逻辑核，32 GB 内存；Windows 11 |
| Node（驱动脚本） | v22.23.5（mise shim） |
| Rust host 入口 | `src-tauri/target/debug/deps/my_chat_lib-45bb72d040a7ac93.exe`（`w4_harness_entry`，即 `cargo test --lib` 测试二进制；HEAD `a73ba79` 提交后构建，mtime 2027-01-01 20:30:17 +08，sha256 `cf68e9e5…97c691`） |
| kernel-migrate CLI | 装配产物 `src-tauri/resources/kernel/app/node_modules/@mychat/kernel-migrate/lib/cli.js`（sha256 `4114e31c…9059d1`，与源码构建 `sidecar/plugins/kernel-migrate/lib/cli.js` 逐字节相同） |
| 迁移用 node | `src-tauri/resources/kernel/node/node.exe`（24.22.3，sha256 `86fc4785…ab4afa6`） |
| 隔离措施 | 把装配好的 `kernel/app`（9,641 文件）+ `node.exe` 复制到 `%TEMP%\mychat-w10c-stage-*\kernel-pinned`，经 `MYCHAT_KERNEL_DIR` 注入——W10-A 并行跑 `assemble-kernel.mjs` 会整体替换 `src-tauri/resources/kernel/`（演练开始时确实撞上一次），固定副本使演练不受其影响 |
| 临时目录 | 全部在 `os.tmpdir()`（`mychat-w10c-A-*`、`mychat-w10c-B-*`、`mychat-w10c-perf-*`），结束即清理 |
| 代理变量 | 全部 `HTTP(S)_PROXY/ALL_PROXY/*_proxy/grpc_proxy` 已 unset/剔除 |

**入口说明（重要）**：`design/02` §11.4 第 2 步写的 `my-chat-0.6.0 --migrate-preflight` **在 0.6.0 代码里没有对应 CLI 开关**（`src-tauri/src/main.rs` → `my_chat_lib::run()` 不解析命令行参数；全仓检索无 `migrate-preflight`）。真实入口是：

- Tauri 命令 `v6_preflight / v6_dump_sled / v6_collect_files / v6_register_ls / v6_run / v6_verify / v6_rollback`（`src-tauri/src/commands/migrate.rs`，前端首启迁移向导调用）；
- 离线可执行等价物 = 上述命令背后的同一套 `legacy_migration::pipeline::*`，经 Rust 测试桥 `w4_harness_entry` 驱动（`tests/migration/**` 用的就是它），环境变量 `MYCHAT_OLD_ROOT=<tmp>/com.my-chat`、`MYCHAT_NEW_ROOT=<old>/v6`、`MYCHAT_W4_HARNESS=<cmd>`；输出一行 `MYCHAT_HARNESS_RESULT {json}`；
- kernel-migrate CLI 由 Rust 流水线自己以子进程拉起（`<node> cli.js --phase convert|verify --old-root … --new-root …`），演练没有绕过它。

映射：`preflight→v6_preflight`、`dump_sled→v6_dump_sled`、`collect_files→v6_collect_files`、`register_ls→v6_register_ls`、`run→v6_run`、`verify→v6_verify`、`rollback→v6_rollback`。

复现：

```bash
cd <repo> && unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy
node evidence/W10/migration/scripts/rehearse.mjs   # kitchen-sink 全流程（~36 s）
node evidence/W10/migration/scripts/perf10k.mjs    # 10k 消息性能读数（~60 s，含夹具生成与固定内核）
```

---

## 2. 步骤与读数（kitchen-sink）

演练分两个工作区（同一合成 fixture、不同临时路径）：
- **WS-A**：完整迁移到 `complete` → D1–D6 抽检 → 幂等重跑 → 在 `complete` 上尝试回滚（契约要求拒绝）。
- **WS-B**：迁移到 `converted`（未 verify）→ **回滚** → 核对回滚标记与旧根字节 → **再迁移**到 `complete` → D1–D6 → 幂等重跑 → 与 WS-A 计数对比（不重复）。

> 为什么回滚不放在 WS-A 的 `complete` 之后：契约 §7.3 规定 `phase == complete` 时 `v6_rollback` 拒绝（旧根从未被修改，回退旧版即可）。WS-A 实测了这条拒绝路径；真实回滚在 WS-B 的 `converted` 阶段执行。

### 2.1 预检（只读，§11.4-2）

`MYCHAT_W4_HARNESS=preflight`（= `v6_preflight()`），WS-A 101 ms / WS-B 98 ms：

| 读数 | 值 |
|---|---|
| `ok` | true |
| `sled.exists / opens / schemaVersion` | true / true / 3（`db_meta.meta:version=3`） |
| `sled.trees / totalKeys / unknownTrees` | 20 棵树 / 322 键 / `["zzz_unknown"]`（2 键） |
| `files.counts` | 16 个实体、63 个文件（characters 7、exports 4、games 5、plugins 6、generated 2、knowledge 3、lorebooks 3、presets 3、simulation 3、tavern 4、adapters 5、reports 5、protection 2、plugin_mode 3、app_mode 2、misc 1） |
| `freeBytes / requiredBytes / spaceOk` | 42.6 GB / 33.87 MB（= (旧根文件字节+sled 字节)×1.2+32 MiB）/ true |
| `v6.exists/phase/runId` | false / null / null（预检**没有创建** `v6\`） |
| `warnings` | `unknown-trees: zzz_unknown`、`legacy-plugin-mode`（旧版 plugin 双模式，新壳不恢复） |
| 旧根摘要（预检前后） | 65 文件 / 261,270 字节 / sha256 `7c087bba…be6ff6d` 不变（WS-A）；`d836ed01…c8769d4`（WS-B） |

### 2.2 完整迁移（WS-A）与状态机

| 步骤（harness 命令 = Tauri 命令） | 耗时 | 结果 | 之后 `state.phase` |
|---|---:|---|---|
| `preflight` = `v6_preflight` | 101 ms | ok；Inventory 见 §2.1 | （未建 state） |
| `dump_sled` = `v6_dump_sled` | 378 ms | ok；322 行入 staging，`unknownTrees=["zzz_unknown"]`，`inventoryOk=true` | `dumped` |
| `collect_files` = `v6_collect_files` | 261 ms | ok；58 条 manifest（copy 25 + rewrite 2 + 列表 31） | `collected` |
| `register_ls` = `v6_register_ls` | 145 ms | ok；`count=49`（含 3 个未知键 → warning） | `collected`（重基线 `inputFingerprint`） |
| `run` = `v6_run` | 5,167 ms | ok；`status=converted`（驱动 kernel-migrate `--phase convert`） | `converted` |
| `verify` = `v6_verify` | 820 ms | ok；`report.status=complete` | `complete` |

- `runId=0f3d3244-3b7f-43f9-a2d3-2583b3c0d348`；`inputFingerprint=7ef78a93…45d40e4`。
- 旧根摘要在每一步之后都等于基线（65 文件 / 261,270 字节 / 同 sha256）。
- state 阶段只前进：`dumped → collected → converted → complete`（`register_ls` 不把 `collected` 改回；`verify` 直接到 `complete`）。
- ledger 行数：`domains.jsonl` 761、`files.jsonl` 27、`secrets.jsonl` 18、`sessions.jsonl` 9。

### 2.3 report.json · D1–D6 表（WS-A 与 WS-B 再迁移读数一致）

| 判据 | 读数（`report.checks.*`） | 独立复核（`rehearse.mjs` 直接从产物重算） | 结论 |
|---|---|---|---|
| **D1 覆盖** | `ok=true, entities=32, unaccounted=0, overAccounted=0` | 32 行：src 873 = dst 845 + rawArchived 28 + dropped 0；逐行 `unaccounted` 全 0，无 over-accounted；全仓 873/845/28 与 `tests/README` 的 W4 基线一致 | **通过** |
| **D2 往返恒等** | `ok=true, checked=845, failed=0` | 32 个实体 `roundtripOk=845, roundtripFail=0`，无失败实体 | **通过** |
| **D3 字节相等** | `ok=true, copied=25, rewritten=2, okCount=27, mismatches=0`；`report.files={manifestEntries:58, copied:25, rewritten:2, verified:27, mismatches:0}` | 同上 | **通过** |
| **D4 DSH 合法** | `ok=true, sessions=9, failed=0` | 9 个 `.jsonl.zstd` 日志全部在多帧 zstd 下解出（`sessions/<projectKey(<v6>/workspace)>/<encoded>/`，`_no-cwd` 0 个）；样例 9/9：header `version=4`、`agentPreset ∈ {mychat-work,mychat-tavern,mychat-sim}`、`cwd=<v6>/workspace`、信封字段完整（`invalidEnvelope=0`）；事件数 7–31（turn/start、user/message、assistant/message、mychat/message-meta 对得上） | **通过** |
| **D5 秘密守恒 + 零泄漏** | `ok=true, checked=18, entries=16, locked=2, mismatches=0, leaks=0, plaintextHits=0, patternHits=0` | vault 16 条（model-key 2 / setting 7 / mcp-env 4 / template-key 3），`v=1 scope=dpapi-user`，REF 全符合 `^MYCHAT_(MODEL\|TPL\|SETTING\|MCP)_[A-Z0-9_]+$`；secrets-index 18 条 = 16 ok + 2 locked（`MYCHAT_MODEL_MC_LOCKED_KEY_MODEL_E01A50`、`MYCHAT_SETTING_LEGACY_CLOUD_SECRET`，均不入 vault）；17 个明文探针在整棵 `<v6>` 命中 0；`staging/`、`ledger/`、`migration/` 的 `ENC:`/`enc:v1:`/非法 `@@secret:` 命中 0/0/0；域数据无旧密文前缀；`$DSH_HOME` 下无 `/credentials/i` 文件；vault.json 不含明文 | **通过** |
| **D6 语义可用** | `ok=true`（`verify-node.json` `checks.d6.ok=true`，由 kernel-migrate verify 的 DSH 读路径 smoke 给出） | 域读路径抽样见 §3 | **通过** |

`status = complete` ⇔ node ok && d1..d6 全 ok && failures 空 && plaintextLeaks 0：本演练 `failures=[]`、`secrets.plaintextLeaks=0`；`tests/migration/lib/checks.mjs` 的 `assertReportComplete` 与 `assertVerifyNode` 均通过。

`report.warnings`：`unknown-trees(zzz_unknown)`、`ls-unknown-key`×3、`corrupt-json`（kitchen-sink 刻意注入的坏记录/坏文件）等（见 `reports/A-report.json`）。

---

## 3. 抽检（§11.4-5）

对 WS-A 的 `complete` 产物逐面板做只读抽样（脚本 `spotCheck`，全量读数在 `reports/A-spotcheck.json`；WS-B 再迁移后同样读数）：

| 面 | 抽样与结果 |
|---|---|
| 会话（9 个） | `mychat_chat.conversations` 4 条（`mc-work-conv-alpha` 标题 61 字、`mc-work-conv-beta`、`mc-work-conv-gamma`、`mc-work-conv-空会话` 中文 id）；`mychat_tavern.conversations` 3；`mychat_sim.conversations` 2。样例日志事件数：work-alpha 31 事件/2 turn（user 2、assistant 5、message-meta 7）、tav-1 31 事件/2 turn（user 2、assistant 4、meta 7）、sim-1 27 事件/2 turn、空会话 7 事件/1 turn；全部 `cwd` 匹配且信封合法 |
| 域 | `mychat_settings`、`mychat_models`（表 `models, legacy_adapters, routes, defaults, auxiliary, runtime`）、`mychat_meta` 存在；`mychat_chat.global` 5 键；`mychat_knowledge` bases 4 / documents 7 / chunks 212；`mychat_memory.memories` 4；`mychat_legacy.records` 404（raw 全量归档） |
| 附件/文件库 | `dsh-home/attachments/v1/file-objects/**` 14 个文件（知识原文）；`<v6>/files` 27 个文件（characters 头像 PNG/角色卡 JSON、exports、generated、games、plugins、presets、knowledge 等，25 copy + 2 rewrite 角色卡） |
| 凭据 | vault 16 条（见 §2.3 D5）、locked 2 条只在 secrets-index/report 里记 ref+src；域数据里敏感位置只有 `@@secret:<REF>` 占位（staging/ledger 扫描 0 违规） |
| 知识分块 | 抽样 `bigdoc.txt#0/#1`（旧形状无 embedding，`embEncoding=null`）；带向量的块（keyword 256 维 / openai 384 维）由 D2 往返 845/0 覆盖 |

---

## 4. 回滚（WS-B，`v6_rollback`）

| 项 | 读数 |
|---|---|
| 回滚前 | phase `converted`、`runId=41580f33-a1ea-4e0a-8ca8-927e24f0d162`、`v6` 存在（目标数据哈希 `96f06340…b74371`） |
| 调用 | `MYCHAT_W4_HARNESS=rollback`，49 ms，`ok=true`，返回 `{rolledBackTo:"<old>/v6.rolledback-1798806716023", phase:"rolled_back"}` |
| v6 标记 | 原 `v6\` 已不存在；旧根下出现 `v6.rolledback-<unixms>`（命名符合 `^v6\.rolledback-\d+(-\d+)?$`，位于旧根内）；其 `migration/state.json.phase == "rolled_back"` |
| 旧根字节 | 逐字节不变：65 文件 / 261,270 字节 / sha256 `d836ed01…c8769d4` == 基线（排除 `v6` 与 `v6.rolledback-*`；见 §8-3） |

**在 `complete` 上回滚（WS-A）**：`ok=false`，错误「迁移已完成（complete），不自动回滚；旧根从未被修改，回退旧版即可」（命中 `"complete"`）；`v6\` 仍在、目标数据哈希不变（`3bb2725e…6b03c5`）、旧根不变——符合契约 §7.3。

---

## 5. 再迁移与幂等（§11.4-6 / 设计 §11.3-2）

**回滚后再迁移（WS-B）**：`preflight → dump_sled → collect_files → register_ls → run → verify`，阶段 `dumped → collected → converted → complete`（`runId=458db52f-b0e2-4e9f-856f-3e609425368c`，fingerprint `e9a06a75…43171d`）。再迁移时 `collect_files`/指纹正确忽略了旧根里的 `v6.rolledback-*` 目录；结果 `status=complete`，**D1–D6 读数与 WS-A 完全一致**（§2.3 表）。

**不重复（WS-B vs WS-A，同 fixture）**：

| 维度 | WS-A | WS-B（回滚后再迁移） | 一致 |
|---|---:|---:|---|
| 32 实体逐项 `src/dst/raw/dropped` | 见 `A-report.json` | 同 | 差异 0 项 |
| 会话日志数 | 9 | 9 | ✓ |
| `mychat_chat.conversations / tavern / sim` | 4 / 3 / 2 | 4 / 3 / 2 | ✓ |
| knowledge bases/documents/chunks | 4 / 7 / 212 | 4 / 7 / 212 | ✓ |
| memories / legacy records | 4 / 404 | 4 / 404 | ✓ |
| attachments 文件 / files | 14 / 27 | 14 / 27 | ✓ |
| vault 条目（按 kind） | 16（2/7/4/3） | 16（2/7/4/3） | ✓ |

**已完成后再跑（幂等短路，WS-A 与 WS-B 各做一次）**：再调 `run` → `{status:"complete", alreadyComplete:true, skipped:true, skippedTotal:873, srcTotal:873}`（106 ms / 117 ms）；再调 `verify` → `status=complete`、D1–D6 仍全 ok；两次之后 `targetDataHash`（`dsh-home/{data,sessions,attachments}` + `files` + `secrets/vault.json`）与短路前**逐字节相同**，旧根仍等于基线。

---

## 6. 性能：10k 消息（设计 §11.3-7，只记录不设门）

夹具：与 `tests/migration/migration-perf.test.mjs` 同一生成器——200 会话 × 50 消息 = 10,000 消息（+ 200 会话 + 1 模型 + 2 设置 + 1 db_meta；sled 源 4.53 MB）；`seed_sled` 后用 PowerShell 计时壳跑一次完整 `MYCHAT_W4_HARNESS=all`（preflight→dump→collect→register_ls→convert→verify）。读数 `reports/perf10k.json`：

| 指标 | 读数 | 参考（推断值，非门） |
|---|---|---|
| 整链墙钟 `all` | **38.4 s**（38,448 ms；含轮询计时壳开销） | < 60 s ✓ |
| Rust harness 进程峰值工作集（~100 ms 采样） | **43.6 MB** | — |
| 进程树峰值（harness + node.exe 迁移子进程，采样） | **204.2 MB** | < 1 GB ✓ |
| 结果 | `status=complete`，`d6` 全 ok：D1 32 实体 src 20,421 = dst 20,421、unaccounted 0；D2 checked 20,421 / failed 0；D4 sessions 200 / failed 0；messages 10,000 往返 10,000/0；raw 10,206 往返 10,206/0 | — |

机器负载说明：16 核 Ryzen 7 5800H / 32 GB；运行时 W10-A/W10-D 并行在跑（当时 `node` 进程 6 个共约 300 MB；可用内存 ~13 GB；桌面常驻 Cherry Studio/handy/vmmemWSL 等）。与文档基线（W4 时整链 ≈ 40.3 s、`run` ≈ 23 s）同量级，略快。已知局限：`Start-Process -PassThru` 的 `PeakWorkingSet64` 在本机取回为 0（与 W4 记录一致），故内存取采样峰值；节点子进程内存不计入「harness 峰值」而计入「进程树峰值」。

---

## 7. 结论

1. 合成 kitchen-sink 旧根经真实入口完成 预检 → 迁移 → 校验 → 抽检 → 回滚 → 再迁移 → 幂等重跑 全流程；**D1–D6 全部通过**、`report.status=complete`、`failures=0`、`plaintextLeaks=0`。
2. **旧根逐字节不变**：WS-A 11 次、WS-B 15 次摘要检查全部等于基线（含 preflight、dump、convert、verify、rollback、再迁移、幂等重跑之后）。
3. **回滚**：`converted` 阶段实际回滚成功（v6 改名 `v6.rolledback-<ms>`、state 落 `rolled_back`、旧根字节不变）；`complete` 阶段按契约拒绝且不动 v6/旧根。
4. **幂等/不重复**：回滚后再迁移与首次迁移读数完全一致；`complete` 后重跑走 `alreadyComplete` 短路（873/873 跳过），目标数据哈希不变。
5. **性能**：10k 消息整链 38.4 s、进程树峰值 204 MB，均低于推断参考值。
6. **未发现产品缺陷**（D1–D6、回滚旧根、幂等、指纹与 `v6.rolledback-*` 忽略均正确）。

---

## 8. 限制、风险与观察

1. **入口口径（P2 文档差异，非产品缺陷）**：`design/02` §11.4 写「运行 `my-chat-0.6.0 --migrate-preflight`」，但 0.6.0 可执行文件不解析 CLI 参数，预检只以 Tauri 命令 `v6_preflight()`（经首启向导）暴露；离线复现须用 `w4_harness_entry`（或直接调 `kernel-migrate` 的 convert/verify）。`docs/migration-runbook.md` 应据此写真实入口，不要写不存在的开关。
2. **Rust 侧走的是 `cargo test --lib` 测试桥**：演练的 `v6_*` 是同一份 `legacy_migration::pipeline` 函数，`commands/migrate.rs` 只是 `spawn_blocking` 薄包装；未在真窗（Tauri GUI + WebView localStorage 登记 + 事件 `migration://progress/done`）里重放整条向导链路（W8 已做真窗验收）。`register_ls` 输入取自 fixture 的 `localstorage.json`（49 键）而非真 WebView。
3. **回滚目录位置**：按契约 `v6.rolledback-<ms>` 被改名到**旧根目录内**，所以「旧根字节不变」只能按「排除 `v6` 与 `v6.rolledback-*` 的 65 个原始文件」来度量（含回滚目录的原始树哈希会变，属预期）。真机若旧根所在盘空间紧张，回滚不额外占用（同一卷改名），但后续再迁移的 `preflight`/`collect_files`/指纹必须持续忽略 `v6.rolledback-*`——本次已验证。
4. **DPAPI**：locked=2 是 fixture 刻意注入的非法密文（覆盖跨账户/损坏密文路径）；同账户现造的 16 条全部解出并重新保护。跨账户（另一 Windows 用户）回滚/迁移未演练。
5. **EMFILE / >8k 记录**：kitchen-sink 仅 213 块；10k 性能夹具的 raw 10,206 条走 `mychat_legacy` 直读直写（W4-B 绕开 per-record 整表加载），本次 10k 运行 `complete` 再次佐证；未在本次重跑 `tests/migration` 全量套件（W4/W9 门禁已覆盖）。
6. **并发装配冲突**：演练开始时 W10-A 正在 `assemble-kernel.mjs`，`src-tauri/resources/kernel/app/node_modules/@mychat/kernel-migrate` 一度不存在（且 Node 22 对正在被替换的目录做 `fs.cpSync` 递归复制会直接异常退出）；演练用固定副本规避。发布/验收时若与装配并行跑迁移测试，需等装配稳定。
7. **性能数字含并行负载**：W10-A 的 release 构建/文档任务同期在跑；10k 墙钟为单次读数。
8. **未验证**：真机 `%APPDATA%\com.my-chat` 大数据（GB 级、sled 快照多次线性拷贝成本，契约 §1 已登记未优化）；真窗向导 UI；跨账户 DPAPI；MSI/NSIS 安装后的实际路径解析（W10-A 负责）。

---

## 9. 证据清单（`evidence/W10/migration/`）

| 路径 | 内容 |
|---|---|
| `scripts/rehearse.mjs` | kitchen-sink 全流程驱动（WS-A + WS-B，逐步摘要/阶段/报告/抽检） |
| `scripts/perf10k.mjs` + `scripts/run-measure.ps1` | 10k 消息夹具、计时与进程树内存采样 |
| `reports/rehearsal-summary.json` | 机器可读总读数（各步耗时、阶段、摘要链、D1–D6、抽检、判定 12 项全 true） |
| `reports/A-preflight-inventory.json`、`A-staging-inventory.json`、`A-dump_sled.json`、`A-collect_files.json`、`A-register_ls.json`、`A-files-manifest.json`、`A-secrets-index.json`、`A-progress.json` | 各阶段产物副本 |
| `reports/A-report.json`、`A-verify-node.json`、`A-state.json`、`A-report-after-rerun.json`、`A-spotcheck.json` | WS-A 完成态报告/校验/状态/幂等重跑/抽检 |
| `reports/B-report.json`、`B-verify-node.json`、`B-state.json`、`B-rollback.json` | WS-B 回滚与再迁移证据 |
| `reports/perf10k.json`、`perf10k-report.json`、`perf10k-verify-node.json`、`perf10k-state.json` | 10k 性能与报告 |
| `logs/rehearse.console.log`、`rehearse.log`、`A-run.stdout.log`、`A-verify.stdout.log`、`B-verify.stdout.log`、`perf10k.console.log`、`perf10k-harness.std*.log`、`perf10k-measure.ps1.out.log` | 原始输出留档 |
