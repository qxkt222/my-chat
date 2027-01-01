# 插件 v3 契约（plugin-v3-contract）· `@mychat/kernel-plugins`（ns `plugins`）

- 状态：W6-C 实装落盘（2027-01-01）。真相源：`design/00-FREEZE.md` FC-03 / FC-04 / FR-PLUG-1/2/3 / §5.1 #14/#31/#32 / §5.2 #7、`design/03-product-ui-ecosystem.md` §5。
- 实现：`sidecar/plugins/kernel-plugins/src/{pure,service,index}.ts` → `lib/{pure,service,index}.js`（esbuild，见 `sidecar/build.mjs`）。
- 测试：`sidecar/plugins/kernel-plugins/test/plugins.test.mjs`（26 条）；`kernel-tests/w6-plugins-market.test.mjs`（A+B 与 D 覆盖本契约，真装配内核 + 真 overlay CLI + 真 DSH 加载 Host 半）。
- 约定：所有方法经 `POST /api/plugins/<method>`，`args` 的键 = 方法形参名（见 §8）；错误统一 `{code, message, details?}`（`RemoteError`），本契约里的错误码均为稳定字符串。
- 只读依赖：`@mychat/kernel-overlay` 的 `plugins-overlay/*.yml` 合并规则（§6 对账，W5-A 实现 `sidecar/plugins/kernel-overlay/src/overlay.ts::buildPluginInserts`）。

## 1. 包与命名空间

| 项 | 值 |
|---|---|
| 包 | `@mychat/kernel-plugins`（`sidecar/plugins/kernel-plugins/`） |
| Remote ns | `plugins`（服务名 `plugins`，其它内核插件可 `ctx.get('plugins')` 直接调用，见 §7.4） |
| 拥有域 | `mychat_plugins`（single，迁移域 #14）、`mychat_plugin_storage`（per-record，新域 #31）、`mychat_plugin_audit`（per-record，新域 #32） |
| 拥有目录 | `<v6>/files/plugins/**`（`<id>/`、`.staging/<id>/`、`.trash/<name>-<stamp>/`、`plugin_state.json`） |
| 拥有 overlay 片段 | `$DSH_HOME/plugins-overlay/<id>.yml`（仅 Host 半启用时存在） |
| 路径来源 | env `MYCHAT_DATA_ROOT`（v6 根）/ `DSH_HOME`（`<v6>/dsh-home`）；缺两者 → `plugins/paths-unavailable`；绝不回退 `~/.dsh` |

## 2. `mychat plugin v3` 归档布局（FC-04 / 03 §5.2）

ZIP 内（根直接含 `plugin.json`，或全部位于唯一一个顶层目录 `<folder>/` 下——安装时剥离该前缀）：

```
plugin.json            必需：manifest v3（§3）
ui/                    可选：UI 半；ui.entry 必须指向 ui/ 下的 .js/.mjs（ESM）；ui/** 合计 ≤ 2MB
host/                  可选：Host 半（原样 DSH cordis bundle：package.json + cordis.patch.yml + 入口模块）
assets/                可选：图标/截图/文档；assets/** 合计 ≤ 5MB
scripts/               可选：内嵌脚本（manifest.scripts 声明的入口文件；执行归 kernel-scripts）
LICENSE / README.md / CHANGELOG.md   可选
```

- 顶层只允许上表名字；`plugin.json` 之外的未知顶层条目 → `plugins/invalid-layout`。
- 解压落盘位置：`<v6>/files/plugins/<id>/`（临时解压 `<v6>/files/plugins/.staging/<id>/`；失败/旧版本/卸载进 `.trash/`）。

### 2.1 ZIP 限额与安全检查（`pure.ts` 零依赖 ZIP 读取器）

| 规则 | 值 | 违规错误码 |
|---|---|---|
| ZIP 大小 | ≤ 20 MB（20,971,520 B） | `plugins/zip-too-large` |
| 解压总量（声明与实际） | ≤ 50 MB（52,428,800 B） | `plugins/extracted-too-large` |
| 文件数 | ≤ 2000（扫描条目上限 2512） | `plugins/too-many-files` |
| `ui/**` | ≤ 2 MB | `plugins/extracted-too-large` |
| `assets/**` | ≤ 5 MB | `plugins/extracted-too-large` |
| 压缩方法 | 仅 store(0) / deflate(8) | `plugins/zip-unsupported` |
| ZIP64 / 分卷 | 不支持 | `plugins/zip-unsupported` / `plugins/invalid-zip` |
| 加密条目（flag bit0） | 拒绝 | `plugins/invalid-zip` |
| 符号链接条目（unix mode 0xA000） | 拒绝 | `plugins/unsafe-path` |
| 路径逃逸（绝对路径、盘符、`..`、空段、反斜杠、控制字符） | 拒绝 | `plugins/unsafe-path` |
| 重复条目（大小写不敏感） | 拒绝 | `plugins/invalid-zip` |
| CRC-32 / 声明解压大小不符 | 拒绝 | `plugins/zip-corrupt` |
| EOCD 缺失 / 中央目录或本地头损坏 | 拒绝 | `plugins/invalid-zip` |

