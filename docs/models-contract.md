# 模型契约（models-contract）— 0.6.0

- 状态：W5-A（models）实现契约；真相源 `design/00-FREEZE.md`（R18/R19/§3.1/§5.1 #3/§5.2 #11/FC-10/FR-MODEL-1/§13 S7）+ `design/03-product-ui-ecosystem.md` §7 + `design/02-data-migration.md` §4.3。
- 归属：`sidecar/plugins/kernel-overlay/`（`@mychat/kernel-overlay`）、`sidecar/plugins/kernel-providers/`（`@mychat/kernel-providers`，ns `providers`）、`sidecar/plugins/kernel-llm-template/`（`@mychat/kernel-llm-template`）。
- 测试：`sidecar/plugins/{kernel-overlay,kernel-providers,kernel-llm-template}/test/*.test.mjs`（plugin-unit 53 条）+ `kernel-tests/w5-models.test.mjs`（overlay CLI + S7 + providers + 模板桥；本地 loopback 桩，不联网）。

## 1. `mychat_models` 存储域（`<DSH_HOME>/data/mychat_models.json`，single）

唯一写者/打开者：`@mychat/kernel-providers`（`ctx.storageDomain.open(modelsDomainSpec)`，`src/models-spec.ts`）。`@mychat/kernel-llm-template` 通过 `providers` 服务的内部方法 `readLegacyAdapters()/readLegacyModels()` 只读快照，**不**自行打开该域（storage-domain 单开约束）。

| 表 | 来源 | 记录形态（键为表内 key） |
|---|---|---|
| `models` | 迁移（W4-B，`mc-<slug>-<sha1[:6]>`） | 旧 `ModelConfig` 迁移记录原样（`id, legacyName, displayName, provider, api_url, model, bridge, route, credentialRef, credentialState, params, paramMapping, legacyUnmappedParams, createdAt, updatedAt`） |
| `legacy_adapters` | 迁移（W4-B，`k(adapterId)`） | 旧 `ApiTemplate` 对照记录（`id, name, mode, api_url, needsReview, credentialRef, template{…, api_key_encrypted:'@@secret:REF'}, createdAt, updatedAt`） |
| `routes` | providers | 见 §1.1（0.6.0 新表） |
| `defaults` | providers | 键 `default`：`{ key:'default', defaultRoute, defaultModel, reasoningEffort?, maxTokens?, temperature?, topP?, stop?, updatedAt }`（`defaultRoute:null` = 无默认） |
| `auxiliary` | providers | 键 ∈ `session-title | translation | timeline-report | auto-review`：`{ slot, mode:'auto'|'primary'|'specific', routeId, model, reasoningEffort?, updatedAt }` |
| `runtime` | providers | 键 `llama`：`{ key:'llama', llamaPort, updatedAt }`（1..65535；缺省回退 env `MYCHAT_LLAMA_PORT` → 8143） |

global：`{ schemaVersion: 1 }`。表值 schema 故意宽松（`Record<string, unknown>`）：storage-domain 在打开时会校验每一条存量记录，一条坏记录不应让 providers 插件（以及注入它的模板桥）在开机时失败；语义校验全部在写路径（`src/validate.ts`）。若域打开失败（文件损坏/被占用），插件**不**抛错退出：数据方法返回 `providers/storage-unavailable`，overlay CLI 对坏 JSON 退出码 1（保留旧 overlay，R19）。

### 1.1 `routes[routeId]`

```jsonc
{
  "routeId": "stub-route",            // 键；^[a-z0-9][a-z0-9-]{0,47}$；保留：mychat-llm-template
  "presetId": "preset-deepseek",      // 16 家预设卡片 id 或 null
  "displayName": "Stub Route",
  "api": "openai-completions",        // openai-completions|openai-responses|anthropic-messages|google-generative-ai；内置目录路由可 null
  "baseURL": "http://127.0.0.1:9999/v1", // 绝对 http(s)；null=用 pi-ai 目录默认（仅 builtin）
  "models": [{ "id": "stub-model-a", "name"?: "…", "contextWindow"?: 128000, "maxTokens"?: 4096,
               "input"?: ["text","image"], "reasoningEfforts"?: false | {"high":"high",…}, "compat"?: {…} }],
  "compat": { "supportsDeveloperRole": false },   // 可选，原样进 pi-ai profile
  "reasoningEffort": "high",          // 可选：路由默认思考强度（→ profile.reasoning）
  "credentialRef": "MYCHAT_MODEL_STUB_ROUTE",     // null=本地路由；见 §2
  "builtin": false,                   // true=pi-ai 目录描述的协议/模型（api/baseURL/models 可空）
  "enabled": true,                    // false → overlay 不发射
  "source": "custom",                 // preset | custom | legacy-import
  "legacyModelIds": ["mc-…"],         // 仅 legacy-import：来源 models 记录 id
  "createdAt": "ISO", "updatedAt": "ISO"
  // 透传的 pi-ai profile 可选字段：defaultContextWindow, defaultMaxTokens, defaultInput, modelOverrides,
  // retryPolicy, streamIdleTimeoutMs, headers, thinkingBudgets, cacheRetention, transport, timeoutMs,
  // maxRequestImageBytes, maxRequestImages, requestImageBudgetCount, requestImageMaxBytes,
  // requestImageMaxDimension, requestImagePixelBudget, imageOffloadCountQuantum
}
```

