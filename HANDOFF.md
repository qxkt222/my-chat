# my-chat 交接文档（2026-12-05）

> 上一版是 2026-11-29（团队功能首轮）。本文写当前状态与 2026-12-05 这一轮补全，
> 更早的历史在 `PROGRESS.md`。

## 0. 一分钟上手

```bash
cd D:/1233344/二/my-chat
for g in contract typecheck lint format test rustfmt rust-test rust-clippy; do
  node scripts/gate.mjs $g || break
done
node scripts/audit.mjs             # 单独跑契约审计，<2s
node node_modules/@tauri-apps/cli/tauri.js dev   # 开发模式
```

**别用系统 npm shim**，本项目全程 `node node_modules/...`。

`node scripts/gate.mjs all` 已修正为完整八项（`contract → typecheck → lint → format → test →
rustfmt → rust-test → rust-clippy`），之后追加 `coverage` 与 `build`。

## 1. 当前状态

- 八项门禁全绿 + 审计通过：**前端 727 passed / 5 skipped，Rust 428 passed**
- 工作区有大量**未提交**改动（团队功能两轮 + 此前累积），没有提交，也没有建分支
- 团队功能已真机跑通：VM 1024×768 界面验收 + 宿主机派活 + MCP 工具端到端
- release 可构建：`tauri build` 出 NSIS 335MB / MSI 351MB（含 llama/sdcpp 资源）

## 2. 门禁

`scripts/gate.mjs` 八个子命令，缺一不可：

```
contract typecheck lint format test rustfmt rust-test rust-clippy
```

- `contract` = `scripts/audit.mjs`，查编译器抓不到的断裂：`invoke` 命令名、命令参数键名、
  i18n key 配对、设置键配对、模块测试覆盖、**团队事件名与 DTO 字段名**
- `test` 是 vitest，`rust-test` 是 cargo test

数字变化要能解释，否则视为回归。

## 3. 团队功能

工作模式顶栏第四个 tab「团队」。一个经理 + 若干子智能体。

### 用户看到的行为

1. 建团队 → 给经理选模型
2. 添加子智能体：名字、能力描述、人设、模型、**技能**、MCP 工具白名单、**可联系的子体**、预算
3. 子体列表每行可**启用/禁用**；禁用后灰显，经理派活看不到
4. 跟经理说话；经理自己决定派给谁
5. 子体过程默认看不见，卡片可展开看任务、**工具级执行过程**、产出
6. 经理觉得某个一次性子体值得长期保留，会提转正建议，用户点同意才留下

### 架构

```
用户 ←→ 经理（只解析 + 派活，不干活）
          │  commands/team/manager.rs 的 agent loop
          ├─ delegate ──→ 子体（独立上下文 + MCP 白名单 + 技能 + 独立预算）
          │                 └─ ask_worker ──→ 另一个子体（can_talk_to 授权，深度 ≤ 2）
          ├─ propose_persist ──→ 前端弹审批
          └─ 无工具调用 = 讲完了
```

**编排全在 Rust**。前端只发指令、收事件、渲染。页面刷新不影响运行。

### 后端文件

| 文件 | 职责 |
|---|---|
| `src-tauri/src/db/teams.rs` | `TeamConfig` / `WorkerSpec`（含 `enabled`）+ sled CRUD |
| `commands/team/events.rs` | `team-stream` 事件出口、`resolve_model`、`load_available_tools` |
| `commands/team/llm.rs` | 非流式 chat completions + tool_calls 解析 |
| `commands/team/budget.rs` | 预算记账、循环检测、终止原因 |
| `commands/team/runner.rs` | agent loop 状态机（tick / plan / observe / charge / finish_round） |
| `commands/team/protocol.rs` | 经理工具 schema、子体 MCP 映射、`WorkerResult` 渲染 |
| `commands/team/worker.rs` | 子体执行器、技能注入、`ask_worker`、工具日志与落盘 |
| `commands/team/manager.rs` | 经理循环、派活过滤、转正命令 |
| `commands/team/config.rs` | 团队配置 CRUD 命令 |

### 前端文件

`workspaces/TeamWorkspace.tsx`、`components/team/{WorkerEditor,WorkerRunCard}.tsx`、
`stores/useTeamStore.ts`、`types/team.ts`、`lib/ipc/team.ts`、`lib/i18n/team.ts`

### 约定（改之前先看这里）

- **命名**：经理 = manager，子智能体 = worker，一次派活 = run
- **事件**：`team-stream`，带 `request_id` 与 `kind`；前端只接受当前轮的 id
  - `manager_message` / `worker_start` / `worker_tool` / `worker_done` / `persist_proposal` / `done` / `error`
  - `worker_start` / `worker_done` / `worker_tool` 都带 `run_id`
- **子体隔离**：子体看不到用户与经理的对话，只拿 `task`；system prompt 要求最终消息按
  【结论】/【关键发现】/【产出物】三段写、≤1500 字符，本地再兜底成 3000 字符内的头尾保留截断
- **失败显式**：`WorkerStatus = success | partial{missing} | failed{error,retryable}`，
  不让经理从自然语言猜成败
- **三层刹车**：每个子体独立 token / 步数 / 墙钟上限；**步数到顶与预算耗尽一样，先关工具收尾一轮再停**
- **工具日志**：每次工具调用发 `worker_tool`（start/end），日志用**可读工具名**落盘到
  `%APPDATA%\com.my-chat\teams\logs\{run_id}.jsonl`

## 4. 本轮补全（2026-12-05）

### 后端

