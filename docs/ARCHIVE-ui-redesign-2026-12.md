# my-chat 存档：UI 重设计 + 全功能域收口

> 日期：2026-12-06 ~ 2026-12-13
> 仓库：`D:/1233344/二/my-chat`（Tauri 2 + React 19 + Rust，bin crate）
> 本文是这一轮的完整存档，供下一轮更大规模更新接手。

---

## 1. 一句话

把 my-chat 从「深蓝工具条 + 会话列表」的老 IDE 壳，重构成「六组侧栏 + 17 面板 + 工作台」的蓝白极简系统；同时收口了插件、语音、翻译、绘图、团队、MCP 等一堆半成品。

---

## 2. 当前状态快照

| 项 | 值 |
|---|---|
| 版本号 | 0.3.0（**未升**，下一轮发版前要改） |
| 前端测试 | 964 passed / 5 skipped（157 文件） |
| Rust 测试 | 476 passed |
| Tauri 命令 | 103 条（本轮新增 14） |
| 八项门禁 | contract / typecheck / lint / format / test / rustfmt / rust-test / rust-clippy 全绿 |
| 导航契约 | `node scripts/ui-contract.mjs` 17 面板 / 6 分组全过 |
| release 安装包 | NSIS 336MB / MSI（已构建，VM 定向复验 5/5 通过） |
| **版本库** | **未提交，约 200 个文件变更**（用户选择先不提交） |
| VM 全量验收 | 第一轮 28 通过 / 3 失败 / 15 无法执行；3 个失败项已修，定向复验通过 |

---

## 3. 新架构

### 3.1 信息架构（六组 / 17 面板）

```
概览  dashboard  工作台
工作  chat  team  translate  draw
创作  roleplay  simulate
资源  characters  lorebook  knowledge  skills  memory
工具  mcp  plugins  presets
系统  models  settings
```

### 3.2 路由与状态

- `src/router/routes.ts` — 唯一导航源（panel id、分组、图标、快捷键）
- `src/router/hashRouter.ts` — `#/panel?k=v` 解析
- `src/router/useNavStore.ts` — panel 状态 + `localStorage["nav_panel"]` 持久化
- `src/router/PanelHost.tsx` — 按 panel lazy 渲染，每个面板独立 ErrorBoundary
- `src/components/panels/` — 各面板容器
- **`useAppModeStore` 已删除**：工作/酒馆不再是顶层模式
  - chat/work 区分保留在 `Conversation.work_mode` 与会话 store 的 `workSubMode`
  - RP 会话隔离靠 `character_id`

### 3.3 设计系统

- `src/styles/tokens.css` — 蓝白 token：`--blue-500: #1a6fb5`、4px 间距阶、11/12/13/15 字号阶、无阴影
- `src/components/ui/` — 19 个基础组件：
  Button、IconButton、Input、Textarea、Select、Checkbox、Switch、Card、Panel、Dialog、EmptyState、ErrorState、LoadingState、ListRow、ActivityRow、Badge、Tabs、Breadcrumb、SearchInput、Tooltip
- 另有 Toast、ConfirmDialog（`askConfirm`）、CommandPalette
- 规则：新代码不写字面颜色/字号，一律 token + 组件库

---

## 4. 本轮交付（按功能域）

### 对话 `chat`
- 会话列表三段式（置顶/项目/普通）、标题+正文搜索、内联重命名、归档、删除确认
- 消息：复制、编辑重发（截断后续）、删除、书签、Fork
- 导出 Markdown / JSON
- 会话级知识库挂载（多库检索 + 合并 + rerank）
- 消息操作栏在气泡内，用户/助手都有，1024 宽不裁切

### 团队 `team`
- 三栏：团队列表 + 子体配置 + 消息区
- 历史落库：`team_save_message` / `team_list_messages`
- `team-stream` 事件协议未变

### 翻译 `translate`
- 走设置里的引擎（Google/DeepL/Libre/本地），不再直接 `streamChat`
- 双栏 + 复制/替换/追加；AI 润色可选

### 绘图 `draw`
- 参数侧栏 + 画布；任务队列：进度/取消
- 历史落库：`draw_history_list` / `save` / `delete`

