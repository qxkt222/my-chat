<p align="center">
  <img src="src-tauri/app-icon.png" width="112" alt="My Chat icon" />
</p>

<h1 align="center">My Chat</h1>

<p align="center">本地优先的桌面 AI 工作台与角色扮演客户端 —— Tauri 2 · React 19 · Rust</p>

My Chat 是一个 Windows 桌面 AI 客户端：把**多模型对话、团队协作、翻译、绘图、知识库 RAG、角色扮演（SillyTavern 兼容）、搜索聚合、小游戏和插件生态**收进同一个应用。界面分为「工作 / 娱乐」两个总功能，19 个内置面板全部插件化，支持 `.mychat-plugin` / `.mychat-game` 单文件导入，并提供「正常 / 插件」双模式与保护程序，防止 AI 改坏应用自身。

> 当前版本 **0.5.0** · 仅支持 Windows 10/11 x64 · [MIT License](./LICENSE)

---

## 功能一览

### 工作

- **对话（chat）**：16 家模型适配器预设（OpenAI、Claude、Gemini、DeepSeek、Groq、Moonshot、智谱、通义、文心、MiniMax、零一、Mistral、Cohere、OpenRouter、SiliconFlow、Ollama），支持自定义模板、SSE 流式 / 非流式、思考强度、采样器、Token 预算与前缀稳定缓存优化；会话置顶 / 项目分组、标题与正文搜索、消息复制 / 编辑重发 / 删除 / 书签 / Fork、导出 Markdown / JSON、会话级知识库挂载。
- **团队（team）**：多智能体团队，三栏配置（团队 / 子体 / 消息区），对话历史落库，支持派活、提升与解散。
- **翻译（translate）**：Google（免费）、DeepL、LibreTranslate 与本地 OpenAI 兼容端点四类引擎，双栏对照，可选 AI 润色。
- **绘图（draw）**：本地 `stable-diffusion.cpp`（`sd-server`）绘图，任务队列支持进度与取消，历史记录落库。
- **知识库（knowledge）**：导入 PDF / DOCX / TXT / Markdown / JSON / CSV 及图片（图片走内置 OCR），BM25 关键词 + 向量双路混合检索（RRF 融合）并重排；向量可用本地 keyword embedding 或 OpenAI embedding。
- **技能 / 记忆 / 预设（skills / memory / presets）**：自定义技能、向量记忆、采样器与提示词预设、正则清洗。
- **MCP 客户端（mcp）**：stdio + JSON-RPC 接入外部 MCP 服务器，工具调用带权限确认。
- **模型管理（models）**：多服务商、多模型配置与参数覆盖。
- **工作台（dashboard）**：继续上次、最近团队、运行中任务与快捷新建。

### 娱乐

- **角色扮演（roleplay）**：SillyTavern 兼容子系统 —— 角色卡 V1/V2/V3、PNG 卡导入、Persona、世界书（lorebook）、群聊、swipe 备用开场白、深度提示词、记忆图。
- **推演（simulate）**：三段式提示词、骰子数据化、时间线分层。
- **搜索（search）**：17 家内嵌聚合服务商（zhipu / yuanbao / stepfun / deepseek / bocha / tavily / exa / jina / firecrawl / parallel / querit / searchapi / serply / serpkite / desearch / searxng / duckduckgo，其中 DuckDuckGo 免费免 key、SearXNG 自填实例，其余需 API key），另有预置 5 个通用 + 6 个站内跳转引擎与自定义 URL 模板；内嵌结果页 + 外跳、抓取失败回退跳转式、AI 摘要、搜索历史。
- **小游戏（games）**：34 款原生实现（React / Canvas，无 iframe）经典小游戏；最高分、存档、键位映射、应用内 / 独立窗口两种游玩方式；支持导入自定义 `.mychat-game` 包（原生 ESM 模块，不走网页嵌入）。
- **角色 / 世界书（characters / lorebook）**：角色卡与世界书资源管理。

### 应用平台

