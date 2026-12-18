# my-chat 交接文档（2026-12-06）

> 这一版对应「UI 重设计 + 全功能域收口」：从深蓝工具条 + 会话列表的老 IDE 壳，
> 换成六组侧栏 + 17 面板 + 工作台的蓝白极简系统。
> 上一版（团队功能）见 git 历史。

## 0. 一分钟上手

```bash
cd D:/1233344/二/my-chat
node scripts/gate.mjs all            # 八项门禁
node scripts/ui-contract.mjs         # 17 面板导航契约
node node_modules/@tauri-apps/cli/tauri.js dev
```

**别用系统 npm shim**，全程 `node node_modules/...`。

## 1. 当前状态

> ⚠️ 最新的暂停点、未完成项与下一步命令以 **`docs/HANDOVER.md`** 为准；本文是架构与背景。

- 八项门禁全绿 + 导航契约通过：**前端 964 passed / 5 skipped（157 文件），Rust 476 passed**
- Tauri command 共 **103 条**（本轮新增 14）
- 本轮是**大改**，工作区改动 ~170 个文件；未提交、未建分支
- VM 真机验收：待跑（`docs/regression-checklist.md`）

## 2. 信息架构（已落地）

```
概览  dashboard  工作台
工作  chat  team  translate  draw
创作  roleplay  simulate
资源  characters  lorebook  knowledge  skills  memory
工具  mcp  plugins  presets
系统  models  settings
```

- 路由：`src/router/routes.ts`（唯一导航源）+ `hashRouter.ts`（`#/panel?k=v`）+ `useNavStore.ts`
- 渲染：`src/router/PanelHost.tsx`，每个面板 lazy + 独立 ErrorBoundary
- 契约检查：`scripts/ui-contract.mjs` 校验「路由表 / 侧栏分组 / PanelHost / i18n」四处一致
- **`useAppModeStore` 已删除**。工作/酒馆不再是顶层模式；RP 与推演是两个普通面板。
  - chat/work 区分保留在会话 store 的 `workSubMode` 与 `Conversation.work_mode`
  - 会话隔离靠 `Character_id` 与 `work_mode` 字段

## 3. 设计系统

- `src/styles/tokens.css`：蓝白 token（`--blue-500: #1a6fb5`、4px 间距阶、11/12/13/15 字号阶、无阴影）
- 深色映射在 `.dark` 下
- `src/components/ui/`：19 个基础组件（Button/IconButton/Input/Textarea/Select/Checkbox/Switch/Card/Panel/Dialog/EmptyState/ErrorState/LoadingState/ListRow/ActivityRow/Badge/Tabs/Breadcrumb/SearchInput/Tooltip）+ Toast/ConfirmDialog/CommandPalette
- 新代码不写字面颜色/字号，用 token 与组件库

## 4. 本轮功能改动

### 对话（`chat`）
- 会话列表三段式（置顶/项目/普通）、标题+正文搜索、内联重命名、归档、删除确认
- 消息：复制、编辑重发（截断后续）、删除、书签、Fork
- 会话导出 Markdown / JSON
- 会话级知识库挂载（多库检索 + 合并 + rerank）

### 团队（`team`）
- 三栏：团队列表 + 子体配置 + 消息区
- 对话历史落库：`team_save_message` / `team_list_messages`
- 事件协议 `team-stream` 未变

### 翻译（`translate`）
- 走设置里的引擎（Google/DeepL/Libre/本地），不再直接 `streamChat`
- 双栏 + 复制/替换/追加；AI 润色可选

### 绘图（`draw`）
- 参数侧栏 + 画布；任务队列支持进度/取消
- 历史落库：`draw_history_*`

### 角色扮演 / 推演
- 两个独立面板，各带 240px 可折叠侧栏
- 修推演骰子两支相同、ContextViewer 角色 id 错用
- 推演配置面板可保存

### 资源 / 工具 / 系统
- 所有 Manager 改为「列表 + 详情抽屉」，统一空/载/错三态
- 所有删除走 `askConfirm`
- MCP 新增启用/禁用开关与编辑
- 插件升级为声明式 JSON：本地/URL 安装、启停、卸载、受限 HTTP（https、不跟随重定向、首次授权）
- 设置成为全屏页（外观/生成/数据/语音/快捷键/关于），带跨页搜索与深链接

