# 性能/安装类扩展 + 性能优化 契约（阶段 5 + §4，冻结）

> 日期：2026-12-18
> 对应计划书：`docs/PLAN-big-update-2026-12-18.md` §5-1（性能诊断面板、可选组件安装、自动更新 + 增量更新、gate 包体预算门禁）与 §4（性能/体量优化阶段 1–3）
> 现状侦察：`D:/AgentSandbox/my-chat-big-update/recon-R5-A.txt`；基线：`docs/perf-baseline-2026-12-18.md`
> 状态：**已冻结**（Rust 命令名/参数、前端模块路径、设置键、事件名、gate 名以此为准；实现中必须改的先改本文再改代码）

---

## 0. 范围与落点决策

- **性能诊断**落为**设置 → 性能诊断**静态页签（id `performance`），不新增内置面板：成本对比见 recon-R5-A §3（新页签只改 3 处测试计数；新面板要改 6 处 ui-contract/契约/文档）。页内四块：启动分阶段耗时、包体构成、可选组件、自动更新。
- **可选组件**（llama / sdcpp / whisper / OCR 数据）安装到 `<app_data>/components/<id>/`；运行时解析顺序追加该目录；OCR 数据默认放 `<app_data>/components/tessdata/` 并按需下载。
- **自动更新**为自研最小闭环（不引入 tauri-plugin-updater）：
  - 整包更新：`check_update(manifest_url)` → `download_update(url, dest, sha256)`（进度事件）→ `launch_installer(path)`；
  - 增量更新：manifest 带 `files[]`（相对路径 + sha256 + url），只下载 `<app_data>/components/` 下哈希变化的文件（数据/组件级增量）。
- **包体预算门禁**：`scripts/gate.mjs` 新增 `assert-bundle-budget`（并纳入 `all`），预算见 §5。
- **§4 阶段 1 包体**：`webviewInstallMode` 改 `downloadBootstrapper`；resources 裁剪（保留服务端所需，移除 CLI/bench 等；删除的文件移到仓库外 `D:/AgentSandbox/my-chat-big-update/pruned-resources/` 备份，不硬删）；tessdata 移出仓库/安装包 → 运行时按需下载。
- **§4 阶段 2 启动**：新增 Rust 批量读设置命令 `get_settings_batch`；`useSettingsStore.load` 合批为 1 次批量 IPC + 1 次模型列表 IPC；`useCharacterStore.load` 并发读文件/设置；`App.tsx` 首屏只 await 必须 store，其余 `requestIdleCallback` 再 load；`index.html` 内联 loading 骨架；`启动.bat` 优先启动 release exe。
- **§4 阶段 3 构建**：`[profile.dev] debug = 0`；release `lto = "thin"` + `codegen-units = 16`（评估：改后测 release 增量重编耗时）；杀软排除/ sccache 属机器级操作，写入最终交付说明由用户执行，不在仓库改动。

---

## 1. Rust 新命令（`src-tauri/src/commands/ops.rs`，新；`commands/mod.rs` 导出；`main.rs` 注册；模块内 `#[cfg(test)]`）

全部返回 `Result<String, String>`（JSON 字符串），除非注明；纯函数（解析/校验/路径/哈希）拆开单测，不联网、不真下载测试。

