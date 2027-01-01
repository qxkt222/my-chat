//! gateway::proxy — 本地 HTTP/1.1 反代（F10）+ 连接分发（HTTP / WS 升级 / 预检）。监听 `127.0.0.1:<gwPort>`；对外 base=`http://127.0.0.1:<gwPort>/g/<gwNonce>`：
//! - 非 `/g/<nonce>/…` 前缀 → 404（常量时间比较）；`/g/<nonce>/api/<rest>` → 上游 `http://127.0.0.1:<dshPort>/api/<rest>`；
//! - 转发重写：`Host=127.0.0.1:<dshPort>`、删 `Origin/Sec-Fetch-*/Referer/Cookie`、加 `Cookie: <内存 cookie>`、`Connection: close`；
//! - 上游 401 → 重换 cookie（单飞）重放一次 → 仍 401 上报 `kernel://auth-failed`；上游不可达 → `503 {"error":"kernel_starting"}` + `Retry-After: 1`；
//! - CORS：echo 允许的 Origin（`http://tauri.localhost`、`https://tauri.localhost`、`tauri://localhost`；dev 构建加 `http://localhost:1420`），无 `Allow-Credentials`；
//! - `OPTIONS` 预检 → 204 + `Access-Control-Allow-Methods/Headers/Max-Age`；请求体上限 `MAX_BODY = 300 MiB`（超限 413）。
//! 实现说明（W3 骨架）：为不引入新 crate（FREEZE §10.3），这里用 tokio 原生 TCP 手写 HTTP/1.1 报文解析/改写（不依赖 hyper server）；请求/响应体整段缓冲（≤300MiB），
//! 每个客户端连接处理一次请求后 `Connection: close` 关闭；上游每请求新建一条连接。覆盖 WebView `fetch` 与 DSH 服务器实际使用的报文形态（Content-Length / chunked / close-delimited）。

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::ws;
use super::Gateway;

/// 请求/响应体上限：300 MiB（与 DSH `maxRequestBodyBytes` 默认对齐，F10）。
pub const MAX_BODY: usize = 300 * 1024 * 1024;
/// 请求/响应头总大小上限。
pub const MAX_HEAD: usize = 64 * 1024;
/// 连上游超时。
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// 读客户端请求头超时。
const CLIENT_HEAD_TIMEOUT: Duration = Duration::from_secs(30);
/// 上游一次请求的总超时（含响应体）。
const UPSTREAM_IO_TIMEOUT: Duration = Duration::from_secs(300);

/// 允许的 WebView Origin（生产）；dev 构建追加 `http://localhost:1420`。
pub fn allowed_origins(dev_origins: bool) -> Vec<&'static str> {
    let mut v = vec![
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ];
    if dev_origins {
        v.push("http://localhost:1420");
    }
    v
}

/// Origin 是否在允许列表内。
#[must_use]
pub fn is_allowed_origin(origin: &str, dev_origins: bool) -> bool {
    allowed_origins(dev_origins).contains(&origin)
}

/// 常量时间字节比较（nonce 前缀校验，避免计时侧信道）。
#[must_use]
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// 校验 `/g/<nonce>` 前缀（常量时间），返回前缀之后的路径（如 `/api/session/list`）。
#[must_use]
pub fn strip_gateway_prefix<'a>(path: &'a str, nonce: &str) -> Option<&'a str> {
    let prefix = format!("/g/{nonce}");
    if path.len() < prefix.len() {
        return None;
    }
    let (head, rest) = path.split_at(prefix.len());
    // 前缀后必须是路径分隔符或结尾（防 `/g/<nonce>` 被当作更长 nonce 的前缀）
    if !rest.is_empty() && !rest.starts_with('/') {
        return None;
    }
    if constant_time_eq(head.as_bytes(), prefix.as_bytes()) {
        Some(rest)
    } else {
        None
    }
}

/// 状态码原因短语。
#[must_use]
pub fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        302 => "Found",
        303 => "See Other",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        416 => "Range Not Satisfiable",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Status",
    }
}

/// 构造好的原始 HTTP 响应（供直接写回客户端 / 单测）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl RawResponse {
    #[must_use]
    pub fn empty(status: u16) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body: Vec::new(),
        }
    }

    #[must_use]
    pub fn json(status: u16, value: &serde_json::Value) -> Self {
        Self {
            status,
            headers: vec![(
                "content-type".to_string(),
                "application/json; charset=utf-8".to_string(),
            )],
            body: serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec()),
        }
    }

    #[must_use]
    pub fn text(status: u16, msg: &str) -> Self {
        Self {
            status,
            headers: vec![(
                "content-type".to_string(),
                "text/plain; charset=utf-8".to_string(),
            )],
            body: msg.as_bytes().to_vec(),
        }
    }

    #[must_use]
    pub fn header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_string(), value.to_string()));
        self
    }

    /// 若 `origin` 存在（已校验为允许的 Origin）则附 CORS 头（echo，无 Allow-Credentials）。
    #[must_use]
    pub fn with_cors(mut self, origin: Option<&str>) -> Self {
        if let Some(o) = origin {
            self.headers
                .push(("access-control-allow-origin".to_string(), o.to_string()));
            self.headers
                .push(("vary".to_string(), "Origin".to_string()));
        }
        self
    }

    /// 序列化为 HTTP/1.1 报文（`Connection: close`；自动 `content-length`）。
    #[must_use]
    pub fn serialize(&self) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 {} {}\r\n",
            self.status,
            reason_phrase(self.status)
        );
        for (k, v) in &self.headers {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
        out.push_str(&format!("content-length: {}\r\n", self.body.len()));
        out.push_str("connection: close\r\n\r\n");
        let mut bytes = out.into_bytes();
        bytes.extend_from_slice(&self.body);
        bytes
    }
}

