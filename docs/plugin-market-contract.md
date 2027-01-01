# 插件市场契约（plugin-market-contract）· `@mychat/kernel-market`（ns `market`）

- 状态：W6-C 实装落盘（2027-01-01）。真相源：`design/00-FREEZE.md` FC-06 / FR-PLUG-3 / §5.1 #29 / §5.2 #8、`design/03-product-ui-ecosystem.md` §6.1 / §5.7。
- 实现：`sidecar/plugins/kernel-market/src/{pure,service,index}.ts` → `lib/{pure,service,index}.js`。
- 测试：`sidecar/plugins/kernel-market/test/market.test.mjs`（16 条，本地回环 http 桩 + 假 plugins 服务）；`kernel-tests/w6-plugins-market.test.mjs` C/D（真内核 + 回环索引桩 + 真 kernel-plugins）。
- 结论：**自建索引 `mychat-market-index@1`（JSON 静态文件；https URL 或本地文件）**；无内置官方源、不 phone-home（不添加索引源就不发任何请求）；市场不托管代码，只消费索引里的包地址与校验和。`source.type` 0.6.0 只实现 `url` 与 `local`；`npm`/`git` 为 P1（列出但标记不可安装）。

## 1. 包、域与依赖

| 项 | 值 |
|---|---|
| 包 | `@mychat/kernel-market`（`sidecar/plugins/kernel-market/`） |
| Remote ns | `market`（服务名 `market`） |
| 拥有域 | `mychat_market`（single，新域 #29，`version:1`，`global:{schemaVersion:1}`）：表 `sources`、`installed` |
| 委派 | `ctx.get('plugins')`（`@mychat/kernel-plugins`）：`installFromZip / updateFromZip / uninstall / setEnabled / getPlugin / listInstalled`；不可用 → `market/plugins-unavailable` |
| 写盘面 | 只写 `mychat_market` 域；插件文件/注册表/审计/overlay 全由 kernel-plugins 写；**无自有临时目录**；索引缓存仅内存 |
| 网络面 | 只对用户显式添加的索引源/包地址发 GET（无 Authorization、无 cookie、无 query 凭据） |

## 2. 索引格式 `mychat-market-index@1`（FC-06）

```jsonc
{
  "format": 1,
  "title": "My Chat Plugin Index",
  "description": "…",
  "updatedAt": "2027-01-01T00:00:00Z",
  "metadata": { "categories": ["效率","娱乐","工具","主题"], "labels": ["官方","社区"] },
  "plugins": [
    {
      "id": "com.example.foo",
      "name": "Foo 工具集",
      "description": "…",
      "icon": "https://…/icon.png",          // 或 data:image/(svg+xml|png)…
      "author": "Example",
      "homepage": "https://…", "repository": "https://…",
      "category": "工具", "tags": ["notes"], "badges": ["community"],
      "detail": "https://…/foo/README.md",
      "versions": [
        {
          "version": "1.2.0",
          "channel": "stable",
          "publishedAt": 1798761600,
          "minAppVersion": "0.6.0",
          "engines": { "dsh": "0.4.0-rc.2" },   // 可含 mychat: ">=0.6.0 <0.7.0"
          "source": { "type": "url", "url": "https://…/foo-1.2.0.mychat3.zip", "sha256": "<64hex>", "sizeBytes": 123456 },
          "permissions": ["ui:notify", "net:fetch:https://api.example.com"],
          "host": false
        }
      ]
    }
  ]
}
```

### 2.1 校验与规范化（`pure.ts::validateIndex` / `applySourceKind`）

- 结构错误 → 整份索引拒绝：`market/invalid-index`（非对象；`format !== 1`；`plugins` 非数组；`plugins` > 5000 条）。
- 条目级问题只告警跳过（`warnings[]`）：非对象条目；`id` 不合法（`^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$` 且 ≤64）；重复 `id`（保留首次）；`versions` 非数组/无合法版本。
- 版本级：`version` 非 SemVer → 丢弃该版本；`channel` 默认 `stable`；`engines.mychat` 非法忽略；`minAppVersion` 非法忽略；`permissions` 仅收字符串（≤64×200）；`host` 归一为布尔（`true` 或非空对象）；按 SemVer 降序排序。
- `source.type` 归一（不可安装原因 `unsupportedReason`）：
  - `url`：`url` 必须 https，或**仅本机回环** `http://127.0.0.1|localhost|[::1]`（本地桩/测试；无凭据）→ 否则 `insecure-url`；`sha256` 必须 64 位小写十六进制（大小写归一）→ 否则 `sha256-missing`；`sizeBytes` 可选正整数且 ≤ 20MB。
  - `local`：`path` 必须是安全相对路径（无 `..`/绝对/盘符/反斜杠）→ 否则 `unsafe-path`；只对**本地索引文件**（source kind `local`）有效，URL 索引里的 `local` 版本 → `local-relative-to-url-source`；`sha256` 可选（给出则校验，缺省记实际值）；`sizeBytes` 可选。
  - `npm` / `git` / 其它：`source-unsupported`（P1，0.6.0 不可安装）。
