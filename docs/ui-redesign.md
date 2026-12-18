# my-chat UI 重设计总纲

> 状态：待用户审阅（2026-12-06）
> 范围：信息架构 + 视觉系统 + 组件库 + 导航状态层 + 全功能域改造
> 参考：`rwmod/frontend` 的 token/侧栏/面板范式；蓝白配色沿用 my-chat 现有规范

---

## 0. 一句话

功能已经够用（89 个 Tauri command），缺的是**壳、统一、收口**：
把「深蓝工具条 + 会话列表」的老 IDE 壳，换成「分组侧栏 + 面板 + 工作台」的蓝白极简系统；
把散落在各处的半成品收口成可用功能。

**完成标准**：每批交付 = 八项门禁全绿 + 1024×768 真机可用 + 无新增 P0/P1。

---

## 1. 设计原则

1. **一个导航源**：侧栏 + 路由表是唯一入口，设置不再是一个塞满 20 个 tab 的弹窗。
2. **面板即页面**：每个功能域是一个面板，有标题、面包屑、可深链的 hash。
3. **token 驱动**：新代码不写字面颜色/字号/间距，一律走 CSS 变量与组件库。
4. **空/错/载三态齐全**：任何列表、任何异步动作，三态缺一不可。
5. **删要有确认，改要有反馈**：破坏性操作一律 `askConfirm`，异步动作一律 toast 或内联状态。
6. **窄屏可用**：1024×768 是硬底线，侧栏与会话列表在窄屏可折叠。

---

## 2. 信息架构

```
概览   工作台
工作   对话 · 团队 · 翻译 · 绘图
创作   角色扮演 · 推演
资源   角色卡 · 世界书 · 知识库 · 技能 · 记忆
工具   MCP · 插件 · 预设
系统   模型与服务商 · 设置
```

### 2.1 面板清单

| panel id | 名称 | 组 | 图标（lucide） | 快捷键 | 旧入口 |
|---|---|---|---|---|---|
| `dashboard` | 工作台 | 概览 | LayoutDashboard | — | 无（新增） |
| `chat` | 对话 | 工作 | MessageSquare | Ctrl+1 | Header「对话」 |
| `team` | 团队 | 工作 | Users | Ctrl+2 | Header「团队」 |
| `translate` | 翻译 | 工作 | Languages | Ctrl+3 | Header「翻译」 |
| `draw` | 绘图 | 工作 | Palette | Ctrl+4 | Header「绘图」 |
| `roleplay` | 角色扮演 | 创作 | Martini | Ctrl+5 | 酒馆 → RP |
| `simulate` | 推演 | 创作 | Dices | Ctrl+6 | 酒馆 → 推演 |
| `characters` | 角色卡 | 资源 | UserRound | — | 设置 → 角色 |
| `lorebook` | 世界书 | 资源 | BookOpen | — | 设置 → 世界书 |
| `knowledge` | 知识库 | 资源 | Library | — | 设置 → 知识库 |
| `skills` | 技能 | 资源 | Sparkles | — | 设置 → 技能 |
| `memory` | 记忆 | 资源 | Brain | — | 设置 → 记忆 |
| `mcp` | MCP | 工具 | Plug | — | 设置 → MCP |
| `plugins` | 插件 | 工具 | Puzzle | — | 设置 → 插件 |
| `presets` | 预设 | 工具 | SlidersHorizontal | — | 设置 → 预设 |
| `models` | 模型与服务商 | 系统 | Server | Ctrl+7 | 设置 → 模型 |
| `settings` | 设置 | 系统 | Settings | Ctrl+, | Header 齿轮 |

> 17 个面板。快捷键 Ctrl+1..7 冻结，不再随侧栏顺序变化。

### 2.2 删除的概念

