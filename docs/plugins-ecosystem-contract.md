# 插件生态契约（阶段 6 冻结，§5-2）

> 日期：2026-12-18
> 对应计划书：`docs/PLAN-big-update-2026-12-18.md` §5-2（`.mychat-plugin` / `.mychat-game` 单文件 zip 导入导出、插件权限声明、插件调试面板 + 新建向导）与 §2.4 user 外部插件目录热加载（`docs/plugin-runtime-contract.md` §2/§8 的后续波次）
> 现状侦察：`D:/AgentSandbox/my-chat-big-update/recon-R5-B.txt`
> 状态：**已冻结**（模块路径、用户插件入口契约、localStorage 键、Rust 无新命令、i18n key、DOM 锚点以此为准；改冻结的先改本文再改代码）

---

## 0. 范围与事实约束

1. **user 外部插件**：`<app_data>/plugins/<id>/`（`manifest.json` + 入口 ESM `index.js`）扫描、注册进 registry、冷/热开启（沿用 `usePluginRuntimeStore`）；默认**停用**（契约 §2）。
2. **`.mychat-plugin` / `.mychat-game` zip 导入导出**：用阶段 4 的 `src/lib/zip.ts`（前端解/打包）+ 现有 fs IPC（`pickFile`/`readFileBytes`/`writeFileBytes`/`createDir`/`deleteItem`/`listDir`/`readFile`），**不新增 Rust 命令**（阶段 4 已给 CSP `script-src` 加 `blob:`）。
3. **权限声明**：`manifest.permissions` 词表 + 宿主 ctx 按权限放行（对 user 插件强制）；内置插件不受限。
4. **调试面板 + 新建向导**：并入 Plugins 面板（`PluginsPanelBody`）顶部 Tabs「管理 / 调试 / 新建」。
5. 写 `<app_data>/plugins/**` 受 protection 规则 3/4 约束：**仅插件模式可写**（normal 模式/只读保护态会拒写）；UI 捕获错误并提示先切插件模式。`<app_data>/exports/**` 两模式可写。

---

## 1. 类型与 registry 扩展（`src/plugins/types.ts`、`registry.ts`）

```ts
// types.ts 追加/调整
export interface PluginHostContext extends PluginCommandContext {
  storage: { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void };
  http: { fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; text: string }> };
  settings: { get(key: string): Promise<string>; set(key: string, value: string): Promise<void> };
}
export interface BuiltinPlugin {
  source?: PluginSource;
  manifest: PluginManifestV2;
  loadPanel?: () => Promise<{ default: ComponentType }>;
  loadSettingsPage?: () => Promise<{ default: ComponentType }>;
  /** 运行时命令/工具（user 插件入口 JS 导出；内置为 undefined → 回退 manifest.commands/tools） */
  commands?: PluginCommand[];
  tools?: PluginTool[];
  /** user 插件激活钩子：导入入口模块并填充 loaders/commands/tools，再调模块 activate(ctx) */
  activate?: () => Promise<void>;
}
export interface PluginTool {
  name: string; description: string; parameters: Record<string, unknown>;
  execute(args: unknown, ctx?: PluginCommandContext): Promise<string>;
}
// PluginManifestV2 追加可选字段（v2.1）：
//   entry?: string  // 仅 user 插件：入口文件名（缺省 "index.js"）
```
- `registry.ts` 追加：
  - `unregisterPlugin(id: string): boolean`（不存在返回 false）；
  - 模块级版本：`let version = 0; const listeners = new Set<() => void>();` → `subscribeRegistry(fn): () => void`、`getRegistryVersion(): number`；`registerBuiltin`/`unregisterPlugin`/`resetRegistry` 每次变更 `version++` 并通知；
  - `listCommands()`/`listTools()`：`plugin.commands ?? plugin.manifest.commands ?? []`、`plugin.tools ?? plugin.manifest.tools ?? []`；
  - `listPanelPlugins()` 等不变（user 插件同样计入）。