- 引擎兼容 `engineCompatible`：`minAppVersion ≤ 0.6.0` 且 `engines.mychat`（若有）被 `0.6.0` 满足（同一套 SemVer range 规则：`>= <= > < = ^ ~`、空格 AND、`||` OR、`*`）。
- 版本选择：`pickLatestVersion` = 最高兼容版本（展示用）；`pickLatestInstallable` = 最高「兼容且 `unsupportedReason === null`」版本（安装/更新默认选它）；`findVersion` 精确匹配。

## 3. 源（`mychat_market.sources`，key `k(id)`）

```
{ id: 'src-<8hex>', kind: 'url' | 'local', url?, path?, title, enabled: boolean,
  addedAt, lastFetchedAt: string|null, lastError: string|null }
```

- `addSource({url | path, title?})`：二选一。`url` 走 `validateSourceUrl`（https；或本机回环 http；禁止内嵌凭据）→ 违规 `market/insecure-url` / `market/invalid-source`；`path` 必须是绝对路径或 `file://` URL（归一为绝对路径）→ 否则 `market/invalid-source`。同 kind+目标重复 → `market/source-exists`。`title` 缺省 = URL / 文件名（≤120）。
- `removeSource(id)`：删记录 + 清内存缓存；`setSourceEnabled(id, enabled)`：仅影响默认 `browse/checkUpdates/install(无 sourceId)` 的扫描范围；显式 `sourceId` 可访问被禁用的源。
- 拉取（`fetchIndex`/首次 `browse`/`install`/`update`/`checkUpdates`）：
  - URL 源：`GET`（`accept-encoding: identity`、`user-agent: mychat-market/0.6.0`、`connection: close`），**超时 10s**（总期限）、**≤ 16 MiB**（声明超限即拒）、跟随 ≤ 3 次重定向（每跳重新校验 URL 策略）、非 2xx → `market/fetch-failed`、超时 → `market/timeout`、超限 → `market/index-too-large`。
  - 本地源：读文件（缺失 `market/local-index-not-found`；>16MiB `market/index-too-large`）；`local` 版本路径相对**该索引文件所在目录**解析，且必须仍在目录内。
  - 成功：更新 `lastFetchedAt`、`lastError:null`、写内存缓存；失败：写 `lastError`（截 300 字符）并抛错。`fetchIndex` 总是强制刷新；`browse/checkUpdates` 用缓存（`refresh:true` 强制刷新）。

## 4. 已安装记录（`mychat_market.installed`，key `k(id)`）

```
{ id, version, sourceId, sourceTitle, source: { type:'url'|'local', url:string|null, path:string|null },
  sha256, installedAt, permissions: string[], host: boolean, enabled: boolean, updatedAt }
```

权威仍是 kernel-plugins 注册表；`market/listInstalled` 会对账：注册表已无该 v3 插件 → 删除陈旧记录；`version/enabled/host` 以注册表为准。`market/uninstall` 同时删市场记录。

## 5. 安装 / 更新 / 卸载流程

### 5.1 `market/install({id, version?, sourceId?, confirmHost?, refresh?})`