解压用 `zlib.inflateRawSync(raw, {maxOutputLength: 声明大小})` 防解压炸弹；逐条校验 CRC-32 与声明大小；写盘前再次断言解析后的绝对路径仍在目标目录内（纵深防御）。

## 3. `plugin.json`（v3 manifest，冻结字段）

| 字段 | 必填 | 规则（实现校验） |
|---|---|---|
| `schemaVersion` | ✓ | 必须 `3` |
| `id` | ✓ | `^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$`，且总长 ≤ 64（`plugins-overlay/<id>.yml` 片段文件名上限，kernel-overlay 仅接受 1..64 的片段 id）；不得等于内置 27 面板 id 或 28 个保留 ns 名（`plugins/reserved-id`） |
| `name` | ✓ | 非空 ≤ 80 |
| `version` | ✓ | SemVer `^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$` |
| `description?` | — | ≤ 500；`author?` ≤ 100；`license?` ≤ 64；`homepage?` 必须 `https://` |
| `icon?` | — | `data:image/svg+xml…` / `data:image/png…`（UTF-8 ≤ 16KB）或 lucide 名 `^[a-z0-9][a-z0-9-]{0,47}$` |
| `engines` | ✓ | `{ mychat: <range>, dsh?: <string ≤64> }`；`engines.mychat` 必须为合法区间且被应用版本 `0.6.0` 满足（不满足 → `plugins/engine-unsatisfied`）。支持 `>= <= > < = ^ ~`、空格 AND、`||` OR、`*` |
| `permissions` | ✓ | UI 半能力令牌数组（可为 `[]`），词表见 §4.1；未知令牌 → `plugins/invalid-permission` |
| `ui?` | — | `{ entry, contributes? }`；`entry` 为 `ui/` 下相对路径（`.js`/`.mjs`，文件必须存在）；`contributes` 仅允许 `panels`（≤32，元素为对象，`id` 可省=插件 id；给出则 `^[a-z][a-z0-9-]{1,47}$` 且不得撞内置 27 面板 id → `plugins/reserved-id`）、`settingsPages`（≤16：`{id, label≤80, searchItems?}`）、`commands`（≤64：`{id, title≤100, keywords?≤12×40}`）、`palette`（bool） |
| `host?` | — | `{ bundle: "host", permissions: [...] }`；`bundle` 必须恰为 `"host"`；`permissions` 走 Host 词表（§4.2）；声明后归档必须含 `host/package.json` 且 Host 包合法（§5）；不合法 → `plugins/invalid-host-bundle` |
| `scripts?` | — | ≤32 项：`{ id: ^[a-z0-9][a-z0-9-]{0,47}$, hooks: ⊂ {chat.beforeSend, chat.afterResponse, command, event, workflow.step}, permissions: string[], entry: 安全相对路径 }` |
| `market?` | — | 任意 JSON 对象（市场元数据，安装后忽略） |

校验输出为规范化 manifest（只保留上表字段）存入注册表记录 `manifest` 字段。其它字段被丢弃。

## 4. 能力令牌词表（FC-03）

### 4.1 UI 半（`permissions`；v3 只用 `host:*` 安全子集）

- 低风险（精确）：`ui:notify, ui:navigate, ui:palette, ui:command, ui:inspector, ui:statusbar, storage:kv, settings:kv`
- 中风险：`host:dialog, host:window, host:clipboard, host:opener, host:notify`；`net:fetch:<origin>`（**仅 https**，origin 形态 `https://host[:port]`，无路径/无凭据）；`kernel:<ns>` 与 `kernel:<ns>.read`（`<ns>` 必须是 28 个 my-chat Remote ns 之一，如 `kernel:notes.read`）
- 不授予 v3：`host:fs:appdata/<sub>`、`host:components`、`host:app`、`host:voice`、`host:backup`（内置面板专用）→ 出现即 `plugins/invalid-permission`。