- **`AppMode`（工作/酒馆）不再是一个顶层切换**。角色扮演与推演就是 `创作` 组下的两个面板。
- 会话隔离改为**数据分组**（conversation.scope = `work` / `tavern`），导航层不再分叉。
- `workSubMode`（对话/工作）不再过滤侧栏会话；能力差异由面板内的模式开关显式表达。
- 设置弹窗 `SettingsDialog` 退役，改为 `settings` 面板 + `models` 面板。
- 顶部 `TabBar`（会话标签）保留在 `chat` 面板内部，不升级为全局导航。

---

## 3. 路由与状态层

### 3.1 hash 路由（无新依赖）

```
#/dashboard
#/chat
#/chat?conv=<id>
#/team?team=<id>
#/settings?tab=appearance
```

- 新增 `src/router/routes.ts`：路由表、分组表、快捷键表（照 rwmod 的 `router/routes.ts`）。
- 新增 `src/router/hashRouter.ts`：约 80 行，解析/监听 `hashchange`、`navigate(panel, params)`。
- 新增 `src/router/PanelHost.tsx`：按 `panel` 渲染对应面板，统一包 `<ErrorBoundary>`。
- `useViewStore` 保留一个**薄适配层**，内部写 `navigate()`，供未迁移的调用点过渡；B2 结束后删除。

### 3.2 状态收敛

| 现状 | 之后 |
|---|---|
| `useViewStore.view: ViewMode` | `useNavStore.panel: PanelId` |
| `useAppModeStore.mode` | 删除；会话带 `scope` 字段 |
| `useAppModeStore.tavernSubMode` | 删除；`roleplay` / `simulate` 是两个 panel |
| `useAppModeStore.workSubMode` | 降为 `chat` 面板内的显式开关，不再过滤侧栏 |
| `App.tsx settingsOpen` | 删除；设置是 `settings` 面板 |
| Header 的 remount key | 删除；设置面板内部按 tab 切子路由 |

### 3.3 面包屑

Topbar 显示：`品牌 / 组 / 面板`。点击组回到该组第一个面板。设置面板内部再显示二级 tab。

---

## 4. 布局骨架

```
┌──────────────────────────────────────────────────────────────┐
│ Topbar 52px 白底：品牌 · 面包屑 · [全局搜索 Ctrl+K] · 模型 · 主题 · 任务 │
├────────────┬─────────────────────────────────────────────────┤
│ Sidebar    │  Panel                                          │
│ 208px      │  ┌ panel__head：标题 + 副标题 + 右侧动作 ┐        │
│ 可折叠 52px │  ├ panel__body：内容                     ┤        │
│            │  └───────────────────────────────────────┘        │
├────────────┴─────────────────────────────────────────────────┤
│ StatusBar 36px 浅色：状态灯 · 当前面板 · 运行中任务 · 快捷键提示      │
└──────────────────────────────────────────────────────────────┘
```

### 4.1 Topbar

- 左：品牌（小方块 + 名称）、面包屑。
- 中：全局搜索入口（点击或 Ctrl+K 打开命令面板）。
- 右：当前模型选择器（只在 `chat` / `team` / `roleplay` 显示）、运行中任务指示、主题切换、设置齿轮。
- 白底，底部 1px `--line`。

### 4.2 Sidebar

- 六组，组标题为 `11px` 大写字距 `--text-mute`。
- 每项：图标 + 标签 + 可选徽标（如团队运行中数量、MCP 已连接数）。
- 激活态：`--blue-50` 底 + `--blue` 左 2px 条 + `--blue-600` 文字。
- 底部：折叠按钮（`52px` 窄条只留图标）。
- 真实 `<a href="#/panel">`，支持中键/深链。

### 4.3 StatusBar

浅色 `--surface`，36px。左：状态点（就绪绿 / 运行蓝）+ 当前面板；中：运行中任务（团队 run、绘图、翻译）；右：`Ctrl+K 命令面板` 提示。

### 4.4 面板内部布局