校验要点（`normalizeRouteInput`）：
- 自定义路由（`builtin !== true`）必须同时给出 `api` + `baseURL` + 非空 `models`（pi-ai 对无目录路由的要求）；内置预设路由可省略；
- `models[].id` 非空且不重复；`contextWindow/maxTokens` 正整数；`input ⊆ {text,image}`；`reasoningEfforts` 为 `false` 或 `{level: wire|null}`（非 `off` 档 wire 必须非空字符串）；
- `presetId` 合法时以 03 §7.1 卡片为底稿（`routeFromPresetCard`：`routeId/api/baseURL/models/credentialRef/builtin/compat`），显式字段覆盖；
- `local-llama`/`ollama` 强制 `credentialRef: null`；`credentialRef` 省略时推导 §2 的 `MYCHAT_MODEL_<ROUTE>`。

### 1.2 旧 `models` 记录 → `routes`（FR-MODEL-1，`providers/routes.importLegacy`）

纯计划函数 `planLegacyImport(models, existingRoutes, now)`（`src/legacy-import.ts`；幂等：再次运行无变化则不重写）：

- `bridge:'legacy-only'` / 无 `route` 草案 → 跳过（`legacy-only` / `no-route`）；`credentialState:'locked'` → 跳过（`credential-locked`）；`route.api` 不在四协议 → `unsupported-protocol`；
- 旧 `provider` 命中预设卡（`preset-*`、别名如 `openai/deepseek/claude/anthropic/gemini/google/moonshot/…`）**且**草案 `baseURL` 等于该预设默认端点（`matchBaseUrls`，含迁移草稿与旧 `api_url` 两种写法）→ 并入预设规范路由（`deepseek/anthropic/google/openai/…`，`api` 取卡片协议或草案协议，`baseURL` 取 03 §7.1 新方案值）；否则 → `custom-<slug(legacyName)>`（`slug` 同 Rust `legacy_migration/util.rs:248`；与已有同 id 但端点/协议不同的路由冲突时追加 `-<sha1(id␟baseURL␟api)[:6]>`）；
- **保留迁移写入的 vault 引用名** `record.credentialRef`（`MYCHAT_MODEL_MC_…`）——引用名即 vault 键（R18），改路由 id 不改钥匙；已有路由保留自身 `credentialRef`；
- 同一路由的多条旧模型按 id 合并进 `models[]`；`ollama` 永不带 `credentialRef`。

### 1.3 旧模型兼容桥与首启路由导入（0.6.0 W8-fix，P1-2）

迁移器（`kernel-migrate` `session/build.ts`，`docs/migration-contract.md` 冻结）把迁移会话的
`model/selection` 钉成 `{provider:'mc-<slug>-<sha1[:6]>', model:'<旧模型名 legacyName>'}`——**不是** pi-ai
路由 id：`routes.importLegacy` 产出的是 `deepseek`/`custom-<slug>` 且 model 是厂商 `record.model`
（如 `deepseek-chat`）。因此只靠导入路由，迁移会话（尤其无模型选择器的 roleplay/simulate）仍会
`NO_ADAPTER … "mc-…"`。`@mychat/kernel-providers` 为此提供两条兼容行为：

1. **首启自动导入（FR-MODEL-1 同计划）**：`routes` 表**完全为空**且 `models` 表非空时，领域打开后
   自动执行一次与 `routes.importLegacy` 完全相同的 `planLegacyImport` 计划（写 `routes`，无默认时取
   首条导入路由/model 为默认）并发 `kernel.configChanged{reason:'providers'}`（Rust 重编译 overlay +
   计划内重启，下一代即生效；routes 非空后不再触发，幂等）。用户已有任意路由（如自建 `stub-route`）
   时不触发；手动 `routes.importLegacy` 仍保留且幂等。
