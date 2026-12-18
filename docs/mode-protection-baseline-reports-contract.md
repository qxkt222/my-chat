# 双模式 / 保护程序 / 基准测试 / 报告系统 契约（阶段 2 冻结）

> 日期：2026-12-18
> 对应计划书：`docs/PLAN-big-update-2026-12-18.md` §2.2 / §2.3 / §2.5 / §5-3
> 前置契约：`docs/plugin-runtime-contract.md`（阶段 1，已冻结；本文不改变其 manifest / 四类扩展点 / 插件报告字段语义）
> 状态：**已冻结**（跨模块命令名、参数名、文件格式、设置键以此为准；实现中必须改的先改本文再改代码）

---

## 0. 范围与名词

- **AppMode**：`"normal"`（正常模式）| `"plugin"`（插件模式）。整个应用同一时刻只有一种模式。
  - normal：除「创造/开发插件」「修改应用」外全权限；不能写 `<app_data>/plugins/**`、不能写应用源码 `src/**`。
  - plugin：可修改应用本身（仅前端源码 `src/**`）+ 创造插件（`<app_data>/plugins/**`）；`src-tauri` 核心与保护程序始终拒写。
- **保护程序**：`src-tauri/src/protection.rs` + `guard.rs` 的写白名单 / 启动哈希校验 / 只读保护态。
- **报告根目录**：`<app_data>/<report_dir>`，`report_dir` 设置默认 `reports`（相对 app_data，只允许相对子路径）。
- 术语沿用阶段 1 契约：App Plugin（`src/plugins/*`）、legacy 聊天插件（`src/plugin/*`，不动）。

硬边界（本阶段不做）：不改 `src/plugin/*`、`usePluginStore`、sled `plugins` 表；保护程序只约束应用自身 IPC 写入通道（`write_file` / `write_file_bytes` / `delete_item` / `create_dir` 及新增的改动暂存命令）；外部 MCP 进程、`llama_start`/`sd_start`/`mcp_*` 等可执行任意程序的能力不在本阶段威胁模型内（保留现状，后续阶段再收紧）。

---

## 1. 双模式

### 1.1 状态存储（单一真相）

- 文件：`<app_data>/app_mode.txt`，纯文本 `normal` 或 `plugin`（读取时 trim；缺失/非法 → `normal`）。
- 选纯文件的原因：Rust setup 在 `init_db` 之前（sled 未打开）就要能读模式；localStorage 对 Rust 不可见。

### 1.2 Rust 命令（`main.rs` 注册）

| 命令 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `get_app_mode` | 无 | `Result<String, String>` | 返回 `"normal"` 或 `"plugin"` |
| `set_app_mode` | `mode: String` | `Result<(), String>` | 校验 `normal\|plugin`；写 `app_mode.txt`；只读保护态下拒绝改为 `plugin` |

### 1.3 前端

- IPC wrapper（`src/lib/ipc/app.ts` 追加，经 `src/lib/tauri.ts` 再导出）：
  ```ts
  export type AppMode = "normal" | "plugin";
  export function getAppMode(): Promise<AppMode>;     // invoke("get_app_mode")，非法值归一为 "normal"
  export function setAppMode(mode: AppMode): Promise<void>; // invoke("set_app_mode", { mode })
  ```
- Store：`src/stores/useAppModeStore.ts`（zustand）
  ```ts
  interface AppModeState {
    mode: AppMode;        // 初始 "normal"
    loaded: boolean;      // load() 成功/失败后置 true
    load(): Promise<void>;
    setMode(mode: AppMode): Promise<void>; // 调 setAppMode；成功后更新 state；失败抛错并保持原值
  }
  ```
- 启动：`App.tsx` bootstrap 的 `Promise.all` 里加 `useAppModeStore.getState().load()`（失败不阻塞启动，保持 `normal`）。
- 切换 UI：`Topbar.tsx` 右侧加全局模式按钮/徽标（显示「正常模式」或「插件模式」）；点击调 `askConfirm` 二次确认（切入插件模式文案强调「模型将可修改应用与创建插件」；切回正常同样确认）；确认后 `setMode`；插件模式下徽标用醒目色。文案全部 i18n（放 `misc.ts`，中英齐）。
- 插件模式生效时界面显示提示（徽标即可）。

---

