<p align="center">
  <img src="src-tauri/app-icon.png" width="112" alt="My Chat icon" />
</p>

<h1 align="center">My Chat</h1>

<p align="center">本地优先的桌面 AI 工作台与角色扮演客户端 —— Tauri 2 · React 19 · Rust · DeepSeek Harness 内核 sidecar</p>

My Chat 是一个 Windows 桌面 AI 客户端。0.6.0 把界面与运行时整体升级为「新壳 + 内核 sidecar」架构：前端是全新的应用壳与 **27 个内置面板**（工作 17 · 娱乐 10）；后端由 Rust 宿主监管一个随包的 **DeepSeek Harness（DSH）0.4.0-rc.2 内核 sidecar**（随包 Node 24.22.3 + 35 个 `@mychat/*` 内核插件包），模型、Agent、会话、存储、插件、工作流、脚本与外部 API 都跑在内核里。0.5.0 的旧数据（`%APPDATA%\com.my-chat\`）在首次启动时由内置迁移向导**全量、无损、可回滚**地迁入 `v6\` 新根，旧根只读保留。

> 当前版本 **0.6.0** · 仅支持 Windows 10/11 x64 · [MIT License](./LICENSE)

---

## 架构一览

| 层 | 职责 |
|---|---|
| **前端新壳**（`src/`） | React 19 + TypeScript + Vite。壳：顶栏 / 侧栏 / 「工作 · 娱乐」空间切换（SpaceDial）/ 命令面板（`Ctrl+K`）/ 检查器 / 状态栏 / 全局播放条 / 次级窗口宿主 / 主题与快捷键。27 个内置面板由 `src/panels/builtin.panels.json`（schemaVersion 3）注册。面板只经 `src/kernel`（DSH 线协议客户端：一元 RPC、WS mux、`$events`、流）与 `src/host`（宿主桥 façade）访问能力，不直接 `fetch`/`invoke`。 |
| **Rust 宿主**（`src-tauri/`） | Tauri 2。反代网关（仅 `127.0.0.1`，随机路径前缀 + cookie 注入 + 401 重换）、内核监管器（启动 / 就绪解析 / 健康探测 / 退避重启 / Job Object 退出清理）、DPAPI 密文库（`v6\secrets\vault.json`）、迁移编排（`v6_*` 命令）、宿主命令（文件、窗口、剪贴板、通知、TTS、组件、媒体协议 `mcmedia://` / `mcplugin://`）。 |
| **内核 sidecar** | `<资源目录>\kernel\node\node.exe` 启动 `@deepseek-ai/dsh`（`--profile mychat`）。内核行集来自 `@mychat/dsh-kernel-bundle`；`@mychat/kernel-overlay` 在每次启动前把模型路由与 MCP 服务器编译成 `$DSH_HOME\cordis.patch.yml`。内核监听 `127.0.0.1` 的随机端口，只由 Rust 网关对外转发。 |
| **存储** | 新根 `%APPDATA%\com.my-chat\v6\`：DSH 原生会话日志（jsonl v4 + zstd）、`storage-json` 域（16 个 `mychat_*` 迁移域）、附件、文件库、DPAPI vault、迁移状态与报告。旧根只读保留。 |

- **凭据**：provider / 搜索 / WebDAV 等密钥只存 `v6\secrets\vault.json`（Windows DPAPI，当前用户作用域）。内核插件经父子进程间的 NDJSON 管道（stdin/stdout）向 Rust 实时 `vault.resolve`，**不注入环境变量、不写 `.credentials.yaml`、不落日志**。
- **隐私**：默认只连本机回环地址；只有当你配置并触发时才会访问外网（模型请求、搜索服务商、市场索引、模型/语言包下载等）。

---

## 功能一览

### 工作（17 面板）

- **工作台 `dashboard`**：继续上次、最近团队、运行中任务、今日日程、最近笔记、伙伴问候等小部件与快捷新建。
- **对话 `chat`**：DSH Agent 会话（默认 preset `mychat-work`）。消息流（文本 / 推理 / 工具调用 / 工具结果 / 图片 / 文件）、审批卡与提问卡、轨迹抽屉（子代理 / 工具 / 压缩 / 用量）、上下文用量条、会话搜索、会话置顶 / 归档 / 项目 / 书签、新建 / 分叉 / 导出、模型与思考强度选择、权限预设（只读 / 工作区可写 / 完全访问）、附件与 `@` 引用。
- **团队 `team`**：多智能体团队（`tool-agent-team`）：成员树、任务板、成员消息轨迹、预算与用量、成员 ↔ preset 映射；旧版团队记录只读可查。
- **翻译 `translate`**：Google（免费）、DeepL、LibreTranslate 外部引擎与本地模型 / 辅助模型，分块并发、双栏对照。
- **绘图 `draw`**：本地 `stable-diffusion.cpp`（`sd-server`）或 `sdwebui` / `comfyui` / `openai-images` 兼容端点，进度流、取消、历史并入图库。
- **笔记 `notes`**：三栏笔记（文件夹树 / 列表 / CodeMirror 6 Markdown 编辑器 + 预览 + 大纲 / 反链）、双链与反链、全文搜索、每日笔记、AI 动作（摘要、改写等，走辅助模型）、Markdown 导入导出。
- **待办与自动化 `todo`**：收件箱 / 今天 / 即将 / 逾期视图、重复规则（RRULE）、提醒、AI 拆分；**自动化**页签 = 工作流（触发 5 种、步骤 13 种、运行历史、立即运行）。
- **代码 `code`**：IDE 工作区：工作区切换、文件树、CodeMirror 6 多标签编辑、集成终端（xterm.js）、变更面板、AI 编码助手（preset `mychat-code`，审批卡与 diff）。
- **RSS `rss`**：三栏阅读（订阅源 / 条目 / 阅读视图）、OPML 导入导出、已读 / 收藏 / 稍后读 / 标签、HTML 安全净化、AI 摘要与今日摘要、存笔记 / 知识库。
- **知识库 `knowledge`**：导入 PDF / DOCX / TXT / Markdown / JSON / CSV 等；BM25（CJK bigram）+ 向量混合检索（RRF k=60）与重排；keyword embedding 与旧版逐位一致，也可用 OpenAI 兼容 embedding；挂载到会话（`conv_kb`）后由 `knowledge_search` 工具与 `agent/pre-step` 自动注入（≤8KB）。
- **技能 `skills`**：技能 CRUD，并单向投影为 `v6\dsh-home\skills\<slug>\SKILL.md` 供 DSH 运行期列举调用。
- **记忆 `memory`**：向量 / 标签记忆 CRUD、检索预览、记忆图可视化；`memory_search` / `memory_write` 工具与自动注入。
- **MCP `mcp`**：MCP 服务器（stdio）管理与配置桥，逐工具策略 `allow / ask / deny`、一次性 / 限时 / 永久授权、审计日志（环形 500 条）。
- **插件 `plugins`**：已安装 / 市场 / 旧格式 / 脚本 / 开发者五个页签；安装、启停、更新、卸载与权限确认（低 / 中 / 高三级）。
- **预设 `presets`**：提示词、正则清洗、Token 用量三个页签。
- **模型 `models`**：服务商卡片、模型、辅助模型（会话标题 / 翻译 / 时间线报告 / 自动审查 4 槽）、本地运行时、重试与超时。
- **设置 `settings`**：外观、生成、内核与安全、数据与迁移、语音、快捷键、扩展（外部 API 令牌）、关于、诊断 9 个页面；含**迁移首启向导**的查看 / 重试 / 回看 / 回滚。

### 娱乐（10 面板）

- **角色扮演 `roleplay`**：SillyTavern 兼容子系统（preset `mychat-tavern`）：角色卡 V1/V2/V3、PNG 卡导入、Persona、世界书、群聊、swipe 变体、深度提示词、摘要与记忆注入。
- **推演 `simulate`**：三段式推进（preset `mychat-sim`）：状态表、世界状态、时间线、摘要编辑。
- **搜索 `search`**：17 家内嵌聚合服务商（智谱 / 元宝 / StepFun / DeepSeek / 博查 Bocha / Tavily / Exa / Jina / Firecrawl / Parallel / Querit / SearchApi / Serply / SerpKite / Desearch / SearXNG / DuckDuckGo；DuckDuckGo 免 key、SearXNG 自填实例、Firecrawl 可选 key，其余需 API key），另有预置引擎与自定义 URL 模板；结果页、AI 摘要、搜索历史。
- **小游戏 `games`**：34 款原生小游戏（React / Canvas）+ `.mychat-game` 导入；最高分、存档、键位映射，应用内与独立窗口两种游玩方式。
- **音乐 `music`**：本地资料库 / 专辑 / 列表 / 队列 / 歌词、播客订阅与下载；与壳级播放条（跨面板持续、迷你条、睡眠定时）和 `mcmedia://` 流式播放联动。
- **视频 `video`**：视频库海报墙、播放页（倍速 / 全屏 / 画中画）、续看、字幕（srt→vtt）、截帧入图库、片单连播。
- **图库 `gallery`**：时间线 / 相册 / 收藏 / 来源筛选、灯箱、AI 打标、回收站；接收绘图产出与视频截帧。
- **伙伴 `companion`**：沉浸式 AI 伙伴（preset `mychat-companion`）：情绪 / 亲密度、日记与心情记录、主动问候、记忆抽取、按住说话与 SAPI 朗读。
- **角色 `characters` / 世界书 `lorebook`**：角色卡与世界书资源管理（文件库 `v6\files\characters` 等 + 内核索引）。

