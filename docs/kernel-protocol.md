# 内核协议（kernel-protocol）· 内核侧契约

- 状态：W3-A（kernel-build）初稿；只增不删。W3-B 追加「Rust supervisor / 反代网关 / Tauri 命令 / 事件」各节；W4+ 追加各自的管道/命名空间细节。
- 真相源：`design/00-FREEZE.md` §3（F1–F16、§3.1 overlay、§3.2 管道）、§13（S1–S10）。本文只记录**实现与实证**；冲突以 FREEZE 为准。
- 实现位置：`sidecar/plugins/dsh-host/`（就绪行 + 管道）、`sidecar/plugins/dsh-kernel-bundle/`（行集）、`sidecar/plugins/kernel-*/`（命名空间插件）、`scripts/{vendor-kernel,assemble-kernel,gen-third-party-notices,fetch-runtimes}.mjs`、`kernel-tests/`。

## 1. sidecar 启动（F1/F2）

```
<resource_dir>/kernel/node/node.exe <resource_dir>/kernel/app/node_modules/@deepseek-ai/dsh/lib/bin.js --profile mychat
```

- 无其它命令行参数（`webserver` 行写死 `host:'127.0.0.1', port:0`；`connection` 行 `trustedHosts: []`）。
- 环境变量（Rust 设置，见 FREEZE F2）：`DSH_HOME`、`DSH_AGENTS_HOME`、`DSH_TELEMETRY_DISABLED=1`、`NODE_ENV=production`、`NO_PROXY/no_proxy=127.0.0.1,localhost,::1`、`MYCHAT_GENERATION`、`MYCHAT_DATA_ROOT`、`MYCHAT_LLAMA_PORT`；删除 `NODE_OPTIONS/ELECTRON_RUN_AS_NODE/DEEPSEEK_API_KEY/DEEPSEEK_BASE_URL/DSH_TELEMETRY_OTLP_URL/HTTP(S)_PROXY/ALL_PROXY`。**不注入任何 provider 密钥**（R5）。`cwd=<v6>\workspace`。
- `stdin` 必须是**保持打开的管道**（宿主 RPC，§3）；`stdout` 是协议行 + 日志行（Rust 只认固定前缀行，其余忽略）；`stderr` 是日志（→ `v6\logs\kernel.log`）。
- 启动前 Rust 自愈写入 `$DSH_HOME/profiles/mychat/{package.json, cordis.patch.yml:"[]", cordis.yml:"[]"}`（F4）。`$DSH_HOME/cordis.patch.yml`（home 级 overlay）不归 Rust，由 `@mychat/kernel-overlay` 的预启动编译器生成（R19，W5-A 实现；当前 W3 无该文件时内核照常启动）。
- profile 的 bundle 列表 = `["@mychat/dsh-kernel-bundle"]`。该包必须由 `@deepseek-ai/dsh/package.json` 的 `dependencies` 声明（vendor 脚本已改写：7 运行时根 + `commander`/`js-yaml`/`node-addon-require-builtin` + `@mychat/dsh-kernel-bundle`），bundle 自身 `dependencies` 声明全部行包（DSH 行 118 个 + `@mychat/*` 34 个：`dsh-host` + 33 `kernel-*`）。
- **关闭约定（W3-A 新增约定，S4）**：sidecar 读到 `stdin` EOF（父进程关闭 stdin 管道）→ 拒绝未决请求、标记管道关闭、在进程内 `process.emit('SIGTERM')` → DSH launcher 的 `SIGTERM` 处理器走优雅关闭并以 **exit 0** 退出（实测 ~0.1–0.4 s）。Rust 可用「关 stdin → 等 ≤2 s → Job Object/taskkill 兜底」替代直接杀进程。`stdin` 若被设为 `'ignore'`/`/dev/null`，sidecar 会立刻收到 EOF 并退出——必须传管道。

## 2. 就绪行（F3；S2 已完成）

`@mychat/dsh-host`（bundle 第一行 `mychat-host`，`inject: ['webServer']`）在 **Loader 结算 + `auditStartupEntries` 通过** 之后向 stdout 打印单行：