/// 上游返回的完整响应。
#[derive(Debug, Clone)]
pub struct UpstreamResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// 解析后的 HTTP 头。
#[derive(Debug, Clone)]
pub struct HttpHead {
    pub first_line: String,
    pub headers: Vec<(String, String)>,
}

/// 找到 `\r\n\r\n` 结束位置（返回头总长，含空行）。
#[must_use]
pub fn find_head_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| p + 4)
}

fn find_crlf(buf: &[u8], from: usize) -> Option<usize> {
    if from >= buf.len() {
        return None;
    }
    buf[from..]
        .windows(2)
        .position(|w| w == b"\r\n")
        .map(|p| p + from)
}

/// 解析 HTTP 头块（请求或响应）。
pub fn parse_head(bytes: &[u8]) -> Result<HttpHead, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "HTTP 头不是合法 UTF-8".to_string())?;
    let mut lines = text.split("\r\n");
    let first_line = lines.next().unwrap_or_default().trim().to_string();
    if first_line.is_empty() {
        return Err("缺少起始行".to_string());
    }
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(format!("非法头行: {line}"));
        };
        let name = name.trim();
        if name.is_empty() {
            return Err("空头名".to_string());
        }
        headers.push((name.to_string(), value.trim().to_string()));
    }
    Ok(HttpHead {
        first_line,
        headers,
    })
}

/// 大小写不敏感取第一个头值。
#[must_use]
pub fn header_get<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

/// 检查 chunked 体是否完整，完整时返回总字节数（含结尾 `0\r\n…\r\n`）。
///
/// `Ok(None)` = 数据还不够，需要继续读。
pub fn chunked_complete(raw: &[u8]) -> Result<Option<usize>, String> {
    let mut pos = 0usize;
    loop {
        let Some(line_end) = find_crlf(raw, pos) else {
            return Ok(None);
        };
        let size_line =
            std::str::from_utf8(&raw[pos..line_end]).map_err(|_| "chunk 大小行非法".to_string())?;
        let size_token = size_line.split(';').next().unwrap_or_default().trim();
        let size = usize::from_str_radix(size_token, 16)
            .map_err(|_| format!("chunk 大小非法: {size_token}"))?;
        pos = line_end + 2;
        if size == 0 {
            // trailer：若干行 + 空行
            loop {
                let Some(e) = find_crlf(raw, pos) else {
                    return Ok(None);
                };
                if e == pos {
                    return Ok(Some(pos + 2));
                }
                pos = e + 2;
            }
        }
        let need = pos
            .checked_add(size)
            .and_then(|v| v.checked_add(2))
            .ok_or_else(|| "chunk 过大".to_string())?;
        if raw.len() < need {
            return Ok(None);
        }
        pos = need;
    }
}

/// 解码 chunked 体（输入必须是 [`chunked_complete`] 确认完整的字节）。
pub fn decode_chunked(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    loop {
        let Some(line_end) = find_crlf(raw, pos) else {
            return Err("chunked 体不完整".to_string());
        };
        let size_line =
            std::str::from_utf8(&raw[pos..line_end]).map_err(|_| "chunk 大小行非法".to_string())?;
        let size_token = size_line.split(';').next().unwrap_or_default().trim();
        let size = usize::from_str_radix(size_token, 16)
            .map_err(|_| format!("chunk 大小非法: {size_token}"))?;
        pos = line_end + 2;
        if size == 0 {
            return Ok(out);
        }
        if raw.len() < pos + size + 2 {
            return Err("chunked 体不完整".to_string());
        }
        out.extend_from_slice(&raw[pos..pos + size]);
        pos += size + 2;
    }
}

/// 构造发往上游的请求头（F10 重写规则）。
///
/// `body_len` 只在非 chunked 时用于 `content-length`；`had_length` 表示原请求是否带
/// 过 `content-length`/`transfer-encoding`（决定空体 POST 是否补 `content-length: 0`）。
#[must_use]
pub fn build_upstream_head(
    method: &str,
    target: &str,
    incoming: &[(String, String)],
    dsh_port: u16,
    cookie: &str,
    body_is_chunked: bool,
    body_len: usize,
    had_length: bool,
) -> Vec<u8> {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(512);
    let _ = write!(out, "{method} {target} HTTP/1.1\r\n");
    for (name, value) in incoming {
        let lower = name.to_ascii_lowercase();
        let drop = matches!(
            lower.as_str(),
            "host"
                | "origin"
                | "cookie"
                | "referer"
                | "sec-fetch-site"
                | "sec-fetch-mode"
                | "sec-fetch-dest"
                | "connection"
                | "keep-alive"
                | "proxy-connection"
                | "transfer-encoding"
                | "content-length"
                | "upgrade"
                | "te"
                | "trailer"
        ) || lower.starts_with("sec-websocket-");
        if !drop {
            let _ = write!(out, "{name}: {value}\r\n");
        }
    }
    let _ = write!(out, "host: 127.0.0.1:{dsh_port}\r\n");
    let _ = write!(out, "cookie: {cookie}\r\n");
    let _ = write!(out, "connection: close\r\n");
    if body_is_chunked {
        out.push_str("transfer-encoding: chunked\r\n");
    } else if had_length || body_len > 0 || !matches!(method, "GET" | "HEAD" | "OPTIONS") {
        let _ = write!(out, "content-length: {body_len}\r\n");
    }
    out.push_str("\r\n");
    out.into_bytes()
}