2. **旧模型 LlmAdapter 桥（`LegacyModelAdapter`）**：对每个 `models` 记录 id（`mc-…`，排除模板 provider
   id、已有路由 id 与已注册 provider）通过 `ctx.llm.registerAdapter` 注册一个委托适配器（启动时固定，
   数据经 `providers` 服务读取，同 `kernel-llm-template`）。它宣告模型 id = `legacyName`（及不同的
   `displayName`/厂商 `model`），把请求经 `ctx.llm.stream` 转发到解析出的活路由：`resolveLegacyTarget`
   顺序为 ①当前默认模型（`defaults.default`，当它不是 `source:'legacy-import'` 路由时——用户新选的主
   模型优先）；②`legacyModelIds` 含该记录 id 的已导入路由（model 取 `record.model`）；③回落默认模型
   （即使默认是 legacy-import 路由，覆盖被 import 跳过的记录如 `credential-locked`）；④无 → 以
   `NO_MODEL` 失败（面板归为「未配置可用模型」并给去模型面板 CTA）。转发时把历史 assistant 消息的
   `source.provider/model` 改写为目标以保留 pi-ai replayState；会话日志里的 `model/selection` 不改写
   （`request/header` 仍记旧 id）。因此 `session/selectModel` 对迁移会话照常生效（选中的新模型写入新
   `model/selection`，下一轮即用新模型；选回旧模型选项也被目录接受并再次转发到默认/导入路由）。
3. **同会话重载（`providers/reload`，W8-fix2）与陈旧快照写保护**：真窗里 Rust 监管器在应用启动时就
   拉起内核（generation=1），早于首启迁移写入 `mychat_models.json`——域打开时的内存快照为空，上面两条
   启动期行为会空转，且该空快照的任何整份回写都会覆盖迁移来的 `models`/`legacy_adapters` 记录。因此：
   - 迁移 `complete` 时（首启向导 `OnboardingGate` 与 设置›数据与迁移 `DataPage` 的 `phase=complete`）
     前端经内核 RPC 调一次 `providers/reload`：插件 `close()` 当前域并从磁盘重开（fresh `loadAll`）→
     重跑上面 1/2（自动导入写 `routes`/默认 + 发 `kernel.configChanged{reason:'providers'}`；注册桥）→
     返回 `{reloaded, imported[], restartRequired, models, routes, defaults}`；前端随后等下一代内核 ready
     （Rust 重编译 overlay + 计划内重启 → gen2）。**不重启应用、同一会话即可用**。幂等：`routes` 非空
     或无 `models` 时只重开域（桥重注册为无操作），不导入、不发事件、不触发重启；`imported`/`restartRequired`
     如实返回。RPC 若因计划内重启抢先杀掉 gen1 而传输失败，前端等内核重新 ready 后幂等重试一次。
   - 所有 `providers` 域读写（`routes.*`/`legacy.list`/`defaults.*`/`auxiliary.*`/`runtime.*`/`credentials.describe`/
     `discoverModels`/`testConnection`）进入前比对 `<DSH_HOME>/data/mychat_models.json` 的磁盘指纹
     （`mtimeNs:size`，与域载入/上次写入时记录的一致）；不一致（`kernel-migrate` convert 已写盘）→ 先从
     磁盘重开域（只重开+重注册桥，不自动导入、不发事件，通知由本次写操作自己发）再执行，因而迁移 `models`
     记录不会被迁移前的空快照覆盖。注意：迁移转换进程运行期间不要同时编辑模型（两边各自整份发布不互斥）。


## 2. 凭据引用名（R18 / FR-CRED-2）

- pi-ai 路由：`MYCHAT_MODEL_<ROUTE_ID 大写，非 [A-Z0-9] 连续折叠为单个 _>`（`^MYCHAT_MODEL_[A-Z0-9_]+$`，≤64；超长截断并追加 `_<sha1[:6] 大写>`）。与 Rust `legacy_migration/util.rs` 的 `sanitize_upper` / `with_hash_suffix` / `model_ref` / `template_ref` 逐字符一致（单测有黄金值）。
- 模板适配器：`MYCHAT_TPL_<ADAPTER_ID …>`（空 → `MYCHAT_TPL_ADAPTER`）。
- 本地路由 `ollama`/`local-llama`：无 `apiKeyEnv`、无引用名。
- `routes[].credentialRef` 是**该路由实际使用的引用名**（显式合法值优先；否则推导）；overlay 的 `apiKeyEnv` 即写它。值只存在 Rust DPAPI vault；`providers` ns 只经 `ctx.credentials.{resolve,describe,set,unset}`（= `@mychat/kernel-credentials` → 管道 `vault.*`）。`describe` 仅 `{configured, masked?}`；`credentials.set` 的 value 原样转交，绝不出现在返回值/错误/日志；改 key **不**触发重启（每次 `resolve` 实时取，R5）。

## 3. 16 家预设卡片（03 §7.1 数据化，`src/presets.ts`；`providers/presets` 返回）

