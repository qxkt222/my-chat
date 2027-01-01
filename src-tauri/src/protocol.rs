//! protocol.rs — Tauri 自定义协议 `mcmedia://` / `mcplugin://`（FR-MEDIA-1 / F15 / S10）。
//!
//! `mcmedia://`（只读，GET/HEAD，支持单段 Range → 206）：
//! - `mcmedia://files/<rel>`：`<rel>` 相对 `v6\files`，**只允许** `media/**` 与 `generated/**`
//!   （即 `v6\files\media\**`、`v6\files\generated\**`；`gallery` 不单独放行，它落在 media 下）。
//! - `mcmedia://library/<n>/<rel>`：`<n>` 为库根序号（见 [`discover_library_roots`]），`<rel>`
//!   相对该根；或 `mcmedia://library?path=<percent-encoded 绝对路径>`（同样必须在库根内）。
//! - 库根来自 `mychat_music` / `mychat_video` 域的 `libraryRoots`（`STORAGE_ROOT` 下的 JSON；
//!   W6-E 落地前的容错读取见 [`discover_library_roots`]）。
//! - 规范化后前缀匹配；拒绝 `..`、UNC、盘符相对路径、符号链接/目录联接逃逸。
//!
//! `mcplugin://<id>/<path>`（只读，GET/HEAD）：服务 `v6\files\plugins\<id>\<path>`，防路径逃逸。
//! 附 `Access-Control-Allow-Origin: *`，便于 opaque-origin 的 v3 沙箱 iframe 做 ESM `import()`。
//!
//! WebView2 上自定义协议会被 wry 映射成 `http://mcmedia.localhost/<host>/<path>`，再还原为
//! `mcmedia://localhost/<host>/<path>` 交给处理器；[`parse_custom_uri`] 对
//! `{scheme}://localhost/<host>/<path>`（还原后）、`http(s)://{scheme}.localhost/<host>/<path>`
//! （还原前）与 `{scheme}://<host>/<path>`（直连）三种形态产出同一结果。

use std::path::{Path, PathBuf};

use serde_json::Value;
use tauri::http::{header, Method, Request, Response, StatusCode};

use crate::guard::{lexical_normalize, resolve_via_existing_ancestor, strip_verbatim};
use crate::paths::Paths;

/// 媒体协议名。
pub const MCMEDIA_SCHEME: &str = "mcmedia";
/// 插件协议名。
pub const MCPLUGIN_SCHEME: &str = "mcplugin";
/// `mcmedia://files/...` 下允许的顶层子目录（相对 `v6\files`）。
pub const MEDIA_ALLOWED_SUBDIRS: [&str; 2] = ["media", "generated"];
/// 库根发现时单文件读取上限（超过忽略）。
const MAX_LIBRARY_JSON_BYTES: u64 = 8 * 1024 * 1024;
/// 库根目录 JSON 扫描深度上限。
const MAX_LIBRARY_SCAN_DEPTH: usize = 3;

/// 解析后的自定义协议目标。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomTarget {
    /// 虚拟主机：`files` / `library`（mcmedia）或插件 id（mcplugin）。
    pub host: String,
    /// 已 percent-decode、去掉开头 `/`、以 `/` 分隔的路径（可空）。
    pub path: String,
    /// 原始 query（未解码）。
    pub query: Option<String>,
}

/// 百分号解码（非法 `%` 序列原样保留；非 UTF-8 以替换字符兜底）。
#[must_use]
pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn authority_ok(authority: &str) -> bool {
    !authority.is_empty()
        && authority != "."
        && authority != ".."
        && authority.len() <= 128
        && !authority.contains('@')
        && !authority.contains(':')
        && !authority.contains('\\')
        && !authority.bytes().any(|b| b < 0x21 || b == 0x7f)
}

/// 解析自定义协议 URI。三种等价形态都认，并产出同一个 [`CustomTarget`]：
/// - 直连：`{scheme}://<host>/<path>?<query>`（如 `mcmedia://files/media/a.png`）；
/// - wry/WebView2 还原前：`http(s)://{scheme}.localhost/<host>/<path>?<query>`；
/// - wry/WebView2 还原后：`{scheme}://localhost/<host>/<path>?<query>`——authority 为
///   `localhost`（大小写不敏感、不带端口；带端口由 [`authority_ok`] 拒绝）时，
///   第一段 path 当虚拟主机、其余当 path。
#[must_use]
pub fn parse_custom_uri(scheme: &str, raw_uri: &str) -> Option<CustomTarget> {
    let direct_prefix = format!("{scheme}://");
    let win_http = format!("http://{scheme}.localhost/");
    let win_https = format!("https://{scheme}.localhost/");

    // 拆 query 与 fragment
    let no_fragment = raw_uri.split('#').next().unwrap_or(raw_uri);
    let (base, query) = match no_fragment.split_once('?') {
        Some((b, q)) => (b, Some(q.to_string())),
        None => (no_fragment, None),
    };

    // `direct_host=true`：`host_seg` 是直连形态的 authority（不解码，原样转小写）；
    // 其余两种形态 `host_seg` 是路径第一段（虚拟主机），按 win 形态规则 percent-decode。
    let (host_seg, raw_path, direct_host) = if let Some(rest) = base.strip_prefix(&direct_prefix) {
        let (authority, raw_path) = match rest.split_once('/') {
            Some((a, p)) => (a, p),
            None => (rest, ""),
        };
        if authority.eq_ignore_ascii_case("localhost") {
            // wry 还原形态：第一段 path 当虚拟主机，其余当 path（与 win 形态同构）
            let (h, p) = match raw_path.split_once('/') {
                Some((h, p)) => (h, p),
                None => (raw_path, ""),
            };
            (h, p, false)
        } else {
            (authority, raw_path, true)
        }
    } else if let Some(rest) = base
        .strip_prefix(&win_http)
        .or_else(|| base.strip_prefix(&win_https))
    {
        // 第一段是虚拟主机（<host>），其余是路径
        match rest.split_once('/') {
            Some((h, p)) => (h, p, false),
            None => (rest, "", false),
        }
    } else {
        return None;
    };

    // 直连 authority 上可能出现的 userinfo（拒绝而非剥离）与端口一律拒绝；
    // 还原形态取出的虚拟主机同样过 authority_ok。
    let host = if direct_host {
        host_seg.to_string()
    } else {
        percent_decode(host_seg)
    };
    if !authority_ok(&host) {
        return None;
    }
    Some(CustomTarget {
        host: host.to_ascii_lowercase(),
        path: percent_decode(raw_path).trim_start_matches('/').to_string(),
        query,
    })
}