/// 把上游响应改写为发回客户端的报文（剥离 hop-by-hop 头、重算 content-length、加 CORS）。
#[must_use]
pub fn client_response_bytes(
    method: &str,
    resp: &UpstreamResponse,
    cors_origin: Option<&str>,
) -> Vec<u8> {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(512);
    let _ = write!(
        out,
        "HTTP/1.1 {} {}\r\n",
        resp.status,
        reason_phrase(resp.status)
    );
    for (k, v) in &resp.headers {
        let lower = k.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection"
                | "keep-alive"
                | "transfer-encoding"
                | "content-length"
                | "upgrade"
                | "proxy-connection"
                | "trailer"
        ) {
            continue;
        }
        let _ = write!(out, "{k}: {v}\r\n");
    }
    let _ = write!(out, "content-length: {}\r\n", resp.body.len());
    out.push_str("connection: close\r\n");
    if let Some(o) = cors_origin {
        let _ = write!(out, "access-control-allow-origin: {o}\r\nvary: Origin\r\n");
    }
    out.push_str("\r\n");
    let mut bytes = out.into_bytes();
    if !method.eq_ignore_ascii_case("HEAD") {
        bytes.extend_from_slice(&resp.body);
    }
    bytes
}

// ── 读客户端请求 ──────────────────────────────────────────────

/// 读满 HTTP 头（至 `\r\n\r\n`），返回头长。多读到的字节留在 `buf`。
async fn read_head(stream: &mut TcpStream, buf: &mut Vec<u8>) -> Result<usize, String> {
    loop {
        if let Some(end) = find_head_end(buf) {
            return Ok(end);
        }
        if buf.len() > MAX_HEAD {
            return Err("HTTP 头过大".to_string());
        }
        let mut tmp = [0u8; 8192];
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|e| format!("读请求失败: {e}"))?;
        if n == 0 {
            return Err("连接在请求头结束前关闭".to_string());
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

// ── 上游收发 ──────────────────────────────────────────────────

enum UpstreamError {
    Connect(String),
    Io(String),
}

async fn send_upstream(
    dsh_port: u16,
    request_bytes: &[u8],
    method: &str,
) -> Result<UpstreamResponse, UpstreamError> {
    let connect = tokio::time::timeout(
        UPSTREAM_CONNECT_TIMEOUT,
        TcpStream::connect(("127.0.0.1", dsh_port)),
    )
    .await;
    let mut upstream = match connect {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return Err(UpstreamError::Connect(e.to_string())),
        Err(_) => return Err(UpstreamError::Connect("连接超时".to_string())),
    };
    let _ = upstream.set_nodelay(true);
    let exchange = async {
        upstream
            .write_all(request_bytes)
            .await
            .map_err(|e| UpstreamError::Io(format!("写上游失败: {e}")))?;
        upstream
            .flush()
            .await
            .map_err(|e| UpstreamError::Io(format!("flush 上游失败: {e}")))?;
        let mut buf: Vec<u8> = Vec::new();
        read_upstream_response(&mut upstream, &mut buf, method).await
    };
    match tokio::time::timeout(UPSTREAM_IO_TIMEOUT, exchange).await {
        Ok(r) => r,
        Err(_) => Err(UpstreamError::Io("上游响应超时".to_string())),
    }
}

async fn read_upstream_response(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
    method: &str,
) -> Result<UpstreamResponse, UpstreamError> {
    let head_end = read_head(stream, buf).await.map_err(UpstreamError::Io)?;
    let head = parse_head(&buf[..head_end]).map_err(UpstreamError::Io)?;
    let mut parts = head.first_line.split_whitespace();
    let _version = parts.next().unwrap_or_default();
    let status: u16 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| UpstreamError::Io(format!("上游状态行非法: {}", head.first_line)))?;
    let headers = head.headers;
    let mut leftover = buf[head_end..].to_vec();
    let is_head = method.eq_ignore_ascii_case("HEAD");
    if is_head || status == 204 || status == 304 || (100..200).contains(&status) {
        return Ok(UpstreamResponse {
            status,
            headers,
            body: Vec::new(),
        });
    }
    let te = header_get(&headers, "transfer-encoding").map(str::to_ascii_lowercase);
    let body_is_chunked = te.is_some_and(|v| v.contains("chunked"));
    let cl: Option<usize> =
        header_get(&headers, "content-length").and_then(|v| v.trim().parse().ok());
    let payload: Vec<u8>;
    if body_is_chunked {
        loop {
            if let Some(total) = chunked_complete(&leftover).map_err(UpstreamError::Io)? {
                leftover.truncate(total);
                payload = decode_chunked(&leftover).map_err(UpstreamError::Io)?;
                break;
            }
            if leftover.len() > MAX_BODY {
                return Err(UpstreamError::Io("上游响应过大".to_string()));
            }
            let mut tmp = [0u8; 32 * 1024];
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|e| UpstreamError::Io(e.to_string()))?;
            if n == 0 {
                return Err(UpstreamError::Io(
                    "上游 chunked 响应未结束连接已关闭".to_string(),
                ));
            }
            leftover.extend_from_slice(&tmp[..n]);
        }
    } else if let Some(len) = cl {
        if len > MAX_BODY {
            return Err(UpstreamError::Io("上游响应过大".to_string()));
        }
        while leftover.len() < len {
            let mut tmp = [0u8; 32 * 1024];
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|e| UpstreamError::Io(e.to_string()))?;
            if n == 0 {
                return Err(UpstreamError::Io("上游响应体未读完连接已关闭".to_string()));
            }
            leftover.extend_from_slice(&tmp[..n]);
        }
        leftover.truncate(len);
        payload = leftover;
    } else {
        // close-delimited：读到 EOF
        loop {
            if leftover.len() > MAX_BODY {
                return Err(UpstreamError::Io("上游响应过大".to_string()));
            }
            let mut tmp = [0u8; 32 * 1024];
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|e| UpstreamError::Io(e.to_string()))?;
            if n == 0 {
                break;
            }
            leftover.extend_from_slice(&tmp[..n]);
        }
        payload = leftover;
    }
    Ok(UpstreamResponse {
        status,
        headers,
        body: payload,
    })
}

// ── 分发 ──────────────────────────────────────────────────────

