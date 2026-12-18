# 插件运行时契约（v2，阶段 1 冻结）

> 日期：2026-12-18
> 对应计划书：`docs/PLAN-big-update-2026-12-18.md` §2.1 / §2.4 / §2.5 / §5-2
> 状态：**已冻结**（跨模块类型/接口以本文为准；实现中发现必须改的，先改本文再改代码）

---

## 0. 范围与名词

- **App Plugin（应用插件）**：本契约的对象。一个可向应用贡献 **面板 / 设置页 / 命令 / 模型工具** 的扩展单元，由 `manifest` 描述。
- **legacy 聊天插件**：现有 `src/plugin/`（schemaVersion 1 声明式 JSON：commands / prompts / http / transforms，8 个内置命令插件，sled `plugins` 表 `pl:<id>`，`usePluginStore`，localStorage `plugin_enabled` / `plugin_records_v1` / `plugin_deleted_ids_v1` / `plugin_http_grants_v1`）。**本阶段保持原样不动**，与 App Plugin 并存；Plugins 面板分两栏展示。
- 新运行时**禁止复用** legacy 的任何存储键（localStorage / sled）；统一用 `app_plugins_*` 命名空间。

---

## 1. Manifest（schemaVersion 2）

```ts
export type TopCategory = "work" | "entertain";

export type ScopeLevel = "global" | "top" | "panel";

/** 通用程度：global=全通用；top=子通用（挂一个总功能）；panel=专用（挂某总功能下的某子功能） */
export interface PluginScope {
  level: ScopeLevel;
  /** level 为 top / panel 时必填 */
  top?: TopCategory;
  /** level 为 panel 时必填：所属子功能（面板）id */
  panel?: string;
}

export interface PluginManifestV2 {
  schemaVersion: 2;
  /** ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$，全局唯一。内置面板沿用原 PanelId */
  id: string;
  name: string; // ≤80
  version: string; // ≤32
  description?: string; // ≤500
  author?: string; // ≤100
  /** 图标名（内置用 lucide 名，映射表见 §3）；也可为单字符/emoji */
  icon?: string;
  /** 总功能归属 */
  category: TopCategory;
  /** 通用程度；缺省 = { level: "top", top: category } */
  scope: PluginScope;
  /** 面板扩展点（可选：纯命令/工具插件可以没有面板） */
  panel?: PanelContribution;
  /** 设置页扩展点 */
  settingsPage?: SettingsPageContribution;
  /** 命令扩展点（命令面板 Ctrl+K） */
  commands?: PluginCommand[];
  /** 模型工具扩展点 */
  tools?: PluginTool[];
  /** 预留（§5-2 权限声明）；v2 允许出现、暂不强制 */
  permissions?: string[];
}

export interface PanelContribution {
  /** 面板 id，缺省 = plugin.id；内置面板必须等于原 PanelId */
  id?: string;
  /** i18n key（内置）；缺省用 manifest.name 原文 */
  labelKey?: string;
  /** 过渡期：现有侧栏 6 组之一（概览/工作/创作/资源/工具/系统），缺省「工具」 */
  group?: "概览" | "工作" | "创作" | "资源" | "工具" | "系统";
  /** 展示用快捷键，如 "Ctrl+1"；全局唯一 */
  shortcut?: string;
  /** 旧 useViewStore 等价视图（仅 chat/team/translate/draw），过渡期保留 */
  legacyView?: "chat" | "translation" | "drawing" | "team";
  /** 是否允许用户停用该面板，缺省 true；内置 `settings` 设 false（系统入口保留，防自锁） */
  disableable?: boolean;
}

export interface SettingsPageContribution {
  /** 设置页 id，全局唯一；缺省 = plugin.id */
  id?: string;
  /** 页签标题 i18n key（内置）或文案 */
  labelKey?: string;
  /** 设置页搜索索引项 */
  searchItems?: { id: string; labelKey: string; keywords?: string[] }[];
}

export interface PluginCommand {
  /** 插件内唯一；对外呈现为 `${pluginId}.${id}` */
  id: string;
  title: string; // 内置用 i18n key，用户插件为文案
  keywords?: string[];
  run(ctx: PluginCommandContext): void | Promise<void>;
}

export interface PluginCommandContext {
  navigate(panelId: string): void;
  notify(message: string): void;
}

export interface PluginTool {
  /** 插件内唯一；全局注册名 `${pluginId}/${name}` */
  name: string;
  description: string;
  /** JSON Schema（object） */
  parameters: Record<string, unknown>;
  execute(args: unknown): Promise<string>;
}
```