### 角色扮演 / 推演
- 两个独立面板，各带可折叠侧栏
- 修：推演骰子两支相同、ContextViewer 拿会话 id 当角色 id
- 推演配置面板可保存

### 资源面板
- 角色卡、世界书、知识库、技能、记忆：统一「列表 + 详情抽屉」
- 所有删除走 `askConfirm`
- 知识库分批渲染、命中高亮；记忆按标签筛选

### 工具面板
- MCP：启用/禁用开关、编辑、删除确认
- 插件：声明式 JSON（schemaVersion 1），本地/URL 安装、启停、卸载、受限 HTTP（https、不跟随重定向、首次授权）
- 预设/正则/缓存：统一保存语义

### 系统面板
- 模型与服务商：删除二次确认（文案写清 API Key 不可恢复）
- 设置：全屏页，外观/生成/数据/语音/快捷键/关于，跨页搜索 + 深链接

### 语音 / 备份
- 本地 Whisper：状态机（检测 → 下载 → 录音 → 转写）
- sidecar 两条路线：`whisper-cli.exe` 优先；缺失时走 Python `faster_whisper`（`HF_ENDPOINT=https://hf-mirror.com`）
- WebDAV：连接测试、远端列表、下载恢复（写 marker，下次启动生效）

### 工作台 `dashboard`
- 继续上次（最近 5 会话）、最近团队（3 个）、运行中任务、快捷新建
- 明确**不做**大数字统计卡

---

## 5. 后端

### 5.1 新增命令（14）

| 模块 | 命令 |
|---|---|
| 团队 | `team_save_message` `team_list_messages`（`team_delete` 级联清历史） |
| 绘图 | `draw_history_list` `draw_history_save` `draw_history_delete` |
| 插件 | `plugin_list` `plugin_save` `plugin_delete` |
| Whisper | `whisper_status` `whisper_download_model` `whisper_transcribe` `whisper_cancel` |
| WebDAV | `webdav_list` `webdav_download`（`webdav_upload` 原有） |

### 5.2 新 sled 表

`team_messages`、`draw_history`、`plugins`。

### 5.3 Whisper sidecar

- `src-tauri/resources/whisper/whisper_sidecar.py`
- 三种模式：`--download` / `--transcribe` / `--status`
- runner 选择：`whisper-cli.exe` → Python + sidecar → 明确报错
- 模型：ggml（whisper.cpp）或 faster-whisper 缓存目录，`whisper_status` 两种布局都认

---

## 6. 用户拍板的决策（不要再问）

- 侧栏六组，含「概览」工作台
- 工作台**不要**大数字统计卡
- 视觉完全 rwmod 化，**保留蓝白**；深蓝通栏与深灰底栏拆除
- 资源类面板全部提到一级导航
- 设置改为独立全屏页
- 半成品全部救活：插件、语音、推演、WebDAV
- 语音用本地 Whisper，模型首次下载（不随包）
- 插件为声明式 JSON，支持本地文件 + URL 安装
- 已批准删除：probe、旧设置弹窗、`useAppModeStore`、`marked`

---

## 7. 踩坑清单（可复用）

1. **受控组件的 `fireEvent.change` 断言**：事件处理后会按 props 复位 DOM value，必须在 `onChange` 回调里同步捕获值，不能事后读 `event.target.value`。
2. **prettier `endOfLine: crlf`**：新文件若是 LF 行尾，`format` 闸门直接红；批量生成组件后要跑一次 `--write`。
3. **多代理并行改同一工作区**：每个代理跑门禁会看到别人的中间状态；任务书必须写明「只修自己造成的失败」，最终由主代理统一跑全量。
4. **Tauri 入口是 `main.rs` 不是 `lib.rs`**：新增命令注册在 `generate_handler!`。
5. **动态 `invoke` 对静态审计不可见**：`call(command, args)` 这种写法让 `audit.mjs` 看不到字符串，contract 会报「Rust 命令前端未调用」的警告，不是缺陷。
6. **构建前必须 `unset` 代理变量**：否则 NSIS 打包连死代理报 `io: Connection refused`。缓存（NSIS/WiX/WebView2）其实齐全，问题只在环境变量。
7. **`whisper-rs` 需要 CMake/MSVC**：本机没有，只能 sidecar。
8. **`src-tauri/resources/` 被 .gitignore 整体忽略**：新增源码文件（如 Python sidecar）要改规则放行，否则 clone 后构建缺文件。
9. **`noUncheckedIndexedAccess`**：`arr[0]` 可能是 undefined，要显式兜底。
10. **Tauri WebView2 禁用 `window.confirm`**：用 `askConfirm`。

