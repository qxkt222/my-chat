# 分类壳契约（阶段 4a 冻结）

> 日期：2026-12-18
> 对应计划书：`docs/PLAN-big-update-2026-12-18.md` §2.1（总功能分类 + 通用程度）
> 前置契约：`docs/plugin-runtime-contract.md`（manifest v2 的 `category` / `scope` 字段已冻结，本契约消费它们）
> 状态：**已冻结**（模块路径、localStorage 键、store 动作名、i18n key、DOM 测试锚点以此为准；实现中必须改的先改本文再改代码）

---

## 0. 范围与用户确认的落法

用户确认的落法（原话「对，照这个做」）：

- 侧栏顶部 **[工作 | 娱乐]** 总功能切换；
- 总功能下放 **子功能按钮列表**（现 18 个内置面板 + 新 `games` 共 19 个，面板即子功能）；
- 每个子功能旁有 **⚙** → 进入「**子功能设置**」→ 选通用程度 3 级；
- **全通用**：任何总功能下的子功能都可用 → **两边都出现**（两个总功能的顶层列表都列出）；
- **子通用**：挂一个总功能 → 该总功能下所有子功能可用 → 只在所选总功能的顶层列表出现；
- **专用**：挂某总功能下的某子功能 → 只有该子功能可用 → **只在指定子功能下作为附加条目出现**（缩进挂在父项下面）；
- 面板归类（默认值，来自 manifest）：工作 13 = `dashboard, chat, team, translate, draw, knowledge, skills, memory, mcp, plugins, presets, models, settings`；娱乐 = `roleplay, simulate, search, games, characters, lorebook`（`games` 为阶段 4b 新增，见 `docs/games-contract.md`）。

本契约把侧栏从「6 组（概览/工作/创作/资源/工具/系统）」**替换**为上述分类壳：

- manifest 的 `panel.group` 字段与 `routes.ts` 的 `PanelGroup` / `SIDEBAR_GROUPS` / `groupLabels.ts` **保留导出与校验**（过渡兼容，`routes.test.ts` 原有 6 组断言不删），但 **Sidebar / Topbar 不再消费分组**；
- `route.category` / `route.scope` 从 manifest 派生，成为分类壳唯一数据源。

不在本契约：小游戏本体（见 `games-contract.md`）、插件开关语义（不变）、`user` 外部插件（阶段 6）。

---

## 1. 数据模型（`src/lib/category-shell.ts`，新，纯函数 + localStorage）