### 4.2 Host 半（`host.permissions`）

`tools:register, storage:domain, llm:provider, web:provider, schedule, fs:workspace, fs:appdata, process:spawn, credentials:use-ref, remote:expose`；前缀形态 `net:outbound:<domain[,domain…]>`（≤16 个，域名 `^(\*\.)?label(\.label)*$`，≤253 字符）。

### 4.3 安装确认风险分级（`inspectZip().risks` / `describePermissionRisks`）

`[{tier:'low'|'medium'|'high', token}]`：低 = §4.1 低风险；中 = 其余 UI 令牌；高 = 含 Host 半时追加 `{tier:'high', token:'host.bundle'}` 与每个 `{tier:'high', token:'host:<perm>'}`。UI 确认框据此分组；安装 Host 半必须显式 `confirmHost:true`。

## 5. Host 半 = DSH cordis bundle（FR-PLUG-2）

`host/package.json`（`validateHostPackageJson`）：
- `name` 非空 ≤100；`version` SemVer；`dsh.bundle.patch` 必填（相对 `host/` 的安全路径，指向补丁 YAML，文件必须存在）；`dsh.manifestVersion` 若给出只能是 1。
- **入口模块解析**：`exports`（字符串 / `{".": string|{import|default|node}}` / 条件对象）→ `main` → 缺省 `index.js`；必须是 `host/` 内已存在的 `.js/.mjs/.cjs` 文件（不支持 `.ts`）。缺失 → `plugins/invalid-host-bundle`。
  - 实证（W6-C probe，真装配内核）：DSH 加载器把插入行的 `name` 当 **ES 模块文件 URL** `import()`；指向目录会 `ERR_UNSUPPORTED_DIR_IMPORT`，指向入口文件后 `apply(ctx)` 正常执行（无 stderr 报错）。因此 overlay 片段行的 `name` 恒为入口**文件**绝对路径（如 `<v6>/files/plugins/<id>/host/lib/index.js`）。

补丁文件 `host/<patch>`：YAML 列表（或 `{insert:[rows]}` 包裹），每行仅允许 `id, name, config, disabled, inject`；`id` 匹配 `^[A-Za-z][A-Za-z0-9._-]{0,63}$`，不得重复、不得占用内核保留行（`mychat-host, llm, session, typert, typert-loader, typert-gateway, remote-access, storage-json, credentials, webserver, connection, agent-default-model, auxiliary-model, llm-pi-ai, mcp-manager, kernel-overlay, kernel-plugins, kernel-market, kernel-mcp, agent-preset-registry` 以及前缀 `kernel- / mychat- / auxiliary-model- / llm- / tool- / agent- / session- / storage-`）；至少 1 行，至多 32 行；否则 `plugins/invalid-host-bundle`。行内 `name` 被忽略（由插件管理器统一改写为入口文件绝对路径）。

## 6. Overlay 片段（FR-PLUG-2，与 W5-A kernel-overlay 对账）

- 位置：`$DSH_HOME/plugins-overlay/<id>.yml`（仅 Host 半启用时存在；`id` = 插件 id，满足 kernel-overlay 的 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`）。
- 内容：首行注释 `# my-chat plugins-overlay fragment (<id>) — GENERATED by @mychat/kernel-plugins from host/cordis.patch.yml; do not edit`；随后是 YAML 列表，每行 `{id, name: <入口文件绝对正斜杠路径>, config?, disabled?, inject?}`（原子写：tmp + rename）。
- kernel-overlay `buildPluginInserts` 约束：顶层必须是列表；只允许 insert 行字段；`name` 必须落在 `<data-root>/files/plugins/<id>/host` 内 —— 入口文件 `<…>/host/<entryRel>` 满足；片段按 id 排序合并为 `- insert: [rows]` 追加在 `cordis.patch.yml` 末尾。W6-C 单测与 kernel-tests 用真 `compileOverlay` / 真 `lib/cli.js` 验证 `summary.pluginInserts = N`、`warnings = []`、插入行 `name` 与 `config` 逐字段一致。
- 触发：任何 Host 半状态变化（安装含 Host 且确认、更新含 Host、`setHostEnabled`、卸载/更新移除 Host）→ 写/删片段 → 向 host 管道发 `mychat-event {"name":"kernel.configChanged","payload":{"reason":"plugins"}}`；由 Rust 重编译 overlay 并重启 sidecar（生效方式 = 重启）。
  - **Rust 现状（需主代理转 W3-B/W4-A 修，见报告「共享文件请求」）**：`src-tauri/src/host_rpc.rs::dispatch` 目前只接受 `reason ∈ {"providers","mcp"}`，`plugins` 会被拒（`rpc/arguments-invalid`）。在 Rust 放行前：事件照常发出（stdout 可见、测试断言），`setHostEnabled`/`installFromZip`/`updateFromZip`/`uninstall` 的返回值都带 `restartRequired:true`，壳层可在 ~2s 内未见内核重启时调用 `kernel_restart('plugins')` 兜底。