| 命令 | 参数（前端 camelCase） | 行为 |
|---|---|---|
| `get_app_version` | 无 | 返回 `env!("CARGO_PKG_VERSION")`（String，非 Result） |
| `read_log_tail` | `file: String, max_bytes: Option<u32>` | 仅允许 `file == "chat_errors.log"`；在 `<app_data>` 下读文件尾部（默认 262144，clamp 4096..=2_097_152 字节），从第一个换行后开始、lossy UTF-8 返回。文件不存在返回 `""` |
| `bundle_breakdown` | 无 | 返回 JSON：`{ "exePath": "...", "exeBytes": u64, "resources": { "totalBytes": u64, "items": [{ "name": "llama", "bytes": u64 }, ...] }, "appData": { "totalBytes": u64, "items": [{ "name": "sled_db", "bytes": u64 }, ...] } }`。exe = `current_exe()`；resources 目录 = `resource_dir()`（不存在则空）；appData = `<app_data>` 一级子项（文件/目录各自求和，递归深度上限 8、单目录项数上限 5000 防爆） |
| `check_update` | `manifest_url: String` | URL 必须 http/https；GET（新客户端：**跟随重定向最多 5 跳**、connect 10s / timeout 20s、UA `my-chat-updater/1.0`、响应体上限 256KB）；JSON 校验（`version` 必填非空、`url` http/https、`sha256` 64 位 hex、可选 `notes`、`files` 数组每项 `{path, sha256, url}`）。返回 `{ "currentVersion", "latestVersion", "hasUpdate": bool, "notes", "url", "sha256", "files": [...] }`；版本比较：按 `.` 拆数字段逐段比较（非数字段按 0；`0.10.0 > 0.9.0`） |
| `download_update` | `url: String, dest: String, expected_sha256: String` | `dest` 仅文件名 `^[A-Za-z0-9._-]{1,80}$`；写入 `<app_data>/updates/<dest>.part` → 校验 sha256（大小写不敏感）→ rename `<dest>`；url 必须 http/https；流式下载（每块 emit `update-download-progress` `{ percent, bytes, total }`，total 未知为 0）；大小上限 512MB；返回最终绝对路径字符串。任何失败删除 `.part` 并 Err |
| `launch_installer` | `path: String` | 校验 path 位于 `<app_data>/updates/` 内且扩展名 `.exe` 或 `.msi`（复核修订：`.exe` 用 `std::process::Command::new(path).spawn()`；`.msi` 用 `msiexec.exe /i <path>` 启动；非 Windows 返回 Err("仅支持 Windows")）；返回 `"ok"` |
| `apply_incremental_update` | `manifest_url: String` | 取 manifest（同上 limit），必须含非空 `files` 数组；对每项：路径安全（相对、无 `..`、无绝对/盘符、仅 `[A-Za-z0-9._/-]`）→ 本地 `<app_data>/components/<path>` 求 sha256（不存在视为需下载）→ 需下载的拉取（跟随重定向客户端）到 `.part` → 校验 sha256 → 写回目标（自动建父目录）；每项 emit `update-incremental-progress` `{ done, total, current }`；返回 `{ "updated": [..], "skipped": [..], "bytes": u64 }` |
| `components_status` | 无 | 返回 JSON 数组：`[{ "id": "llama"|"sdcpp"|"whisper"|"ocr-data", "installed": bool, "path": string|null, "bytes": u64, "bundled": bool }]`。llama：`<app_data>/components/llama/llama-server.exe` 或 resource_dir `resources/llama/llama-server.exe`；sdcpp 同理 `sd-server.exe`；whisper：`components/whisper/whisper-cli.exe` 或 resource_dir/resources/whisper/whisper-cli.exe；ocr-data：`<app_data>/components/tessdata/chi_sim.traineddata.gz`（大小 >0） |
| `install_component` | `id: String, url: String, sha256: String` | `id` ∈ 上四者；`url` http/https（`id=="ocr-data"` 且 url 为空时用内置默认 URL `DEFAULT_OCR_DATA_URL`）；`sha256` 非空时必须 64 位 hex 并在下载后校验；下载到 `<app_data>/components/<id>/download.part`（emit `component-install-progress` `{ id, percent, bytes, total }`），完成后：若目标文件是 `.zip`（url 路径以 `.zip` 结尾或文件头 PK）→ 解压到 `<app_data>/components/<id>/`（zip-slip 防护：拒绝绝对路径、`..`、反斜杠；条目 ≤500、单文件 ≤256MB、总解压 ≤512MB；复用/参考 `commands/docs.rs` 的 zip 用法），否则直接放到 `<app_data>/components/<id>/<filename>`；`id=="ocr-data"` 固定目标 `components/tessdata/chi_sim.traineddata.gz`；删临时文件；返回 `components_status` 同构数组 JSON |
| `ensure_ocr_data` | 无 | 若 `components/tessdata/chi_sim.traineddata.gz` 存在且 >0 → 直接返回该目录绝对路径；否则用 `DEFAULT_OCR_DATA_URL` + `DEFAULT_OCR_DATA_SHA256` 调内部安装逻辑后返回目录路径 |

