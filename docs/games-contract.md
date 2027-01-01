# 小游戏契约（阶段 4b 冻结）

> 日期：2026-12-18
> 对应计划书：`docs/PLAN-big-update-2026-12-18.md` §2.7（小游戏）、§5-4（小游戏：最高分、存档、键位映射）、§5-2 的 `.mychat-game` zip 导入
> 前置契约：`docs/plugin-runtime-contract.md`（`games` 为第 19 个内置面板插件）、`docs/category-shell-contract.md`（归 娱乐 / top=entertain）
> 现状侦察：`D:/AgentSandbox/my-chat-big-update/recon-R4-A.txt`
> 状态：**已冻结**（模块路径、类型、localStorage 键、设置键、i18n key、面板注册、窗口权限以此为准；实现中必须改的先改本文再改代码）
>
> **W10 路径注（2027-01-01，gate-owner 文档收口；RUN W7-B 共享裁决 / 0.6.0 实装）**：本契约写于 0.5.0 时代，文中所有 `<app_data>/games/<id>/`（§0、§2、§3、§6、§9）在 0.6.0 实装为 **`<v6>/files/games/<id>/`**（即 `%APPDATA%\com.my-chat\v6\files\games\<id>\`；经 `host:fs:appdata/games`，`PanelHostApi["fs"]` 指向 `v6\files\games` 子树——见 `src/games/user-games.ts` 头注、`src/games/store.ts`）；用户游戏导出写入 **`<v6>/files/exports/<id>.mychat-game`**（`exportGame`，`v6\files\exports`）；`.mychat-game` 导入落 `v6/files/games/<id>/`。0.6.0 不再由 `main.rs` setup 预建旧 `app_data/games` 目录（`host:fs:appdata/games` 在需要时 mkdir；两种模式均可写）。下文原文不重写，路径一律按本注读作 `<v6>/files/{games,exports}`。

---

## 0. 范围与用户确认的落法

- **30+ 款经典小游戏，全部原生实现**（React / Canvas 2D 组件，**不用 iframe**、不引入任何第三方库）。
- **先框后量**：先统一游戏外壳（`GamesPanel` + `GameShell` + 存储/键位/窗口模式）+ 3–5 款代表作（`snake` 贪吃蛇、`g2048` 2048、`breakout` 打砖块、`memory` 记忆翻牌、`minesweeper` 扫雷）验证结构；再按批补到 ≥ 30 款（目标 34 款，见 §9 清单）。
- **自定义游戏**：`<app_data>/games/<id>/` 目录（`manifest.json` + 原生 JS 模块入口 `game.js`），宿主扫描并显示在列表里；界面有「导入游戏」入口（`.mychat-game` 单文件 zip → 解压写入该目录）。**不是** iframe / HTML 页面；入口模块是 ESM，由宿主 `mount(container, api)` 挂入原生 DOM/Canvas。
- **网页小游戏**：流程 = 下载 → 改造为原生实现（React/Canvas）→ 作为内置游戏（`src/games/builtin/`）或用户 `games/<id>/` 游戏落位；应用不加载远程网页、不内嵌 iframe。
- **游玩窗口设置**：`应用内占满`（默认，面板内全区域游戏）/ `独立窗口`（Tauri `WebviewWindow`，label `game-<id>`）。
- **§5-4 增强**：最高分（localStorage）、存档（localStorage，游戏自报 state）、键位映射（默认键位 + 用户覆盖，localStorage）。
- **新面板 `games`**：第 19 个内置面板，`category: "entertain"`、`scope: { level: "top", top: "entertain" }`、`panel.group: "创作"`、`labelKey: "games.title"`（zh「小游戏」/ en「Games」）、icon `Gamepad2`、无快捷键（8 条冻结快捷键不变）。

不在本契约/本阶段：多人联机、游戏内购、云存档、游戏内截图、plugin-mode 快照联动（`<app_data>/games/**` 不在插件模式可写区，两模式都直通，不触发快照）。

---

## 1. 目录与模块

```
src/games/
  types.ts                # GameMeta / GameProps / GameApi / UserGameManifest / UserGameModule / GameCategory
  keymap.ts               # 键位归一、匹配、默认+覆盖合并（纯函数）
  storage.ts              # 最高分 / 存档 / 键位 localStorage 读写（纯函数 + 容错）
  engine/
    useGameInput.ts       # 容器级键盘输入 hook（自动聚焦、stopPropagation、忽略输入框）
    useRafLoop.ts         # rAF 循环（rAF 缺失时 setTimeout 兜底；dt clamp）
    canvas.ts             # 画布 helper：get2d、fitCanvas(dpr)、clear、roundRect、text 等
  window.ts               # openGameWindow(gameId, title) / closeCurrentGameWindow()
  user-games.ts           # 用户游戏 manifest 校验、目录扫描（ipc fs）、zip 导入落盘、ESM 加载
  ui/
    GameShell.tsx         # 游戏外壳：标题/最高分/重开/键位编辑器/返回；承载内置组件或用户游戏
    UserGameHost.tsx      # 载入用户 ESM 模块 → mount(container, api) → destroy
    KeymapEditor.tsx      # 键位映射编辑（录制按键 / 恢复默认）
  builtin/
    index.ts              # import.meta.glob("./*.tsx", { eager: true, ... }) 自动登记（禁入 *.test.tsx）
    snake.tsx …           # 34 个游戏（每个含 meta + 默认导出组件）
    registry.test.ts      # 数量/字段/id 唯一/i18n key/controls 合法性
  test-helpers.tsx        # 测试用：fake api、canvas mock、renderGame
src/stores/useGamesStore.ts(+test)
src/components/panels/GamesPanel.tsx(+test)
src/lib/zip.ts(+test)     # 零依赖 zip 读写（DEFLATE 用 DecompressionStream/CompressionStream；CRC32 自实现）；阶段 6 复用
src/lib/i18n/games.ts     # games.* 文案（zh/en），在 i18n/index.ts 合并
```

---

## 2. 类型（`src/games/types.ts`，冻结）

```ts
export type GameCategory = "arcade" | "puzzle" | "board" | "word" | "card" | "casual";

export interface GameMeta {
  id: string;                       // ^[a-z0-9][a-z0-9-]{0,31}$，全局唯一（内置与用户游戏同一命名空间）
  titleKey: string;                 // 内置：i18n key（games.<id>.title）；用户游戏：manifest.name 原文
  descKey: string;                  // 内置：games.<id>.desc；用户游戏：manifest.description 原文（可空串）
  category: GameCategory;
  controls: Record<string, string[]>; // 动作名 → 默认键位（归一化键名，见 §4）；无键盘游戏给 {}
  hasScore: boolean;
  hasSave: boolean;
  order: number;                    // 列表排序（内置按 order 升序，再按 id）；用户游戏 order 固定 1000
  width: number;                    // 画布逻辑宽（DOM 类游戏填 0）
  height: number;
  source: "builtin" | "user";
}

export interface GameProps {
  api: GameApi;
  best: number;                     // 当前最高分（0 = 无记录）
}

export interface GameApi {
  /** 提交本局分数：只升不降；返回是否新纪录（宿主同时更新 store 与 toast 由 GameShell 做） */
  recordScore(score: number): boolean;
  /** 存/读/清当前游戏的存档（games_saves_v1[gameId]） */
  saveState(state: unknown): void;
  loadState<T = unknown>(): T | null;
  clearSave(): void;
  /** 归一化键 → 动作名（基于 meta.controls 合并用户覆盖）；无匹配返回 null */
  actionOf(key: string): string | null;
  /** 当前有效键位（动作名 → 键数组） */
  keyList(action: string): string[];
  /** 返回列表（应用内模式）/ 关闭当前窗口（独立窗口） */
  exit(): void;
}
```

- 内置游戏文件（`src/games/builtin/<id>.tsx`）：`export const meta: Omit<GameMeta, "source">`（或含 source:"builtin"）+ `export default function XxxGame(props: GameProps)`。
- `src/games/builtin/index.ts` 用 `import.meta.glob<{ meta: Omit<GameMeta,"source">; default: ComponentType<GameProps> }>(["./*.tsx", "!./*.test.tsx"], { eager: true })` 自动收集 → `BUILTIN_GAMES: { meta: GameMeta; Component: ComponentType<GameProps> }[]`（`source: "builtin"`，按 `order` 升序再 id）。**新增游戏只需新增一个文件，不改 index.ts。**
- 用户游戏 manifest（`<app_data>/games/<id>/manifest.json`，`schemaVersion: 1`）：
  ```ts
  export interface UserGameManifest {
    schemaVersion: 1;
    id: string;                       // 同 GameMeta.id 规则；不能与内置 id 冲突
    name: string;                     // 1..80
    description?: string;             // ≤300
    category?: GameCategory;          // 缺省 "casual"
    controls?: Record<string, string[]>;
    hasScore?: boolean;               // 缺省 false
    hasSave?: boolean;                // 缺省 false
    entry: string;                    // 缺省 "game.js"；必须相对路径、在游戏目录内、以 .js/.mjs 结尾
  }
  ```
- 用户游戏入口 ESM 模块（`game.js`）：`export function mount(container: HTMLElement, api: GameApi): void | (() => void)` 或 `export default { mount(container, api) }`。宿主在 `UserGameHost` 里 `readFile` → `new Blob([code], { type: "text/javascript" })` → `import(/* @vite-ignore */ blobUrl)` → 调 mount；卸载时调返回的 destroy 并 revoke URL。用户模块可使用标准 DOM/Canvas API 与全局 `requestAnimationFrame`/`localStorage` 禁止（用 api.saveState）；**没有**裸模块 import。
- CSP（`src-tauri/tauri.conf.json` 的 `csp` 与 `devCsp`）：`script-src` 增加 `blob:`（允许 blob ESM import），其余不变。

---

## 3. 持久化

| 数据 | 位置 | 键 / 形态 |
|---|---|---|
| 最高分 | localStorage | `games_scores_v1`: `Record<gameId, { best: number; plays: number; updatedAt: number }>`（`best` 只升不降；`plays` 每次 `recordScore` +1） |
| 存档 | localStorage | `games_saves_v1`: `Record<gameId, unknown>`（JSON 可序列化；写入前 `JSON.stringify` 失败则忽略） |
| 键位覆盖 | localStorage | `games_keybinds_v1`: `Record<gameId, Record<action, string[]>>`（存在即整体替代该动作默认键位） |
| 窗口模式 | sled settings | `games_window_mode` = `"inline"`（默认）\| `"window"`；`dbGetSetting`/`dbSaveSetting` 字面量配对（audit 规则） |
| 用户游戏 | 文件 | `<app_data>/games/<id>/manifest.json` + 入口 js + 任意资源；`main.rs` setup 里预建 `<app_data>/games` 目录（与现有 `conversations` 等并列）；**两种模式都可写**（protection 规则 3/4 放行 app_data 下非保留目录） |

`src/games/storage.ts` 导出（全部 try/catch + localStorage 缺失守护）：
- `GAMES_SCORES_KEY` / `GAMES_SAVES_KEY` / `GAMES_KEYBINDS_KEY`
- `readScores()` / `readSaves()` / `readKeybinds()`
- `computeScore(prev, score, now): { record: GameScoreRecord; isNewBest: boolean }`（纯函数，`best = max(prev.best, score)`，`plays = prev.plays + 1`，分数非有限数按 0）
- `recordScorePersist(gameId, score, now?)`
- `readSave(gameId)` / `writeSave(gameId, state)` / `clearSave(gameId)`
- `writeKeybind(gameId, action, keys)` / `resetKeybind(gameId)` / `resetAllKeybinds()`

---

## 4. 键位模型（`src/games/keymap.ts`）

- `normalizeKey(key: string): string`：单字符字母 → 小写；`" "` → `"Space"`；其余保持原样（`ArrowUp`/`Enter`/`Escape`/`p` 等）。
- `normalizeKeys(keys: string[]): string[]`：逐个归一、去重、去空、上限 4 个。
- `mergeKeymap(controls: Record<string, string[]>, overrides?: Record<string, string[]>): Record<string, string[]>`：有覆盖用覆盖（归一化），否则默认（归一化）。
- `resolveAction(keymap, key): string | null`：归一化 key 匹配第一个动作；无 → null。
- `formatKeyLabel(key: string): string`：展示用（`Space` → `空格`? 保持原样 `Space`，UI 用等宽 kbd 显示）。
- 动作名规范（内置游戏统一使用，`games.action.<action>` i18n 文案）：`up` `down` `left` `right` `action` `secondary` `pause` `restart` `rotate` `next` `prev` `flag` `confirm` `cancel`。
- 录制键位：`KeymapEditor` 里点击某动作的「改键」→ 下一次 `keydown`（排除纯修饰键）即设该动作 = [该键]；Esc 取消录制。

---

## 5. 引擎 hook（`src/games/engine/`）

- `useGameInput(onKey: (key: string, e: KeyboardEvent) => void, options?: { enabled?: boolean })`：返回 `{ ref, onKeyDown, focus }`。
  - `ref` 挂到容器 `<div tabIndex={0} onKeyDown={onKeyDown} className="… focus:outline-none">`；挂载后 `focus()`；
  - `onKeyDown`：`e.stopPropagation()`（**阻止冒泡到 window**，避免触发全局 Ctrl+1..7 等快捷键；不调用 `stopImmediatePropagation`，不影响弹窗 Esc 栈若弹窗在别处）；方向键/空格 `preventDefault()`；把 `normalizeKey(e.key)` 传给 `onKey`；`e.isComposing` 或 target 是 INPUT/TEXTAREA/SELECT/contenteditable 时忽略；
  - `enabled=false` 时忽略输入（例如暂停/键位编辑打开时）。
- `useRafLoop(cb: (dtMs: number) => void, running: boolean)`：rAF（缺失用 `setTimeout(…, 16)`）；`dtMs` clamp 0..100；running 变 false 或卸载时取消。
- `canvas.ts`：`get2d(canvas)`（取不到返回 null，调用方必须 guard —— jsdom 无 canvas）、`fitCanvas(canvas, w, h, dpr?)`（按 devicePixelRatio 设置像素尺寸，返回 ctx）、`clear(ctx, w, h, color)`、`drawText(ctx, text, x, y, opts)` 简单 helper。**所有 Canvas 游戏必须容忍 `get2d` 返回 null（jsdom 测试渲染不崩）。**

---

## 6. 用户游戏（`src/games/user-games.ts`）

- `GAMES_DIR_NAME = "games"`；目录 = `${await getAppDir()}/games`。
- `validateUserGameManifest(raw: unknown, opts: { builtinIds: readonly string[] }): { ok: true; manifest: UserGameManifest } | { ok: false; error: string }`：
  - schemaVersion === 1；id 合法（`^[a-z0-9][a-z0-9-]{0,31}$`）且不在 builtinIds；name 1..80；category 缺省 "casual" 且必须合法；entry 缺省 "game.js"，必须匹配 `^[A-Za-z0-9._-]+(\.js|\.mjs)$`（仅文件名，无目录分隔、无 `..`）；controls 每项键数组 ≤4 且字符串；hasScore/hasSave 布尔。
- `scanUserGames(): Promise<{ games: UserGameEntry[]; errors: string[] }>`：`listDir(gamesDir)`（目录不存在时先 `createDir(gamesDir)` 再列；失败返回空）→ 对每个名字读 `manifest.json` → 校验 → 检查入口文件存在（`readFile` 可读，大小 ≤ 256KB？入口上限 512KB）→ 产出 `UserGameEntry { meta: GameMeta; dir: string; entryPath: string; manifest }`；单个失败进 `errors`，不中断。
- `loadUserGameModule(entryPath: string): Promise<UserGameModule>`：`readFile(entryPath)` → 校验非空且 ≤ 512KB → blob URL `import()` → 取 `mount`（named 或 default.mount）→ 非函数则抛错。
- `importGameZip(sourcePath: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>`：
  1. `readFileBytes(sourcePath)`（pick_file 令牌放行）→ base64 解码为 `Uint8Array`（`atob` 逐字节）；
  2. `unzip(bytes)`（`src/lib/zip.ts`；支持 STORE + DEFLATE；CRC32 校验；总解压大小 ≤ 5MB、条目 ≤ 100、单文件 ≤ 2MB、拒绝含 `..` / 绝对路径 / 反斜杠逃逸的条目名）；
  3. 找根层 `manifest.json`（若所有条目都在单一顶层目录下，允许剥掉该前缀）→ 校验 manifest（builtinIds 冲突拒绝）；
  4. 写入 `${gamesDir}/${id}/`（先 `createDir`，逐文件 `writeFileBytes` 或文本 `writeFile`，路径只允许 `manifest.entry` 与 `assets/**`、`*.js` 等安全相对路径）；
  5. 返回 `{ ok: true, id }`；任何失败给出中文 error 且不留下半成品（失败时尝试 `deleteItem(dir)`）。
- 删除用户游戏：`removeUserGame(id)` → `deleteItem(`${gamesDir}/${id}`)`（UI 先 `askConfirm`）。

---

## 7. Store（`src/stores/useGamesStore.ts`，zustand）

```ts
interface GamesState {
  builtin: GameEntry[];                 // 来自 BUILTIN_GAMES（id/titleKey/descKey/meta/Component）
  userGames: UserGameEntry[];
  userErrors: string[];
  scores: Record<string, GameScoreRecord>;
  saves: Record<string, unknown>;
  keybinds: Record<string, Record<string, string[]>>;
  windowMode: "inline" | "window";
  loaded: boolean;
  scanning: boolean;
  setBuiltin: (entries: GameEntry[]) => void; // 由 GamesPanel / StandaloneGameView 注入内置列表（store 不 import @/games/builtin，避免把 34 款游戏拉进主包/单测）
  load: () => Promise<void>;            // 读 localStorage 三表 + dbGetSetting("games_window_mode") + scanUserGames()（不负责内置列表）
  scanUserGames: () => Promise<void>;   // 重扫目录，更新 userGames/userErrors
  recordScore: (gameId: string, score: number) => boolean; // 更新 state+localStorage，返回是否新纪录
  saveState: (gameId: string, state: unknown) => void;
  loadState: (gameId: string) => unknown | null;
  clearSave: (gameId: string) => void;
  setKeybind: (gameId: string, action: string, keys: string[]) => void;
  resetKeybinds: (gameId: string) => void;
  setWindowMode: (mode: "inline" | "window") => Promise<void>; // dbSaveSetting + state
  importGame: (sourcePath: string) => Promise<{ ok: boolean; id?: string; error?: string }>; // importGameZip → scanUserGames
  removeUserGame: (id: string) => Promise<{ ok: boolean; error?: string }>;
  __resetForTests: () => void;
}
```
- `load()` 在 `GamesPanel` 首次挂载（`useEffect`）调用，幂等（`loaded` 为真直接返回）；失败自吞不崩面板。
- 模块导出 `__resetGamesStoreForTests()`（清 localStorage 三键 + 还原 state）。

---

## 8. 面板与外壳

### 8.1 注册（W4-G-REG）
- `src/plugins/builtin/panels.json`：`search` 之后插入
  `{ "schemaVersion": 2, "id": "games", "name": "Games", "version": "1.0.0", "icon": "Gamepad2", "category": "entertain", "scope": { "level": "top", "top": "entertain" }, "panel": { "labelKey": "games.title", "group": "创作" } }`
- `src/plugins/builtin/index.ts`：`PANEL_LOADERS` 加 `games: () => import("@/components/panels/GamesPanel").then((m) => ({ default: m.GamesPanel }))`；`EXPECTED_PANEL_COUNT` 19。
- `src/plugins/icons.ts`：加 `Gamepad2`（lucide）。
- `scripts/ui-contract.mjs`：`EXPECTED_PANELS` 加 `"games"`（`search` 后）；`EXPECTED_CATEGORIES.entertain` 加 `"games"`；标题行「19 个面板」。
- `docs/plugin-runtime-contract.md` §4.1/§6 加 `games` 行；`recon-R4-A.txt` §3.2 列的 6 个测试文件 18→19 同步（`builtin.test.ts`、`icons.test.ts`、`routes.test.ts`、`PanelHost.test.tsx`、`Sidebar.test.tsx`、`AppPluginsSection.test.tsx`；`Sidebar.test.tsx` 在分类壳之后为「工作 13 / 娱乐 6」）。
- 快捷键仍 8 条。

### 8.2 `src/components/panels/GamesPanel.tsx`（named export `GamesPanel`）
- 根 `<div className="flex min-h-0 flex-1 flex-col" data-panel="games">`。
- 若 `useNavStore(s => s.params)` 含 `standalone=1`：渲染 `<StandaloneGameView gameId={params.play ?? ""}/>`（全窗口：GameShell 占满 100vh，退出 = `closeCurrentGameWindow()`）。
  - `App.tsx`：`const standalone = useNavStore(s => s.params.standalone === "1")`；为真时不渲染 AppShell/Topbar/Sidebar，只渲染 `<StandaloneGameView/>`（从 `@/games/ui/StandaloneGameView` 导出；仍在外层 ErrorBoundary 内，loading 仍走 bootstrap）。`App.test.tsx` 补 standalone 渲染用例。
- 列表视图：`<Panel title={t("games.title")} subtitle={…} actions={…}>`：
  - actions：窗口模式 `Select`（应用内占满 / 独立窗口，`data-testid="games-window-mode"`）；`Button`「导入游戏」（`data-testid="games-import"`：`pickFile("游戏包", ["mychat-game","zip"])` → `importGame(path)` → 成功 `showToast("success", t("games.importSuccess", { name }))` + 刷新，失败 `showToast("error", …)`；取消/空路径忽略）；`IconButton` 刷新（重扫）。
  - 内容：内置游戏网格（卡片：标题 `t(meta.titleKey)`、描述 `t(meta.descKey)`、分类标签、最高分（hasScore 且有记录时 `t("games.best") + 分数`）、「开始」按钮 `data-testid={`game-card-${id}`}`）；下方「自定义游戏」区（`games.userGames` 为空则显示引导文案 `t("games.userEmpty")`；每条：名称、描述、用户游戏徽标、开始、删除（`askConfirm` → removeUserGame））；扫描错误列表（`userErrors`）以小字列出。
  - 点击开始：`windowMode === "window"` → `openGameWindow(id, title)`；否则 → 进入本面板内游戏视图（`activeGameId` state）。
- 游戏视图（应用内占满）：`<GameShell entry={…} onExit={() => setActiveGameId(null)}/>` 占满 `Panel` 内容区（或直接渲染不带 Panel 的 flex-1 容器）。
- 文案全部 `games.*`（`src/lib/i18n/games.ts`）。

### 8.3 `src/games/ui/GameShell.tsx`
- Props：`{ entry: GameEntry; onExit: () => void; standalone?: boolean }`。
- 顶部条：返回按钮（`data-testid="game-back"`，文案 `t("games.back")`）、游戏标题、最高分（hasScore 时：`t("games.best")` + best）、按钮：重开（`data-testid="game-restart"`，通过 `key` 自增重挂载游戏组件）、键位（`data-testid="game-keymap-toggle"`，切换 `KeymapEditor`）。
- 构造 `api: GameApi`（useMemo）：`recordScore` → `useGamesStore.getState().recordScore(id, score)`；新纪录时 `showToast("success", t("games.newRecord", { score }))`；`saveState/loadState/clearSave` 走 store；`actionOf`/`keyList` 用 `mergeKeymap(meta.controls, keybinds[id])`；`exit` = `onExit`（独立窗口为关窗口）。
- 主体：`<div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-surface-2">{Component ? <Component api={api} best={best}/> : <UserGameHost entry={entry} api={api}/>}</div>`。
- 独立窗口 `StandaloneGameView`：`h-screen w-screen bg-canvas` + `GameShell standalone`；`onExit = closeCurrentGameWindow`。
- `KeymapEditor`：列出 `meta.controls` 的动作（`t("games.action." + action)`）+ 当前有效键位 kbd；「改键」按钮进入录制态（显示 `t("games.keymapPress")`，下一次 keydown 生效）；「恢复默认」；关闭/完成按钮。打开编辑器时 `GameShell` 传 `enabled=false` 给游戏（不传键/或游戏卸载重挂载被跳过——实现：编辑器为浮层，游戏仍渲染，但 `api.actionOf` 在录制期间不生效由编辑器全局 keydown 捕获并 `stopPropagation`）。

### 8.4 独立窗口（`src/games/window.ts` + 权限）
- `openGameWindow(gameId: string, title: string): Promise<void>`：label = `game-${gameId}`；若 `WebviewWindow.getByLabel(label)` 已存在 → `await existing.setFocus()`；否则 `new WebviewWindow(label, { url: "/#/games?play=" + encodeURIComponent(gameId) + "&standalone=1", title: title + " · My Chat", width: 960, height: 720, minWidth: 480, minHeight: 360, resizable: true, center: true })`；失败 `showToast("error", …)` + logDiag。
- `closeCurrentGameWindow(): Promise<void>`：`getCurrentWindow().close()`。
- `src-tauri/capabilities/default.json`：`"windows": ["main", "game-*"]`；permissions 追加 `"core:webview:allow-create-webview-window"`、`"core:window:allow-close"`、`"core:window:allow-set-focus"`。
- 单测 mock `@tauri-apps/api/webviewWindow` 与 `@tauri-apps/api/window`。

---

## 9. 内置游戏清单（34 款，目标 ≥30；id 冻结，顺序按 order）

**代表作（W4-G-SHELL 波，5 款）**

| order | id | 名称 | category | 玩法/实现要点 | score | save |
|---:|---|---|---|---|---|---|
| 10 | snake | 贪吃蛇 | arcade | Canvas 网格；方向键/WASD；吃食物变长；撞墙/自身结束 | ✓ | |
| 20 | g2048 | 2048 | puzzle | DOM 4×4 棋盘；方向键/WASD 合并；达 2048 胜利可继续 | ✓ | ✓ |
| 30 | breakout | 打砖块 | arcade | Canvas；挡板（←→/鼠标）+ 球 + 砖块；清屏/球落结束 | ✓ | |
| 40 | memory | 记忆翻牌 | casual | DOM 4×4 卡牌配对；步数/时间；全配对结束 | ✓ | |
| 50 | minesweeper | 扫雷 | puzzle | 9×9/10 雷；左键翻开、右键/flag 键标记；首击安全；胜负判定 | ✓ | ✓ |

**街机/动作批（10 款）**

| order | id | 名称 | 要点 |
|---:|---|---|---|
| 60 | tetris | 俄罗斯方块 | Canvas 10×20；7 种方块、旋转、消行、等级加速 |
| 70 | pong | 乒乓 | Canvas；左右挡板（左=玩家 W/S，右=AI）；先到 7 分 |
| 80 | invaders | 太空侵略者 | Canvas；横向移动+射击；敌群下压；清空/被击中 |
| 90 | asteroids | 小行星 | Canvas；旋转+推力+射击；环形边界；分裂小行星 |
| 100 | flappy | 飞翔小鸟 | Canvas；点击/空格起飞；过管计分；撞管结束 |
| 110 | doodle | 跳跳 | Canvas；左右移动+自动弹跳；平台/最高分 |
| 120 | runner | 跑酷 | Canvas；自动前进+跳跃/下蹲；障碍计分 |
| 130 | shooter | 打飞机 | Canvas；移动+自动连射；敌机；碰撞结束 |
| 140 | frogger | 青蛙过河 | Canvas 网格；过马路/河流；到达对岸计分 |
| 150 | whack | 打地鼠 | DOM 3×3；定时出现 9 个洞；点击得分；30 秒 |

**益智批（9 款）**

| order | id | 名称 | 要点 |
|---:|---|---|---|
| 160 | fifteen | 数字华容道 | DOM 4×4；点击/方向键滑块；还原即胜 |
| 170 | lightsout | 关灯游戏 | DOM 5×5；点灯翻转十字邻域；全灭即胜 |
| 180 | maze | 迷宫 | DOM/Canvas 随机生成；方向键走；到出口计分 |
| 190 | sokoban | 推箱子 | DOM 网格；方向键推箱；3 关；可撤销/重开 |
| 200 | sudoku | 数独 | DOM 9×9；生成题目；输入校验；完成即胜 |
| 210 | match3 | 三消 | DOM 8×8；交换相邻、3 连消除、下落补位、计分 |
| 220 | hanoi | 汉诺塔 | DOM 3 柱 N 盘（4→6）；移动步数最少 |
| 230 | twentyfour | 24 点 | DOM 给 4 数；选运算与两数组合成 24；有解保证 |
| 240 | guess | 猜数字 | DOM 1–100 二分提示（大/小）；次数计分 |

**棋牌/文字/反应批（10 款）**

| order | id | 名称 | 要点 |
|---:|---|---|---|
| 250 | tictactoe | 井字棋 | DOM 3×3 对 AI（minimax 不输） |
| 260 | connect4 | 四子棋 | DOM 7×6 对 AI（简单启发式） |
| 270 | gomoku | 五子棋 | DOM 15×15 对 AI（简化评估） |
| 280 | reversi | 黑白棋 | DOM 8×8 对 AI（贪心/角权重） |
| 290 | blackjack | 21 点 | DOM 要牌/停牌/重开；庄家 17 停 |
| 300 | hangman | 猜单词 | DOM 内置词表；猜字母；6 次机会 |
| 310 | simon | 记忆序列 | DOM 4 色灯；序列渐长；按错结束 |
| 320 | typing | 打字练习 | DOM 逐词输入；WPM/正确率；60 秒 |
| 330 | reaction | 反应测试 | DOM 等绿灯再点；毫秒计分（越低越好→用 10000−ms 计分或只记最佳 ms，实现选其一并在 desc 说明） |
| 340 | aim | 瞄准训练 | DOM 随机靶点；30 秒命中数计分 |

- 通用要求：每个游戏文件 ≤ ~260 行；无第三方依赖；`get2d` 可空守护；键盘统一走 `useGameInput` + `api.actionOf`；可重开（重挂载）；游戏结束调用 `api.recordScore(分数)` 且显示本局结果/重开按钮（`t("games.restart")`）；关键纯逻辑导出（如 `step(state, action)`）供单测。
- 每个游戏配一个 `<id>.test.tsx`（jsdom）：至少 2 条纯逻辑断言 + 1 条渲染冒烟（挂载不崩、有按钮/画布）。
- `registry.test.ts`：内置游戏 ≥ 30；id 唯一且匹配正则；每个 `titleKey`/`descKey` 在 `gamesMessages` 中存在；`controls` 动作名均在规范集内；`hasScore` 至少一半为真。

---

## 10. i18n（`src/lib/i18n/games.ts` 新分片）

必需 key（zh / en，文案可微调但 key 必须一致）：
- `games.title` 小游戏 / Games；`games.subtitle` 经典小游戏，全部原生运行 / Classic mini games, all native
- `games.windowMode` 游玩窗口 / Play window；`games.windowMode.inline` 应用内占满 / In panel；`games.windowMode.window` 独立窗口 / Standalone window
- `games.import` 导入游戏 / Import game；`games.importSuccess` 已导入「{name}」 / Imported "{name}"；`games.importFailed` 导入失败：{error} / Import failed: {error}；`games.importInvalidPick` 未选择文件 / No file selected
- `games.refresh` 重新扫描 / Rescan；`games.delete` 删除 / Delete；`games.deleteConfirm` 确定删除自定义游戏「{name}」？ / Delete custom game "{name}"?；`games.deleted` 已删除「{name}」 / Deleted "{name}"；`games.deleteFailed` 删除失败：{error} / Delete failed: {error}
- `games.userGames` 自定义游戏 / Custom games；`games.userEmpty` 还没有自定义游戏。点击「导入游戏」导入 .mychat-game 包，或把游戏目录放到 games/ 下。 / No custom games yet. Import a .mychat-game package or drop a game folder under games/.
- `games.userBadge` 自定义 / Custom；`games.best` 最高分 / Best；`games.newRecord` 新纪录 {score}！ / New record {score}!；`games.start` 开始 / Play；`games.back` 返回 / Back；`games.restart` 重开 / Restart；`games.gameOver` 游戏结束 / Game over；`games.score` 得分 / Score
- `games.keymap` 键位 / Keys；`games.keymapTitle` 键位映射 / Key bindings；`games.keymapPress` 按下新按键… / Press a key…；`games.keymapReset` 恢复默认 / Reset to default；`games.keymapHint` 点击「改键」后按下新按键，Esc 取消 / Click Rebind then press a new key, Esc to cancel；`games.rebind` 改键 / Rebind
- `games.loadError` 游戏加载失败：{error} / Failed to load game: {error}；`games.scanErrors` 部分自定义游戏加载失败 / Some custom games failed to load；`games.action.up/down/left/right/action/secondary/pause/restart/rotate/next/prev/flag/confirm/cancel` 上/下/左/右/操作/次要操作/暂停/重开/旋转/下一个/上一个/标记/确认/取消
- 每个游戏 `games.<id>.title` 与 `games.<id>.desc`（34×2，中英各一份）。`games.title` 等同名 key 在 `gamesMessages` 定义，面板 `labelKey` 引用它（ui-contract 扫描 i18n 文件）。

---

## 11. 测试与门禁

- 新模块测试：`src/lib/zip.test.ts`（roundtrip store/deflate、CRC 错、超限/路径非法拒绝）；`src/games/keymap.test.ts`、`storage.test.ts`、`window.test.ts`、`user-games.test.ts`；`src/stores/useGamesStore.test.ts`；`src/components/panels/GamesPanel.test.tsx`；`src/games/ui/GameShell.test.tsx`、`KeymapEditor.test.tsx`；`src/games/builtin/registry.test.ts` + 34 个游戏测试。
- 现有测试同步：18→19（见 §8.1）；`scripts/ui-contract.mjs`。
- 门禁：`contract`（audit：新 invoke 无新增 Rust 命令（复用 fs/db 既有命令）；i18n `games.*` 引用存在；`games_window_mode` 读写配对；`src/stores/useGamesStore.ts` 出现在测试里）、`typecheck`、`lint`、`format`、`test`、`coverage`、`rust-test`、`rust-clippy`、`node scripts/ui-contract.mjs`。
- Rust 改动仅 `main.rs`：setup 预建 `<app_data>/games` 目录（一行 `let _ = std::fs::create_dir_all(dir.join("games"));`）。若 `main.rs` 有 setup 测试需同步。

---

## 12. 文件 / 所有权（波次）

| 波次 | 文件（只动这些） |
|---|---|
| W4-G-CORE | `src/games/types.ts`、`src/games/keymap.ts`(+test)、`src/games/storage.ts`(+test)、`src/games/engine/{useGameInput,useRafLoop,canvas}.ts`(+test)、`src/games/window.ts`(+test)、`src/games/user-games.ts`(+test)、`src/lib/zip.ts`(+test)、`src/stores/useGamesStore.ts`(+test)、`src/lib/i18n/games.ts`(含 34 款 title/desc 初稿)、`src/lib/i18n/index.ts`、`src/games/test-helpers.tsx` |
| W4-G-SHELL | `src/games/builtin/index.ts`、`src/games/builtin/{snake,g2048,breakout,memory,minesweeper}.tsx`(+各自 test)、`src/games/builtin/registry.test.ts`（先按 ≥5 写，后续波次改 ≥30）、`src/games/ui/{GameShell,UserGameHost,KeymapEditor,StandaloneGameView}.tsx`(+test)、`src/components/panels/GamesPanel.tsx`(+test)、`src/App.tsx`+`App.test.tsx`（standalone 分支）、`src/plugins/builtin/{panels.json,index.ts}`、`src/plugins/icons.ts`、`scripts/ui-contract.mjs`、6 个 18→19 同步测试、`src-tauri/src/main.rs`（预建 games 目录）、`src-tauri/capabilities/default.json`、`src-tauri/tauri.conf.json`（CSP `blob:`）、`docs/plugin-runtime-contract.md` §4.1/§6 |
| W4-G-B1..B3 | 各批 `src/games/builtin/<id>.tsx`(+test)（只新增文件，不改共享文件） |
| W4-G-REV / W4-G-F | 复核 → 修复 |

依赖：SHELL 依赖 CORE 的导出（本文冻结）；B1..B3 依赖 CORE 的 `types.ts`/`engine/*`（只 import 不修改）。