- 启动对账：`[Service.init]` 打开域后立即 `repairOverlay()`：registry 中 `host.enabled=true` 的记录缺片段或内容过期 → 重写；无对应启用记录的 `plugins-overlay/*.yml` → 删除；不触发 `kernel.configChanged`。因 Host 目录损坏读不出行的记录只告警跳过（不删其片段）。
- 不改 `profiles/mychat/cordis.patch.yml`（恒 `[]`）、不改 bundle。

## 7. 存储与记录

### 7.1 `mychat_plugins`（single，迁移域 #14；`version:1`，`global:{schemaVersion:1}`）

表：`plugins`、`legacy_v1`、`kv`（后两者与 kernel-migrate 的 02 §4.14 迁移快照共存，原样保留）。zod 行 schema 宽松（`{id, source}` + passthrough）：迁移来的 v2 用户插件行 `{id, source:'user-v2', enabled, manifest, entry, dir, permissions, legacy}` 与 v3 行 `{id, source:'v3', …}` 同表共存，打开/写回不丢任何字段。

v3 注册表记录（`plugins[k(id)]`，key 用 `k()` 转义）：

```
{ id, source:'v3', name, version, description, author, license, homepage,
  enabled: boolean,                  // UI 半启用（默认 true）
  manifest: <规范化 v3 manifest>,
  entry: 'ui/index.js' | null,       // UI 入口（插件目录相对）
  dir: 'plugins/<id>',
  permissions: string[],             // UI 半令牌
  host: null | { present:true, enabled:boolean, permissions:string[], rows:string[],
                 packageName, hostVersion, entry:'host/<entryRel>' },
  origin: { type:'local'|'market'|'url'|'file', ref?, url? },
  sha256, sizeBytes, extractedBytes, fileCount,
  installedAt, updatedAt, previousVersion?, previousSha256? }
```

`listInstalled`/`getPlugin` 返回时附加 `format:'v3'`（v2 行 `format:'v2'`）。`old-v2` 行不由本接口启停/卸载/更新（`plugins/not-managed`）；与 v2 行同 id 的 v3 安装 → `plugins/id-conflict`。

### 7.2 `mychat_plugin_storage`（per-record，新域 #31）

表 `kv`；每插件一条记录，key `k(pluginId)`：`{ pluginId, entries: Record<string,string>, updatedAt }`。配额：`Buffer.byteLength(JSON.stringify(entries))` ≤ 1,048,576（1MB）；单值 ≤ 64KB；key 1..128 字符、无控制字符；超限 → `plugins/storage-quota-exceeded`（失败写入不改动既有记录）。`values` 为字符串。卸载默认保留 KV；`uninstall(id,{purgeData:true})` 才删。

### 7.3 `mychat_plugin_audit`（per-record，新域 #32；环形 ≤5000）

表 `audit`；key `k(record.id)`；记录 `{ id, ts(ISO-8601), pluginId, action, detail, actor:'user'|'system', …透传 }`。
`action ∈ {install, enable, disable, uninstall, update, permission-deny, net-fetch}`。`id` 缺省 `pa-<14 位毫秒>-<6 位十六进制>`；超 5000 条按 `(ts,id)` 删最旧。**与 kernel-scripts 共享**：scripts 传 `pluginId:'script:<scriptId>'`、`action:'permission-deny'`、`detail:{capability,hook,message}`、`actor:'system'`（可带 `scriptId` 等透传字段），优先调 `ctx.get('plugins').recordAudit(record)`，或自行打开/借域按同表同 schema 写。

### 7.4 `plugin_state.json`（R4：`<v6>/files/plugins/plugin_state.json`）

快照（非权威，registry 为准）：`{version:1, plugins:{<id>:{enabled, hostEnabled, version, updatedAt}}}`（仅 v3 行）；每次 registry 变更后原子重写。

### 7.5 目录语义