- **信息架构**：顶部「工作 / 娱乐」双总功能切换 + 每个子功能的通用程度设置（全通用 / 子通用 / 专用）；六组侧栏（概览 / 工作 / 创作 / 资源 / 工具 / 系统），19 个内置面板（工作 13 + 娱乐 6）。`Ctrl+K` 命令面板，`Ctrl+1..7`、`Ctrl+,` 快捷键。
- **应用插件**：19 个内置面板全部以插件形式注册，四类扩展点（面板 / 设置页 / 命令 / 模型工具）；用户插件放在 `<app_data>/plugins/<id>/`，前端入口为 ESM，可热启用；支持 `.mychat-plugin` zip 导入导出、权限声明（`notify` / `navigate` / `storage` / `http` / `settings`）、插件调试面板与新建向导；热启动失败可声明式降级为冷启动（用户点击后重启）。`src/plugin/` 保留旧式聊天插件兼容层（代码审查、图像生成、提示词模板、摘要、翻译、TTS、语音输入、联网搜索）。
- **双模式与保护程序**：顶栏一键切换「正常模式 / 插件模式」（二次确认）。正常模式不能写插件目录与前端源码；插件模式允许改前端 `src/**` 与 `<app_data>/plugins/**`，`src-tauri` 核心与保护模块始终拒写。保护程序 = 写白名单 + 启动哈希校验 + 只读保护态；插件模式的写入先暂存快照，可逐条接受 / 拒绝 / 回滚。
- **基准测试与报告**：启动时自动运行自检并生成基准报告；「设置 → 报告」统一管理四类报告（插件热启动 / 基准测试 / 插件加载错误 / 插件模式改动记录），每类默认保留 20 份，可配置报告目录。
- **语音与 OCR**：本地语音输入（录音 → Whisper 转写，Python `faster-whisper` sidecar 或可选组件，模型在设置中下载）；OCR 使用内嵌 `tesseract.js` WASM，中文语言包首次使用时按需下载。TTS 由内置 Web Speech 插件提供。
- **性能诊断与自动更新**：「设置 → 性能诊断」展示启动分阶段耗时、包体构成（exe / resources / appData）、可选组件（llama / sdcpp / whisper / OCR 数据）安装状态；自动更新为自研闭环（manifest 检查 → 下载 → SHA-256 校验 → 启动安装器），并支持 `components/` 下的文件级增量更新。
- **备份与同步**：本地备份创建 / 列出 / 恢复 / 删除；WebDAV 上传、列出与下载恢复（下次启动生效）。
- **其它**：敏感设置（API key / token / 密码）经 Windows DPAPI 加密存储（密文 `ENC:` 前缀，旧明文首次读取时惰性迁移）；单实例（二次启动激活已有窗口）；中 / 英文界面。

---

## 面板清单

| 总功能 | 面板 |
|---|---|
| **工作**（13） | 工作台 `dashboard` · 对话 `chat` · 团队 `team` · 翻译 `translate` · 绘图 `draw` · 知识库 `knowledge` · 技能 `skills` · 记忆 `memory` · MCP `mcp` · 插件 `plugins` · 预设 `presets` · 模型 `models` · 设置 `settings` |
| **娱乐**（6） | 角色扮演 `roleplay` · 推演 `simulate` · 搜索 `search` · 小游戏 `games` · 角色 `characters` · 世界书 `lorebook` |

---

## 技术栈

### 前端

| 类别 | 技术 | 版本 |
|---|---|---|
| UI | React / react-dom | 19.3 |
| 语言 | TypeScript | 5.9 |
| 构建 | Vite（Rolldown） | 8.3 |
| 样式 | Tailwind CSS | 4.3 |
| 状态 | Zustand | 5.0 |
| 测试 | Vitest + Testing Library（jsdom） | 5.0 |
| Lint / 格式 | ESLint（`strict-type-checked`）+ Prettier | 10.11 / 3.x |
| 渲染 | react-markdown · rehype-highlight · remark-gfm · react-virtuoso | — |
| OCR | tesseract.js | 7.0 |

### 后端（Rust）

`tauri 2.11` · `tokio` · `reqwest` · `sled` · `rfd` · `pdf-extract` · `zip` · `encoding_rs` · `sha2` · `windows-sys`（DPAPI / 单实例）· `tauri-plugin-opener`  
Rust 最低版本：**1.91**（见 `src-tauri/Cargo.toml` 的 `rust-version`）。