- 常量：`DEFAULT_OCR_DATA_URL` / `DEFAULT_OCR_DATA_SHA256` 从 `scripts/fetch-runtimes.mjs` 现有下载源与当前 `src/public/tessdata/chi_sim.traineddata.gz` 实测 sha256 得来（实现者用 sha256sum 算一次写入常量 + 测试断言格式）。
- `runtime.rs`：`resolve_one` 候选顺序改为 `resource_dir` → `<app_data>/components/<llama|sdcpp>/<exe>` → `CARGO_MANIFEST_DIR/resources/...`（`app_data_dir` 复用 `guard.rs` 的 `app_data_dir()`/`runtime` 模块已有工具；注意 `runtime.rs` 目前无 AppHandle，可在 `bundled_runtimes` 命令里把 `app_data` 路径传入 `resolve_bundled`；保持 `resolve_bundled` 纯函数可测）。
- `whisper.rs` `find_cli` / `find_sidecar`：候选追加 `<app_data>/components/whisper/`。
- 新增下载/更新专用 reqwest 客户端（`net.rs` 内新函数或 `ops.rs` 本地）：`connect_timeout(10s)`、`timeout(streaming 无总超时或 30min)`、`redirect::Policy::limited(5)`、UA `my-chat-updater/1.0`。
- 复用 `protection.rs` 的 sha256 工具或本模块实现 `sha256_file_hex`（流式）。
- 测试：版本比较、manifest 解析/校验、URL/路径校验、zip 条目安全、hash 校验失败路径、`components_status` 解析逻辑（可注入 app_data/resources 路径的纯函数）。

---

## 2. 前端

### 2.1 `src/lib/ipc/ops.ts`（新 + test；`tauri.ts` 再导出）
```ts
export function getAppVersion(): Promise<string>;
export function readLogTail(file: string, maxBytes?: number): Promise<string>;
export function bundleBreakdown(): Promise<string>;
export function checkUpdate(manifestUrl: string): Promise<string>;
export function downloadUpdate(url: string, dest: string, expectedSha256: string): Promise<string>;
export function launchInstaller(path: string): Promise<void>;
export function applyIncrementalUpdate(manifestUrl: string): Promise<string>;
export function componentsStatus(): Promise<string>;
export function installComponent(id: string, url: string, sha256: string): Promise<string>;
export function ensureOcrData(): Promise<string>;
```

### 2.2 `src/lib/perf-report.ts`（新 + test，纯函数）
- `parsePerfLog(text: string): PerfSample[]`：从日志行里按出现顺序收集：
  - `[perf] t0 epoch_ms=<n>`、`[perf] rust_post_build ms=<n>`、`[perf] rust_setup dirs_ms=.. protection_ms=.. restore_ms=.. rollback_ms=.. preflight_ms=.. init_db_ms=.. sanitize_ms=.. marker_ms=.. setup_total_ms=..`、`FRONTEND: [perf] at_ms=<n> shell_ready {json}`（json 里 `nav_ms/page_eval_ms/react_mount_ms/bootstrap_ms/first_frame_ms` 与 `*_ms`）。
  - 一次启动 = 从 `t0` 到其后第一个 `shell_ready`；输出 `PerfSample { t0: number; shellReadyAt: number; totalMs: number; rustPostBuildMs?: number; rustSetup?: Record<string, number>; shell: Record<string, number>; storeMs: Record<string, number> }`（按出现顺序）。缺字段容忍；坏 JSON 跳过该条。
