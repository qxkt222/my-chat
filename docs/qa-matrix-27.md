# 27 面板 QA 矩阵（0.6.0 · W9）

- 生成：W9-I（integration-qa，2027-01-01）；版本基线 `0.6.0`（HEAD `ce7a319` + W9-I 改动）。
- 目的：一张表看清 **27 个内置面板**各自的实现目录、自动化用例（面板单测 + 全应用 e2e）、e2e 主路径最小交互、
  真窗截图索引约定与已知缺口；并汇总联调发现的面板 / 壳级 issue（只记录，不改他人面板）。
- 口径：
  - 「面板单测」= `src/panels/<id>/**/*.test.*`（插件面板的组件测试在 `tests/plugins/plugins-panel.test.tsx`）的用例数（`it/test(` 计数，2027-01-01 实测）；
  - 「e2e」= `src/test/e2e/panels.e2e.test.tsx`（每面板 1 条，内含空态渲染 → 有数据态渲染 → 主路径最小交互）；
  - 「真窗截图」= 1024×768 真 WebView2 截图，约定落在 `D:/AgentSandbox/briefs/my-chat-0.6.0/evidence/W9/panel-<id>.png`，由 **W9-accept 代理**填充（本表只留约定）；
  - 缺口来源：W9-A/B/C/D/E 报告 + 本次 e2e 联调实测。

## 1. 自动化证据（jsdom 层）

| 文件 | 用例数 | 覆盖 |
|---|---:|---|
| `src/test/e2e/panels.e2e.test.tsx` | 28 | 27 面板 ×（空态 / 有数据态 / 主路径最小交互，断言无 `console.error` 且无 `panel-error` 错误卡）+ 1 条规格覆盖断言（`BUILTIN_PANEL_IDS` 恰 27 个且每个都有 e2e 规格） |
| `src/test/e2e/shell.e2e.test.tsx` | 14 | 路由表（27 面板 + 旧别名 + 回退）/ 整壳导航与跨空间深链 / 命令面板（跳转段 27 项 + 搜索段 + 真实面板承接）/ `@` 引用源（真实 notes 注册 → 命令面板）/ 深链（`notes?id`、`todo?tab=automation`、`gallery?asset`、`settings?tab=performance`、`translate?to&text`）/ 通知中心 / NowPlayingBar + 状态栏 / 次级窗口（主窗口深链 + `SecondaryWindowHost` 真实 pip/game 面板）/ 内核降级占位与恢复 |
| `src/test/e2e/mockExtensions.test.ts` | 6 | `mockKernel.useDefaults` 开关与 empty/seeded 两态、写操作落在表内 store、DSH 原生 ns 默认返回、默认流、`createMockServices` 默认启用、`mockHost` 新可选项 |
| **合计** | **48** | `node node_modules/vitest/vitest.mjs run src/test/e2e` → 3 文件 / 48 passed |

mock 扩展（`src/test/mockKernel.ts`、`src/test/mockHost.ts`，均保持既有 API 与缺省行为兼容）：

- `createMockKernel({ useDefaults: true | "empty" | "seeded" })`：启用 `src/test/e2e/rpcDefaults.ts` 的开箱应答表
  （8 个新面板全部 ns/method + DSH 原生 `session / characters / memory / permissionPresets / workspace / workspaceFiles /
  terminal / job / directoryPicker / agentPresets / llm` 等 + 其余 my-chat ns）；缺省（不传）仍为「未注册即抛 `mock/not-found`」。
  优先级：显式 `handle/options.rpc` → `options.defaultHandler` → 默认表 →（启用时）`{}` 兜底。
- 默认流：`workspace/follow`（seeded 基线帧）、`job/list`（空 rows 帧）、`terminal/attach`（seeded snapshot+output）。
- `createMockServices()` 自建 kernel 时默认 `useDefaults: true`（显式 `kernelOptions.useDefaults: false` 可关）。
- `createMockHost({ transcribeResult, whisperStatus, extractedText, ocrText, clipboardImage })` 新增可选项（缺省值与旧版一致）。

## 2. 27 面板矩阵