---

## 快速开始

### 环境要求

- Windows 10 / 11（x64）
- [Node.js](https://nodejs.org/) 22+ 与 npm
- [Rust](https://rustup.rs/) 1.91+（MSVC 工具链；仅运行后端与打包需要）
- WebView2 Runtime（Windows 11 自带；安装器会按需引导安装）

### 开发运行

```bash
npm install
npm run tauri dev     # 完整应用（首次编译 Rust 较久）
```

仅前端：

```bash
npm run dev           # Vite 开发服务器，端口 1420
npm test              # vitest run
npm run lint          # eslint（0 警告）
npm run build         # tsc && vite build
```

Windows 下也可运行 `启动.bat`：存在 release exe 时直接启动它，否则回退到 `npm run tauri dev`。

### 打包

```bash
# 1. 拉取内置运行时（不入库）：llama-server 与 sd-server（CPU 版）
node scripts/fetch-runtimes.mjs

# 2. 构建前端 + 打包
npm run tauri build
```

产物位于 `src-tauri/target/release/`：`my-chat.exe`、`bundle/nsis/` 安装包与 `bundle/msi/` 安装包。  
`scripts/fetch-runtimes.mjs` 会从 GitHub Release 下载 llama.cpp 与 stable-diffusion.cpp 的 Windows CPU 构建，解压后裁掉 CLI / bench 等非必需文件（缺失项才下载，`--force` 全部重下，缓存位于 `.runtime-cache/`）。Whisper 与 OCR 语言包不随包分发，改由运行时组件按需安装。

### 质量门禁

```bash
npm run build                     # 先生成 dist/（Rust 编译检查会读取 frontendDist）
node scripts/gate.mjs all         # 全套：contract → typecheck → lint → format → rustfmt
                                  #   → rust-test → rust-clippy → coverage（全量测试+覆盖率）
                                  #   → build → assert-bundle-budget → size-budget
node scripts/gate.mjs perf-budget # 耗时预算：tsc / eslint / vite build / vitest（可加 -- --warn-only）
node scripts/ui-contract.mjs      # 面板 / 侧栏分组 / PanelHost / i18n 契约
```

- `contract`（`scripts/audit.mjs`）审计编译器抓不到的断裂：invoke 命令名与参数键、i18n key、设置键配对、模块测试覆盖。
- `assert-bundle-budget` 按预算检查 `dist`（≤12 MB）、`resources`（≤75 MB）、release exe（≤45 MB）、NSIS（≤80 MB）、MSI（≤90 MB）。
- `size-budget`（`scripts/size-budget.mjs`）防代码量反弹，分区/总行数超 `scripts/size-budget.json` 即失败。
- `perf-budget`（`scripts/perf-budget.mjs`）按 `scripts/perf-budget.json` 检查热缓存耗时上限（阈值与本机强相关，异机用 `--warn-only`）。
- 当前规模：前端 2133 个用例（5 skipped）、Rust 625 个用例、124 条 Tauri 命令。

---

## 数据与隐私

应用数据位于 `%APPDATA%\com.my-chat\`：

| 路径 | 内容 |
|---|---|
| `sled` 数据库 | 会话消息、模型配置、设置、知识库索引、团队、绘图历史、旧式插件等 |
| `conversations\` `tavern\` `simulation\` | 会话 / 酒馆 / 推演相关文件 |
| `characters\`（含 `avatars\`）`presets\` | 角色卡与头像、提示词预设 |
| `knowledge\` `skills\` `adapters\` | 知识库、技能、适配器文档 |
| `games\` | 自定义游戏（`<id>/manifest.json` + 入口 ESM） |
| `plugins\` | 用户插件（`<id>/manifest.json` + `index.js`） |
| `components\` | 按需安装的可选组件（llama / sdcpp / whisper / tessdata） |
| `reports\` `protection\` `plugin-mode\` | 报告、保护程序清单与状态、改动快照 |
| `exports\` `updates\` `generated\` | 导出产物、更新下载、生成图片 |
| `app_mode.txt` `startup.marker` `chat_errors.log` | 当前模式、启动标记、错误与性能日志 |

- API key 等敏感设置经 Windows DPAPI（当前用户作用域）加密后落盘；**换机器 / 换用户复制数据目录后需要重新输入 key**。
- 数据默认只存在本机。仅当你主动配置并触发时才会联网：模型请求、搜索服务商、可选组件 / 模型 / OCR 数据下载、自动更新 manifest、WebDAV 同步。
- 保护程序只约束应用自身的 IPC 写入通道，不沙箱化外部 MCP 进程、本地推理服务等由你配置启动的可执行程序。

---

## 项目结构

```
src/                      前端（React + TypeScript）
  adapters/presets/       16 家模型适配器预设
  components/             面板、设置页、通用 UI 组件库
  games/                  34 款内置小游戏与游戏外壳 / 引擎
  lib/                    IPC 封装、i18n、搜索聚合、OCR、更新等
  plugin/ plugins/        旧式聊天插件 / 应用插件运行时（registry、权限、归档、用户插件）
  router/                 路由与面板派生（真相源：plugins/builtin/panels.json）
  stores/                 zustand 状态
  styles/                 设计 token
src-tauri/                Rust 后端
  src/commands/           Tauri 命令（chat、db、rag、search、team、plugin、ops…）
  src/db/                 sled 存储与迁移、DPAPI 加密、导出
  src/net/                HTTP / SSE 客户端
  src/rag/                分词、BM25 + 向量检索、embedding
  src/protection.rs       双模式保护程序（写白名单 / 哈希校验 / 改动快照）
  nsis-hooks.nsh          NSIS 安装前清理旧 resources
scripts/                  门禁、契约审计、运行时拉取、包体预算
docs/                     设计契约与性能基线
```

---

## 文档

- [`docs/ui-redesign.md`](./docs/ui-redesign.md) —— 界面重设计与设计系统
- [`docs/plugin-runtime-contract.md`](./docs/plugin-runtime-contract.md) / [`docs/plugins-ecosystem-contract.md`](./docs/plugins-ecosystem-contract.md) —— 插件运行时、manifest v2、权限与 `.mychat-plugin`
- [`docs/category-shell-contract.md`](./docs/category-shell-contract.md) —— 工作 / 娱乐分类壳与通用程度
- [`docs/mode-protection-baseline-reports-contract.md`](./docs/mode-protection-baseline-reports-contract.md) —— 双模式、保护程序、基准测试与报告
- [`docs/games-contract.md`](./docs/games-contract.md) —— 小游戏与 `.mychat-game`
- [`docs/search-aggregation-contract.md`](./docs/search-aggregation-contract.md) —— 搜索聚合
- [`docs/ops-update-contract.md`](./docs/ops-update-contract.md) —— 性能诊断、可选组件、自动更新与包体预算
- [`docs/perf-baseline-2026-12-18.md`](./docs/perf-baseline-2026-12-18.md) / [`docs/perf-after-2026-12-18.md`](./docs/perf-after-2026-12-18.md) —— 优化前后基线
- `HANDOFF.md`、`PROGRESS.md` 为开发过程记录，可能滞后于最新代码。

---

## 已知限制

- **仅 Windows x64**：依赖 WebView2、DPAPI、NSIS / MSI 与 `windows-sys`。
- 内置 `llama-server` / `sd-server` 为 CPU 构建；本地模型文件需自行准备。
- 语音转写需要安装 Whisper 可选组件（或 Python `faster-whisper`）；OCR 中文语言包与搜索服务商均需联网获取。
- 部分面板（翻译、绘图、团队、联网搜索、自动更新等）依赖相应 API key、外部服务或本地模型，未配置时不可用。
- 保护程序覆盖应用 IPC 写入，不是通用的操作系统级沙箱。

---

## 许可

[MIT License](./LICENSE) © 2026 qxkt222

内置运行时的版权与许可见各自上游项目：[llama.cpp](https://github.com/ggml-org/llama.cpp)（MIT）、[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)（MIT）、[tesseract.js](https://github.com/naptha/tesseract.js)（Apache-2.0）、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)（MIT）。