### 壳与快捷操作

- 顶部「工作 / 娱乐」空间切换；顶栏内核状态徽标（启动中 / 就绪 / 重启中 / 失败，可查看日志与重启内核）。
- `Ctrl+K` 命令面板（跳转 / 搜索 / 命令，`>` 命令、`@` 引用、`/` 扩展）；`Ctrl+Shift+F` 全局搜索。
- 默认快捷键：`Ctrl+1` 对话、`Ctrl+2` 团队、`Ctrl+3` 翻译、`Ctrl+4` 绘图、`Ctrl+5` 角色扮演、`Ctrl+6` 推演、`Ctrl+7` 模型、`Ctrl+,` 设置；`Alt+1/2` 切空间、`Ctrl+B` 侧栏、`Ctrl+\` 检查器、`Ctrl+Shift+L` 主题、`Ctrl+N` 新建、`Ctrl+Alt+1..9` 固定面板。可在「设置 → 快捷键」覆盖（存 `mychat_shell.keymap`）。
- 深链 `#/<panelId>?k=v`；旧 0.5.0 设置页别名自动映射（如 `performance → reports`）；次级窗口 `#/games?play=<id>&standalone=1`、`#/video?mini=<id>`。
- 中 / 英文界面（zh-CN 默认，en 兜底）。