| 面板 id | 路由 | 实现目录 | 面板单测（文件/用例） | e2e 主路径最小交互（默认应答表） | 真窗截图约定 | 已知缺口（摘要，详见 §4） |
|---|---|---|---|---:|---|---|
| dashboard | `#/dashboard` | `src/panels/dashboard/` | `DashboardPanel.test.tsx`、`dashboard.logic.test.ts` / 26 | 点「刷新」→ 重新拉 `notes/list` 等来源；seeded 首屏含会话/笔记数据 | `evidence/W9/panel-dashboard.png` | 无新增 |
| chat | `#/chat`、`#/chat?conv=<id>` | `src/panels/chat/` | `ChatPanel.test.tsx`、`chat.api.test.ts`、`chat.conversation.test.ts`、`chat.logic.test.ts` / 87 | seeded：点会话行 `chat-open-s-e2e-1` → `session/follow` 流 + 输入区；空态渲染 composer | `evidence/W9/panel-chat.png` | 既有（W8-A 报告）；无 W9 新增 |
| team | `#/team` | `src/panels/team/` | `TeamPanel.test.tsx`、`api.test.ts`、`logic.test.ts` / 86 | 空态：点「新建团队」`team-new` → `team-editor` | `evidence/W9/panel-team.png` | 既有（W8-D 报告）；无 W9 新增 |
| translate | `#/translate?to=&text=` | `src/panels/translate/` | `index.test.tsx`、`translate-lib.test.ts` / 21 | 输入「hello」点翻译 → `translate/translate` 调用且译文含 hello；深链 `?to=en&text=hello` 带入参数 | `evidence/W9/panel-translate.png` | 既有（W7-C 报告）；无 W9 新增 |
| draw | `#/draw` | `src/panels/draw/` | `draw.test.tsx`、`api.test.ts`、`logic.test.ts` / 52 | seeded：点历史「继续创作」`draw-history-continue-0` → 提示词回填；默认应答 `media/imageGenerate` 返回 `media/unavailable`（失败分支有 UI） | `evidence/W9/panel-draw.png` | 既有（W7-D 报告）；本次未接真实出图 |
| notes | `#/notes`、`#/notes?id=<id>` | `src/panels/notes/` | `notes.test.tsx`、`api.test.ts`、`logic.test.ts` / 56 | 空态：点「写第一条笔记」`notes-empty-create` → `notes/create` → 编辑器打开；seeded：搜索「项目」→ `notes/search` 结果含「项目计划」 | `evidence/W9/panel-notes.png` | 会话→笔记未实现；无保存对话框/目录选择器；`?q=` 深链不预填搜索（e2e 发现）；>100 条无加载更多；**W9-fix 已修**：保存后 Inspector 出链/反链即时刷新（保存成功后重取 `notes/get`） |
| todo | `#/todo`、`#/todo?tab=automation` | `src/panels/todo/` | `todo.test.tsx`、`todo.api.test.tsx`、`todo.logic.test.tsx` / 73 | 空态：快速添加「写周报」→ `todo/create` → 任务入列；seeded：切「自动化」tab → `workflows/list` 含「每日摘要」 | `evidence/W9/panel-todo.png` | 自动化 tab 仅改名/启停/立即运行/清空历史（无新建/删除/步骤级编辑/运行中取消）；`move/reschedule/reminders/sweepReminders/stats` 未在 UI 用；项目无重命名；提醒无回执列表；**W9-fix 已修**：中栏任务列表改 `@/ui/kit VirtualList` 虚拟化（分组标题+任务行拍平；1000 条仅渲染可见窗口） |
| code | `#/code` | `src/panels/code/` | `CodePanel.test.tsx`、`code.logic.test.ts` / 40 | seeded：文件树点 `README.md` → `workspaceFiles/read` → 打开编辑器标签页 | `evidence/W9/panel-code.png` | **终端只读**（`KernelClient` 无 mux 上行 send，`src/panels/code/api.ts:345-353` / W9-D §9-1）；外部工作区保存被 `host.fs` 守卫拒（`host/denied`）；选区 `@` 未做 |
| rss | `#/rss` | `src/panels/rss/` | `rss.test.tsx`、`api.test.ts`、`logic.test.ts`、`sanitize.test.tsx` / 55 | 空态：填 URL 点添加订阅 → `rss/addFeed` → 侧栏出现新源；seeded：点条目 → `rss/getItem` → 正文渲染（净化后） | `evidence/W9/panel-rss.png` | 今日摘要定时投递/自动刷新未接线；>100 条无加载更多；保存到知识库依赖 knowledge 可用；**W9-fix 已修**：滚动保留按 `fetchedAt` 计龄（新抓取的旧 `pubDate` 条目不再被同次刷新清空，列表不再恒 0） |
| knowledge | `#/knowledge` | `src/panels/knowledge/` | `knowledge.test.tsx`、`api.test.ts`、`logic.test.ts` / 32 | 空态：点「新建知识库」→ 填名提交 → `knowledge/createBase` → 列表出现 | `evidence/W9/panel-knowledge.png` | 既有（W8-E 报告） |
| skills | `#/skills` | `src/panels/skills/` | `SkillsPanel.test.tsx`、`api.test.ts`、`logic.test.ts` / 49 | 空态：点「新建技能」`skills-new` → `skill-editor` | `evidence/W9/panel-skills.png` | 既有（W8-F 报告）；DSH 原生目录无会话时显示 unavailable（优雅降级） |
| memory | `#/memory` | `src/panels/memory/` | `memory.test.tsx`、`api.test.ts`、`logic.test.ts` / 28 | 空态：新建记忆 → 填内容保存 → `memory/save` → 列表出现 | `evidence/W9/panel-memory.png` | 既有（W8-E 报告） |
| mcp | `#/mcp` | `src/panels/mcp/` | `McpPanel.test.tsx`、`mcp.api.test.ts`、`mcp.logic.test.ts` / 62 | 空态：点「添加服务器」`mcp-new-server` → `mcp-server-editor` | `evidence/W9/panel-mcp.png` | **仅 stdio transport**（无 http/sse 服务器配置 UI） |
| plugins | `#/plugins` | `src/panels/plugins/` | `tests/plugins/plugins-panel.test.tsx` / 17（另有 `tests/plugins/*` 运行时测试不计入面板用例） | 空态：切「市场」tab → `plugins-market` + `market/listSources` | `evidence/W9/panel-plugins.png` | 既有（W8-H 报告）；`vite build` 分包未在本文件覆盖 |
| presets | `#/presets`、`?tab=prompts\|regex\|usage` | `src/panels/presets/` | `PresetsPanel.test.tsx`、`presets.logic.test.ts` / 36 | 空态：切「用量」tab → `presets/usage` | `evidence/W9/panel-presets.png` | 既有（W7-E 报告） |
| models | `#/models` | `src/panels/models/` | `ModelsPanel.test.tsx` / 16 | 空态：切「模型」tab → `models-default-section`；默认应答 `providers/presets` 提供 1 张 Mock 预设卡 | `evidence/W9/panel-models.png` | 既有（W8-G 报告） |
| settings | `#/settings?tab=<appearance\|generation\|kernel\|data\|voice\|shortcuts\|extensions\|about\|reports>` | `src/panels/settings/` | `SettingsPanel.test.tsx` / 17 | 空态：点「关于」tab → `settings-about-app-version` | `evidence/W9/panel-settings.png` | 既有（W8-G 报告）；旧 tab 别名 `performance → reports` 可用 |
| roleplay | `#/roleplay` | `src/panels/roleplay/` | `RoleplayPanel.test.tsx`、`api.test.ts`、`logic.test.ts` / 80 | 空态：点「新对话」`rp-new-chat` → 角色卡选择器；seeded：选择器列出「示例角色」 | `evidence/W9/panel-roleplay.png` | 既有（W8-B 报告） |
| simulate | `#/simulate` | `src/panels/simulate/` | `simulate.test.tsx`、`api.test.ts` / 33 | 空态：点「新建推演」`sim-new-button` → `sim-new-form`；seeded：列表显示「示例推演」 | `evidence/W9/panel-simulate.png` | 既有（W8-C 报告）；seeded 会话记录来自默认应答表（真实推演回合需真内核） |
| search | `#/search` | `src/panels/search/` | `index.test.tsx`、`search-lib.test.ts` / 28 | seeded：输入「量子纠缠」点搜索 → `searchWeb/search` → 结果项可见 | `evidence/W9/panel-search.png` | **不消费 `?q=`**：命令面板「全库搜索」跳 `#/search?q=…` 后不预填、不自动执行（e2e 发现，P2） |
| games | `#/games`、`#/games?play=<id>`、`#/games?play=<id>&standalone=1` | `src/panels/games/` | `GamesPanel.test.tsx` / 17（另有 `src/games/**` 引擎/游戏单测） | 空态：分类筛选「益智」`games-filter-puzzle` 激活；seeded：点 `game-play-g2048` → GameShell（`game-back`）→ 返回 | `evidence/W9/panel-games.png` | jsdom 下 canvas `getContext` 未实现（虚拟控制台提示，非 `console.error`；真窗正常）；其余既有（W7-B/W8-flake 报告） |
| music | `#/music` | `src/panels/music/` + `src/shell/nowplaying/` | `MusicPanel.test.tsx`、`api.test.ts`、`logic.test.ts` / 34（+ `src/shell/nowplaying/controller.test.ts`） | 空态：粘贴文件夹路径 → `music/scanFolder`（W9-fix：去掉 `host.fs.stat` 预校验，普通用户目录可直接扫描）→ 曲目入列；seeded：点播放 → `music/setPlayerState` | `evidence/W9/panel-music.png` | 远端播客音频受 CSP `media-src` 限制（需先下载）；无目录选择器（粘贴路径；**W9-fix 已修**：直接 `music/scanFolder`，不再被 `host.fs.stat` 白名单误拒 `ui/host-check-failed`）；媒体键未做；重启恢复队列仅在打开 music 面板时触发 |
| video | `#/video`、`#/video?mini=<id>` | `src/panels/video/` + `src/shell/nowplaying/` | `VideoPanel.test.tsx`、`api.test.ts`、`logic.test.ts` / 37 | 空态：`video-empty-add-file` → `host.dialog.openFile` → `video/add` → 海报墙；seeded：点卡片进播放页（不崩） | `evidence/W9/panel-video.png` | 无目录选择器（**W9-fix 已修**：直接 `video/scan`，不再被 `host.fs.stat` 白名单误拒）；字幕为 DOM 叠加层（非原生 `<track>`）；无「同目录系列」分组（按当前列表顺序连播）；视频不参与睡眠定时 |
| gallery | `#/gallery`、`#/gallery?asset=<id>` | `src/panels/gallery/` | `gallery.test.tsx`、`gallery.api.test.tsx`、`gallery.logic.test.tsx` / 45 | seeded：点 `gallery-asset-asset-1` → 灯箱（含描述）→ 关闭 | `evidence/W9/panel-gallery.png` | **等高网格**（非瀑布流）；相册无重命名 UI；无导出按钮；无手势平移（缩放按钮 100%–400%）；标签仅在灯箱内编辑、无按标签筛选 |
| companion | `#/companion`、`#/companion?id=<id>` | `src/panels/companion/` | `companion.test.tsx`、`api.test.ts`、`logic.test.ts` / 51 | 空态：填名字/人设 → `companion-new-submit` → `companion/create` → 进入对话；seeded：输入并发送 → `session/prompt`（无发送错误） | `evidence/W9/panel-companion.png` | **语音输入 = 选音频文件转写**（无 `MediaRecorder` 录音管线，`host.components.transcribe` 只收文件路径）；头像仅字段不读字节；`setEmotion/addAffinity` 无手动 UI 入口；深链 `?id=` 支持但切换伙伴不改 hash |
| characters | `#/characters` | `src/panels/characters/` | `CharactersPanel.test.tsx` / 20 | 空态：点「新建角色」`characters-new` → `character-editor` | `evidence/W9/panel-characters.png` | 既有（W7-B 报告） |
| lorebook | `#/lorebook` | `src/panels/lorebook/` | `LorebookPanel.test.tsx` / 16 | 空态：点「新增条目」`lorebook-add-entry` → `entry-editor` | `evidence/W9/panel-lorebook.png` | 既有（W7-B 报告） |