| 卡片 id | 名称 | category | routeId | 类型 | api（卡片） | baseURL（新方案） | credentialRef |
|---|---|---|---|---|---|---|---|
| `preset-openai` | OpenAI (GPT) | official | `openai` | builtin | null（目录 `openai-responses`） | `https://api.openai.com/v1` | `MYCHAT_MODEL_OPENAI` |
| `preset-claude` | Anthropic Claude | official | `anthropic` | builtin | `anthropic-messages` | `https://api.anthropic.com` | `MYCHAT_MODEL_ANTHROPIC` |
| `preset-gemini` | Google Gemini | official | `google` | builtin | `google-generative-ai` | `https://generativelanguage.googleapis.com/v1beta` | `MYCHAT_MODEL_GOOGLE` |
| `preset-deepseek` | DeepSeek | official | `deepseek` | builtin | null（目录） | `https://api.deepseek.com` | `MYCHAT_MODEL_DEEPSEEK` |
| `preset-tongyi` | 通义 Qwen | domestic | `qwen-dashscope` | custom | `openai-completions` | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `MYCHAT_MODEL_QWEN_DASHSCOPE` |
| `preset-wenxin` | 百度文心 | domestic | `qianfan` | custom | `openai-completions` | `https://qianfan.baidubce.com/v2` | `MYCHAT_MODEL_QIANFAN`（**未验证**） |
| `preset-zhipu` | 智谱 AI (GLM) | domestic | `zhipu` | custom | `openai-completions` | `https://open.bigmodel.cn/api/paas/v4` | `MYCHAT_MODEL_ZHIPU` |
| `preset-minimax` | MiniMax (海螺) | domestic | `minimax-openai` | custom | `openai-completions` | `https://api.minimax.chat/v1` | `MYCHAT_MODEL_MINIMAX_OPENAI` |
| `preset-moonshot` | Kimi (Moonshot) | domestic | `moonshotai-cn` | builtin | null（目录） | `https://api.moonshot.cn/v1` | `MYCHAT_MODEL_MOONSHOTAI_CN` |
| `preset-lingyi` | 零一万物 Yi | domestic | `lingyi` | custom | `openai-completions` | `https://api.lingyiwanwu.com/v1` | `MYCHAT_MODEL_LINGYI` |
| `preset-siliconflow` | 硅基流动 SiliconFlow | domestic | `siliconflow` | custom | `openai-completions` | `https://api.siliconflow.cn/v1` | `MYCHAT_MODEL_SILICONFLOW` |
| `preset-openrouter` | OpenRouter | aggregator | `openrouter` | builtin | null（目录） | `https://openrouter.ai/api/v1` | `MYCHAT_MODEL_OPENROUTER` |
| `preset-groq` | Groq | official | `groq` | builtin | null（目录） | `https://api.groq.com/openai/v1` | `MYCHAT_MODEL_GROQ` |
| `preset-mistral` | Mistral AI | official | `mistral` | builtin | null（目录） | `https://api.mistral.ai` | `MYCHAT_MODEL_MISTRAL` |
| `preset-cohere` | Cohere | official | `cohere` | custom | `openai-completions` | `https://api.cohere.ai/compatibility/v1`（**未验证**，推断） | `MYCHAT_MODEL_COHERE` |
| `preset-ollama` | Ollama (Local) | local | `ollama` | custom | `openai-completions` | `http://127.0.0.1:11434/v1` | null |

额外卡片（`presets().extra` / `presets().template`）：`local-runtime-llama`（`local-llama`，baseURL 由 overlay 按 `runtime.llama.llamaPort` 生成 `http://127.0.0.1:<port>/v1`）、`mychat-llm-template`（遗留模板桥，见 §7）。`presets()` 还返回 `credentialRefRule / templateRefRule / auxiliarySlots / protocols / presetCount=16`。`verified:false`：`preset-wenxin`、`preset-cohere`（RUN 裁决 b：不做真机联网验证）。

## 4. overlay 编译器（`@mychat/kernel-overlay`，R19/§3.1/FR-PLUG-2）

- 入口 `lib/cli.js`；Rust 每次 spawn sidecar 前调用：`node.exe <kernel>/app/node_modules/@mychat/kernel-overlay/lib/cli.js --home <DSH_HOME> --data-root <v6>`（超时 10s；失败不阻断已有 overlay）。`--data-root` 省略时取 `dirname(home)`；`--stdout` 只打印不写盘（诊断/测试）；其它参数/缺 `--home` 退出码 2。
- 输入（只读，不联网）：`<home>/data/mychat_models.json`（`routes/defaults/auxiliary/runtime`）、`<home>/data/mychat_mcp.json`（`servers`）、`<home>/plugins-overlay/*.yml`、env `MYCHAT_LLAMA_PORT`。文件缺失 = 空表；任一 JSON 非法 → **退出码 1 且不触碰已有 `cordis.patch.yml`**；单元头不符 → 视为空并告警。
- 输出：`<home>/cordis.patch.yml`，原子写（同目录随机 `.tmp` 0600 + rename），UTF-8，首行固定 `# GENERATED by @mychat/kernel-overlay — do not edit`，正文为顶层 YAML 数组（与 `dsh-kernel-bundle/cordis.patch.yml` 同方言；`yaml@2.9.1` 序列化，DSH `parseEntryYaml` 解析）。stdout 打印一行 `{ok, summary}`（仅 id/计数，无任何配置值/密钥）；告警走 stderr。
- 行覆盖（顺序固定）：