### 1.1 routes.ts 动态派生
- `ROUTES` / `PANEL_ID_SET` / `SIDEBAR_GROUPS` / `SHORTCUTS` / `PANEL_TO_VIEW` / `VIEW_TO_PANEL` 改为**可原地重建**：新增 `rebuildRoutes()`（模块加载时调一次并 `subscribeRegistry(rebuildRoutes)`）：清空旧键后按 `listPanelPlugins()` 重填同一对象引用（保留导出名与身份）；user 面板的 `labelKey` = `panel.labelKey ?? manifest.name`（非 i18n key 时 `t()` 原样返回）；`icon = resolvePluginIcon(manifest.icon)`。
- 新导出 `useRegistryVersion(): number`（`useSyncExternalStore(subscribeRegistry, getRegistryVersion)`）；`usePanelRuntime()` 内部额外订阅版本（`useSyncExternalStore`），使 Sidebar/Topbar/PanelHost 等订阅者随 registry 变化重渲染。
- `isPanelId` / `isPanelAvailable` / `resolveFallbackPanel` / `getAvailablePanelIds` 走实时集合。
- `PanelHost.tsx`：lazy 缓存按 loader 身份失效（`Map<PanelId, { loader: unknown; lazy: LazyExoticComponent }>`，`getLazyPanel` 发现 loader 变化就重建）。
- 快捷键：`SHORTCUTS` 只来自内置（user 插件禁止 `panel.shortcut`），仍 8 条冻结。

---

## 2. 用户插件（`src/plugins/user-runtime.ts`，新 + test）

```ts
export const PLUGINS_DIR_NAME = "plugins";
export const USER_PLUGIN_ENTRY_DEFAULT = "index.js";

export interface UserPluginScanEntry { id: string; dir: string; manifest: PluginManifestV2 & { entry: string }; entryPath: string; }
export function validateUserPluginManifest(raw: unknown, opts?: { registeredPanelIds?: string[]; usedPanelIds?: string[]; usedShortcuts?: string[] }):
  { ok: true; manifest: PluginManifestV2 & { entry: string } } | { ok: false; errors: string[] };
export async function scanUserPlugins(opts?: { registeredPanelIds?: string[] }): Promise<{ entries: UserPluginScanEntry[]; errors: string[] }>;
export function registerUserPlugins(entries: UserPluginScanEntry[]): void; // registerBuiltin(plugin,{replace:true})，plugin.source="user"，含 activate
export function unregisterUserPlugins(): void; // 反注册所有 source==="user" 的插件
export async function rescanUserPlugins(opts?: { registeredPanelIds?: string[] }): Promise<{ count: number; errors: string[] }>; // unregister → scan → register
export function loadUserModule(entryPath: string): Promise<UserPluginModule>; // 读入口 ≤512KB → blob URL import（每次新建 blob，天然无缓存）→ revoke
export function __setUserModuleLoaderForTests(fn: ((entryPath: string) => Promise<UserPluginModule>) | null): void;
```
- `validateUserPluginManifest`：先调现有 `validatePluginManifest(raw, opts)`；再：`entry`（若给）必须匹配 `^[A-Za-z0-9._-]{1,64}\.m?js$`，缺省 `"index.js"`；`Array.isArray(raw.commands) || Array.isArray(raw.tools)` → 错误「用户插件 manifest 不得包含 commands/tools，请在入口 JS 中导出」；`panel?.shortcut` 存在 → 错误「用户插件不支持快捷键」；`manifest` 归一后附 `entry`。
- `scanUserPlugins`：`getAppDir()` → `listDir(<appDir>/plugins)`（抛错时尝试 `createDir` 再 list；仍失败返回 `{ entries: [], errors: [msg] }`）→ 跳过以 `.` 开头的项 → 逐目录 `readFile(<dir>/manifest.json)` → `JSON.parse` → `validateUserPluginManifest`（`registeredPanelIds` = 内置面板 id + 已收条目 id）→ 校验入口文件存在且 1..=512KB（`readFile` 读取长度，不解析）→ 收集 / 错误计入 `errors`（`"<dir>: <原因>"`）；按 id 排序。
- `loadUserModule`：`readFile(entryPath)` → `new Blob([code], { type: "text/javascript" })` → `URL.createObjectURL` → `import(/* @vite-ignore */ url)` → `finally revokeObjectURL`；导入前确保 `window.__MYCHAT_PLUGIN_RUNTIME__ = { React, h: React.createElement }` 已设置（`import React from "react"`；此模块只在插件运行时被调用，不进首屏关键路径亦可）。
- 入口模块形态（`UserPluginModule`）：
  ```ts
  export interface UserPluginModule {
    loadPanel?: () => unknown | Promise<unknown>;       // 返回组件或 { default: ComponentType }
    loadSettingsPage?: () => unknown | Promise<unknown>;
    commands?: PluginCommand[];
    tools?: PluginTool[];
    activate?: (ctx: PluginHostContext) => void | Promise<void>;
  }
  ```
  `activate` 实现：`const mod = await loadUserModule(entryPath)`；规范化 `loadPanel/loadSettingsPage`（结果若不是 `{default}` 包装成 `{ default: x }`）；`plugin.commands = mod.commands`、`plugin.tools = mod.tools`；`await mod.activate?.(buildPluginHostContext(plugin.manifest))`。
