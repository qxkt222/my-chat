# sidecar/ — my-chat 0.6.0 内核（DSH 0.4.0-rc.2 裁剪闭包 + `@mychat/*` cordis 插件）

本目录是 Tauri 壳的 Node sidecar 内核源码与 vendor 产物。运行期由 `scripts/assemble-kernel.mjs` 装配到
`src-tauri/resources/kernel/`（git-ignored），由 Rust supervisor 以

```
<resources>/kernel/node/node.exe <resources>/kernel/app/node_modules/@deepseek-ai/dsh/lib/bin.js --profile mychat
```

启动（00-FREEZE F1）。契约见 `docs/kernel-protocol.md`、`docs/kernel-namespaces.md` 与 `design/00-FREEZE.md`。

## 目录

| 路径 | 说明 | 是否手改 |
|---|---|---|
| `vendor/` | vendored DSH 闭包（node_modules 形状：`@deepseek-ai/*`、三方包） | **否**（`scripts/vendor-kernel.mjs` 产物） |
| `vendor-manifest.json` | 包清单：version/license/size/files/content integrity/via/declaredAs + `trimmed` + `dropped` + `thirdPartyAllowlist` + `patches`（post-copy 补丁：path/summary/sha256） | **否**（脚本产物） |
| `THIRD_PARTY_NOTICES.txt` | 第三方声明（按许可分组、去重文本、LGPL 专节含 LGPL-3.0-or-later 全文） | **否**（`scripts/gen-third-party-notices.mjs` 产物） |
| `licenses/LGPL-3.0-or-later.txt` | LGPL-3.0-or-later 全文（含所并入的 GPL-3.0；取自 SPDX license-list-data，`spdx-license-list@6.12.0`），仅用于生成 notices | 换版本时人工更新 |
| `plugins/` | `@mychat/*` cordis 插件源码（TS → esbuild → `lib/*.js` ESM） | 是（各包 owner） |
| `plugins/*/lib/` | 构建产物（`node sidecar/build.mjs`；`assemble-kernel.mjs` 自动重建并拷贝） | 否 |
| `package.json` / `package-lock.json` | my-chat 内核插件运行期依赖（fast-xml-parser、@mozilla/readability、linkedom、music-metadata、diff、anser）+ devDeps（esbuild、typescript、@types/node） | 依赖清单已冻结（00-FREEZE §10.3） |
| `node_modules/` | `npm install` 产物（git-ignored） | 否 |
| `build.mjs` | 构建全部 `plugins/*/src/index.ts` → `lib/index.js`（所有裸 import external；target esnext；不转换 TC39 装饰器） | 是（W3-A） |
| `tsconfig.json` | 编辑器/类型检查用（`@deepseek-ai/*` 路径映射到 `vendor/`，vendor 存在时才可解析） | 是（W3-A） |

## vendor 来源与升级

- 内核运行时：**DeepSeek Harness 0.4.0-rc.2**（`@deepseek-ai/dsh` version `0.4.0-rc.2`），desktop 构建提交
  `327753d5d26552086d3a6d962d16abc45eea6434`（`dshBuildCommit`，记入 `vendor-manifest.json`）。
- 生成命令（低频；升级 DSH 时才跑）：

  ```bash
  unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy
  node scripts/vendor-kernel.mjs --from-extract D:/AgentSandbox/dsh-extract-a   # 已提取树（验收路径）
  node scripts/vendor-kernel.mjs                                                # 默认：从本机 DSH 安装 resources/app.asar 解包到临时目录
  node scripts/vendor-kernel.mjs --from-asar <app.asar> [--keep-temp]
  node scripts/vendor-kernel.mjs --list                                         # 只打印闭包
  ```

