# my-chat 下一轮大更新 — 需求与计划

> 日期：2026-12-18
> 状态：需求已对齐（三轮问答），**未实施**
> 上一轮存档：`docs/ARCHIVE-ui-redesign-2026-12.md`

---

## 1. 一句话

在 UI 重设计之后，把 my-chat 做成：**工作 / 娱乐双总功能分类壳 + 全 17 面板插件化 + 正常 / 插件双模式 + 基准保护 + 搜索聚合 + 30+ 原生小游戏**，随后做体量与启动优化。

---

## 2. 已确认需求

### 2.1 总功能分类 + 通用程度

**层级**：总功能（工作 / 娱乐）→ 子功能（现有 17 面板 + 新增搜索 / 小游戏）

- 顶部总功能按钮切换：工作 ↔ 娱乐
- 总功能下放子功能切换按钮
- 点击子功能后，下面出现与该子功能有关的 **通用子功能** 与 **专用子功能**
- 作用域三级：

| 级别 | 含义 |
|---|---|
| 全通用 | 全局：任何总功能下的子功能都可用 |
| 子通用 | 挂一个总功能，该总功能下所有子功能可用 |
| 专用 | 挂某总功能下的某子功能，只有该子功能可用 |

- 每个通用 / 专用子功能上都有设置按钮 → 进入「子功能设置」界面 → 选择通用程度：
  - 全通用
  - 子通用 → 选择所属总功能
  - 专用 → 选择所属总功能 + 其下的子功能

**17 面板归类（已确认）**

- 工作：`dashboard`、`chat`、`team`、`translate`、`draw`、`knowledge`、`skills`、`memory`、`mcp`、`plugins`、`presets`、`models`、`settings`
- 娱乐：`roleplay`、`simulate`、`characters`、`lorebook` + 搜索（新）+ 小游戏（新）

### 2.2 双模式 + 保护程序

| | 正常模式 | 插件模式 |
|---|---|---|
| 权限 | 除「创造 / 开发插件」「修改应用」外的所有权限 | 可修改应用本身 + 创造插件 |
| 底层代码 | 不可改 | 不可改 |
| 保护程序 | 不可改 | 不可改 |

- 模式切换：**全局手切 + 二次确认**；整个应用同一时刻只有一种模式；切入插件模式弹确认框。
- 保护程序：防止模型乱改把应用改到打不开，保证最基本的程序运行。
- 保护机制（三件套，已确认）：
  1. **写白名单**：插件模式下模型只允许写白名单路径（插件目录）；`src-tauri` 核心与保护模块拒写
  2. **启动哈希校验**：启动时比对受保护文件哈希
  3. **只读**

### 2.3 基准测试脚本

- 自动运行；运行完毕后自动生成测试结果报告，并在运行界面输出报告地址
- 没修好的情况下再次启动程序 → 重复上述流程
- 应用正常时打开 → 自动生成新的基准脚本覆盖旧的基准脚本
- 报告地址可在设置中修改
- 每运行一次脚本生成的报告自动覆盖上一次生成的报告
- 新脚本覆盖旧的后，应用界面提示：成功 → 提示成功；失败 → 提示失败
- 组成：**固定检查**（只读，代码里不可改）+ **模型补充**（单独文件 `baseline/extra`）；跑时两份都跑，报告分栏
  - 固定检查（内置冒烟检查）：能启动、主界面能渲染、关键路由可达

### 2.4 插件系统

- **全 17 个面板插件化**
- 四类扩展点全开：**面板 + 设置页 + 命令 + 给模型调用的工具**
- 插件 = manifest（id / 名字 / 图标 / 总功能 / 通用程度 / 入口组件）+ 可选设置页 + 命令；宿主按 manifest 自动挂进导航、设置、命令面板
- 技术形态：**前端 JS/TS 为主**（动态 import，可热开）+ Rust 可选（冷开）
- 插件可开 / 关；本体内置功能插件化后同样可开 / 关
- 热开启优先；失败则：
  - 提示开启失败
  - 在「设置 → 报告 → 插件热启动」生成失败报告
  - 退**冷开启（重启）**：提示 +「重启启用」按钮，**用户点了才重启**（不自动）
- 插件加载错误单独报告

### 2.5 报告系统

- 「设置 → 报告」一栏，四类子报告：
  1. 插件热启动
  2. 基准测试
  3. 插件加载错误
  4. 插件模式改动记录
- 每类可单独设「最多报告文件数」，**默认 20**；超出自动覆盖最旧文件
- 「报告地址」可在设置中修改

### 2.6 搜索聚合

- **两者都要**：内嵌结果页 + 跳转式
  - 默认内嵌聚合结果，每行带「在 X 打开」外跳；抓不到就退回跳转式
- 服务商（内嵌结果页）—— 照 Cherry Studio 的 17 家：
  `zhipu`、`yuanbao`、`stepfun`、`deepseek`、`bocha`、`tavily`、`exa`、`jina`、`firecrawl`、`parallel`、`querit`、`searchapi`、`serply`、`serpkite`、`desearch`、`searxng`、`duckduckgo`
  - 只有 `duckduckgo` 内置免费（HTML 端点，无 key）；`searxng` 自填实例地址；其余需 API key
  - 另有自定义入口