> 合计：面板单测文件 65 个 / 用例 1114（`it/test(` 计数，含插件面板 `tests/plugins/plugins-panel.test.tsx` 的 17 条；精确数以 `vitest run` 为准）；e2e 48（见 §1）。
> W9-accept 截图清单（待填）：上表 27 个 `evidence/W9/panel-<id>.png`；如某面板真窗未覆盖，在 `evidence/W9/` 下留 `README` 或 `*.log` 说明。

## 3. e2e 联调发现（跨面板 / 壳级，未改他人代码）

| 级别 | 位置 | 症状 | 建议 |
|---|---|---|---|
| P2 | `src/panels/search/index.tsx`（全文无 `props.params` 读取） | 命令面板搜索段动作「全库搜索」跳 `#/search?q=<query>`（`src/shell/paletteBuiltin.ts`），搜索面板不读 `q`：不预填输入框、不自动执行搜索；用户需再输入一次。**状态：W9-close2 已修复**（读 `params.get("q")` 预填并按现有搜索逻辑自动搜一次、q 变化同步；回归用例见 `src/panels/search/index.test.tsx`「SearchPanel 深链 ?q=（命令面板全库搜索）」2 条） | search owner 在挂载时读 `params.get("q")` 预填并可自动触发一次搜索（与 translate 的 `?to=&text=` 同模式） |
| P2 | `src/panels/notes/useNotes.ts:129`（只读 `params.get("id")`） | 命令面板搜索段动作「笔记搜索」跳 `#/notes?q=<query>`（`paletteBuiltin`），notes 面板不读 `q`：不进入搜索态；需用户手动在 `notes-search` 输入。**状态：W9-close2 已修复**（`query` 初值取 `params.get("q")` 并进入 `loading` 搜索态、`params` 事件同步；回归用例见 `src/panels/notes/notes.test.tsx`「notes panel · 深链 ?q=（命令面板笔记搜索）」2 条） | notes owner 读取 `q` 初值写入 `query` 并触发搜索（与 `?id=` 同模式） |
| 信息 | `src/games/builtin/g2048.tsx`（e2e 渲染时） | jsdom 不实现 `HTMLCanvasElement.getContext`，渲染 2048 时 jsdom 虚拟控制台打印一条 "Not implemented"；不是 `console.error`，不影响断言；真 WebView2 无此问题 | 无需处理（测试环境限制） |
| 信息 | `src/panels/companion/useCompanion.ts:632-680` | 发送消息后依赖 `session/wait` + `session/events` 的 assistant 事件渲染回复气泡；mock 默认事件流为空 → 回合正常结束（无错误、无 pending），无回复气泡 | mock 限制，非产品缺陷；真实内核见 W9-E 与 W9-accept |
| 信息 | `src/panels/translate/index.tsx` vs `src/shell/paletteBuiltin.ts` | 其它面板深链 `#/translate?to=&text=` 正常；`#/search?q=`、`#/notes?q=` 两处见上 | 同上 |

