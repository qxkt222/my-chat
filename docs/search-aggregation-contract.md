# 搜索聚合契约（阶段 3 冻结）

> 日期：2026-12-18
> 对应计划书：`docs/PLAN-big-update-2026-12-18.md` §2.6 / §5-4（搜索：聚合结果 AI 摘要、搜索历史）
> 前置契约：`docs/plugin-runtime-contract.md`（搜索面板是一个内置面板插件；`docs/plugin-runtime-contract.md` §6 已加入 `search` 行）
> 服务商协议规格来源：`D:/AgentSandbox/my-chat-big-update/research-R3-B.txt`（从 Cherry Studio `packages/web-search` + 官方文档核对；实现以此为准，本文只冻结我方接口/命名/行为）
> 状态：**已冻结**（命令名、参数键、设置键、localStorage 键、模块路径、面板 manifest 以此为准；实现中必须改的先改本文再改代码）

---

## 0. 范围

新增内置面板插件 `search`（娱乐类，侧栏「创作」组），提供：
1. **内嵌聚合结果页**（默认）：调用所选服务商 API/HTML 抓取 → 统一结果列表 `{ title, url, snippet }`，每行带「在 <host> 打开」外跳；抓取失败 → 退回**跳转式**视图（不自动弹浏览器）。
2. **跳转式**：预置通用 5 + 站内 6 引擎 + 自定义 URL 模板（含 `{query}`），用系统浏览器打开。
3. **17 家内嵌服务商** + 自定义入口（自定义入口归跳转式自定义引擎）：
   `zhipu` `yuanbao` `stepfun` `deepseek` `bocha` `tavily` `exa` `jina` `firecrawl` `parallel` `querit` `searchapi` `serply` `serpkite` `desearch` `searxng` `duckduckgo`
   - 仅 `duckduckgo` 免费无 key（HTML 端点）；`searxng` 自填实例地址（可选 Basic 认证 + engines）；其余 15 家需 API key（firecrawl key 可选）。
4. **搜索历史**（localStorage）。
5. **AI 摘要**（可开关，默认关；聚合结果用当前对话模型总结，复用 `runSummarize`）。

不在本阶段：搜索正文二阶段抓取（Cherry 的 fetchContent）、图片搜索、聚合多引擎同时搜（一次只查当前选中的一家）、服务端持久化历史。

---

## 1. Rust：`web_search` 命令

- 模块：`src-tauri/src/commands/search.rs`（`commands/mod.rs` 导出；`main.rs` `generate_handler!` 注册；模块内 `#[cfg(test)]`）。
- 无新增 Cargo 依赖（用现有 `reqwest` / `serde_json` / `encoding_rs`）。

### 1.1 签名

```rust
#[tauri::command]
pub async fn web_search(
    query: String,
    provider: String,
    api_key: Option<String>,
    max_results: Option<u32>,
    api_host: Option<String>,
    engines: Option<String>,
    basic_auth_username: Option<String>,
    basic_auth_password: Option<String>,
) -> Result<String, String>
```
前端 invoke 键（camelCase，Tauri 自动映射）：`{ query, provider, apiKey, maxResults, apiHost, engines, basicAuthUsername, basicAuthPassword }`（可选值未填传 `undefined`/省略）。

- 返回：`Result<String, String>`，成功时是 JSON 字符串：
  ```json
  { "provider": "duckduckgo", "query": "rust", "results": [
    { "title": "Rust", "url": "https://www.rust-lang.org/", "snippet": "..." }
  ] }
  ```
- `max_results`：缺省 10，clamp 1..=50；本地截断到 `max_results`。
- 统一结果：`url` 必须 http/https（否则丢弃该条）；`title` 缺失给 `""`；`snippet` 缺失给 `""`，超过 800 字符截断为「前 800 字符 + `…`」（共 801 字符，按 char 计）；空白处理：行内连续空白（空格/制表）collapse 为单空格、trim 每行、连续 3+ 换行收敛为 `\n\n`、保留段落分隔 `\n\n`（parallel 的 excerpts 段落在 `finalize` 后仍为 `\n\n` 分隔）。
- 错误：`Err(中文可读信息)`，**不得包含 api_key**；不把 key 写入日志。

