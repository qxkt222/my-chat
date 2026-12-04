//! JSON-RPC 握手与调用（含总时限）。

use super::constants::STDERR_TAIL_MAX_LINES;
use super::process::{ChildGuard, StdoutLines};
use super::servers::{validate_server, McpServer};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};

/// `rpc_call` 的超时参数。生产路径用 [`RpcTimeouts::DEFAULT`]；测试注入毫秒级
/// 超时，快速覆盖「超时 → 清理」分支而不必真等 15s / 2min。
#[derive(Clone, Copy)]
struct RpcTimeouts {
    handshake: std::time::Duration,
    call: std::time::Duration,
    /// 整个 `rpc_call`（握手 + 调用）的总时限。没有它时，服务器只要每秒发一条
    /// notification 就能把每次「单行等待」重新计时，调用永不超时（T-052）。
    total: std::time::Duration,
}

impl RpcTimeouts {
    const DEFAULT: Self = Self {
        handshake: std::time::Duration::from_secs(15),
        call: std::time::Duration::from_mins(2),
        total: std::time::Duration::from_secs(15 + 120),
    };
}

/// JSON-RPC call over the server's stdio; spawns, handshakes, calls, kills.
pub(super) async fn rpc_call(
    server: &McpServer,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    rpc_call_with_timeouts(server, method, params, RpcTimeouts::DEFAULT).await
}

/// 失败信息附上 stderr 尾部；没有输出时保持原文案。
fn with_stderr_tail(err: String, tail: &str) -> String {
    let tail = tail.trim_end();
    if tail.is_empty() {
        return err;
    }
    format!("{err}\n--- MCP stderr（最后 {STDERR_TAIL_MAX_LINES} 行） ---\n{tail}")
}

/// `rpc_call` 的可注入超时版本：测试用短超时覆盖「超时后清理」路径。
async fn rpc_call_with_timeouts(
    server: &McpServer,
    method: &str,
    params: serde_json::Value,
    timeouts: RpcTimeouts,
) -> Result<serde_json::Value, String> {
    // 保存与恢复是两条入口：从备份/旧数据恢复进来的记录没经过 mcp_save_server，
    // 必须在这里再校验一次，否则带 PATH/NODE_OPTIONS 的旧记录照样会被执行（T-051）。
    validate_server(server)?;
    let mut cmd = Command::new(&server.command);
    cmd.args(&server.args);
    for (k, v) in &server.env {
        cmd.env(k, v);
    }
    // 默认 false：Child 被 drop 时子进程会继续活着。任何提前 return 都会
    // 留下一个 MCP 进程，因此必须显式打开。
    cmd.kill_on_drop(true);
    let child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 MCP 服务器失败: {e}"))?;

    let mut guard = ChildGuard::new(child);
    let (mut stdin, stdout, stderr) = guard.take_pipes()?;
    let mut reader = BufReader::new(stdout).lines();
    guard.attach_stderr_drain(stderr);

    // 握手/调用内部的所有错误都从这里返回，清理在下方统一执行——
    // 不在每个 return 前手写 kill，避免再次漏掉某条路径。
    //
    // 总时限包住整个交换：单行等待的超时会被持续到达的 notification/空行
    // 不断重置，只有总时限才挡得住「服务器刷通知永不回包」（T-052）。
    let outcome = match tokio::time::timeout(
        timeouts.total,
        rpc_exchange(&mut stdin, &mut reader, method, params, timeouts),
    )
    .await
    {
        Ok(result) => result,
        Err(_) => Err(format!(
            "MCP 调用总超时（{} 秒内未完成 {method}；服务器可能持续发送通知而未回包）",
            timeouts.total.as_secs()
        )),
    };
    let (_, _, stderr_tail) = guard.cleanup().await;

    let result = outcome.map_err(|e| with_stderr_tail(e, &stderr_tail))?;
    if let Some(e) = result["error"].as_object() {
        return Err(with_stderr_tail(
            format!(
                "MCP {} 错误: {}",
                method,
                e["message"].as_str().unwrap_or("?")
            ),
            &stderr_tail,
        ));
    }
    Ok(result["result"].clone())
}

