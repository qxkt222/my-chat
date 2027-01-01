# my-chat 0.6.0 迁移操作手册（Runbook）

> 适用对象：从 **my-chat 0.5.0** 升级到 **0.6.0** 的用户 / 支持人员 / 发布验证人员。
> 依据：`design/02-data-migration.md` §11.4 SOP、§10 旧数据保留策略、§8.1 D1–D6 判据；实现契约见 [`docs/migration-contract.md`](./migration-contract.md)。
> 本手册只使用环境变量/相对写法（`%APPDATA%\com.my-chat`），不包含任何个人绝对路径。
> 合成旧根上的完整演练记录见 `docs/migration-rehearsal.md`（W10-C 产出）。

---

## 0. 先读懂这几件事

| 事实 | 含义 |
|---|---|
| **旧根只读**：`%APPDATA%\com.my-chat\`（0.5.0 数据：`sled_db\`、`characters\`、`presets\`、`games\`、`plugins\`、`adapters\`、`tavern\`…） | 迁移**不删除、不改名、不写入**旧根任何一个字节（含 `sled_db\db`、`conf`、`snap.*`）。唯一例外是旧根下的 `components\`（可选组件二进制，新旧版共享）。回滚时把 `v6\` 改名为旧根内的 `v6.rolledback-<时间戳>`（旧根原始文件字节按「排除 `v6*`」度量保持不变）。 |
| **新根**：`%APPDATA%\com.my-chat\v6\` | 0.6.0 唯一写入面：`dsh-home\`（DSH 会话 / 域 / 附件 / 技能）、`secrets\vault.json`（DPAPI 密文库）、`files\`（文件库）、`workspace\`、`migration\`（状态、staging、ledger、报告）、`logs\`、`reports\`、`updates\`、`backups\`。 |
| **迁移是全量复制 + 转换**，不是移动 | 成功判据是独立复核 D1–D6 全过 + 无失败项 + 明文泄漏 0：`report.json` 的 `status = complete`。 |
| **回退旧版随时可行** | 0.5.0 对 `v6\` 无感知；卸载 0.6.0（保留 appdata）→ 安装 0.5.0 → 启动即回到旧数据。0.6.0 期间新写的数据留在 `v6\` 里，不会丢。 |
| **DPAPI 绑定当前 Windows 用户** | `v6\secrets\vault.json`（以及旧根里的旧密文）只有同一台机器、同一 Windows 用户能解开。把数据拷贝到别的机器/账户做演练时，解不开的条目只会计为 `locked`，不算失败。 |

### 迁移阶段（`<v6>\migration\state.json` 的 `phase`）

```
init → dumped → collected → converted → verified → complete | failed | rolled_back
```

- 阶段只前进不回退；`failed` 可续跑（重试）；`complete` 后再次运行会直接短路（全部跳过，不重复写）。
- 入口只有两处（首启遮罩与设置页共用同一个向导组件）：
  1. **首启迁移向导**：0.6.0 启动时检测到旧根存在且 `v6` 迁移未完成，自动弹出「欢迎升级到 my-chat 0.6.0」遮罩；
  2. **设置 → 数据与迁移**：任何时候可再次打开查看阶段、报告，并执行重试 / 回看 / 回滚。迁移完成后首启不再弹出遮罩。

### 向导按钮 ↔ 底层动作（`src-tauri/src/commands/migrate.rs`）

| 按钮 | 底层命令 | 说明 |
|---|---|---|
| 开始迁移 / 继续迁移 | `v6_preflight` → `v6_dump_sled` → `v6_collect_files` → `v6_register_ls` → `v6_run` → `v6_verify` | 一键顺序执行；打开向导时已先做过一次只读预检。`rolled_back` / 尚未开始时显示「开始迁移」，其余未完成阶段显示「继续迁移」。 |
| 重试 | `v6_run` → `v6_verify` | 只在 `collected / converted / failed` 阶段可用；从断点续跑（逐实体幂等）。 |
| 回看 | `v6_verify` | 只在 `converted / verified / complete / failed` 阶段可用；重新做独立复核并刷新 `report.json`。 |
| 回滚 | `v6_rollback` | 仅当 `v6` 存在且阶段**不是** `complete` / `rolled_back` 时可用；二次确认后把 `v6\` 改名为 `v6.rolledback-<时间戳>`。 |
| 进入应用 | — | 关闭首启遮罩，启动（或继续）应用。 |

### 磁盘空间与耗时

- 预检给出的 `requiredBytes =（旧根文件字节 + sled_db 字节）× 1.2 + 32 MiB`，与旧根所在盘的可用空间比较；`spaceOk=false` 时预检 `ok=false`，向导拒绝开始。
- 预检 / 导出 / 校验 / 指纹计算都会把旧 `sled_db` 整体复制到 `%TEMP%\my-chat-sled-snap-*` 再打开副本（sled 打开即会改写自身文件，直接打开会改旧根字节）。因此**真机大库会有数次线性拷贝耗时**，并需要 `%TEMP%` 所在盘同样有足够空间（至少与 `sled_db` 等大，建议 ≥ 旧根的 2 倍）。
- 向导的进度来自 `migration://progress` 事件（节流约 7Hz，实体边界必发）；结束时收到 `migration://done`。