1. `id` 必须匹配 v3 插件 id 规则，否则 `market/invalid-argument`。
2. 调 `plugins.getPlugin(id)`：已装 v3 → `market/already-installed`（`details.installedVersion`；升级走 `market/update`）；已装 v2 → `market/id-conflict`。
3. 定位：`sourceId` 给定 → 仅该源（拉取失败直接抛错；无该插件 → `market/plugin-not-found`；无该版本 → `market/version-not-found`）；未给定 → 按 `addedAt`（再按 id）扫描启用的源，首个含该插件的源胜出（拉取失败的源记入 `errors` 并继续）。
4. 版本 = 显式 `version` 或 `pickLatestInstallable`；不兼容 → `market/no-compatible-version`；`unsupportedReason` 非空 → `market/version-not-installable`（`details.reason`）。
5. 索引声明 `host:true` 且 `confirmHost !== true` → `market/host-confirmation-required`（`details:{id, version, hostPermissions}`），**在下载前**拒绝。（索引的 `host` 可能不实；真 manifest 含 Host 时还会被 kernel-plugins 以 `plugins/host-confirmation-required` 拦下。）
6. 取包：`url` → `GET`（**超时 60s**、≤ 20 MiB、重定向 ≤ 3、同 URL 策略）→ `market/fetch-failed` / `market/timeout` / `market/zip-too-large`；`local` → 读索引目录内相对路径文件（缺失 `market/zip-not-found`；>20MiB `market/zip-too-large`）。
7. 校验：`sizeBytes` 给出且不符 → `market/size-mismatch`；`sha256` 给出且不符 → `market/sha256-mismatch`（`details:{expected, actual}`）。
8. `plugins.installFromZip({zipBase64, expectedSha256, confirmHost, origin:{type:'market', ref:<sourceId>, url}})`（kernel-plugins 再校验一次 sha256 + ZIP 限额 + manifest/engines/Host 包）。
9. 写 `mychat_market.installed` 记录；返回 `{installed, restartRequired, host, permissions, sha256}`。失败任一步 → 不写 installed（kernel-plugins 自身回滚目录/片段/注册表）。

### 5.2 `market/update({id, version?, sourceId?, confirmHost?, refresh?})`

必须已装 v3（否则 `market/not-installed` / `market/not-managed`）；目标版本必须 > 已装版本（`market/not-an-update`，`details:{installedVersion, candidateVersion}`）；其余同 5.1（定位、引擎、可安装性、Host 确认、下载、校验）；调 `plugins.updateFromZip`（旧版入 `.trash`，失败回滚）；更新 installed 记录；返回 `{installed, previousVersion, restartRequired, host, sha256}`。

### 5.3 `market/uninstall({id, purgeData?})`

调 `plugins.uninstall(id, {purgeData})` → 删 `installed` 记录 → 返回 `{...pluginsResult, removedRecord}`。

### 5.4 无静默自动更新

`checkUpdates` 只读（不发通知、不写盘除源 `lastFetchedAt/lastError`）；更新必须由 `market/update` 显式触发。

## 6. `browse` 输出形状

`browse({sourceId?, q?, category?, tag?, refresh?})` → `{ items, sources, errors, warnings }`：

- `items[]`（跨源按插件 id 去重，首个源胜出；按 `name,id` 排序）：`{id, name, description, icon, author, homepage, repository, category, tags, badges, detail, sourceId, sourceTitle, sourceKind, latestVersion, latestInstallableVersion, host, permissions, installed:{version,enabled}|null, updateAvailable, versions[]}`；
- `versions[]`：`{version, channel, publishedAt, minAppVersion, engines, host, permissions, sizeBytes, sha256, sourceType, engineCompatible, installable, unsupportedReason}`；
- `updateAvailable` = 已装且 `latestInstallableVersion > installed.version`；
- 过滤：`q`（小写子串匹配 id/name/description/author/tags）、`category`（精确）、`tag`（精确）；
- 源拉取失败：非严格（未给 `sourceId`）记入 `errors:[{sourceId,message}]` + `sources[].error`，不整体失败；严格（给了 `sourceId`）直接抛错；`plugins` 服务不可用时 `installed:null` 并追加 warning；
- 无任何源 → `{items:[], sources:[], errors:[], warnings:[]}`，**零网络请求**。

`getPlugin({id, sourceId?, refresh?})` → 同 item + `problem`（`string|null`；`no-compatible-version` 等），找不到返回 `null`。

`checkUpdates()` → `{updates:[{id, name, installedVersion, latestVersion, sourceId, sourceTitle, host, permissions, sizeBytes, sha256}], errors:[{sourceId,message}], warnings, checkedSources}`；只列比已装更新且**可安装且引擎兼容**的版本（同源优先去重）。

## 7. Remote API（ns `market`，wire 实参名 = 形参名）

| 方法（argNames） | 入参 | 返回 |
|---|---|---|
| `ping()` | — | `{pong:true, namespace:'market', package:'@mychat/kernel-market', stub:false, appVersion:'0.6.0'}` |
| `listSources()` | — | 源数组（`addedAt,id` 升序） |
| `addSource(input)` | `{url?\|path?, title?}` | 源记录 |
| `removeSource(id)` | `src-<8hex>` | `{removed, id}` |
| `setSourceEnabled(id, enabled)` | boolean | 源记录 |
| `fetchIndex(input)` | `{sourceId}` | `{sourceId, title, description, updatedAt, metadata, fetchedAt, bytes, plugins, warnings}`（强制刷新） |
| `browse(input)` | `{sourceId?, q?, category?, tag?, refresh?}` | §6 |
| `getPlugin(input)` | `{id, sourceId?, refresh?}` | §6 item+`problem` \| `null` |
| `checkUpdates()` | — | §6 |
| `install(input)` | `{id, version?, sourceId?, confirmHost?, refresh?}` | §5.1 |
| `update(input)` | `{id, version?, sourceId?, confirmHost?, refresh?}` | §5.2 |
| `uninstall(input)` | `{id, purgeData?}` | §5.3 |
| `listInstalled()` | — | 对账后的市场安装记录数组 |
| `setEnabled(id, enabled)` | boolean | 委派 `plugins.setEnabled` 并同步 installed 记录 |