```ts
import type { PluginScope, TopCategory } from "@/plugins/types";

/** 用户覆盖的通用程度：panelId → PluginScope（缺省 = manifest.scope） */
export type ScopeOverrides = Record<string, PluginScope>;

export interface CategoryShellPersist {
  top?: TopCategory;          // 上次停留的总功能
  scopes?: ScopeOverrides;    // 用户改过的通用程度
}

export const CATEGORY_SHELL_KEY = "category_shell_v1"; // localStorage，JSON，容错：坏数据当空

/** 默认 scope 归一：缺 scope 时 { level: "top", top: category } */
export function getDefaultScope(manifestScope: PluginScope | undefined, category: TopCategory): PluginScope;

/** 校验 scope 结构（格式合法 + panel 级指向已注册面板且不能是自己）；不合法返回错误串 */
export function validateScope(scope: PluginScope, panelId: string, panelIds: readonly string[]): string | null;

/** 读/写 localStorage（坏 JSON、非法项静默丢弃；写失败不抛） */
export function readCategoryShell(): CategoryShellPersist;
export function writeCategoryShell(data: CategoryShellPersist): void;

/** 有效 scope：override 合法（validateScope 通过）则用 override，否则默认 */
export function resolveEffectiveScope(
  panelId: string,
  manifestScope: PluginScope | undefined,
  category: TopCategory,
  overrides: ScopeOverrides,
  panelIds: readonly string[]
): PluginScope;

/** 某总功能顶层列表（已按注册顺序排好、已过滤不可用）：global 或 (top === 该总功能) */
export function listTopPanels(
  panels: readonly { id: string; category: TopCategory; scope: PluginScope }[],
  top: TopCategory,
  isAvailable: (id: string) => boolean
): string[];

/** 附加到某父面板的专用面板（scope.level==="panel" && scope.top===top && scope.panel===parentId） */
export function listAttachedPanels(
  panels: readonly { id: string; category: TopCategory; scope: PluginScope }[],
  parentId: string,
  top: TopCategory,
  isAvailable: (id: string) => boolean
): string[];

/** 专用可选的「该总功能下的子功能」= manifest.category === top 且 id !== panelId（注册顺序，不受覆盖影响） */
export function listSubfeatureCandidates(
  panels: readonly { id: string; category: TopCategory }[],
  top: TopCategory,
  excludeId: string
): string[];

/** 导航到 panel 时应切到的总功能：scope.level 为 top/panel → scope.top；global → 保持 currentTop */
export function topForPanel(scope: PluginScope, currentTop: TopCategory): TopCategory;

/** 当前面板是否在 top 下可见（顶层或附加） */
export function isPanelVisibleInTop(scope: PluginScope, top: TopCategory, currentPanelVisibleCheck...): boolean
// 具体签名由实现定，语义：global 恒真；top → scope.top === top；panel → scope.top === top
```

派生规则（写死）：

1. 顶层列表顺序 = 注册顺序（`ROUTES` 键序），不重排；`global` 面板同时出现在两个总功能的顶层列表。
2. 附加条目仅当 **父面板 X 属于当前总功能顶层列表且可用** 时渲染；显示条件：`X === 当前激活面板` 或 `当前激活面板是 X 的附加条目`。
3. 「该总功能下的子功能」候选（供「专用」下拉）以 manifest 默认 `category` 为准，与用户覆盖无关，避免循环依赖；排除自己。
4. 改覆盖后不删除任何面板；仅改变它在侧栏的出现位置。

---

## 2. Store（`src/stores/useCategoryShellStore.ts`，新，zustand）

```ts
interface CategoryShellState {
  top: TopCategory;                      // 当前总功能，默认 "work"
  overrides: ScopeOverrides;             // 用户覆盖
  loaded: boolean;                       // init() 完成
  init: () => void;                      // 读 localStorage + 与当前 nav.panel 同步 top（panel 的 scope 为 top/panel 时以它为准）
  setTop: (top: TopCategory) => void;    // 持久化 top；若当前 panel 在新总功能不可见 → navigate(该总功能第一个可用的顶层面板)；没有可用则只切 top
  setScope: (panelId: string, scope: PluginScope) => void; // 校验失败返回（不写）；写入 overrides + 持久化；top 同步到 panel 的新 scope（global 保持）
  resetScope: (panelId: string) => void; // 删 override（恢复默认 scope）；同步 top 同上
  getEffectiveScope: (panelId: string) => PluginScope; // 便捷查询（基于 ROUTES + overrides）
}
```

联动：

- 模块级订阅 `useNavStore`（仿 `useNavStore` 订阅 `usePluginRuntimeStore` 的写法）：`panel` 变化时 `top = topForPanel(effectiveScope(panel), top)` 并持久化。导航到娱乐面板（含快捷键 Ctrl+5/6、hash 深链、命令面板）自动切到「娱乐」。
- 初始 `top`：`init()` 前按 `readCategoryShell().top ?? effectiveScope(nav.panel).top ?? "work"`；`init()` 在 `App.tsx` bootstrap 的 `Promise.all` 里同步调用（`useCategoryShellStore.getState().init()`），失败不阻塞。
- 模块级测试钩子：`__resetCategoryShellForTests()`（清 localStorage + 状态复原），写测试时用。
- 不新增 Rust 命令、不新增设置键（全在 localStorage）。