---

## 8. 已知问题 / 未验证

| 项 | 说明 |
|---|---|
| **15 项功能未真机端到端** | 对话生成、团队派活、翻译、绘图、RP/推演、WebDAV、Whisper 真转写、插件 URL 安装、模型刷新。VM 无模型/无外网，只验证了 UI 与错误路径 |
| **Whisper 真转写未验** | VM 无 Python 包；宿主机有 `faster_whisper`，但未做端到端 |
| **版本号 0.3.0** | 未升，发版前要改 |
| **200+ 文件未提交** | 用户选择先不提交 |
| DPAPI 跨机 | API key 换机器解不开 |
| 项目分组 / 会话知识库挂载 | 仍用 localStorage，跨设备不同步 |
| 消息删除 / 编辑重发 | 清空 + 批量重写，无原子命令 |
| Fork | 三次 IPC，可优化为原子命令 |
| 语音临时文件 | `voice-temp/` 不自动清理 |
| `team:broken` 坏记录 | sled 历史遗留，被跳过 |
| package-lock | `marked` 已移除依赖但 lockfile 未同步 |

---

## 9. 下一轮大规模更新的起点

### 9.1 扩展点（架构已为扩展留好）

- **加面板**：`routes.ts` 加 id + 分组 → `PanelHost` 加分支 → 新建 `components/panels/XxxPanel.tsx` → 跑 `ui-contract.mjs`
- **加组件**：`components/ui/` 按现有 props 风格
- **加命令**：`src-tauri/src/main.rs` 注册 + `src/lib/ipc/*` wrapper + `audit.mjs` 契约自动校验
- **加设置项**：`settings-pages/` 下新建子页，深链接自动支持

### 9.2 建议优先补的洞

1. 真机端到端：在宿主机（有模型）补测对话/团队/翻译/绘图/推演
2. Whisper 端到端：宿主机已装 `faster_whisper`，可直接试
3. 原子命令：`delete_message` / `truncate_messages` / `fork_conversation`
4. 持久化上移：项目分组、会话知识库挂载进 sled
5. 版本号与发布流程

### 9.3 门禁命令

```bash
cd D:/1233344/二/my-chat
for g in contract typecheck lint format test rustfmt rust-test rust-clippy; do
  node scripts/gate.mjs $g || break
done
node scripts/ui-contract.mjs

# 构建（必须先清代理）
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy
node node_modules/@tauri-apps/cli/tauri.js build
```

---

## 10. 文件索引

| 内容 | 位置 |
|---|---|
| 设计总纲 | `docs/ui-redesign.md` |
| 暂停点 / 交接 | `docs/HANDOVER.md` |
| 架构背景 | `HANDOFF.md` |
| VM 验收清单 | `docs/regression-checklist.md` |
| 路由 | `src/router/` |
| 组件库 | `src/components/ui/` |
| 面板容器 | `src/components/panels/` |
| 设置页 | `src/components/settings/settings-pages/` |
| 团队后端 | `src-tauri/src/commands/team/` |
| Whisper | `src-tauri/src/commands/whisper.rs` + `resources/whisper/whisper_sidecar.py` |
| 插件 | `src/plugin/` + `src-tauri/src/commands/plugin.rs` |
| 契约审计 | `scripts/audit.mjs` / `scripts/ui-contract.mjs` |
| 本轮任务书 | `D:\AgentSandbox\briefs\my-chat-*.md` |
| 验收截图 | `D:\AgentSandbox\screens\b6\`、`b7-evidence/` |