## 2. 保护程序（Rust，新模块 `src-tauri/src/protection.rs`）

### 2.1 路径定义

| 名称 | 路径 |
|---|---|
| app_data | `<app_data>`（复用 `guard::app_data_dir()`） |
| app_root | 开发形态：从 `current_exe()` 向上找含 `src-tauri/Cargo.toml` 的目录；找不到（已安装形态）→ `None` |
| plugins_dir | `<app_data>/plugins` |
| protection_dir | `<app_data>/protection` |
| manifest | `<app_data>/protection/protected.json` |
| status | `<app_data>/protection/status.json` |
| pending | `<app_data>/plugin-mode/pending/<change_id>.json` |
| changes | `<app_data>/plugin-mode/changes/<change_id>.json` |
| snapshots | `<app_data>/plugin-mode/snapshots/<change_id>/content`（原文件内容副本；原本不存在则无此文件，meta 记 `old_exists:false`） |

### 2.2 写白名单（三件套之①）

- 生效点：`write_file`、`write_file_bytes`、`delete_item`、`create_dir` 四个命令在 `guard_path()` 之后、执行之前调用 `protection::check_write_allowed(&resolved_path)?`。新增的改动暂存/接受/回滚命令也用它。
- 规则（按目标绝对路径判定，先 canonicalize 最近存在祖先）：
  0. **根保护**：目标不得是 `<app_data>` 根自身、`<app_data>/plugins` 根目录、`<app_root>/src` 根目录（防整树删除/覆盖；其下子路径按规则 3/4 判定；`write_file` 自动建父目录不受此限）。
  1. **只读保护态**（`status.json` 的 `readonly == true`）：仅允许 `<app_data>/reports/**`；其余一律 `Err("保护程序：当前处于只读保护状态，拒绝写入")`。
  2. 任何模式下以下路径经 IPC 写命令（`write_file` / `write_file_bytes` / `delete_item` / `create_dir`）一律拒写：`<app_data>/protection/**`、`<app_data>/app_mode.txt`（只能经 `set_app_mode` 改）、`<app_data>/plugin-mode/**`（只能经 §3 的受控命令管理）。
  3. `normal`：`<app_data>/**` 允许（但 `<app_data>/plugins/**` 拒写）；`<app_root>/src/**` 拒写。
  4. `plugin`：`<app_data>/**` 允许（含 `plugins/`），但规则 0/1/2 命中项拒；`app_root` 存在时 `<app_root>/src/**` 允许；**`<app_root>/src-tauri/src/**` 始终拒写**（`src-tauri` 核心与保护模块）。
  5. 其余一律拒（`guard_path` 已先限死 app_data 内；本节只放宽 plugin 模式下的 `app_root/src/**`——该分支需在 `guard_path` 之外单独校验，不经 `guard_path`，但必须同样做词法规范化 + 祖先 canonicalize）。
- 拒写错误文案统一以 `保护程序：` 开头，并 `log_chat_error`。

### 2.3 受保护文件 + 启动哈希校验（三件套之②）

- 受保护文件固定清单（相对 `app_root`）：`src-tauri/src/guard.rs`、`src-tauri/src/protection.rs`。
- manifest `protected.json`：
  ```json
  { "version": 1, "algorithm": "sha256", "files": [
    { "path": "src-tauri/src/guard.rs", "sha256": "<hex 小写>" },
    { "path": "src-tauri/src/protection.rs", "sha256": "<hex 小写>" }
  ] }
  ```
- seed：启动校验时若 manifest 不存在且 `app_root` 存在 → 计算两文件 SHA-256 写 manifest（**不改**磁盘上源文件的只读属性，避免妨碍开发构建；只读语义由写白名单 + 只读保护态承载）。**任何受保护文件在 seed 时缺失 → 不写 manifest（不毒化清单）**，记 violation + 只读保护态（下次启动可自愈重试 seed）。
- 校验必须**恰好覆盖**固定清单两项：manifest 少了条目、多了未知条目、解析失败或算法不是 `sha256` → violation（`reason:"manifest_invalid"` 或 `"missing"`），进入只读保护态。
- 校验时机：`main.rs` setup 中、建目录之后、`run_pending_restore` 之前（必须在 `db::init_db()` 之前，且**不得**触碰 `db::db()`）。新增独立 `[perf]` 分段 `protection_ms`。
- 校验逻辑：逐个 entry 读文件算 SHA-256 比对；缺失记 `reason:"missing"`，不一致记 `reason:"modified"`。结果写 `status.json`：
  ```json
  { "checked_at": 1767..., "ok": true, "readonly": false, "violations": [
    { "path": "src-tauri/src/guard.rs", "reason": "modified", "expected": "...", "actual": "..." }
  ] }
  ```
  `readonly = !ok`。`app_root` 不存在 → `ok:true, readonly:false, violations:[]`。