/// 握手 + 实际方法调用。返回 id=2 的完整响应（协议错误也包含在内），
/// 清理时机由调用方统一负责。
async fn rpc_exchange(
    stdin: &mut ChildStdin,
    reader: &mut StdoutLines,
    method: &str,
    params: serde_json::Value,
    timeouts: RpcTimeouts,
) -> Result<serde_json::Value, String> {
    // 1. initialize
    let init = serde_json::json!({
        "jsonrpc": "2.0", "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "my-chat", "version": "0.2.0" }
        }
    });
    stdin
        .write_all(format!("{init}\n").as_bytes())
        .await
        .map_err(|e| format!("写 stdin: {e}"))?;
    stdin.flush().await.ok();

    // Read until id=1 response
    loop {
        let line = match tokio::time::timeout(timeouts.handshake, reader.next_line()).await {
            Ok(Ok(Some(l))) => l,
            Ok(Ok(None)) => return Err("MCP 服务器提前退出（请检查 command/args）".to_string()),
            Ok(Err(e)) => return Err(format!("读 stdout: {e}")),
            Err(_) => return Err("MCP 握手超时".to_string()),
        };
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
            if v["id"] == 1 {
                if let Some(e) = v["error"].as_object() {
                    return Err(format!(
                        "initialize 错误: {}",
                        e["message"].as_str().unwrap_or("?")
                    ));
                }
                break;
            }
        }
    }

    // 2. notifications/initialized
    let init_notif = serde_json::json!({
        "jsonrpc": "2.0", "method": "notifications/initialized", "params": {}
    });
    stdin
        .write_all(format!("{init_notif}\n").as_bytes())
        .await
        .ok();
    stdin.flush().await.ok();

    // 3. actual method call
    let id: u64 = 2;
    let req = serde_json::json!({
        "jsonrpc": "2.0", "id": id,
        "method": method,
        "params": params,
    });
    stdin
        .write_all(format!("{req}\n").as_bytes())
        .await
        .map_err(|e| format!("写 stdin: {e}"))?;
    stdin.flush().await.ok();

    loop {
        let line = match tokio::time::timeout(timeouts.call, reader.next_line()).await {
            Ok(Ok(Some(l))) => l,
            Ok(Ok(None)) => return Err("MCP 服务器提前退出".to_string()),
            Ok(Err(e)) => return Err(format!("读 stdout: {e}")),
            Err(_) => return Err(format!("MCP 请求超时（{method}）")),
        };
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
            if v["id"] == id {
                return Ok(v);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::mcp::test_util::*;
    /// 真机测试（Windows）：握手超时路径结束后，父进程与孙进程都必须退出。
    /// 走的是真实的 `rpc_call` 超时分支，而不是只测 cleanup 单元。
    #[cfg(windows)]
    #[tokio::test]
    async fn handshake_timeout_kills_whole_process_tree() {
        let pid_file =
            std::env::temp_dir().join(format!("mychat-mcp-tree-{}.pid", uuid::Uuid::new_v4()));
        let _ = std::fs::remove_file(&pid_file);
        let mut server = mcp_server("", &[]);
        server.command = std::env::current_exe()
            .expect("取当前测试可执行文件")
            .to_string_lossy()
            .into_owned();
        server.args.push("mcp_process_tree_helper".to_string());
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_PIDFILE".to_string(),
            pid_file.to_string_lossy().into_owned(),
        );
        let timeouts = RpcTimeouts {
            handshake: std::time::Duration::from_secs(3),
            call: std::time::Duration::from_secs(3),
            total: std::time::Duration::from_secs(10),
        };

        let err = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            rpc_call_with_timeouts(&server, "tools/list", serde_json::json!({}), timeouts),
        )
        .await
        .expect("超时清理不得挂起（挂起说明子进程没被杀掉）")
        .expect_err("装死的服务器必须触发握手超时");
        assert!(err.contains("握手超时"), "错误应为握手超时：{err}");

        // 辅助进程启动很快；稍等 PID 文件落盘（超时窗口内应已写好）。
        let grandchild = read_helper_pid(&pid_file)
            .await
            .expect("辅助进程未写出孙进程 PID（没启动成功？）");
        assert!(
            wait_until_dead(grandchild).await,
            "孙进程 {grandchild} 未随 MCP 进程树一起清理"
        );
        let _ = std::fs::remove_file(&pid_file);
    }

    /// 真机测试（Windows）：「tools/call 2 分钟无响应」的短超时版本。
    /// 辅助进程先回 initialize（过握手），再对 tools/list 装死；调用阶段超时后
    /// 同样必须清掉父进程与孙进程。
    #[cfg(windows)]
    #[tokio::test]
    async fn call_timeout_kills_whole_process_tree() {
        let pid_file =
            std::env::temp_dir().join(format!("mychat-mcp-tree-{}.pid", uuid::Uuid::new_v4()));
        let _ = std::fs::remove_file(&pid_file);
        let mut server = mcp_server("", &[]);
        server.command = std::env::current_exe()
            .expect("取当前测试可执行文件")
            .to_string_lossy()
            .into_owned();
        // --nocapture：辅助进程要真的写 stdout（libtest 默认会吞掉 println!）。
        server.args = vec![
            "mcp_process_tree_helper".to_string(),
            "--nocapture".to_string(),
        ];
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_PIDFILE".to_string(),
            pid_file.to_string_lossy().into_owned(),
        );
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_MODE".to_string(),
            "init_then_hang".to_string(),
        );
        let timeouts = RpcTimeouts {
            handshake: std::time::Duration::from_secs(5),
            call: std::time::Duration::from_millis(1500),
            total: std::time::Duration::from_secs(10),
        };

        let err = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            rpc_call_with_timeouts(&server, "tools/list", serde_json::json!({}), timeouts),
        )
        .await
        .expect("超时清理不得挂起（挂起说明子进程没被杀掉）")
        .expect_err("不回 tools/list 的服务器必须触发调用超时");
        assert!(err.contains("请求超时"), "错误应为调用超时：{err}");

        let grandchild = read_helper_pid(&pid_file)
            .await
            .expect("辅助进程未写出孙进程 PID（没启动成功？）");
        assert!(
            wait_until_dead(grandchild).await,
            "孙进程 {grandchild} 未随 MCP 进程树一起清理"
        );
        let _ = std::fs::remove_file(&pid_file);
    }

    /// 正例：总时限存在时，正常握手 + 回包不受影响。
    #[cfg(windows)]
    #[tokio::test]
    async fn normal_call_succeeds_with_total_timeout() {
        let mut server = mcp_server("", &[]);
        server.command = std::env::current_exe()
            .expect("取当前测试可执行文件")
            .to_string_lossy()
            .into_owned();
        server.args = vec![
            "mcp_process_tree_helper".to_string(),
            "--nocapture".to_string(),
        ];
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_PIDFILE".to_string(),
            std::env::temp_dir()
                .join(format!("mychat-mcp-ok-{}.pid", uuid::Uuid::new_v4()))
                .to_string_lossy()
                .into_owned(),
        );
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_MODE".to_string(),
            "echo_tools".to_string(),
        );
        let timeouts = RpcTimeouts {
            handshake: std::time::Duration::from_secs(5),
            call: std::time::Duration::from_secs(5),
            total: std::time::Duration::from_secs(10),
        };

        let result = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            rpc_call_with_timeouts(&server, "tools/list", serde_json::json!({}), timeouts),
        )
        .await
        .expect("正常调用不得挂起")
        .expect("正常调用应成功");
        assert_eq!(result["tools"].as_array().map(Vec::len), Some(0));
    }

    /// T-053：服务器往 stderr 写错误后退出，错误信息必须带上该行。
    #[cfg(windows)]
    #[tokio::test]
    async fn startup_failure_includes_stderr_tail() {
        let mut server = mcp_server("", &[]);
        server.command = std::env::current_exe()
            .expect("取当前测试可执行文件")
            .to_string_lossy()
            .into_owned();
        server.args = vec![
            "mcp_process_tree_helper".to_string(),
            "--nocapture".to_string(),
        ];
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_PIDFILE".to_string(),
            std::env::temp_dir()
                .join(format!("mychat-mcp-err-{}.pid", uuid::Uuid::new_v4()))
                .to_string_lossy()
                .into_owned(),
        );
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_MODE".to_string(),
            "stderr_then_exit".to_string(),
        );
        let timeouts = RpcTimeouts {
            handshake: std::time::Duration::from_secs(5),
            call: std::time::Duration::from_secs(5),
            total: std::time::Duration::from_secs(10),
        };

        let err = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            rpc_call_with_timeouts(&server, "tools/list", serde_json::json!({}), timeouts),
        )
        .await
        .expect("失败路径不得挂起")
        .expect_err("提前退出的服务器必须报错");
        assert!(
            err.contains("mcp boom: missing config file"),
            "错误信息必须包含 stderr 尾部：{err}"
        );
    }

    /// T-052：服务器持续发 notification 时，单行等待会被不断重置；
    /// 整个调用必须被总时限掐断。
    #[cfg(windows)]
    #[tokio::test]
    async fn notification_flood_hits_total_timeout() {
        let mut server = mcp_server("", &[]);
        server.command = std::env::current_exe()
            .expect("取当前测试可执行文件")
            .to_string_lossy()
            .into_owned();
        server.args = vec![
            "mcp_process_tree_helper".to_string(),
            "--nocapture".to_string(),
        ];
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_PIDFILE".to_string(),
            std::env::temp_dir()
                .join(format!("mychat-mcp-flood-{}.pid", uuid::Uuid::new_v4()))
                .to_string_lossy()
                .into_owned(),
        );
        server.env.insert(
            "MYCHAT_MCP_TEST_HELPER_MODE".to_string(),
            "init_then_flood".to_string(),
        );
        let timeouts = RpcTimeouts {
            handshake: std::time::Duration::from_secs(5),
            call: std::time::Duration::from_secs(5),
            total: std::time::Duration::from_millis(1200),
        };

        let err = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            rpc_call_with_timeouts(&server, "tools/list", serde_json::json!({}), timeouts),
        )
        .await
        .expect("总时限必须生效（挂起说明通知流可以无限延长调用）")
        .expect_err("持续刷通知的服务器必须失败");
        assert!(err.contains("总超时"), "错误应为总超时：{err}");
    }

    /// T-051：从备份/旧数据恢复进来的记录不经 `mcp_save_server`，
    /// 必须在启动前再校验一次，高危 env 直接拒绝。
    #[tokio::test]
    async fn blocked_env_is_rejected_at_spawn_even_if_not_saved_through_command() {
        let mut server = mcp_server("definitely-not-a-real-mcp-command", &[]);
        server
            .env
            .insert("NODE_OPTIONS".to_string(), "--require evil.js".to_string());
        let timeouts = RpcTimeouts {
            handshake: std::time::Duration::from_millis(100),
            call: std::time::Duration::from_millis(100),
            total: std::time::Duration::from_millis(500),
        };

        let err = rpc_call_with_timeouts(&server, "tools/list", serde_json::json!({}), timeouts)
            .await
            .expect_err("高危 env 必须在启动前被拒绝");
        assert!(err.contains("NODE_OPTIONS"), "错误应点名被拒的键：{err}");
        assert!(
            !err.contains("启动 MCP 服务器失败"),
            "必须在 spawn 之前拒绝，而不是执行后失败：{err}"
        );
    }
}