- `formatBytes(n: number): string`（B/KB/MB/GB，1 位小数）。
- `summarizeBundle(json: string): { exe: {path, bytes}, resources: {totalBytes, items}, appData: {totalBytes, items} } | null`（解析 `bundle_breakdown` 结果，坏 JSON → null）。
- `parseUpdateCheck(json: string): UpdateCheck | null`；`isUpdateConfigured(url: string): boolean`（http/https）。
- `src/lib/components-meta.ts`? 合并在 `src/lib/ops-meta.ts`：`COMPONENT_IDS = ["llama","sdcpp","whisper","ocr-data"]`，名称/描述 i18n key 映射 `performance.component.<id>.name|desc`，默认 URL 常量（llama/sdcpp 来自 `scripts/fetch-runtimes.mjs` 当前 URL；whisper 给空串提示用户填 URL 或后续补；ocr-data 默认 URL+sha）。

### 2.3 `src/lib/ocr.ts` 改动
- 改 `createWorker` 的 `langPath`：先 `const dir = await ensureOcrData()`（失败 → 抛错，调用方已有 catch/toast 行为不变）；再用 `convertFileSrc(dir)`（`@tauri-apps/api/core`）拼 `"/chi_sim.traineddata.gz"` 作为实际加载基准：即 `langPath = convertFileSrc(dir)`，tesseract.js 会请求 `${langPath}/chi_sim.traineddata.gz`。保留 `/tessdata` 仅当 dev 下 `import.meta.env.DEV` 且存在？**统一走 ensureOcrData**（dev 也下载到 app_data，避免仓库内 20MB 文件）。
- 测试：mock `@/lib/ipc/ops` 与 `convertFileSrc`，断言 ensureOcrData 被调、langPath 形如 `http://asset.localhost/...`；不真正创建 worker（mock tesseract.js）。

### 2.4 `src/lib/updater.ts`（新 + test）
- 设置键（`dbGetSetting`/`dbSaveSetting` 字面量配对）：`update_manifest_url`、`update_auto_check`（`"1"`/`"0"`，默认 `"0"`）。
- `loadUpdateConfig(): Promise<{ manifestUrl: string; autoCheck: boolean }>`；`saveUpdateConfig(cfg)`。
- `checkForUpdate(url): Promise<UpdateCheck>`（调 `checkUpdate` → 解析 → 失败抛错）。
- `maybeAutoCheckUpdate(): Promise<void>`（启动空闲时调用：autoCheck && url 合法 → check → 有更新 `showToast("info", t("performance.update.found", { version }))`；失败静默 logDiag）。
- `subscribeDownloadProgress(cb)` / `subscribeComponentProgress(cb)` / `subscribeIncrementalProgress(cb)`：封装 `@tauri-apps/api/event` 的 `listen` 返回 unlisten（测试 mock `@tauri-apps/api/event`）。