### 7.1 错误码总表

`market/invalid-argument` · `market/invalid-source` · `market/insecure-url` · `market/invalid-url` · `market/source-not-found` · `market/source-exists` · `market/fetch-failed` · `market/timeout` · `market/index-too-large` · `market/invalid-index` · `market/local-index-not-found` · `market/plugin-not-found` · `market/version-not-found` · `market/no-compatible-version` · `market/version-not-installable` · `market/host-confirmation-required` · `market/zip-too-large` · `market/zip-not-found` · `market/size-mismatch` · `market/sha256-mismatch` · `market/already-installed` · `market/id-conflict` · `market/not-installed` · `market/not-managed` · `market/not-an-update` · `market/plugins-unavailable` · `market/storage-unavailable` · `market/internal`。委派给 kernel-plugins 的错误（如 `plugins/already-installed`、`plugins/invalid-zip`、`plugins/engine-unsatisfied`、`plugins/host-confirmation-required`、`plugins/invalid-manifest`）原样透传（保留其 code/details）。

## 8. 安全要点（T6 供应链）

- https 强制（仅本机回环放行 http 供本地桩/离线镜像）；URL 不得内嵌凭据；不发送 Authorization/cookie。
- 索引 ≤16MiB/10s；包 ≤20MiB/60s；`sha256`（url 版本必填）与 `sizeBytes` 双重校验；下载大小与声明不符即拒。
- 本地索引的 `local` 版本路径必须相对且不逃逸索引目录；`local` 类型在 URL 索引中一律不可安装。
- 安装确认所需信息（sha256 前 16 位、权限、Host 标记、引擎兼容）来自 `browse/getPlugin`（索引声明）与 `plugins/inspectZip`（真 manifest）；**真边界校验以 kernel-plugins 为准**。
- 不内置官方源；首次打开市场页为空态（`listSources=[]`、`browse` 零请求）。
- 版本钉住：`install/update` 可显式 `version`；更新必须更高版本且用户显式触发。

## 9. 测试与实证

- 单测 `sidecar/plugins/kernel-market/test/market.test.mjs`（16）：SemVer/range；URL 策略；`validateIndex` 规范化 + 告警 + P1/不安全版本标记 + 结构错；`applySourceKind` 与选版；源管理（重复/非法/切换/删除）；回环 http 桩 `fetchIndex`（重定向、坏 JSON、HTTP 500、声明超大、重定向环、超时 + `lastError` 落盘）；本地索引（含 `file://`、缺失）；`browse` 合并/去重/installed/update/过滤/严格与非严格错误；url 安装（下载、sha256/size 校验、委派参数、installed 记录、重复安装、篡改拒绝）；Host 确认前置拒绝 + npm/缺 sha/引擎不兼容；本地索引安装/更新（相对路径、穿越、缺包）；更新流（not-an-update/not-installed/not-managed/确认透传/正常更新）；`checkUpdates`；卸载/对账/`setEnabled`；plugins 服务不可用降级。
- kernel-tests `kernel-tests/w6-plugins-market.test.mjs` C/D：真内核 + 回环索引桩：`addSource`（http 远程拒绝）→ `fetchIndex` → `browse`（缺失源入 errors）→ Host/sha256/未知插件拒绝 → `install`（真 kernel-plugins 落盘：`mychat_plugins.json`、`mychat_market.json` sources/installed）→ 重复安装双层错误 → 索引升 1.1.0 → `checkUpdates` → `update`（真 updateFromZip + `.trash` 备份）→ `listInstalled`/`setEnabled`（委派）→ `uninstall`（注册表+市场记录+目录三者一致移除）→ `removeSource`；重启后源记录持久。
- 未验证：真实公网 https 源/TLS 证书链（只用本地回环 http 桩）；`npm`/`git` 安装（P1 未实现）；大索引（数千插件）的 UI 性能；索引签名/badges `verified` 校验（0.6.0 只透传 `badges`，不做签名验证）。