### 语音 / 备份
- 本地 Whisper：状态机 + 模型下载引导 + 录音 + 转写，按钮挂在输入框
- WebDAV：连接测试、远端列表、下载恢复（写 marker，**下次启动生效**）

## 5. 后端命令（新增 14）

| 模块 | 命令 |
|---|---|
| 团队 | `team_save_message` `team_list_messages`（`team_delete` 级联清历史） |
| 绘图 | `draw_history_list` `draw_history_save` `draw_history_delete` |
| 插件 | `plugin_list` `plugin_save` `plugin_delete` |
| Whisper | `whisper_status` `whisper_download_model` `whisper_transcribe` `whisper_cancel` |
| WebDAV | `webdav_list` `webdav_download`（`webdav_upload` 原有） |

新 sled 表：`team_messages`、`draw_history`、`plugins`。

## 6. 门禁

```
contract typecheck lint format test rustfmt rust-test rust-clippy
```

- `test` 基线已抬到 **minTests: 900**；成批删测试必须同步改基线并说明
- `contract` = `scripts/audit.mjs`：invoke 名、参数键、i18n key、设置键、模块测试覆盖、团队事件与 DTO
- `ui-contract.mjs` 不在 gate 里，需单独跑（后续可并入 contract）

## 7. 已知问题

1. **whisper-cli.exe 未内置**：后端按 sidecar 查找（resource_dir → 开发目录 → `%APPDATA%\com.my-chat\whisper\` → PATH）。缺文件时 UI 显示「后端未就绪」，转写不可用。需要在验收前补二进制。
2. **DPAPI 密钥跨机解不开**：`CryptProtectData` 用户/机器作用域，复制数据目录到别的机器会 401。
3. **`team:broken` 坏记录**：sled 里有一条坏团队记录，被跳过，不影响功能。
4. **项目分组与会话知识库挂载仍是 localStorage**（`chat_projects`、`conv_kb:<id>`），跨设备不同步。
5. **消息删除/编辑重发是「清空 + 批量重写」**，没有原子命令；大数据量会话可能慢。
6. **Fork 是三次 IPC**（create + batch + rename），可优化为原子命令。
7. **语音临时文件不清理**：`voice-temp/` 下的 webm 由前端写入，未自动删除。
8. **package-lock.json 未同步**：`marked` 已从 package.json 移除，lockfile 还有条目，下次 install 会自动清理。
9. **`useAppModeStore` 删除后的旧 localStorage 残留**：`app_mode` / `tavern_sub_mode` 键不再读取，无害。

## 8. 踩过的坑（本轮新增）

1. **受控组件的 `fireEvent.change` 断言**：事件处理后会按 props 复位 DOM value，必须**在 onChange 回调里同步捕获**，不能事后读 `event.target.value`。
2. **prettier `endOfLine: crlf`**：新文件若是 LF 行尾，`format` 闸门直接红。批量生成组件后要跑一次 `--write`。
3. **多代理并行改同一工作区**：每个代理跑门禁时会看到别人的中间状态。任务书必须写明「只修自己造成的失败」，最终由主代理统一跑全量。
4. **Tauri 入口是 `main.rs` 不是 `lib.rs`**：新增命令注册在 `main.rs` 的 `generate_handler!`。
5. **动态 invoke 对静态审计不可见**：`call(command, args)` 这种写法让 `audit.mjs` 看不到字符串，contract 会报「Rust 命令前端未调用」的警告，不是缺陷。
6. **whisper-rs 需要 CMake/MSVC**：本机没有，只能走 sidecar。

## 9. 文件索引

| 内容 | 位置 |
|---|---|
| 设计总纲 | `docs/ui-redesign.md` |
| VM 验收清单 | `docs/regression-checklist.md` |
| 路由 | `src/router/` |
| 组件库 | `src/components/ui/` |
| 面板容器 | `src/components/panels/` |
| 设置页 | `src/components/settings/settings-pages/` |
| 团队后端 | `src-tauri/src/commands/team/` |
| Whisper | `src-tauri/src/commands/whisper.rs` |
| 插件 | `src/plugin/` + `src-tauri/src/commands/plugin.rs` |
| 契约审计 | `scripts/audit.mjs` / `scripts/ui-contract.mjs` |
| 历史进展 | `PROGRESS.md` |
