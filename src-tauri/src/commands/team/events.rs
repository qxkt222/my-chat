// commands/team/events.rs — 团队事件出口与运行期共用能力
//
// 两条运行路径（经理循环 / 子体执行器）都要：
//   - 往 `team-stream` 推事件（本文件负责 payload 形状）
//   - 把落库的模型配置解析成请求层 DTO
//   - 按白名单列举某个 server 当下真实可用的 MCP 工具
//
// 这些能力原先在 manager.rs 里是私有的；子体递归调用（ask_worker）也要用，
// 所以抽到这里由 manager / worker 共用，避免两份实现漂移。

use super::protocol::McpToolInfo;
use crate::commands::chat::ModelConfig;
use std::collections::BTreeSet;
use tauri::{AppHandle, Emitter};

pub const TEAM_STREAM_EVENT: &str = "team-stream";

/// 推一条团队事件。`extra` 是对象时逐字段并入 payload；不是对象就忽略。
pub fn emit(app: &AppHandle, request_id: &str, kind: &str, extra: serde_json::Value) {
    let mut payload = serde_json::json!({
        "request_id": request_id,
        "kind": kind,
    });
    if let (Some(obj), Some(extra)) = (payload.as_object_mut(), extra.as_object()) {
        for (k, v) in extra {
            obj.insert(k.clone(), v.clone());
        }
    }
    let _ = app.emit(TEAM_STREAM_EVENT, payload);
}

/// 把落库的模型配置转成请求层 DTO。`list_models_decrypted` 已经解过密，
/// 明文就放在 `api_key_encrypted` 字段里（字段名保持不变，这是既有约定）。
pub(crate) fn resolve_model(name: &str) -> Result<ModelConfig, String> {
    if name.trim().is_empty() {
        return Err("模型名为空".to_string());
    }
    let m = crate::db::settings::list_models_decrypted()?
        .into_iter()
        .find(|m| m.name == name)
        .ok_or_else(|| format!("找不到名为 `{name}` 的模型配置"))?;
    Ok(ModelConfig {
        name: m.name,
        api_url: m.api_url,
        api_key: m.api_key_encrypted,
        model: m.model,
        provider: m.provider,
    })
}

/// 把白名单里出现的 server 的工具列出来。只查白名单涉及的 server，
/// 不扫全部——每个 server 都要起子进程，全扫会很慢。
///
/// 返回 `(工具列表, 失败的 server)`。**失败不再静默吞掉**：server 未启用或
/// 进程起不来时，调用方会把这种「无工具」如实降级成 Partial，让经理能判断
/// 是任务没做成还是工具根本没加载出来。
pub(crate) async fn load_available_tools(allowed: &[String]) -> (Vec<McpToolInfo>, Vec<String>) {
    let servers: BTreeSet<&str> = allowed
        .iter()
        .filter_map(|a| a.split_once('/').map(|(s, _)| s))
        .collect();

    let mut out = Vec::new();
    let mut failed = Vec::new();
    for server in servers {
        match crate::commands::mcp::mcp_list_tools(server.to_string()).await {
            Ok(list) => {
                for t in list {
                    out.push(McpToolInfo {
                        server_id: server.to_string(),
                        name: t.name,
                        description: t.description,
                        input_schema: t.input_schema,
                    });
                }
            }
            Err(_) => failed.push(server.to_string()),
        }
    }
    (out, failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_model_rejects_empty_name() {
        assert!(resolve_model("").is_err());
        assert!(resolve_model("   ").is_err());
    }

    #[test]
    fn stream_event_name_is_stable() {
        // 前端按这个字符串订阅，改名等于静默断流
        assert_eq!(TEAM_STREAM_EVENT, "team-stream");
    }
}
