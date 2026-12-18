// commands/search.rs — 网络搜索聚合（17 家服务商 + DuckDuckGo HTML + SearXNG）
//
// 契约：docs/search-aggregation-contract.md §1（已冻结）。
// 协议规格：research-R3-B.txt §1/§2/§3/§4。
//
// 设计要点：
//  - `build_request` / `parse_response` / `parse_duckduckgo_html` / `finalize`
//    都是纯函数，单测直接断言规格与解析，不联网。
//  - 本模块每个子分支都不打日志、不把 api_key 泄漏进错误信息。
//  - 不新增 Cargo 依赖：只用现有的 reqwest / serde_json / encoding_rs / base64。

use base64::Engine as _;
use futures::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::fmt::Write as _;
use std::time::Duration;

const DEFAULT_MAX_RESULTS: u32 = 10;
const MAX_RESULTS_LIMIT: u32 = 50;
const SNIPPET_MAX_CHARS: usize = 800;
const ERROR_MESSAGE_MAX_CHARS: usize = 300;
const MAX_QUERY_CHARS: usize = 1000;
/// 响应体上限（P2-2）：25s 超时只限时间不限体量，这里再给单次响应设 10MB 硬上限。
const MAX_RESPONSE_BODY_BYTES: usize = 10 * 1024 * 1024;

const GENERIC_UA: &str = "my-chat-search/1.0";
const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
const MAX_REDIRECTS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SearchItem {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Clone, PartialEq, Eq)]
pub struct RequestSpec {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

/// 鉴权头名（大小写不敏感匹配）；`Debug` 输出时值一律替换为 `***`。
fn is_sensitive_header(name: &str) -> bool {
    name.eq_ignore_ascii_case("authorization")
        || name.eq_ignore_ascii_case("x-api-key")
        || name.eq_ignore_ascii_case("proxy-authorization")
}

/// 手写 `Debug`（P3-1）：不派生 `Debug`，避免 `{:?}` / 断言失败输出把
/// `Authorization` / `x-api-key` / `X-Api-Key` / `Proxy-Authorization` 的明文 key 打出来。
impl std::fmt::Debug for RequestSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let headers: Vec<(&str, &str)> = self
            .headers
            .iter()
            .map(|(name, value)| {
                let shown = if is_sensitive_header(name) {
                    "***"
                } else {
                    value.as_str()
                };
                (name.as_str(), shown)
            })
            .collect();
        f.debug_struct("RequestSpec")
            .field("method", &self.method)
            .field("url", &self.url)
            .field("headers", &headers)
            .field("body", &self.body)
            .finish()
    }
}

#[derive(Debug, Clone)]
struct RequestInput<'a> {
    provider: &'a str,
    query: &'a str,
    api_key: Option<&'a str>,
    max_results: u32,
    api_host: Option<&'a str>,
    engines: Option<&'a str>,
    basic_auth_username: Option<&'a str>,
    basic_auth_password: Option<&'a str>,
}

#[derive(Debug, Serialize)]
struct SearchResponse<'a> {
    provider: &'a str,
    query: &'a str,
    results: Vec<SearchItem>,
}

// ── 小工具 ────────────────────────────────────────────────

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn provider_display_name(provider: &str) -> &str {
    match provider {
        "zhipu" => "智谱",
        "yuanbao" => "元宝",
        "stepfun" => "StepFun",
        "deepseek" => "DeepSeek",
        "bocha" => "博查",
        "tavily" => "Tavily",
        "exa" => "Exa",
        "jina" => "Jina",
        "firecrawl" => "Firecrawl",
        "parallel" => "Parallel",
        "querit" => "Querit",
        "searchapi" => "SearchApi",
        "serply" => "Serply",
        "serpkite" => "SerpKite",
        "desearch" => "Desearch",
        "searxng" => "SearXNG",
        "duckduckgo" => "DuckDuckGo",
        other => other,
    }
}

fn requires_key(provider: &str) -> bool {
    matches!(
        provider,
        "zhipu"
            | "yuanbao"
            | "stepfun"
            | "deepseek"
            | "bocha"
            | "tavily"
            | "exa"
            | "jina"
            | "parallel"
            | "querit"
            | "searchapi"
            | "serply"
            | "serpkite"
            | "desearch"
    )
}

fn bearer_header(key: &str) -> (String, String) {
    ("Authorization".to_string(), format!("Bearer {key}"))
}

fn accept_header(value: &str) -> (String, String) {
    ("Accept".to_string(), value.to_string())
}

fn content_type_json() -> (String, String) {
    ("Content-Type".to_string(), "application/json".to_string())
}

fn named_header(name: &str, value: &str) -> (String, String) {
    (name.to_string(), value.to_string())
}

fn json_post(url: String, headers: Vec<(String, String)>, body: &Value) -> RequestSpec {
    RequestSpec {
        method: "POST".to_string(),
        url,
        headers,
        body: Some(body.to_string()),
    }
}

// 尾部已有 path 就不重复拼接；serply 需要保留尾斜杠，故 path 以 `/` 结尾时补回。
fn endpoint_url(base: &str, path: &str) -> String {
    let b = base.trim_end_matches('/');
    let p = path.trim_end_matches('/');
    if !p.is_empty() && b.ends_with(p) {
        if path.ends_with('/') {
            format!("{b}/")
        } else {
            b.to_string()
        }
    } else {
        format!("{b}{path}")
    }
}

// stepfun / querit / deepseek 的 apiHost 归一化：
// 把末尾的 `/(v1/)?<tail>` 归一为 `/v1<tail>`；只有 host 时补全。
fn v1_endpoint(base: &str, tail: &str) -> String {
    let b = base.trim_end_matches('/');
    let full = format!("/v1{tail}");
    if b.ends_with(&full) {
        return b.to_string();
    }
    if let Some(prefix) = b.strip_suffix(tail) {
        let p = prefix.trim_end_matches('/');
        return if p.ends_with("/v1") {
            format!("{p}{tail}")
        } else {
            format!("{p}{full}")
        };
    }
    if b.ends_with("/v1") {
        format!("{b}{tail}")
    } else {
        format!("{b}{full}")
    }
}

// RFC 3986 unreserved 之外全部 %XX（空格 → %20，逗号 → %2C）。
fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            // 写入 String 不会失败
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

// ── 请求构造 ──────────────────────────────────────────────

fn build_request(input: &RequestInput<'_>) -> Result<RequestSpec, String> {
    let provider = input.provider.trim().to_ascii_lowercase();
    let query = input.query;
    let key = non_empty(input.api_key);
    let host = non_empty(input.api_host);
    let max_results = input.max_results;

    if requires_key(&provider) && key.is_none() {
        return Err(format!(
            "请先在设置中填写 {} 的 API Key",
            provider_display_name(&provider)
        ));
    }

    match provider.as_str() {
        "zhipu" => {
            let key = key.unwrap_or_default();
            let url = host.map_or_else(
                || "https://open.bigmodel.cn/api/paas/v4/web_search".to_string(),
                str::to_string,
            );
            let body = json!({
                "search_query": query,
                "search_engine": "search_std",
                "search_intent": false,
                "count": max_results,
            });
            Ok(json_post(
                url,
                vec![bearer_header(key), content_type_json()],
                &body,
            ))
        }
        "yuanbao" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.wsa.cloud.tencent.com");
            let cnt = (max_results.clamp(1, MAX_RESULTS_LIMIT).div_ceil(10) * 10).clamp(10, 50);
            let body = json!({ "Query": query, "Cnt": cnt });
            Ok(json_post(
                endpoint_url(base, "/SearchPro"),
                vec![bearer_header(key), content_type_json()],
                &body,
            ))
        }
        "stepfun" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.stepfun.com");
            let n = max_results.min(20);
            let body = json!({ "query": query, "n": n });
            Ok(json_post(
                v1_endpoint(base, "/search"),
                vec![bearer_header(key), content_type_json()],
                &body,
            ))
        }
        "deepseek" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.deepseek.com");
            let body = json!({ "query": query, "count": max_results });
            Ok(json_post(
                v1_endpoint(base, "/tools/search"),
                vec![
                    bearer_header(key),
                    accept_header("application/json"),
                    content_type_json(),
                ],
                &body,
            ))
        }
        "bocha" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.bochaai.com");
            let body = json!({ "query": query, "count": max_results, "summary": true });
            Ok(json_post(
                endpoint_url(base, "/v1/web-search"),
                vec![bearer_header(key), content_type_json()],
                &body,
            ))
        }
        "tavily" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.tavily.com");
            let body = json!({ "query": query, "max_results": max_results });
            Ok(json_post(
                endpoint_url(base, "/search"),
                vec![bearer_header(key), content_type_json()],
                &body,
            ))
        }
        "exa" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.exa.ai");
            let body = json!({
                "query": query,
                "numResults": max_results,
                "contents": { "text": true },
            });
            Ok(json_post(
                endpoint_url(base, "/search"),
                vec![named_header("x-api-key", key), content_type_json()],
                &body,
            ))
        }
        "jina" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://s.jina.ai");
            let url = format!(
                "{}/{}",
                base.trim_end_matches('/'),
                encode_uri_component(query)
            );
            Ok(RequestSpec {
                method: "GET".to_string(),
                url,
                headers: vec![accept_header("application/json"), bearer_header(key)],
                body: None,
            })
        }
        "firecrawl" => {
            let base = host.unwrap_or("https://api.firecrawl.dev");
            let body = json!({
                "query": query,
                "limit": max_results,
                "scrapeOptions": { "formats": ["markdown"] },
            });
            let mut headers = Vec::new();
            if let Some(key) = key {
                headers.push(bearer_header(key));
            }
            headers.push(content_type_json());
            Ok(json_post(endpoint_url(base, "/v2/search"), headers, &body))
        }
        "parallel" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.parallel.ai");
            let body = json!({
                "objective": query,
                "search_queries": [query],
                "advanced_settings": { "max_results": max_results },
            });
            Ok(json_post(
                endpoint_url(base, "/v1/search"),
                vec![named_header("x-api-key", key), content_type_json()],
                &body,
            ))
        }
        "querit" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.querit.ai");
            let body = json!({ "query": query, "count": max_results });
            Ok(json_post(
                v1_endpoint(base, "/search"),
                vec![bearer_header(key), content_type_json()],
                &body,
            ))
        }
        "searchapi" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://www.searchapi.io");
            let endpoint = endpoint_url(base, "/api/v1/search");
            let url = format!("{endpoint}?engine=google&q={}", encode_uri_component(query));
            Ok(RequestSpec {
                method: "GET".to_string(),
                url,
                headers: vec![bearer_header(key)],
                body: None,
            })
        }
        "serply" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.serply.io");
            let endpoint = endpoint_url(base, "/v1/search/");
            let url = format!(
                "{endpoint}?q={}&num={max_results}",
                encode_uri_component(query)
            );
            Ok(RequestSpec {
                method: "GET".to_string(),
                url,
                headers: vec![
                    accept_header("application/json"),
                    named_header("X-Api-Key", key),
                ],
                body: None,
            })
        }
        "serpkite" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.serpkite.com");
            let endpoint = endpoint_url(base, "/v1/search");
            let url = format!(
                "{endpoint}?q={}&num={max_results}",
                encode_uri_component(query)
            );
            Ok(RequestSpec {
                method: "GET".to_string(),
                url,
                headers: vec![accept_header("application/json"), bearer_header(key)],
                body: None,
            })
        }
        "desearch" => {
            let key = key.unwrap_or_default();
            let base = host.unwrap_or("https://api.desearch.ai");
            let endpoint = endpoint_url(base, "/web");
            let url = format!("{endpoint}?query={}", encode_uri_component(query));
            Ok(RequestSpec {
                method: "GET".to_string(),
                url,
                // Desearch REST /web 使用裸 key，无 Bearer 前缀
                headers: vec![
                    accept_header("application/json"),
                    named_header("Authorization", key),
                ],
                body: None,
            })
        }
        "searxng" => {
            let instance = host.ok_or_else(|| "请先在设置中填写 SearXNG 实例地址".to_string())?;
            let base = instance.trim_end_matches('/');
            let endpoint = if base.ends_with("/search") {
                base.to_string()
            } else {
                format!("{base}/search")
            };
            let mut url = format!(
                "{endpoint}?q={}&language=auto&format=json",
                encode_uri_component(query)
            );
            let engines = non_empty(input.engines)
                .map(|raw| {
                    raw.split(',')
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .filter(|s| !s.is_empty());
            if let Some(engines) = engines {
                url.push_str("&engines=");
                url.push_str(&encode_uri_component(&engines));
            }
            let mut headers = Vec::new();
            if let Some(user) = non_empty(input.basic_auth_username) {
                let password = input.basic_auth_password.unwrap_or("");
                let token =
                    base64::engine::general_purpose::STANDARD.encode(format!("{user}:{password}"));
                headers.push(("Authorization".to_string(), format!("Basic {token}")));
            }
            Ok(RequestSpec {
                method: "GET".to_string(),
                url,
                headers,
                body: None,
            })
        }
        "duckduckgo" => {
            let endpoint = host.map_or_else(
                || "https://html.duckduckgo.com/html/".to_string(),
                |h| {
                    let b = h.trim_end_matches('/');
                    if b.ends_with("/html") {
                        format!("{b}/")
                    } else {
                        format!("{b}/html/")
                    }
                },
            );
            let url = format!("{endpoint}?q={}", encode_uri_component(query));
            Ok(RequestSpec {
                method: "GET".to_string(),
                url,
                headers: vec![accept_header("text/html")],
                body: None,
            })
        }
        _ => Err(format!("不支持的搜索服务商: {}", input.provider)),
    }
}