- 校验失败不退出：继续启动但进入只读保护态；`log_chat_error("[protection] startup violation ...")`（即使正常也记一行 `[protection] startup check ok`）。
- 哈希实现：SHA-256 → hex 小写。优先 `sha2 = "0.10.9"` + `hex = "0.4.3"`（已在 Cargo.lock 与本地 registry 缓存；若离线解析失败，改为 `protection.rs` 内手写 SHA-256，用已知向量测试，不引新依赖）。

### 2.4 只读保护态（三件套之③）

- `status.json` 的 `readonly == true` 时：2.2 规则 1 生效；`set_app_mode("plugin")` 返回 `Err("保护程序：只读保护状态，请先修复受保护文件")`；`plugin_stage_write` / `plugin_accept_change` / `plugin_reject_change` / `plugin_rollback_change` 均返回 Err。
- `status.json` 损坏或解析失败 → 按只读保护态处理（fail-closed：`readonly=true, ok=false`），并 `log_chat_error`。
- 前端：bootstrap 后调 `protection_status()`；若 `readonly === true`，在 `loading` 变 false 后的首帧 effect 里（与基准 toast 同处，此时 `<ToastContainer />` 已挂载）`showToast("error", ...)` 提示违反项（文案含 violations 的 path/reason，i18n）。不阻塞启动。bootstrap 期间不要直接 `showToast`（监听者尚未挂载会丢）。

### 2.5 保护状态命令

| 命令 | 参数 | 返回 |
|---|---|---|
| `protection_status` | 无 | `Result<String, String>`：`status.json` 原文；文件不存在返回 `{"checked_at":0,"ok":true,"readonly":false,"violations":[]}` |

---

## 3. 插件模式配套：改动前快照 / diff 接受拒绝 / 一键回滚（§5-3）

### 3.1 Rust 命令（`main.rs` 注册；参数名即 invoke 键名）

| 命令 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `plugin_stage_write` | `path: String`, `content: String` | `Result<String, String>` | 仅 plugin 模式且非只读；`path` 必须命中 2.2 规则 4 的可写区（`<app_data>/plugins/**` 或 `<app_root>/src/**`，且不在 `src-tauri/src/**`）；生成 `change_id = "<epoch_ms>-<seq>"`；把原文件存入 `snapshots/<id>/content`（原本不存在则 `old_exists:false`）；写 `pending/<id>.json`：`{ id, time, path, old_exists, old_content, new_content }`；返回该 JSON 字符串 |
| `plugin_accept_change` | `id: String` | `Result<String, String>` | 读 `pending/<id>.json` → 写目标文件（建父目录 + `fs::write`）→ 记录移到 `changes/<id>.json`（加 `accepted_at` 与 `action: "write"`）→ 返回目标 path |
| `plugin_reject_change` | `id: String` | `Result<(), String>` | `old_exists` → 用 snapshot 内容恢复；否则若目标文件存在且为本次新建则删文件；删 pending 与 snapshot 目录 |
| `plugin_list_changes` | 无 | `Result<String, String>` | `changes/` 下全部记录按 `time` 降序组成 JSON 数组字符串（坏文件跳过） |
| `plugin_rollback_change` | `id: String` | `Result<(), String>` | 从 `changes/<id>.json` 取 `path` + snapshot：`old_exists` → 恢复旧内容；否则删目标文件（不存在则忽略）；记录加 `rolled_back_at` |

- **自动快照（直写路径）**：`write_file` / `write_file_bytes` / `delete_item` 在 plugin 模式下、目标命中 2.2 规则 4 可写区（`plugins/**` 或 `app_root/src/**`）时，执行前自动把原状态快照进 `snapshots/<id>/content` 并在 `changes/<id>.json` 写一条 `{ id, time, path, old_exists, old_content: null, new_content: null, action: "direct" }`（`old_content` 不重复存，回滚时读 snapshot）。这样没有走暂存流程的写入也能一键回滚。**快照失败必须 fail-closed**（阻断写入/删除并返回 Err，不得跳过快照继续执行）；目标不存在时不写无意义记录。
- `change_id` 单调：`<epoch_ms>` 后接 3 位序号（同毫秒递增），避免冲突。