| 面板 | 内部布局 |
|---|---|
| `chat` | 三段式会话列表（240px，可折叠）+ 消息区；TabBar 在消息区顶部 |
| `team` | 团队列表（200px）+ 子体/配置（240px）+ 消息区 |
| `translate` | 源/目标双栏 + 底部动作条 |
| `draw` | 参数侧栏（260px）+ 画布/结果区 |
| `roleplay` / `simulate` | 角色/世界书面板（240px，可折叠）+ 主对话区 |
| 资源类 | 单栏列表 + 右侧详情抽屉（可选） |
| 工具类 | 单栏列表 + 详情抽屉 |
| `settings` | 二级导航（160px）+ 表单区 |

---

## 5. 设计 token

新建 `src/styles/tokens.css`，内容照抄 `rwmod/frontend/src/styles/tokens.css`（蓝白极简系统），并做两点适配：

1. `--blue-500: #1a6fb5` 与现有 `--primary: 207 75% 41%` 同值，保留 HSL 变量给 Tailwind 过渡，新增十六进制变量给新代码。
2. 增加 `--topbar-h: 52px`、`--sidebar-w: 208px`、`--sidebar-w-collapsed: 52px`、`--status-h: 36px`。

### 5.1 必须遵守

- 新代码禁止写 `#1A6FB5`、`#2C3E50`、`bg-white`、`text-xs` 这类字面量；用组件库或 token。
- 旧代码在所属面板改造时同步替换，不单独做一轮全仓替换。

### 5.2 深色主题

沿用 rwmod 的 `:root[data-theme="dark"]` 映射，但 my-chat 现在用 `.dark` class。保留 `.dark` 选择器，内部映射同一套值。

---

## 6. 组件库

新增 `src/components/ui/` 下以下组件。**接口先冻结**，各面板只消费不改。

| 组件 | 关键 props | 说明 |
|---|---|---|
| `Button` | `variant: primary \| ghost \| danger \| accent`、`size: sm \| md`、`loading`、`icon` | 替代所有内联按钮样式 |
| `IconButton` | `icon`、`label`（必填，给 a11y）、`size` | 工具栏按钮 |
| `Input` / `Textarea` | `invalid`、`hint` | 统一边框/焦点环 |
| `Select` | `options`、`value`、`onChange` | 替代原生 select 的样式分叉 |
| `Checkbox` / `Switch` | `checked`、`onChange`、`label` | 开关与勾选 |
| `Card` / `SectionCard` | `title`、`actions`、`children` | 统一白卡片 |
| `Panel` | `title`、`subtitle`、`actions`、`children` | 面板外壳 |
| `Dialog` | `open`、`onClose`、`title`、`footer`、`width` | 焦点陷阱 + Esc 关闭 |
| `ConfirmDialog` | 已有 `askConfirm` | 保留，统一改样式 |
| `EmptyState` | `icon`、`title`、`description`、`action` | 空态 |
| `ErrorState` | `message`、`onRetry` | 错态 |
| `LoadingState` / `Skeleton` | `message` / `rows` | 载态 |
| `ListRow` | `leading`、`title`、`meta`、`actions`、`active` | 资源列表行 |
| `ActivityRow` | `status`、`name`、`time` | 工作台/日志行 |
| `Badge` / `StatusDot` | `tone: neutral \| blue \| success \| warning \| danger` | 徽标/状态点 |
| `Tabs` | `items`、`value`、`onChange` | 分段切换 |
| `Breadcrumb` | `items` | Topbar 用 |
| `SearchInput` | `value`、`onChange`、`placeholder` | 带清除按钮 |
| `Tooltip` | `content` | 轻量提示 |

已有组件（`Toast`、`ConfirmDialog`、`CommandPalette`）保留 API，重做内部样式与深色适配。

### 6.1 测试约定

组件库每个组件至少一个测试：渲染 + 关键交互。容器级测试只测行为，不绑 DOM 结构。

---

## 7. 功能域改造

### 7.1 对话（`chat`）