```
mychat-ready {"protocol":1,"origin":"http://127.0.0.1:<dshPort>","token":"<43 字符 base64url>","pid":<n>,"kernel":"0.4.0-rc.2","profile":"mychat","home":"<DSH_HOME>","generation":"<n>"}
```

| 字段 | 来源 | 说明 |
|---|---|---|
| `protocol` | 常量 `1` | 行前缀固定 `mychat-ready `（含一个空格） |
| `origin` | `webserver/entry-url` 回调条目的 `URL.origin` | `http://127.0.0.1:<dshPort>`（`port:0` OS 分配） |
| `token` | 同一 URL 的 `?token=` | 43 字符 base64url 启动令牌；**不写日志**（dsh-host 不打印 URL/token；kernel-tests 断言 stderr 不含 token） |
| `pid` | `process.pid` | 子进程 PID |
| `kernel` | `@deepseek-ai/dsh/package.json` 的 `version` | `0.4.0-rc.2` |
| `profile` | `ctx.get('profileContext').name` | `mychat`（缺省回退 `mychat`） |
| `home` | `resolveDshHome()`（`@deepseek-ai/dsh-home-paths`） | 即 `$DSH_HOME` 解析值 |
| `generation` | `process.env.MYCHAT_GENERATION ?? ''` | Rust 每次 spawn 递增传入 |

- 机制与 `@deepseek-ai/dsh-web-app` 的 `announceReady` 逐行同构（web-app 不 vendor）：`ctx.get('loader')?.await()` → `auditStartupEntries(ctx[Context.root], 'mychat', () => {})` → `ctx.emit(ctx.webServer, 'webserver/entry-url', origin + '/', entries)`，取 `label === 'dsh web'`（`dsh-host-authentication-token` 压入的带 token URL）的条目。无该条目 → 抛错（stderr `mychat-host: not ready: …`），不打印就绪行。
- 超时：dsh-host 25 s 兜底（stderr + `exit 3`）；Rust 30 s 超时（F14）。启动失败时 launcher 自己输出诊断并退出（dsh-host 只记 stderr，不抢退出码）。
- 时序：DSH launcher 在 `boot()` 返回后立刻 `appReady.commit()`，API gateway 随即注册 `/api/remote.mux` 的 WS 路由（`ctx.get('appReady').onReady`）；因此「就绪行」可能比 mux 路由注册早几毫秒——Rust 在就绪行之后还做 token→cookie 交换与 catalog 探活，届时 mux 已就绪。
- 实测（本机热缓存，装配目录 `src-tauri/resources/kernel`）：ready **≈2.4 s**；就绪后 stdout 仅该一行，stderr 空。
- `--version`：`node.exe …/dsh/lib/bin.js --version` → `0.4.0-rc.2`（exit 0）。

## 3. host RPC 管道（sidecar ↔ Rust，FREEZE §3.2 / R27）

传输：Rust→sidecar = `stdin`；sidecar→Rust = `stdout`；UTF-8 NDJSON，**行首固定前缀**（前缀后紧跟一个空格再跟 JSON）：

| 前缀 | 方向 | 形态 |
|---|---|---|
| `mychat-ready ` | sidecar→Rust | F3 就绪对象（一次） |
| `mychat-req ` | 双向 | `{"id":"<n>","method":"<m>","params":{…}}`（sidecar→Rust 为请求；Rust→sidecar 为请求，`id` 用于回 `mychat-res`） |
| `mychat-res ` | 双向 | `{"id":"<n>","ok":true,"result":…}` / `{"id":"<n>","ok":false,"error":{"code","message"}}` |
| `mychat-event ` | sidecar→Rust | `{"name":"<event>","payload":{…}}` 单向通知 |

- 实现：`sidecar/plugins/dsh-host/src/pipe.ts`（进程级单例；一个 stdin 读循环、串行 stdout 写）。`dsh-host` 的 `apply` 把它作为 `mychatHost` 服务提供：`ctx.get('mychatHost')`。
- 其它内核插件（如 W4-B 的 `@mychat/kernel-credentials`）用它：
  ```ts
  const host = ctx.get('mychatHost')
  const { value } = await host.request('vault.resolve', { ref })          // 30 s 默认超时，可 { timeoutMs }
  host.notify('kernel.configChanged', { reason: 'providers' })            // 单向
  const off = host.handle('kernel.stopping', async (params) => { … })      // Rust→sidecar 请求处理；返回 disposer
  host.onClose((reason) => { … })                                          // stdin 关闭
  ```
  `HostPipe` 只有这 5 个成员：`closed`（只读）、`request`、`notify`、`handle`、`onClose`；同一 method 重复 `handle` 抛错。