### 3.2 前端

- IPC wrappers：`src/lib/ipc/plugin-mode.ts`（新）
  ```ts
  export function pluginStageWrite(path: string, content: string): Promise<string>; // 返回 JSON 串
  export function pluginAcceptChange(id: string): Promise<string>;
  export function pluginRejectChange(id: string): Promise<void>;
  export function pluginListChanges(): Promise<string>;
  export function pluginRollbackChange(id: string): Promise<void>;
  ```
  `protectionStatus(): Promise<string>` 放 `src/lib/ipc/app.ts`。经 `src/lib/tauri.ts` 再导出。
- `src/lib/plugin-mode.ts`（新，纯逻辑 + 门面）：
  - `computeLineDiff(oldText: string, newText: string): DiffLine[]`（`DiffLine = { kind: "same" | "add" | "del"; text: string }`，简单 LCS/逐行对比，纯函数可测）。
  - `formatDiff(diff: DiffLine[]): string`（`+`/`-`/` ` 前缀）。
  - `proposePluginWrite(path: string, content: string): Promise<"accepted" | "rejected">`：`plugin_stage_write` → `computeLineDiff` → `askConfirm(含 diff 的文案)` → 接受：`plugin_accept_change` + 写 `plugin-mode-changes` 报告（`decision:"accepted"`）；拒绝：`plugin_reject_change` + 报告（`decision:"rejected"`）。失败 `showToast("error")` 并抛错/返回 `"rejected"`。
  - `rollbackPluginChange(id: string, path?: string): Promise<void>`：调 Rust + 写 `plugin-mode-changes` 报告（`action:"rollback"`，带 `path`）；失败向上抛错由调用方 toast。设置页「报告」页的回滚必须走本门面（不得直调 IPC 跳过报告）。
- 报告写入：`writePluginModeChange(entry)`（见 §4.2）；record 至少 `{ time, category:"plugin-mode-changes", id, path, action: "write"|"rollback", decision?: "accepted"|"rejected", message }`。
- 现阶段只有内置插件、没有用户插件写入 UI：`proposePluginWrite` 作为唯一受认可的应用/插件改动门面导出，不改造现有 `writeFile`；改动记录在 设置→报告 页可视 + 可一键回滚（见 §5）。

---

## 4. 报告系统（完整版）

### 4.1 配置与设置键

- `src/lib/reports.ts` 扩展（保持阶段 1 导出兼容：`ReportCategory`、`REPORT_KEEP_DEFAULT`、`writeReport`、`ReportDeps`）：
  ```ts
  export interface ReportsConfig {
    dir: string; // 相对 app_data，默认 "reports"；只允许相对子路径（无盘符、无前导 / 或 \、无 ".." 段、不得为 "."、首段不得是保留名 protection / plugins / plugin-mode）
    keep: Record<ReportCategory, number>; // 1..200
  }
  export function getReportsConfig(): ReportsConfig;           // 同步读模块级缓存（未加载=默认）
  export function loadReportsConfig(): Promise<ReportsConfig>; // dbGetSetting 五个键 → 校验 → 更新缓存；失败回退默认不抛
  export function saveReportsConfig(next: ReportsConfig): Promise<void>; // 校验 + dbSaveSetting 五键 + 更新缓存
  export async function resolveReportsDir(): Promise<string>;  // getAppDir() + "/" + dir（去重斜杠）
  ```
- 设置键（sled settings，经 `dbGetSetting` / `dbSaveSetting`，字面量出现以便 audit 配对）：
  | key | 默认 | 说明 |
  |---|---|---|
  | `report_dir` | `"reports"` | 相对 app_data 的子目录 |
  | `report_keep_plugin-hot-start` | `20` | |
  | `report_keep_plugin-load-error` | `20` | |
  | `report_keep_baseline` | `1` | §2.3「每运行一次自动覆盖上一次」：默认只留 1 份 |
  | `report_keep_plugin-mode-changes` | `20` | |