- `.staging/<id>/`：每次安装/更新先清空再解压；成功 `rename` 到正式目录；失败清理。
- `.trash/<id>-<oldVersion>-<stamp>/`：更新前旧版本（失败时回滚）、卸载目录、孤儿目录（`<id>-orphan-…`）、失败安装（`<id>-failed-install-…`）。`<stamp>` = `YYYYMMDDTHHMMSSZ-<4hex>`。不自动清理（可回滚依据）。

## 8. Remote API（ns `plugins`，wire 实参名 = 形参名）

| 方法（argNames） | 入参 | 返回 | 说明 |
|---|---|---|---|
| `ping()` | — | `{pong:true, namespace:'plugins', package:'@mychat/kernel-plugins', stub:false, appVersion:'0.6.0'}` | 探针 |
| `inspectZip(input)` | `{zipBase64?\|zipPath?, expectedSha256?}` | `{id,name,version,description,author,license,homepage,engines,engineSatisfied,engineMessage?,permissions,risks,ui,host:{present,permissions,rows,packageName,hostVersion}\|null,scripts,manifest,sha256,sizeBytes,extractedBytes,fileCount}` | 只校验不落盘（安装确认数据）。结构非法即抛错；引擎不满足不抛错（`engineSatisfied:false`） |
| `installFromZip(input)` | `{zipBase64?\|zipPath?, expectedSha256?, confirmHost?, origin?, actor?}` | 注册表记录 + `format:'v3'` + `restartRequired` | 已装 → `plugins/already-installed`；含 Host 且无 `confirmHost:true` → `plugins/host-confirmation-required`（details 带 `hostPermissions/risks`） |
| `updateFromZip(input)` | 同上（`id` 取自 ZIP 内 manifest） | 记录 + `format`, `restartRequired`, `hostChanged` | 必须新版本 > 旧版本（`plugins/not-an-update`）；旧目录备份 `.trash`，任一失败回滚目录+片段+记录 |
| `uninstall(id, options?)` | `options?: {purgeData?, actor?}` | `{uninstalled:true, id, previousVersion, trashedTo, purgedData, restartRequired}` | 仅 v3 |
| `listInstalled()` | — | 记录数组（v3+v2，`format` 标记） | 按 id 排序 |
| `getPlugin(id)` | — | 记录 \| `null` | |
| `setEnabled(id, enabled)` | boolean | 记录 + `format:'v3'` | UI 半启停（即时生效由壳层插件运行时负责）；审计 `enable/disable {half:'ui'}` |
| `setHostEnabled(id, enabled)` | boolean | 记录 + `format:'v3'` + `restartRequired:true` | 写/删片段 + `kernel.configChanged{plugins}`；审计 `{half:'host', rows}`；无 Host 半 → `plugins/no-host-half` |
| `repairOverlay()` | — | `{written:string[], removed:string[], unchanged:string[], warnings:string[]}` | 启动时自动跑一次；也可手动 |
| `kvGet(id, key)` | — | `string \| null` | |
| `kvSet(id, key, value)` | value: string | `{pluginId, key, bytes, quota, updatedAt}` | 超限 → `plugins/storage-quota-exceeded` |
| `kvDelete(id, key)` | — | `{pluginId, key, deleted, bytes, quota}` | |
| `kvList(id)` | — | `{pluginId, keys:string[], entries, bytes, quota, updatedAt}` | |
| `kvClear(id)` | — | `{pluginId, cleared, bytes:0, quota}` | |
| `listAudit(options)` | `{limit?≤500 (默认 100), pluginId?}` | 记录数组（新→旧） | |
| `recordAudit(input)` | `{pluginId, action, detail?, actor?, id?, ts?, …}` | 审计记录 | **非 Remote**（不在 marker 表；RPC 调不到）。同进程经 `ctx.get('plugins').recordAudit(...)` 调用；非法 action/pluginId → `plugins/invalid-argument` |

串行化：全部写操作经同一 Promise 链（网关并发派发 RPC）。

### 8.1 错误码总表

`plugins/invalid-argument` · `plugins/paths-unavailable` · `plugins/storage-unavailable` · `plugins/invalid-zip` · `plugins/zip-too-large` · `plugins/zip-unsupported` · `plugins/zip-corrupt` · `plugins/unsafe-path` · `plugins/too-many-files` · `plugins/extracted-too-large` · `plugins/invalid-layout` · `plugins/invalid-manifest` · `plugins/invalid-permission` · `plugins/reserved-id` · `plugins/invalid-host-bundle` · `plugins/engine-unsatisfied` · `plugins/zip-not-found` · `plugins/sha256-mismatch` · `plugins/host-confirmation-required` · `plugins/already-installed` · `plugins/id-conflict` · `plugins/not-found` · `plugins/not-managed` · `plugins/no-host-half` · `plugins/not-an-update` · `plugins/storage-quota-exceeded` · `plugins/io` · `plugins/internal`。