- 跳转式预置引擎：
  - 通用 5：Bing、Google、DuckDuckGo、百度、搜狗
  - 站内 6：GitHub、B 站、知乎、YouTube、微博、小红书
  - 自定义引擎 = 一条带 `{query}` 的 URL 模板

### 2.7 小游戏

- 30+ 款经典小游戏，**全部原生实现**（React / Canvas 组件，不用 iframe）
- **先框后量**：先做统一游戏外壳 + 3–5 款代表作，确认手感后按批补到 30+
- 自定义游戏：`games/<名>/` 目录（manifest + 原生组件），宿主扫目录识别；界面上有「导入游戏」入口
- 网页小游戏：下载 → 处理改造成原生 → 放指定游戏文件夹识别
- 游玩窗口设置：应用内占满 / 独立窗口

---

## 3. 实施顺序（已确认）

1. **插件运行时 + 契约** → 17 面板插件化
2. **双模式 + 保护程序 + 基准脚本 + 报告系统**
3. **搜索聚合**
4. **小游戏**（先框 + 3–5 款 → 30+）

---

## 4. 性能 / 体量优化计划

触发：用户反馈「每次开要等好几分钟」；已确认为 **`启动.bat` → `npm run tauri dev`** 的 dev 路。

### 4.1 现状实测（2026-12-18）

| 项 | 数值 | 备注 |
|---|---|---|
| NSIS 安装包 | 351 MB | 其中 295 MB 是 `MicrosoftEdgeWebView2RuntimeInstallerX64.exe`（`webviewInstallMode: offlineInstaller`） |
| MSI | 368 MB | 同上 |
| `src-tauri/resources` | 111 MiB | llama 63（14 个 `ggml-cpu-*` 变体 + 20+ 个 CLI/bench exe）、sdcpp 48（`stable-diffusion.dll` 36.6 MiB） |
| `dist` | 25 MiB | 前端 assets 1.6 MiB；tessdata 20 MiB（chi_sim）+ tesseract 3.9 MiB |
| `src-tauri/target` | debug 12 GB + release 3.3 GB | |
| release exe | 37.6 MB | `lto=true`、`codegen-units=1`、`strip="symbols"` |
| 源码 | 614 文件 / 9.3 万行 | |

### 4.2 四阶段

- **阶段 0 — 量基线（先测再定目标）**
  - 启动埋点：进程起 → 窗口可见 → 首屏可点
  - 分段：Rust setup（sled 打开 / 迁移 / `sanitize_models`）→ React 挂载 → `App.tsx` `Promise.all` 的 10 个 `store.load()`
  - 构建时间：cargo dev / cargo release / vite build
  - 包体：安装包 / 装完占用 / dist / resources
  - 优化目标在阶段 0 数据出来后定
- **阶段 1 — 包体**
  - WebView2 改 `downloadBootstrapper`（-295 MB）
  - resources 裁到运行必需：只留 `llama-server.exe` + `llama-server-impl.dll` + 匹配 CPU 的 ggml 变体；砍 CLI/bench exe 与多余变体；sdcpp 同裁
  - tessdata 移出安装包 → 首次用 OCR 按需下载
  - 参考目标：安装包 < 60 MB、装完 < 200 MB
- **阶段 2 — 启动**
  - 首屏只 await 必须的 store；其余 `requestIdleCallback` 再 load
  - `useSettingsStore.load()` 十余次串行 `dbGetSetting` IPC 合批
  - 先出窗口骨架，不等 bootstrap 完
  - dev 路：`启动.bat` 改走 release exe；dev 用 `[profile.dev] debug = 0`
- **阶段 3 — 构建**
  - `[profile.dev] debug = 0`
  - release 的 `lto = true` 评估换 `lto = "thin"` + `codegen-units = 16`
  - 杀软排除 target / sccache

### 4.3 可疑点（待验证）

- `useSettingsStore.load()` 十几次串行 await 的 `dbGetSetting` IPC
- 启动即 load 所有 store（角色、翻译、llama 等），首屏用不到

---

## 5. 扩展需求（已确认进需求单）

1. **性能 / 安装类**
   - 性能诊断面板（启动分阶段耗时 + 包体构成）
   - 可选组件安装（llama / sdcpp / whisper / OCR 数据）
   - 自动更新 + 增量更新
   - gate 加「包体预算门禁」
2. **插件生态**
   - `.mychat-plugin` / `.mychat-game` 单文件 zip 导入导出
   - 插件权限声明
   - 插件调试面板 + 新建向导
3. **插件模式配套**
   - 改动前自动快照 + 一键回滚
   - 每次改动出 diff 给用户「接受 / 拒绝」
4. **搜索 / 小游戏增强**
   - 搜索：聚合结果 AI 摘要、搜索历史
   - 小游戏：最高分、存档、键位映射

---

## 6. 未定 / 开放项

- 「固定检查」的具体条目（目前只定了方向：能启动 / 主界面能渲染 / 关键路由可达）
- 报告默认根目录
- 插件 manifest 的完整字段定义
- 性能数字目标（阶段 0 后定）