- `request(method, params)` 自动分配 `id = "1","2",…`（进程内递增字符串），超时默认 30 s（`host/timeout`），管道关闭后立即以 `host/closed` 拒绝，超时定时器 `unref()`。响应按 `id` 配对，未知 `id` 静默丢弃，畸形 `mychat-res`/`mychat-req` 记 stderr（不打印内容）。
- Rust→sidecar 请求：`handle()` 未注册的 method 回 `{"ok":false,"error":{"code":"host/forbidden","message":"method … is not allowed over the host pipe"}}`；处理器抛错回 `host/internal`（或错误自带 `code`）。**内置** handler：`kernel.ping` → `{pong:true, pid, ts}`（S4 探针）。`kernel.stopping` 为保留 method（W4-A/W4-B 可注册）。
- sidecar→Rust 方法白名单（frozen，FREEZE §3.2 表）：`vault.resolve`、`vault.describe`、`vault.set`、`vault.unset`、`vault.list`、`vault.record.get|list|put|delete`、`kernel.configChanged`、`host.call`（`fn` 白名单：`components.status|install|start|stop`、`voice.transcribe`、`tts.speak`、`notify`、`llama.status`、`sd.status`）。W3-A 只提供**客户端 API + 管线**；这些方法在 Rust 侧的处理器归 W4-A（`host_rpc.rs`），`kernel-credentials` 的调用归 W4-B。W4-A 接好之前，sidecar 发 `vault.*` 只会得到 Rust 的拒绝/超时（W3 `kernel-credentials` 桩不调用管道，见 §6）。
- 约束：`vault.resolve` 等返回值**只**出现在 sidecar 内存与发往厂商的请求头；不写日志/域/报告（管道代码从不打印 payload）。
- 实测（S4）：`kernel-tests/w3-smoke.test.mjs`「host pipe answers kernel.ping」——stdin 写 `mychat-req {"id":"1","method":"kernel.ping","params":{}}` → stdout 收 `mychat-res {"id":"1","ok":true,"result":{"pong":true,"pid":<同 pid>,…}}`；未注册 method 得 `host/forbidden`。Node 24 读 stdin NDJSON 与 DSH 内核无冲突（DSH 的 `--profile` 路径不读 stdin）。

## 4. 线协议（DSH 原生，内核侧；F7/F8/F9）

- 一元 RPC：`POST {origin}/api/<ns>/<method>`，`content-type: application/json`，体 `{"type":"client-request","rpcId":"<uuid>","method":"<ns>/<method>","payload":{"args":{<Host 形参名>:…}}}` → `200 {"type":"server-response","rpcId","result":{"ok":true,"value":…}|{"ok":false,"error":{code,message,details}}}`。**`args` 键 = DSH Host 方法形参名**（如 `session/list(_request)`→`_request`、`session/create(request)`→`request`、`agentPresets/read(agentPreset)`→`agentPreset`、`schedule/list(request)`→`request`、`permissionPresets/catalog()`→`{}`）。
- WS mux：`ws://127.0.0.1:<dshPort>/api/remote.mux`；文本帧 `open{streamId,endpoint,payload:{args}}`/`item`/`end`/`cancel` ↔ `item`/`error`/`end`；保留端点 `$events`（首帧 item `{type:'ready',clientId,host:{home}}`，其中 `host.home` 是 DSH 的 `os.homedir()`，**不是** `DSH_HOME`）；服务端每 2 s Ping；非 JSON 文本帧 → close **1008**；流只能走 mux（HTTP 调 stream 方法得 `gateway/signature-invalid`）。
- 认证（F9）：`GET /?token=<launchToken>`（`Host: 127.0.0.1:<dshPort>`）→ `303` + `Set-Cookie: dsh-auth-<b64url(sha256("127.0.0.1:<dshPort>"))>=v1.…; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict`。无/伪造 cookie → 401；带 `Origin: http://tauri.localhost` 等外源 → 403（围栏写死在 DSH；所以必须由 Rust 反代剥 Origin 注入 cookie，F10）。
- 实测见 `kernel-tests/w3-smoke.test.mjs` ③④ 与 `kernel-tests/w3-protocol-args.test.mjs`。