| 行 id | config | 规则 |
|---|---|---|
| `llm-pi-ai` | `LLM_PI_AI_BASELINE_CONFIG`（`{providers:{}}`）合并 `{providers:{<routeId>: profile}}` | 每个 `enabled!==false` 的 `routes` 记录（跳过 `mychat-llm-template`）→ `{displayName?, api?, baseURL?, models?, compat?, reasoning(←reasoningEffort), apiKeyEnv?, …透传字段}`；`local-llama.baseURL` 恒为 `http://127.0.0.1:<llamaPort>/v1`；本地路由无 `apiKeyEnv` |
| `agent-default-model` | `{provider, model, reasoningEffort?}` | 仅当 `defaults.default.{defaultRoute,defaultModel}` 命中已发射 provider；`reasoningEffort` 仅当该模型 `models[].reasoningEfforts` 显式声明该档（否则 pi-ai 以 `UNSUPPORTED_REASONING_EFFORT` 让每一轮失败） |
| `auxiliary-model` | `{model:'automatic', candidates:[{provider,model}]}` | 仅当存在默认选择且某个槽为 `auto` |
| `auxiliary-model-<slot>` | `{model:'auxiliary'|'primary'|{provider,model}, reasoningEffort?}` | `auto`+有默认 → `'auxiliary'`（骑 `auxiliary-model` 的 automatic）；`auto`+无默认 → `'primary'`；`specific` 的 route 不在已发射 provider → 不发射；`primary` → `'primary'` |
| `mcp-manager` | `{servers:{<serverName>:{transport:'stdio', command, args, env, enabled:true, expandTemplates:true}}}` | `mychat_mcp.servers` 中 `enabled!==false`；`serverName` 取 `serverName ‖ name ‖ id` 且须匹配 `[A-Za-z0-9_-]{1,32}`（否则跳过+告警）；env 值 `@@secret:REF` → `${credential:REF}`（dsh-mcp-client 运行期展开），已是 `${credential:REF}` 原样，其它非空值按字面量；空值丢弃；`transport:'streamable-http'` 记录（若有 `url`）输出 `{transport,url,headers,enabled}` |
| `- insert: [rows]` | — | 每个 `plugins-overlay/<id>.yml`（按 id 排序）→ 一个 insert 项；片段为 YAML 列表（行或 `{insert:[…]}`）；**只允许** `id/name/config/disabled/inject` 字段，`name`（绝对路径或 `file://` URL）必须落在 `<data-root>/files/plugins/<id>/host` 内（该路径或其下），发射时 `name` 归一为绝对正斜杠路径（DSH 会把 inserted 的绝对 `name` 锚定为 file URL）；非法行/片段告警跳过，不使编译失败 |

- 冻结说明（**冻结冲突/勘误请求**）：00-FREEZE §3.1 只列了 `llm-pi-ai` 与 `mcp-manager` 两类行覆盖。本实现另发射 `agent-default-model` 与 `auxiliary-model*` 覆盖：前者是 RUN W3 裁决 ③（bundle 默认 `provider: deepseek-official` 在 my-chat 内核里没有适配器，必须由 W5-A 覆盖），后者是 FC-10「默认/辅助模型存 mychat_models.defaults|auxiliary」落地所必需。均为纯数据行覆盖、不改任何行语义；建议 FREEZE §3.1 勘误为「四类行覆盖 + plugin insert」。已知副作用：DSH 原生 `session/selectModel` 会经 `dsh-config-editor` 在后台改 home overlay 里的 `agent-default-model` 行（该行由 patch 持有）——下一次 `kernel-overlay` 重编译会按 `mychat_models.defaults` 覆盖回来；持久默认请走 `providers/defaults.set`。若主代理否决该扩展：`compileOverlay` 去掉对应 `rows.push` 即可，其余不变。

## 5. `providers` Remote 命名空间（`@mychat/kernel-providers`，`lib/index.js`）

`POST /api/providers/<method>`，`payload.args` 键 = 下列形参名（SRC 模式逐名契约；`kernel-tests/w5-models.test.mjs` 实调）。返回均为 JSON 值；失败为 `{ok:false,error:{code:"providers/*"|"gateway/*",message}}`。错误码：`providers/invalid-route|invalid-default|invalid-auxiliary|invalid-runtime|invalid-argument|route-not-found|not-found|no-credential-ref|storage-unavailable|llm-unavailable|discover-failed|discover-unsupported|credential-failed|template-bridge-inactive|internal`。