---

## 3. `routes.ts` 变更

- `RouteDef` 增加 `category: TopCategory`、`scope: PluginScope`（`buildRoutes` 从 manifest 取：`category: plugin.manifest.category`，`scope: normalizeScope(plugin.manifest.scope, category)`）。
- 保留现有全部导出（`ROUTES` / `SIDEBAR_GROUPS` / `SHORTCUTS` / `PANEL_TO_VIEW` / `VIEW_TO_PANEL` / `isPanelId` / `isPanelAvailable` / `usePanelRuntime` / `getAvailablePanelIds` / `resolveFallbackPanel`）；`SIDEBAR_GROUPS` 仅作过渡兼容，新 UI 不消费。
- 新增导出：
  - `export const CATEGORY_ORDER: readonly TopCategory[] = ["work", "entertain"];`
  - `export function listPanelsByCategory(category: TopCategory): PanelId[];`（manifest.category === category，注册顺序）
  - `export function listPanelsByTopScope(top: TopCategory): PanelId[];`（默认 scope：category===top 的内置面板）

---

## 4. i18n（`src/lib/i18n/category.ts` 新分片，`i18n/index.ts` 合并）

必须定义的 key（zh / en）：

| key | zh | en |
|---|---|---|
| `category.work` | 工作 | Work |
| `category.entertain` | 娱乐 | Entertainment |
| `category.navLabel` | 总功能导航 | Top function navigation |
| `category.topSwitchAria` | 切换总功能 | Switch top function |
| `category.settingsTitle` | 子功能设置 | Sub-feature settings |
| `category.settingsFor` | {name} 设置 | {name} settings |
| `category.scopeLabel` | 通用程度 | Availability scope |
| `category.scope.global` | 全通用 | Global |
| `category.scope.globalHint` | 任何总功能下的子功能都可用，两边都出现 | Available under every top function, shown in both |
| `category.scope.top` | 子通用 | Top-wide |
| `category.scope.topHint` | 在所选总功能的所有子功能下可用 | Available across the chosen top function |
| `category.scope.panel` | 专用 | Dedicated |
| `category.scope.panelHint` | 仅在所选总功能的所选子功能下作为附加条目出现 | Shown only under the chosen sub-feature |
| `category.scope.topField` | 所属总功能 | Top function |
| `category.scope.panelField` | 所属子功能 | Sub-feature |
| `category.scope.noSubfeature` | 该总功能下没有可选的子功能 | No selectable sub-feature under this top function |
| `category.save` | 保存 | Save |
| `category.cancel` | 取消 | Cancel |
| `category.reset` | 恢复默认 | Reset to default |
| `category.empty` | 当前总功能下暂无可用子功能 | No available sub-features under this top function |
| `category.savedToast` | 已更新「{name}」的通用程度 | Updated availability scope of "{name}" |
| `category.resetToast` | 已恢复「{name}」的默认通用程度 | Reset "{name}" to default scope |

`nav.group.*`（shell.ts）现有 key 保留不动。

---

## 5. UI

### 5.1 `src/components/layout/Sidebar.tsx`（重写）

- 顶部总功能切换（非折叠时完整双按钮，折叠时两枚图标按钮）：
  - `role="tablist"` + `aria-label={t("category.topSwitchAria")}`；两个 `role="tab"` 按钮 `data-testid="sidebar-top-work"` / `"sidebar-top-entertain"`，`aria-selected`，文案 `t("category.work")` / `t("category.entertain")`；点击 → `setTop(top)`。