### 2.5 设置页「性能诊断」`src/components/settings/settings-pages/PerformancePage.tsx`（新 + test；默认导出）
- `settings-index.ts`：`SETTINGS_TABS` 末尾（reports 之后）加 `{ id: "performance", labelKey: "settings.page.performance" }`；`SETTINGS_SEARCH_ITEMS` 加 1 条 `{ id: "setting-performance", labelKey: "settings.page.performance", keywords: ["性能","启动","包体","更新","组件","perf","update","component"] }`；`SettingsPanel.tsx` 加 `current === "performance" && <PerformancePage/>` + 顶部 import；`SettingsPanel.plugin.test.tsx` 计数 9→10 / 8→9 / 8→9 同步。
- i18n：`src/lib/i18n/performance.ts`（新分片，合并 index）——key 前缀 `performance.*` + `settings.page.performance`（zh 性能诊断 / en Performance）。必含：`performance.refresh`、`performance.loading`、`performance.loadFailed`、`performance.section.startup`、`performance.startup.total`、`performance.startup.preJs`、`performance.startup.rustSetup`、`performance.startup.frontend`、`performance.startup.stores`、`performance.startup.empty`、`performance.startup.hint`、`performance.section.bundle`、`performance.bundle.exe`、`performance.bundle.resources`、`performance.bundle.appData`、`performance.bundle.total`、`performance.section.components`、`performance.component.llama.name/desc`、`sdcpp`、`whisper`、`ocr-data`（`.name/.desc`）、`performance.component.installed`、`performance.component.bundled`、`performance.component.missing`、`performance.component.install`、`performance.component.urlLabel`、`performance.component.shaLabel`、`performance.component.installing`、`performance.component.installSuccess`、`performance.component.installFailed`、`performance.section.update`、`performance.update.current`、`performance.update.manifestUrl`、`performance.update.autoCheck`、`performance.update.check`、`performance.update.checking`、`performance.update.upToDate`、`performance.update.found`、`performance.update.checkFailed`、`performance.update.notes`、`performance.update.download`、`performance.update.downloading`、`performance.update.downloaded`、`performance.update.downloadFailed`、`performance.update.install`、`performance.update.installFailed`、`performance.update.incremental`、`performance.update.incrementalHint`、`performance.update.incrementalDone`、`performance.update.incrementalFailed`、`performance.update.save`、`performance.update.saved`、`performance.percent`（"{percent}%"）、`performance.unavailable`。
- 页结构（`data-testid="performance-page"`，参考 ReportsPage）：
  1. 顶部刷新按钮（`data-testid="performance-refresh"`）→ 并行 `readLogTail("chat_errors.log", 262144)` + `bundleBreakdown()` + `componentsStatus()` + `getAppVersion()`，容错（单块失败显示 `performance.loadFailed` 局部，不拖垮整页）。
  2. **启动耗时**：取 `parsePerfLog` 最后一个 sample，展示 total（ms）、进 JS 前（total − shell.nav_ms）、rustSetup 各段、前端 `page_eval_ms/react_mount_ms/bootstrap_ms/first_frame_ms`、各 `*_ms` store（非零项）；空则 `performance.startup.empty`。
  3. **包体构成**：exe 字节、resources 各子项、appData 各项、合计；`formatBytes`。
  4. **可选组件**：四行（名称/描述/状态 Badge：已安装/内置/未安装/大小）；每行 URL + SHA-256 输入（默认值来自 ops-meta，可改）+「安装」按钮 → `installComponent`（订阅 `component-install-progress` 显示百分比进度；成功后刷新状态 + toast）。
  5. **自动更新**：当前版本（`getAppVersion`）；manifest URL 输入 + 自动检查 Switch + 保存（`saveUpdateConfig` + toast）；「检查更新」→ 结果（已是最新 / 发现新版本 x + notes）；发现更新时显示「下载并安装」（`downloadUpdate(url, dest, sha256)`，dest 用 url 最后一段文件名安全化；进度条 `update-download-progress`；完成后显示「运行安装包」按钮 → `launchInstaller(path)`）；「应用增量更新」按钮 → `applyIncrementalUpdate(url)`（需 manifest 含 files，否则报错 toast）+ 进度 `update-incremental-progress`。
- `AboutPage.tsx`：`APP_VERSION` 改为异步 `getAppVersion()`（失败回退 `"0.3.0"`）。
- `App.tsx`：idle 回调里追加 `void maybeAutoCheckUpdate()`（与 MessageRenderer 预加载并列；不 await）。

---

## 3. §4 阶段 1 包体