---

## 1. 迁移前准备（必做）

1. **关闭 0.5.0**（确认托盘/任务管理器里没有 `my-chat.exe` 残留进程），并退出 0.6.0 的任何实例。
2. **确认磁盘空间**：旧根所在盘（通常是系统盘）至少留出「旧根体积 × 2 + 数百 MB」；`%TEMP%` 所在盘同理。
3. **不要同时运行 0.5.0**：迁移期间旧根必须保持不变。若之后旧根有任何变化（改了旧文件 / 旧 sled / localStorage），未强制的情况下 `v6_run` 会以「指纹漂移」拒绝重跑（见 §7）。
4. 确认 `%APPDATA%\com.my-chat` 存在。全新安装（没有旧根）不会出现迁移向导，直接进入应用。

---

## 2. 第 1 步 · 只读预检（Preflight）

**目的**：在不写任何文件的前提下看清「要迁多少、够不够空间、旧库能不能打开」。

- **操作**：启动 0.6.0 → 首启向导打开即自动调用 `v6_preflight()`（只读：不创建 `v6\`，不建任何目录，不改旧根）；或之后在「设置 → 数据与迁移」打开同一向导，同样自动预检。想重新读取可点「重新检查」。
- **看什么**（向导「旧数据盘点」区 / `v6_preflight` 返回的 `Inventory`）：
  - 旧数据目录、旧 sled 树数与键数（`sled.trees / totalKeys / unknownTrees`）、磁盘文件数与字节数、磁盘余量 / 需要量 / 是否充足；
  - 预检告警 `warnings[].code`：`old-root-missing`、`sled-missing`、`sled-open-failed`、`space-insufficient`、`space-unknown`、`unknown-trees`（存在未知树，会原样归档，不阻断）、`legacy-plugin-mode`、`symlink-skipped`；
  - `ok = oldRootExists && sled.exists && sledOpens && spaceOk != false`。`ok=false` 时向导会显示原因并禁用「开始迁移」。
- **风险提示**：
  - 预检只输出计数 / 体积 / 路径，**不输出任何数据内容或秘密值**；不要把 `%TEMP%` 快照目录或 staging 内容贴到公开渠道。
  - 预检失败（旧根缺失 / sled 打不开 / 空间不足）时**不要**尝试手工删改旧根；按提示修复空间或旧库状态后重新预检。
- **开发 / 演练用的离线等价入口**（可选，不影响真机流程）：`tests/migration` 的 `w4_harness_entry`（`cargo test --manifest-path src-tauri/Cargo.toml --lib w4_harness_entry -- --nocapture`，环境变量 `MYCHAT_W4_HARNESS=preflight`、`MYCHAT_OLD_ROOT=<临时旧根>`，见 `src-tauri/src/legacy_migration/harness.rs`、`tests/README.md` 与 `docs/migration-rehearsal.md`）。
  **注意**：0.6.0 **没有** `my-chat-0.6.0 --migrate-preflight` 这个命令行开关（`main.rs` 不解析任何参数）；真机预检的唯一入口是首启迁移向导 / 「设置 → 数据与迁移」（内部调用 Tauri 命令 `v6_preflight()`），离线复核请用上面的 harness 入口。

---

## 3. 第 2 步 · 备份旧根（双保险）

**目的**：迁移本身已保证旧根字节不变，备份只为防磁盘故障 / 误操作。

1. 关闭 0.5.0 后，优先使用 0.5.0 自带的备份导出功能，把备份导出到**另一个磁盘或外部介质**（与 `%APPDATA%` 不同盘）。
2. 或者手工整目录复制：把 `%APPDATA%\com.my-chat` 复制到外部介质上的一个带日期的新目录（不要复制到 `%APPDATA%\com.my-chat` 内部或其 `v6\` 下）。
3. 记录备份占用与时间；如需校验，可对旧根做一次只读的哈希清单（不写回旧根）。
4. **风险提示**：
   - 备份目录里含 DPAPI 密文（`sled_db` 里的 `ENC:` 值、`vault.json`）——只能在本机本用户下解密；把备份拷到别的账户/机器只能用于「演练流程」，不能直接还原密钥。
   - 不要把「备份目录」放回旧根里面，否则下一次预检会把备份当成旧数据统计。

---

## 4. 第 3 步 · 可选：先在测试环境演练

- 完整演练应使用**合成数据**（`tests/fixtures/legacy-v050/{minimal,kitchen-sink}`）或临时目录，并且只通过 `MYCHAT_OLD_ROOT` / `MYCHAT_NEW_ROOT` 指向临时根；合成旧根演练不需要、也不应该接触真实旧根。
- 如果你确实要把真实旧根复制到测试机 / 测试账户演练：整个流程可以走通，但 DPAPI 跨账户解不开 → 报告里这些条目计入 `secrets.locked`（只记引用名与来源，不记值），**不算失败**；不要据此判断迁移有缺陷。演练副本用完后删除即可。
- 发布验证的合成旧根完整演练步骤与读数见 `docs/migration-rehearsal.md`。

---

## 5. 第 4 步 · 正式迁移（首启向导）

1. 启动 0.6.0。检测到旧数据后出现「欢迎升级到 my-chat 0.6.0 / 数据迁移向导」遮罩，向导已显示预检盘点结果。
2. 点 **「开始迁移」**。向导依次执行并显示进度（阶段 → 进度条 → 当前实体 `done/total`）：
   1. **预检**（`v6_preflight`，只读复核）；
   2. **导出旧库**（`v6_dump_sled`）：旧 sled 全量树 → 脱敏 staging（`v6\migration\staging\sled\*.jsonl`）；旧密文同栈帧解封再封装入 `v6\secrets\vault.json`，解不开的记 `locked`（只记引用名/来源）；旧明文密钥加密入 vault，staging 只留 `@@secret:REF`；
   3. **收集文件**（`v6_collect_files`）：遍历旧根（排除 `components`、`sled_db`、`v6`），`characters / presets / games / plugins / generated / exports` 字节拷贝到 `v6\files\…` 并回验 sha256；`adapters\**` 的明文 key 入 vault 并写脱敏副本；写 `files-manifest.json`；
   4. **登记浏览器数据**（`v6_register_ls`）：把旧 WebView2 localStorage 条目原样登记到 `staging/localstorage.json`，并以此重算输入指纹；
   5. **转换**（`v6_run`）：启动内核自带的 `kernel-migrate --phase convert`，写入 16 个 `mychat_*` 域、DSH v4 会话日志（`v6\dsh-home\sessions`）、附件、文件库投影、ledger / progress / report；
   6. **校验**（`v6_verify`）：独立复核（`kernel-migrate --phase verify` + Rust 独立检查）→ 合入 D1–D6 → 写最终 `report.json` → 阶段置 `complete` 或 `failed`。
3. 完成后向导显示「迁移已完成并通过校验」，点 **「进入应用」**；同一会话内 providers 域会从磁盘重载并自动导入旧模型路由（无需重启应用）。
4. **风险提示**：
   - **迁移转换期间不要经界面同时编辑模型 / MCP 配置**（迁移进程与内核各持一份 domain 快照，不互相加锁；迁移完成后会自动重载）。
   - 迁移期间不要启动 0.5.0，不要手工改动 `%APPDATA%\com.my-chat` 下旧根任何文件（包括旧版 WebView2 localStorage）。
   - 中途关闭应用 / 断电是安全的：再次启动会显示向导并可从断点「继续迁移」（阶段机 + 逐实体幂等 + 临时文件清理）。**不要手工删除 `v6\migration\` 里的 state / staging / ledger**。
   - 若阶段为 `failed`：先看向导「失败项」与 `report.json` 的 `failures`，修复原因（如磁盘空间）后点 **「重试」**（`v6_run` → `v6_verify`）；不需要从头再来。

---

## 6. 第 5 步 · 核对与抽检

### 6.1 看报告（必须全过）

报告位置：`%APPDATA%\com.my-chat\v6\migration\report.json`（向导「迁移报告摘要」区同步展示；「设置 → 数据与迁移」可回看）。核对：

| 字段 | 期望值 |
|---|---|
| `status` | `complete`（`failed` 则看 `failures` / `error`） |
| `failures` | `[]`（空） |
| `secrets.plaintextLeaks` | `0`（staging / ledger / progress / logs 中旧明文与 `ENC:`/`enc:v1:`/`@@secret:` 模式命中数） |
| `secrets.locked` | 通常 `[]`。非空表示旧密文在当前 Windows 用户下解不开（换过账户/机器，或旧数据本身损坏）：对应密钥需在模型/搜索/设置页**重新填写**；不算迁移失败。 |
| `checks.d1.ok` / `unaccounted` | `true` / `0`（源清点每一项都被迁出、归档或按白名单丢弃） |
| `checks.d2.ok` / `failed` | `true` / `0`（域记录与会话往返还原后哈希与源一致） |
| `checks.d3.ok` / `mismatches` | `true` / `0`（文件库字节相等；改写型 `characters/<id>.json` 按 ledger 核对） |
| `checks.d4.ok` / `failed` | `true` / `0`（全部会话过 DSH `validateSessionLog` 且可读回） |
| `checks.d5.ok` / `leaks` | `true` / `0`（秘密守恒：vault 条目 + locked = 旧密文明文条数；零泄漏） |
| `checks.d6.ok` | `true`（抽样会话经 DSH 读路径、知识库可查询） |
| `entities[]` | 逐实体 `srcCount == dstCount + dropped + rawArchived`；`roundtripFail == 0`；`failures == []` |

`status = complete` 当且仅当：Node verify 通过、D1–D6 全 `ok`、`failures` 为空、`plaintextLeaks == 0`。向导中 D1–D6 每项显示「通过 / 失败 / 未执行」；任何一项为 FAIL 视为**未通过**，按 §7 处理。

### 6.2 抽检（每个旧面板 1–2 条主路径）

| 旧功能 | 抽检点（在 0.6.0 对应面板） |
|---|---|
| 会话 / 对话 | 打开 2–3 条旧会话（`mc-work-*`），消息、推理、书签、置顶/项目在；能继续发一条消息；会话搜索能命中旧标题/正文 |
| 角色扮演 / 推演 | 旧酒馆会话可打开、swipe 切换、摘要与 Persona 在；旧推演会话状态表/时间线在 |
| 知识库 | 旧库可列出文档与分块，检索能命中已知内容；挂载到会话后检索工具可用 |
| 记忆 / 技能 / 预设 | 记忆检索有结果；技能列表与 `SKILL.md` 在；提示词 / 正则预设与用量可读 |
| 模型与服务商 | 「模型」面板可见自动导入的旧路由；旧明文 key 的模板适配器可直接调用；旧 DPAPI key 无需重填（`locked` 的除外） |
| MCP / 团队 / 绘图历史 | MCP 服务器列表与策略在；旧团队记录只读可查；绘图历史出现在图库/绘图历史中 |
| 小游戏 | 最高分、存档、键位映射在，可继续玩 |
| 插件 | 旧 v2 `.mychat-plugin` / legacy v1 插件启用态保留，可查看与启停 |
| 角色 / 世界书 / 图片文件 | 角色卡、头像、世界书、生成图片可从 `v6\files\…` 打开 |

### 6.3 文件系统核对（可选）

- `v6\dsh-home\{sessions,data,attachments,skills}`、`v6\files\`、`v6\secrets\vault.json`、`v6\migration\{state.json,report.json,ledger\,staging\}` 存在且非空（对应旧根数据量为空时可为空）。
- 旧根快照比对：迁移前后的旧根文件清单哈希应一致（`v6\` 是新建的；旧根下只允许出现 `v6\` 与 `v6.rolledback-*`）。

---

## 7. 第 6 步 · 回滚（失败 / 未通过时）

### 7.1 什么时候可以回滚

- 向导的 **「回滚」** 按钮可用条件：`v6` 存在，且阶段**不是** `complete`、**不是** `rolled_back`（如 `init / dumped / collected / converted / verified / failed`）。
- 阶段已是 `complete` 时按钮被禁用——`complete` 意味着 D1–D6 全过且旧根从未被改动；此时「回去用旧版」不需要回滚，按 §8 直接回退旧版即可。

### 7.2 操作

1. 在首启向导或「设置 → 数据与迁移」点 **「回滚」** → 确认提示「确认回滚？v6 目录会被改名保留，旧数据不受影响」→ 确认。
2. 底层 `v6_rollback`：若内核正在运行先停内核（≤ 8 秒），写 `state.phase = rolled_back`，然后把 `v6\` 改名为旧根下的 `v6.rolledback-<unix毫秒>[-n]`（同级改名，旧根其它字节不动），返回 `{rolledBackTo, phase:'rolled_back'}`。
3. 向导显示「已回滚：…」，阶段变为「已回滚」；之后可随时点「开始迁移」重新迁移（§9）。

### 7.3 风险提示

- 回滚**不会删除**任何东西：`v6.rolledback-*` 是可再次检查的现场，确认不再需要后由用户自行决定是否清理（默认保留）。
- 回滚只改 `v6\` 的名字，不改旧根；若回滚后 `v6\.rolledback-*` 占用空间过大，请先确认已回退旧版并备份，再手工清理。
- 回滚过程中不要强行结束进程；若中断在改名前后，重新打开应用看阶段即可（改名是原子操作，不会出现半个 `v6\`）。

---

## 8. 回退旧版 0.5.0

1. 卸载 0.6.0，**保留应用数据**（卸载程序不会删除 `%APPDATA%\com.my-chat`；不要手工勾选/删除 appdata）。
2. 安装 0.5.0 并启动：它只读写旧根，对 `v6\` 与 `v6.rolledback-*` 无感知。
3. 丢失的只是 0.6.0 期间新写的数据（都在 `v6\` 里，未删）；旧数据完整。
4. 若要再次升级到 0.6.0：若 `v6\` 仍在且 `state.phase = complete`，首启不会弹出向导，直接进入应用；若曾回滚（`v6` 已改名为 `v6.rolledback-*`），首启会重新弹出向导并重新迁移。

---

## 9. 第 7 步 · 再迁移（回滚之后 / 失败修复之后）

| 场景 | 操作 | 结果 |
|---|---|---|
| 回滚后重新迁移 | 向导阶段为「已回滚」→ 点「开始迁移」 | 全新 `v6\` 重新走 预检 → dump → collect → register_ls → convert → verify；旧根仍只读不变 |
| 迁移 `failed` 后修复再跑 | 点「重试」 | `v6_run` 断点续跑（逐实体幂等：已迁移且一致的实体计 skipped）→ `v6_verify` |
| `complete` 后想再次确认 | 点「回看」 | `v6_verify` 重跑独立复核并刷新 `report.json`，不改数据 |
| 旧源在迁移中被改动过（指纹漂移） | 先确认旧根已恢复到你期望的状态，再点「重试」；若提示指纹不一致，需要显式强制重跑（开发入口：`v6_run(true)`——先重跑 dump + collect 刷新 staging 与 `v6\files`，重基线输入指纹，再以 `--force` 调用 convert 走幂等续跑；界面向导不会自动强制） | 目标与旧根重新对齐；未强制时一律拒绝，`v6` 不动 |

**幂等期望**：再次迁移/重试不会产生重复会话、重复记录或重复文件；`report.json` 仍应 `status = complete`、D1–D6 全过、`unaccounted = 0`。

---

## 10. 常见失败与处置

| 现象 | 可能原因 | 处置 |
|---|---|---|
| 向导显示「预检未通过：磁盘余量不足」 | 旧根所在盘可用空间 < `(旧根文件 + sled_db) × 1.2 + 32 MiB` | 清理空间后点「重新检查」；预检前不会写任何 `v6` 数据 |
| 「旧 sled 数据库无法打开」 | 旧库损坏或正被 0.5.0 占用 | 关闭残留的 0.5.0 进程；仍失败则从备份恢复旧根后再试 |
| 迁移中阶段 `failed`，失败项指向某实体 | 该实体数据异常 / 磁盘写失败 | 看 `report.json` 的 `failures[].{entity,key,code,message}`；修复后「重试」；必要时「回滚」 |
| 点「重试」提示 fingerprint / 指纹 | 旧根在 dump/collect 之后被改动（开了 0.5.0、改了旧文件、localStorage 变化） | 让旧根恢复到未改动状态并重新走「开始迁移」；或由支持人员用强制重跑（见 §9） |
| `secrets.locked` 非空 | 旧密文不是当前 Windows 用户的 DPAPI 能解开的（换机/换用户） | 正常继续；在模型/搜索/设置页重新填写对应密钥即可；`locked` 不影响 `complete` |
| 「回滚」按钮灰掉 | 阶段为 `complete` 或 `rolled_back`，或 `v6` 不存在 | `complete`：无需回滚，按 §8 回退旧版；`rolled_back`：已回滚，直接重新迁移 |
| 报告里某项 D 判据 FAIL | 独立复核未通过 | 视为迁移失败：导出 `report.json` 与 `v6\migration\ledger\` 摘要报缺陷；先「回滚」回到旧版；不要手工修 `v6` 数据 |

**报缺陷时请附**：`report.json`（只含键/计数/哈希，无正文无秘密值）、`v6\migration\state.json`、失败截图/向导文字。**不要**附带 `v6\secrets\`、`staging\` 原文、旧根文件或任何密钥。

---

## 11. 附录 · 速查

- **数据根**：旧根 `%APPDATA%\com.my-chat\`（只读）｜新根 `%APPDATA%\com.my-chat\v6\`｜`DSH_HOME = v6\dsh-home`｜`VAULT = v6\secrets\vault.json`｜`FILES = v6\files`｜`MIG = v6\migration`。
- **关键文件**：`v6\migration\state.json`（阶段机，Rust 独占写）、`v6\migration\report.json`（最终报告）、`v6\migration\verify-node.json`（Node 独立复核原始输出）、`v6\migration\ledger\*.jsonl`、`v6\migration\staging\*`（中间产物；全目录明文命中须为 0）、`v6\logs\`（应用/内核日志）。
- **事件**：`migration://progress` `{phase, entity, done, total, percent?}`；`migration://done` `{status, runId, phase, reportPath, failures, secrets}`。
- **Tauri 命令**（仅开发者 / 测试可见；前端经 `src/host` façade 调用）：`v6_preflight`、`v6_dump_sled`、`v6_collect_files`、`v6_register_ls`、`v6_run(force?)`、`v6_verify`、`v6_rollback`。
- **节点 CLI 合同**（内核内部调用，一般无需手工执行）：`<kernel>\node\node.exe <kernel>\app\node_modules\@mychat\kernel-migrate\lib\cli.js --phase convert|verify --old-root <旧根> --new-root <v6> [--force]`；stdout 为纯 NDJSON（`progress` 行 + 末行 `result`），exit 0 ⇔ ok。
- **测试与演练**：`node --test tests/migration/`（合成 fixture）；`kernel-tests/run.mjs --require-assembled`（装配后内核冒烟）；合成旧根（kitchen-sink）完整演练记录见 `docs/migration-rehearsal.md` 与 `evidence/W10/migration/`，参考读数（同一台开发机、临时目录）：预检 101 ms；dump 378 ms → collect 261 ms → register_ls 145 ms → convert 5.17 s → verify 0.82 s → `complete`；回滚（converted 阶段）49 ms，回滚目录为旧根内 `v6.rolledback-*` 且旧根原始文件字节不变；`complete` 后再次迁移幂等（skipped 873/873）；10k 消息（200×50）整链 38.4 s、进程树峰值约 204 MB。真机耗时随数据量与磁盘而变，上列仅作量级参考。
- **契约文档**：[`docs/migration-contract.md`](./migration-contract.md)（数据根 C1、凭据 C5、域 C3、会话 C4、接口 C6、D1–D6、回滚语义、已知边界）。