- 子功能列表（`<nav aria-label={t("category.navLabel")}>`）：
  - 顶层项：`<a href={buildHash(id)} data-panel={id} data-active={...} aria-current>`，内容 = 图标 + 文案（`t(route.labelKey)`）+（team 运行时）徽标；右侧 ⚙ 按钮 `type="button" data-testid={`subfeature-settings-${id}`} aria-label={t("category.settingsFor", { name: t(route.labelKey) })}`，点击（stopPropagation）打开 `SubfeatureSettingsDialog(panelId=id)`。
  - 附加条目（专用）：渲染在父项 `<li>` 内的嵌套 `<ul>`，`data-attached="true"`，同样含 ⚙；只有满足 §1 规则 2 时出现。
  - 折叠时：隐藏文字与 ⚙（只显示图标与 title）；总功能切换改为两枚 `IconButton`（`Briefcase` / `Gamepad2`），`data-testid` 不变。
  - 过滤：不可用面板（停用 / failed / pending-restart）不进列表；顶层为空显示 `t("category.empty")`。
  - 保留底部折叠按钮与 `sidebar_collapsed` 持久化语义；`data-testid="app-sidebar"`、`data-collapsed` 保留。
- 组件内部 state：`settingsPanelId: string | null`（打开对话框）。

### 5.2 `src/components/layout/SubfeatureSettingsDialog.tsx`（新，named export）

- Props：`{ panelId: string | null; onClose: () => void }`；`panelId === null` 时不渲染。
- 基于 `Dialog`（`open`、`title={t("category.settingsTitle")}` + 面板名 subtitle、`footer` 放按钮、`closeLabel={t("category.cancel")}`）。
- 内容：
  - 3 个单选（原生 `<input type="radio" name="scope-level">`，`data-testid="scope-radio-global|top|panel"`）+ 对应 hint；
  - 选「子通用」→ `Select` 总功能（`data-testid="scope-top-select"`，选项 工作/娱乐）；
  - 选「专用」→ `Select` 总功能 + `Select` 子功能（`data-testid="scope-subfeature-select"`，选项来自 `listSubfeatureCandidates(panels, top, panelId)`；切换总功能时子功能重置为该总功能第一个候选）；候选为空 → 提示 `t("category.scope.noSubfeature")` 且保存禁用；
  - 按钮：保存（primary，`data-testid="scope-save"`）→ `setScope(panelId, scope)` → `showToast("success", t("category.savedToast", { name }))` → `onClose()`；取消；有 override 时「恢复默认」（`data-testid="scope-reset"`）→ `resetScope` → toast `category.resetToast` → `onClose()`。
- 初始值 = 当前有效 scope；对 global 选「子通用」时总功能默认当前 top。

### 5.3 `src/components/layout/Topbar.tsx`

- 面包屑改为：`[总功能名] › [子功能名]`；专用面板为 `[总功能名] › [父面板名] › [当前面板名]`。
  - 第一段 `href = buildHash(该总功能顶层第一个可用面板 ?? resolveFallbackPanel())`；
  - 第二/三段纯文本（与现有 Breadcrumb 用法一致）。
- 文案 `t("category.work")` / `t("category.entertain")`；不再 import `SIDEBAR_GROUPS` / `GROUP_LABEL_KEY`；其余（搜索、模型选择、模式徽标、主题、设置）不变。

---

## 6. `scripts/ui-contract.mjs`（分类壳部分；games 的 19 面板同步在阶段 4b）

- 保留 6 组（manifest `panel.group` 过渡字段）校验不变。
- 新增「分类壳」检查：
  - `src/lib/category-shell.ts` 存在，含 `CATEGORY_SHELL_KEY` 与 `listTopPanels`、`validateScope`、`resolveEffectiveScope` 导出；
  - `src/components/layout/Sidebar.tsx` 不再出现 `SIDEBAR_GROUPS` / `GROUP_LABEL_KEY`，且引用 `useCategoryShellStore`、包含 `category.work` 与 `category.entertain`；
  - `src/components/layout/SubfeatureSettingsDialog.tsx` 存在且引用 `setScope`；
  - `src/components/layout/Topbar.tsx` 不再出现 `SIDEBAR_GROUPS` / `GROUP_LABEL_KEY`；
  - `src/router/routes.ts` 的 `buildRoutes` 含 `category:` 与 `scope:` 派生。