- 非法值回退默认：`dir` 不合法 → `"reports"`；keep 非整数或越界 → 该类默认值。
- 写入函数（均按配置 `dir` 与 `keep`，写后按文件名字符串升序删超出最旧；失败静默只 `logDiag`）：
  - `writeReport(category, pluginId, payload, overrides?)` — 阶段 1 签名不变（`plugin-hot-start` / `plugin-load-error`）。
  - `writeBaselineReport(report: BaselineReport): Promise<string | null>` — 文件 `<epoch_ms>-baseline.json`；返回写入的绝对路径（失败返回 null）。内容即 `report` 加 `time`、`category:"baseline"`、`id:"baseline"`。
  - `writePluginModeChange(entry: PluginModeChangeEntry): Promise<void>` — 文件 `<epoch_ms>-<changeId>.json`；`id` 字段 = changeId。
- 根目录限制：仍走现有 fs IPC（`guard_path` 只允许 app_data 内），所以 `report_dir` 只能相对 app_data；不得改为外部绝对路径。

### 4.2 设置 → 「报告」页

- `settings-index.ts`：静态 tab 追加 `{ id: "reports", labelKey: "settings.page.reports" }`（放 `app-plugins` 后）；`SETTINGS_SEARCH_ITEMS` 追加搜索项（如「报告地址」「报告目录」「最多报告文件数」「基准测试」等中英 keywords；id 与 DOM id 一致）。
- `SettingsPanel.tsx`：`current === "reports"` 渲染 `<ReportsPage />`。
- 新组件 `src/components/settings/settings-pages/ReportsPage.tsx`：
  1. 「报告地址」：输入 `report_dir`（相对路径）+ 保存按钮；下方显示真实绝对路径预览（`getAppDir() + "/" + dir`）；非法值内联报错不保存。
  2. 4 类子报告（插件热启动 / 基准测试 / 插件加载错误 / 插件模式改动记录）各一个「最多报告文件数」number 输入（1..200）+ 保存。
  3. 「插件模式改动记录」区块：调 `pluginListChanges()` 列出记录（time、path、action），每条带「回滚」按钮（`askConfirm` → `rollbackPluginChange(id)`），已回滚的标灰。
  4. 保存后调 `saveReportsConfig`，成功 `showToast("success", ...)`。
- i18n：新 key 放 `src/lib/i18n/settings.ts`（`settings.page.reports`、`settings.reports.*`）；模式/基准提示放 `misc.ts`；中英齐。
- 现有测试：`SettingsPanel.plugin.test.tsx` 的静态 7 页断言同步改 8 页（是规格变化，不是放宽）；补 `ReportsPage` 测试。

---

## 5. 基准测试

### 5.1 固定检查（代码内置，只读，不可由外部文件改）

`src/lib/baseline.ts` 固定 4 项（id 稳定）：

| id | 名称 | 判定 |
|---|---|---|
| `app_started` | 能启动 | `getAppDir()` 成功 且 `dbGetStatus()` 返回可解析 JSON |
| `shell_render` | 主界面能渲染 | `document.querySelector('[data-testid="app-shell"]')` 存在（`AppShell` 根节点加 `data-testid="app-shell"`） |
| `routes_reachable` | 关键路由可达 | `ROUTES` 中每个已注册面板：`isPanelId(id)` 为真，且（启用时）`isPanelAvailable(id)` 为真；再对每个启用面板 `findPanelOwner(id)?.loadPanel?.()` 能 resolve（超时 5s 记失败）。detail 写 `ok/total` 与前几个失败 id |
| `db_readable` | 核心 DB 可读 | `dbGetSetting("__baseline_probe__")` resolve（返回字符串即可） |

### 5.2 模型补充：`<app_data>/baseline/extra.json`

```json
{ "version": 1, "checks": [
  { "id": "c1", "title": "聊天面板可用", "type": "panel_available", "params": { "panel": "chat" } }
] }
```
支持的 `type`（`params` 字段）：
- `route_present` `{ panel }` → `isPanelId(panel)`
- `panel_available` `{ panel }` → `isPanelAvailable(panel)`
- `panel_load` `{ panel }` → `findPanelOwner(panel)?.loadPanel?.()` resolve
- `setting_present` `{ key }` → `dbGetSetting(key) !== ""`
- `file_exists` `{ path }`（相对 app_data）→ `readFile` 成功
- `file_contains` `{ path, text }` → `readFile(path)` 包含 `text`

