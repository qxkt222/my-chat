//! MCP 测试共用的临时 sled 库与夹具。

use super::grants::McpGrant;
use super::permissions::McpPermission;
use super::servers::McpServer;
use std::collections::HashMap;

pub(super) fn perm(server: &str, tool: &str, action: &str) -> McpPermission {
    McpPermission {
        server_id: server.to_string(),
        tool: tool.to_string(),
        action: action.to_string(),
    }
}

pub(super) fn grant(server: &str, tool: &str) -> McpGrant {
    McpGrant {
        server_id: server.to_string(),
        tool: tool.to_string(),
        expires_at: 0,
    }
}

pub(super) fn mcp_server(command: &str, env: &[(&str, &str)]) -> McpServer {
    McpServer {
        id: "s1".to_string(),
        name: "测试服务器".to_string(),
        command: command.to_string(),
        args: Vec::new(),
        env: env
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect(),
        enabled: true,
        created_at: "2026-01-01T00:00:00.000Z".to_string(),
    }
}

// ── RS-01 三态权限判定 ─────────────────────────────

/// 临时 sled 库：tree 与 db 都要在删目录前显式释放，
/// 否则 Windows 上句柄未关，`remove_dir_all` 会静默失败留下垃圾。
pub(super) struct TempSledTree {
    dir: std::path::PathBuf,
    db: Option<sled::Db>,
    tree: Option<sled::Tree>,
}

impl TempSledTree {
    pub(super) fn new(tag: &str, tree_name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("mychat-mcp-{tag}-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = sled::open(&dir).expect("打开临时 sled");
        let tree = db.open_tree(tree_name).expect("打开临时 tree");
        Self {
            dir,
            db: Some(db),
            tree: Some(tree),
        }
    }

    pub(super) fn tree(&self) -> &sled::Tree {
        self.tree.as_ref().expect("tree 存活")
    }
}

impl Drop for TempSledTree {
    fn drop(&mut self) {
        self.tree.take();
        self.db.take();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub(super) fn pair(server: &str, tool: &str) -> (String, String) {
    (server.to_string(), tool.to_string())
}

// ── T-042 env 加密落盘 ──────────────────────────────

#[cfg(windows)]
pub(super) fn pid_is_alive(pid: u32) -> bool {
    let filter = format!("PID eq {pid}");
    std::process::Command::new("tasklist")
        .args(["/FI", filter.as_str(), "/NH", "/FO", "CSV"])
        .output()
        .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\"")))
}

#[cfg(windows)]
pub(super) async fn wait_until_dead(pid: u32) -> bool {
    for _ in 0..40 {
        if !pid_is_alive(pid) {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    false
}

/// 轮询辅助进程写出的孙进程 PID（辅助进程启动 + 落盘需要一点时间）。
#[cfg(windows)]
pub(super) async fn read_helper_pid(path: &std::path::Path) -> Option<u32> {
    for _ in 0..100 {
        if let Ok(text) = std::fs::read_to_string(path) {
            if let Ok(pid) = text.trim().parse::<u32>() {
                return Some(pid);
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    None
}