校验规则（`validatePluginManifest`）：必填/长度/id 格式；`scope.level === "top"` ⇒ `top` 必填；`scope.level === "panel"` ⇒ `top` + `panel` 必填且 `panel` 必须指向已注册的面板插件 id；`panel.shortcut` 全表唯一；`panel.id` 全表唯一；非法值返回错误列表，不抛异常。

---

## 2. 插件来源与记录

| 来源 | 说明 | 状态存储 |
|---|---|---|
| `builtin` | 编译进应用（19 个面板插件，经 `src/plugins/registry.ts` 注册） | 默认启用；开关写 `localStorage["app_plugins_enabled_v1"]`（`{ [pluginId]: boolean }`） |
| `user` | `%APPDATA%/com.my-chat/plugins/<id>/`（`manifest.json` + 入口 JS）；阶段 1 只定契约与扫描，实现见后续波次 | 默认停用；同上键 |

- `builtin` 的入口由代码提供：`loadPanel?: () => Promise<{ default: ComponentType }>`、`loadSettingsPage?: () => Promise<{ default: ComponentType }>`、`commands`、`tools`。manifest 里只放数据，不放函数/组件。
- `user` 插件 manifest 为同结构 JSON（无函数字段，命令/工具在入口 JS 里注册）。

---

## 3. 运行时（前端）

冻结模块与职责（文件路径是实现契约的一部分）：

| 文件 | 职责 |
|---|---|
| `src/plugins/types.ts` | 本文 §1/§2/§4 的 TypeScript 类型（冻结） |
| `src/plugins/manifest.ts` | `validatePluginManifest(raw): { ok: true; manifest } \| { ok: false; errors: string[] }` |
| `src/plugins/registry.ts` | 内置插件注册表：`registerBuiltin(plugin)`、`listPlugins()`、`getPlugin(id)`、按贡献派生导航/设置/命令/工具视图 |
| `src/plugins/builtin/index.ts` | 19 个内置面板插件清单（manifest + lazy loader）+ 注册 |
| `src/plugins/icons.ts` | 图标名 → `LucideIcon` 映射（含 19 个内置图标 + 兜底 `Puzzle`） |
| `src/stores/usePluginRuntimeStore.ts` | 运行时状态：已启用表、每插件状态 `idle \| loading \| active \| failed \| pending-restart`、错误；`enable(id)` / `disable(id)` / `loadEnabledAtStartup()` |
| `src/lib/reports.ts` | 报告文件读写 + 轮转（见 §5） |

状态语义：

- **启用（热开启优先）**：`enable(id)` → 动态 import 入口（`loadPanel`/`loadSettingsPage`）→ 成功：status=`active`；失败：status=`failed`，toast「开启失败」，写一条 `plugin-hot-start` 报告（含 stage 与 message），UI 标 `pending-restart` 并提供「重启启用」按钮 → **用户点了才** `invoke("restart_app")`。
- **停用**：`disable(id)` → 从导航/设置/命令面板/工具注册表摘除，status=`idle`，写 `app_plugins_enabled_v1[id] = false`。
- **冷开启**：应用启动时 `loadEnabledAtStartup()` 按启用表加载（builtin 的 manifest 同步可用；只在真正需要时再 import 组件）。启动阶段单插件加载失败：写一条 `plugin-load-error` 报告，不影响其它插件与启动流程。
- **面板渲染**：`PanelHost` 只渲染 `enabled && status !== "failed" && status !== "pending-restart"` 的面板；当前 `nav_panel` 被停用时回退到 `dashboard`（若不可用则取第一个可用面板）。
- **StrictMode**：所有加载/上报必须幂等（同一插件并发 enable 只触发一次加载）。

