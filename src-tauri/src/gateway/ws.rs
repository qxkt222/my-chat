//! gateway::ws — WS mux 透传（F8 / F10）。只允许 `<base>/api/remote.mux` 一条 WS 路径：校验 `Origin` 属于允许列表（否则 403）、
//! 连上游 `127.0.0.1:<dshPort>` 发同路径升级请求（`Host=127.0.0.1:<dshPort>`、`Cookie=<内存 cookie>`、原样转发 `Sec-WebSocket-Key/Version/Protocol/Extensions`、**不带 Origin**），
//! 读到 `101` 后把上游的 `Sec-WebSocket-Accept/Protocol/Extensions` 转给客户端，然后双向字节透传（permessage-deflate 端到端协商，反代不解帧）。
//! 上游 401 → 重换 cookie 重放一次；仍 401 → `kernel://auth-failed`。

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::proxy::{header_get, is_allowed_origin, reason_phrase, RawResponse};
use super::Gateway;

/// 上游握手的响应头读取上限。
const MAX_HANDSHAKE_HEAD: usize = 32 * 1024;

/// 从 [`proxy::handle_connection`] 传来的升级请求要素。
pub struct WsUpgradeRequest {
    pub headers: Vec<(String, String)>,
    pub leftover: Vec<u8>,
}

enum WsHandshake {
    Upgraded {
        stream: TcpStream,
        leftover: Vec<u8>,
        accept: Option<String>,
        protocol: Option<String>,
        extensions: Option<String>,
    },
    Rejected {
        status: u16,
        body: Vec<u8>,
    },
}

/// 向上游发 WS 升级请求并读取响应头（不消费后续帧）。
async fn upstream_ws_handshake(
    port: u16,
    cookie: &str,
    key: &str,
    version: &str,
    protocol: Option<&str>,
    extensions: Option<&str>,
) -> Result<WsHandshake, String> {
    let connect = tokio::time::timeout(
        Duration::from_secs(5),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await;
    let mut stream = match connect {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return Err(format!("连接上游失败: {e}")),
        Err(_) => return Err("连接上游超时".to_string()),
    };
    let _ = stream.set_nodelay(true);
    let mut req = String::with_capacity(512);
    req.push_str("GET /api/remote.mux HTTP/1.1\r\n");
    req.push_str(&format!("Host: 127.0.0.1:{port}\r\n"));
    req.push_str("Upgrade: websocket\r\n");
    req.push_str("Connection: Upgrade\r\n");
    req.push_str(&format!("Sec-WebSocket-Key: {key}\r\n"));
    req.push_str(&format!("Sec-WebSocket-Version: {version}\r\n"));
    if let Some(p) = protocol {
        req.push_str(&format!("Sec-WebSocket-Protocol: {p}\r\n"));
    }
    if let Some(e) = extensions {
        req.push_str(&format!("Sec-WebSocket-Extensions: {e}\r\n"));
    }
    req.push_str(&format!("Cookie: {cookie}\r\n\r\n"));
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| format!("写上游升级请求失败: {e}"))?;
    let _ = stream.flush().await;

    let mut buf: Vec<u8> = Vec::new();
    let read_head_fut = async {
        loop {
            if let Some(end) = super::proxy::find_head_end(&buf) {
                return Ok::<usize, String>(end);
            }
            if buf.len() > MAX_HANDSHAKE_HEAD {
                return Err("上游响应头过大".to_string());
            }
            let mut tmp = [0u8; 4096];
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|e| format!("读上游握手响应失败: {e}"))?;
            if n == 0 {
                return Err("上游在握手响应前关闭连接".to_string());
            }
            buf.extend_from_slice(&tmp[..n]);
        }
    };
    let head_end = tokio::time::timeout(Duration::from_secs(15), read_head_fut)
        .await
        .map_err(|_| "上游握手响应超时".to_string())??;
    let head = super::proxy::parse_head(&buf[..head_end])?;
    let mut parts = head.first_line.split_whitespace();
    let _ver = parts.next().unwrap_or_default();
    let status: u16 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| format!("上游状态行非法: {}", head.first_line))?;
    let leftover = buf[head_end..].to_vec();
    if status == 101 {
        let accept = header_get(&head.headers, "sec-websocket-accept").map(str::to_string);
        let protocol = header_get(&head.headers, "sec-websocket-protocol").map(str::to_string);
        let extensions = header_get(&head.headers, "sec-websocket-extensions").map(str::to_string);
        return Ok(WsHandshake::Upgraded {
            stream,
            leftover,
            accept,
            protocol,
            extensions,
        });
    }
    // 非 101：读完剩余响应体（close-delimited，短超时、上限 64KB）。
    let mut body = leftover;
    let _ = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if body.len() > 64 * 1024 {
                break;
            }
            let mut tmp = [0u8; 4096];
            match stream.read(&mut tmp).await {
                Ok(0) | Err(_) => break,
                Ok(n) => body.extend_from_slice(&tmp[..n]),
            }
        }
    })
    .await;
    Ok(WsHandshake::Rejected { status, body })
}