### 1.2 HTTP 客户端

- 专用 client（`reqwest::Client::builder()`）：`connect_timeout(10s)`、`timeout(25s)`、`user_agent(...)`；重定向用自定义 policy：**只跟随同源重定向**（scheme+host+port 相同），最多 4 跳，跨 origin 立即停止（3xx 走非 2xx 错误路径；防止自定义鉴权头 `x-api-key`/`X-Api-Key` 被带到新 host）。
- 响应体上限 10MB（Content-Length 预检 + 流式累计，超限即 Err）；query trim 后 ≤1000 字符。
  - 通用 UA：`my-chat-search/1.0`；**duckduckgo 必须用桌面 Chrome UA**：`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`。
- 不做二阶段正文抓取。
- 代理：沿用 reqwest 默认（系统/环境代理），不加自定义代理参数。

### 1.3 每家规格（实现以此表 + research-R3-B.txt §1/§2/§3/§4 为准）

| provider | method + URL | auth | 请求字段 | 响应结果路径 → title / url / snippet |
|---|---|---|---|---|
| zhipu | POST `https://open.bigmodel.cn/api/paas/v4/web_search` | `Authorization: Bearer` | body `{"search_query":q,"search_engine":"search_std","search_intent":false,"count":max_results}` | `search_result[]` → `title` / `link` / `content` |
| yuanbao | POST `https://api.wsa.cloud.tencent.com/SearchPro` | `Bearer` | body `{"Query":q,"Cnt":ceil10(max_results)}`（10/20/30/40/50） | 先判 `Response.Error`（`Code`/`Message` → Err）；`Response.Pages[]` 每项是 **JSON 字符串**再 parse → `title` / `url` / `content\|\|passage` |
| stepfun | POST `https://api.stepfun.com/v1/search` | `Bearer` | body `{"query":q,"n":min(max_results,20)}` | `results[]` → `title` / `url` / `content\|\|snippet` |
| deepseek | POST `https://api.deepseek.com/v1/tools/search` | `Bearer` + `Accept: application/json` | body `{"query":q,"count":max_results}` | `results[]` → `title` / `url` / `content\|\|summary\|\|snippet` |
| bocha | POST `https://api.bochaai.com/v1/web-search` | `Bearer` | body `{"query":q,"count":max_results,"summary":true}` | `code != 200` → Err(`msg`)；`data.webPages.value[]` → `name` / `url` / `summary\|\|snippet` |
| tavily | POST `https://api.tavily.com/search` | `Bearer` | body `{"query":q,"max_results":max_results}` | `results[]` → `title` / `url` / `content` |
| exa | POST `https://api.exa.ai/search` | `x-api-key` | body `{"query":q,"numResults":max_results,"contents":{"text":true}}` | `results[]` → `title` / `url` / `text` |
| jina | GET `https://s.jina.ai/{urlencoded(query)}` | `Bearer`（必填） + `Accept: application/json` | 无 body | `data[]` 或 `results[]` → `title` / `url` / `content\|\|description` |
| firecrawl | POST `https://api.firecrawl.dev/v2/search` | `Bearer`（可选） | body `{"query":q,"limit":max_results,"scrapeOptions":{"formats":["markdown"]}}` | `success===false` → Err(`error`)；`data.web[]` → `title` / `url` / `markdown\|\|description` |
| parallel | POST `https://api.parallel.ai/v1/search` | `x-api-key` | body `{"objective":q,"search_queries":[q],"advanced_settings":{"max_results":max_results}}` | `results[]` → `title` / `url` / `excerpts.join("\n\n")`（字符串数组去空白；段落分隔在 `finalize` 中保留，见 §1.1） |
| querit | POST `https://api.querit.ai/v1/search` | `Bearer` | body `{"query":q,"count":max_results}` | `error_code`（number 或数字串）!=200 → Err(`error_msg`/`msg`/`error`)；`results.result[]` → `title\|\|site_name\|\|snippet\|\|url` / `url` / `snippet`；无 url 丢弃 |
| searchapi | GET `https://www.searchapi.io/api/v1/search?engine=google&q=<q>` | `Bearer` | query `engine=google&q` | `organic_results[]` → `title` / `link` / `snippet` |
| serply | GET `https://api.serply.io/v1/search/?q=<q>&num=<n>`（注意尾斜杠） | `X-Api-Key` + `Accept: application/json` | query `q`,`num` | `results[]` → `title` / `link` / `description` |
| serpkite | GET `https://api.serpkite.com/v1/search?q=<q>&num=<n>` | `Bearer` + `Accept: application/json` | query `q`,`num` | `results[]`（可 null）→ `title` / `link` / `snippet` |
| desearch | GET `https://api.desearch.ai/web?query=<q>` | `Authorization: <raw key>`（**无 Bearer 前缀**） + `Accept: application/json` | query `query` | `data[]` → `title` / `link` / `snippet`（null→""） |
| searxng | GET `<api_host>/search?q=<q>&language=auto&format=json[&engines=<engines>]` | 可选 `Basic base64(user:pass)`（username 非空才带） | query `q`,`language=auto`,`format=json`,可选 `engines` | 响应 JSON `results[]` → `title` / `url` / `content\|\|snippet`；过滤非 http(s) url |
| duckduckgo | GET `https://html.duckduckgo.com/html/?q=<q>` | 无 key；Chrome UA + `Accept: text/html` | query `q` | HTML：`div.result` 块内 `a.result__a`（title/href）与 `.result__snippet`；见 §1.4 |