---

## 4. 四类扩展点

### 4.1 面板
- 贡献：`manifest.panel` + `loadPanel()`。
- 导航数据源统一改为 registry 派生：原 `src/router/routes.ts` 继续导出 `ROUTES` / `SIDEBAR_GROUPS` / `SHORTCUTS` / `isPanelId` / `DEFAULT_PANEL` 等名字，但值由 registry 计算（保持下游与测试的名字兼容）；`PanelId` 类型为 `string`；`isPanelId` 校验是否为**已注册**面板 id，是否可用另由 `isPanelAvailable(id)`（已注册 + 启用 + 状态非 failed/pending-restart）判断。
- `PanelHost` 由 registry 查 lazy 组件渲染，保留每面板独立 ErrorBoundary + Suspense。
- 19 个内置面板默认 scope = `{ level: "top", top: category }`；`category` 按计划书 §2.1：工作=`dashboard,chat,team,translate,draw,knowledge,skills,memory,mcp,plugins,presets,models,settings`；娱乐=`roleplay,simulate,search,games,characters,lorebook`（`search` 为阶段 3 新增，搜索聚合面板，见 `docs/search-aggregation-contract.md`；`games` 为阶段 4b 新增，小游戏面板，见 `docs/games-contract.md`；原 17 个为阶段 1 清单）。

### 4.2 设置页
- 贡献：`manifest.settingsPage` + `loadSettingsPage()`。
- `settings-index.ts` 的页签与搜索项由「内置静态 6 页 + registry 中启用插件的设置页」合成；`SettingsPanel` 按注册表渲染页签，不再硬编码条件分支。

### 4.3 命令
- 贡献：`manifest.commands`。
- `CommandPalette` 的 action 来源 = 内置 action（现有的新建会话/搜索/切换模型等）+ registry 中启用插件的命令（`run(ctx)`，`ctx.navigate` 走 `useNavStore`）。

### 4.4 模型工具
- 贡献：`manifest.tools`；注册表暴露 `listPluginTools()` / `callPluginTool(name, args)`（name = `${pluginId}/${tool}`）。
- 聊天管线接入（阶段 1 内完成）：
  1. 技能绑定工具 `tools_json` 增加 `plugin/<pluginId>/<tool>` 形式，发送前按现有 MCP 技能工具同一路径执行，结果注入 systemPrompt；
  2. 斜杠命令 `/tool <pluginId>/<tool> [json args]` 手动调用。
- 主聊天无原生 function calling（现状），不新增 Rust tools 协议。

---

## 5. 报告文件（阶段 1 先落 2 类，阶段 2 补齐 4 类 + 设置 UI）

- 根目录默认：`%APPDATA%/com.my-chat/reports/`（`get_app_dir` + `/reports`）。阶段 2 加设置项 `report_dir` 可改。
- 子目录（类别 slug）：
  - `plugin-hot-start/` — 插件热开启失败（阶段 1）
  - `plugin-load-error/` — 插件加载错误（阶段 1）
  - `baseline/` — 基准测试（阶段 2）
  - `plugin-mode-changes/` — 插件模式改动记录（阶段 2）
- 文件名：`<epoch_ms>-<pluginId>.json`；内容：
  ```json
  { "time": 1767..., "category": "plugin-hot-start", "pluginId": "x", "phase": "hot|cold", "stage": "import|activate|validate|startup", "message": "...", "stack": "..." }
  ```
- 保留份数：每类默认 **20**（设置键 `report_keep_<category>` 在阶段 2 接上设置 UI 后生效；阶段 1 固定 20 常量），写入后按文件名时间升序删超出最旧。
- 写入走现有 fs IPC（`write_file` / `list_dir` / `delete_item`），不新增 Rust 命令。
- **新增 Rust 命令**：`restart_app()`（无参，重启应用；`main.rs` 注册 + `src/lib/ipc` wrapper，过 audit contract）。