---

## 面板清单（27）

| 空间 | 面板 |
|---|---|
| **工作**（17） | 工作台 `dashboard` · 对话 `chat` · 团队 `team` · 翻译 `translate` · 绘图 `draw` · 笔记 `notes` · 待办 `todo` · 代码 `code` · RSS `rss` · 知识库 `knowledge` · 技能 `skills` · 记忆 `memory` · MCP `mcp` · 插件 `plugins` · 预设 `presets` · 模型 `models` · 设置 `settings` |
| **娱乐**（10） | 角色扮演 `roleplay` · 推演 `simulate` · 搜索 `search` · 小游戏 `games` · 音乐 `music` · 视频 `video` · 图库 `gallery` · 伙伴 `companion` · 角色 `characters` · 世界书 `lorebook` |

侧栏分组 8 个：`overview / work / productivity / create / play / resource / tools / system`（由 `scripts/ui-contract.mjs` 校验）。

---

## 模型与服务商

- **16 家预设卡片**（`@mychat/kernel-providers`）：OpenAI、Anthropic Claude、Google Gemini、DeepSeek、通义 Qwen、百度文心、智谱 GLM、MiniMax、Kimi（Moonshot）、零一 Yi、硅基流动、OpenRouter、Groq、Mistral、Cohere、Ollama；另有内置本地 `llama-server` 路由与「遗留自定义适配器模板」桥（`mychat-llm-template`，把 0.5.0 的模板适配器以 `tpl/<adapter>/<model>` 暴露）。
- 路由、默认模型、辅助模型与运行时配置存 `mychat_models` 域；改动后内核自动重编译 overlay 并按需计划内重启，无需手动改配置文件。
- 凭据引用名 `MYCHAT_MODEL_<ROUTE>` / `MYCHAT_TPL_<ADAPTER>` / `MYCHAT_SETTING_<KEY>` / `MYCHAT_MCP_<ID>_<VARHASH>`，值只在 `v6\secrets\vault.json`。