// ── JSON 宽松取值 ─────────────────────────────────────────

fn value_to_string_opt(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn value_to_string(value: &Value) -> String {
    value_to_string_opt(value).unwrap_or_default()
}

// 依次取第一个非空字符串（对应契约 `content||summary||snippet`）。
fn pick_string(value: &Value, keys: &[&str]) -> String {
    for key in keys {
        let found = value
            .get(*key)
            .and_then(value_to_string_opt)
            .filter(|s| !s.trim().is_empty());
        if let Some(s) = found {
            return s;
        }
    }
    String::new()
}

fn array_at_path<'a>(root: &'a Value, path: &[&str]) -> &'a [Value] {
    let mut current = root;
    for key in path {
        match current.get(*key) {
            Some(next) => current = next,
            None => return &[],
        }
    }
    current.as_array().map_or(&[], Vec::as_slice)
}

// code / error_code 可能是数字或数字字符串。
fn value_as_i64(value: &Value) -> Option<i64> {
    match value {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64)),
        Value::String(s) => s.trim().parse::<i64>().ok().or_else(|| {
            s.trim()
                .parse::<f64>()
                .ok()
                .filter(|f| f.fract() == 0.0)
                .map(|f| f as i64)
        }),
        _ => None,
    }
}

fn parse_simple(
    root: &Value,
    array_path: &[&str],
    title_keys: &[&str],
    url_keys: &[&str],
    snippet_keys: &[&str],
) -> Vec<SearchItem> {
    let raw = array_at_path(root, array_path);
    raw.iter()
        .filter_map(|entry| {
            let url = pick_string(entry, url_keys);
            if url.trim().is_empty() {
                return None;
            }
            Some(SearchItem {
                title: pick_string(entry, title_keys),
                url,
                snippet: pick_string(entry, snippet_keys),
            })
        })
        .collect()
}

// ── 响应解析 ──────────────────────────────────────────────

fn parse_response(provider: &str, body: &str) -> Result<Vec<SearchItem>, String> {
    let id = provider.trim().to_ascii_lowercase();
    if id == "duckduckgo" {
        return parse_duckduckgo_html(body);
    }
    let root: Value = serde_json::from_str(body)
        .map_err(|e| format!("{} 响应不是有效的 JSON: {e}", provider_display_name(&id)))?;

    match id.as_str() {
        "zhipu" => Ok(parse_simple(
            &root,
            &["search_result"],
            &["title"],
            &["link"],
            &["content"],
        )),
        "yuanbao" => parse_yuanbao(&root),
        "stepfun" => Ok(parse_simple(
            &root,
            &["results"],
            &["title"],
            &["url"],
            &["content", "snippet"],
        )),
        "deepseek" => Ok(parse_simple(
            &root,
            &["results"],
            &["title"],
            &["url"],
            &["content", "summary", "snippet"],
        )),
        "bocha" => parse_bocha(&root),
        "tavily" => Ok(parse_simple(
            &root,
            &["results"],
            &["title"],
            &["url"],
            &["content"],
        )),
        "exa" => Ok(parse_simple(
            &root,
            &["results"],
            &["title"],
            &["url"],
            &["text"],
        )),
        "jina" => {
            let path: &[&str] = if root.get("data").is_some_and(Value::is_array) {
                &["data"]
            } else {
                &["results"]
            };
            Ok(parse_simple(
                &root,
                path,
                &["title"],
                &["url"],
                &["content", "description"],
            ))
        }
        "firecrawl" => parse_firecrawl(&root),
        "parallel" => Ok(parse_parallel(&root)),
        "querit" => parse_querit(&root),
        "searchapi" => Ok(parse_simple(
            &root,
            &["organic_results"],
            &["title"],
            &["link"],
            &["snippet"],
        )),
        "serply" => Ok(parse_simple(
            &root,
            &["results"],
            &["title"],
            &["link"],
            &["description"],
        )),
        "serpkite" => Ok(parse_simple(
            &root,
            &["results"],
            &["title"],
            &["link"],
            &["snippet"],
        )),
        "desearch" => Ok(parse_simple(
            &root,
            &["data"],
            &["title"],
            &["link"],
            &["snippet"],
        )),
        "searxng" => {
            let items = parse_simple(
                &root,
                &["results"],
                &["title"],
                &["url"],
                &["content", "snippet"],
            );
            Ok(items
                .into_iter()
                .filter(|item| is_http_url(&item.url))
                .collect())
        }
        _ => Err(format!("不支持的搜索服务商: {provider}")),
    }
}

fn yuanbao_error_message(error: &Value) -> Option<String> {
    match error {
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            }
        }
        Value::Object(_) => {
            let code = pick_string(error, &["Code", "code"]);
            let message = pick_string(error, &["Message", "message"]);
            match (code.is_empty(), message.is_empty()) {
                (true, true) => None,
                (true, false) => Some(message),
                (false, true) => Some(format!("Code {code}")),
                (false, false) => Some(format!("{message} (Code {code})")),
            }
        }
        _ => None,
    }
}

fn parse_yuanbao(root: &Value) -> Result<Vec<SearchItem>, String> {
    let response = root
        .get("Response")
        .filter(|r| r.is_object())
        .ok_or_else(|| "元宝搜索响应格式异常（缺少 Response）".to_string())?;
    if let Some(message) = response.get("Error").and_then(yuanbao_error_message) {
        return Err(format!("元宝搜索错误: {message}"));
    }
    let pages = response
        .get("Pages")
        .and_then(Value::as_array)
        .ok_or_else(|| "元宝搜索响应格式异常（缺少 Pages）".to_string())?;
    let mut items = Vec::new();
    for page in pages {
        // Pages 每项是 JSON 字符串，再 parse 一次（对象形式也宽松接受）。
        let parsed = match page {
            Value::String(s) => serde_json::from_str::<Value>(s).ok(),
            Value::Object(_) => Some(page.clone()),
            _ => None,
        };
        let Some(obj) = parsed else { continue };
        let url = pick_string(&obj, &["url"]);
        if url.trim().is_empty() {
            continue;
        }
        items.push(SearchItem {
            title: pick_string(&obj, &["title"]),
            url,
            snippet: pick_string(&obj, &["content", "passage"]),
        });
    }
    Ok(items)
}

fn parse_bocha(root: &Value) -> Result<Vec<SearchItem>, String> {
    match root.get("code").filter(|v| !v.is_null()) {
        Some(code_val) if value_as_i64(code_val) != Some(200) => {
            let msg = pick_string(root, &["msg", "error_msg", "error", "message"]);
            let detail = if msg.is_empty() {
                format!("code {}", value_to_string(code_val))
            } else {
                msg
            };
            return Err(format!("博查搜索错误: {detail}"));
        }
        Some(_) => {}
        None => {
            // code 缺失/null：仅当 data.webPages 也不存在时才判业务错误（P3-5）
            let has_web_pages = root
                .get("data")
                .and_then(|d| d.get("webPages"))
                .is_some_and(|v| !v.is_null());
            if !has_web_pages {
                return Err("bocha 响应缺少 code".to_string());
            }
        }
    }
    Ok(parse_simple(
        root,
        &["data", "webPages", "value"],
        &["name"],
        &["url"],
        &["summary", "snippet"],
    ))
}

fn parse_firecrawl(root: &Value) -> Result<Vec<SearchItem>, String> {
    if root.get("success").and_then(Value::as_bool) == Some(false) {
        let msg = pick_string(root, &["error", "message"]);
        let detail = if msg.is_empty() {
            "未知错误".to_string()
        } else {
            msg
        };
        return Err(format!("Firecrawl 搜索错误: {detail}"));
    }
    Ok(parse_simple(
        root,
        &["data", "web"],
        &["title"],
        &["url"],
        &["markdown", "description"],
    ))
}

fn parse_parallel(root: &Value) -> Vec<SearchItem> {
    let raw = array_at_path(root, &["results"]);
    let items = raw
        .iter()
        .filter_map(|entry| {
            let url = pick_string(entry, &["url"]);
            if url.trim().is_empty() {
                return None;
            }
            let snippet = entry.get("excerpts").and_then(Value::as_array).map_or_else(
                String::new,
                |excerpts| {
                    excerpts
                        .iter()
                        .filter_map(value_to_string_opt)
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n")
                },
            );
            Some(SearchItem {
                title: pick_string(entry, &["title"]),
                url,
                snippet,
            })
        })
        .collect();
    items
}