## 5. my-chat 命名空间的注册方式（S1 结论：SRC 模式可用，不走 typert 生成物）

DSH API gateway 对每个端点先查 `ctx.typert.local`（typert-loader 注册的**生成物**，`./typert` 导出），没有则退到 **SRC 模式**：扫描 `ctx.reflect.props` 中所有 Service，读实例上的 `typertRemote` 绑定（`serviceKey` + `namespace`），读类原型上的方法标记，从**方法签名源码**解析 wire 参数名。SRC 模式在正式构建中无开关门控，本机实测可用（W2-A 的 F7 备选 `/api/mc/...` **不需要**）。

因此 `@mychat/kernel-*` 命名空间插件（W3-A 的 27 个 ns 包，共 28 个 ns）统一写成：

```ts
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'

export class DiagnosticsKernel extends TypertRemoteService {
  static inject: string[] = []
  constructor(ctx) { super(ctx, 'diagnostics') }            // serviceKey 即命名空间；可 super(ctx, key, { namespace }) 分离
  ping() { return { pong: true, namespace: 'diagnostics', package: '@mychat/kernel-diagnostics', stub: true } }
  async *pingStream(count) { … }                            // mode:'stream'，走 mux
  static { markRemoteMethods(this.prototype, [
    { method: 'ping', invocation: { kind: 'direct' } },
    { method: 'pingStream', invocation: { kind: 'direct' }, mode: 'stream' },
  ]) }
}
export default DiagnosticsKernel
```

规则（W3-A 实测 + DSH 源码约束）：
1. **不用 TC39 装饰器**：esbuild 不转换标准装饰器；`src/remote-marker.ts` 直接写 DSH `@Remote` 装饰器等价的版本化标记描述符（原型上的字符串键 `@deepseek-ai/dsh-typert-protocol/remote-methods`，`{version:1, methods:[{method, invocation:{kind:'direct'}, exportName?, mode?:'stream'}]}`——与 `@deepseek-ai/dsh-typert-protocol/src/index.ts` 的 `mark()` 逐字段一致）。
2. **wire 参数名 = 方法形参名**：只能是唯一标识符，不能解构/默认值/剩余参数；`signal` 若出现必须是最后一个形参（= 取消信号，不是 wire 字段）。参数名与 DSH lookup 参数名冲突时（如 `session`）会被当作 lookup id——避开保留名（用 `request`/`_request`/`req` 等或由 owner 设计）。
3. 返回普通 JSON 值（void/undefined 以缺省 `value` 表示）；流方法返回 `Iterable/AsyncIterable` 且标记 `mode:'stream'`，只能在 mux 上 `open`。
4. **不要**把 my-chat 包加进 `typert-loader.config.packages`：该列表只接受带 `./typert` 生成物的包（缺失会 fail loudly）；SRC 模式无需登记。
5. 一个包拥有两个命名空间时（`kernel-media`：`media` + `runtimes`）在主 Service 构造里 `new RuntimesKernelService(ctx)`（同 ctx 上第二个 `TypertRemoteService`）。
6. 未注册参数/多传字段 → `gateway/arguments-invalid`；未知 ns/method → HTTP 404；调用抛错 → `result.ok=false` + `gateway/internal`（或 `RemoteError` 自带 code）。

S1 实测证据：`kernel-tests/w3-smoke.test.mjs`「all 28 my-chat namespaces route `POST /api/<ns>/ping`」28/28 ok；`diagnostics/pingStream` 经 mux 流出 3 个 item 后 `end`；`diagnostics/ping` 传多余字段得 `gateway/arguments-invalid`。

## 6. bundle 行集与 33 个 kernel 包（F5 / §5.2 / §6.1）