---

## 插件与生态

- **v3 插件**（`plugin.json` + `ui/` + `host/`）：UI 半运行在沙箱 iframe（opaque origin，能力令牌白名单 RPC，`mcplugin://` / blob 回退）；Host 半是 DSH cordis 插件包，安装到 `v6\files\plugins\<id>\host\`，启用时写入 `$DSH_HOME\plugins-overlay\<id>.yml` 并在 sidecar 重启后生效。安装前按低 / 中 / 高三级做权限确认，审计入 `mychat_plugin_audit`，包校验 sha256。
- **v2 `.mychat-plugin` 兼容宿主**：旧格式单文件插件在同窗内运行（`window.__MYCHAT_PLUGIN_RUNTIME__` 兼容、v2→v3 适配、KV 补种）。
- **legacy v1 声明式插件解释器**：无代码解释器 + 前端 `beforeSend` / `afterResponse` 管线与 slash 注册（内置旧插件按此轨运行）。
- **`.mychat-game`**：原生 ESM 小游戏包（非网页嵌入）。
- **插件市场**：索引 `mychat-market-index@1`，支持 `url` / `local` 源；无内置官方源、不 phone-home、无静默自动更新。
- **工作流**：触发 5 种（`schedule` 定时（after / at / every / daily / weekly / cron / rrule）、`manual` 手动、`event` 应用事件（7 个：`task.completed` / `task.created` / `note.saved` / `rss.items.fetched` / `session.finished` / `companion.mood_logged` / `app.start`）、`app-start`、`inbox` 收件箱）、步骤 13 种（`agent.prompt`、`llm.transform`、`tool.call`、`notify`、`notes.create`、`notes.append`、`todo.add`、`todo.complete` 为默认实装；`http.request`、`script.run`、`delay`、`rss.digest`、`run.workflow` 由逐类型特性开关控制，默认开启），模板变量 `{{path}}` 无 eval、可取消、每流程保留 200 条运行记录；入口在 `todo` 面板「自动化」页签。
- **脚本**：worker_threads 受限宿主，hooks `chat.beforeSend / chat.afterResponse / command / event / workflow.step`，超时（默认 2s，最大 10s）、内存 64MB、存储 256KB、日志环形 200 条；未声明能力被拒并记审计。
- **外部 API `/ext/v1`**：默认关闭；在「设置 → 内核与安全」开启后只监听 `127.0.0.1:<extPort>`，Bearer 令牌 `mcx_…`（只存 sha256）、scopes `read|write|chat|admin`、限流 60 req/min/token、`/ext/v1/openapi.json`；官方 SDK 在 `sdk/ts/` 与 `sdk/python/`（零第三方依赖）。

---

## 数据与迁移

数据根（`%APPDATA%\com.my-chat\`）：

| 路径 | 内容 |
|---|---|
| `v6\` | **0.6.0 唯一写入面**（新根）：见下表 |
| 旧根其余目录与 `sled_db\` | 0.5.0 数据，**只读保留**，迁移不改一个字节 |
| `components\` | 可选本地组件（`llama` / `sdcpp` / `whisper` / `tessdata` / `ffmpeg`），新旧版共享 |

`v6\` 内布局：`dsh-home\{sessions,data,attachments,skills,agents,profiles,plugins-overlay,cordis.patch.yml}`、`secrets\vault.json`、`files\{characters,presets,generated,exports,plugins,games,media,scripts}`、`workspace\`、`migration\{state.json,staging,ledger,progress.json,report.json}`、`logs\`、`reports\`、`updates\`、`backups\`。

- 首次启动检测到旧根且迁移未完成时显示**迁移向导**：只读预检 → 脱敏导出（sled 快照副本，旧库逐字节不动）→ 文件清单与拷贝 → 转换（16 个迁移域 + v4 会话日志 + 附件）→ 独立复核（D1 覆盖 / D2 往返恒等 / D3 字节相等 / D4 DSH 合法 / D5 秘密守恒与零泄漏 / D6 语义可用）→ `report.json`。`status=complete` 当且仅当全部判据通过、无失败且明文泄漏为 0。
- 失败可续跑；旧源变更后自动拒绝重跑（指纹保护），可显式强制重跑；回滚把 `v6\` 改名为 `v6.rolledback-<时间戳>`，旧根不变；回退旧版 = 卸载 0.6.0（保留 appdata）→ 安装 0.5.0。
- 操作手册：[`docs/migration-runbook.md`](./docs/migration-runbook.md)；契约：[`docs/migration-contract.md`](./docs/migration-contract.md)。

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
| 编辑器 / 终端 | CodeMirror 6 · xterm.js | — |
| 渲染 | react-markdown · rehype-highlight · remark-gfm · react-virtuoso · katex | — |
| OCR | tesseract.js（WASM；中文语言包按需下载） | 7.0 |

### 后端（Rust）

`tauri 2` · `tokio` · `reqwest` · `serde` · `sled`（仅迁移读取旧库）· `rfd` · `pdf-extract` · `zip` · `base64` · `uuid` · `windows-sys`（DPAPI / 单实例 / Job Object）· `tauri-plugin-opener`  
Rust 最低版本：**1.91**（见 `src-tauri/Cargo.toml` 的 `rust-version`）。

### 内核 sidecar

- **DeepSeek Harness（DSH）0.4.0-rc.2**：裁剪后的 339 个 vendored 包（`sidecar/vendor/`，含 `@deepseek-ai/*` 与三方依赖，许可文本汇总在 `THIRD_PARTY_NOTICES.txt`，含 LGPL-3.0 专节）。
- **Node 24.22.3**（`win32-x64`，93,944,648 字节，sha256 `86fc4785…afa6`，钉在 `scripts/runtime-pins.json`；来自本机 DSH 桌面安装自带的 Node，不编造下载地址）。
- **35 个 `@mychat/*` 内核插件包**（`sidecar/plugins/`，esbuild 构建为 ESM，DSH 依赖 external）：`dsh-host`、`dsh-kernel-bundle`，加 33 个 `kernel-*`（`kernel-credentials`、`kernel-overlay`、`kernel-migrate`、`kernel-llm-template`、`kernel-diagnostics`、`kernel-media` 及各命名空间服务插件），共注册 28 个 Remote 命名空间。
- **7 个 agent preset**：`mychat-work`（默认）、`chat`、`mychat-code`、`mychat-tavern`、`mychat-sim`、`mychat-companion`、`minimal`。

---

## 快速开始

### 环境要求

- Windows 10 / 11（x64）
- [Node.js](https://nodejs.org/) 22+ 与 npm（开发用 22.23.5 已验证）
- [Rust](https://rustup.rs/) 1.97.1（`rust-toolchain.toml` 固定，rustup 进入本仓库自动切换；仅运行后端与打包需要）
- WebView2 Runtime（Windows 11 自带；安装器会按需引导安装）
- 本机已安装 DSH 桌面版（仅在需要重新准备内核 `node.exe` 时用到；可用 `--node-from <node.exe>` 指定路径）

### 开发运行

```bash
npm install
npm run tauri dev     # 完整应用（首次编译 Rust 较久；需先装配内核，见下）
```

仅前端：

```bash
npm run dev           # Vite 开发服务器，端口 1420
npm test              # vitest run
npm run lint          # eslint（0 警告）
npm run build         # tsc --noEmit && vite build
```

### 内核装配与打包

```bash
# 1. 内核 node.exe（不联网；从本机 DSH 取并按 scripts/runtime-pins.json 校验 sha256）
node scripts/fetch-runtimes.mjs --node

# 2. 装配 src-tauri/resources/kernel/（vendor 完整性校验 + 构建插件 + 拷 node.exe + 生成 notices）
node scripts/assemble-kernel.mjs            # 或 --skip-build（仅复用已构建的 lib/）

# 3. 打包（先自动执行 npm run build）
node node_modules/@tauri-apps/cli/tauri.js build --bundles nsis,msi
```

产物位于 `src-tauri/target/release/bundle/`：`nsis/My Chat_<版本>_x64-setup.exe` 与 `msi/My Chat_<版本>_x64_en-US.msi`，主程序 `src-tauri/target/release/my-chat.exe`。

- `sidecar/vendor/`（vendored DSH 包）已入库，一般无需重跑 `node scripts/vendor-kernel.mjs`。
- `scripts/fetch-runtimes.mjs`（不带 `--node`）会从 GitHub Release 拉取 llama.cpp 与 stable-diffusion.cpp 的 Windows CPU 构建到 `src-tauri/resources/{llama,sdcpp}/`（缺失项才下载，`--force` 全部重下，缓存位于 `.runtime-cache/`）。Whisper 只随包 Python sidecar 源码，模型与 OCR 语言包在运行时按需下载。
- `src-tauri/resources/kernel/` 是装配产物（git-ignored）；`tauri.conf.json` 的 `bundle.resources` 含 `resources/kernel/**/*`（含 `THIRD_PARTY_NOTICES.txt`），随 NSIS / MSI 安装包分发。
- 测试/诊断入口 `lib/internal.js` 不进入安装包（`assemble-kernel.mjs` 在复制插件 lib 时排除；`lib/index.js` 与 `lib/cli.js` 随包）。

### 质量门禁

```bash
node scripts/gate.mjs all         # contract → ui-contract → typecheck → lint → format → rust-check
                                  #   → test（vitest + cargo test + plugin-unit）→ coverage → build
                                  #   → size-budget → bundle-budget → secrets-scan