- `src-tauri/tauri.conf.json`：`bundle.windows.webviewInstallMode` → `{ "type": "downloadBootstrapper", "silent": true }`；`app.security.csp` / `devCsp` 的 `connect-src` 追加 `http://asset.localhost`；`assetProtocol.scope` 追加 `"$DATA/com.my-chat/components/tessdata/**"`、`"$HOME/AppData/Roaming/com.my-chat/components/tessdata/**"`（**复核二轮更正**：Tauri v2 中 `$DATA` = `%APPDATA%`（BaseDirectory::Data），`$APPDATA` = `<data_dir>/<identifier>` = `%APPDATA%/com.my-chat.app`；Rust `app_data_dir()` 用 `%APPDATA%/com.my-chat`，所以必须用 `$DATA/com.my-chat/...`（既有 avatars/generated 条目原本就是对的，保持 `$DATA` + `$HOME/...` 兜底，不再改 `$APPDATA`））。
- 复核补充（W-FIX-2）：`install_component`/`ensure_ocr_data` 的下载临时文件与解压目标分离（放 `<app_data>/components/.tmp/<id>-<unique>.part`，避免与 zip 内同名条目冲突及并发互删）；`.msi` 的 `launch_installer` 走 `msiexec.exe /i`。
- `src-tauri/resources/` 裁剪（移动失败即复制后删；被移走文件放 `D:/AgentSandbox/my-chat-big-update/pruned-resources/` 保留相对路径）：
  - llama：移除 `llama-connect.exe`、`llama-cli.exe`、`llama-cli-impl.dll`、`llama.exe`、`llama-batched-bench*`、`llama-bench*`、`llama-completion*`、`llama-fit-params*`、`llama-gemma3-cli.exe`、`llama-gguf-split.exe`、`llama-imatrix.exe`、`llama-llava-cli.exe`、`llama-minicpmv-cli.exe`、`llama-mtmd-cli.exe`、`llama-mtmd-debug.exe`、`llama-perplexity*`、`llama-quantize*`、`llama-qwen2vl-cli.exe`、`llama-results.exe`、`llama-tokenize.exe`、`llama-tts.exe`、`ggml-rpc-server.exe`、`ggml-rpc.dll`（保留：`llama-server.exe`、`llama-server-impl.dll`、`llama.dll`、`llama-common.dll`、`mtmd.dll`、`libomp.dll`、`ggml.dll`、`ggml-base.dll`、`ggml-cpu-x64.dll`（通用基线，任意 x64 可跑）、`ggml-cpu-haswell.dll`（AVX2 常见 CPU，含本机 AMD Ryzen 7 5800H）、LICENSE）。
  - `ggml-cpu-*` 其余变体（llama 12 个：alderlake/cannonlake/cascadelake/cooperlake/icelake/ivybridge/piledriver/sandybridge/sapphirerapids/skylakex/sse42/zen4；sdcpp 7 个：alderlake/cannonlake/cascadelake/icelake/sandybridge/skylakex/sse42）一并移走——运行时按 CPU 能力从剩余变体（haswell → x64）回退选择（复核后修订：原「保留全部变体」与 resources ≤ 75 MB 预算数学上不可兼得）。
  - sdcpp：移除 `sd-cli.exe`、`start-server.bat`、`start-server.sh`、`ggml.txt`、`stable-diffusion.cpp.txt`（保留 `sd-server.exe`、全部 dll、`ggml-cpu-x64.dll`、`ggml-cpu-haswell.dll`）。
  - `scripts/fetch-runtimes.mjs`：解压后按同一清单自动剪除（重拉不会把文件加回来）；不再下载 `src/public/tessdata/chi_sim.traineddata.gz`（OCR 数据改为运行时按需下载）。
- `src/public/tessdata/chi_sim.traineddata.gz`：移到仓库外备份目录（不留在仓库/构建产物）；`scripts/audit.mjs` 的 `RUNTIME_ASSETS` 移除 `src/public/tessdata/chi_sim.traineddata.gz`（保留 tesseract worker/wasm 检查）。
- 不改 `dist/tesseract/*`（worker/wasm 保留在包内）。
- `docs/perf-baseline-2026-12-18.md` 不重写（新增 `docs/perf-after-2026-12-18.md` 记录阶段 1–3 实测，见 §7）。

---

## 4. §4 阶段 2/3 启动与构建