- 输出行更新为 `分类壳：2 总功能（工作 / 娱乐）`。

---

## 7. 测试（新增/改写）

- `src/lib/category-shell.test.ts`（新）：默认 scope 归一；validateScope 各分支（global / top 缺 top / panel 缺 panel / panel 指向未注册 / panel 指向自己 / 合法）；resolveEffectiveScope（无覆盖 / 合法覆盖 / 非法覆盖回退默认）；listTopPanels（work 13 / entertain 6 含 games；global 两边都在；不可用过滤；顺序 = 注册顺序）；listAttachedPanels；listSubfeatureCandidates（排除自己 / 按 category / 不受覆盖影响）；topForPanel；read/write 容错（坏 JSON、非法项）。
- `src/stores/useCategoryShellStore.test.ts`（新）：init 恢复 top 与 overrides；setTop 切总功能并写 localStorage、当前 panel 不可见时导航到第一个可用面板、无可用时只切 top；setScope 校验失败不写、合法写入、global 保持 top、top/panel 同步 top；resetScope 恢复默认；navigate 到娱乐面板自动切 top（订阅生效）；`__resetCategoryShellForTests`。
- `src/components/layout/SubfeatureSettingsDialog.test.tsx`（新）：打开/关闭、初始值回显、切换 radio 显示对应下拉、专用候选为空禁用保存、切换总功能重置子功能、保存调 setScope + toast、恢复默认调 resetScope。
- `src/components/layout/Sidebar.test.tsx`（重写）：默认「工作」tab 选中 + 13 个顶层项（+ games 后 work 仍 13）；切「娱乐」→ 6 个娱乐项；全通用覆盖 → 两个总功能顶层都能看到；专用覆盖 → 只在父面板激活（或自身激活）时以 `data-attached="true"` 出现；⚙ 打开对话框；停用/failed 过滤；team 徽标；折叠持久化（`sidebar_collapsed`），折叠隐藏文字与 ⚙；点击导航写 hash。
- `src/router/routes.test.ts`：18→19（阶段 4b）；新增 category/scope 断言：每条路由 `category ∈ {work, entertain}`、默认 `scope = { level: "top", top: category }`、`listPanelsByCategory("work")` 13 个 / `("entertain")` 6 个（含 games）。
- `src/components/layout/Topbar.test.tsx`：面包屑断言从 `nav.group.work` 改为 `category.work` / `category.entertain`；专用面板三段式；组链接改指该总功能第一个可用面板。
- `src/components/layout/AppShell.test.tsx`：不变（若断言分组文案则同步）。

---

## 8. 文件 / 所有权（波次）

| 波次 | 文件（只动这些） |
|---|---|
| W4-CS-A（基础） | `src/lib/category-shell.ts`(新)+test、`src/stores/useCategoryShellStore.ts`(新)+test、`src/lib/i18n/category.ts`(新)、`src/lib/i18n/index.ts` |
| W4-CS-B（UI） | `src/router/routes.ts`、`src/router/routes.test.ts`、`src/components/layout/Sidebar.tsx`+`Sidebar.test.tsx`、`src/components/layout/SubfeatureSettingsDialog.tsx`(新)+test、`src/components/layout/Topbar.tsx`+`Topbar.test.tsx`、`src/App.tsx`（bootstrap 里 `useCategoryShellStore.getState().init()`；如 App.test 受影响一并改 `src/App.test.tsx`）、`scripts/ui-contract.mjs` |

依赖：W4-CS-B 依赖 W4-CS-A 的导出名（本文冻结）。后续 W4-G-REG 注册 `games` 面板时同步 18→19（`panels.json` / `builtin/index.ts` / `icons.ts` / `ui-contract.mjs` / 相关测试）。