| 方法 | wire 参数名 | 返回 | 说明 |
|---|---|---|---|
| `ping` | — | `{pong:true,namespace:'providers',package,stub:false}` | 存活探针（W3 契约保持） |
| `presets` | — | `{presets[16], extra[local-llama], template, credentialRefRule, templateRefRule, auxiliarySlots, protocols, presetCount}` | 03 §7.1 卡片数据 |
| `routes.list` | — | `{routes[], templateProviderId}` | 全部路由记录（按 routeId 排序） |
| `routes.get` | `routeId` | `{route}` | 不存在 → `providers/route-not-found` |
| `routes.put` | `request` | `{route, restartRequired:true}` | 建/改路由（§1.1 校验；`presetId` 可作底稿）；无默认时首条可用路由自动成为默认；停用当前默认路由则清空默认；之后发 `kernel.configChanged{reason:'providers'}` |
| `routes.delete` | `request:{routeId}` | `{deleted, routeId, restartRequired}` | 幂等；默认指向它 → 清空；`auxiliary` specific 指向它 → 该槽改 `primary`；有变更才通知重启 |
| `routes.importLegacy` | `request:{dryRun?}` | `{dryRun, applied, restartRequired, summary{total,imported,routes,skipped}, createdRouteIds, updatedRouteIds, skipped[], routes[]}` | FR-MODEL-1（§1.2）；无默认时取首条导入路由/model；不改 `models`/`legacy_adapters` |
| `legacy.list` | — | `{adapters[], models[], templateProviderId}` | 迁移来的旧适配器/旧模型概览（无密钥值；模板中的 `@@secret:` 标记不出现在返回的摘要字段里） |
| `defaults.get` | — | `{defaults}` | |
| `defaults.set` | `request:{defaultRoute,defaultModel,reasoningEffort?,maxTokens?,temperature?,topP?,stop?}` | `{defaults, restartRequired:true}` | `defaultRoute:null` 清空；路由须存在且启用；非模板路由的 model 须在 `models[]` 内（或 builtin 空 models 目录路由）；通知重启 |
| `auxiliary.get` | — | `{slots:{<4 槽>}, slotNames}` | 未设置槽返回 `{slot,mode:'auto',routeId:null,model:null}` |
| `auxiliary.set` | `request:{slot,mode,routeId?,model?,reasoningEffort?}` | `{slot, record, restartRequired:true}` | `mode ∈ auto|primary|specific`；specific 须 routeId+model |
| `auxiliary.clear` | `request:{slot}` | `{slot, cleared, restartRequired}` | 删除槽记录（回到 DSH 默认/overlay 不发射） |
| `runtime.get` | — | `{llamaPort, stored}` | 生效端口（表 → env → 8143）与表内值 |
| `runtime.set` | `request:{llamaPort?}` | `{runtime, llamaPort, restartRequired:true}` | 1..65535；省略端口保留现值 |
| `credentials.describe` | `request:{routeId?,adapterId?}` | `{ref, kind:'model'|'template', configured, writable, masked?}` | 经 `ctx.credentials.describe`；永不回值 |
| `credentials.set` | `request:{routeId?,adapterId?,value}` | `{ref, kind, configured:true}` | value 非空字符串；直达 vault 管道；**不**通知重启 |
| `credentials.unset` | `request:{routeId?,adapterId?}` | `{ref, kind, configured:false}` | 不通知重启 |
| `discoverModels` | `request:{routeId?|provider?, baseURL?, api?, apiKey?}` | `{models:[{id,name?,contextWindow?,maxTokens?,inputModalities?}]}` | 代理 `ctx.llm.discoverModels('llm-pi-ai', {provider?,baseURL?,api?,apiKey?})`；传 `routeId` 时按存储路由补全 provider/baseURL/api（`local-llama` 用计算的 baseURL）；模板路由 → `providers/discover-unsupported`；上游失败 → `providers/discover-failed`（details.upstreamCode） |
| `testConnection` | `request:{routeId?|provider?, baseURL?, api?, apiKey?}` | `{ok, kind:'pi-ai'|'template', provider?, models?, latencyMs, error?:{code,message}}` | **仅用户触发**（无任何内置联网/自动探测）；pi-ai=discoverModels 探活；模板=`listProviders/listModels` 是否存在桥；上游失败也返回 `ok:false`（不抛） |
| `reload` | — | `{reloaded:true, imported[], restartRequired, models, routes, defaults}` | W8-fix2（§1.3-3）：关闭并从磁盘重开 `mychat_models` 域 → 重跑 legacy bootstrap（自动导入 + 桥注册）。`imported` 非空时已发 `kernel.configChanged{reason:'providers'}` 且 `restartRequired:true`；`routes` 非空/无旧模型时幂等无副作用。失败 → `providers/storage-unavailable` |

内部方法（非 Remote，`@mychat/kernel-llm-template` 用）：`ready(): Promise<void>`、`readLegacyAdapters(): [{key, adapterId, record, credentialRef}]`、`readLegacyModels(): records[]`。`native` 目录/发现语义：`llm/listConfigurableProviders` 中自定义路由 `declared:true, settingsNs:'llm-pi-ai', settingsPath:['providers',routeId]`。