/// 校验相对路径段：非空、非 `.`/`..`、不含盘符/反斜杠/NUL。
fn safe_segments(path: &str) -> Option<Vec<&str>> {
    if path.is_empty() {
        return None;
    }
    let mut segs = Vec::new();
    for seg in path.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        if seg.contains('\\') || seg.contains(':') || seg.contains('\0') {
            return None;
        }
        segs.push(seg);
    }
    Some(segs)
}

/// 解析真实路径（沿最近存在的祖先 canonicalize，解掉联接/符号链接）。
fn resolve_real(path: &Path) -> Option<PathBuf> {
    let norm = lexical_normalize(path);
    resolve_via_existing_ancestor(&norm).map(|p| strip_verbatim(&p))
}

fn canonical_root(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path).ok().map(|p| strip_verbatim(&p))
}

// ── 库根发现（mychat_music / mychat_video 的 libraryRoots）──────────

fn collect_library_roots(value: &Value, out: &mut Vec<PathBuf>) {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                if k == "libraryRoots" {
                    if let Value::Array(arr) = v {
                        for item in arr {
                            if let Some(s) = item.as_str() {
                                push_library_root(s, out);
                            }
                        }
                        continue;
                    }
                }
                collect_library_roots(v, out);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_library_roots(v, out);
            }
        }
        _ => {}
    }
}

fn push_library_root(raw: &str, out: &mut Vec<PathBuf>) {
    let s = raw.trim();
    if s.is_empty() || s.len() > 1024 {
        return;
    }
    // 拒 UNC（\\server\share / //server/share）
    if s.starts_with(r"\\") || s.starts_with("//") {
        return;
    }
    let p = PathBuf::from(s);
    if !p.is_absolute() {
        return;
    }
    if !out.contains(&p) {
        out.push(p);
    }
}

fn scan_domain_json(path: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_LIBRARY_SCAN_DEPTH {
        return;
    }
    let Ok(meta) = std::fs::metadata(path) else {
        return;
    };
    if meta.is_file() {
        if meta.len() > MAX_LIBRARY_JSON_BYTES {
            return;
        }
        if let Ok(text) = std::fs::read_to_string(path) {
            if let Ok(v) = serde_json::from_str::<Value>(&text) {
                collect_library_roots(&v, out);
            }
        }
        return;
    }
    if meta.is_dir() {
        if let Ok(entries) = std::fs::read_dir(path) {
            for e in entries.flatten() {
                let p = e.path();
                let is_json = p
                    .extension()
                    .and_then(|x| x.to_str())
                    .is_some_and(|x| x.eq_ignore_ascii_case("json"));
                if p.is_dir() || is_json {
                    scan_domain_json(&p, depth + 1, out);
                }
            }
        }
    }
}

/// 从 `STORAGE_ROOT` 下的 `mychat_music` / `mychat_video` 域文件读取 `libraryRoots`。
///
/// 容错：域可能是单文件（`<domain>.json`）或 per-record 目录（`<domain>/*.json`），
/// 两种布局都扫；只接受绝对路径、拒 UNC；去重保序（music 在前，video 在后）。
/// 返回的是**原始声明路径**（请求时再做 canonicalize 前缀校验）。
#[must_use]
pub fn discover_library_roots(storage_root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for domain in ["mychat_music", "mychat_video"] {
        scan_domain_json(&storage_root.join(format!("{domain}.json")), 0, &mut out);
        scan_domain_json(&storage_root.join(domain), 0, &mut out);
    }
    out
}

/// 媒体协议允许根集合（测试可注入）。
#[derive(Debug, Clone)]
pub struct MediaRoots {
    pub files_root: PathBuf,
    pub library_roots: Vec<PathBuf>,
}

impl MediaRoots {
    /// 从路径集合构造（库根从 `STORAGE_ROOT` 发现）。
    #[must_use]
    pub fn from_paths(paths: &Paths) -> Self {
        Self {
            files_root: paths.files_root(),
            library_roots: discover_library_roots(&paths.storage_root()),
        }
    }

    /// 纯注入（单测用）。
    #[must_use]
    #[allow(dead_code)] // 单测注入根集合
    pub fn new(files_root: PathBuf, library_roots: Vec<PathBuf>) -> Self {
        Self {
            files_root,
            library_roots,
        }
    }
}

/// 解析 `mcmedia` 目标到真实文件路径。错误返回 HTTP 状态码。
fn resolve_media(roots: &MediaRoots, target: &CustomTarget) -> Result<PathBuf, u16> {
    match target.host.as_str() {
        "files" => {
            let Some(segs) = safe_segments(&target.path) else {
                return Err(404);
            };
            let top = segs[0];
            if !MEDIA_ALLOWED_SUBDIRS.contains(&top) {
                return Err(403);
            }
            let base = canonical_root(&roots.files_root).ok_or(404u16)?;
            let allowed = base.join(top);
            let full = segs
                .iter()
                .fold(roots.files_root.clone(), |acc, s| acc.join(s));
            let real = resolve_real(&full).ok_or(404u16)?;
            if !real.starts_with(&allowed) {
                return Err(403);
            }
            Ok(real)
        }
        "library" => {
            // 形态 A：?path=<percent-encoded 绝对路径>
            if let Some(q) = &target.query {
                if let Some(raw_path) = q.split('&').find_map(|kv| kv.strip_prefix("path=")) {
                    let decoded = percent_decode(raw_path);
                    if decoded.starts_with(r"\\") || decoded.starts_with("//") || decoded.is_empty()
                    {
                        return Err(403);
                    }
                    let p = PathBuf::from(&decoded);
                    if !p.is_absolute() {
                        return Err(403);
                    }
                    let real = resolve_real(&p).ok_or(404u16)?;
                    for root in &roots.library_roots {
                        if let Some(canon) = canonical_root(root) {
                            if real.starts_with(&canon) {
                                return Ok(real);
                            }
                        }
                    }
                    return Err(403);
                }
            }
            // 形态 B：library/<n>/<rel>
            let Some(segs) = safe_segments(&target.path) else {
                return Err(404);
            };
            let idx: usize = segs[0].parse().map_err(|_| 404u16)?;
            let root = roots.library_roots.get(idx).ok_or(404u16)?;
            let canon = canonical_root(root).ok_or(404u16)?;
            if segs.len() < 2 {
                return Err(404);
            }
            let mut full = root.clone();
            for s in &segs[1..] {
                full.push(s);
            }
            let real = resolve_real(&full).ok_or(404u16)?;
            if !real.starts_with(&canon) {
                return Err(403);
            }
            Ok(real)
        }
        _ => Err(404),
    }
}