- 非 2xx：尝试解析错误体 `message` / `error_msg` / `msg` / `error.message` / `error`，拼成 `HTTP <status>: <msg>`；解析不出用状态码。
- 响应解析用 `serde_json::Value` 宽松取值（字段可空/不同类型）。
- `api_host` 覆盖（可选）：给了就用它替代默认 host（searxng 必填，缺 → Err("请先在设置中填写 SearXNG 实例地址")；其余可留空）。
- 请求构造与响应解析拆成**纯函数**（如 `build_request(provider, ...) -> RequestSpec` 与 `parse_response(provider, body) -> Result<Vec<SearchItem>, String>`），单测直接断言规格与解析，不联网。

### 1.4 DuckDuckGo HTML 解析（手写，无新依赖）

- 把 HTML 按 `<div class="result` 容器切块（含嵌套不影响：取每块内第一个 `result__a` 与其后第一个 `result__snippet`）；无容器结构时退回全局顺序扫描 `result__a` / `result__snippet`。
- 解析 `<a ...>` 属性：`href`、`class`（属性顺序不定，值可双引号/单引号）；`class` 含 `result__a` → 结果标题与链接；`result__snippet` → 摘要。
- 跳过广告：href 含 `y.js` 或容器 class 含 `result--ad`。
- 标题/摘要：去内部标签（`<b>` 等）、解 HTML 实体（`&amp; &lt; &gt; &quot; &#39; &#x27; &nbsp;` 等）、collapse 空白、trim。
- 链接解码：`//` 开头补 `https:`；含 `/l/` 且 query 有 `uddg=` → 取 `uddg` 值做**一次** percent-decode（`%2520` → `%20`）；仅接受 http/https；其余直接 href（需 http/https）。
- bot-detection：HTTP 202 → Err（"DuckDuckGo 风控拦截（HTTP 202）"）；HTTP 200 且 0 条且 HTML 含 `anomaly-modal` 或 `anomaly.js` → Err；其余 0 条 → Ok 空列表。
- 单测用 research-R3-B.txt §4.1 引用的 HTML 片段（多结果、广告、直接链接、`uddg` 多重编码、空页/anomaly 页）。

---

## 2. 前端 IPC 与纯逻辑

### 2.1 `src/lib/ipc/search.ts`（`tauri.ts` 再导出）

```ts
export interface WebSearchOptions {
  provider: string;
  apiKey?: string;
  maxResults?: number;
  apiHost?: string;
  engines?: string;
  basicAuthUsername?: string;
  basicAuthPassword?: string;
}
export function webSearch(query: string, opts: WebSearchOptions): Promise<string>; // invoke("web_search", { query, ...opts })
```