- `sidecar/plugins/dsh-kernel-bundle/cordis.patch.yml`：单一 `- insert:` 列表，由 `w2-a/kernel-bundle.gen.yml` 生成后按 FREEZE 强制修订：`credentials` 行 → `@mychat/kernel-credentials`（`config: {}`）；`storage-json.config.root = !!js dshHomePath('data')`；`agent-preset-registry.config.default = mychat-work`；`webserver`/`connection` 去 `webStartup` inject 并写死字面量；**删** `message-feedback` 行（其静态 import `dsh-command-feedback` 会拉入 `dsh-anonymous-user-id` 遥测身份包，触发禁包自检；my-chat 不用 `messageFeedback` ns）；7 个 preset（见 §6.1）；追加 32 个 `@mychat/kernel-*` 行 + `credentials` 行共 33 个 kernel 包各挂载一次（`kernel-credentials` 不重复挂）。
- presets（R6）：`mychat-work`(order 1, isDefault, persona=通用助手, 工具 = gen 的 preset-mychat 集 + `tool-agent-team`)、`chat`(2, 轻量纯聊：web_search/web_fetch + compaction)、`mychat-code`(3, 行集同 mychat-work，persona=编码代理)、`mychat-tavern`(4)/`mychat-sim`(5)/`mychat-companion`(6)（仅 persona、time-context、compaction-basic+command-compact、tool-ask-user、tool-registry-native allow:[]）、`minimal`(9, DSH 原样)。persona 前缀正文按 FREEZE §6.1（去掉文档里的「」引号）。
- 33 个 kernel 包 = 27 个 ns 包（28 ns：`kernel-media` 提供 `media`+`runtimes`）+ `kernel-rp`、`kernel-sim`、`kernel-overlay`、`kernel-migrate`、`kernel-llm-template`（函数插件占位）+ `kernel-credentials`。W3-A 全部为桩（`package.json` + `src/index.ts` + `src/remote-marker.ts`，esbuild → `lib/index.js`）；ns 桩各暴露 `ping`（`diagnostics` 另有 `pingStream`），函数桩 `apply` 为空。各包 `package.json` 的 `mychat.kernel` 记录 `namespaces`/`owner`/`stub`。owner 见 `docs/kernel-namespaces.md`。
- `kernel-credentials` 桩（W4-B 替换）：提供可用的 `CredentialProvider`——records（CredentialKey 空间）为内存 Map + 每 key 串行读改写（`host-authentication-token` 启动时要用它建 browser-session 签名密钥记录，否则启动失败）；references（CredentialRef 空间）`resolve→undefined`、`describe→{configured:false,writable:false}`、`set→抛错`。不写任何文件、不落 `.credentials.yaml`。W4-B 改为 §3 管道实现（`vault.*`）。

## 7. 构建与装配产物

| 命令 | 结果 |
|---|---|
| `node scripts/fetch-runtimes.mjs --node` | `.runtime-cache/node-24.22.3-win32-x64/node.exe`（sha256/size 钉在 `scripts/runtime-pins.json`；来源 = 本机 DSH 安装自带 Node；`--node-from <path>` 可覆盖；离线） |
| `node scripts/vendor-kernel.mjs --from-extract D:/AgentSandbox/dsh-extract-a`（或省略 = 从本机 DSH `resources/app.asar` 解包；`--from-asar <path>`） | `sidecar/vendor/**`、`sidecar/vendor-manifest.json`、`sidecar/THIRD_PARTY_NOTICES.txt` |
| `node sidecar/build.mjs`（`assemble-kernel.mjs` 会自动调用） | `sidecar/plugins/*/lib/*.js`（ESM；所有裸 import external） |
| `node scripts/assemble-kernel.mjs` | `src-tauri/resources/kernel/{node/node.exe, app/package.json, app/node_modules/**, THIRD_PARTY_NOTICES.txt}`（git-ignored；校验 vendor 完整性、bundle 哈希、node 钉值） |
| `node kernel-tests/run.mjs` | kernel-smoke（未装配时打印 SKIP exit 0；`--require-assembled` 则 exit 1）；等价直接形式 `node --test "kernel-tests/*.test.mjs"`（`node --test kernel-tests/` 在 Node 22 Windows 不可用） |

