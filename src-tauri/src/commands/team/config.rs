// commands/team/config.rs — 多智能体团队：配置 CRUD 命令
//
// 编排运行时（经理 / 子体 / agent loop）在本目录其它文件里。配置与运行
// 分开：团队定义要在重启后仍在，一次运行的过程记录不需要。

use crate::db::team_messages::{self, TeamMessage};
use crate::db::teams::{self, TeamConfig};

#[tauri::command]
pub fn team_list() -> Result<Vec<TeamConfig>, String> {
    teams::list_teams()
}

/// 保存（新建或更新）。`created_at` / `updated_at` 由前端生成 ISO 字符串：
/// 后端没有 chrono，而 ISO-8601 的字典序与时间序一致，排序不受影响。
#[tauri::command]
pub fn team_save(team: TeamConfig) -> Result<(), String> {
    teams::save_team(&team)
}

#[tauri::command]
pub fn team_get(id: String) -> Result<Option<TeamConfig>, String> {
    teams::get_team(&id)
}

/// 删除团队并级联清理它的对话历史。
///
/// 先删配置、后清消息：消息清理失败只会留下无主孤儿（可重试），反过来则
/// 可能团队还在、历史已经没了——用户不可恢复。
#[tauri::command]
pub fn team_delete(id: String) -> Result<(), String> {
    team_messages::delete_team_cascade(&id)?;
    Ok(())
}

// ── 团队对话历史（契约冻结）────────────────────────────
//
// team_save_message(team_id, role, content, created_at) -> ()
// team_list_messages(team_id) -> Vec<{role, content, created_at}>

#[tauri::command]
pub fn team_save_message(
    team_id: String,
    role: String,
    content: String,
    created_at: String,
) -> Result<(), String> {
    team_messages::save_message(
        &team_id,
        &TeamMessage {
            role,
            content,
            created_at,
        },
    )
}

#[tauri::command]
pub fn team_list_messages(team_id: String) -> Result<Vec<TeamMessage>, String> {
    team_messages::list_messages(&team_id)
}

#[cfg(test)]
mod tests {
    use crate::db::teams::{ManagerSpec, TeamConfig, WorkerBudget, WorkerSpec, TEAM_TREE};

    fn sample() -> TeamConfig {
        TeamConfig {
            id: "t".into(),
            name: "团队".into(),
            manager: ManagerSpec {
                model: "deepseek-chat".into(),
                system_prompt: "你是经理".into(),
                temperature: None,
            },
            workers: vec![WorkerSpec {
                id: "w".into(),
                name: "工人".into(),
                description: "干活".into(),
                system_prompt: "你是工人".into(),
                model: String::new(),
                skills: vec![],
                mcp_tools: vec![],
                can_talk_to: vec![],
                budget: WorkerBudget::default(),
                persistent: false,
                enabled: true,
            }],
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        }
    }

    /// 命令层只是转发：这里验证参数 JSON 能被反序列化成 `TeamConfig`。
    #[test]
    fn team_config_roundtrips_through_json() {
        let cfg = sample();
        let json = serde_json::to_string(&cfg).expect("序列化");
        let back: TeamConfig = serde_json::from_str(&json).expect("反序列化");
        assert_eq!(back, cfg);
    }

    #[test]
    fn tree_name_is_stable() {
        // 改名会让已有用户的团队配置「消失」，钉住。
        assert_eq!(TEAM_TREE, "teams");
    }
}