- 会话列表三段式：置顶 / 项目分组 / 普通。支持拖拽排序、内联重命名。
- 消息操作：复制、编辑重发、删除、书签、分支 Fork（从该条另开会话）。
- 会话操作：重命名、导出（Markdown/JSON）、置顶、归档、删除（确认）。
- 全文搜索：输入框搜索命中正文（复用命令面板的搜索能力），结果跳转定位。
- 会话级知识库挂载：会话设置里选 1–N 个知识库，发送时注入。
- 修复 `Ctrl+N` 在非 chat 面板不切回对话的问题。

### 7.2 团队（`team`）

- 布局改为：团队列表 + 子体配置 + 消息区。
- 团队对话历史**落库**（新增 `team_messages` 表或复用 conversations），刷新不丢。
- 运行中任务显示在 StatusBar 与侧栏徽标。
- 保留现有事件流与卡片，换新壳。

### 7.3 翻译（`translate`）

- 工作区改走设置里的引擎（Google / DeepL / Libre / 本地 OpenAI 兼容），不再直接 `streamChat`。
- 双栏对照 + 复制/替换/追加按钮。
- 保留对话模型作为「AI 润色」可选步骤，不默认走。

### 7.4 绘图（`draw`）

- 增加任务队列：进度、取消、历史（落盘，不只 `uiCache`）。
- 结果支持保存到本地、重新生成、参数回填。
- 探活与错误态显式化。

### 7.5 角色扮演（`roleplay`）/ 推演（`simulate`）

- 从酒馆独立界面拆成两个面板，共用会话/角色/世界书能力。
- 修复推演骰子两支相同的问题。
- 推演配置面板：世界状态、规则、回合设置。
- 修复 `ContextViewer` 用会话 id 当角色 id 查卡的问题。

### 7.6 资源面板

统一为「列表 + 详情/编辑抽屉」：
- 全部加删除确认、空态、搜索。
- 角色卡：导入/导出 PNG 卡保留。
- 知识库：加分页/批量导入。
- 记忆：加按标签筛选。

### 7.7 工具面板

- **MCP**：启用/禁用开关、编辑 server、删除确认、首次授权策略可选「本次会话记住」。
- **插件**：声明式 JSON 插件系统（见 §8.1），支持本地文件与 URL 安装、启停、配置。
- **预设**：统一「保存」语义，去掉双轨保存。

### 7.8 系统面板

- **模型与服务商**：细分「服务商」与「模型」两栏；删除确认；刷新失败显式报错。
- **设置**：外观、快捷键、数据（导入导出/备份/WebDAV）、关于。
- 设置页顶部搜索，命中项高亮并滚动定位。

---

## 8. 新功能

### 8.1 声明式插件系统

插件格式（`plugin.json`）：

```json
{
  "schemaVersion": 1,
  "id": "example.summarize",
  "name": "总结",
  "version": "1.0.0",
  "description": "...",
  "author": "...",
  "commands": [{ "name": "summarize", "description": "总结当前对话", "template": "请总结：{{conversation}}" }],
  "prompts": [{ "id": "daily", "label": "日报", "template": "..." }],
  "http": [{ "id": "search", "method": "GET", "urlTemplate": "https://...", "headers": {} }],
  "transforms": [{ "id": "strip", "pattern": "...", "replacement": "" }]
}
```

- 宿主解释执行，不跑任意 JS。
- 安装：本地文件选择 或 URL 拉取；落库 `plugins` 表；启停即时生效。
- 安全：URL 只允许 https；`http` 能力首次使用时弹授权（复用 MCP 授权模型）。

### 8.2 本地 Whisper 语音输入