fn parse_querit(root: &Value) -> Result<Vec<SearchItem>, String> {
    match root.get("error_code").filter(|v| !v.is_null()) {
        Some(code_val) if value_as_i64(code_val) != Some(200) => {
            let msg = pick_string(root, &["error_msg", "msg", "error"]);
            let detail = if msg.is_empty() {
                format!("error_code {}", value_to_string(code_val))
            } else {
                msg
            };
            return Err(format!("Querit 搜索错误: {detail}"));
        }
        Some(_) => {}
        None => {
            // error_code 缺失/null：仅当 results 也不存在时才判业务错误（P3-5）
            let has_results = root.get("results").is_some_and(|v| !v.is_null());
            if !has_results {
                return Err("querit 响应缺少 error_code".to_string());
            }
        }
    }
    Ok(parse_simple(
        root,
        &["results", "result"],
        &["title", "site_name", "snippet", "url"],
        &["url"],
        &["snippet"],
    ))
}

// ── 统一后处理 ────────────────────────────────────────────

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 段落级空白归一化（契约 §1.1）：
/// - 每行内连续空白（空格/制表等）collapse 为单空格，并 trim 每行；
/// - 单换行保留为 `\n`；`\n\n` 段落分隔保留；连续 3+ 换行收敛为 `\n\n`；
/// - 首尾空行丢弃。
fn normalize_paragraph_whitespace(input: &str) -> String {
    let lines: Vec<String> = input.split('\n').map(collapse_whitespace).collect();
    let start = lines.iter().position(|l| !l.is_empty());
    let Some(start) = start else {
        return String::new();
    };
    let end = lines.iter().rposition(|l| !l.is_empty()).unwrap_or(start);
    let mut out = String::new();
    let mut blank_lines = 0usize;
    for line in &lines[start..=end] {
        if line.is_empty() {
            blank_lines += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank_lines > 0 { "\n\n" } else { "\n" });
        }
        out.push_str(line);
        blank_lines = 0;
    }
    out
}

fn is_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return false;
    };
    (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        && !rest.is_empty()
}

fn truncate_snippet(input: &str) -> String {
    if input.chars().count() > SNIPPET_MAX_CHARS {
        let mut out: String = input.chars().take(SNIPPET_MAX_CHARS).collect();
        out.push('…');
        out
    } else {
        input.to_string()
    }
}

fn finalize(items: Vec<SearchItem>, max_results: u32) -> Vec<SearchItem> {
    let limit = max_results as usize;
    if limit == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for item in items {
        let url = item.url.trim().to_string();
        if !is_http_url(&url) {
            continue;
        }
        let title = collapse_whitespace(&item.title);
        let snippet = truncate_snippet(&normalize_paragraph_whitespace(&item.snippet));
        out.push(SearchItem {
            title,
            url,
            snippet,
        });
        if out.len() >= limit {
            break;
        }
    }
    out
}

// ── HTML 实体 / 标签 ──────────────────────────────────────

fn decode_entity(entity: &str) -> Option<String> {
    if let Some(num) = entity.strip_prefix('#') {
        let code = if let Some(hex) = num.strip_prefix('x').or_else(|| num.strip_prefix('X')) {
            u32::from_str_radix(hex, 16).ok()
        } else {
            num.parse::<u32>().ok()
        }?;
        return char::from_u32(code).map(|c| c.to_string());
    }
    let decoded = match entity {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => " ",
        "ndash" => "–",
        "mdash" => "—",
        "hellip" => "…",
        "lsquo" => "‘",
        "rsquo" => "’",
        "ldquo" => "“",
        "rdquo" => "”",
        "middot" => "·",
        "copy" => "©",
        "reg" => "®",
        "trade" => "™",
        _ => return None,
    };
    Some(decoded.to_string())
}

fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            // 只在有界窗口 i+1..min(i+16, len) 内找 ';'（实体最长有限）：
            // 避免大量无分号 '&' 时每次扫描到串尾造成 O(n²)。
            // ';' 是 ASCII，在字节上找不会切坏 UTF-8 边界。
            let semi = ((i + 1)..(i + 16).min(bytes.len())).find(|&j| bytes[j] == b';');
            let entity = semi.and_then(|semi| {
                let semi_rel = semi - i;
                if semi_rel > 1 && semi_rel <= 12 {
                    decode_entity(&input[i + 1..semi]).map(|d| (d, semi_rel))
                } else {
                    None
                }
            });
            if let Some((decoded, semi_rel)) = entity {
                out.push_str(&decoded);
                i += semi_rel + 1;
                continue;
            }
            out.push('&');
            i += 1;
        } else {
            let Some(ch) = input[i..].chars().next() else {
                break;
            };
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn strip_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let bytes = html.as_bytes();
    let mut i = 0;
    let mut chunk_start = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            out.push_str(&html[chunk_start..i]);
            if let Some(gt) = html[i..].find('>') {
                i += gt + 1;
            } else {
                i = bytes.len();
            }
            chunk_start = i;
        } else {
            i += 1;
        }
    }
    if chunk_start < bytes.len() {
        out.push_str(&html[chunk_start..]);
    }
    out
}

fn html_to_text(html: &str) -> String {
    collapse_whitespace(&decode_html_entities(&strip_tags(html)))
}

// 只 percent-decode 一次：`%2520` → `%20`。
fn percent_decode_once(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let escaped = if bytes[i] == b'%' && i + 2 < bytes.len() {
            match (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                (Some(hi), Some(lo)) => Some((hi << 4) | lo),
                _ => None,
            }
        } else {
            None
        };
        if let Some(byte) = escaped {
            out.push(byte);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn find_ci(haystack: &str, from: usize, needle_lower: &str) -> Option<usize> {
    let hay = haystack.as_bytes();
    let ndl = needle_lower.as_bytes();
    if ndl.is_empty() || hay.len() < ndl.len() || from >= hay.len() {
        return None;
    }
    let last_start = hay.len() - ndl.len();
    let mut i = from;
    while i <= last_start {
        if hay[i..i + ndl.len()]
            .iter()
            .zip(ndl)
            .all(|(a, b)| a.to_ascii_lowercase() == *b)
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

// 移除注释 / script / style 内容，避免标签扫描被脚本里的字符串干扰。
fn strip_non_content(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    while pos < html.len() {
        let comment = find_ci(html, pos, "<!--");
        let script = find_ci(html, pos, "<script");
        let style = find_ci(html, pos, "<style");
        let next = [comment, script, style].into_iter().flatten().min();
        let Some(start) = next else {
            out.push_str(&html[pos..]);
            break;
        };
        out.push_str(&html[pos..start]);
        let end = if comment == Some(start) {
            find_ci(html, start + 4, "-->").map_or(html.len(), |idx| idx + 3)
        } else {
            let closing = if script == Some(start) {
                "</script"
            } else {
                "</style"
            };
            find_ci(html, start + 1, closing).map_or(html.len(), |idx| {
                html[idx..].find('>').map_or(html.len(), |gt| idx + gt + 1)
            })
        };
        pos = end.max(start + 1);
    }
    out
}

// ── 极简 HTML 标签扫描器 ──────────────────────────────────

#[derive(Debug, Clone)]
struct Tag {
    name: String,
    attrs: Vec<(String, String)>,
    start: usize,
    open_end: usize,
    self_closing: bool,
}

impl Tag {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    fn class(&self) -> &str {
        self.attr("class").unwrap_or("")
    }

    fn has_class_token(&self, token: &str) -> bool {
        self.class().split_whitespace().any(|t| t == token)
    }
}

enum TagEvent {
    Open(Tag),
    Close {
        name: String,
        start: usize,
        end: usize,
    },
}

struct TagScanner<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> TagScanner<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, pos: 0 }
    }

    fn at(src: &'a str, pos: usize) -> Self {
        Self { src, pos }
    }

    fn next_event(&mut self) -> Option<TagEvent> {
        let bytes = self.src.as_bytes();
        loop {
            if self.pos >= bytes.len() {
                return None;
            }
            let rel = self.src[self.pos..].find('<')?;
            let lt = self.pos + rel;
            if lt + 1 >= bytes.len() {
                self.pos = bytes.len();
                return None;
            }
            if bytes[lt + 1] == b'!' || bytes[lt + 1] == b'?' {
                if let Some(gt) = self.src[lt..].find('>') {
                    self.pos = lt + gt + 1;
                    continue;
                }
                self.pos = bytes.len();
                return None;
            }
            if bytes[lt + 1] == b'/' {
                let name_start = lt + 2;
                let mut name_end = name_start;
                while name_end < bytes.len()
                    && !bytes[name_end].is_ascii_whitespace()
                    && bytes[name_end] != b'>'
                {
                    name_end += 1;
                }
                let name = self.src[name_start..name_end].to_ascii_lowercase();
                let end = self.src[lt..]
                    .find('>')
                    .map_or(bytes.len(), |idx| lt + idx + 1);
                self.pos = end;
                return Some(TagEvent::Close {
                    name,
                    start: lt,
                    end,
                });
            }
            // 开标签：找到引号外的 '>'
            let mut j = lt + 1;
            let mut quote: Option<u8> = None;
            while j < bytes.len() {
                let b = bytes[j];
                if let Some(q) = quote {
                    if b == q {
                        quote = None;
                    }
                } else if b == b'"' || b == b'\'' {
                    quote = Some(b);
                } else if b == b'>' {
                    break;
                }
                j += 1;
            }
            if j >= bytes.len() {
                self.pos = bytes.len();
                return None;
            }
            let raw = &self.src[lt + 1..j];
            let trimmed = raw.trim_end();
            let self_closing = trimmed.ends_with('/');
            let inner = if self_closing {
                trimmed[..trimmed.len() - 1].trim_end()
            } else {
                raw.trim()
            };
            let tag = parse_open_tag(inner, lt, j + 1, self_closing);
            self.pos = j + 1;
            return Some(TagEvent::Open(tag));
        }
    }
}

fn parse_open_tag(inner: &str, start: usize, open_end: usize, self_closing: bool) -> Tag {
    let bytes = inner.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let name_start = i;
    while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'/' {
        i += 1;
    }
    let name = inner[name_start..i].to_ascii_lowercase();
    let mut attrs = Vec::new();
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let attr_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if attr_start == i {
            i += 1;
            continue;
        }
        let attr_name = inner[attr_start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let value = if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let value_start = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                let value = &inner[value_start..i];
                if i < bytes.len() {
                    i += 1;
                }
                value.to_string()
            } else {
                let value_start = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                inner[value_start..i].to_string()
            }
        } else {
            String::new()
        };
        // 属性值（尤其 href）里的实体在这里统一解码
        attrs.push((attr_name, decode_html_entities(&value)));
    }
    Tag {
        name,
        attrs,
        start,
        open_end,
        self_closing,
    }
}

