# 交接文档 — UI 重设计（2026-12-06 暂停点）

> 用户暂离，本文记录**停在哪、还剩什么、怎么接着干**。
> 架构细节见 `docs/ui-redesign.md`，历史背景见 `HANDOFF.md`。

## 0. 一句话

UI 重设计 + 全功能域收口已完成。第一轮 VM 验收的 3 个失败项全部修复，工作台补齐，Whisper 增加 Python/faster-whisper 兜底。
当前正在重新构建安装包，待做 4 项定向复验。

## 1. 当前状态（实测）

- 前端：**964 passed / 5 skipped（157 文件）**
- Rust：**476 passed**
- 八项门禁：typecheck / lint / format / test / rustfmt / rust-test / rust-clippy 均绿；`contract` 绿；`ui-contract` 17 面板全过
- 工作区：未提交，约 200 个文件变更
- release 安装包：**正在重建**（旧包 0.3.0 已过期）

## 2. 已完成

### 架构与壳
- 六组侧栏（概览/工作/创作/资源/工具/系统）→ 17 个面板
- hash 路由 + `useNavStore`（含 localStorage 持久化）
- 白顶栏、浅色状态栏、侧栏可折叠
- 设置从弹窗改为全屏页（外观/生成/数据/语音/快捷键/关于），带搜索与深链接
- `useAppModeStore` 已删除，工作/酒馆隔离改由会话字段表达

### 设计系统
- `src/styles/tokens.css` 蓝白 token
- `src/components/ui/` 19 个基础组件 + Toast/ConfirmDialog/CommandPalette

### 功能域
- 对话：会话三段式、编辑重发、Fork、导出、会话级知识库挂载
- 团队：三栏、历史落库
- 翻译：走设置引擎、双栏
- 绘图：队列/进度/取消/历史落库
- 角色扮演/推演：独立面板、修骰子与角色 id 缺陷
- 资源：5 面板 + MCP 启停/编辑 + 预设/正则/缓存统一
- 插件：声明式 JSON、本地/URL 安装、启停卸载、受限 HTTP
- 语音：Whisper UI + 状态机（sidecar 未内置）
- WebDAV：连接测试、列表、下载恢复

### 清理
- 删除 `src/probe/`、`SettingsDialog.tsx` + 5 个旧测试、孤儿 `GeneralTab.tsx`
- 删除 `useAppModeStore`、`marked` 依赖
- 门禁测试基线 180 → 900

### 后端
- 新增 14 条命令，共 103；新表 `team_messages`、`draw_history`、`plugins`

## 3. 本轮修复（已完成，待 VM 复验）

### P0-1：模型删除二次确认【已完成】
- `ModelsPanel.tsx` 与 `ModelsTab.tsx` 两处删除都走 `askConfirm`，文案含「API Key 与模型配置不可恢复」
- 补了取消路径测试

### P0-2：工作台【已完成】
- 新建 `src/components/panels/DashboardPanel.tsx`，`PanelHost` 已接线
- 四块：继续上次（5 会话）/ 最近团队（3 个）/ 运行中任务 / 快捷新建
- 无统计卡；只读 store；空态有引导

### 路由持久化【已完成】
- `useNavStore` 写 `localStorage["nav_panel"]`，初始优先级：hash → localStorage → dashboard

### 消息操作栏【已完成】
- 新建 `MessageActions.tsx` 并接入 `MessageBubble.tsx`，操作栏在气泡内，用户/助手都有

### Whisper Python 兜底【已完成】
- 新增 `src-tauri/resources/whisper/whisper_sidecar.py`（faster-whisper）
- `whisper.rs`：保留 `whisper-cli.exe` 优先，缺失时走 Python；`HF_ENDPOINT` 默认 `hf-mirror.com`
- `.gitignore` 已改为只忽略 llama/sdcpp 二进制，放行该脚本

## 4. 接着干的命令（按顺序）