- Rust 侧新增 `whisper` 模块，调用 `whisper-rs`（或 sidecar `whisper-cli`）。
- 首次使用语音时引导下载模型（默认 `small`，约 466MB），显示进度与校验；存到 `%APPDATA%\com.my-chat\whisper\`。
- 录音：前端 `MediaRecorder` 或 Rust `cpal`，优先 Rust（WebView2 兼容性更好）。
- UI：输入框麦克风按钮 → 录音中波形/计时 → 转写文本插入光标处。设置里可改模型档位。

### 8.3 WebDAV 双向备份

- 补下载/列表/冲突处理；保留现有上传。
- 设置 → 数据 → WebDAV：连接测试、立即上传、从远端恢复（确认覆盖）。

### 8.4 其他

- 命令面板扩展：团队、角色、知识库、插件动作全部入索引。
- 字号设置接上消费者（全局 `--font-size` 或根字号）。
- 修复深色下命令面板、Toast 的白底。

---

## 9. 分批计划

| 批次 | 范围 | 代理 | 交付判定 |
|---|---|---|---|
| **B0 地基** | `tokens.css`、组件库、hash 路由、PanelHost、Topbar/Sidebar/StatusBar 骨架、命令面板扩展 | 2 | 新壳可跑，旧面板挂在 PanelHost 下 |
| **B1 壳** | 六组侧栏、面板切分（资源/工具从设置提出）、设置独立页、面包屑、深链 | 2 | 17 个面板可达，设置不再是弹窗 |
| **B2 会话** | 会话三段式、消息编辑/分支/书签/导出、全文搜索、知识库挂载 | 2 | 对话面板达标 |
| **B3 资源** | 角色卡/世界书/知识库/技能/记忆 面板化，统一 CRUD | 2 | 五个资源面板达标 |
| **B4 工作区** | 团队、翻译、绘图、角色扮演、推演 重做 | 3 | 五个面板达标 |
| **B5 功能** | 声明式插件、Whisper、WebDAV 下载、推演修复、MCP 开关、翻译引擎 | 3 | 新功能可用 |
| **B6 验收** | 八项门禁、VM 1024×768、发布 | 主代理 | 可发布 |

### 9.1 每批的固定动作

1. 开工前：更新 `scripts/audit.mjs` 的契约规则（新增 panel id / i18n key / 测试覆盖）。
2. 开发：子代理按 §6 组件接口与 §2.1 panel id 开发，不得改接口。
3. 收尾：`node scripts/gate.mjs all` 八项全绿；`node scripts/audit.mjs` 通过。
4. 真机：VM 启动 release，1024×768 截图验收。
5. 记录：更新 `HANDOFF.md`。

---

## 10. 迁移与兼容

- **数据**：会话新增 `scope` / `pinned` / `projectId` 字段，读旧数据时给默认值；不破坏既有 sled 记录。
- **快捷键**：Ctrl+K / Ctrl+N / Ctrl+W 保留；新增 Ctrl+1..7 切面板；旧视图快捷键映射到新 panel。
- **i18n**：新增 key 必须同步 `lib/i18n/*`，并过 audit。
- **测试**：14 个绑 DOM 的设置测试随面板迁移重写为行为测试；旧 `SettingsDialog.test.tsx` 在 B1 删除并替换。
- **审计脚本**：`scripts/audit.mjs` 的模块测试覆盖规则要同步新增目录，否则新面板会报缺测试。

---

## 11. 风险

1. **B0 组件库是瓶颈**：接口没冻结就并行开发，各面板会各自发挥。→ 先冻结 §6，再派人。
2. **契约审计会挡路**：改命令名/i18n key/拆组件都会红。→ 每批先改审计规则。
3. **设置迁移面大**：20 个 tab 拆成 10 个面板，容易漏功能。→ 以现状 tab 清单为准，逐项对照打勾。
4. **Whisper 引入 Rust 依赖**：`whisper-rs` 需要 CMake/编译器，Windows 构建可能失败。→ B5 前先做一次最小构建验证，失败则退回 sidecar `whisper-cli`。
5. **团队历史落库**：需要新表与迁移，别丢现有内存数据。→ 只在 B4 做，带迁移测试。

---

## 12. 完成定义

- 八项门禁全绿，`audit.mjs` 通过。
- VM（Win11-Test，1024×768）release 安装包可启动、17 个面板可达、无裁切。
- 新功能真机走通：插件安装、语音下载与转写、WebDAV 恢复、推演回合。
- `HANDOFF.md` 更新，已知问题列表收敛。