### 2.2 `src/lib/websearch/providers.ts`

```ts
export interface SearchProvider {
  id: string;            // 17 家之一
  needsKey: boolean;     // 需要 API key（firecrawl 为 false + keyOptional: true）
  keyOptional?: boolean;
  defaultHost?: string;
}
export const SEARCH_PROVIDERS: SearchProvider[]; // 固定顺序：zhipu,yuanbao,stepfun,deepseek,bocha,tavily,exa,jina,firecrawl,parallel,querit,searchapi,serply,serpkite,desearch,searxng,duckduckgo
export const SEARCH_PROVIDER_IDS: string[];
export function getSearchProvider(id: string): SearchProvider | undefined;
export function providerKeySetting(id: string): string; // `search_${id}_key`
```

### 2.3 `src/lib/websearch/engines.ts`

```ts
export interface CustomEngine { id: string; name: string; template: string } // template 必须含 {query}
export const JUMP_ENGINES: { id: string; name: string; group: "general" | "site"; template: string }[];
// general: bing https://www.bing.com/search?q={query} | google https://www.google.com/search?q={query} | duckduckgo https://duckduckgo.com/?q={query} | baidu https://www.baidu.com/s?wd={query} | sogou https://www.sogou.com/web?query={query}
// site: github https://github.com/search?q={query} | bilibili https://search.bilibili.com/all?keyword={query} | zhihu https://www.zhihu.com/search?type=content&q={query} | youtube https://www.youtube.com/results?search_query={query} | weibo https://s.weibo.com/weibo?q={query} | xiaohongshu https://www.xiaohongshu.com/search_result?keyword={query}
export function buildJumpUrl(template: string, query: string): string; // encodeURIComponent 替换 {query}
export function parseCustomEngines(raw: string): CustomEngine[]; // 坏 JSON/非法项丢弃；id ^[a-z0-9_-]{1,32}$ 唯一；name ≤40 非空；template 必须含 {query} 且以 http:// 或 https:// 开头；最多 20 条
export function resolveJumpTemplate(engineId: string, custom: CustomEngine[]): string | null;
export function openExternalUrl(url: string): Promise<void>; // 仅 http/https；@tauri-apps/plugin-opener openUrl；非法/失败 logDiag + toast
```

### 2.4 `src/lib/websearch/summary.ts`

- `buildSummaryPrompt(query, results): { systemPrompt, userContent }`：纯函数；取前 8 条、每条 title+url+snippet（snippet 截 300 字）总长 ≤6000 字；中文 systemPrompt（基于以下搜索结果回答问题/列要点，引用编号，不要编造）。
- `summarizeSearchResults(query, results, model): Promise<{ ok: boolean; text: string; error?: string }>`：调 `runSummarize({ model: toModelConfig(model), systemPrompt, userContent, label: "search-summary", temperature: 0.3 })`；`complete && summary.trim()` → ok；否则 `{ok:false, error}`。

### 2.5 `src/stores/useSearchStore.ts`（zustand，仿 `useSettingsStore`/`useReportsConfig`）

```ts
export interface SearchConfig {
  provider: string;          // 默认 "duckduckgo"
  mode: "inline" | "jump";   // 默认 "inline"
  keys: Record<string, string>; // 15 家 key（值来自各 `search_<id>_key`）
  searxngUrl: string;        // 默认 ""
  searxngUsername: string;
  searxngPassword: string;
  searxngEngines: string;    // 逗号分隔，可空
  engine: string;            // 跳转引擎 id，默认 "bing"
  customEngines: CustomEngine[];
  aiSummary: boolean;        // 默认 false
  maxResults: number;        // 默认 10（1..50）
}
export interface SearchResultItem { title: string; url: string; snippet: string }
export interface SearchHistoryEntry { q: string; ts: number }
export const SEARCH_HISTORY_KEY = "search_history_v1"; // localStorage，[{q,ts}] 新在前，最多 50，去重（同 q 置顶）
```