/// 把上游的非 101 响应转给客户端（保留状态码，加 `connection: close`）。
fn rejected_bytes(status: u16, body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status} {}\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        reason_phrase(status),
        body.len()
    )
    .into_bytes();
    out.extend_from_slice(body);
    out
}

/// 处理一条 WS 升级连接（由 `proxy::handle_connection` 在路径/前缀校验后调用）。
pub async fn handle_upgrade(
    gw: &std::sync::Arc<Gateway>,
    mut stream: TcpStream,
    req: &WsUpgradeRequest,
    origin: Option<&str>,
) {
    // Origin 必须属于允许列表（浏览器 WS 必带 Origin；缺失视为不允许）
    let Some(o) = origin else {
        let _ = stream
            .write_all(&RawResponse::text(403, "forbidden").serialize())
            .await;
        return;
    };
    if !is_allowed_origin(o, gw.dev_origins) {
        let _ = stream
            .write_all(&RawResponse::text(403, "forbidden").serialize())
            .await;
        return;
    }
    let Some(key) = header_get(&req.headers, "sec-websocket-key").map(str::to_string) else {
        let _ = stream
            .write_all(&RawResponse::text(400, "missing sec-websocket-key").serialize())
            .await;
        return;
    };
    let version = header_get(&req.headers, "sec-websocket-version")
        .unwrap_or("13")
        .to_string();
    let protocol = header_get(&req.headers, "sec-websocket-protocol").map(str::to_string);
    let extensions = header_get(&req.headers, "sec-websocket-extensions").map(str::to_string);

    let Some(session) = gw.current_session() else {
        let resp = RawResponse::json(503, &serde_json::json!({"error": "kernel_starting"}))
            .header("retry-after", "1");
        let _ = stream.write_all(&resp.serialize()).await;
        return;
    };

    let attempt = |cookie: String| {
        let key = key.clone();
        let version = version.clone();
        let protocol = protocol.clone();
        let extensions = extensions.clone();
        async move {
            upstream_ws_handshake(
                session.port,
                &cookie,
                &key,
                &version,
                protocol.as_deref(),
                extensions.as_deref(),
            )
            .await
        }
    };

    let mut result = match attempt(session.cookie.clone()).await {
        Ok(r) => r,
        Err(e) => {
            if e.starts_with("连接上游") || e.contains("连接上游") {
                let resp = RawResponse::json(503, &serde_json::json!({"error": "kernel_starting"}))
                    .header("retry-after", "1");
                let _ = stream.write_all(&resp.serialize()).await;
            } else {
                gw.push_log(&format!("[gateway] WS 上游握手失败: {e}"));
                let _ = stream
                    .write_all(
                        &RawResponse::json(502, &serde_json::json!({"error": "upstream_error"}))
                            .serialize(),
                    )
                    .await;
            }
            return;
        }
    };

    // 401 → 重换 cookie 重放一次
    if matches!(&result, WsHandshake::Rejected { status: 401, .. }) {
        if let Some(fresh) = super::refresh_cookie(gw, &session).await {
            match attempt(fresh.cookie.clone()).await {
                Ok(r) => result = r,
                Err(e) => {
                    gw.push_log(&format!("[gateway] WS 重放握手失败: {e}"));
                    let _ = stream
                        .write_all(
                            &RawResponse::json(
                                502,
                                &serde_json::json!({"error": "upstream_error"}),
                            )
                            .serialize(),
                        )
                        .await;
                    return;
                }
            }
        }
        if matches!(&result, WsHandshake::Rejected { status: 401, .. }) {
            gw.report_auth_failed(session.generation);
        }
    }

    match result {
        WsHandshake::Rejected { status, body } => {
            let _ = stream.write_all(&rejected_bytes(status, &body)).await;
        }
        WsHandshake::Upgraded {
            stream: mut upstream,
            leftover: up_leftover,
            accept,
            protocol: resp_protocol,
            extensions: resp_extensions,
        } => {
            use std::fmt::Write as _;
            let mut out = String::from(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n",
            );
            if let Some(a) = accept {
                let _ = write!(out, "sec-websocket-accept: {a}\r\n");
            }
            if let Some(p) = resp_protocol {
                let _ = write!(out, "sec-websocket-protocol: {p}\r\n");
            }
            if let Some(e) = resp_extensions {
                let _ = write!(out, "sec-websocket-extensions: {e}\r\n");
            }
            out.push_str("\r\n");
            if stream.write_all(out.as_bytes()).await.is_err() {
                return;
            }
            let _ = stream.flush().await;
            // 客户端抢跑字节（握手请求后立刻发的帧）转给上游；上游抢跑字节转给客户端。
            if !req.leftover.is_empty() {
                let _ = upstream.write_all(&req.leftover).await;
            }
            if !up_leftover.is_empty() {
                let _ = stream.write_all(&up_leftover).await;
            }
            // 双向字节透传（半关闭/任一侧断开即结束）。
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut upstream).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gateway::{for_tests, UpstreamSession};
    use crate::paths::Paths;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    async fn run_gateway(gw: Arc<Gateway>) -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                super::super::proxy::handle_connection(gw, stream).await;
            }
        });
        port
    }

    fn temp_base(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "my-chat-ws-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ))
    }

    #[tokio::test]
    async fn ws_valid_handshake_splices_bidirectionally() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let up_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(std::sync::Mutex::new(String::new()));
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut s, _) = upstream.accept().await.unwrap();
                let seen = seen2.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 1024];
                    let head_end = loop {
                        let n = s.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(e) = super::super::proxy::find_head_end(&buf) {
                            break e;
                        }
                    };
                    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
                    *seen.lock().unwrap() = head;
                    let _ = s.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: dummy-accept\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n").await;
                    loop {
                        let n = s.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        if s.write_all(&tmp[..n]).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });
        let base = temp_base("valid");
        let gw = for_tests(
            Paths::new(base.clone()),
            "WSN",
            Some(UpstreamSession {
                generation: 1,
                origin: format!("http://127.0.0.1:{up_port}"),
                port: up_port,
                token: "t".into(),
                cookie: "dsh-auth-k=v1.sig".into(),
            }),
        );
        let gw_port = run_gateway(gw).await;
        let mut c = TcpStream::connect(("127.0.0.1", gw_port)).await.unwrap();
        c.write_all(b"GET /g/WSN/api/remote.mux HTTP/1.1\r\nHost: 127.0.0.1:1\r\nOrigin: http://tauri.localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Extensions: permessage-deflate\r\nCookie: evil=1\r\n\r\n").await.unwrap();
        // 读 101 响应头
        let mut resp = Vec::new();
        let mut tmp = [0u8; 1024];
        let head_end = loop {
            let n = c.read(&mut tmp).await.unwrap();
            assert!(n > 0, "连接提前关闭");
            resp.extend_from_slice(&tmp[..n]);
            if let Some(e) = super::super::proxy::find_head_end(&resp) {
                break e;
            }
        };
        let head = String::from_utf8_lossy(&resp[..head_end]).to_string();
        assert!(
            head.starts_with("HTTP/1.1 101 Switching Protocols\r\n"),
            "{head}"
        );
        assert!(
            head.to_ascii_lowercase()
                .contains("sec-websocket-accept: dummy-accept"),
            "{head}"
        );
        assert!(
            head.to_ascii_lowercase()
                .contains("sec-websocket-extensions: permessage-deflate"),
            "{head}"
        );
        // 双向透传：发一帧字节，回显回来
        c.write_all(b"\x81\x05hello").await.unwrap();
        let mut echo = [0u8; 7];
        c.read_exact(&mut echo).await.unwrap();
        assert_eq!(&echo, b"\x81\x05hello");
        let up_head = seen.lock().unwrap().clone();
        let lower = up_head.to_ascii_lowercase();
        assert!(
            up_head.starts_with("GET /api/remote.mux HTTP/1.1\r\n"),
            "{up_head}"
        );
        assert!(
            lower.contains(&format!("host: 127.0.0.1:{up_port}\r\n")),
            "{up_head}"
        );
        assert!(lower.contains("cookie: dsh-auth-k=v1.sig\r\n"), "{up_head}");
        assert!(
            lower.contains("sec-websocket-key: dghlihnhbxbszsbub25jzq==\r\n")
                || lower.contains(
                    "sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ=="
                        .to_ascii_lowercase()
                        .as_str()
                ),
            "{up_head}"
        );
        assert!(
            lower.contains("sec-websocket-extensions: permessage-deflate\r\n"),
            "{up_head}"
        );
        assert!(!lower.contains("origin:"), "上游不得收到 Origin: {up_head}");
        assert!(!lower.contains("evil=1"), "{up_head}");
    }

    #[tokio::test]
    async fn ws_non_mux_path_or_missing_origin_is_rejected() {
        let base = temp_base("reject");
        let gw = for_tests(
            Paths::new(base.clone()),
            "WSN",
            Some(UpstreamSession {
                generation: 1,
                origin: "http://127.0.0.1:1".into(),
                port: 1,
                token: "t".into(),
                cookie: "c".into(),
            }),
        );
        // 非 mux 路径的 upgrade → 404
        let port = run_gateway(gw.clone()).await;
        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        c.write_all(b"GET /g/WSN/api/session/list HTTP/1.1\r\nHost: x\r\nOrigin: http://tauri.localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: k\r\nSec-WebSocket-Version: 13\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        let _ = c.read_to_end(&mut out).await;
        assert!(
            String::from_utf8_lossy(&out).starts_with("HTTP/1.1 404 Not Found"),
            "{}",
            String::from_utf8_lossy(&out)
        );

        // 缺 Origin → 403
        let port = run_gateway(gw.clone()).await;
        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        c.write_all(b"GET /g/WSN/api/remote.mux HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: k\r\nSec-WebSocket-Version: 13\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        let _ = c.read_to_end(&mut out).await;
        assert!(
            String::from_utf8_lossy(&out).starts_with("HTTP/1.1 403 Forbidden"),
            "{}",
            String::from_utf8_lossy(&out)
        );

        // 非法 Origin → 403
        let port = run_gateway(gw.clone()).await;
        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        c.write_all(b"GET /g/WSN/api/remote.mux HTTP/1.1\r\nHost: x\r\nOrigin: http://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: k\r\nSec-WebSocket-Version: 13\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        let _ = c.read_to_end(&mut out).await;
        assert!(
            String::from_utf8_lossy(&out).starts_with("HTTP/1.1 403 Forbidden"),
            "{}",
            String::from_utf8_lossy(&out)
        );
    }

    #[tokio::test]
    async fn ws_returns_503_when_no_session() {
        let base = temp_base("nosession");
        let gw = for_tests(Paths::new(base.clone()), "WSN", None);
        let port = run_gateway(gw).await;
        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        c.write_all(b"GET /g/WSN/api/remote.mux HTTP/1.1\r\nHost: x\r\nOrigin: http://tauri.localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: k\r\nSec-WebSocket-Version: 13\r\n\r\n").await.unwrap();
        let mut out = Vec::new();
        let _ = c.read_to_end(&mut out).await;
        let s = String::from_utf8_lossy(&out);
        assert!(s.starts_with("HTTP/1.1 503 Service Unavailable"), "{s}");
        assert!(s.contains("kernel_starting"), "{s}");
    }
}