`host-confirmation-required.details = {id, version, hostPermissions, risks}`；`sha256-mismatch.details = {expected, actual}`；`already-installed.details = {installedVersion}`；`storage-quota-exceeded.details = {bytes, quota}`。

## 9. 生命周期（03 §5.7）

`inspect → install(verify sha256/engines/permissions → extract staging → swap → register → 写片段若 Host 已确认) → registered(enabled UI 默认 true) → enable/disable → update(旧版入 .trash，失败回滚) → uninstall(反注册 → .trash，KV 可选清除，片段移除)`。无静默自动更新；一切来自用户显式调用。

## 10. 与迁移/其它包的边界

- `kernel-migrate` 写 `mychat_plugins.{plugins,legacy_v1,kv}`（v2 用户插件/legacy v1/本地存储快照）。**兼容风险**：kernel-migrate `pluginsSpec` 的 `plugins` 行 schema 为 `source: z.literal('user-v2')` 且 `manifest/entry/dir/permissions/legacy` 必填；v3 行 `source:'v3'` 写入后，migrate `verify` 再打开该域会 `invalid-record`。需放宽为 `source: z.string()` + 其余可选（见报告共享文件请求；不影响迁移本身，只影响迁移后再次 `v6_verify`）。
- v2 运行时 / `.mychat-game` / legacy v1 解释器归 W8-H（`src/plugins/**`、`src/legacy-plugins/**`）；本包只提供 v3 生命周期与 v2 注册表只读共存。
- 内嵌 `scripts` 的执行与 `mychat_scripts` 域归 kernel-scripts（W6-A）；权限拒绝审计按 §7.3 共享。
- 市场 `market` ns 归 `@mychat/kernel-market`（`docs/plugin-market-contract.md`），通过 `ctx.get('plugins')` 调本包 `installFromZip/updateFromZip/uninstall/setEnabled/getPlugin/listInstalled`。

## 11. 测试与实证

- 单测 `sidecar/plugins/kernel-plugins/test/plugins.test.mjs`（26）：semver/engines；令牌词表；路径安全；manifest 正反例（25 个反例逐条断言错误码）；ZIP 往返/拒绝矩阵（穿越、符号链接、加密、重复、>2000 文件、解压炸弹 51MB→`extracted-too-large`、>20MB、ZIP64、CRC/大小损坏）；KV 配额；审计校验/环形裁剪；服务级（真临时目录 + 真 W5-A `compileOverlay`）：安装→记录/文件/`plugin_state.json`/审计/片段/事件、`confirmHost` 强制、sha256/engine/重复拒绝、UI-only、`setHostEnabled`/`repairOverlay`、非法 Host 包 6 例、更新+备份+回滚（故障注入 put 失败）、更新去 Host、卸载（purge/保留）、KV 配额、审计（含 scripts 形态 + 5000 环）、路径解析、安装 put 失败回滚。
- kernel-tests `kernel-tests/w6-plugins-market.test.mjs`（3）：A+B 真内核 install→`mychat_plugins.json`/`mychat_plugin_audit/audit/*.json`/`mychat_plugin_storage/kv/*.json`/`plugins-overlay/<id>.yml`/`mychat-event kernel.configChanged{plugins}`→真 overlay CLI 编译 `cordis.patch.yml` 含 insert 行→KV/配额/启停/更新/审计/`recordAudit` 不可 RPC；D 重启：DSH 实际从编译后的 overlay `import()` 并 `apply()` 两个 Host 半（各自写 `LOADED.txt` 实证），缺失片段在启动对账中补写。
- 未验证：真窗口 WebView2 里 UI 半 iframe 沙箱加载（归 W8-H 前端插件运行时）；`npm/git` 类 Host 包依赖安装（P1）；Host 半在真 DSH 中的 `ctx.tools`/`ctx.storage.domain` 等能力调用细节（仅实证模块被 import + `apply()` 执行，探针插件未调用 ctx 能力）；Rust 对 `reason:'plugins'` 的放行（当前被拒，见 §6）；多插件 Host 行冲突的运行时表现。