- 设置键（sled settings，`dbGetSetting`/`dbSaveSetting` 字面量）：`search_provider`、`search_mode`、`search_<id>_key`（15 家，**必须 `_key` 结尾以触发 Rust DPAPI 自动加解密**）、`search_searxng_url`、`search_searxng_username`、`search_searxng_password`、`search_searxng_engines`、`search_engine`、`search_custom_engines`、`search_ai_summary`（`"1"`/`"0"`）、`search_max_results`。
- State：`{ loaded, config, history, query, status: "idle"|"searching"|"done"|"error"|"fallback", results, error, summary: { status: "idle"|"loading"|"done"|"error", text, error? } }`。
- Actions：
  - `load()`：并行读全部设置键 + localStorage 历史；非法值回退默认；不抛。
  - `saveConfig(patch: Partial<SearchConfig>)`：校验（maxResults 1..50、customEngines 走 parseCustomEngines 规则）→ 写变更的对应设置键（`keys` 只写变化的 provider 的 `search_<id>_key`；customEngines 写 JSON）→ 更新内存 state。
  - `runSearch(rawQuery: string)`：trim 空忽略；写历史（localStorage）；`mode === "jump"` → `openExternalUrl(buildJumpUrl(template, q))`（找不到模板 → error/toast），不调 IPC；`mode === "inline"` → status=searching → `webSearch(q, { provider, apiKey, maxResults, apiHost, engines, basicAuth*, ... })`：成功解析 JSON `{results}` → status=done, results；`aiSummary && results.length > 0` → `void runSummary()`；失败（IPC reject / JSON 坏）→ `status="fallback"`, `error=msg`（UI 显示跳转式兜底，不自动开浏览器）。
    - 参数映射：`apiKey = config.keys[provider]`；`apiHost = provider === "searxng" ? config.searxngUrl : undefined`；`engines = provider === "searxng" ? config.searxngEngines || undefined : undefined`；`basicAuthUsername/Password` 仅 searxng 且 username 非空时传。
  - `runSummary()`：取 `useSettingsStore.getState()` 的 `models` 与 `activeModel` 找到当前模型；无模型 → summary error（"请先在设置中选择模型"）；有 → 调 `summarizeSearchResults`。
  - `removeHistory(q)` / `clearHistory()`（写回 localStorage）。
- 纯逻辑（配置键映射、默认值、历史去重裁剪）拆出可单测。

---

## 3. 面板：`search`

### 3.1 注册

- `src/plugins/builtin/panels.json` 追加（插在 `simulate` 之后）：`{ "schemaVersion": 2, "id": "search", "name": "Search", "version": "1.0.0", "icon": "Search", "category": "entertain", "scope": { "level": "top", "top": "entertain" }, "panel": { "labelKey": "search.title", "group": "创作" } }`（`icon` 若与现有 `PLUGIN_ICONS` 键冲突，改用 `"Globe"` 并在 `src/plugins/icons.ts` 增加对应 lucide 图标）。**labelKey 必须用 `search.title`（zh「搜索」/ en「Search」，定义在 `src/lib/i18n/search.ts`），不得复用 `nav.search`**（那是 Topbar 全局搜索按钮的「搜索或跳转 / Search or jump」）。
- `src/plugins/builtin/index.ts`：`PANEL_LOADERS` 加 `search: () => import("@/components/panels/SearchPanel").then((m) => ({ default: m.SearchPanel }))`；`EXPECTED_PANEL_COUNT` 17 → 18。
- `docs/plugin-runtime-contract.md` §6 表与 §4.1 已更新（`search` 行 / 娱乐列表）。
- `scripts/ui-contract.mjs`：`EXPECTED_PANELS` 加 `"search"`（在 `"simulate"` 之后，保持顺序）；`EXPECTED_CATEGORIES.entertain` 加 `"search"`；6 组不变；快捷键仍 8 条（search 不加快捷键）。
- 测试同步（17→18）：`src/plugins/builtin/builtin.test.ts`、`src/plugins/icons.test.ts`、`src/router/routes.test.ts`、`src/components/layout/Sidebar.test.tsx`、`src/components/plugins/AppPluginsSection.test.tsx`、`src/router/PanelHost.test.tsx`（PANELS 列表加 search + mock 组件）。