/// 扩展名 → MIME。
#[must_use]
pub fn mime_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "vtt" => "text/vtt",
        "srt" => "text/plain; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "css" => "text/css; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "wasm" => "application/wasm",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// 单段 Range 解析结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeDecision {
    /// 无 Range 或多段/非法（忽略 Range，回 200 全量）。
    Full,
    /// 206 片段（闭区间，字节偏移）。
    Partial { start: u64, end: u64 },
    /// 416 Range Not Satisfiable。
    Unsatisfiable,
}

/// 解析 `Range: bytes=a-b`（单段）。`len` 为文件总字节数。
#[must_use]
pub fn parse_range(header_value: Option<&str>, len: u64) -> RangeDecision {
    let Some(raw) = header_value else {
        return RangeDecision::Full;
    };
    let raw = raw.trim();
    if raw.len() < 6 || !raw[..6].eq_ignore_ascii_case("bytes=") {
        return RangeDecision::Full;
    }
    let spec = raw[6..].trim();
    if spec.contains(',') {
        return RangeDecision::Full;
    }
    let Some((start_s, end_s)) = spec.split_once('-') else {
        return RangeDecision::Full;
    };
    let start_s = start_s.trim();
    let end_s = end_s.trim();
    if len == 0 {
        return RangeDecision::Unsatisfiable;
    }
    if start_s.is_empty() {
        // 后缀：-N
        let Ok(suffix) = end_s.parse::<u64>() else {
            return RangeDecision::Full;
        };
        if suffix == 0 {
            return RangeDecision::Unsatisfiable;
        }
        let start = len.saturating_sub(suffix);
        return RangeDecision::Partial {
            start,
            end: len - 1,
        };
    }
    let Ok(start) = start_s.parse::<u64>() else {
        return RangeDecision::Full;
    };
    if start >= len {
        return RangeDecision::Unsatisfiable;
    }
    let end = if end_s.is_empty() {
        len - 1
    } else {
        let Ok(end) = end_s.parse::<u64>() else {
            return RangeDecision::Full;
        };
        if end < start {
            return RangeDecision::Unsatisfiable;
        }
        end.min(len - 1)
    };
    RangeDecision::Partial { start, end }
}

fn plain_response(status: u16, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR))
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CONTENT_LENGTH, msg.len().to_string())
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// 处理一条 `mcmedia://` 请求（纯逻辑，路径根可注入）。
pub fn handle_mcmedia(req: &Request<Vec<u8>>, roots: &MediaRoots) -> Response<Vec<u8>> {
    let method = req.method();
    if method != Method::GET && method != Method::HEAD {
        let mut resp = plain_response(405, "method not allowed");
        resp.headers_mut()
            .insert(header::ALLOW, header::HeaderValue::from_static("GET, HEAD"));
        return resp;
    }
    let is_head = method == Method::HEAD;
    let Some(target) = parse_custom_uri(MCMEDIA_SCHEME, &req.uri().to_string()) else {
        return plain_response(404, "not found");
    };
    let path = match resolve_media(roots, &target) {
        Ok(p) => p,
        Err(status) => {
            return plain_response(
                status,
                if status == 403 {
                    "forbidden"
                } else {
                    "not found"
                },
            )
        }
    };
    let Ok(meta) = std::fs::metadata(&path) else {
        return plain_response(404, "not found");
    };
    if !meta.is_file() {
        return plain_response(404, "not found");
    }
    let len = meta.len();
    let range_header = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());
    let decision = parse_range(range_header, len);
    let mime = mime_for(&path);

    match decision {
        RangeDecision::Unsatisfiable => Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, "0")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Vec::new())
            .unwrap_or_else(|_| Response::new(Vec::new())),
        RangeDecision::Full => {
            let bytes = if is_head {
                Vec::new()
            } else {
                match std::fs::read(&path) {
                    Ok(b) => b,
                    Err(_) => return plain_response(404, "not readable"),
                }
            };
            let cl = if is_head { len } else { bytes.len() as u64 };
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, cl.to_string())
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header("cross-origin-resource-policy", "cross-origin")
                .header(header::CACHE_CONTROL, "no-cache")
                .body(bytes)
                .unwrap_or_else(|_| Response::new(Vec::new()))
        }
        RangeDecision::Partial { start, end } => {
            let want = end - start + 1;
            let bytes = if is_head {
                Vec::new()
            } else {
                use std::io::{Read, Seek, SeekFrom};
                let Ok(mut f) = std::fs::File::open(&path) else {
                    return plain_response(404, "not readable");
                };
                if f.seek(SeekFrom::Start(start)).is_err() {
                    return plain_response(500, "seek failed");
                }
                let mut buf = vec![0u8; usize::try_from(want).unwrap_or(usize::MAX)];
                if f.read_exact(&mut buf).is_err() {
                    return plain_response(500, "read failed");
                }
                buf
            };
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, mime)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .header(header::CONTENT_LENGTH, want.to_string())
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header("cross-origin-resource-policy", "cross-origin")
                .header(header::CACHE_CONTROL, "no-cache")
                .body(bytes)
                .unwrap_or_else(|_| Response::new(Vec::new()))
        }
    }
}

/// 校验插件 id（`[a-z0-9][a-z0-9._-]{0,63}`，不得含 `..`）。
#[must_use]
pub fn valid_plugin_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 64 || id.contains("..") {
        return false;
    }
    let bytes = id.as_bytes();
    (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes[1..].iter().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
}