- 权限错误/加载错误以 throw 传递（store 负责 toast/报告）。

---

## 3. 权限（`src/plugins/permissions.ts`，新 + test）

```ts
export const PLUGIN_PERMISSIONS = ["notify", "navigate", "storage", "http", "settings"] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];
export function isPluginPermission(v: string): v is PluginPermission;
export function hasPermission(manifest: PluginManifestV2, perm: PluginPermission): boolean;
export function missingPermissions(manifest: PluginManifestV2, perm: PluginPermission): boolean; // 占位：无需
export function buildPluginHostContext(manifest: PluginManifestV2, opts?: { enforce?: boolean }): PluginHostContext;
```
- `enforce` 缺省 `manifest` 来源无法判断——调用方传 `{ enforce: plugin.source !== "builtin" }`。未声明所需权限且 `enforce` → `throw new Error(\`插件「${manifest.id}」未声明权限：${perm}\`)`。
- 各能力（enforce 时先查权限）：
  - `notify(msg)`：`showToast("info", msg)`；
  - `navigate(panelId)`：`isPanelId(panelId)` 时 `useNavStore.getState().navigate(panelId)`；
  - `storage.get/set/remove(key)`：key 须匹配 `^[A-Za-z0-9._-]{1,64}$`；localStorage 键 `app_plugin_storage_v1:<pluginId>:<key>`；`set` 的值字符串 ≤ 64KB；
  - `http.fetch(url, init)`：仅 `https://`；`AbortController` 超时 15s；`fetch(url, { ...init, redirect: "manual" })`；3xx / `opaqueredirect` → throw「不允许重定向」；响应 `text()` 截断到 1,000,000 字符；返回 `{ status, text }`；网络错 throw 可读消息；
  - `settings.get/set(key)`：key 同上正则；物理键 `plugin_setting:${pluginId}:${key}`（复核修订：原下划线分隔在 pluginId/key 含 `_` 时可能撞键；动态键，audit 不查）；走 `dbGetSetting`/`dbSaveSetting`。
  - **安全边界声明（复核补）**：user 插件入口 JS 由宿主 Blob URL `import()` 在同一 WebView 窗口执行，可访问 `fetch` / `invoke` / `localStorage` 等全局能力；`manifest.permissions` 仅约束宿主通过 ctx 暴露的 API（`notify`/`navigate`/`storage`/`http`/`settings`），**不构成安全沙箱**。UI（新建向导权限区）与文档需明确提示只安装可信来源的插件。
- 接入点：
  - `tool-runner.ts` `callPluginTool`：找到 owner 插件后 `const ctx = buildPluginHostContext(plugin.manifest, { enforce: (plugin.source ?? "builtin") !== "builtin" })` → `tool.execute(args, ctx)`；
  - `CommandPalette.tsx` 调插件命令时：`run(buildPluginHostContext(plugin.manifest, { enforce: ... }))`（保持 `{ navigate, notify }` 兼容）；
  - `userActivate` 的 `activate(ctx)`。

---

## 4. `usePluginRuntimeStore.ts` 接入 user 插件