- 文件不存在：`extra = { present: false, ok: true, checks: [] }`。
- JSON 解析失败 / `checks` 非数组：`extra = { present: true, ok: false, error: "...", checks: [] }`。
- 单条无效（未知 type / 缺 params）：该条 `{ id, title, ok: false, detail: "invalid check: ..." }`。
- `extra.json` 放在 app_data 内（可由 `write_file` 写入），不参与报告轮转。

### 5.3 运行与报告

- `src/lib/baseline.ts`：
  ```ts
  export interface BaselineCheckResult { id: string; title: string; ok: boolean; detail: string }
  export interface BaselineReport {
    ok: boolean; mode: AppMode;
    fixed: { ok: boolean; checks: BaselineCheckResult[] };
    extra: { present: boolean; ok: boolean; error?: string; checks: BaselineCheckResult[] };
  }
  export async function runBaseline(deps?: Partial<BaselineDeps>): Promise<BaselineReport>;
  ```
  `ok = fixed.ok && extra.ok`。
- 启动触发：`App.tsx` 在 `loading` 变 false 后的首帧 rAF effect（与 `flushPerf` 同处，模块级 `baselineRan` 标志防 StrictMode 双跑）里 `void runBaseline().then(async (r) => { const path = await writeBaselineReport(r); showToast(r.ok ? "success" : "error", tStatic(r.ok ? "baseline.toast.ok" : "baseline.toast.fail", { path: path ?? "-" })); })`，整体 catch 吞掉只 `logDiag`。
- 报告文件：`<app_data>/<report_dir>/baseline/<epoch_ms>-baseline.json`；内容：
  ```json
  { "time": 1767..., "category": "baseline", "id": "baseline", "ok": true, "mode": "normal",
    "fixed": { "ok": true, "checks": [ { "id": "app_started", "title": "...", "ok": true, "detail": "..." } ] },
    "extra": { "present": false, "ok": true, "checks": [] } }
  ```
- 保留份数 `report_keep_baseline` 默认 1（每次启动覆盖上一次）；toast 文案带报告绝对路径（「基准测试通过/失败，报告：<path>」）。
- 启动顺序：`App.tsx` bootstrap 的 `Promise.all` 里加 `loadReportsConfig()`（失败静默用默认）。`App.tsx` 新增的 `measurePerf` 名称（`app_mode` / `report_config` / `protection`）纳入 `PERF_STORES`（`src/lib/perf.ts`），保持启动性能报告完整。

---

## 6. 文件 / 所有权（实现波次）

| 区域 | 文件 |
|---|---|
| Rust 保护程序（W2-A） | `src-tauri/src/protection.rs`(新)、`src-tauri/src/main.rs`、`src-tauri/src/guard.rs`(如需)、`src-tauri/src/commands/card_io.rs`、`src-tauri/src/guard_tests.rs` 或 `protection` 测试、`Cargo.toml`/`Cargo.lock`（sha2/hex） |
| 报告设置（W2-B） | `src/lib/reports.ts`、`src/lib/reports.test.ts`、`src/components/settings/settings-pages/ReportsPage.tsx`(新)+test、`settings-index.ts`、`SettingsPanel.tsx`、`SettingsPanel.plugin.test.tsx`、`src/lib/i18n/settings.ts` |
| 模式 + 基准（W2-C） | `src/lib/ipc/app.ts`+test、`src/lib/ipc/plugin-mode.ts`(新)、`src/lib/tauri.ts`、`src/stores/useAppModeStore.ts`(新)+test、`src/lib/baseline.ts`(新)+test、`src/lib/plugin-mode.ts`(新)+test、`src/App.tsx`、`src/components/layout/AppShell.tsx`、`src/components/layout/Topbar.tsx`、`src/lib/i18n/misc.ts` |

- 同一波内的文件所有权互不重叠；跨波依赖按上表顺序（W2-A ∥ W2-B → W2-C）。
- 测试纪律：不放宽既有断言；新行为必须有测试；每次写型后独立只读复核 + 主代理亲跑全门禁（contract/typecheck/lint/format/rustfmt/test/coverage/rust-test/rust-clippy + `node scripts/ui-contract.mjs`）。