/// 预检（OPTIONS）：校验前缀与 Origin 后回 204 + CORS 预检头。
fn handle_preflight(gw: &Gateway, path: &str, origin: Option<&str>) -> RawResponse {
    let Some(rest) = strip_gateway_prefix(path, &gw.nonce) else {
        return RawResponse::json(404, &serde_json::json!({"error": "not_found"}));
    };
    if !rest.starts_with("/api/") {
        return RawResponse::json(404, &serde_json::json!({"error": "not_found"}));
    }
    let Some(o) = origin.filter(|o| is_allowed_origin(o, gw.dev_origins)) else {
        return RawResponse::text(403, "forbidden");
    };
    RawResponse::empty(204)
        .header("access-control-allow-methods", "GET,POST,OPTIONS")
        .header("access-control-allow-headers", "content-type,accept")
        .header("access-control-max-age", "600")
        .with_cors(Some(o))
}

async fn write_all_and_close(mut stream: TcpStream, bytes: &[u8]) {
    let _ = stream.write_all(bytes).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

/// 处理一条网关 TCP 连接（HTTP 请求 / 预检 / WS 升级）。
pub async fn handle_connection(gw: std::sync::Arc<Gateway>, mut stream: TcpStream) {
    let mut buf: Vec<u8> = Vec::new();
    let head_end =
        match tokio::time::timeout(CLIENT_HEAD_TIMEOUT, read_head(&mut stream, &mut buf)).await {
            Ok(Ok(end)) => end,
            Ok(Err(_)) | Err(_) => return,
        };
    let head = match parse_head(&buf[..head_end]) {
        Ok(h) => h,
        Err(_) => {
            write_all_and_close(stream, &RawResponse::text(400, "bad request").serialize()).await;
            return;
        }
    };
    let mut parts = head.first_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let target = parts.next().unwrap_or_default().to_string();
    let version = parts.next().unwrap_or_default().to_string();
    if method.is_empty() || target.is_empty() || !version.starts_with("HTTP/1.") {
        write_all_and_close(stream, &RawResponse::text(400, "bad request").serialize()).await;
        return;
    }
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), Some(q.to_string())),
        None => (target.clone(), None),
    };
    let origin = header_get(&head.headers, "origin").map(str::to_string);

    // 预检
    if method.eq_ignore_ascii_case("OPTIONS") {
        let resp = handle_preflight(&gw, &path, origin.as_deref());
        write_all_and_close(stream, &resp.serialize()).await;
        return;
    }

    // 前缀校验（非法 → 404，常量时间）
    let Some(rest) = strip_gateway_prefix(&path, &gw.nonce) else {
        write_all_and_close(
            stream,
            &RawResponse::json(404, &serde_json::json!({"error": "not_found"})).serialize(),
        )
        .await;
        return;
    };
    let rest = rest.to_string();
    let cors = origin
        .as_deref()
        .filter(|o| is_allowed_origin(o, gw.dev_origins));
    if origin.is_some() && cors.is_none() {
        write_all_and_close(stream, &RawResponse::text(403, "forbidden").serialize()).await;
        return;
    }

    // WS 升级（仅 /api/remote.mux）
    let wants_upgrade = header_get(&head.headers, "upgrade")
        .is_some_and(|v| v.to_ascii_lowercase().contains("websocket"));
    if wants_upgrade {
        if rest != "/api/remote.mux" {
            write_all_and_close(
                stream,
                &RawResponse::json(404, &serde_json::json!({"error": "not_found"})).serialize(),
            )
            .await;
            return;
        }
        let leftover = buf[head_end..].to_vec();
        let req = ws::WsUpgradeRequest {
            headers: head.headers,
            leftover,
        };
        ws::handle_upgrade(&gw, stream, &req, origin.as_deref()).await;
        return;
    }

    if !rest.starts_with("/api/") {
        write_all_and_close(
            stream,
            &RawResponse::json(404, &serde_json::json!({"error": "not_found"})).serialize(),
        )
        .await;
        return;
    }

    // 普通请求：读完请求体再转发（需要 401 重放，必须缓冲）。
    let te = header_get(&head.headers, "transfer-encoding").map(str::to_ascii_lowercase);
    let body_is_chunked = te.is_some_and(|v| v.contains("chunked"));
    let cl_raw = header_get(&head.headers, "content-length");
    let had_length = body_is_chunked || cl_raw.is_some();
    let content_length: Option<usize> = match cl_raw {
        Some(v) => match v.trim().parse::<usize>() {
            Ok(n) => Some(n),
            Err(_) => {
                write_all_and_close(
                    stream,
                    &RawResponse::text(400, "bad content-length").serialize(),
                )
                .await;
                return;
            }
        },
        None => None,
    };
    let mut leftover = buf[head_end..].to_vec();
    let body: Vec<u8> = if body_is_chunked {
        loop {
            match chunked_complete(&leftover) {
                Ok(Some(total)) => {
                    leftover.truncate(total);
                    break leftover;
                }
                Ok(None) => {
                    if leftover.len() > MAX_BODY {
                        write_all_and_close(
                            stream,
                            &RawResponse::json(
                                413,
                                &serde_json::json!({"error": "payload_too_large"}),
                            )
                            .with_cors(cors)
                            .serialize(),
                        )
                        .await;
                        return;
                    }
                    let mut tmp = [0u8; 32 * 1024];
                    match stream.read(&mut tmp).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => leftover.extend_from_slice(&tmp[..n]),
                    }
                }
                Err(_) => {
                    write_all_and_close(
                        stream,
                        &RawResponse::text(400, "bad chunked body").serialize(),
                    )
                    .await;
                    return;
                }
            }
        }
    } else if let Some(len) = content_length {
        if len > MAX_BODY {
            write_all_and_close(
                stream,
                &RawResponse::json(413, &serde_json::json!({"error": "payload_too_large"}))
                    .with_cors(cors)
                    .serialize(),
            )
            .await;
            return;
        }
        while leftover.len() < len {
            let mut tmp = [0u8; 32 * 1024];
            match stream.read(&mut tmp).await {
                Ok(0) | Err(_) => return,
                Ok(n) => leftover.extend_from_slice(&tmp[..n]),
            }
        }
        leftover.truncate(len);
        leftover
    } else {
        Vec::new()
    };

    forward(
        &gw,
        stream,
        ForwardParts {
            method,
            rest,
            query,
            headers: head.headers,
            body,
            body_is_chunked,
            had_length,
            cors: cors.map(str::to_string),
        },
    )
    .await;
}