装配布局（`resources/kernel/`）：`node/node.exe`；`app/node_modules/@deepseek-ai/*`、`app/node_modules/<三方包>`（vendor，DSH 树）；`app/node_modules/@mychat/<35 个包>`（`dsh-kernel-bundle`、`dsh-host`、33 `kernel-*`）；`app/node_modules/@mychat/node_modules/<33 个包>`（my-chat 自有运行期依赖：fast-xml-parser、linkedom、@mozilla/readability、music-metadata、diff、anser 及其传递依赖——放在作用域目录下，与 vendor 同名包互不冲突，解析路径 `app/node_modules/@mychat/kernel-x/lib/index.js → @mychat/node_modules`）；`app/package.json`（标记：版本/节点钉值/bundle 哈希/包列表）；`THIRD_PARTY_NOTICES.txt`。

## 8. 已知缺口 / 未验证（W3-A 结束时）

- `@mychat/kernel-overlay` 预启动编译器与 `$DSH_HOME/cordis.patch.yml`（W5-A）；`kernel-credentials` 管道实现（W4-B）；`kernel-migrate` CLI（W4-B）。
- 真实 LLM 调用、`session/prompt`、审批/提问往返（无 key，按裁决不做真机联网）。
- Rust 侧（W3-B）的反代、WS 透传、host_rpc 处理器本文件未覆盖。
- `--from-asar` 解包路径只做了代码实现，未在本机 248 MB `app.asar` 上完整实跑（验收路径为 `--from-extract`）。
- `dsh-host-directory-picker-auto` 运行期按名加载 `dsh-host-directory-picker-native`（本地工作站）或 `-browse`：两者都不是静态依赖，vendor 闭包把它们列为 dynamic-load 根（否则启动出现 warning `directory-picker … failed to load …native`，非致命）。


## 9. Rust 侧（W3-B）：命令注册表 / 网关 / 宿主命令 / 自定义协议

> 本节由 W3-B（rust-gateway）追加；上文 1–8 为 W3-A 内容，未改动。

### 9.1 Tauri 命令注册表（共 66 条 = §8.1 保留 40 + §8.3 新增 26）

`generate_handler!` 位于 `src-tauri/src/lib.rs`（`pub fn run()`），`src-tauri/src/main.rs` 只调 `my_chat_lib::run()`。
无 `rename_all`、无别名；`§8.3` 表头写 27 但表列 26 个冻结名（3+4+4+3+1+3+1+7=26），按列名登记。

**保留 40（旧名不变）**：根 fs/app 7（`get_app_dir, restart_app, read_file, write_file, delete_item, list_dir, create_dir`，定义于 `lib.rs` 根）· `commands::card_io::{read_file_bytes, write_file_bytes}` · `commands::docs::{pick_file, extract_document_text, ocr_image}` · `commands::backup::{create_backup, list_backups, restore_backup, delete_backup, webdav_upload, webdav_list, webdav_download}` · `commands::llama::{llama_start, llama_stop, llama_status}` · `commands::sdcpp::{sd_start, sd_stop, sd_status}` · `commands::runtime::bundled_runtimes` · `commands::whisper::{whisper_status, whisper_download_model, whisper_transcribe, whisper_cancel}` · `commands::ops::{get_app_version, check_update, download_update, launch_installer, apply_incremental_update, bundle_breakdown, read_log_tail, components_status, install_component, ensure_ocr_data}`。

**新增 26**：