> 结论：27 个面板在空态与有数据态下经真实 `PanelHost` + 真实 `PANEL_LOADERS` 懒加载渲染均 **不抛错、无 `console.error`、无错误卡（`panel-error`）**；
> 27 个面板的主路径最小交互全部走通。未发现需要回派 owner 的 P0/P1 面板缺陷；仅 2 条 P2 深链参数未消费（上表），由主代理裁决是否回派 search / notes owner。
> 追踪：上表 2 条 P2 深链参数未消费已由 **W9-close2 修复**（search/notes 各自消费 `?q=`，各 +2 回归用例；原记录保留作历史）。

## 4. 各面板已知缺口（汇总自 W9-A/B/C/D/E 报告与本次联调）

- **notes（W9-A）**：Inspector 保存后不刷新（W9-accept P2-1）**W9-fix 已修**：`persistSave` / 修订恢复 / AI 应用成功后重取 `notes/get` 并合并 links/backlinks（回归用例 `notes.test.tsx`「W9-fix P2-1：保存含 [[双链]] 的正文后 Inspector 出链立即刷新」）。既有缺口：会话→笔记未实现（chat ns 无消息正文读取方法）；宿主无保存对话框 → 导出写 `<v6>/files/exports/notes/**` + 剪贴板；宿主无目录选择器 → 仅单文件 `.md` 导入；列表 >100 条无「加载更多」；`?q=` 深链不预填（§3；**W9-close2 已修复**，回归用例见 `src/panels/notes/notes.test.tsx`「notes panel · 深链 ?q=（命令面板笔记搜索）」）。
- **rss（W9-A）**：今日摘要定时投递（dsh-schedule）与自动刷新未接线（`rss/digest` 手动触发）；>100 条无「加载更多」；`rss/stats.lastRefreshAt` 未渲染；条目列表恒空（W9-accept P1-1）**W9-fix 已修**：`kernel-rss` `pruneItems` 的 maxAgeDays 由按 `publishedAt` 改为按 `fetchedAt` 计龄（新抓取即保留，按 fetchedAt 满 90 天后由刷新清理；newest-N 仍按 publishedAt），回归用例 `sidecar/plugins/kernel-rss/test/rss.test.mjs` rolling retention。
- **todo（W9-B）**：列表虚拟化（W9-accept P2-2）**W9-fix 已修**：`TaskListView` 交 `@/ui/kit VirtualList`（分组标题 + 任务行拍平，1000 条只渲染窗口行；回归用例 `todo.test.tsx`「todo panel · 列表虚拟化（W9-fix P2-2）」）。既有缺口：自动化 tab 仅「改名 / 启停 / 立即运行 / 清空历史」，无工作流新建/删除与步骤级编辑、无运行中取消 UI；`todo/move|reschedule|reminders|sweepReminders|stats` 未在 UI 使用；项目无重命名；提醒无回执列表；不轮询 `todo/reminders` / `workflows/run-finished`。
- **gallery（W9-B）**：等高网格（无瀑布流）；相册无重命名 UI；无导出按钮（`exportAssets` 未包装）；无手势平移；标签仅在灯箱编辑（侧栏无按标签筛选）。
- **music（W9-C）**：远端播客音频被 CSP `media-src` 拦（需先下载；需壳/Rust owner 放行 `https:` 才能在线直播）；无目录选择器（粘贴路径；`host.fs.stat` 预校验 **W9-fix 已去除**，普通用户目录直接交 `music/scanFolder`，内核 `music/folder-not-found` 横幅展示不存在/非目录）；媒体键未做；重启恢复播放队列只在打开 music 面板时触发。
- **video（W9-C）**：无目录选择器（`host.fs.stat` 预校验 **W9-fix 已去除**，直接 `video/scan`，内核 `video/path-not-found` 横幅展示不存在/非目录）；字幕为 DOM 叠加层（未挂原生 `<track>`）；无「同目录系列」分组（按当前列表顺序连播）；无 scanStatus 进度（仅 busy 态）；视频不参与壳级睡眠定时。
- **code（W9-D）**：**终端输入上行缺口** —— `KernelClient.stream()` 只返回 `AsyncIterable`，`terminal/attach` 上行 `write/resize` 需 mux item 帧（`src/panels/code/api.ts:345-353`），当前终端只读 + 命令经编码助手执行；外部工作区（非 `%APPDATA%`）保存被 `host.fs` Rust 守卫拒（`host/denied`）；选区 `@` 给代理未做（以「附当前文件」整文件 + 快捷指令替代）；外部注册工作区 `prefs.codePrefs` 仅持久化 `lastWorkspacePath`。
- **companion（W9-E）**：**录音管线缺口** —— 宿主无 `MediaRecorder → 文件`（或 `transcribe` 收字节）能力，语音输入降级为「选音频文件转写并填入输入框」；头像仅存储/展示字段（不读图片字节，用名字首字 + 情绪色环表达）；`companion/setEmotion`、`addAffinity` 无手动 UI 入口（由内核自动管线驱动）；`session/state.running` 未在 UI 展示；切换伙伴不主动改 hash。
- **mcp**：仅 stdio transport（无 http/sse 配置 UI）。
- **search / notes 深链**：见 §3（`?q=` 未消费；**W9-close2 已修复**，回归用例见 `src/panels/search/index.test.tsx`「SearchPanel 深链 ?q=（命令面板全库搜索）」与 `src/panels/notes/notes.test.tsx`「notes panel · 深链 ?q=（命令面板笔记搜索）」）。
- **真窗未验证项（留 W9-accept）**：真实 WebView2 下 `<video>` 解码 / `mcmedia://` 出流 / 画中画 `pip-*` 次级窗口 / CSP；CodeMirror 6 与 xterm.js 在真 WebView2 的挂载（jsdom 自动降级 textarea / xterm fallback）；companion SAPI 朗读与真 whisper 转写；真实 DSH 会话往返（`session/wait` + `session/events` 事件流）与 `terminal/*` 真终端后端；上述由 W9-accept 的 27 面板 1024×768 真窗截图与主路径脚本覆盖。