## 6. 事件与重启

- `routes.put/delete`、`routes.importLegacy`（applied）、`defaults.set`、`auxiliary.set/clear`（有变化）、`runtime.set`、`reload`（`imported` 非空，W8-fix2）→ `mychatHost.notify('kernel.configChanged', {reason:'providers'})` → stdout 行 `mychat-event {"name":"kernel.configChanged","payload":{"reason":"providers"}}` → Rust 重编译 overlay（§4）+ 计划内重启 sidecar（`generation++`）。
- `credentials.set/unset`：**不**重启（R5）。
- `providers` 不自行编辑 `$DSH_HOME/cordis.patch.yml`（R19 单写者 = overlay CLI）。

## 7. `mychat-llm-template`（旧 ApiTemplate → LlmAdapter 桥，03 §7.1 末行 / RUN Q3）

- 插件 `@mychat/kernel-llm-template`（bundle 行 `kernel-llm-template`，`inject=['llm','providers','credentials']`）。`apply` 等 `providers.ready()` 后读取 `legacy_adapters` 快照；**非空**时 `ctx.llm.registerAdapter(['mychat-llm-template'], new TemplateAdapter(...))`；为空则不注册任何 provider。适配器集合在启动时固定（变更走 `configChanged` 重启路径）。
- Provider route id：`mychat-llm-template`（FC-10）。Model id：`tpl/<encodeURIComponent(adapterId)>/<model>`（`model` 可含 `/`，如 `tpl/adp-simple-1/deepseek-ai/DeepSeek-V3`）；`listModels('mychat-llm-template')` 取 `models[].provider ∈ {adapterId, template.id}` 的迁移旧模型；`resolveModel` 返回 `{provider,id,name}`。
- 请求构造（与 0.5.0 Rust `commands/chat/template.rs` 对齐，`src/template.ts`）：
  - `{{model}}/{{api_key}}/{{system_prompt}}` → JSON 字符串；`{{messages}}` → `[{role,content}]` JSON；`{{temperature}}`（默认 0.7）/`{{max_tokens}}`（默认 0）→ 裸数字；`{{knowledge_context}}` → `""`（知识注入已迁至 kernel-knowledge）。
  - **兼容扩展**：占位符被 JSON 引号包裹时（0.5.0 默认模板形态 `"model": "{{model}}"`）整体替换为对应 JSON 值，裸写 `{{messages}}`/`{{model}}` 时与 Rust `render_template_body` 逐字符相同。旧 Rust 实现对带引号形态会产出 `""value""`（非法 JSON）；本实现两者都能渲染出合法 JSON（旧模板无损 + 修复默认表单模板）。
  - 请求头逐值 `replaceAll('{{api_key}}', key)`；`{{api_key}}` = `ctx.credentials.resolve(record.credentialRef ‖ MYCHAT_TPL_<ADAPTER>)` 实时值（多 key 逗号轮转、去 CR/LF）；缺 key 仍以空串发送（旧行为）。
  - 每次请求附 `attributionHeaders()`（`user-agent`；模板显式同名头优先）。`request_method:'GET'` → 渲染体解析为 JSON 作 query。`request_method` 其它一律 POST。
  - `request_body_template`、`request_headers`、`sse_*`、`response_content_path`、`mode` 均取 `record.template` 原字段；`api_key_encrypted` 的 `@@secret:REF` 标记从不使用。
- 响应解析：`sse_enabled:true` → 逐行 `stripDataPrefix`（`data: ` 与 `data:` 等价；自定义前缀原样）→ 去空/注释 → 先 JSON 解析（顶层 `error` 非空 → `LlmError('流内错误: …','INVALID_RESPONSE')`；按 `sse_content_path` 取字符串 delta；JSON 优先于 done 标记）→ 非 JSON 且等于 `sse_done_marker` → done；其余忽略。`sse_enabled:false` → 整体 JSON 按 `response_content_path` 取文本。
- 输出 chunks（DSH StreamChunk）：SSE：懒发 `block-start{index:0,blockType:'text'}` → `text-delta`… → `block-end{index:0,block:{type:'text',text}}` → `usage{0,0,0}` → `finish{kind:'stop'}`；无内容 → `usage` + `finish{kind:'error', failure:{code:'EMPTY_RESPONSE'}}`；非 SSE：`block-start`+`text-delta`+`block-end`+`usage`+`finish`。HTTP 失败 → `LlmError` 码按状态：401/403→`AUTH`、429→`RATE_LIMIT`、408→`TIMEOUT`、5xx→`SERVER`、其它 4xx→`INVALID_REQUEST`；网络→`TRANSPORT`；取消→`ABORTED`；非 JSON 正文→`MALFORMED_RESPONSE`。错误信息截断 2048 字符且不含 key。
- 消息映射（`mapMessagesForTemplate`）：`options.system` + 连续前导 `system` 消息 → `{{system_prompt}}`（`\n\n` 连接）；`user/assistant` 取 text 块拼接；`developer` 并入 system；中途 `system` → `<system-reminder>` 用户消息；`tool` → 用户文本（尽力而为；模板无 tool-call 通道，`options.tools` 忽略）。
- 不支持：tool-call、图像输入（非 text 块忽略）、流内 usage 统计（固定 0）。