- **Rust `get_settings_batch`**：`src-tauri/src/commands/db/models.rs` 加 `#[tauri::command] pub fn get_settings_batch(keys: Vec<String>) -> Result<HashMap<String, String>, String>`（内部 `db::settings::get_setting` 逐键，未知键返回空串；`commands/db.rs` `pub use`；`main.rs` 注册）。前端 `src/lib/ipc/db.ts` 加 `dbGetSettings(keys: string[]): Promise<Record<string, string>>`（`invoke("get_settings_batch", { keys })`，`tauri.ts` 已再导出 db）。
- **`useSettingsStore.load` 合批**：把 24 个键的读取改为一次 `dbGetSettings([...24 keys...])` 与 `dbListModelsDecrypted()` 并行（`Promise.all`）；解析逻辑（work/chat 作用域、默认值、draw 配置）保持原语义与结果；`dbGetSettings` reject 时回退为全默认（与现 load 的 try/catch 语义一致）。同步更新 `src/stores/settings-scope.test.ts` 的 mock（`@/lib/tauri` 的 `dbGetSettings`）并补一条「只发 1 次批量读取」断言。
- **`useCharacterStore.load`**：文件读取并发化（`Promise.all` 读全部角色文件/预设文件/世界书文件，保持结果顺序与合并语义）；3 个 `dbGetSetting`（personas / active_persona_id / enabled_lorebooks）用 `Promise.all` 或并入批量；写迁移/索引逻辑不变。
- **`App.tsx` 启动分批**：
  - 第一批（await，保持现有 `measurePerf` 命名）：`settings`、`conversation`、`character`、`plugin`（legacy）、`plugins`（runtime）、`app_mode`、`report_config`、`protection`、`category_shell`。
  - 第二批（`requestIdleCallback`，fallback `setTimeout 300ms`，带 500ms timeout）：`skill`、`knowledge`、`adapter`、`memory`、`translate`、`llama`（仍用 `measurePerf` 记录，但 flush 已在首帧发生，不进入 shell_ready 报告）。每项失败不影响它项（逐个 catch）。
  - `App.test.tsx`：确认现有断言仍过；补一条「空白/非首屏 store 不在首屏 await」相关行为测试（可选：断言首批 Promise 完成即取消 loading，不等 idle）。
- **`src/index.html`**：`<div id="root">` 内加内联 loading 骨架（纯 HTML+内联 CSS：居中 spinner + 应用名「My Chat」；JS 首次渲染替换；纯内联、不依赖外部资源）。
- **`启动.bat`**：纯 ASCII；若 `src-tauri\target\release\my-chat.exe` 存在 → 直接 `start "" "%~dp0src-tauri\target\release\my-chat.exe"` 并退出；不存在则提示并回退 `call npm run tauri dev`。
- **`src-tauri/Cargo.toml`**：加 `[profile.dev] debug = 0`；`[profile.release]` 改 `lto = "thin"`、`codegen-units = 16`（`strip = "symbols"` 保留）。改完后主代理测一次 release 增量重编耗时与 exe 体积，写入 `docs/perf-after-2026-12-18.md`。

---

## 5. 包体预算门禁

- 新增 `scripts/bundle-budget.mjs`（可独立运行 `node scripts/bundle-budget.mjs`；也被 `scripts/gate.mjs` 调用）：读取并测量
  - `dist/` 总大小（存在才测）、`src-tauri/resources/` 总大小、`src-tauri/target/release/my-chat.exe`（存在才测）、`src-tauri/target/release/bundle/nsis/` 最新 `*.exe`（按 mtime 选，存在才测）、`src-tauri/target/release/bundle/msi/` 最新 `*.msi`（存在才测）；
  - 预算（字节）：`dist ≤ 12 MB`、`resources ≤ 75 MB`、`release exe ≤ 45 MB`、`nsis ≤ 80 MB`、`msi ≤ 90 MB`（目标线 <60MB 写在文档；门禁上限留余量防误杀）。输出各项读数与预算表，超预算 exit 1；缺失产物项标注 skip（不失败）。
- `scripts/gate.mjs`：加 `assert-bundle-budget`（GATES 条目，`run` 调 `node scripts/bundle-budget.mjs` 或直接 import/exec；沿用 `check`/`finish` 范式），并把 `"assert-bundle-budget"` 加进 `all` 的 gates 列表（在 coverage 之后、build 之前/后均可；因产物可能缺失会 skip 不失败）。
- `scripts/audit.mjs`：`RUNTIME_ASSETS` 去掉 tessdata 一条（见 §3）。

---

## 6. 文件 / 所有权（波次）