| 组 | 条 | 命令（模块） | 备注 |
|---|---:|---|---|
| kernel | 3 | `kernel_info, kernel_restart(reason?), kernel_log_tail(n?)`（`gateway`） | `kernel_info` 返回 `{state, baseUrl?, generation, kernelVersion, error?}`；事件 `kernel://status` 同构；另有 `kernel://auth-failed`（401 重换后仍 401）。`kernel_log_tail` 默认 200 行、上限 2000 |
| secrets | 4 | `secrets_set(refName, value), secrets_unset(refName), secrets_list_ids(), secrets_describe(refName)`（`secrets`） | **W4-A stub**（当前一律 `Err("…W4-A…")`）；无 `vault_resolve` 命令 |
| host fs 扩展 | 4 | `host_fs_stat(path), host_fs_rename(from,to), host_fs_read_bytes(path), host_fs_write_bytes(path,dataBase64)`（`host::fs`） | 仅 `v6\files\**` 与 `v6\reports\**`；字节接口 base64；单文件 ≤100MiB |
| host window | 3 | `host_window_open_secondary(label,hash,width?,height?,title?), host_window_set_always_on_top(label,alwaysOnTop), host_window_set_mini_mode(label,enabled)`（`host::window`） | label 前缀 `secondary-`/`game-`/`pip-`（对齐 capabilities）；默认 960×720；迷你 420×236 并记住原尺寸 |
| notify | 1 | `host_notify_send(title, body)`（`host::system`） | PowerShell NotifyIcon 气泡（`CREATE_NO_WINDOW`，后台自退） |
| clipboard | 3 | `host_clipboard_read_text(), host_clipboard_write_text(text), host_clipboard_read_image()`（`host::system`） | `read_image` 返回 PNG 的 base64 或 `null` |
| voice | 1 | `host_tts_speak(text, rate?, volume?, voice?)`（`host::system`） | Windows SAPI（`System.Speech`，PowerShell `-EncodedCommand`；文本经 env base64 传入，不拼脚本）；rate∈[-10,10]、volume∈[0,100] |
| migration | 7 | `v6_preflight, v6_dump_sled, v6_collect_files, v6_register_ls(entries), v6_run, v6_verify, v6_rollback`（`commands::migrate`） | **W4-A stub** |