fn is_void_tag(name: &str) -> bool {
    matches!(
        name,
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

// 返回 (元素内部 HTML, 闭合标签之后的位置)。
fn extract_element(src: &str, tag: &Tag, from: usize) -> (String, usize) {
    if tag.self_closing || is_void_tag(&tag.name) {
        return (String::new(), from);
    }
    let mut depth = 1usize;
    let mut scanner = TagScanner::at(src, from);
    while let Some(event) = scanner.next_event() {
        match event {
            TagEvent::Open(inner) if inner.name == tag.name && !inner.self_closing => {
                depth += 1;
            }
            TagEvent::Close { name, start, end } if name == tag.name => {
                depth -= 1;
                if depth == 0 {
                    return (src[from..start].to_string(), end);
                }
            }
            _ => {}
        }
    }
    (src[from..].to_string(), src.len())
}

// ── DuckDuckGo HTML 解析 ──────────────────────────────────

fn query_param(query: &str, name: &str) -> Option<String> {
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if key == name {
            return Some(value.to_string());
        }
    }
    None
}

fn decode_ddg_url(raw_href: &str) -> Option<String> {
    let decoded_href = decode_html_entities(raw_href).trim().to_string();
    if decoded_href.is_empty() || decoded_href.contains("y.js") {
        return None;
    }
    let href = if let Some(rest) = decoded_href.strip_prefix("//") {
        format!("https:{rest}")
    } else {
        decoded_href.clone()
    };
    // 解析 path / query 时不带 fragment；最终回退仍返回原始 href。
    let no_fragment = href.split('#').next().unwrap_or(href.as_str());
    let after_scheme = no_fragment
        .split_once("://")
        .map_or(no_fragment, |(_, rest)| rest);
    let (path_part, query) = after_scheme.split_once('?').unwrap_or((after_scheme, ""));
    let path = path_part.find('/').map_or("", |idx| &path_part[idx..]);
    if path.contains("/l/") {
        if let Some(target) = query_param(query, "uddg")
            .map(|uddg| percent_decode_once(&uddg))
            .filter(|target| is_http_url(target))
        {
            return Some(target);
        }
    }
    if is_http_url(&href) {
        Some(href)
    } else {
        None
    }
}

fn find_result_blocks(html: &str) -> Vec<(usize, usize, String)> {
    let mut blocks = Vec::new();
    let mut scanner = TagScanner::new(html);
    loop {
        match scanner.next_event() {
            Some(TagEvent::Open(tag))
                if tag.name == "div" && is_result_container_class(tag.class()) =>
            {
                let end = find_matching_div_end(html, tag.open_end);
                blocks.push((tag.start, end, tag.class().to_string()));
                scanner.pos = end;
            }
            Some(_) => {}
            None => break,
        }
    }
    blocks
}

fn is_result_container_class(class: &str) -> bool {
    class
        .split_whitespace()
        .any(|token| token == "result" || token.starts_with("result--"))
}

fn find_matching_div_end(html: &str, from: usize) -> usize {
    let mut depth = 1usize;
    let mut scanner = TagScanner::at(html, from);
    while let Some(event) = scanner.next_event() {
        match event {
            TagEvent::Open(tag) if tag.name == "div" && !tag.self_closing => depth += 1,
            TagEvent::Close { name, end, .. } if name == "div" => {
                depth -= 1;
                if depth == 0 {
                    return end;
                }
            }
            _ => {}
        }
    }
    html.len()
}

fn parse_ddg_block(block_html: &str, block_class: &str) -> Option<SearchItem> {
    if block_class.contains("result--ad") {
        return None;
    }
    let mut scanner = TagScanner::new(block_html);
    let mut title_seen = false;
    let mut href_title: Option<(String, String)> = None;
    let mut snippet = String::new();
    while let Some(event) = scanner.next_event() {
        let TagEvent::Open(tag) = event else {
            continue;
        };
        if !title_seen && tag.has_class_token("result__a") {
            title_seen = true;
            let (text, after) = extract_element(block_html, &tag, tag.open_end);
            scanner.pos = after;
            let title = html_to_text(&text);
            let href = tag.attr("href").unwrap_or("").trim().to_string();
            if title.is_empty() || href.is_empty() {
                return None;
            }
            href_title = Some((href, title));
        } else if href_title.is_some()
            && snippet.is_empty()
            && tag.has_class_token("result__snippet")
        {
            let (text, after) = extract_element(block_html, &tag, tag.open_end);
            scanner.pos = after;
            snippet = html_to_text(&text);
        }
    }
    let (href, title) = href_title?;
    let url = decode_ddg_url(&href)?;
    Some(SearchItem {
        title,
        url,
        snippet,
    })
}

// 无容器结构时退回全局顺序扫描：result__a 开启条目，随后的 result__snippet 归属它。
fn parse_ddg_global(html: &str) -> Vec<SearchItem> {
    let mut items: Vec<SearchItem> = Vec::new();
    let mut accept_snippet = false;
    let mut scanner = TagScanner::new(html);
    while let Some(event) = scanner.next_event() {
        let TagEvent::Open(tag) = event else {
            continue;
        };
        if tag.has_class_token("result__a") {
            let (text, after) = extract_element(html, &tag, tag.open_end);
            scanner.pos = after;
            let title = html_to_text(&text);
            let href = tag.attr("href").unwrap_or("").trim().to_string();
            accept_snippet = false;
            let url = if title.is_empty() || href.is_empty() {
                None
            } else {
                decode_ddg_url(&href)
            };
            if let Some(url) = url {
                items.push(SearchItem {
                    title,
                    url,
                    snippet: String::new(),
                });
                accept_snippet = true;
            }
        } else if accept_snippet && tag.has_class_token("result__snippet") {
            let (text, after) = extract_element(html, &tag, tag.open_end);
            scanner.pos = after;
            if let Some(last) = items.last_mut() {
                last.snippet = html_to_text(&text);
            }
            accept_snippet = false;
        }
    }
    items
}

fn parse_duckduckgo_html(html: &str) -> Result<Vec<SearchItem>, String> {
    let cleaned = strip_non_content(html);
    let blocks = find_result_blocks(&cleaned);
    let items: Vec<SearchItem> = if blocks.is_empty() {
        parse_ddg_global(&cleaned)
    } else {
        blocks
            .iter()
            .filter_map(|(start, end, class)| parse_ddg_block(&cleaned[*start..*end], class))
            .collect()
    };
    if items.is_empty() && (html.contains("anomaly-modal") || html.contains("anomaly.js")) {
        return Err("DuckDuckGo 风控拦截（异常页面）".to_string());
    }
    Ok(items)
}

fn check_ddg_status(status: u16) -> Result<(), String> {
    if status == 202 {
        Err("DuckDuckGo 风控拦截（HTTP 202）".to_string())
    } else {
        Ok(())
    }
}

// ── 错误解析 ──────────────────────────────────────────────

fn extract_error_message(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;
    let mut candidates: Vec<Option<String>> = vec![
        value.get("message").and_then(value_to_string_opt),
        value.get("error_msg").and_then(value_to_string_opt),
        value.get("msg").and_then(value_to_string_opt),
    ];
    if let Some(error) = value.get("error") {
        match error {
            Value::Object(_) => candidates.push(error.get("message").and_then(value_to_string_opt)),
            _ => candidates.push(value_to_string_opt(error)),
        }
    }
    // 元宝等把错误放在嵌套 Response.Error 里
    if let Some(error) = value.get("Response").and_then(|r| r.get("Error")) {
        candidates.push(yuanbao_error_message(error));
    }
    candidates.into_iter().flatten().find_map(|raw| {
        let cleaned = collapse_whitespace(&raw);
        if cleaned.is_empty() {
            None
        } else {
            Some(truncate_error_message(&cleaned))
        }
    })
}

fn truncate_error_message(message: &str) -> String {
    if message.chars().count() > ERROR_MESSAGE_MAX_CHARS {
        let mut out: String = message.chars().take(ERROR_MESSAGE_MAX_CHARS).collect();
        out.push('…');
        out
    } else {
        message.to_string()
    }
}

fn format_http_error(status: u16, body: &str) -> String {
    match extract_error_message(body) {
        Some(message) => format!("HTTP {status}: {message}"),
        None => format!("HTTP {status}"),
    }
}

fn sanitize_secret(message: &str, secret: Option<&str>) -> String {
    match non_empty(secret) {
        Some(key) if message.contains(key) => message.replace(key, "***"),
        _ => message.to_string(),
    }
}

// ── HTTP 执行 ─────────────────────────────────────────────

/// 同源判定（scheme + host + port 均相同；默认端口按 scheme 归一化）。
fn same_origin(a: &reqwest::Url, b: &reqwest::Url) -> bool {
    a.scheme().eq_ignore_ascii_case(b.scheme())
        && a.host_str().map(str::to_ascii_lowercase) == b.host_str().map(str::to_ascii_lowercase)
        && a.port_or_known_default() == b.port_or_known_default()
}

/// 只跟随同源重定向（P2-3）。
///
/// 为什么必须自定义：reqwest 跨 origin 重定向只剥离标准敏感头
/// （Authorization / Cookie / Proxy-Authorization / WWW-Authenticate 等），
/// **不会**剥离自定义的 `x-api-key` / `X-Api-Key`（exa / parallel / serply 用）。
/// 跨 origin 直接 `stop()` 返回 3xx 响应，由上层非 2xx 错误路径处理，key 不会带到新 host。
fn redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("重定向次数过多");
        }
        match attempt.previous().last() {
            Some(prev) if same_origin(prev, attempt.url()) => attempt.follow(),
            _ => attempt.stop(),
        }
    })
}

fn build_search_client(provider: &str) -> Result<reqwest::Client, String> {
    let user_agent = if provider == "duckduckgo" {
        CHROME_UA
    } else {
        GENERIC_UA
    };
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirect(redirect_policy())
        .user_agent(user_agent)
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e.without_url()))
}

fn decode_body_bytes(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.trim_start_matches('\u{feff}').to_string();
    }
    let (decoded, _, _) = encoding_rs::GB18030.decode(bytes);
    decoded.trim_start_matches('\u{feff}').to_string()
}

/// 响应体大小上限判定（纯函数，供单测）：响应头 Content-Length 或累计读取量
/// 任一超过 10MB 即返回 Err。
fn check_body_limit(to_read: usize, content_length: Option<u64>) -> Result<(), String> {
    let too_large = content_length.is_some_and(|len| len > MAX_RESPONSE_BODY_BYTES as u64)
        || to_read > MAX_RESPONSE_BODY_BYTES;
    if too_large {
        Err("响应体过大（上限 10MB）".to_string())
    } else {
        Ok(())
    }
}

async fn execute_request(
    client: &reqwest::Client,
    spec: &RequestSpec,
    provider: &str,
) -> Result<(u16, String), String> {
    let label = provider_display_name(provider);
    let method = reqwest::Method::from_bytes(spec.method.as_bytes())
        .map_err(|_| format!("不支持的 HTTP 方法: {}", spec.method))?;
    let mut request = client.request(method, spec.url.as_str());
    for (name, value) in &spec.headers {
        request = request.header(name.as_str(), value.as_str());
    }
    if let Some(body) = &spec.body {
        request = request.body(body.clone());
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("{label} 请求失败: {}", e.without_url()))?;
    let status = response.status().as_u16();
    // 先看 Content-Length：声明超限直接拒绝，不读 body（P2-2）
    check_body_limit(0, response.content_length()).map_err(|e| format!("{label} {e}"))?;
    // 再流式累计读取，超过上限立即中止（不 response.bytes() 全量读入）
    let mut bytes: Vec<u8> = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("{label} 读取响应失败: {}", e.without_url()))?;
        check_body_limit(bytes.len().saturating_add(chunk.len()), None)
            .map_err(|e| format!("{label} {e}"))?;
        bytes.extend_from_slice(&chunk);
    }
    Ok((status, decode_body_bytes(&bytes)))
}