| 波次 | 文件 |
|---|---|
| W5-A（Rust） | `src-tauri/src/commands/ops.rs`(新)、`commands/mod.rs`、`commands/runtime.rs`、`commands/whisper.rs`、`commands/db/models.rs`、`commands/db.rs`、`main.rs`（注册 ops 命令 + get_settings_batch）、`net.rs`（如需新客户端函数）、`Cargo.toml`（profile） |
| W5-B（前端基础） | `src/lib/ipc/ops.ts`(+test)、`src/lib/tauri.ts`、`src/lib/perf-report.ts`(+test)、`src/lib/updater.ts`(+test)、`src/lib/ops-meta.ts`(+test)、`src/lib/ocr.ts`(+test)、`src/lib/i18n/performance.ts`(新)、`src/lib/i18n/index.ts`（加 performanceMessages）、`src/lib/ipc/db.ts`+`db.test.ts`(如有)（加 dbGetSettings）、`src/stores/useSettingsStore.ts`+`src/stores/settings-scope.test.ts`、`src/components/settings/settings-pages/settings-index.ts` |
| W5-C（UI+启动+包体+gate） | `src/components/settings/settings-pages/PerformancePage.tsx`(新)+test、`src/components/panels/SettingsPanel.tsx`、`src/components/panels/SettingsPanel.plugin.test.tsx`、`src/components/settings/settings-pages/AboutPage.tsx`、`src/App.tsx`+`App.test.tsx`、`src/index.html`、`启动.bat`、`src-tauri/tauri.conf.json`、`src-tauri/resources/`（裁剪，移到仓库外备份）、`src/public/tessdata/`（移出）、`scripts/fetch-runtimes.mjs`、`scripts/audit.mjs`、`scripts/bundle-budget.mjs`(新)、`scripts/gate.mjs` |

---

## 7. 测试与验收

- 前端：ops ipc wrapper、perf-report、updater（mock ops/event/toast/db）、ops-meta、ocr（mock）、PerformancePage（渲染四块、刷新、组件安装进度/成功/失败、更新检查/下载/安装/增量、保存配置、错误容错）、settings-index 页签 +1（Search 项）、SettingsPanel.plugin 计数 10/9/9、AboutPage 版本读取、App.test 分批、useSettingsStore 合批断言。
- Rust：`ops.rs` 单测（版本比较、manifest 解析/校验、URL/路径/dest 校验、zip 安全、hash 校验函数、`components_status` 纯函数、`read_log_tail` 纯函数）；`get_settings_batch` 单测或现有 db 测试旁补；`cargo test` 全绿 + `clippy -D warnings` + `cargo fmt --check`。
- 门禁：全部 gate + `node scripts/ui-contract.mjs`（19 面板由阶段 4b 同步）+ `node scripts/bundle-budget.mjs`。
- 构建/实测（主代理执行）：`node node_modules/vite/bin/vite.js build`（dist 大小对照，应少了 tessdata 20MB）；`unset` 代理后 `cd src-tauri && touch src/main.rs && time cargo build --release`（记录阶段 3 重编耗时与 exe 体积）；`sample-startup.ps1` 3 次采样与基线对照；结果写 `docs/perf-after-2026-12-18.md`。

---

## 真机测试后修订（2026-12-19，VM 测试 A）

- **NSIS 覆盖升级清理旧 resources**：新增 `src-tauri/nsis-hooks.nsh` 并通过 `bundle.windows.nsis.installerHooks` 挂载。`NSIS_HOOK_PREINSTALL` 先 `!insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"`（Tauri 把钩子插在其自带检查之前；先查/杀进程，取消提示时不会留下被删的 resources），再 `RMDir /r "$INSTDIR\resources"` 与 `Delete "$INSTDIR\chat_errors.log"`；安装器随后重新铺当前包的 resources。原因：VM 实测覆盖升级后旧版安装目录残留 `resources\llama`（52 文件 65.7MB）+ `sdcpp`（22 文件 49.5MB）+ `whisper\__pycache__` 约 115MB（最终 NSIS 包只带裁剪后的资源）。