/// `forward` 的输入（拥有所有权，便于 401 重放）。
struct ForwardParts {
    method: String,
    rest: String,
    query: Option<String>,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    body_is_chunked: bool,
    had_length: bool,
    cors: Option<String>,
}

async fn forward(gw: &Gateway, stream: TcpStream, parts: ForwardParts) {
    let cors = parts.cors.as_deref();
    let target = match &parts.query {
        Some(q) => format!("{}?{q}", parts.rest),
        None => parts.rest.clone(),
    };
    let Some(session) = gw.current_session() else {
        let resp = RawResponse::json(503, &serde_json::json!({"error": "kernel_starting"}))
            .header("retry-after", "1")
            .with_cors(cors);
        write_all_and_close(stream, &resp.serialize()).await;
        return;
    };

    let build = |cookie: &str| {
        let mut bytes = build_upstream_head(
            &parts.method,
            &target,
            &parts.headers,
            session.port,
            cookie,
            parts.body_is_chunked,
            parts.body.len(),
            parts.had_length,
        );
        bytes.extend_from_slice(&parts.body);
        bytes
    };

    let mut resp = match send_upstream(session.port, &build(&session.cookie), &parts.method).await {
        Ok(r) => r,
        Err(UpstreamError::Connect(e)) => {
            gw.push_log(&format!("[gateway] 上游不可达（503 kernel_starting）: {e}"));
            let resp = RawResponse::json(503, &serde_json::json!({"error": "kernel_starting"}))
                .header("retry-after", "1")
                .with_cors(cors);
            write_all_and_close(stream, &resp.serialize()).await;
            return;
        }
        Err(UpstreamError::Io(e)) => {
            gw.push_log(&format!("[gateway] 上游 IO 错误: {e}"));
            let resp = RawResponse::json(504, &serde_json::json!({"error": "kernel_timeout"}))
                .with_cors(cors);
            write_all_and_close(stream, &resp.serialize()).await;
            return;
        }
    };

    if resp.status == 401 {
        // 401 → 重换 cookie（单飞）→ 重放一次。
        if let Some(fresh) = super::refresh_cookie(gw, &session).await {
            match send_upstream(fresh.port, &build(&fresh.cookie), &parts.method).await {
                Ok(r) => resp = r,
                Err(UpstreamError::Connect(_)) => {
                    let resp =
                        RawResponse::json(503, &serde_json::json!({"error": "kernel_starting"}))
                            .header("retry-after", "1")
                            .with_cors(cors);
                    write_all_and_close(stream, &resp.serialize()).await;
                    return;
                }
                Err(UpstreamError::Io(_)) => {
                    let resp =
                        RawResponse::json(504, &serde_json::json!({"error": "kernel_timeout"}))
                            .with_cors(cors);
                    write_all_and_close(stream, &resp.serialize()).await;
                    return;
                }
            }
        }
        if resp.status == 401 {
            gw.report_auth_failed(session.generation);
        }
    }
    let bytes = client_response_bytes(&parts.method, &resp, cors);
    write_all_and_close(stream, &bytes).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn allowed_origins_match_f10() {
        assert!(is_allowed_origin("http://tauri.localhost", false));
        assert!(is_allowed_origin("https://tauri.localhost", false));
        assert!(is_allowed_origin("tauri://localhost", false));
        assert!(
            !is_allowed_origin("http://localhost:1420", false),
            "非 dev 构建不允许 dev origin"
        );
        assert!(is_allowed_origin("http://localhost:1420", true));
        assert!(!is_allowed_origin("http://evil.example", true));
        assert!(!is_allowed_origin("null", true));
        assert!(!is_allowed_origin("http://127.0.0.1:1420", true));
    }

    #[test]
    fn gateway_prefix_requires_exact_nonce() {
        let nonce = "abc_DEF-123";
        assert_eq!(
            strip_gateway_prefix("/g/abc_DEF-123/api/session/list", nonce),
            Some("/api/session/list")
        );
        assert_eq!(strip_gateway_prefix("/g/wrong/api/x", nonce), None);
        assert_eq!(
            strip_gateway_prefix("/g/abc_DEF-12/api/x", nonce),
            None,
            "短前缀不匹配"
        );
        assert_eq!(
            strip_gateway_prefix("/g/abc_DEF-1234/api/x", nonce),
            None,
            "长前缀不匹配"
        );
        assert_eq!(strip_gateway_prefix("/api/session/list", nonce), None);
        assert_eq!(strip_gateway_prefix("/g/", nonce), None);
    }

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn chunked_decoder_handles_single_multi_and_trailer() {
        let raw = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        assert_eq!(chunked_complete(raw).unwrap(), Some(raw.len()));
        assert_eq!(decode_chunked(raw).unwrap(), b"hello world");
        assert_eq!(chunked_complete(b"5\r\nhel").unwrap(), None);
        let with_trailer = b"3\r\nabc\r\n0\r\nx-t: 1\r\n\r\n";
        assert_eq!(
            chunked_complete(with_trailer).unwrap(),
            Some(with_trailer.len())
        );
        assert_eq!(decode_chunked(with_trailer).unwrap(), b"abc");
        let ext = b"3;name=v\r\nxyz\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(ext).unwrap(), b"xyz");
        assert!(chunked_complete(b"zz\r\n").is_err());
    }

    #[test]
    fn parse_head_splits_first_line_and_headers() {
        let head =
            b"POST /api/session/list HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n\r\n";
        let h = parse_head(head).unwrap();
        assert_eq!(h.first_line, "POST /api/session/list HTTP/1.1");
        assert_eq!(header_get(&h.headers, "host"), Some("x"));
        assert_eq!(
            header_get(&h.headers, "CONTENT-TYPE"),
            Some("application/json")
        );
        assert!(parse_head(b"\r\n\r\n").is_err());
        assert!(parse_head(b"GET / HTTP/1.1\r\nnocolon\r\n\r\n").is_err());
    }

    #[test]
    fn upstream_head_applies_f10_rewrites() {
        let incoming = vec![
            ("Host".to_string(), "127.0.0.1:5555".to_string()),
            ("Origin".to_string(), "http://tauri.localhost".to_string()),
            ("Sec-Fetch-Site".to_string(), "cross-site".to_string()),
            ("Sec-Fetch-Mode".to_string(), "cors".to_string()),
            ("Sec-Fetch-Dest".to_string(), "empty".to_string()),
            ("Referer".to_string(), "http://tauri.localhost/".to_string()),
            ("Cookie".to_string(), "evil=1".to_string()),
            ("Content-Type".to_string(), "application/json".to_string()),
            ("Content-Length".to_string(), "2".to_string()),
            ("Accept".to_string(), "application/json".to_string()),
        ];
        let head = String::from_utf8(build_upstream_head(
            "POST",
            "/api/session/list",
            &incoming,
            4321,
            "dsh-auth-k=v1.sig",
            false,
            2,
            true,
        ))
        .unwrap();
        let lower = head.to_ascii_lowercase();
        assert!(head.starts_with("POST /api/session/list HTTP/1.1\r\n"));
        assert!(lower.contains("host: 127.0.0.1:4321\r\n"));
        assert!(lower.contains("cookie: dsh-auth-k=v1.sig\r\n"));
        assert!(lower.contains("connection: close\r\n"));
        assert!(lower.contains("content-length: 2\r\n"));
        assert!(lower.contains("content-type: application/json\r\n"));
        assert!(lower.contains("accept: application/json\r\n"));
        for banned in ["origin:", "sec-fetch-", "referer:", "evil=1"] {
            assert!(!lower.contains(banned), "不得转发 {banned}:\n{head}");
        }
    }

    #[test]
    fn client_response_strips_hop_by_hop_and_adds_cors() {
        let resp = UpstreamResponse {
            status: 200,
            headers: vec![
                ("Content-Type".to_string(), "application/json".to_string()),
                ("Transfer-Encoding".to_string(), "chunked".to_string()),
                ("Connection".to_string(), "keep-alive".to_string()),
                ("X-Upstream".to_string(), "1".to_string()),
            ],
            body: b"{\"ok\":true}".to_vec(),
        };
        let bytes = client_response_bytes("POST", &resp, Some("http://tauri.localhost"));
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(text.to_ascii_lowercase().contains("x-upstream: 1\r\n"));
        assert!(text.contains("content-length: 11\r\n"));
        assert!(text.contains("access-control-allow-origin: http://tauri.localhost\r\n"));
        assert!(text.contains("vary: Origin\r\n"));
        assert!(!text.to_ascii_lowercase().contains("transfer-encoding"));
        assert!(!text.contains("allow-credentials"));
        assert!(text.ends_with("\r\n\r\n{\"ok\":true}"));
        // 无 Origin：不加 CORS
        let no_cors = String::from_utf8(client_response_bytes("POST", &resp, None)).unwrap();
        assert!(!no_cors.contains("access-control-allow-origin"));
    }

    #[test]
    fn preflight_and_404_and_403_logic() {
        let base = std::env::temp_dir().join(format!("my-chat-proxy-pf-{}", std::process::id()));
        let gw = super::super::for_tests(crate::paths::Paths::new(base.clone()), "NONCE", None);
        let ok = handle_preflight(
            &gw,
            "/g/NONCE/api/session/list",
            Some("http://tauri.localhost"),
        );
        assert_eq!(ok.status, 204);
        assert!(ok
            .headers
            .iter()
            .any(|(k, v)| k == "access-control-allow-origin" && v == "http://tauri.localhost"));
        assert!(ok
            .headers
            .iter()
            .any(|(k, v)| k == "access-control-allow-methods" && v.contains("POST")));
        assert!(ok
            .headers
            .iter()
            .any(|(k, v)| k == "access-control-allow-headers" && v.contains("content-type")));
        assert!(ok
            .headers
            .iter()
            .any(|(k, v)| k == "access-control-max-age" && v == "600"));
        assert_eq!(
            handle_preflight(
                &gw,
                "/g/WRONG/api/session/list",
                Some("http://tauri.localhost")
            )
            .status,
            404
        );
        assert_eq!(
            handle_preflight(&gw, "/g/NONCE/other", Some("http://tauri.localhost")).status,
            404
        );
        assert_eq!(
            handle_preflight(
                &gw,
                "/g/NONCE/api/session/list",
                Some("http://evil.example")
            )
            .status,
            403
        );
        assert_eq!(
            handle_preflight(&gw, "/g/NONCE/api/session/list", Some("null")).status,
            403
        );
    }

    // ── 端到端（进程内假上游 + 真实 TCP）────────────────────

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// 启一个假上游：对每个连接读请求头+CL 体，然后交给 `handler` 决定回什么。
    async fn fake_upstream(
        handler: impl Fn(String, Vec<u8>, usize) -> Vec<u8> + Send + Sync + 'static,
    ) -> (u16, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handler = Arc::new(handler);
        let join = tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = listener.accept().await else {
                    break;
                };
                let h = handler.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    // 读头
                    let head_end = loop {
                        if let Some(e) = find_head_end(&buf) {
                            break e;
                        }
                        let n = s.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    };
                    let head = parse_head(&buf[..head_end]).unwrap();
                    let cl = header_get(&head.headers, "content-length")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(0);
                    while buf.len() < head_end + cl {
                        let n = s.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let body = buf[head_end..head_end + cl.min(buf.len().saturating_sub(head_end))]
                        .to_vec();
                    let resp = h(
                        String::from_utf8_lossy(&buf[..head_end]).to_string(),
                        body,
                        0,
                    );
                    if resp == b"__CLOSE__" {
                        return;
                    }
                    let _ = s.write_all(&resp).await;
                    let _ = s.shutdown().await;
                });
            }
        });
        (port, join)
    }

    fn http_resp(status: u16, reason: &str, headers: &[(&str, &str)], body: &str) -> Vec<u8> {
        let mut out = format!("HTTP/1.1 {status} {reason}\r\n");
        for (k, v) in headers {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
        out.push_str(&format!("content-length: {}\r\n\r\n{body}", body.len()));
        out.into_bytes()
    }

    async fn client_roundtrip(gw: Arc<Gateway>, _port: u16, request: &[u8]) -> String {
        // 让网关在随机端口起服务
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let gw_port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                handle_connection(gw, stream).await;
            }
        });
        let mut c = TcpStream::connect(("127.0.0.1", gw_port)).await.unwrap();
        c.write_all(request).await.unwrap();
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), c.read_to_end(&mut out)).await;
        let _ = server.await;
        String::from_utf8_lossy(&out).to_string()
    }

    #[tokio::test]
    async fn proxy_forwards_rpc_strips_origin_injects_cookie_and_echoes_cors() {
        let seen = Arc::new(std::sync::Mutex::new(String::new()));
        let seen2 = seen.clone();
        let (up_port, _h) = fake_upstream(move |head, body, _| {
            *seen2.lock().unwrap() = format!("{head}||BODY={}", String::from_utf8_lossy(&body));
            http_resp(
                200,
                "OK",
                &[("content-type", "application/json")],
                r#"{"type":"server-response","result":{"ok":true}}"#,
            )
        })
        .await;
        let base = std::env::temp_dir().join(format!("my-chat-proxy-e2e-{}", std::process::id()));
        let gw = super::super::for_tests(
            crate::paths::Paths::new(base.clone()),
            "N1",
            Some(super::super::UpstreamSession {
                generation: 3,
                origin: format!("http://127.0.0.1:{up_port}"),
                port: up_port,
                token: "tok".into(),
                cookie: "dsh-auth-abc=v1.sig".into(),
            }),
        );
        let body = r#"{"type":"client-request","rpcId":"1","method":"session/list","payload":{"args":{}}}"#;
        let req = format!(
            "POST /g/N1/api/session/list?x=1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\nOrigin: http://tauri.localhost\r\nCookie: evil=1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let out = client_roundtrip(gw, up_port, req.as_bytes()).await;
        assert!(out.starts_with("HTTP/1.1 200 OK\r\n"), "{out}");
        assert!(
            out.contains("access-control-allow-origin: http://tauri.localhost\r\n"),
            "{out}"
        );
        assert!(
            out.contains(r#"{"type":"server-response","result":{"ok":true}}"#),
            "{out}"
        );
        let head = seen.lock().unwrap().clone();
        let lower = head.to_ascii_lowercase();
        assert!(
            head.starts_with("POST /api/session/list?x=1 HTTP/1.1\r\n"),
            "{head}"
        );
        assert!(
            lower.contains(&format!("host: 127.0.0.1:{up_port}\r\n")),
            "{head}"
        );
        assert!(lower.contains("cookie: dsh-auth-abc=v1.sig\r\n"), "{head}");
        assert!(!lower.contains("evil=1"), "{head}");
        assert!(!lower.contains("origin:"), "{head}");
        assert!(head.ends_with(&format!("||BODY={body}")), "{head}");
    }

    #[tokio::test]
    async fn proxy_hands_chunked_upstream_response_as_plain_body() {
        let (up_port, _h) = fake_upstream(|_head, _body, _| {
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"a\"\r\n4\r\n:123\r\n1\r\n}\r\n0\r\n\r\n".to_vec()
        })
        .await;
        let base = std::env::temp_dir().join(format!("my-chat-proxy-chunk-{}", std::process::id()));
        let gw = super::super::for_tests(
            crate::paths::Paths::new(base.clone()),
            "N2",
            Some(super::super::UpstreamSession {
                generation: 1,
                origin: format!("http://127.0.0.1:{up_port}"),
                port: up_port,
                token: "t".into(),
                cookie: "c".into(),
            }),
        );
        let req = "POST /g/N2/api/x/y HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}";
        let out = client_roundtrip(gw, up_port, req.as_bytes()).await;
        assert!(out.starts_with("HTTP/1.1 200 OK\r\n"), "{out}");
        assert!(out.contains("content-length: 9\r\n"), "{out}");
        assert!(out.ends_with("\r\n\r\n{\"a\":123}"), "{out}");
    }

    #[tokio::test]
    async fn proxy_retries_once_on_401_after_refreshing_cookie() {
        // 假上游：带旧 cookie 的请求一律 401；带新 cookie 的请求 200。
        // 同时假扮 DSH 认证端点（GET /?token=... → 303 + 新 cookie）。
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls2 = calls.clone();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let up_port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = listener.accept().await else {
                    break;
                };
                let c = calls2.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    loop {
                        let n = s.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if find_head_end(&buf).is_some() {
                            break;
                        }
                    }
                    let text = String::from_utf8_lossy(&buf).to_string();
                    if text.starts_with("GET /?token=fresh-token ") {
                        let _ = s.write_all(b"HTTP/1.1 303 See Other\r\nSet-Cookie: dsh-auth-abc=v1.NEW; Path=/; HttpOnly\r\nLocation: ./\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").await;
                        return;
                    }
                    c.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if text.contains("cookie: dsh-auth-abc=v1.NEW") {
                        let _ = s
                            .write_all(&http_resp(
                                200,
                                "OK",
                                &[("content-type", "application/json")],
                                r#"{"ok":true}"#,
                            ))
                            .await;
                    } else {
                        let _ = s
                            .write_all(&http_resp(
                                401,
                                "Unauthorized",
                                &[("content-type", "application/json")],
                                r#"{"error":"unauthorized"}"#,
                            ))
                            .await;
                    }
                });
            }
        });
        let base = std::env::temp_dir().join(format!("my-chat-proxy-401-{}", std::process::id()));
        let gw = super::super::for_tests(
            crate::paths::Paths::new(base.clone()),
            "N3",
            Some(super::super::UpstreamSession {
                generation: 2,
                origin: format!("http://127.0.0.1:{up_port}"),
                port: up_port,
                token: "fresh-token".into(),
                cookie: "dsh-auth-abc=v1.OLD".into(),
            }),
        );
        let req = "POST /g/N3/api/session/list HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}";
        let out = client_roundtrip(gw.clone(), up_port, req.as_bytes()).await;
        assert!(out.starts_with("HTTP/1.1 200 OK\r\n"), "{out}");
        assert!(out.ends_with(r#"{"ok":true}"#), "{out}");
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            2,
            "应只重放一次"
        );
        assert_eq!(
            gw.current_session().unwrap().cookie,
            "dsh-auth-abc=v1.NEW",
            "新 cookie 应写回内存会话"
        );
        server.abort();
    }

    #[tokio::test]
    async fn proxy_returns_503_kernel_starting_when_no_session_or_upstream_down() {
        let base = std::env::temp_dir().join(format!("my-chat-proxy-503-{}", std::process::id()));
        // 无会话
        let gw = super::super::for_tests(crate::paths::Paths::new(base.clone()), "N4", None);
        let req = "POST /g/N4/api/session/list HTTP/1.1\r\nHost: x\r\nOrigin: http://tauri.localhost\r\nContent-Length: 2\r\n\r\n{}";
        let out = client_roundtrip(gw, 1, req.as_bytes()).await;
        assert!(
            out.starts_with("HTTP/1.1 503 Service Unavailable\r\n"),
            "{out}"
        );
        assert!(out.contains("kernel_starting"), "{out}");
        assert!(out.contains("retry-after: 1"), "{out}");
        assert!(
            out.contains("access-control-allow-origin: http://tauri.localhost"),
            "{out}"
        );

        // 有会话但上游端口没人听
        let dead_port = {
            let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            l.local_addr().unwrap().port()
        };
        let gw2 = super::super::for_tests(
            crate::paths::Paths::new(base.clone()),
            "N5",
            Some(super::super::UpstreamSession {
                generation: 1,
                origin: format!("http://127.0.0.1:{dead_port}"),
                port: dead_port,
                token: "t".into(),
                cookie: "c".into(),
            }),
        );
        let out = client_roundtrip(
            gw2,
            dead_port,
            b"POST /g/N5/api/session/list HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}",
        )
        .await;
        assert!(
            out.starts_with("HTTP/1.1 503 Service Unavailable\r\n"),
            "{out}"
        );
        assert!(out.contains("kernel_starting"), "{out}");
    }

    #[tokio::test]
    async fn proxy_rejects_bad_prefix_bad_origin_and_oversized_body() {
        let base = std::env::temp_dir().join(format!("my-chat-proxy-rej-{}", std::process::id()));
        let gw = super::super::for_tests(crate::paths::Paths::new(base.clone()), "GOOD", None);
        let out = client_roundtrip(
            gw.clone(),
            1,
            b"POST /g/WRONG/api/session/list HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}",
        )
        .await;
        assert!(out.starts_with("HTTP/1.1 404 Not Found\r\n"), "{out}");
        let out = client_roundtrip(gw.clone(), 1, b"POST /g/GOOD/api/session/list HTTP/1.1\r\nHost: x\r\nOrigin: http://evil.example\r\nContent-Length: 2\r\n\r\n{}").await;
        assert!(out.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{out}");
        let out = client_roundtrip(
            gw.clone(),
            1,
            b"POST /g/GOOD/not-api HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n",
        )
        .await;
        assert!(out.starts_with("HTTP/1.1 404 Not Found\r\n"), "{out}");
        // Content-Length 超限直接 413（不真读 300MiB）
        let out = client_roundtrip(
            gw,
            1,
            format!(
                "POST /g/GOOD/api/x/y HTTP/1.1\r\nHost: x\r\nContent-Length: {}\r\n\r\n",
                MAX_BODY + 1
            )
            .as_bytes(),
        )
        .await;
        assert!(
            out.starts_with("HTTP/1.1 413 Payload Too Large\r\n"),
            "{out}"
        );
    }

    #[tokio::test]
    async fn proxy_preflight_over_tcp() {
        let base = std::env::temp_dir().join(format!("my-chat-proxy-opt-{}", std::process::id()));
        let gw = super::super::for_tests(crate::paths::Paths::new(base.clone()), "PF", None);
        let out = client_roundtrip(gw, 1, b"OPTIONS /g/PF/api/session/list HTTP/1.1\r\nHost: x\r\nOrigin: http://tauri.localhost\r\nAccess-Control-Request-Method: POST\r\n\r\n").await;
        assert!(out.starts_with("HTTP/1.1 204 No Content\r\n"), "{out}");
        assert!(
            out.contains("access-control-allow-origin: http://tauri.localhost\r\n"),
            "{out}"
        );
        assert!(
            out.contains("access-control-allow-methods: GET,POST,OPTIONS\r\n"),
            "{out}"
        );
        assert!(
            out.contains("access-control-allow-headers: content-type,accept\r\n"),
            "{out}"
        );
        assert!(out.contains("access-control-max-age: 600\r\n"), "{out}");
    }
}