### 3.2 `src/components/panels/SearchPanel.tsx`（named export `SearchPanel`）

- `Panel` 外壳 + `Tabs`：`search`（搜索）/ `settings`（设置）。
- 搜索页：
  - 顶部：`SearchInput`（回车提交）+ 模式 `Select`（内嵌聚合 / 跳转式）+（内嵌时）服务商 `Select` 17 家 /（跳转时）引擎 `Select`（通用 5 + 站内 6 + 自定义）+ `Button`「搜索」。
  - 内嵌结果：结果列表每行显示 title（点击 `openExternalUrl(url)`）、host/snippet、按钮「在 {host} 打开」（`openExternalUrl(url)`）；左上显示服务商名与条数。
  - AI 摘要区（`config.aiSummary` 为真时）：`summary.status === "loading"` 显示加载；`done` 显示摘要文本；`error` 显示错误文案。
  - 失败兜底（`status === "fallback"`）：错误条 + 跳转式视图（引擎按钮列表，点击 `openExternalUrl(buildJumpUrl(...))`）。
  - 空态/历史：历史列表（点击重新搜索、单条删除、清空）最多显示 20 条。
- 设置页：服务商选择 + 对应 API key 输入（`type="password"`，searxng 显示实例地址/用户名/密码/engines 输入；duckduckgo 显示「免费无需 key」说明）；最大结果数（1..50）；AI 摘要 `Switch`；跳转默认引擎 `Select`；自定义引擎列表（name + template 输入 + 添加/删除）；`Button`「保存」→ `saveConfig` → `showToast`。
- 文案全部 i18n key（`search.*`），中英齐；`search.title` 等 `search.*` key 放 `src/lib/i18n/search.ts`，在 `src/lib/i18n/index.ts` 合并（不要动 `shell.ts` 里的 `nav.search`）。

---

## 4. 测试与门禁

- Rust：`commands/search.rs` 单测覆盖 17 家请求构造（method/url/header/body 关键字段）+ 响应解析（含 research-R3-B 样例字段、空/坏/业务错）+ DDG HTML 解析/解码/anomaly 判定 + searxng 参数与过滤 + `api_host` 处理 + max_results 截断。
- 前端：`providers`/`engines`/`summary` 纯函数单测；`useSearchStore` 单测（mock db/ipc/openUrl/summarize/localStorage：load 默认与非法值回退、saveConfig 写键、runSearch inline 成功/失败回退/aiSummary 触发、jump 模式调 openUrl、历史去重与上限）；`SearchPanel` 组件测试（渲染、提交、结果行外跳、fallback 视图、历史点击、设置保存）；面板数 17→18 同步。
- 门禁：`contract`（audit：新 invoke 命令注册/参数键名、i18n、设置键读写配对、新 lib/store 有测试）、`typecheck`、`lint`、`format`、`rustfmt`、`test`、`coverage`、`rust-test`、`rust-clippy`、`node scripts/ui-contract.mjs`。不放宽断言。

---

## 5. 文件 / 所有权（实现波次）

| 波次 | 文件 |
|---|---|
| W3-A（Rust） | `src-tauri/src/commands/search.rs`(新)、`commands/mod.rs`、`main.rs`（注册命令） |
| W3-B（前端基础） | `src/lib/ipc/search.ts`(新)+test、`src/lib/tauri.ts`、`src/lib/websearch/{providers,engines,summary}.ts`(新)+test、`src/stores/useSearchStore.ts`(新)+test、`src/lib/i18n/search.ts`(新)、`src/lib/i18n/index.ts` |
| W3-C（面板与注册） | `src/components/panels/SearchPanel.tsx`(新)+test、`src/plugins/builtin/panels.json`、`src/plugins/builtin/index.ts`、`src/plugins/icons.ts`(如需)、`scripts/ui-contract.mjs`、上述 6 个 17→18 测试文件 |
| W3-REV / W3-F | 独立只读复核 → 修复波 |