- 闭包口径（与 DSH `collectInstallationScopePackages` 一致，`dependencies + peerDependencies + optionalDependencies`）：
  起点 = `sidecar/plugins/dsh-kernel-bundle/cordis.patch.yml` 的 `name:` 行（当前 116 个 DSH 包）
  + launcher 运行时根 7 个（`dsh-app-boot`、`dsh-official-bundles`、`dsh-home-paths`、`dsh-launch-environment`、`dsh-http-proxy`、`dsh-cmdline`、`dsh-atomic-write`）
  + launcher 直接 import 的三方根（`commander`、`js-yaml`）
  + 运行期按名加载的 2 个包（`dsh-host-directory-picker-native`、`dsh-host-directory-picker-browse`：`directory-picker-auto` 按宿主情况挂载其一，其注释要求组合方声明两者）。
  BFS 同时读取包内嵌套 `node_modules` 的清单（嵌套副本可能声明提升副本没有的依赖，如 `dsh-host-webserver/node_modules/negotiator@1.1.0 → content-type`）。
- `@deepseek-ai/dsh` 入口包只 vendor `lib/*.js` + `LICENSE` + 重写后的 `package.json`（`dependencies` 收窄为 7 运行时根 + `commander`/`js-yaml`/`node-addon-require-builtin` + `@mychat/dsh-kernel-bundle`；`dsh-plugin-manager` 只在 `dsh plugin` 子命令里动态 import，不需要）。
- 裁剪（默认，`--no-trim` 关闭）：每个包去掉 `src/`（**若** `main`/`module`/`browser`/`bin`/`exports` 的运行期入口指向 `src/` 则保留，如 `debug`）、`README*`、`CHANGELOG*`、`HISTORY.*`、`*.md`（`LICENSE*`/`NOTICE*`/`COPYING*` 除外）、`*.map`、`*.tsbuildinfo`。入口包另去 `docs/`、`src/`。每个删除项记入 manifest `trimmed`（目录以 `/**` 记一条，含字节/文件数）。
- 禁包自检：`@deepseek-ai/*` 不得命中 `client-ui-|experimental-|cua|office|libreoffice|otel|telemetry|deepseek-account|llm-deepseek|plugin-market|plugin-manager|remote-config|anonymous-user-id|dsh-web-app|web-frontend`；任何包不得命中 `libreoffice|office-kit|opentelemetry|@deepseek-ai/dsh-anonymous-user-id`。命中即列出并 exit 1。**唯一三方例外**：`@earendil-works/pi-telemetry`（pi-ai 的依赖；进程内 telemetry 契约库，无 exporter、无后端，见其 README），记录在 manifest `thirdPartyAllowlist`。
- 相对 W2-A 基线（335 闭包）的差异（见 manifest `dropped`）：去掉 `dsh-credentials-local`（R22：`credentials` 行改挂 `@mychat/kernel-credentials`）、`dsh-message-feedback`（bundle 删其行：它静态 import `dsh-command-feedback` → 拉入 `dsh-anonymous-user-id`）+ `dsh-command-feedback` + `dsh-anonymous-user-id`；加入 `dsh-tool-agent-team`（R12）、`commander`、`js-yaml`、`argparse`（`Python-2.0` 许可，js-yaml 的依赖）、`content-type`（嵌套 negotiator 的依赖）、directory-picker 两个后端。当前：**339 个 vendor 包**（187 `@deepseek-ai` + 152 三方，含 `@deepseek-ai/dsh` 入口包）= 338 闭包 + 入口。
- **post-copy 补丁**（`scripts/vendor-kernel.mjs` 的 `VENDOR_PATCHES`）：vendored 文件仍**不手改**；每条补丁在复制进 staging 后、`packageIntegrity` 计算前应用到副本（integrity 覆盖补丁后字节），每次重跑 vendor 自动重放，记录在 manifest `patches:[{path,summary,sha256}]`；锚点缺失/不唯一或目标包不在闭包里时脚本直接失败（不会静默产出未打补丁的包）。当前 1 条：
  - `@deepseek-ai/dsh-storage-json/lib/index.js`（`storage-json-bounded-record-load`，W3-A，W4-B P1）：`loadTableRecords` 由「整表一次无上限 `Promise.all(files.map(readFile))`」改为每批 128 个文件的顺序批次循环（Windows 单表 >~8190 文件会 EMFILE，未读出的记录被 `readRecord` 当不存在而静默丢失）；`readRecord`（含 `global.json`）不再吞掉非 ENOENT 错误：瞬态错误（`EMFILE`/`ENFILE`/`EAGAIN`/`EBUSY`，win32 另含 `EPERM`/`EACCES`）指数退避重试 4 次（20/40/80/160ms），持续失败或其它非 ENOENT 错误用 `process.emitWarning`（`code=MYCHAT_STORAGE_RECORD_READ`）按 path+code 每进程只报一次；记录仍按 per-record 契约「不可读/畸形文档视为不存在」返回 undefined（不改变单条坏文档不拒绝整个 unit 的语义）。