## 4.1 W9-fix 修复记录（W9-accept 的 2 P1 + 2 P2 + 首启遮罩）

- **P1-1 RSS 列表恒空**：根因 `sidecar/plugins/kernel-rss/src/core.ts` `pruneItems` 按 `publishedAt` 计龄——旧日期（>90 天）条目在同一轮 `refreshFeed` 落库后立刻被清理（`added:3, pruned:3, total:0`），并非面板请求/过滤问题（panel wire `{options:{filter,limit,offset,sort}}` 内核返回 3 条）。修法：maxAgeDays 改为按 `fetchedAt` 计龄。真窗复验 `evidence/W9-fix/w9fix-report.json` e2e.rss：旧日期桩 feed（2025-12-29..31）添加 → 「共 3 条 · 未读 3」→ 点开文章正文可见。
- **P1-2 music/video 普通用户目录**：根因面板 `useMusic.ts`/`useVideo.ts` 先调 `host.fs.stat`，而 Rust `host.fs` 只放行 `v6\files|v6\reports`；内核 `music/scanFolder`/`video/scan` 本就不限制目录（`path.resolve` + `stat`，不存在报 `music/folder-not-found`/`video/path-not-found`）。修法：面板去掉 `host.fs.stat`，空路径仍报 `ui/empty-path`，错误走内核错误码横幅；未放宽 host.fs 守卫。真窗复验：扫描临时 APPDATA 之外的 `D:\AgentSandbox\...\scratch-w9fix\media\{music,video}` → 曲目 w9fix-tone 可播（nowplaying + position 0:02）、视频 w9fix-clip 播放页 `paused=false readyState=4 t=3 dur=3 err=null`。
- **P2-1 notes Inspector 保存后不刷新**：根因 `notes/update` 只回 note，Inspector 出链/反链取自 `notes/get`，`persistSave` 只回写了 `detail.note`。修法：保存/恢复/AI 应用成功后 `refreshDetailLinks` 重取 `notes/get` 合并 `links/backlinks`（不动草稿与保存状态）。真窗：保存 W9甲 后未重新点选即显示出链「W9乙 · 未创建」，W9乙 保存后反链「W9甲…」。
- **P2-2 todo 列表虚拟化**：`TaskListView` 改为 `VirtualList`（`TaskListRow` 拍平 header/task；行高估算 64），保留 `task-list`/`group-*`/`group-count-*`/`task-row-*` testid；新增 1000 条用例（`data-count=1001`、首屏 14 行、滚动到 990 后窗口 start=984）。既有 73 用例全过（现 74）。
- **P2-3 首启偶发迁移遮罩**：根因 `src/app/onboarding/report.ts` `needsMigration` 只判 `oldRootExists`（Rust `old_root.is_dir()`）；v6 根位于 `%APPDATA%\com.my-chat\v6`，全新安装首启建 v6 后旧根目录必然「存在」但无 `sled_db`/旧文件 → 误判需迁移并弹「预检未通过：旧 sled 数据库不存在」且延后内核启动。修法：`needsMigration` 额外要求旧数据存在（`sled.exists || files.totalFiles > 0`）。真窗：全新临时 APPDATA 首启 ready 4143ms、无遮罩；预建 `<appdata>/com.my-chat/v6`（复现原失败条件）ready 3717ms、无遮罩（`w9fix-boot2-report.json`）。单元测试见 `src/app/onboarding/onboarding.test.tsx`。

## 5. 复现命令

```bash
cd D:/1233344/二/my-chat
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy
export PATH="/d/Cherry Studio/data/Toolchain/mise/shims:$PATH"
node node_modules/vitest/vitest.mjs run src/test/e2e      # 3 文件 / 48 passed
node node_modules/vitest/vitest.mjs run src/test          # mock 自测 + e2e 不回归
node node_modules/typescript/bin/tsc --noEmit
node node_modules/eslint/bin/eslint.js src/test --max-warnings 0
node node_modules/prettier/bin/prettier.cjs --check "src/test/**/*.{ts,tsx}"
node scripts/audit.mjs                                    # 0 错误 · 0 警告
```