`host_fs_stat` 返回 `{exists, isFile, isDir, size, modifiedMs}`。`host_file_*` 之外旧 `read_file/write_file/delete_item/list_dir/create_dir` 仍以旧根 `%APPDATA%\com.my-chat` 为守卫范围（`v6\` 在其内）。

### 9.2 `dsh-gateway`（`src-tauri/src/gateway/{mod,supervisor,proxy,ws}.rs`）

- **supervisor**：F1 命令 `<resource_dir>/resources/kernel/node/node.exe <resource_dir>/resources/kernel/app/node_modules/@deepseek-ai/dsh/lib/bin.js --profile mychat`（`resource_dir` = Tauri `app.path().resource_dir()`，Windows 上为 exe 所在目录；`bundle.resources` 的 `resources/kernel/**/*` 保留 `resources/` 前缀落盘，与旧 `runtime.rs` 的 `resources/llama/...` 同口径）；F2 环境（`DSH_HOME/DSH_AGENTS_HOME/DSH_TELEMETRY_DISABLED/NODE_ENV/NO_PROXY/no_proxy/MYCHAT_GENERATION/MYCHAT_DATA_ROOT/MYCHAT_LLAMA_PORT=8143`；删除 `NODE_OPTIONS/ELECTRON_RUN_AS_NODE/DEEPSEEK_API_KEY/DEEPSEEK_BASE_URL/DSH_TELEMETRY_OTLP_URL/*PROXY`；**不注入任何 provider 密钥**；cwd=`v6\workspace`；stdin=pipe）；profile 自愈（F4，`.mychat-profile.json`）；R19 overlay 编译器（`@mychat/kernel-overlay/lib/cli.js --home <DSH_HOME> --data-root <v6>`，10s 超时，CLI 缺失→跳过，失败→`kernel_info.error`+日志）；等 `mychat-ready `（30s）→ `GET /?token=` 取 `dsh-auth-*` cookie（不跟随 303，错误不带 URL/token）→ `POST /api/permissionPresets/catalog` **标准 RPC 信封**探活 → `ready`（generation++，发 `kernel://status`）；健康探测 15s×2 失败判挂；退避 0.5/1/2/4s、60s 内 >3 次→`failed`（`kernel_restart` 清零）；`kernel.configChanged`（`mychat-req` 或 `mychat-event` 两种形态都认）→ 计划内重启；关停 Job Object `KILL_ON_JOB_CLOSE` + 等 ≤2s + `taskkill /T /F` 兜底。
- **proxy**（`127.0.0.1:<gwPort>`，tokio 原生 TCP 手写 HTTP/1.1，**未新增 crate**）：仅 `/g/<gwNonce>/api/*`（nonce 常量时间比较，且前缀后须 `/` 或结尾），否则 404；重写 `host=127.0.0.1:<dshPort>`、删 `origin/cookie/referer/sec-fetch-*`、加内存 `cookie`、`connection: close`；请求体 ≤300MiB（413）；上游 401→单飞重换 cookie 重放一次→仍 401 上报 `kernel://auth-failed`；上游不可达→`503 {"error":"kernel_starting"}` + `Retry-After: 1`；超时→`504`；CORS echo 允许 Origin（`http://tauri.localhost`、`https://tauri.localhost`、`tauri://localhost`；dev 构建加 `http://localhost:1420`），无 `Allow-Credentials`；`OPTIONS` 预检 204 + `Access-Control-Allow-Methods: GET,POST,OPTIONS` + `Access-Control-Allow-Headers: content-type,accept` + `Max-Age: 600`；带非允许 Origin 的请求→403。请求/响应体整段缓冲（骨架实现），响应头剥离 hop-by-hop 并重算 `content-length`。
- **ws**：仅 `<base>/api/remote.mux` 的 `Upgrade: websocket`；校验 Origin（缺/非允许→403）；向上游发 `GET /api/remote.mux`（`Host=127.0.0.1:<dshPort>`、`Cookie`、原样转发 `Sec-WebSocket-Key/Version/Protocol/Extensions`、**不带 Origin**）；101 时把 `Sec-WebSocket-Accept/Protocol/Extensions` 转给客户端后双向字节透传；401 重换重放一次；非 101 原状态转回；无会话/连不上→503。
- **host_rpc**：NDJSON 前缀行协议与 §3 一致；`HostRpcRouter{ vault, config_changed, host_call }` 三个 trait 由 W4-A 注入；默认 `PendingVaultHandler`→`vault/unavailable`、`PendingHostCallHandler`→`host/unavailable`（非白名单 `host/forbidden`）、`kernel.configChanged`→网关计划内重启。`PendingRequests` 提供 Rust→sidecar 请求的 `id` 配对（W4-A 用 `kernel.stopping`）。
- 传输未知：token/cookie/dshPort 只在 Rust 内存；前端只拿 `kernel_info().baseUrl`。

### 9.3 自定义协议（`src-tauri/src/protocol.rs`）

- `mcmedia://files/<rel>`：`<rel>` 相对 `v6\files`，**只允许** `media/**` 与 `generated/**`（其余 403）；`mcmedia://library/<n>/<rel>` 或 `mcmedia://library?path=<percent-encoded 绝对路径>`：库根来自 `STORAGE_ROOT` 下 `mychat_music`/`mychat_video` 域的 `libraryRoots`（容错读单文件或 per-record 目录；拒 UNC）；规范化后前缀匹配、拒 `..`/盘符/反斜杠/联接逃逸。GET/HEAD；单段 `Range` → 206 + `Content-Range`，越界 → 416，多段/畸形忽略回 200；带 `Access-Control-Allow-Origin: *`、`Accept-Ranges: bytes`。wry/WebView2 变体 `http://mcmedia.localhost/<host>/<path>` 同样解析。
- `mcplugin://<id>/<path>`：只读服务 `v6\files\plugins\<id>\<path>`（id `[a-z0-9][a-z0-9._-]{0,63}`，host 规范化小写；拒绝路径穿越/联接逃逸）；GET/HEAD；按扩展名给 MIME；带 `Access-Control-Allow-Origin: *`（供 opaque-origin 沙箱 iframe 做 ESM `import()`）。

### 9.4 其它 W3-B 决定（详见 `reports/W3-B-rust-gateway.md`）

- `commands/backup.rs` 重写为 **v3**：备份对象 = `v6\` 树（排除 `secrets/logs/reports/updates/migration/backups` 与 `dsh-home/{cache,agents}`）；恢复 = 停内核 → 保护快照（`v6\backups\pre-restore\`，保留 3 份）→ 覆盖 v6（保留当前 secrets/logs/migration/backups）→ 重启内核；0.5.0 的 v1/v2（sled）备份明确拒绝恢复。
- `compat_store.rs`：过渡期 `v6\settings\ui-kv.json`（值 DPAPI 加密），仅承载保留命令的两处小配置（whisper 模型档位、WebDAV 连接回退值）；W4/W5 接 `mychat_settings` 后删除。
- 应用日志 `v6\logs\chat_errors.log`（`read_log_tail` 读它）；内核日志 `v6\logs\kernel.log`（5MB×3 轮转）。