node scripts/gate.mjs kernel-smoke        # node kernel-tests/run.mjs（需已装配内核）
node scripts/gate.mjs perf-budget         # 耗时预算（不纳入 all）
node scripts/gate.mjs rustfmt | rust-clippy
```

- `contract`（`scripts/audit.mjs`）审计编译器抓不到的断裂：invoke 命令名与参数键、内核线协议参数名、i18n key、设置键配对、模块测试覆盖。
- `ui-contract`（`scripts/ui-contract.mjs`）校验 27 面板 / 8 组 / 快捷键唯一 / nameKey 存在 / loader 全等。
- `bundle-budget`（`scripts/bundle-budget.mjs`）预算（1 MB = 1024×1024 B）：`dist` ≤20 MB、`resources` 合计 ≤300 MB（其中 `kernel/app` ≤130 MB、`kernel/node/node.exe` ≤100 MB、`llama+sdcpp+whisper` ≤75 MB）、release exe ≤45 MB、NSIS ≤130 MB、MSI ≤150 MB。
- `size-budget`（`scripts/size-budget.mjs`）防代码量反弹；`perf-budget`（`scripts/perf-budget.mjs`）按 `scripts/perf-budget.json` 检查热缓存耗时；`secrets-scan` 扫描旧明文秘密模式。
- 测试分层：前端 Vitest；Rust `cargo test`；内核插件单测 `plugin-unit`（`sidecar/plugins/kernel-*/test/*.test.mjs`）；装配后黑盒冒烟 `kernel-tests/run.mjs --require-assembled`（20 个测试文件 / 107 用例）；迁移集成 `node --test tests/migration/`（合成旧根 fixture，不碰真实数据）。
- `npm run verify:clean`（`scripts/verify-clean-clone.mjs`）：在临时干净 clone（强制 `core.autocrlf=true`）里复跑 build / sidecar 依赖 / 内核装配 / 迁移 fixtures 与关于页测试，校验关键目录与本地工作树逐字节一致，并断言构建后 `git status` 干净——抓「本地门禁全绿、干净 checkout 挂」的问题（`.gitignore` 误伤、CRLF 归一化、未入库产物）。发布前或改动构建脚本 / `.gitignore` / `.gitattributes` / `sidecar/vendor` 后建议跑一次。
- 当前规模（W9-fix 收尾基线，以 `scripts/gate.mjs` 的 `BASELINE` 为准）：前端 173 文件 / 2222 用例、Rust 278 用例（+1 ignored）、内核插件单测 548 用例、内核冒烟 107 用例。

---

## 项目结构

```
src/                         前端新壳（React + TypeScript）
  app/                       启动引导、hash 路由、Providers、ErrorBoundary、命令面板、onboarding（迁移向导）
  shell/                     Topbar / Sidebar / SpaceDial / Inspector / StatusBar / NowPlayingBar / CommandPalette / keymap / 次级窗口
  kernel/                    DSH 线协议客户端（gateway、rpc、mux、events、streams、status、remote）
  host/                      宿主桥 façade（host.fs / window / clipboard / notify / components / backup / migration …）
  ui/{primitives,kit}/       设计系统控件、审批卡 / 提问卡 / 工具卡 / 虚拟列表 / Markdown 等
  panels/                    builtin.panels.json（27）+ registry/loaders + 27 个面板
  plugins/                   插件运行时（v3 沙箱 iframe 宿主、v2 兼容宿主、manifest 校验）
  legacy-plugins/            legacy v1 声明式插件解释器与前端管线
  games/                     34 款内置小游戏
  lib/                       纯函数（character-card、rp-prompt、regex、zip、translate、websearch、i18n/…）
  styles/                    主题 token（dsw / mc-theme / legacy-tokens）
sidecar/
  vendor/                    vendored DSH 包（339 个，入库）+ vendor-manifest.json + THIRD_PARTY_NOTICES.txt
  plugins/                   35 个 @mychat/* 内核插件包（TypeScript 源码 → lib/*.js：index.js 运行时 / cli.js 迁移与 overlay）
  build.mjs                  esbuild 构建脚本
kernel-tests/                装配后黑盒冒烟（node:test，w3–w9 分波）
tests/                       迁移合成 fixture（legacy-v050 minimal / kitchen-sink）与集成断言
sdk/{ts,python}/             外部 API SDK
scripts/                     装配 / 门禁 / 预算 / 审计脚本（见下）
docs/                        契约文档（见下）
src-tauri/                   Rust 宿主
  src/gateway/               监管器、反代、WS、配置变更回调
  src/legacy_migration/      旧根盘点、sled 脱敏导出、文件清单、CLI 编排、校验、回滚
  src/commands/              宿主命令（迁移 v6_*、组件、文件、窗口、语音等）
  src/{secrets,host_rpc,paths,protocol,guard,…}.rs
  resources/{llama,sdcpp,whisper,tesseract}/   运行时（git-ignored，除 whisper 源码）
  resources/kernel/          内核装配产物（git-ignored）
  nsis-hooks.nsh             NSIS 安装钩子（升级时清理旧 resources，不触碰用户数据根）
  tauri.conf.json  Cargo.toml  build.rs  capabilities/  icons/
.github/workflows/ci.yml     CI（前端门禁 + Windows 内核装配与冒烟）
```

常用脚本：`scripts/vendor-kernel.mjs`、`scripts/assemble-kernel.mjs`、`scripts/gen-third-party-notices.mjs`、`scripts/fetch-runtimes.mjs`、`scripts/runtime-pins.json`、`scripts/gate.mjs`、`scripts/audit.mjs`、`scripts/ui-contract.mjs`、`scripts/bundle-budget.mjs`、`scripts/size-budget.mjs`、`scripts/perf-budget.mjs`、`scripts/secret-scan.mjs`。

---

## 文档

- [`docs/kernel-protocol.md`](./docs/kernel-protocol.md) —— 内核 sidecar ↔ Rust 网关/管道协议（就绪行、RPC、mux、host RPC）
- [`docs/kernel-namespaces.md`](./docs/kernel-namespaces.md) —— 28 个 Remote 命名空间与内核插件包方法表
- [`docs/migration-contract.md`](./docs/migration-contract.md) / [`docs/migration-runbook.md`](./docs/migration-runbook.md) —— 迁移契约（v6 数据根、16 域、D1–D6、`v6_*` 命令）与真机迁移操作手册
- [`docs/models-contract.md`](./docs/models-contract.md) —— 模型路由、16 家预设卡片、凭据引用与 overlay
- [`docs/plugin-v3-contract.md`](./docs/plugin-v3-contract.md) / [`docs/plugin-market-contract.md`](./docs/plugin-market-contract.md) —— v3 插件（UI 半 / Host 半）与市场索引
- [`docs/workflow-contract.md`](./docs/workflow-contract.md) / [`docs/script-contract.md`](./docs/script-contract.md) / [`docs/ext-api.md`](./docs/ext-api.md) —— 工作流、脚本宿主、外部 API 与 SDK
- [`docs/qa-matrix-27.md`](./docs/qa-matrix-27.md) —— 27 面板验收用例矩阵
- `docs/` 中其余文件（`ui-redesign.md`、`category-shell-contract.md`、`games-contract.md`、`search-aggregation-contract.md`、`plugin-runtime-contract.md`、`plugins-ecosystem-contract.md`、`ops-update-contract.md`、`perf-*.md`、`HANDOVER.md` 等）为 0.5.0 时期设计文档，部分内容已被 0.6.0 架构取代，仅作历史参考。

---

## 数据与隐私

- 敏感值（模型 API key、搜索 / WebDAV 密码等）经 Windows DPAPI（当前用户作用域）加密后存入 `v6\secrets\vault.json`；**换机器 / 换用户复制数据目录后需要重新输入 key**（旧密文解不开的条目在迁移报告中计为 `locked`，不会丢失原数据）。
- 数据默认只存在本机。仅当你主动配置并触发时才会联网：模型请求、搜索服务商、MCP 服务器、插件市场索引、可选组件 / 模型 / OCR 语言包 / Whisper 模型下载、外部 API（仅本机回环、默认关闭）。
- 工具调用与副作用操作遵循内核权限预设并弹出审批卡；脚本运行在受限宿主中；v3 插件 UI 半运行在沙箱 iframe 中。内核 sidecar 与本地推理服务不是操作系统级沙箱。

---

## 已知限制

- **仅 Windows x64**：依赖 WebView2、DPAPI、NSIS / MSI 与 `windows-sys`。
- 0.5.0 的「备份与同步」「自动更新」「性能诊断」设置页未迁入 0.6.0 新设置面板；对应 Rust 宿主命令（`backup` / `webdav_*` / `update` / `components_*` 等）保留在 `src/host` 桥中，设置 → 数据页仅展示说明。「设置 → 诊断」提供内核状态、日志尾、诊断报告与面板错误。
- 内置 `llama-server` / `sd-server` 为 CPU 构建；本地模型文件需自行准备；视频转码（ffmpeg）与 ffprobe 为可选组件，未安装时视频面板降级为仅登记。
- 语音转写需要 whisper 可选组件（或 Python `faster-whisper`）；OCR 中文语言包与搜索服务商均需联网获取。
- 部分面板（翻译、绘图、团队、搜索、音乐 / 播客下载等）依赖相应 API key、外部服务或本地模型，未配置时不可用。
- Cohere / 文心（qianfan）等自定义路由的线上兼容性未做真机联网验证；0.6.0 的测试均使用本地桩端点。
- 安装包内含 LGPL-3.0 组件 `@img/sharp-win32-x64`（libvips）与 DSH 0.4.0-rc.2（MIT）；完整清单见安装目录 `resources\kernel\THIRD_PARTY_NOTICES.txt`。

---

## 许可

[MIT License](./LICENSE) © 2026 qxkt222

内置运行时的版权与许可见安装包内 `THIRD_PARTY_NOTICES.txt`（由 `scripts/gen-third-party-notices.mjs` 从 vendored 包的 LICENSE 文本汇总；含 DSH 0.4.0-rc.2 的 339 个包与 sidecar 运行期依赖附录），上游项目：DeepSeek Harness（MIT，0.4.0-rc.2）、[Node.js](https://nodejs.org/)（MIT 等）、[llama.cpp](https://github.com/ggml-org/llama.cpp)（MIT）、[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)（MIT）、[tesseract.js](https://github.com/naptha/tesseract.js)（Apache-2.0）、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)（MIT）。