/// 校验并归一化搜索词（P3-3）：trim 后非空且不超过 1000 字符。
fn validate_query(query: &str) -> Result<&str, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("搜索关键词不能为空".to_string());
    }
    if trimmed.chars().count() > MAX_QUERY_CHARS {
        return Err("搜索词过长（最多 1000 字）".to_string());
    }
    Ok(trimmed)
}

// ── Tauri 命令 ────────────────────────────────────────────

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn web_search(
    query: String,
    provider: String,
    api_key: Option<String>,
    max_results: Option<u32>,
    api_host: Option<String>,
    engines: Option<String>,
    basic_auth_username: Option<String>,
    basic_auth_password: Option<String>,
) -> Result<String, String> {
    let trimmed_query = validate_query(&query)?;
    let provider_id = provider.trim().to_ascii_lowercase();
    let max = max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, MAX_RESULTS_LIMIT);
    let input = RequestInput {
        provider: &provider_id,
        query: trimmed_query,
        api_key: api_key.as_deref(),
        max_results: max,
        api_host: api_host.as_deref(),
        engines: engines.as_deref(),
        basic_auth_username: basic_auth_username.as_deref(),
        basic_auth_password: basic_auth_password.as_deref(),
    };
    let spec = build_request(&input).map_err(|e| sanitize_secret(&e, api_key.as_deref()))?;
    let client = build_search_client(&provider_id)?;
    let (status, body) = execute_request(&client, &spec, &provider_id)
        .await
        .map_err(|e| sanitize_secret(&e, api_key.as_deref()))?;

    if provider_id == "duckduckgo" {
        check_ddg_status(status)?;
    }
    if !(200..300).contains(&status) {
        let message = format_http_error(status, &body);
        return Err(sanitize_secret(&message, api_key.as_deref()));
    }

    let items =
        parse_response(&provider_id, &body).map_err(|e| sanitize_secret(&e, api_key.as_deref()))?;
    let results = finalize(items, max);
    let payload = SearchResponse {
        provider: &provider_id,
        query: trimmed_query,
        results,
    };
    serde_json::to_string(&payload).map_err(|e| format!("序列化搜索结果失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_input<'a>(provider: &'a str, query: &'a str) -> RequestInput<'a> {
        RequestInput {
            provider,
            query,
            api_key: Some("sk-test-key"),
            max_results: 4,
            api_host: None,
            engines: None,
            basic_auth_username: None,
            basic_auth_password: None,
        }
    }

    fn spec_for(provider: &str, query: &str) -> RequestSpec {
        build_request(&test_input(provider, query)).expect("请求构造应成功")
    }

    fn header<'a>(spec: &'a RequestSpec, name: &str) -> Option<&'a str> {
        spec.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    fn body_json(spec: &RequestSpec) -> Value {
        serde_json::from_str(spec.body.as_deref().expect("应有 JSON body"))
            .expect("body 应为合法 JSON")
    }

    fn item(title: &str, url: &str, snippet: &str) -> SearchItem {
        SearchItem {
            title: title.to_string(),
            url: url.to_string(),
            snippet: snippet.to_string(),
        }
    }

    fn parse_items(provider: &str, body: &str) -> Vec<SearchItem> {
        parse_response(provider, body).expect("解析应成功")
    }

    // ── 请求构造：17 家 ──

    #[test]
    fn zhipu_request_matches_contract() {
        let spec = spec_for("zhipu", "rust 教程");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://open.bigmodel.cn/api/paas/v4/web_search");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["search_query"], "rust 教程");
        assert_eq!(body["search_engine"], "search_std");
        assert_eq!(body["search_intent"], false);
        assert_eq!(body["count"].as_u64(), Some(4));
    }

    #[test]
    fn zhipu_api_host_overrides_full_endpoint() {
        let mut input = test_input("zhipu", "q");
        input.api_host = Some("https://proxy.example/custom/search");
        let spec = build_request(&input).expect("应成功");
        assert_eq!(spec.url, "https://proxy.example/custom/search");
    }

    #[test]
    fn yuanbao_request_matches_contract() {
        let spec = spec_for("yuanbao", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.wsa.cloud.tencent.com/SearchPro");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["Query"], "rust");
        assert_eq!(body["Cnt"].as_u64(), Some(10));
    }

    #[test]
    fn yuanbao_cnt_rounds_up_to_multiple_of_ten() {
        let cases: [(u32, u64); 8] = [
            (1, 10),
            (10, 10),
            (11, 20),
            (20, 20),
            (21, 30),
            (41, 50),
            (50, 50),
            (80, 50),
        ];
        for (max_results, expected) in cases {
            let mut input = test_input("yuanbao", "q");
            input.max_results = max_results;
            let body = body_json(&build_request(&input).expect("应成功"));
            assert_eq!(
                body["Cnt"].as_u64(),
                Some(expected),
                "max_results={max_results}"
            );
        }
    }

    #[test]
    fn stepfun_request_matches_contract() {
        let spec = spec_for("stepfun", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.stepfun.com/v1/search");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["query"], "rust");
        assert_eq!(body["n"].as_u64(), Some(4));
    }

    #[test]
    fn stepfun_clamps_n_and_normalizes_api_host() {
        let mut input = test_input("stepfun", "q");
        input.max_results = 30;
        let body = body_json(&build_request(&input).expect("应成功"));
        assert_eq!(body["n"].as_u64(), Some(20));

        let cases = [
            ("https://proxy.example", "https://proxy.example/v1/search"),
            (
                "https://proxy.example/v1/",
                "https://proxy.example/v1/search",
            ),
            (
                "https://proxy.example/prefix/v1",
                "https://proxy.example/prefix/v1/search",
            ),
            (
                "https://proxy.example/v1/search",
                "https://proxy.example/v1/search",
            ),
        ];
        for (host, expected) in cases {
            let mut input = test_input("stepfun", "q");
            input.api_host = Some(host);
            assert_eq!(
                build_request(&input).expect("应成功").url,
                expected,
                "host={host}"
            );
        }
    }

    #[test]
    fn deepseek_request_matches_contract() {
        let spec = spec_for("deepseek", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.deepseek.com/v1/tools/search");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Accept"), Some("application/json"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["query"], "rust");
        assert_eq!(body["count"].as_u64(), Some(4));
    }

    #[test]
    fn bocha_request_matches_contract() {
        let spec = spec_for("bocha", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.bochaai.com/v1/web-search");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["query"], "rust");
        assert_eq!(body["count"].as_u64(), Some(4));
        assert_eq!(body["summary"], true);
    }

    #[test]
    fn tavily_request_matches_contract() {
        let spec = spec_for("tavily", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.tavily.com/search");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["query"], "rust");
        assert_eq!(body["max_results"].as_u64(), Some(4));
    }

    #[test]
    fn exa_request_matches_contract() {
        let spec = spec_for("exa", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.exa.ai/search");
        assert_eq!(header(&spec, "x-api-key"), Some("sk-test-key"));
        assert_eq!(header(&spec, "Authorization"), None);
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["query"], "rust");
        assert_eq!(body["numResults"].as_u64(), Some(4));
        assert_eq!(body["contents"]["text"], true);
    }

    #[test]
    fn jina_request_matches_contract() {
        let spec = spec_for("jina", "rust 教程");
        assert_eq!(spec.method, "GET");
        assert_eq!(spec.url, "https://s.jina.ai/rust%20%E6%95%99%E7%A8%8B");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Accept"), Some("application/json"));
        assert!(spec.body.is_none());
    }

    #[test]
    fn firecrawl_request_matches_contract_with_optional_key() {
        let spec = spec_for("firecrawl", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.firecrawl.dev/v2/search");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["query"], "rust");
        assert_eq!(body["limit"].as_u64(), Some(4));
        assert_eq!(
            body["scrapeOptions"]["formats"],
            serde_json::json!(["markdown"])
        );

        let mut input = test_input("firecrawl", "rust");
        input.api_key = None;
        let no_key = build_request(&input).expect("firecrawl 无 key 也应允许");
        assert_eq!(header(&no_key, "Authorization"), None);
        assert_eq!(header(&no_key, "Content-Type"), Some("application/json"));
    }

    #[test]
    fn parallel_request_matches_contract() {
        let spec = spec_for("parallel", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.parallel.ai/v1/search");
        assert_eq!(header(&spec, "x-api-key"), Some("sk-test-key"));
        assert_eq!(header(&spec, "Authorization"), None);
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["objective"], "rust");
        assert_eq!(body["search_queries"], serde_json::json!(["rust"]));
        assert_eq!(body["advanced_settings"]["max_results"].as_u64(), Some(4));
    }

    #[test]
    fn querit_request_matches_contract() {
        let spec = spec_for("querit", "rust");
        assert_eq!(spec.method, "POST");
        assert_eq!(spec.url, "https://api.querit.ai/v1/search");
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Content-Type"), Some("application/json"));
        let body = body_json(&spec);
        assert_eq!(body["query"], "rust");
        assert_eq!(body["count"].as_u64(), Some(4));

        let mut input = test_input("querit", "q");
        input.api_host = Some("https://proxy.example/search");
        assert_eq!(
            build_request(&input).expect("应成功").url,
            "https://proxy.example/v1/search"
        );
    }

    #[test]
    fn searchapi_request_matches_contract_and_encodes_query() {
        let spec = spec_for("searchapi", "rust web");
        assert_eq!(spec.method, "GET");
        assert_eq!(
            spec.url,
            "https://www.searchapi.io/api/v1/search?engine=google&q=rust%20web"
        );
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert!(spec.body.is_none());

        let special = spec_for("searchapi", "a&b=c 中文");
        assert_eq!(
            special.url,
            "https://www.searchapi.io/api/v1/search?engine=google&q=a%26b%3Dc%20%E4%B8%AD%E6%96%87"
        );
    }

    #[test]
    fn serply_request_matches_contract_with_trailing_slash() {
        let spec = spec_for("serply", "rust web");
        assert_eq!(spec.method, "GET");
        assert_eq!(
            spec.url,
            "https://api.serply.io/v1/search/?q=rust%20web&num=4"
        );
        assert_eq!(header(&spec, "X-Api-Key"), Some("sk-test-key"));
        assert_eq!(header(&spec, "Accept"), Some("application/json"));
        assert_eq!(header(&spec, "Authorization"), None);
        assert!(spec.body.is_none());
    }

    #[test]
    fn serpkite_request_matches_contract() {
        let spec = spec_for("serpkite", "rust web");
        assert_eq!(spec.method, "GET");
        assert_eq!(
            spec.url,
            "https://api.serpkite.com/v1/search?q=rust%20web&num=4"
        );
        assert_eq!(header(&spec, "Authorization"), Some("Bearer sk-test-key"));
        assert_eq!(header(&spec, "Accept"), Some("application/json"));
        assert!(spec.body.is_none());
    }

    #[test]
    fn desearch_request_uses_raw_authorization_without_bearer() {
        let spec = spec_for("desearch", "rust web");
        assert_eq!(spec.method, "GET");
        assert_eq!(spec.url, "https://api.desearch.ai/web?query=rust%20web");
        assert_eq!(header(&spec, "Authorization"), Some("sk-test-key"));
        assert_eq!(header(&spec, "Accept"), Some("application/json"));
        assert!(spec.body.is_none());
    }

    #[test]
    fn searxng_requires_api_host() {
        let input = test_input("searxng", "rust");
        let err = build_request(&input).expect_err("缺 api_host 应报错");
        assert_eq!(err, "请先在设置中填写 SearXNG 实例地址");

        let mut blank = test_input("searxng", "rust");
        blank.api_host = Some("   ");
        assert_eq!(
            build_request(&blank).expect_err("空白 api_host 应报错"),
            "请先在设置中填写 SearXNG 实例地址"
        );
    }

    #[test]
    fn searxng_request_builds_params_engines_and_basic_auth() {
        let mut input = test_input("searxng", "rust web");
        input.api_host = Some("https://searx.example/");
        let spec = build_request(&input).expect("应成功");
        assert_eq!(spec.method, "GET");
        assert_eq!(
            spec.url,
            "https://searx.example/search?q=rust%20web&language=auto&format=json"
        );
        assert!(spec.headers.is_empty());
        assert!(spec.body.is_none());

        input.api_host = Some("https://searx.example/search");
        input.engines = Some("google, bing");
        let with_engines = build_request(&input).expect("应成功");
        assert_eq!(
            with_engines.url,
            "https://searx.example/search?q=rust%20web&language=auto&format=json&engines=google%2Cbing"
        );
        assert!(with_engines.headers.is_empty());

        // base64("alice:s3:cret") == "YWxpY2U6czM6Y3JldA=="
        input.basic_auth_username = Some("alice");
        input.basic_auth_password = Some("s3:cret");
        let with_auth = build_request(&input).expect("应成功");
        assert_eq!(
            header(&with_auth, "Authorization"),
            Some("Basic YWxpY2U6czM6Y3JldA==")
        );

        input.basic_auth_username = Some("   ");
        let blank_user = build_request(&input).expect("应成功");
        assert_eq!(header(&blank_user, "Authorization"), None);
    }

    #[test]
    fn duckduckgo_request_matches_contract() {
        let spec = spec_for("duckduckgo", "rust web");
        assert_eq!(spec.method, "GET");
        assert_eq!(spec.url, "https://html.duckduckgo.com/html/?q=rust%20web");
        assert_eq!(header(&spec, "Accept"), Some("text/html"));
        assert_eq!(header(&spec, "Authorization"), None);
        assert!(spec.body.is_none());
    }

    #[test]
    fn missing_key_is_rejected_for_required_providers() {
        let mut input = test_input("tavily", "q");
        input.api_key = None;
        let err = build_request(&input).expect_err("缺 key 应报错");
        assert!(err.contains("API Key"), "{err}");
        assert!(err.contains("Tavily"), "{err}");

        input.api_key = Some("   ");
        assert!(build_request(&input).is_err());
    }

    #[test]
    fn unknown_provider_is_rejected() {
        let input = test_input("nope", "q");
        let err = build_request(&input).expect_err("未知服务商应报错");
        assert!(err.contains("不支持的搜索服务商"), "{err}");
    }

    // ── 响应解析：17 家 ──

    #[test]
    fn zhipu_parse_maps_fields_and_tolerates_nulls() {
        let body = r#"{"search_result":[
            {"title":"Zhipu Title","content":"Zhipu Content","link":"https://zhipu.example/result"},
            {"title":null,"link":"https://zhipu.example/2"},
            {"title":"No Link","content":"drop me"}
        ]}"#;
        let items = parse_items("zhipu", body);
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0],
            item(
                "Zhipu Title",
                "https://zhipu.example/result",
                "Zhipu Content"
            )
        );
        assert_eq!(items[1], item("", "https://zhipu.example/2", ""));
    }

    #[test]
    fn yuanbao_parse_reparses_pages_strings_and_falls_back_to_passage() {
        let body = r#"{"Response":{"Pages":[
            "{\"title\":\"Y1\",\"url\":\"https://y1.example\",\"content\":\"C1\",\"passage\":\"P1\"}",
            "{\"title\":\"Y2\",\"url\":\"https://y2.example\",\"passage\":\"P2\"}"
        ]}}"#;
        let items = parse_items("yuanbao", body);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0], item("Y1", "https://y1.example", "C1"));
        assert_eq!(items[1], item("Y2", "https://y2.example", "P2"));
    }

    #[test]
    fn yuanbao_parse_surfaces_response_error_and_schema_mismatch() {
        let body = r#"{"Response":{"Error":{"Code":"InvalidParameter","Message":"Cnt 不支持"}}}"#;
        let err = parse_response("yuanbao", body).expect_err("业务错误应返回 Err");
        assert!(err.contains("Cnt 不支持"), "{err}");
        assert!(err.contains("InvalidParameter"), "{err}");

        let missing =
            parse_response("yuanbao", r#"{"Response":{}}"#).expect_err("缺少 Pages 应报错");
        assert!(missing.contains("Pages"), "{missing}");
    }

    #[test]
    fn stepfun_parse_prefers_content_then_snippet() {
        let body = r#"{"results":[
            {"title":"Result","url":"https://example.com","snippet":"Brief","content":"Full"},
            {"title":"Only Snippet","url":"https://example.com/2","snippet":"Brief2"}
        ]}"#;
        let items = parse_items("stepfun", body);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0], item("Result", "https://example.com", "Full"));
        assert_eq!(
            items[1],
            item("Only Snippet", "https://example.com/2", "Brief2")
        );
    }

    #[test]
    fn deepseek_parse_follows_content_summary_snippet_chain() {
        let body = r#"{"results":[
            {"title":"T1","url":"https://d.example/1","snippet":"S1","summary":"Sum1","content":"Body1"},
            {"title":"T2","url":"https://d.example/2","snippet":"S2","summary":"Sum2","content":""},
            {"title":"T3","url":"https://d.example/3","snippet":"S3"}
        ]}"#;
        let items = parse_items("deepseek", body);
        assert_eq!(items.len(), 3);
        assert_eq!(items[0], item("T1", "https://d.example/1", "Body1"));
        assert_eq!(items[1], item("T2", "https://d.example/2", "Sum2"));
        assert_eq!(items[2], item("T3", "https://d.example/3", "S3"));
    }

    #[test]
    fn bocha_parse_prefers_summary_and_accepts_string_code() {
        let body = r#"{"code":200,"msg":null,"data":{"queryContext":{"originalQuery":"hello"},"webPages":{"value":[
            {"name":"Bocha Title","snippet":null,"summary":"Bocha Summary Content","url":"https://bocha.example/result"},
            {"name":"Bocha 2","snippet":"Snippet 2","summary":null,"url":"https://bocha.example/2"}
        ]}}}"#;
        let items = parse_items("bocha", body);
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0],
            item(
                "Bocha Title",
                "https://bocha.example/result",
                "Bocha Summary Content"
            )
        );
        assert_eq!(
            items[1],
            item("Bocha 2", "https://bocha.example/2", "Snippet 2")
        );

        let ok = parse_items(
            "bocha",
            r#"{"code":"200","data":{"webPages":{"value":[{"name":"N","url":"https://b.example","snippet":"S"}]}}}"#,
        );
        assert_eq!(ok.len(), 1);
    }

    #[test]
    fn bocha_parse_rejects_non_200_code() {
        let err = parse_response("bocha", r#"{"code":500,"msg":"博查服务异常"}"#)
            .expect_err("code!=200 应报错");
        assert!(err.contains("博查服务异常"), "{err}");

        let err_str = parse_response("bocha", r#"{"code":"401","msg":"invalid key"}"#)
            .expect_err("字符串 code!=200 应报错");
        assert!(err_str.contains("invalid key"), "{err_str}");
    }

    #[test]
    fn tavily_parse_maps_fields() {
        let body = r#"{"query":"hello","request_id":"req_tavily_123","response_time":0.42,"results":[{"content":"Tavily Content","title":"Tavily Title","url":"https://tavily.example/result"}]}"#;
        let items = parse_items("tavily", body);
        assert_eq!(
            items,
            vec![item(
                "Tavily Title",
                "https://tavily.example/result",
                "Tavily Content"
            )]
        );
    }

    #[test]
    fn exa_parse_maps_text_to_snippet() {
        let body = r#"{"autopromptString":"refined query","results":[{"text":"Exa Content","title":"Exa Title","url":"https://exa.example/result"}]}"#;
        let items = parse_items("exa", body);
        assert_eq!(
            items,
            vec![item(
                "Exa Title",
                "https://exa.example/result",
                "Exa Content"
            )]
        );
    }

    #[test]
    fn jina_parse_accepts_data_or_results_top_level() {
        let data_body = r#"{"code":200,"data":[{"title":"Jina Title","url":"https://jina.example/1","content":"Jina Content","description":"Desc"}]}"#;
        assert_eq!(
            parse_items("jina", data_body),
            vec![item("Jina Title", "https://jina.example/1", "Jina Content")]
        );

        let results_body = r#"{"code":200,"results":[{"title":"Jina R","url":"https://jina.example/2","description":"Desc2"}]}"#;
        assert_eq!(
            parse_items("jina", results_body),
            vec![item("Jina R", "https://jina.example/2", "Desc2")]
        );
    }

    #[test]
    fn firecrawl_parse_prefers_markdown_and_surfaces_success_false() {
        let body = r#"{"success":true,"data":{"web":[
            {"title":"Firecrawl Title","url":"https://firecrawl.example/result","markdown":"Scraped Markdown Content","description":"Fallback Description"},
            {"title":"Firecrawl 2","url":"https://firecrawl.example/2","markdown":null,"description":"Desc 2"}
        ]}}"#;
        let items = parse_items("firecrawl", body);
        assert_eq!(
            items[0],
            item(
                "Firecrawl Title",
                "https://firecrawl.example/result",
                "Scraped Markdown Content"
            )
        );
        assert_eq!(
            items[1],
            item("Firecrawl 2", "https://firecrawl.example/2", "Desc 2")
        );

        let err = parse_response(
            "firecrawl",
            r#"{"success":false,"error":"Rate limit exceeded"}"#,
        )
        .expect_err("success:false 应报错");
        assert!(err.contains("Rate limit exceeded"), "{err}");
    }

    #[test]
    fn parallel_parse_joins_excerpts_and_handles_nulls() {
        let body = r#"{"search_id":"search_test","session_id":"session_test","results":[
            {"url":"https://parallel.example/result","title":"Parallel Title","excerpts":["First excerpt.","Second excerpt."],"publish_date":"2026-08-26"},
            {"url":"https://parallel.example/2","title":null,"excerpts":["  ","  Third  ",""]}
        ]}"#;
        let items = parse_items("parallel", body);
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0],
            item(
                "Parallel Title",
                "https://parallel.example/result",
                "First excerpt.\n\nSecond excerpt."
            )
        );
        assert_eq!(items[1], item("", "https://parallel.example/2", "Third"));
    }

    #[test]
    fn querit_parse_maps_fields_with_title_fallback_and_drops_empty_url() {
        let body = r#"{"error_code":200,"error_msg":"","query_context":{"query":"hello"},"results":{"result":[
            {"title":"Querit Title","snippet":"Querit Content","url":"https://querit.example/result","site_name":"Site"},
            {"snippet":"Only Snippet","url":"https://querit.example/2"},
            {"title":"No URL","snippet":"drop"}
        ]}}"#;
        let items = parse_items("querit", body);
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0],
            item(
                "Querit Title",
                "https://querit.example/result",
                "Querit Content"
            )
        );
        assert_eq!(
            items[1],
            item("Only Snippet", "https://querit.example/2", "Only Snippet")
        );
    }

    #[test]
    fn querit_parse_handles_error_code_string_and_number() {
        let ok = parse_items(
            "querit",
            r#"{"error_code":"200","results":{"result":[{"title":"T","url":"https://q.example","snippet":"S"}]}}"#,
        );
        assert_eq!(ok.len(), 1);

        let err = parse_response(
            "querit",
            r#"{"error_code":429,"error_msg":"Too many requests"}"#,
        )
        .expect_err("error_code!=200 应报错");
        assert!(err.contains("Too many requests"), "{err}");

        let err_str = parse_response(
            "querit",
            r#"{"error_code":"500","msg":"boom","results":{"result":[]}}"#,
        )
        .expect_err("字符串 error_code!=200 应报错");
        assert!(err_str.contains("boom"), "{err_str}");
    }

    #[test]
    fn searchapi_parse_maps_organic_results() {
        let body = r#"{"organic_results":[{"position":1,"title":"SearchApi Title","link":"https://searchapi.example/result","snippet":"SearchApi Snippet"}]}"#;
        assert_eq!(
            parse_items("searchapi", body),
            vec![item(
                "SearchApi Title",
                "https://searchapi.example/result",
                "SearchApi Snippet"
            )]
        );
    }

    #[test]
    fn serply_parse_maps_description_to_snippet() {
        let body = r#"{"results":[{"title":"Serply Title","description":"Serply Description","link":"https://serply.example/result","position":1,"result_type":"organic"}],"total":null}"#;
        assert_eq!(
            parse_items("serply", body),
            vec![item(
                "Serply Title",
                "https://serply.example/result",
                "Serply Description"
            )]
        );
    }

    #[test]
    fn serpkite_parse_handles_results_and_null_results() {
        let body = r#"{"request":{"q":"...","num":4},"results":[{"position":1,"title":"SerpKite Title","link":"https://serpkite.example/result","displayed_link":"...","domain":"serpkite.example","snippet":"SerpKite Snippet"}],"related_searches":[],"meta":{"engine":"google","cached":false}}"#;
        assert_eq!(
            parse_items("serpkite", body),
            vec![item(
                "SerpKite Title",
                "https://serpkite.example/result",
                "SerpKite Snippet"
            )]
        );
        assert!(parse_items("serpkite", r#"{"request":{"q":"x"},"results":null}"#).is_empty());
    }

    #[test]
    fn desearch_parse_maps_fields_and_null_snippets() {
        let body = r#"{"data":[{"title":"Desearch Title","link":"https://desearch.example/result","snippet":"Desearch Snippet"}],"cost_usd":0.0025,"usage_count":1,"service":"web","currency":"USD"}"#;
        assert_eq!(
            parse_items("desearch", body),
            vec![item(
                "Desearch Title",
                "https://desearch.example/result",
                "Desearch Snippet"
            )]
        );
        let nulls = parse_items(
            "desearch",
            r#"{"data":[{"title":null,"link":"https://d.example","snippet":null}]}"#,
        );
        assert_eq!(nulls, vec![item("", "https://d.example", "")]);
    }

    #[test]
    fn searxng_parse_maps_content_or_snippet_and_filters_non_http() {
        let body = r#"{"query":"hello","results":[
            {"title":"Searxng Title","url":"https://searx.example/result","content":"Searxng Content","engine":"google"},
            {"title":"Only Snippet","url":"https://searx.example/2","snippet":"Snippet fallback"},
            {"title":"Bad Scheme","url":"javascript:alert(1)","content":"drop"}
        ],"answers":[],"suggestions":[]}"#;
        let items = parse_items("searxng", body);
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0],
            item(
                "Searxng Title",
                "https://searx.example/result",
                "Searxng Content"
            )
        );
        assert_eq!(
            items[1],
            item(
                "Only Snippet",
                "https://searx.example/2",
                "Snippet fallback"
            )
        );
        assert!(parse_items("searxng", r#"{"results":null}"#).is_empty());
    }

    #[test]
    fn invalid_json_and_unknown_provider_are_reported() {
        let err = parse_response("tavily", "not json").expect_err("坏 JSON 应报错");
        assert!(err.contains("JSON"), "{err}");
        let unknown = parse_response("nope", "{}").expect_err("未知服务商应报错");
        assert!(unknown.contains("不支持的搜索服务商"), "{unknown}");
    }

    // ── DuckDuckGo HTML ──

    const DDG_MULTI_HTML: &str = r#"
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fhello&amp;rut=abc123">Hello <b>World</b> - Example</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fhello&amp;rut=abc123">Example <b>snippet</b> about hello &amp; world.</a>
</div>
<div class="result result--ad">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/y.js?ad_provider=foo&amp;u3=bar">Sponsored Result</a></h2>
  <a class="result__snippet">Ad snippet</a>
</div>
<div class="result results_links web-result">
  <h2 class="result__title"><a class="result__a" rel="nofollow" href="https://example.org/direct">Direct Link - Example Org</a></h2>
  <div class="result__snippet">Direct snippet &#39;quoted&#39; &quot;x&quot; &lt;tag&gt; &nbsp; end</div>
</div>
"#;

    #[test]
    fn duckduckgo_parse_multi_results_skips_ads_and_decodes_entities() {
        let items = parse_duckduckgo_html(DDG_MULTI_HTML).expect("解析应成功");
        assert_eq!(items.len(), 2);
        assert_eq!(
            items[0],
            item(
                "Hello World - Example",
                "https://example.com/hello",
                "Example snippet about hello & world."
            )
        );
        assert_eq!(
            items[1],
            item(
                "Direct Link - Example Org",
                "https://example.org/direct",
                "Direct snippet 'quoted' \"x\" <tag> end"
            )
        );
    }

    #[test]
    fn duckduckgo_uddg_is_percent_decoded_only_once() {
        let html = r#"<div class="result"><h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Ffile%2520name&amp;rut=r1">Encoded Target</a></h2><a class="result__snippet">S</a></div>"#;
        let items = parse_duckduckgo_html(html).expect("解析应成功");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].url, "https://example.com/file%20name");
        assert_eq!(items[0].title, "Encoded Target");
        assert_eq!(items[0].snippet, "S");
    }

    #[test]
    fn duckduckgo_relative_l_link_and_single_quoted_attrs() {
        let html = r"<div class='result results_links'><a href='/l/?uddg=https%3A%2F%2Fdocs.rs%2Fasync-trait' class='result__a'>Docs</a><span class='result__snippet'>Docs <i>snippet</i></span></div>";
        let items = parse_duckduckgo_html(html).expect("解析应成功");
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0],
            item("Docs", "https://docs.rs/async-trait", "Docs snippet")
        );
    }

    #[test]
    fn duckduckgo_nested_divs_and_y_js_ad_href_are_handled() {
        let html = r#"
<div class="result"><div class="result__body"><h2 class="result__title"><a class="result__a" href="https://nested.example/page">Nested <em>Title</em></a></h2><div class="result__snippet"><b>Nested</b> snippet</div></div></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="//duckduckgo.com/y.js?ad_provider=foo&amp;u3=bar">Sponsored</a></h2><a class="result__snippet">Ad snippet</a></div>
"#;
        let items = parse_duckduckgo_html(html).expect("解析应成功");
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0],
            item(
                "Nested Title",
                "https://nested.example/page",
                "Nested snippet"
            )
        );
    }

    #[test]
    fn duckduckgo_global_fallback_without_containers() {
        let html = r#"<a class="result__a" href="https://a.example/1">A</a><a class="result__snippet">S1</a><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fb.example%2F2">B</a>"#;
        let items = parse_duckduckgo_html(html).expect("解析应成功");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0], item("A", "https://a.example/1", "S1"));
        assert_eq!(items[1], item("B", "https://b.example/2", ""));
    }

    #[test]
    fn duckduckgo_drops_non_http_links() {
        let html = r#"<div class="result"><a class="result__a" href="javascript:void(0)">Bad</a></div><div class="result"><a class="result__a" href="https://good.example/">Good</a></div>"#;
        let items = parse_duckduckgo_html(html).expect("解析应成功");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].url, "https://good.example/");
    }

    #[test]
    fn duckduckgo_anomaly_pages_are_rejected_and_normal_empty_is_ok() {
        let modal = r#"<html><body><div id="anomaly-modal" class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div><script src="anomaly.js"></script></body></html>"#;
        let err = parse_duckduckgo_html(modal).expect_err("anomaly-modal 空结果应报错");
        assert!(err.contains("风控"), "{err}");

        let script_only = r#"<html><body><script src="assets/anomaly.js"></script></body></html>"#;
        let err2 = parse_duckduckgo_html(script_only).expect_err("anomaly.js 空结果应报错");
        assert!(err2.contains("风控"), "{err2}");

        let normal_empty = r#"<html><body><div class="no-results">No results.</div></body></html>"#;
        assert!(parse_duckduckgo_html(normal_empty)
            .expect("正常空页应 Ok")
            .is_empty());
    }

    #[test]
    fn duckduckgo_anomaly_word_in_real_result_is_not_misjudged() {
        let html = r#"<div class="result"><a class="result__a" href="https://example.com/anomaly-modal">Anomaly Modal Docs</a><div class="result__snippet">about anomaly.js</div></div>"#;
        let items = parse_duckduckgo_html(html).expect("有结果时不应误判");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].url, "https://example.com/anomaly-modal");
    }

    #[test]
    fn duckduckgo_status_202_is_bot_detection() {
        let err = check_ddg_status(202).expect_err("202 应报风控");
        assert!(err.contains("202"), "{err}");
        assert!(err.contains("风控"), "{err}");
        assert!(check_ddg_status(200).is_ok());
    }

    // ── 错误体解析 ──

    #[test]
    fn http_error_extracts_deepseek_402_message() {
        let err = format_http_error(402, r#"{"error":{"message":"Not Enough Credits"}}"#);
        assert_eq!(err, "HTTP 402: Not Enough Credits");
    }

    #[test]
    fn http_error_reads_all_contract_message_keys() {
        assert_eq!(
            format_http_error(400, r#"{"message":"bad"}"#),
            "HTTP 400: bad"
        );
        assert_eq!(
            format_http_error(400, r#"{"error_msg":"bad2"}"#),
            "HTTP 400: bad2"
        );
        assert_eq!(
            format_http_error(400, r#"{"msg":"bad3"}"#),
            "HTTP 400: bad3"
        );
        assert_eq!(
            format_http_error(400, r#"{"error":"bad4"}"#),
            "HTTP 400: bad4"
        );
        assert_eq!(
            format_http_error(
                401,
                r#"{"Response":{"Error":{"Code":"AuthFailure","Message":"bad key"}}}"#
            ),
            "HTTP 401: bad key (Code AuthFailure)"
        );
    }

    #[test]
    fn http_error_without_parseable_body_uses_status_only() {
        assert_eq!(
            format_http_error(502, "<html>bad gateway</html>"),
            "HTTP 502"
        );
        assert_eq!(format_http_error(500, ""), "HTTP 500");
    }

    #[test]
    fn sanitize_secret_masks_api_key() {
        let masked = sanitize_secret("请求失败 sk-secret-123 重试", Some("sk-secret-123"));
        assert_eq!(masked, "请求失败 *** 重试");
        assert!(!masked.contains("sk-secret-123"));
        assert_eq!(sanitize_secret("普通错误", Some("sk-other")), "普通错误");
        assert_eq!(sanitize_secret("普通错误", None), "普通错误");
    }

    // ── finalize ──

    #[test]
    fn finalize_filters_non_http_and_collapses_whitespace() {
        let items = vec![
            item(
                "  Hello   \n  World ",
                "https://ok.example/a",
                "  some \t snippet  ",
            ),
            item("bad", "javascript:alert(1)", "x"),
            item("bad", "ftp://example.com", "x"),
            item("bad", "relative/path", "x"),
            item("no url", "", "x"),
            item("HTTP upper", "HTTP://EXAMPLE.COM/A", ""),
        ];
        let out = finalize(items, 10);
        assert_eq!(out.len(), 2);
        assert_eq!(
            out[0],
            item("Hello World", "https://ok.example/a", "some snippet")
        );
        assert_eq!(out[1], item("HTTP upper", "HTTP://EXAMPLE.COM/A", ""));
    }

    #[test]
    fn finalize_truncates_to_max_results() {
        let items = vec![
            item("1", "https://e.example/1", "a"),
            item("2", "https://e.example/2", "b"),
            item("3", "https://e.example/3", "c"),
        ];
        let out = finalize(items.clone(), 2);
        assert_eq!(out.len(), 2);
        assert_eq!(out[1].title, "2");
        assert!(finalize(items, 0).is_empty());
    }

    #[test]
    fn finalize_truncates_snippet_by_chars_at_800() {
        let long = "字".repeat(900);
        let exact = "a".repeat(800);
        let out = finalize(
            vec![
                item("t1", "https://a.example", &long),
                item("t2", "https://b.example", &exact),
            ],
            10,
        );
        assert_eq!(out[0].snippet.chars().count(), 801);
        assert!(out[0].snippet.ends_with('…'));
        assert_eq!(
            out[0].snippet.chars().take(800).collect::<String>(),
            "字".repeat(800)
        );
        assert_eq!(out[1].snippet.chars().count(), 800);
        assert!(!out[1].snippet.ends_with('…'));
    }

    #[test]
    fn finalize_preserves_paragraph_breaks_and_normalizes_inline_whitespace() {
        let items = vec![
            item(
                "  Multi\n line  title ",
                "https://p.example/1",
                "  First   paragraph\twith   spaces.  \n\n\n  Second   paragraph.  \n",
            ),
            item(
                "t",
                "https://p.example/2",
                "line one\r\n  line two  \r\n\r\npara two",
            ),
            item("only ws", "https://p.example/3", " \n\t\n "),
        ];
        let out = finalize(items, 10);
        assert_eq!(out[0].title, "Multi line title");
        assert_eq!(
            out[0].snippet,
            "First paragraph with spaces.\n\nSecond paragraph."
        );
        assert_eq!(out[1].snippet, "line one\nline two\n\npara two");
        assert_eq!(out[2].snippet, "");
    }

    #[test]
    fn parallel_parse_then_finalize_preserves_paragraph_breaks() {
        let body = r#"{"results":[
            {"url":"https://parallel.example/result","title":"  Parallel   Title ","excerpts":[" First  excerpt. ","  ","Second   excerpt. "]}
        ]}"#;
        let items = parse_items("parallel", body);
        assert_eq!(items[0].snippet, "First  excerpt.\n\nSecond   excerpt.");
        let out = finalize(items, 10);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].title, "Parallel Title");
        assert_eq!(out[0].snippet, "First excerpt.\n\nSecond excerpt.");
    }

    // ── P2-2 / P2-3 / P3-1 / P3-3 / P3-5 加固 ──

    #[test]
    fn decode_html_entities_window_boundaries() {
        assert_eq!(decode_html_entities("a &amp; b"), "a & b");
        assert_eq!(decode_html_entities("&#x27; &#39;"), "' '");
        assert_eq!(decode_html_entities("&amp"), "&amp");
        assert_eq!(decode_html_entities("&unknown;"), "&unknown;");
        assert_eq!(decode_html_entities("a&"), "a&");
        // 实体长于窗口：原样保留
        let too_long = format!("&{};", "a".repeat(16));
        assert_eq!(decode_html_entities(&too_long), too_long);
        // 同一串内连续实体都解码
        assert_eq!(decode_html_entities("&nbsp;&nbsp;"), "  ");
    }

    #[test]
    fn decode_html_entities_long_ampersand_run_is_fast_and_unchanged() {
        let input = "&".repeat(10_000);
        let started = std::time::Instant::now();
        let out = decode_html_entities(&input);
        let elapsed = started.elapsed();
        assert_eq!(out, input);
        assert!(
            elapsed < Duration::from_secs(1),
            "解码 1 万个 & 耗时 {elapsed:?}"
        );

        let repeated = "&amp;".repeat(2_000);
        assert_eq!(decode_html_entities(&repeated), "&".repeat(2_000));
    }

    #[test]
    fn decode_body_bytes_handles_utf8_bom_and_gb18030_fallback() {
        assert_eq!(decode_body_bytes(b"\xEF\xBB\xBFhello"), "hello");
        let (encoded, _, had_errors) = encoding_rs::GB18030.encode("中文测试");
        assert!(!had_errors);
        assert!(std::str::from_utf8(&encoded).is_err());
        assert_eq!(decode_body_bytes(&encoded), "中文测试");
    }

    #[test]
    fn check_body_limit_enforces_10mb_cap() {
        assert!(check_body_limit(0, None).is_ok());
        assert!(check_body_limit(MAX_RESPONSE_BODY_BYTES, None).is_ok());
        assert!(
            check_body_limit(0, Some(MAX_RESPONSE_BODY_BYTES as u64)).is_ok(),
            "Content-Length 恰好 10MB 应允许"
        );
        let err = check_body_limit(0, Some(MAX_RESPONSE_BODY_BYTES as u64 + 1))
            .expect_err("Content-Length 超限应报错");
        assert_eq!(err, "响应体过大（上限 10MB）");
        let err2 =
            check_body_limit(MAX_RESPONSE_BODY_BYTES + 1, None).expect_err("累计读取超限应报错");
        assert_eq!(err2, "响应体过大（上限 10MB）");
    }

    #[test]
    fn same_origin_requires_scheme_host_and_port() {
        let base = reqwest::Url::parse("https://api.exa.ai/search").expect("url");
        let same = reqwest::Url::parse("https://api.exa.ai/other?x=1").expect("url");
        assert!(same_origin(&base, &same));
        let default_port = reqwest::Url::parse("https://api.exa.ai:443/other").expect("url");
        assert!(same_origin(&base, &default_port));
        assert!(!same_origin(
            &base,
            &reqwest::Url::parse("https://evil.example/search").expect("url")
        ));
        assert!(!same_origin(
            &base,
            &reqwest::Url::parse("https://a.api.exa.ai/search").expect("url")
        ));
        assert!(!same_origin(
            &base,
            &reqwest::Url::parse("http://api.exa.ai/search").expect("url")
        ));
        assert!(!same_origin(
            &base,
            &reqwest::Url::parse("https://api.exa.ai:8443/search").expect("url")
        ));
        let http_base = reqwest::Url::parse("http://api.exa.ai/search").expect("url");
        let http_80 = reqwest::Url::parse("http://api.exa.ai:80/other").expect("url");
        assert!(same_origin(&http_base, &http_80));
    }

    #[test]
    fn request_spec_debug_masks_sensitive_headers() {
        let exa = format!("{:?}", spec_for("exa", "q"));
        assert!(exa.contains("x-api-key"), "{exa}");
        assert!(exa.contains("***"), "{exa}");
        assert!(!exa.contains("sk-test-key"), "{exa}");
        assert!(exa.contains("application/json"), "{exa}");

        let zhipu = format!("{:?}", spec_for("zhipu", "q"));
        assert!(zhipu.contains("Authorization"), "{zhipu}");
        assert!(zhipu.contains("***"), "{zhipu}");
        assert!(!zhipu.contains("sk-test-key"), "{zhipu}");

        let custom = RequestSpec {
            method: "GET".to_string(),
            url: "https://x.example".to_string(),
            headers: vec![
                (
                    "Proxy-Authorization".to_string(),
                    "Basic secret".to_string(),
                ),
                ("X-Api-Key".to_string(), "plain-key".to_string()),
                ("Accept".to_string(), "application/json".to_string()),
            ],
            body: None,
        };
        let dbg = format!("{custom:?}");
        assert!(dbg.contains("\"Proxy-Authorization\", \"***\""), "{dbg}");
        assert!(dbg.contains("\"X-Api-Key\", \"***\""), "{dbg}");
        assert!(dbg.contains("\"Accept\", \"application/json\""), "{dbg}");
        assert!(!dbg.contains("secret"), "{dbg}");
        assert!(!dbg.contains("plain-key"), "{dbg}");
    }

    #[test]
    fn validate_query_enforces_trim_and_length_limit() {
        assert_eq!(validate_query("  rust  ").expect("应通过"), "rust");
        let empty = validate_query("   ").expect_err("空白应报错");
        assert_eq!(empty, "搜索关键词不能为空");

        let exact = "a".repeat(MAX_QUERY_CHARS);
        let padded = format!("  {exact}  ");
        assert_eq!(
            validate_query(&padded).expect("trim 后 1000 字应通过"),
            exact
        );

        let over = "字".repeat(MAX_QUERY_CHARS + 1);
        let err = validate_query(&over).expect_err("1001 字应报错");
        assert_eq!(err, "搜索词过长（最多 1000 字）");
    }

    #[test]
    fn bocha_missing_code_without_webpages_is_rejected() {
        let err = parse_response("bocha", r#"{"msg":"invalid key"}"#)
            .expect_err("code 缺失且无 data.webPages 应报错");
        assert_eq!(err, "bocha 响应缺少 code");

        let err_null = parse_response("bocha", r#"{"code":null,"msg":"x"}"#)
            .expect_err("code=null 且无 data.webPages 应报错");
        assert_eq!(err_null, "bocha 响应缺少 code");

        let ok = parse_items(
            "bocha",
            r#"{"data":{"webPages":{"value":[{"name":"N","url":"https://b.example","snippet":"S"}]}}}"#,
        );
        assert_eq!(ok.len(), 1);
    }

    #[test]
    fn querit_missing_error_code_without_results_is_rejected() {
        let err = parse_response("querit", r#"{"msg":"invalid key"}"#)
            .expect_err("error_code 缺失且无 results 应报错");
        assert_eq!(err, "querit 响应缺少 error_code");

        let err_null = parse_response("querit", r#"{"error_code":null}"#)
            .expect_err("error_code=null 且无 results 应报错");
        assert_eq!(err_null, "querit 响应缺少 error_code");

        let ok = parse_items(
            "querit",
            r#"{"results":{"result":[{"title":"T","url":"https://q.example","snippet":"S"}]}}"#,
        );
        assert_eq!(ok.len(), 1);
    }
}