- `WorkerSpec.enabled`（serde 默认 true）；`manager_tools` 与派活执行都只认启用的子体
- 步数到顶改为 `request_wrap(MaxSteps)`：先跑一轮关工具的收尾，再 `Stop(MaxSteps)`
- **skills 生效**：按 `WorkerSpec.skills` 读技能，`system_prompt` 拼进子体提示词，
  `tools_json` 并入工具白名单；`effective_tools` 只在 worker.rs 实现一份
- **can_talk_to 生效**：内部工具 `ask_worker`，只在授权非空时出现；
  越权 / 深度 > 2 / 访问已访问节点 / 目标被禁用 一律拒绝；只回 `summary`
- **工具级日志**：`worker_tool` 事件 + JSONL 落盘；`tool` 字段是可读名
  （裸名，跨 server 同名时 `server_id/tool`），模型侧仍用 sanitize 后的暴露名
- `events.rs` 抽出事件出口与模型/工具解析，manager 与 worker 共用

### 前端

- 左栏可折叠成 `w-10` 窄条；子体行内启用 checkbox；删除团队/子体二次确认
- WorkerEditor：技能多选、可联系子体多选、工具搜索框、禁用 server 也列出
- 消息区：manager 消息走 `MessageRenderer`（markdown + 代码块复制）、HH:MM 时间戳、整条复制
- WorkerRunCard：「执行过程」区块，工具名 + 耗时，可展开看参数/结果
- 窗口启动时按显示器 `work_area` 自适应（1200×800 放不下就缩到 90%），修复 1024×768 裁切

### 真机验证（2026-12-05）

**VM（Win11-Test，1024×768，release 安装包）**：
- 启动、团队 tab、左栏折叠、行内禁用、删除确认、编辑器技能/子体/搜索、禁用 server 可见、时间戳、重启后配置保留 —— 全过
- 窗口裁切问题在打包版上复现，已修（代码层，待下一轮包复验）

**宿主机（release exe，真实配置）**：
- markdown、复制按钮、经理回复、派活、子体完成卡片 —— 全过
- 工具级日志用自写 echo MCP server 端到端验证：卡片「执行过程」+ 耗时、jsonl 落盘字段完整

**未验证**：
- VM 上的 API 调用（DPAPI 跨机，见已知问题 1）
- 转正审批（`propose_persist`）真实触发
- 非 Windows 平台

## 5. 已知问题（接手后优先看）

1. **API key 用 DPAPI 加密，跨机器/账户解不开**
   `db/encryption.rs` 用 `CryptProtectData`（用户/机器作用域）。把配置目录复制到另一台机器后，
   key 解不开，模型调用 401。换机器必须重新输入 key。
   （可在 VM 里手动重输绕开；要不要加明文导入另议）

2. **`%APPDATA%\com.my-chat\chat_errors.log` 有 `DB_CORRUPT teams:key=team:broken`**
   sled 里有条坏团队记录，被跳过并留痕，不影响功能。要清就删掉这个 key。

3. **启动日志：某个服务商的 API key 密文不是合法 base64**
   既有问题，指向一个已损坏的 key 密文。DeepSeek 能正常用，不影响。

4. **MCP 设置没有启用/禁用切换**
   `McpManager` 只有删除 / 载入工具。要把 server 置为禁用，只能靠导入 `enabled:false`。

5. **首次调用某 MCP 工具会弹人工授权**
   默认策略是 ask。无人值守跑团队时会卡在授权弹窗。

6. **预算三元组不校验**
   `team_save` 传 `max_steps=0` 会让子体一进来就停；前端 `min=1` 只挡住 UI。

7. **`ask_worker` 目标模型回退**
   目标子体未配模型时，回退用**调用方**的模型，而不是经理模型。要严格跟随经理需给
   `WorkerRun` 再加一个经理模型字段。

## 6. 踩过的坑（别再踩）

1. **Tauri 命令宏的 `__cmd__*` 是私有项**，`pub use` 函数本体不够，
   必须把 `__cmd__xxx` 和 `__tauri_command_name_xxx` 一起导出，否则 `generate_handler!` 找不到。

2. **`VecDeque` 的 `as_slices().0`** 在 `pop_front` 之后只覆盖第一片，
   取尾部窗口会越界。用迭代器 `skip(len - n)`。

3. **Rust 生命周期 `'_`** 会被"按引号切分"的解析器当成单引号起点，
   切分 Rust 签名时要传 `'"'` 而不是 `"'"`。

4. **工具调用收尾的时序**：警告/收尾指令必须排在 tool 结果之后，
   绝不能插在 assistant 的 `tool_calls` 和 `tool` 消息之间（OpenAI 会报 400）。

5. **循环检测触发的收尾轮**：`observe()` 在轮中触发时不能立刻把 `wrap_done` 置位，
   否则那条收尾指令永远发不出去。

6. **Tauri WebView2 禁用 `window.confirm`**：删除确认用 `components/ui/ConfirmDialog` 的
   `askConfirm`，不要用原生 `confirm`。

7. **工具暴露名是 sanitize 后的 `<server_id>_<tool>`**：日志/UI 要另存可读名，
   但不要改模型侧的调用名映射。

## 7. 文件索引

| 内容 | 位置 |
|---|---|
| 项目约定 | `CLAUDE.md` |
| 历史进展 | `PROGRESS.md` |
| 团队后端 | `src-tauri/src/commands/team/` |
| 团队数据 | `src-tauri/src/db/teams.rs` |
| 团队前端 | `src/workspaces/TeamWorkspace.tsx` + `src/components/team/` |
| 契约审计 | `scripts/audit.mjs` |
| 本轮验收截图 | `D:\AgentSandbox\screens\`（VM）、`screens_host\`（宿主机）、`screens_e2e\`（端到端） |
| 真机截图（旧） | `D:\accept_shots*\`（仓库外，可删） |