## 8. 隐私/安全约束落实

- 不写 `$DSH_HOME/.credentials.yaml`；不挂 `dsh-credentials-local`；不向 env 注入 provider key。
- overlay 文件只含引用名/模板（`apiKeyEnv: MYCHAT_MODEL_*`、`${credential:REF}`）；不写任何值；`@@secret:` 标记不会出现在 overlay（单测/内核测试断言）。
- `providers` 返回体、stdout summary、日志、错误信息均不含密钥值；仅测试桩侧内存有假 canary；`kernel-tests/w5-models.test.mjs` 断言 canary 不出现在 sidecar stdout/stderr。
- 不读 `~/.dsh`、不读真机 `%APPDATA%`；所有测试用 `os.tmpdir()` 沙箱 `DSH_HOME`；内核测试用本地 loopback 桩，不联网。

## 9. 未验证 / 已知限制

- 真实厂商连通性、`cohere`/`qianfan` 兼容性（RUN 裁决 b：未做，不联网）；`preset-*` 真实 key 调用未测。
- 内置 pi-ai 目录路由（`openai/anthropic/google/deepseek/moonshotai-cn/groq/mistral/openrouter`）经 overlay 实际流式调用仅在本地桩（自定义 `openai-completions` 路由）验证；目录协议的线上调用未测。
- `plugins-overlay/*.yml` 的 host 插件行（FR-PLUG-2）只验证了 overlay 生成与路径约束；DSH 实际以 file URL 加载 `v6\files\plugins\<id>\host` 由 W6-C（kernel-plugins）端到端验证。
- `session/selectModel` 经 `dsh-config-editor` 改 home overlay 的副作用（§4 冻结说明）未在真窗口验证；建议面板改默认走 `providers/defaults.set`。
- `mychat_models` 由 W4-B `kernel-migrate` 的 `mychat_models` spec 仅声明 `models/legacy_adapters` 两表：若在已有 `routes/defaults/auxiliary/runtime` 之后再次以 `storage-domain` 打开并写 `mychat_models`（如迁移 `--force` 重跑），序列化会丢掉这 4 张新表。**共享请求**：W4-B 在 `sidecar/plugins/kernel-migrate/src/domains/specs.ts` 的 `modelsSpec.tables` 追加 4 个宽松表（`routes/defaults/auxiliary/runtime`）。（本包打开用 6 表 spec，写入时保留已有 `models/legacy_adapters` 记录，已在 kernel-tests 断言。）
- 16 家预设的 `models[]` 示例值是 03 §7.1 的示例，不是 pi-ai 目录快照；内置路由不写 `models[]` 时使用目录。
- 旧模型兼容桥（§1.3）转发走嵌套 `ctx.llm.stream`：`llm/stream` waterfall 监听者（`dsh-session-checkpoint-policy`、`dsh-session-title`）会各看到一次内层调用（内层 provider 已是目标路由，title 的 `onMainRequest` 因 header provider ≠ 目标 provider 不重复生成标题；checkpoint 对同一 session 幂等）。旧模型会话的 `request/header` 仍记录旧 provider id；chat 模型选择器的旧选项（`mc-…::<旧名>`）由桥声明故可选。首启自动导入在真窗口的「首轮 Ready → 计划内重启 → 第二代 Ready」闪烁的实际时机（W8-fix2 真窗复核）：Rust 监管器在应用启动时就启动内核（gen1，早于迁移写盘），迁移 `complete` 后前端**同一会话内**调 `providers/reload`（§1.3-3）→ 自动导入 + `config:providers` 计划内重启 → gen2 即生效；之后每次启动时若 `routes` 为空且 `models` 非空（如迁移后未完成重载就退出），同样在 gen1 自动导入并重启到 gen2；`routes` 非空后不再触发。

## 10. 文档追加请求（本次不改他人文件）

- `docs/kernel-namespaces.md` §5 `### providers（owner W5-A）— 待追加` 由 W3-A/主代理落盘为 §5 方法表（`ping / presets / reload / routes.list|get|put|delete|importLegacy / legacy.list / defaults.get|set / auxiliary.get|set|clear / runtime.get|set / credentials.describe|set|unset / discoverModels / testConnection`，wire 参数名见上表）；`kernel-tests/w3-protocol-args.test.mjs` 的 `PROTOCOL_CALLS` 由 owner 补新方法行（本包测试已覆盖真实调用）。
