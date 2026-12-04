//! 权限询问：向前端发事件并等待回执。

use super::audit::redact_args_preview;
use super::constants::{MCP_PERMISSION_REQUEST_EVENT, PERMISSION_TIMEOUT_SECS};
use super::permissions::{save_permission, McpPermission};
use super::servers::McpServer;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::Emitter;

/// 等待前端回执的挂起请求。
struct PendingPermission {
    sender: tokio::sync::oneshot::Sender<bool>,
    server_id: String,
    tool: String,
}

static PENDING_PERMISSIONS: LazyLock<Mutex<HashMap<String, PendingPermission>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 向前端发事件并等待用户答复。超时 / 通道断开一律按拒绝处理。
pub(super) async fn request_permission(
    app: &tauri::AppHandle,
    server: &McpServer,
    tool: &str,
    arguments: &serde_json::Value,
) -> Result<bool, String> {
    let request_id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    {
        let mut pending = PENDING_PERMISSIONS
            .lock()
            .map_err(|_| "权限请求表已损坏".to_string())?;
        pending.insert(
            request_id.clone(),
            PendingPermission {
                sender: tx,
                server_id: server.id.clone(),
                tool: tool.to_string(),
            },
        );
    }

    let payload = serde_json::json!({
        "request_id": request_id,
        "server_id": server.id,
        "server_name": server.name,
        "tool": tool,
        "args_preview": redact_args_preview(arguments, 200),
    });
    if let Err(e) = app.emit(MCP_PERMISSION_REQUEST_EVENT, payload) {
        if let Ok(mut pending) = PENDING_PERMISSIONS.lock() {
            pending.remove(&request_id);
        }
        return Err(format!("发送权限请求失败: {e}"));
    }

    match tokio::time::timeout(std::time::Duration::from_secs(PERMISSION_TIMEOUT_SECS), rx).await {
        Ok(Ok(allowed)) => Ok(allowed),
        Ok(Err(_)) => Err("权限请求通道已关闭，已拒绝".to_string()),
        Err(_) => {
            if let Ok(mut pending) = PENDING_PERMISSIONS.lock() {
                pending.remove(&request_id);
            }
            Err(format!(
                "权限请求超时（{PERMISSION_TIMEOUT_SECS} 秒未响应），已拒绝"
            ))
        }
    }
}

/// 前端回执：`answer ∈ allow|deny`；`remember=true` 时写回权限策略。
#[tauri::command]
pub fn mcp_resolve_permission(
    request_id: String,
    answer: String,
    remember: bool,
) -> Result<(), String> {
    let allow = match answer.as_str() {
        "allow" => true,
        "deny" => false,
        other => return Err(format!("answer 只能是 allow 或 deny（收到 {other}）")),
    };

    // 先取元数据但不移除：写权限失败时请求仍可重试。
    let (server_id, tool) = {
        let pending = PENDING_PERMISSIONS
            .lock()
            .map_err(|_| "权限请求表已损坏".to_string())?;
        let p = pending
            .get(&request_id)
            .ok_or_else(|| "权限请求不存在或已过期".to_string())?;
        (p.server_id.clone(), p.tool.clone())
    };

    if remember {
        save_permission(&McpPermission {
            server_id,
            tool,
            action: if allow {
                "allow".to_string()
            } else {
                "deny".to_string()
            },
        })?;
    }

    let pending = PENDING_PERMISSIONS
        .lock()
        .map_err(|_| "权限请求表已损坏".to_string())?
        .remove(&request_id)
        .ok_or_else(|| "权限请求已过期".to_string())?;
    pending
        .sender
        .send(allow)
        .map_err(|_| "权限请求已过期".to_string())?;
    Ok(())
}