- `importEntry(plugin)`：先 `if (plugin.activate) await plugin.activate();`，再 `loadPanel()` / `loadSettingsPage()`。
- `loadEnabledAtStartup()`：开头 `const scan = await scanUserPlugins({ registeredPanelIds }); registerUserPlugins(scan.entries);`，对每个新注册且 `enabled[id] === undefined` 的 user 插件写 `enabled[id] = false` 并持久化（**默认停用**）；`scan.errors` 非空 → 每项 `logDiag`（不阻断）。
- 新增 action `rescanUserPlugins(): Promise<{ count: number; errors: string[] }>`：反注册旧 user 插件 → 重新扫描注册 → 默认停用新出现者 → 更新 state（`enabled` 副本触发订阅；status 中已不存在的 user 清理；版本号由 registry 通知驱动 UI 重渲染）。
- `enable(id)` 对 user 插件走既有路径（`importEntry` → `activate` 失败 → `plugin-hot-start` 报告 + `pending-restart`）；`disable` 不变。
- 删除 user 插件（调试面板）：`deleteItem(<dir>)` 成功 → `rescanUserPlugins()`（若失败提示「删除插件需先切换到插件模式」）。

---

## 5. zip 导入导出

### 5.1 `src/plugins/plugin-archive.ts`（新 + test）
```ts
export async function exportUserPlugin(id: string): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
export async function importUserPluginZip(sourcePath: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
```
- 导出：仅 `getPlugin(id)` 且 `source === "user"`；目录 `<appDir>/plugins/<id>` 递归读文件（`listDir` + `readFileBytes`；深度 ≤4、文件 ≤100、总量 ≤5MB；相对路径 `\`→`/`）→ `zipFiles(files, { deflate: true })` → `writeFileBytes(<appDir>/exports/<id>-<version>.mychat-plugin, base64)`（`createDir(<appDir>/exports)` 失败忽略）→ `{ ok: true, path }`。
- 导入：`readFileBytes(sourcePath)` → base64 解码 → `unzip(bytes, { maxFiles: 200, maxFileBytes: 2MB, maxTotalBytes: 5MB })` → 根定位（根 `manifest.json` 或唯一顶层目录下的 `manifest.json`，剥前缀）→ `validateUserPluginManifest`（`registeredPanelIds = Object.keys(ROUTES)`；builtin 的 id 冲突拒绝：`getPlugin(id)` 已存在且为 builtin → 错误「与内置插件 id 冲突」）→ 入口文件必须在包内 → 目标 `<appDir>/plugins/<id>` 已存在 → 错误「插件 <id> 已存在，请先删除」→ `createDir` + 逐文件 `writeFileBytes`（文本也走 bytes 或 `writeFile`；路径仅允许 `manifest.json`、`manifest.entry`、根层/`assets/**` 下的 `^[A-Za-z0-9._/-]+$` 且无 `..`）→ 失败 `deleteItem(<dir>)` 兜底 → `{ ok: true, id }`。
- 错误消息透传 Rust 的写入拒绝（如「正常模式下拒绝写入插件目录」）并前置提示。

### 5.2 游戏导出（`src/games/user-games.ts` 追加）
```ts
export async function exportGameArchive(id: string): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
```
- 用户游戏目录 `<appDir>/games/<id>` 递归读 → `zipFiles(files, { deflate: true })` → `writeFileBytes(<appDir>/exports/<id>.mychat-game, base64)`；id 正则校验；目录不存在 → 错误。

---

## 6. UI

### 6.1 Plugins 面板三 Tab（`PluginsPanelBody.tsx`）
- 顶部 `<Tabs items={[management, debug, wizard]} value={tab} onChange={setTab} />`（i18n `plugins.tab.manage/debug/wizard`），默认 `manage`。`manage` = 现有全部内容（AppPluginsSection + legacy 工具条与列表）；`debug` = `<PluginDebugSection/>`；`wizard` = `<PluginWizardSection/>`。

### 6.2 `AppPluginsSection.tsx` 增量
- 每行：`source === "user"` 显示 `<Badge>{t("plugins.source.user")}</Badge>`（内置保留 `plugins.app.builtin`）；`manifest.permissions` 非空显示权限小徽标（`t("plugins.permission." + p)`，未知权限原样）；user 插件行追加按钮：`导出`（`data-testid="app-plugin-export-<id>"` → `exportUserPlugin` → toast 路径/错误）、`删除`（`data-testid="app-plugin-delete-<id>"` → `askConfirm` → `deleteItem(<dir>)` → `rescanUserPlugins` → toast）。
- 顶部工具条（AppPluginsSection 标题行右侧）：`导入 .mychat-plugin`（`data-testid="app-plugins-import"` → `pickFile("插件包", ["mychat-plugin","zip"])` → `importUserPluginZip(path)` → 成功 `rescanUserPlugins` + toast；失败 toast）。

### 6.3 `PluginDebugSection.tsx`（新 + test）
- 数据：`usePluginRuntimeStore`（enabled/status/errors/pendingRestart）+ `listPlugins()` + `listCommands()` + `listTools()` + `useRegistryVersion()`。
- 区块：
  1. 工具栏：「重新扫描用户插件」`data-testid="debug-rescan"` → `rescanUserPlugins` → toast（数量/错误）；「导入 .mychat-plugin」同 6.2。
  2. 插件表（`data-testid="debug-plugin-row"`）：id / 名称 / 来源 / 状态 / 启用 / 错误 / 权限 / 命令数 / 工具数 / 导出（user）/ 删除（user）。
  3. 命令列表（`data-testid="debug-commands"`）：`pluginId.commandId — title`（空态文案）。
  4. 工具列表（`data-testid="debug-tools"`）：`pluginId/tool — description`。
  5. 最近报告（`data-testid="debug-reports"`）：读 `<appDir>/<reportDir>/plugin-hot-start` 与 `plugin-load-error` 两个目录（`getReportsConfig()` 取 dir、`listDir` 失败忽略、按文件名倒序各取 10 个、`readFile` 解析 JSON），显示 `time / pluginId / stage / message`；解析失败跳过。

### 6.4 `PluginWizardSection.tsx`（新 + test）+ `src/plugins/wizard-template.ts`（新 + test）
- `wizard-template.ts` 纯函数：
  ```ts
  export interface WizardInput { id: string; name: string; description: string; category: "work"|"entertain"; scopeLevel: "global"|"top"|"panel"; top: "work"|"entertain"; panel: string; withPanel: boolean; withSettingsPage: boolean; withCommand: boolean; withTool: boolean; permissions: string[]; }
  export function sanitizeWizardId(raw: string): string; // 小写、非 [a-z0-9._-] → "-"、去首尾 "-"、截 64
  export function validateWizardInput(input: WizardInput): string[]; // 返回错误 key 列表（id 正则/name 非空/scope level 组合）
  export function buildWizardManifest(input: WizardInput): PluginManifestV2 & { entry: string }; // schemaVersion 2, version "1.0.0", scope, panel/settingsPage 可选, permissions
  export function buildWizardEntry(input: WizardInput): string; // 生成 ESM index.js 源码（用 window.__MYCHAT_PLUGIN_RUNTIME__）
  ```
- `PluginWizardSection.tsx`：表单（id/name/description/category/scopeLevel + top + panel/withPanel/withSettingsPage/withCommand/withTool/permissions checkboxes）→ 实时预览 `<pre data-testid="wizard-preview">`（manifest JSON + 空行 + entry JS）→ `生成并安装`（`data-testid="wizard-create"`）：校验 → `getAppDir()` → `createDir(<appDir>/plugins/<id>)` → `writeFile(manifest.json)`、`writeFile(index.js)` → `rescanUserPlugins()` → toast 成功（提示到「管理」开启）或失败（含切换插件模式提示）；重复 id 先查 `getPlugin(id)` → 错误。

---

## 7. i18n（`src/lib/i18n/plugins-eco.ts` 新分片，合并 `index.ts`）

必需 key（zh/en）：`plugins.tab.manage`（插件管理/Plugins）、`plugins.tab.debug`（调试/Debug）、`plugins.tab.wizard`（新建/New）、`plugins.source.user`（用户/User）、`plugins.source.builtin`（内置/Builtin）、`plugins.permission.notify|navigate|storage|http|settings`（通知/跳转面板/本地存储/HTTP 请求/读取设置）、`plugins.permission.unknown`（未知权限/Unknown permission）、`plugins.importPlugin`（导入 .mychat-plugin/Import .mychat-plugin）、`plugins.exportPlugin`（导出/Export）、`plugins.deletePlugin`（删除/Delete）、`plugins.deletePluginConfirm`（确定删除用户插件「{name}」？/Delete user plugin "{name}"?）、`plugins.deletePluginFailed`（删除失败：{error}/Delete failed: {error}）、`plugins.exportSuccess`（已导出到 {path}/Exported to {path}）、`plugins.exportFailed`（导出失败：{error}/Export failed: {error}）、`plugins.importSuccess`（已导入插件「{name}」/Imported plugin "{name}"）、`plugins.importFailed`（导入失败：{error}/Import failed: {error}）、`plugins.rescan`（重新扫描/Rescan）、`plugins.rescanDone`（扫描到 {count} 个用户插件/Found {count} user plugin(s)）、`plugins.rescanFailed`（扫描失败：{error}/Scan failed: {error}）、`plugins.debug.title`（插件调试/Plugin debug）、`plugins.debug.commands`（已注册命令/Registered commands）、`plugins.debug.tools`（已注册工具/Registered tools）、`plugins.debug.reports`（最近插件报告/Recent plugin reports）、`plugins.debug.empty`（暂无/None）、`plugins.wizard.title`（新建插件/Create plugin）、`plugins.wizard.id`、`plugins.wizard.name`、`plugins.wizard.description`、`plugins.wizard.category`、`plugins.wizard.scope`、`plugins.wizard.scope.global|top|panel`、`plugins.wizard.top`、`plugins.wizard.panel`、`plugins.wizard.withPanel`（面板入口/Panel entry）、`plugins.wizard.withSettingsPage`（设置页/Settings page）、`plugins.wizard.withCommand`（示例命令/Sample command）、`plugins.wizard.withTool`（示例工具/Sample tool）、`plugins.wizard.permissions`（声明权限/Permissions）、`plugins.wizard.preview`（预览/Preview）、`plugins.wizard.create`（生成并安装/Create & install）、`plugins.wizard.created`（已创建插件「{name}」，请到「管理」开启/Created "{name}", enable it under Manage）、`plugins.wizard.createFailed`（创建失败：{error}/Create failed: {error}）、`plugins.wizard.idInvalid`（id 只能是小写字母、数字、点、下划线、连字符，且以字母或数字开头/…）、`plugins.wizard.nameRequired`（名称必填/Name is required）、`plugins.wizard.exists`（插件 id 已存在/Plugin id already exists）、`plugins.modeHint`（写入插件目录需要先切换到插件模式/Writing to the plugins folder requires plugin mode）。
- 另：`Window.__MYCHAT_PLUGIN_RUNTIME__` 类型声明放 `src/plugins/user-runtime.ts` 内（`declare global`）。

---

## 8. 测试与门禁

- `registry.test.ts` 加 unregister/版本/订阅/listCommands 用 plugin.commands 优先；`routes.test.ts` 加：注册临时的 user 面板插件 → `ROUTES` 含之、`PANEL_ID_SET` 生效、unregister 后移除（每例后清理，避免污染其它测试）；`PanelHost.test.tsx` 加 loader 变化重建 cache（可选）。
- `user-runtime.test.ts`（mock fs/`loadUserModule`）：validate 分支（entry 非法/含 commands/含 shortcut/合法）、scan（正常/坏 manifest/缺入口/目录不存在/排序/errors）、register/unregister/rescan、activate 填充 loaders/commands/tools 并调模块 activate(ctx)。
- `permissions.test.ts`：无权限抛错、有权限通过、storage 键命名空间/大小、http 仅 https/不跟随重定向/超时（fake fetch）、settings 键前缀、navigate 未注册忽略。
- `tool-runner.test.ts`：user 插件工具传 ctx 且 enforce；未声明 http 等在 execute 里抛错场景（或仅断言 execute 收到第二参）——保留原有用例。
- `usePluginRuntimeStore.test.ts`：启动扫描注册（默认停用不自动加载）、启用后 activate 失败写报告、rescan。
- `plugin-archive.test.ts`：导出→导入 roundtrip（mock fs 内存文件系统）；覆盖拒绝、id 冲突、zip 坏包、路径逃逸（zip 层已拒）。
- `wizard-template.test.ts`、`PluginWizardSection.test.tsx`、`PluginDebugSection.test.tsx`、`AppPluginsSection.test.tsx` 增量、`PluginsPanelBody`/`PluginsPanel` 相关测试（如受 Tabs 影响）。
- `src/games/user-games.test.ts` 加 exportGameArchive。
- 门禁：contract（audit：新 i18n key 有 `t()` 字面量引用；`src/plugins/user-runtime.ts` / `permissions.ts` / `plugin-archive.ts` / `wizard-template.ts` 出现在测试文本里；无新增 Rust 命令）、typecheck、lint、format、test、coverage、ui-contract（19 面板不变；ui-contract 对 builtin/index.ts 的 `PANEL_LOADERS` 文本检查不变）、rust 全绿。

---

## 9. 文件 / 所有权（波次）

| 波次 | 文件（只动这些） |
|---|---|
| W6-A（运行时核心） | `src/plugins/types.ts`、`src/plugins/registry.ts`+test、`src/plugins/user-runtime.ts`(新)+test、`src/plugins/permissions.ts`(新)+test、`src/plugins/tool-runner.ts`+test、`src/stores/usePluginRuntimeStore.ts`+test、`src/router/routes.ts`+`routes.test.ts`、`src/router/PanelHost.tsx`+test、`src/components/ui/CommandPalette.tsx`+test、`src/lib/i18n/plugins-eco.ts`(新)、`src/lib/i18n/index.ts` |
| W6-B（zip + UI） | `src/plugins/plugin-archive.ts`(新)+test、`src/games/user-games.ts`+test（只加 exportGameArchive）、`src/plugins/wizard-template.ts`(新)+test、`src/components/plugins/PluginDebugSection.tsx`(新)+test、`src/components/plugins/PluginWizardSection.tsx`(新)+test、`src/components/plugins/AppPluginsSection.tsx`+test、`src/components/plugins/PluginsPanelBody.tsx`（+相关测试）、`src/components/panels/GamesPanel.tsx`+test（仅加用户游戏导出按钮/导出逻辑） |
| W6-REV / W6-F | 复核 → 修复 |

---

## 8. 真机测试后修订（2026-12-19，VM 测试 A/C）

- **`<app_data>/plugins/` 由 Rust setup 预建**：`main.rs` 的 `ensure_data_dirs(dir)`（与 `conversations/…/games` 一起）启动时 `create_dir_all(dir.join("plugins"))`。原因：protection 规则 0 永远拒绝经 IPC 创建/删除 `<app_data>/plugins` 根，旧数据目录（无 `plugins/`）升级后 `scanUserPlugins` 的 `listDir` 失败 → 回退 `createDir` 被拒 → 扫描永远失败并每次启动记日志。预建后正常路径不再触发 `scanUserPlugins` 的 `createDir` 回退（该回退仅作 best-effort 保留）。单测：`src-tauri/src/data_dirs_tests.rs`。
- **导入不再尝试建 `plugins` 根**：`importUserPluginZip` 只调 `createDir(<appData>/plugins/<id>)`（Rust `create_dir_all` 自动建父目录；plugin 模式放行、normal 模式规则 3 拒绝）；不再先调 `createDir(<appData>/plugins)` 产生被拒日志。
- **normal 模式导入早拒**：`AppPluginsSection` / `PluginDebugSection` 的 `handleImport` 在 `pickFile` 之前检查 `useAppModeStore.getState()`：`loaded && mode !== "plugin"` → 直接 `showToast("error", t("plugins.importFailed", { error: t("plugins.modeHint") }))`，不弹系统文件对话框（VM 测试 C-1 P3）。