- 升级到新 DSH：改 `scripts/vendor-kernel.mjs` 的 `DSH_VERSION` 与 `dsh/package.json` 的依赖版本、各 `@mychat/*` `package.json` 的 `engines.dsh`/依赖版本；重跑 vendor → build → assemble → `node kernel-tests/run.mjs`；检查 `dsh-app-boot` 的 profile 解析逻辑是否有变（`collectInstallationScopePackages`、`mergeBundlePlugins`、`evaluatePluginCompatibility`）。若新版本 `dsh-storage-json` 的 `loadTableRecords`/`readRecord` 文本有变，vendor 会因补丁锚点不匹配而失败——需先确认上游是否已修复，再更新或删除 `VENDOR_PATCHES` 中对应条目。

## 许可

- 运行时 `THIRD_PARTY_NOTICES.txt` 由 manifest + 各 vendored 包的 `LICENSE*`/`NOTICE*` 文件生成；装配时在 `resources/kernel/THIRD_PARTY_NOTICES.txt` 追加第 5 节「my-chat sidecar runtime dependencies」（`@mychat/node_modules` 里的 npm 包，文本取自其 LICENSE 文件）。
- **LGPL 专节**：`@img/sharp-win32-x64@0.35.5`（`Apache-2.0 AND LGPL-3.0-or-later`，内含 libvips 预编译库）以未修改的独立文件随包分发，位于 `resources/kernel/app/node_modules/@img/sharp-win32-x64/`；可替换为兼容版本；源码见 sharp/libvips 仓库；LGPL-3.0-or-later 全文随 notices 附上。发版前建议人工复核（非法律意见）。
- 未逐文件扫描许可头，只按 `package.json` `license` + 包内 LICENSE/NOTICE 文件聚合。

## 插件包（35 个 = `dsh-kernel-bundle` + `dsh-host` + 33 个 `kernel-*`）

- W3-A 全部就位：`dsh-kernel-bundle`（行集终稿）、`dsh-host`（就绪行 + 管道）、27 个 ns 包（`TypertRemoteService` 桩，各暴露 `ping`；`diagnostics` 另有 `pingStream`；`kernel-media` 同时提供 `media` + `runtimes`）、函数占位桩（`kernel-rp`、`kernel-sim`、`kernel-overlay`、`kernel-migrate`、`kernel-llm-template`）、`kernel-credentials` 桩（内存 records + 未配置 refs）。
- 每个包的实现 owner 与波次见其 `package.json` 的 `mychat.kernel`（`owner`/`wave`/`namespaces`/`stub`）及 `docs/kernel-namespaces.md`。
- 新增构建入口（如 CLI）：在包 `package.json` 写 `"mychat": { "build": { "entries": ["src/cli.ts"] } }`，`build.mjs` 会额外产出 `lib/cli.js`；`assemble-kernel.mjs` 拷贝 `package.json` + `lib/**` + 可选 `cordis.patch.yml`/`presets/`。
- 运行期第三方依赖：只写 `sidecar/package.json` 的 `dependencies`（已冻结清单）；装配时连同传递闭包复制到 `resources/kernel/app/node_modules/@mychat/node_modules/`，插件里直接 `import 'fast-xml-parser'` 即可解析。

## 构建 / 装配 / 测试

```bash
node sidecar/build.mjs                      # 生成 sidecar/plugins/*/lib/*.js
node scripts/fetch-runtimes.mjs --node      # .runtime-cache/node-24.22.3-win32-x64/node.exe（离线，sha256 钉在 scripts/runtime-pins.json）
node scripts/assemble-kernel.mjs            # build + 校验 vendor 完整性 + 装配 src-tauri/resources/kernel/
node kernel-tests/run.mjs                   # kernel-smoke（装配后自动运行；未装配打印 SKIP）；等价：node --test "kernel-tests/*.test.mjs"
```