```bash
cd D:/1233344/二/my-chat

# 1. 补完 P0-1、P0-2 后，跑门禁
for g in contract typecheck lint format test rustfmt rust-test rust-clippy; do
  node scripts/gate.mjs $g || break
done
node scripts/ui-contract.mjs

# 2. 构建（⚠️ 必须先清代理，否则打包报 io: Connection refused）
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy
node node_modules/@tauri-apps/cli/tauri.js build

# 3. 产物
#    src-tauri/target/release/bundle/nsis/My Chat_0.3.0_x64-setup.exe
```

### VM 复验（只验 4 项）

| 编号 | 项 | 预期 |
|---|---|---|
| 2.2 | 路由持久化 | 导航到知识库 → 关闭 → 重启，仍回知识库 |
| 4.2 | 消息操作栏 | 1024 宽下复制/编辑/删除/书签完整可见；右键不再弹原生菜单 |
| 10.3 | 模型删除 | 弹确认；取消不删；确认才删 |
| 新增 | 工作台 | 四块内容有数据、空态友好、点击能跳转 |

## 5. 用户已拍板的决策（不要重问）

- 侧栏六组，含「概览」工作台
- 工作台**不要**大数字统计卡
- 视觉完全 rwmod 化，**保留蓝白**；深蓝通栏与深灰底栏拆除
- 资源类面板全部提到一级导航
- 设置改为独立全屏页
- 半成品全部救活：插件、语音、推演、WebDAV
- 语音用本地 Whisper，模型**首次下载**（不随包）
- 插件为**声明式 JSON**，支持本地文件 + URL 安装
- 已批准删除：probe、旧设置弹窗、`useAppModeStore`、`marked`

## 6. 已知问题 / 阻塞

| 项 | 说明 |
|---|---|
| **whisper-cli.exe 缺失** | 已有 Python/faster-whisper 兜底（`whisper_sidecar.py`），但目标机器需装 `faster_whisper` 且能访问 `hf-mirror.com`。VM 未装 Python 包时仍会提示缺组件 |
| 15 项「无法执行」 | 全部因外网关 + 无模型（对话生成/团队派活/翻译/绘图/RP/WebDAV/Whisper/插件 URL），不是代码问题 |
| 版本号 | 仍是 0.3.0，未升 0.4.0；未提交、未推远端 |
| DPAPI 跨机 | API key 换机器解不开，需重输 |
| 团队/会话数据 | 项目分组、会话知识库挂载仍是 localStorage |
| 语音临时文件 | `voice-temp/` 不自动清理 |

## 7. 本轮踩坑（新增）

1. 受控组件测试要在 `onChange` 回调里同步捕获值，不能事后读 `event.target.value`。
2. prettier 要求 CRLF，批量生成组件后要 `--write`。
3. 多代理并行时，每个代理跑门禁会看到别人的中间状态；只修自己造成的失败。
4. Tauri 入口是 `main.rs`；新命令注册在 `generate_handler!`。
5. 动态 `invoke` 对静态审计不可见，contract 的「未调用」警告不是缺陷。
6. **构建前必须 `unset` 代理变量**，否则 NSIS 打包连死代理报 `Connection refused`。
7. whisper-rs 需要 CMake/MSVC，本机没有，只能 sidecar。

## 8. 文件索引

| 内容 | 位置 |
|---|---|
| 设计总纲 | `docs/ui-redesign.md` |
| VM 验收清单 | `docs/regression-checklist.md` |
| 路由 | `src/router/` |
| 组件库 | `src/components/ui/` |
| 面板容器 | `src/components/panels/` |
| 设置页 | `src/components/settings/settings-pages/` |
| 后端 | `src-tauri/src/commands/` |
| 契约审计 | `scripts/audit.mjs` / `scripts/ui-contract.mjs` |
| 验收截图 | `D:\AgentSandbox\screens\b6\` |
| 任务书存档 | `D:\AgentSandbox\briefs\my-chat-*.md` |