---

## 6. 内置 19 面板插件清单（冻结）

| id | category | 过渡 group | shortcut | 入口（lazy） |
|---|---|---|---|---|
| dashboard | work | 概览 | — | `src/components/panels/DashboardPanel.tsx` |
| chat | work | 工作 | Ctrl+1 | `src/components/chat/ChatView.tsx` |
| team | work | 工作 | Ctrl+2 | `src/workspaces/TeamWorkspace.tsx` |
| translate | work | 工作 | Ctrl+3 | `src/components/panels/TranslatePanel.tsx` |
| draw | work | 工作 | Ctrl+4 | `src/components/panels/DrawPanel.tsx` |
| roleplay | entertain | 创作 | Ctrl+5 | `src/components/panels/RoleplayPanel.tsx` |
| simulate | entertain | 创作 | Ctrl+6 | `src/components/panels/SimulatePanel.tsx` |
| search | entertain | 创作 | — | `src/components/panels/SearchPanel.tsx`（labelKey=`search.title`） |
| games | entertain | 创作 | — | `src/components/panels/GamesPanel.tsx`（labelKey=`games.title`） |
| characters | entertain | 资源 | — | `src/components/panels/CharactersPanel.tsx` |
| lorebook | entertain | 资源 | — | `src/components/panels/LorebookPanel.tsx` |
| knowledge | work | 资源 | — | `src/components/panels/KnowledgePanel.tsx` |
| skills | work | 资源 | — | `src/components/panels/SkillsPanel.tsx` |
| memory | work | 资源 | — | `src/components/panels/MemoryPanel.tsx` |
| mcp | work | 工具 | — | `src/components/panels/McpPanel.tsx` |
| plugins | work | 工具 | — | `src/components/panels/PluginsPanel.tsx` |
| presets | work | 工具 | — | `src/components/panels/PresetsPanel.tsx` |
| models | work | 系统 | Ctrl+7 | `src/components/panels/ModelsPanel.tsx` |
| settings | work | 系统 | Ctrl+, | `src/components/panels/SettingsPanel.tsx` |

- `labelKey` / `legacyView` 沿用 `src/router/routes.ts` 现值（i18n key 不变）；阶段 3 新增的 `search` 用 `search.title`（`src/lib/i18n/search.ts`，zh「搜索」/ en「Search」；不要复用 `nav.search`——那是 Topbar 全局搜索按钮的「搜索或跳转」）。
- 内置插件在 Plugins 面板列出并可开关；关闭任意内置面板 = 该面板从侧栏/导航/快捷键/命令面板消失。

---

## 7. 兼容与禁止项

- 不动 `src/plugin/*`、`usePluginStore`、`plugins` sled 表、legacy localStorage 键与 `plugin_*` IPC 语义。
- `PanelId` 类型来自 registry 的字符串集合；`src/router/routes.ts` 保留同名导出名，下游 `router/*`、`layout/*`、`hooks/useKeyboardShortcuts` 改为消费 registry。
- `scripts/ui-contract.mjs` 改写为校验内置插件清单（19 面板 id 唯一、6 组覆盖、8 快捷键、labelKey 在 i18n 中存在、PanelHost 无静态面板列表）。
- 禁止循环依赖：`src/plugins/registry.ts` 只存 loader 函数，不直接 import 任何面板组件。
- 文案：新 UI 一律 i18n key（`src/lib/i18n/*`），现有 key 不删不改名。

---

## 8. 阶段 1 暂不做（后续波次/阶段）

- 工作/娱乐 双总功能 + 通用程度设置 UI 的壳改造（manifest 字段本阶段落好，壳切换单独波次）
- `user` 外部插件目录扫描/热加载实现、`.mychat-plugin` zip 导入导出、权限声明执行、调试面板、新建向导（§5-2，后续波次）
- 报告设置 UI、`report_dir` 修改、基准测试/插件模式改动记录两类报告（阶段 2）