/// 处理一条 `mcplugin://<id>/<path>` 请求（只读服务 `v6\files\plugins\<id>\`）。
pub fn handle_mcplugin(req: &Request<Vec<u8>>, files_root: &Path) -> Response<Vec<u8>> {
    let method = req.method();
    if method != Method::GET && method != Method::HEAD {
        let mut resp = plain_response(405, "method not allowed");
        resp.headers_mut()
            .insert(header::ALLOW, header::HeaderValue::from_static("GET, HEAD"));
        return resp;
    }
    let is_head = method == Method::HEAD;
    let Some(target) = parse_custom_uri(MCPLUGIN_SCHEME, &req.uri().to_string()) else {
        return plain_response(404, "not found");
    };
    let id = target.host.as_str();
    if !valid_plugin_id(id) {
        return plain_response(400, "invalid plugin id");
    }
    let Some(segs) = safe_segments(&target.path) else {
        return plain_response(404, "not found");
    };
    let root = files_root.join("plugins").join(id);
    let Some(canon_root) = canonical_root(&root) else {
        return plain_response(404, "not found");
    };
    let mut full = root.clone();
    for s in &segs {
        full.push(s);
    }
    let Some(real) = resolve_real(&full) else {
        return plain_response(404, "not found");
    };
    if !real.starts_with(&canon_root) {
        return plain_response(403, "forbidden");
    }
    let Ok(meta) = std::fs::metadata(&real) else {
        return plain_response(404, "not found");
    };
    if !meta.is_file() {
        return plain_response(404, "not found");
    }
    let bytes = if is_head {
        Vec::new()
    } else {
        match std::fs::read(&real) {
            Ok(b) => b,
            Err(_) => return plain_response(404, "not readable"),
        }
    };
    let cl = if is_head {
        meta.len()
    } else {
        bytes.len() as u64
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime_for(&real))
        .header(header::CONTENT_LENGTH, cl.to_string())
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header("cross-origin-resource-policy", "cross-origin")
        .header(header::CACHE_CONTROL, "no-cache")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(bytes)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// Tauri 处理器入口：`mcmedia://`。
#[must_use]
pub fn mcmedia_request(paths: &Paths, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let roots = MediaRoots::from_paths(paths);
    handle_mcmedia(req, &roots)
}

/// Tauri 处理器入口：`mcplugin://`。
#[must_use]
pub fn mcplugin_request(paths: &Paths, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    handle_mcplugin(req, &paths.files_root())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "my-chat-proto-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        std::fs::create_dir_all(&p).expect("建临时目录");
        p
    }

    fn req(method: &str, uri: &str, range: Option<&str>) -> Request<Vec<u8>> {
        let mut b = Request::builder().method(method).uri(uri);
        if let Some(r) = range {
            b = b.header("range", r);
        }
        b.body(Vec::new()).expect("构造请求")
    }

    fn write(base: &Path, rel: &str, bytes: &[u8]) -> PathBuf {
        let p = base.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, bytes).unwrap();
        p
    }

    #[test]
    fn parse_uri_handles_direct_and_windows_workaround_forms() {
        let t = parse_custom_uri("mcmedia", "mcmedia://files/media/a%20b.png?x=1").unwrap();
        assert_eq!(t.host, "files");
        assert_eq!(t.path, "media/a b.png");
        assert_eq!(t.query.as_deref(), Some("x=1"));
        let t = parse_custom_uri("mcmedia", "http://mcmedia.localhost/files/media/a.png").unwrap();
        assert_eq!(t.host, "files");
        assert_eq!(t.path, "media/a.png");
        let t = parse_custom_uri("mcplugin", "mcplugin://my.plugin/ui/index.js").unwrap();
        assert_eq!(t.host, "my.plugin");
        assert_eq!(t.path, "ui/index.js");
        let t = parse_custom_uri(
            "mcplugin",
            "http://mcplugin.localhost/my.plugin/ui/index.js",
        )
        .unwrap();
        assert_eq!(t.host, "my.plugin");
        assert_eq!(t.path, "ui/index.js");
        assert!(parse_custom_uri("mcmedia", "mcmedia://user@files/media/a.png").is_none());
        assert!(parse_custom_uri("mcmedia", "mcmedia://files:80/media/a.png").is_none());
        assert!(parse_custom_uri("mcmedia", "https://example.com/media/a.png").is_none());
        assert!(parse_custom_uri("mcmedia", "mcvideo://files/media/a.png").is_none());
    }

    #[test]
    fn parse_uri_restored_localhost_form_equals_direct_and_win_forms() {
        // mcmedia：mcmedia://localhost/<host>/<path> == http://mcmedia.localhost/<host>/<path>
        // == mcmedia://<host>/<path>，三者产出同一 CustomTarget。
        for uri in [
            "mcmedia://localhost/files/media/a.png",
            "http://mcmedia.localhost/files/media/a.png",
            "https://mcmedia.localhost/files/media/a.png",
            "mcmedia://files/media/a.png",
        ] {
            let t = parse_custom_uri("mcmedia", uri).unwrap_or_else(|| panic!("{uri} 应可解析"));
            assert_eq!(t.host, "files", "uri={uri}");
            assert_eq!(t.path, "media/a.png", "uri={uri}");
            assert_eq!(t.query, None, "uri={uri}");
        }

        // 本次真窗口复验的 draw 结果图路径
        let t = parse_custom_uri("mcmedia", "mcmedia://localhost/files/generated/x.png").unwrap();
        assert_eq!(t.host, "files");
        assert_eq!(t.path, "generated/x.png");

        // localhost 大小写不敏感；path 仍 percent-decode；query 透传；fragment 剥离
        let t = parse_custom_uri(
            "mcmedia",
            "mcmedia://LOCALHOST/files/media/a%20b.png?x=1#frag",
        )
        .unwrap();
        assert_eq!(t.host, "files");
        assert_eq!(t.path, "media/a b.png");
        assert_eq!(t.query.as_deref(), Some("x=1"));

        // query 形态：host=library、path 为空、query 原样透传
        for uri in [
            "mcmedia://localhost/library?path=C%3A%2FMusic%2Fa.mp3",
            "http://mcmedia.localhost/library?path=C%3A%2FMusic%2Fa.mp3",
            "mcmedia://library?path=C%3A%2FMusic%2Fa.mp3",
        ] {
            let t = parse_custom_uri("mcmedia", uri).unwrap_or_else(|| panic!("{uri} 应可解析"));
            assert_eq!(t.host, "library", "uri={uri}");
            assert_eq!(t.path, "", "uri={uri}");
            assert_eq!(
                t.query.as_deref(),
                Some("path=C%3A%2FMusic%2Fa.mp3"),
                "uri={uri}"
            );
        }

        // library 路径形态 library/<n>/<rel>
        let t =
            parse_custom_uri("mcmedia", "mcmedia://localhost/library/0/album/track.mp3").unwrap();
        assert_eq!(t.host, "library");
        assert_eq!(t.path, "0/album/track.mp3");

        // mcplugin 同构
        for uri in [
            "mcplugin://localhost/demo.plugin/ui/index.js",
            "http://mcplugin.localhost/demo.plugin/ui/index.js",
            "mcplugin://demo.plugin/ui/index.js",
        ] {
            let t = parse_custom_uri("mcplugin", uri).unwrap_or_else(|| panic!("{uri} 应可解析"));
            assert_eq!(t.host, "demo.plugin", "uri={uri}");
            assert_eq!(t.path, "ui/index.js", "uri={uri}");
        }

        // 非 localhost authority 仍按直连形态处理（不消费 path 第一段）
        let t = parse_custom_uri("mcmedia", "mcmedia://localhost2/files/media/a.png").unwrap();
        assert_eq!(t.host, "localhost2");
        assert_eq!(t.path, "files/media/a.png");

        // 无 path / 空 host / 端口 / userinfo / 点段 → None
        for uri in [
            "mcmedia://localhost",
            "mcmedia://localhost/",
            "mcmedia://localhost?path=C%3A%2FMusic",
            "mcmedia://localhost:8080/files/media/a.png",
            "mcmedia://user@localhost/files/media/a.png",
            "mcmedia://localhost//files/media/a.png",
            "mcmedia://localhost/./files/media/a.png",
            "mcmedia://localhost/../x",
            "mcmedia://localhost/..",
            "mcmedia://localhost/.",
            "http://mcmedia.localhost/../x",
            "mcplugin://localhost",
            "mcplugin://localhost:80/demo.plugin/ui/index.js",
        ] {
            let scheme = if uri.starts_with("mcplugin") {
                "mcplugin"
            } else {
                "mcmedia"
            };
            assert!(parse_custom_uri(scheme, uri).is_none(), "{uri} 应被拒绝");
        }

        // 逃逸形态：.. / %2e%2e / 反斜杠 / 盘符——解析结果一律被 safe_segments 拒绝
        for uri in [
            "mcmedia://localhost/files/../../x",
            "mcmedia://localhost/files/media/%2e%2e/characters/secret.json",
            "mcmedia://localhost/files/media/%5c..%5ccharacters/secret.json",
            "mcmedia://localhost/files/media/C:/Windows/win.ini",
        ] {
            let t = parse_custom_uri("mcmedia", uri).unwrap_or_else(|| panic!("{uri} 应可解析"));
            assert_eq!(t.host, "files", "uri={uri}");
            assert!(
                safe_segments(&t.path).is_none(),
                "{uri} → path={} 应被 safe_segments 拒绝",
                t.path
            );
        }
    }

    #[test]
    fn percent_decode_basic() {
        assert_eq!(percent_decode("a%20b%2Fc"), "a b/c");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%E4%BD%A0%E5%A5%BD"), "你好");
        assert_eq!(percent_decode("%zz"), "%zz");
    }

    #[test]
    fn range_parser_matrix() {
        assert_eq!(parse_range(None, 100), RangeDecision::Full);
        assert_eq!(
            parse_range(Some("bytes=0-9"), 100),
            RangeDecision::Partial { start: 0, end: 9 }
        );
        assert_eq!(
            parse_range(Some("bytes=10-"), 100),
            RangeDecision::Partial { start: 10, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=-10"), 100),
            RangeDecision::Partial { start: 90, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=90-1000"), 100),
            RangeDecision::Partial { start: 90, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=-1000"), 100),
            RangeDecision::Partial { start: 0, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=100-"), 100),
            RangeDecision::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=5-2"), 100),
            RangeDecision::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=-0"), 100),
            RangeDecision::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=0-0"), 0),
            RangeDecision::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=0-1,5-6"), 100),
            RangeDecision::Full,
            "多段忽略"
        );
        assert_eq!(parse_range(Some("items=0-1"), 100), RangeDecision::Full);
        assert_eq!(parse_range(Some("bytes=abc"), 100), RangeDecision::Full);
        assert_eq!(
            parse_range(Some("BYTES=0-1"), 100),
            RangeDecision::Partial { start: 0, end: 1 }
        );
    }

    #[test]
    fn mcmedia_files_serves_full_and_partial_content_with_range() {
        let base = temp_root("media-ok");
        let files = base.join("files");
        write(&files, "media/gallery/orig/song.bin", b"0123456789");
        write(&files, "generated/img.png", b"\x89PNG-fake");
        let roots = MediaRoots::new(files.clone(), Vec::new());

        // 全量 200
        let resp = handle_mcmedia(
            &req("GET", "mcmedia://files/media/gallery/orig/song.bin", None),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()[header::CONTENT_TYPE],
            "application/octet-stream"
        );
        assert_eq!(resp.headers()[header::ACCEPT_RANGES], "bytes");
        assert_eq!(resp.headers()[header::CONTENT_LENGTH], "10");
        assert_eq!(resp.body().as_slice(), b"0123456789");

        // 206 Range
        let resp = handle_mcmedia(
            &req(
                "GET",
                "mcmedia://files/media/gallery/orig/song.bin",
                Some("bytes=2-5"),
            ),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp.headers()[header::CONTENT_RANGE], "bytes 2-5/10");
        assert_eq!(resp.headers()[header::CONTENT_LENGTH], "4");
        assert_eq!(resp.body().as_slice(), b"2345");

        // 开放结尾 / 后缀
        let resp = handle_mcmedia(
            &req(
                "GET",
                "mcmedia://files/media/gallery/orig/song.bin",
                Some("bytes=7-"),
            ),
            &roots,
        );
        assert_eq!(resp.body().as_slice(), b"789");
        let resp = handle_mcmedia(
            &req(
                "GET",
                "mcmedia://files/media/gallery/orig/song.bin",
                Some("bytes=-3"),
            ),
            &roots,
        );
        assert_eq!(resp.headers()[header::CONTENT_RANGE], "bytes 7-9/10");
        assert_eq!(resp.body().as_slice(), b"789");

        // 416
        let resp = handle_mcmedia(
            &req(
                "GET",
                "mcmedia://files/media/gallery/orig/song.bin",
                Some("bytes=50-"),
            ),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(resp.headers()[header::CONTENT_RANGE], "bytes */10");

        // HEAD：空体但保留长度
        let resp = handle_mcmedia(
            &req("HEAD", "mcmedia://files/media/gallery/orig/song.bin", None),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::CONTENT_LENGTH], "10");
        assert!(resp.body().is_empty());

        // generated 放行 + MIME
        let resp = handle_mcmedia(
            &req("GET", "mcmedia://files/generated/img.png", None),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "image/png");

        // Windows 变体 URI 同样可用
        let resp = handle_mcmedia(
            &req(
                "GET",
                "http://mcmedia.localhost/files/generated/img.png",
                None,
            ),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::OK);

        // 非 GET/HEAD → 405
        let resp = handle_mcmedia(
            &req("POST", "mcmedia://files/generated/img.png", None),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::METHOD_NOT_ALLOWED);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn mcmedia_files_allowlist_rejects_outside_roots_and_traversal() {
        let base = temp_root("media-deny");
        let files = base.join("files");
        write(&files, "characters/secret.json", b"{}");
        write(&files, "exports/x.txt", b"x");
        write(&files, "media/ok.txt", b"ok");
        write(&base, "outside.txt", b"outside");
        let roots = MediaRoots::new(files.clone(), Vec::new());

        // characters / exports / 根目录文件都不在 media|generated 下
        assert_eq!(
            handle_mcmedia(
                &req("GET", "mcmedia://files/characters/secret.json", None),
                &roots
            )
            .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            handle_mcmedia(&req("GET", "mcmedia://files/exports/x.txt", None), &roots).status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            handle_mcmedia(&req("GET", "mcmedia://files/top.txt", None), &roots).status(),
            StatusCode::FORBIDDEN
        );
        // ..
        assert_eq!(
            handle_mcmedia(
                &req(
                    "GET",
                    "mcmedia://files/media/../characters/secret.json",
                    None
                ),
                &roots
            )
            .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            handle_mcmedia(
                &req(
                    "GET",
                    "mcmedia://files/media/%2e%2e/characters/secret.json",
                    None
                ),
                &roots
            )
            .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            handle_mcmedia(
                &req("GET", "mcmedia://files/media/../../outside.txt", None),
                &roots
            )
            .status(),
            StatusCode::NOT_FOUND
        );
        // 反斜杠 / 盘符
        assert_eq!(
            handle_mcmedia(
                &req(
                    "GET",
                    "mcmedia://files/media/%5c..%5ccharacters/secret.json",
                    None
                ),
                &roots
            )
            .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            handle_mcmedia(
                &req("GET", "mcmedia://files/media/C:/Windows/win.ini", None),
                &roots
            )
            .status(),
            StatusCode::NOT_FOUND
        );
        // 未知 host
        assert_eq!(
            handle_mcmedia(&req("GET", "mcmedia://other/media/ok.txt", None), &roots).status(),
            StatusCode::NOT_FOUND
        );
        // 正常文件仍可用
        assert_eq!(
            handle_mcmedia(&req("GET", "mcmedia://files/media/ok.txt", None), &roots).status(),
            StatusCode::OK
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn mcmedia_rejects_junction_escape_from_media() {
        let base = temp_root("media-junction");
        let files = base.join("files");
        let outside = base.join("outside");
        std::fs::create_dir_all(files.join("media")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), b"secret").unwrap();
        let link = files.join("media").join("link-out");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .status();
        if !matches!(&status, Ok(s) if s.success()) || !link.exists() {
            eprintln!("跳过：无法创建目录联接");
            let _ = std::fs::remove_dir_all(&base);
            return;
        }
        let roots = MediaRoots::new(files.clone(), Vec::new());
        let resp = handle_mcmedia(
            &req("GET", "mcmedia://files/media/link-out/secret.txt", None),
            &roots,
        );
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "经目录联接逃出允许根必须被拒"
        );
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn mcmedia_library_roots_and_discovery() {
        let base = temp_root("media-lib");
        let files = base.join("files");
        std::fs::create_dir_all(&files).unwrap();
        let music_root = base.join("MusicLib");
        let video_root = base.join("VideoLib");
        write(&music_root, "album/track.mp3", b"ID3fake");
        write(&video_root, "clip.mp4", b"MP4fake");
        write(&base, "outside/secret.txt", b"secret");

        // 域文件：mychat_music 单文件 + mychat_video per-record 目录
        let storage = base.join("storage");
        std::fs::create_dir_all(storage.join("mychat_video")).unwrap();
        std::fs::write(
            storage.join("mychat_music.json"),
            serde_json::json!({"global": {"libraryRoots": [music_root.to_string_lossy()]}, "tracks": {}}).to_string(),
        )
        .unwrap();
        std::fs::write(
            storage.join("mychat_video").join("rec1.json"),
            serde_json::json!({"libraryRoots": [video_root.to_string_lossy(), r"\\server\share"]})
                .to_string(),
        )
        .unwrap();
        let roots_discovered = discover_library_roots(&storage);
        assert_eq!(
            roots_discovered,
            vec![music_root.clone(), video_root.clone()],
            "UNC 应被剔除"
        );

        let roots = MediaRoots::new(files.clone(), roots_discovered);

        // library/<n>/<rel>
        let resp = handle_mcmedia(
            &req(
                "GET",
                "mcmedia://library/0/album/track.mp3",
                Some("bytes=0-2"),
            ),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp.body().as_slice(), b"ID3");
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "audio/mpeg");
        let resp = handle_mcmedia(&req("GET", "mcmedia://library/1/clip.mp4", None), &roots);
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "video/mp4");
        // 越出库根
        let resp = handle_mcmedia(
            &req("GET", "mcmedia://library/0/../outside/secret.txt", None),
            &roots,
        );
        assert!(resp.status() == StatusCode::NOT_FOUND || resp.status() == StatusCode::FORBIDDEN);
        // 序号越界
        assert_eq!(
            handle_mcmedia(&req("GET", "mcmedia://library/9/a.mp3", None), &roots).status(),
            StatusCode::NOT_FOUND
        );

        // ?path= 形态（percent-encoded 绝对路径；空格/中文/斜杠）
        let abs = music_root.join("album").join("track.mp3");
        let encoded: String = abs
            .to_string_lossy()
            .replace('\\', "/")
            .bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect();
        let uri = format!("mcmedia://library?path={encoded}");
        let resp = handle_mcmedia(&req("GET", &uri, None), &roots);
        assert_eq!(resp.status(), StatusCode::OK, "uri={uri}");
        assert_eq!(resp.body().as_slice(), b"ID3fake");
        // ?path= 指向库外 → 403
        let outside = base.join("outside").join("secret.txt");
        let enc_out: String = outside
            .to_string_lossy()
            .replace('\\', "/")
            .bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect();
        let resp = handle_mcmedia(
            &req("GET", &format!("mcmedia://library?path={enc_out}"), None),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn mcplugin_serves_plugin_files_and_blocks_escape() {
        let base = temp_root("plugin");
        let files = base.join("files");
        write(
            &files,
            "plugins/demo.plugin/ui/index.js",
            b"export default 1;",
        );
        write(
            &files,
            "plugins/demo.plugin/plugin.json",
            b"{\"id\":\"demo.plugin\"}",
        );
        write(&files, "plugins/other/secret.txt", b"other");
        write(&files, "characters/c.json", b"{}");

        let resp = handle_mcplugin(
            &req("GET", "mcplugin://demo.plugin/ui/index.js", None),
            &files,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()[header::CONTENT_TYPE],
            "text/javascript; charset=utf-8"
        );
        assert_eq!(resp.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert_eq!(resp.body().as_slice(), b"export default 1;");

        // wry Windows 变体
        let resp = handle_mcplugin(
            &req(
                "GET",
                "http://mcplugin.localhost/demo.plugin/plugin.json",
                None,
            ),
            &files,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "application/json");

        // 逃逸：.. / 编码 .. / 绝对路径 / 跨插件
        for uri in [
            "mcplugin://demo.plugin/../other/secret.txt",
            "mcplugin://demo.plugin/%2e%2e/other/secret.txt",
            "mcplugin://demo.plugin/ui/../../other/secret.txt",
            "mcplugin://demo.plugin//etc/passwd",
            "mcplugin://demo.plugin/C:/Windows/win.ini",
            "mcplugin://demo.plugin/ui/%5c..%5c..%5cother/secret.txt",
        ] {
            let resp = handle_mcplugin(&req("GET", uri, None), &files);
            assert!(
                resp.status() == StatusCode::NOT_FOUND
                    || resp.status() == StatusCode::FORBIDDEN
                    || resp.status() == StatusCode::BAD_REQUEST,
                "{uri} → {}",
                resp.status()
            );
            assert_ne!(resp.body().as_slice(), b"other", "{uri} 泄露了跨插件文件");
        }
        // 非法插件 id（注意 host 会被规范化为小写，故用不依赖大小写的非法形态）
        assert_eq!(
            handle_mcplugin(&req("GET", "mcplugin://-dash/ui/index.js", None), &files).status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            handle_mcplugin(&req("GET", "mcplugin://a..b/ui/x.js", None), &files).status(),
            StatusCode::BAD_REQUEST
        );
        // 大写 id 被规范化为小写后按同名小写目录查找（不存在 → 404）
        assert_eq!(
            handle_mcplugin(&req("GET", "mcplugin://Bad_ID/ui/index.js", None), &files).status(),
            StatusCode::NOT_FOUND
        );
        // 不存在的插件/文件 → 404
        assert_eq!(
            handle_mcplugin(&req("GET", "mcplugin://nope/ui/index.js", None), &files).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            handle_mcplugin(&req("GET", "mcplugin://demo.plugin/nope.js", None), &files).status(),
            StatusCode::NOT_FOUND
        );
        // 非 GET/HEAD → 405
        assert_eq!(
            handle_mcplugin(
                &req("DELETE", "mcplugin://demo.plugin/ui/index.js", None),
                &files
            )
            .status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
        // HEAD
        let resp = handle_mcplugin(
            &req("HEAD", "mcplugin://demo.plugin/ui/index.js", None),
            &files,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.body().is_empty());
        assert_eq!(resp.headers()[header::CONTENT_LENGTH], "17");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn valid_plugin_id_matrix() {
        assert!(valid_plugin_id("a"));
        assert!(valid_plugin_id("com.example.my-plugin_2"));
        assert!(!valid_plugin_id(""));
        assert!(!valid_plugin_id("Upper"));
        assert!(!valid_plugin_id("-dash-first"));
        assert!(!valid_plugin_id("a..b"));
        assert!(!valid_plugin_id("a/b"));
        assert!(!valid_plugin_id(&"a".repeat(65)));
    }

    fn encode_abs(p: &Path) -> String {
        p.to_string_lossy()
            .replace('\\', "/")
            .bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect()
    }

    #[test]
    fn mcmedia_restored_localhost_form_serves_files_and_rejects_escape() {
        let base = temp_root("media-localhost-restored");
        let files = base.join("files");
        write(&files, "generated/x.png", b"\x89PNG-restored");
        write(&files, "media/gallery/a.mp3", b"ID3fake");
        write(&files, "characters/secret.json", b"{}");
        write(&base, "outside.txt", b"outside");
        let music_root = base.join("MusicLib");
        write(&music_root, "album/track.mp3", b"ID3lib");
        let roots = MediaRoots::new(files.clone(), vec![music_root.clone()]);

        // 修复前的解释（host=localhost、path=generated/x.png）仍必须 404：
        // 真实路径是 files/generated/x.png，不是 v6\files\generated\x.png 之外的任何东西。
        let old_form = handle_mcmedia(
            &req("GET", "mcmedia://localhost/generated/x.png", None),
            &roots,
        );
        assert_eq!(old_form.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            old_form.headers()[header::CONTENT_TYPE],
            "text/plain; charset=utf-8"
        );

        // 修复后：wry 还原形态 200，与 win / 直连形态结果一致。
        for uri in [
            "mcmedia://localhost/files/generated/x.png",
            "mcmedia://LOCALHOST/files/generated/x.png",
            "http://mcmedia.localhost/files/generated/x.png",
            "mcmedia://files/generated/x.png",
        ] {
            let resp = handle_mcmedia(&req("GET", uri, None), &roots);
            assert_eq!(resp.status(), StatusCode::OK, "uri={uri}");
            assert_eq!(
                resp.headers()[header::CONTENT_TYPE],
                "image/png",
                "uri={uri}"
            );
            assert_eq!(resp.body().as_slice(), b"\x89PNG-restored", "uri={uri}");
        }

        // HEAD 与 Range 经还原形态同样可用
        let resp = handle_mcmedia(
            &req("HEAD", "mcmedia://localhost/files/generated/x.png", None),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.body().is_empty());
        assert_eq!(resp.headers()[header::CONTENT_LENGTH], "13");

        let resp = handle_mcmedia(
            &req(
                "GET",
                "mcmedia://localhost/files/media/gallery/a.mp3",
                Some("bytes=0-2"),
            ),
            &roots,
        );
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "audio/mpeg");
        assert_eq!(resp.body().as_slice(), b"ID3");

        // library ?path=<abs> 经还原形态仍工作（host=library、path 空、query 透传）
        let uri = format!(
            "mcmedia://localhost/library?path={}",
            encode_abs(&music_root.join("album").join("track.mp3"))
        );
        let resp = handle_mcmedia(&req("GET", &uri, None), &roots);
        assert_eq!(resp.status(), StatusCode::OK, "uri={uri}");
        assert_eq!(resp.body().as_slice(), b"ID3lib");
        let uri = format!(
            "mcmedia://localhost/library?path={}",
            encode_abs(&base.join("outside.txt"))
        );
        let resp = handle_mcmedia(&req("GET", &uri, None), &roots);
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "uri={uri}");

        // 逃逸 / 越权 / 非法 authority：全部拒绝且不泄露内容
        for uri in [
            "mcmedia://localhost/../outside.txt",
            "mcmedia://localhost/files/../../outside.txt",
            "mcmedia://localhost/files/media/../characters/secret.json",
            "mcmedia://localhost/files/media/%2e%2e/characters/secret.json",
            "mcmedia://localhost/files/media/%5c..%5ccharacters/secret.json",
            "mcmedia://localhost/files/media/C:/Windows/win.ini",
            "mcmedia://localhost/%2e%2e/outside.txt",
            "mcmedia://localhost/characters/secret.json",
            "mcmedia://localhost:8080/files/generated/x.png",
            "mcmedia://localhost//files/generated/x.png",
            "mcmedia://localhost/./files/generated/x.png",
        ] {
            let resp = handle_mcmedia(&req("GET", uri, None), &roots);
            assert!(
                matches!(resp.status(), StatusCode::NOT_FOUND | StatusCode::FORBIDDEN),
                "{uri} → {}",
                resp.status()
            );
            assert_ne!(
                resp.body().as_slice(),
                b"{}",
                "{uri} 泄露了 characters/secret.json"
            );
            assert_ne!(resp.body().as_slice(), b"outside", "{uri} 泄露了根外文件");
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn mcplugin_restored_localhost_form_serves_and_blocks_escape() {
        let base = temp_root("plugin-localhost-restored");
        let files = base.join("files");
        write(
            &files,
            "plugins/demo.plugin/ui/index.js",
            b"export default 1;",
        );
        write(
            &files,
            "plugins/demo.plugin/plugin.json",
            b"{\"id\":\"demo.plugin\"}",
        );
        write(&files, "plugins/other/secret.txt", b"other");

        // 修复前的解释（host=localhost → plugins/localhost/...）仍必须 404
        let old_form = handle_mcplugin(
            &req("GET", "mcplugin://localhost/ui/index.js", None),
            &files,
        );
        assert_eq!(old_form.status(), StatusCode::NOT_FOUND);

        // 修复后：mcplugin://localhost/<id>/<path> 与 win / 直连形态一致
        for uri in [
            "mcplugin://localhost/demo.plugin/ui/index.js",
            "mcplugin://LOCALHOST/demo.plugin/ui/index.js",
            "http://mcplugin.localhost/demo.plugin/ui/index.js",
            "mcplugin://demo.plugin/ui/index.js",
        ] {
            let resp = handle_mcplugin(&req("GET", uri, None), &files);
            assert_eq!(resp.status(), StatusCode::OK, "uri={uri}");
            assert_eq!(
                resp.headers()[header::CONTENT_TYPE],
                "text/javascript; charset=utf-8",
                "uri={uri}"
            );
            assert_eq!(resp.body().as_slice(), b"export default 1;", "uri={uri}");
        }
        let resp = handle_mcplugin(
            &req("GET", "mcplugin://localhost/demo.plugin/plugin.json", None),
            &files,
        );
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "application/json");

        // 逃逸 / 跨插件 / 非法 authority：全部拒绝且不泄露 other 插件文件
        for uri in [
            "mcplugin://localhost/demo.plugin/../other/secret.txt",
            "mcplugin://localhost/demo.plugin/%2e%2e/other/secret.txt",
            "mcplugin://localhost/demo.plugin/ui/../../other/secret.txt",
            "mcplugin://localhost/demo.plugin/ui/%5c..%5c..%5cother/secret.txt",
            "mcplugin://localhost/demo.plugin/C:/Windows/win.ini",
            "mcplugin://localhost/../other/secret.txt",
            "mcplugin://localhost//demo.plugin/ui/index.js",
            "mcplugin://localhost:8080/demo.plugin/ui/index.js",
        ] {
            let resp = handle_mcplugin(&req("GET", uri, None), &files);
            assert!(
                matches!(
                    resp.status(),
                    StatusCode::NOT_FOUND | StatusCode::FORBIDDEN | StatusCode::BAD_REQUEST
                ),
                "{uri} → {}",
                resp.status()
            );
            assert_ne!(resp.body().as_slice(), b"other", "{uri} 泄露了跨插件文件");
        }

        let _ = std::fs::remove_dir_all(&base);
    }
}
