// db/teams.rs — 多智能体团队配置（TeamConfig / WorkerSpec）CRUD
//
// 团队 = 一个经理 + 若干子智能体。本模块只管**配置**，不管运行；
// 运行时编排在 commands/team/ 下。
//
// 存储：sled tree "teams"，键 "team:<id>"，值为 JSON。
// 读取一律走 try_scan_prefix：坏记录必须留痕而不是静默变成「团队没了」。

use super::{key, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

pub const TEAM_TREE: &str = "teams";
const TEAM_PREFIX: &str = "team";

/// 单个子智能体的运行预算。三重上限缺一不可：
/// - `max_tokens`：防烧钱
/// - `max_steps`：防循环
/// - `timeout_secs`：防卡死（单步调用挂了也不至于让整个团队永远转）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WorkerBudget {
    pub max_tokens: u32,
    pub max_steps: u32,
    pub timeout_secs: u64,
}

impl Default for WorkerBudget {
    fn default() -> Self {
        Self {
            max_tokens: 32_000,
            max_steps: 8,
            timeout_secs: 300,
        }
    }
}

/// 子智能体的**定义**。一次性子体跑完就销毁，转正（persistent=true）后
/// 才长期留在团队配置里。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WorkerSpec {
    pub id: String,
    pub name: String,
    /// 一句话能力描述 —— 经理据此决定派什么活（会拼进经理的 tool 描述）
    pub description: String,
    /// 子体自己的 system prompt（人设 + 职责 + 输出格式要求）
    pub system_prompt: String,
    /// 引用 models 树里的模型名；空 = 跟随经理模型
    #[serde(default)]
    pub model: String,
    /// 技能 id 列表
    #[serde(default)]
    pub skills: Vec<String>,
    /// MCP 工具白名单，格式 `server_id/tool_name`
    #[serde(default)]
    pub mcp_tools: Vec<String>,
    /// 经理授予的横向通信权限：可以主动联系哪些 worker id。
    /// 空 = 只能对经理汇报（默认最保守）。
    #[serde(default)]
    pub can_talk_to: Vec<String>,
    #[serde(default)]
    pub budget: WorkerBudget,
    /// 转正后为 true：常驻在团队配置里，不会跑完即销毁
    #[serde(default)]
    pub persistent: bool,
    /// 是否参与派活。禁用后经理看不到它，但配置保留，可随时重新启用。
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// 经理的配置。经理自己不动手，只解析命令 + 派活，所以只有模型和提示词。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ManagerSpec {
    /// 引用 models 树里的模型名
    pub model: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub temperature: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TeamConfig {
    pub id: String,
    pub name: String,
    pub manager: ManagerSpec,
    #[serde(default)]
    pub workers: Vec<WorkerSpec>,
    pub created_at: String,
    pub updated_at: String,
}

impl TeamConfig {
    /// 经理模型缺失时回退到 fallback，避免「配了团队但经理跑不起来」。
    pub fn manager_model_or<'a>(&'a self, fallback: &'a str) -> &'a str {
        if self.manager.model.is_empty() {
            fallback
        } else {
            &self.manager.model
        }
    }

    /// 子体实际使用的模型：自己没配就跟随经理。
    pub fn worker_model<'a>(&'a self, w: &'a WorkerSpec) -> &'a str {
        if w.model.is_empty() {
            self.manager_model_or("")
        } else {
            &w.model
        }
    }
}

fn serialize(t: &TeamConfig) -> Result<Vec<u8>, String> {
    serde_json::to_vec(t).map_err(|e| format!("Ser: {e}"))
}

/// 往指定 tree 写一份团队配置（测试用注入式版本）。
pub(crate) fn save_team_in(t: &sled::Tree, team: &TeamConfig) -> Result<(), String> {
    t.insert(key(TEAM_PREFIX, &team.id), serialize(team)?)
        .map_err(|e| format!("Save: {e}"))?;
    Ok(())
}

/// 从指定 tree 读全部团队；坏记录留痕后跳过，不拖垮整份列表（T-037 同款口径）。
pub(crate) fn list_teams_in(t: &sled::Tree) -> Result<Vec<TeamConfig>, String> {
    let mut out = Vec::new();
    for (k, v) in try_scan_prefix(t, &format!("{TEAM_PREFIX}:"))? {
        match serde_json::from_slice::<TeamConfig>(&v) {
            Ok(team) => out.push(team),
            Err(e) => super::log_corrupt_record("teams", &k, &e.to_string()),
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(out)
}

pub(crate) fn get_team_in(t: &sled::Tree, id: &str) -> Result<Option<TeamConfig>, String> {
    let Some(raw) = t
        .get(key(TEAM_PREFIX, id))
        .map_err(|e| format!("Get: {e}"))?
    else {
        return Ok(None);
    };
    serde_json::from_slice(&raw)
        .map(Some)
        .map_err(|e| format!("Corrupt team '{id}': {e}"))
}

pub(crate) fn delete_team_in(t: &sled::Tree, id: &str) -> Result<(), String> {
    t.remove(key(TEAM_PREFIX, id))
        .map_err(|e| format!("Del: {e}"))?;
    Ok(())
}

pub fn save_team(team: &TeamConfig) -> Result<(), String> {
    save_team_in(&tree(TEAM_TREE)?, team)
}

pub fn list_teams() -> Result<Vec<TeamConfig>, String> {
    list_teams_in(&tree(TEAM_TREE)?)
}

pub fn get_team(id: &str) -> Result<Option<TeamConfig>, String> {
    get_team_in(&tree(TEAM_TREE)?, id)
}

/// 只删团队配置。命令层现在走 `team_messages::delete_team_cascade`（配置 +
/// 历史一起清），因此本函数在生产路径上不再被直接调用；保留它是因为
/// 「只删配置」仍是 db 层的合法原子操作，单测与未来的维护命令都可能用到。
#[allow(dead_code)]
pub fn delete_team(id: &str) -> Result<(), String> {
    delete_team_in(&tree(TEAM_TREE)?, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// 隔离的临时 sled 库；`Drop` 时先关库再删目录，绝不碰用户 `%APPDATA%`。
    struct TempDb {
        dir: PathBuf,
        db: Option<sled::Db>,
    }

    impl TempDb {
        fn new() -> Self {
            let dir =
                std::env::temp_dir().join(format!("mychat-teams-test-{}", uuid::Uuid::new_v4()));
            let db = sled::open(&dir).expect("打开临时 sled 库");
            Self { dir, db: Some(db) }
        }

        fn tree(&self) -> sled::Tree {
            self.db
                .as_ref()
                .expect("库未关闭")
                .open_tree(TEAM_TREE)
                .expect("打开 teams tree")
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            // 先释放 sled 句柄——Windows 上文件仍被占用时删不掉目录
            self.db.take();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn worker(id: &str, name: &str) -> WorkerSpec {
        WorkerSpec {
            id: id.to_string(),
            name: name.to_string(),
            description: format!("{name} 的职责"),
            system_prompt: "你是子智能体".to_string(),
            model: "deepseek-chat".to_string(),
            skills: vec!["sk-1".to_string()],
            mcp_tools: vec!["srv/search".to_string()],
            can_talk_to: vec![],
            budget: WorkerBudget::default(),
            persistent: false,
            enabled: true,
        }
    }

    fn team(id: &str, updated_at: &str) -> TeamConfig {
        TeamConfig {
            id: id.to_string(),
            name: format!("团队 {id}"),
            manager: ManagerSpec {
                model: "deepseek-chat".to_string(),
                system_prompt: "你是经理".to_string(),
                temperature: Some(0.3),
            },
            workers: vec![worker("w1", "研究员"), worker("w2", "写手")],
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: updated_at.to_string(),
        }
    }

    #[test]
    fn roundtrip_preserves_every_field() {
        let db = TempDb::new();
        let t = db.tree();
        let original = team("t1", "2026-01-02T00:00:00Z");

        save_team_in(&t, &original).expect("保存");
        let loaded = get_team_in(&t, "t1").expect("读取").expect("存在");

        assert_eq!(loaded, original, "往返后必须逐字段相等");
        assert_eq!(loaded.workers[0].budget, WorkerBudget::default());
    }

    #[test]
    fn legacy_json_without_new_fields_parses_with_defaults() {
        // 早期版本只有 id/name/manager/workers(仅 id,name)/时间戳。
        // 缺 budget / can_talk_to / persistent / mcp_tools 时必须能读出来。
        let legacy = r#"{
            "id": "old",
            "name": "旧团队",
            "manager": {"model": "deepseek-chat"},
            "workers": [{
                "id": "w1",
                "name": "老员工",
                "description": "旧数据",
                "system_prompt": "p"
            }],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z"
        }"#;
        let parsed: TeamConfig = serde_json::from_str(legacy).expect("旧 JSON 必须能解析");

        let w = &parsed.workers[0];
        assert_eq!(w.budget, WorkerBudget::default(), "缺 budget 用默认");
        assert!(w.can_talk_to.is_empty(), "缺通信权限默认不能横向联系");
        assert!(!w.persistent, "缺 persistent 默认一次性");
        assert!(w.mcp_tools.is_empty(), "缺 MCP 白名单默认无工具");
        assert!(w.enabled, "缺 enabled 默认启用");
        assert_eq!(parsed.manager.temperature, None);
    }

    #[test]
    fn disabled_flag_survives_roundtrip() {
        let db = TempDb::new();
        let t = db.tree();
        let mut cfg = team("t1", "2026-01-02T00:00:00Z");
        cfg.workers[0].enabled = false;

        save_team_in(&t, &cfg).expect("保存");
        let loaded = get_team_in(&t, "t1").expect("读取").expect("存在");
        assert!(!loaded.workers[0].enabled, "禁用状态往返后必须保持");
        assert!(loaded.workers[1].enabled, "未改动的子体仍启用");
    }

    #[test]
    fn list_sorts_by_updated_at_desc() {
        let db = TempDb::new();
        let t = db.tree();

        save_team_in(&t, &team("a", "2026-01-01T00:00:00Z")).expect("保存 a");
        save_team_in(&t, &team("b", "2026-03-01T00:00:00Z")).expect("保存 b");
        save_team_in(&t, &team("c", "2026-02-01T00:00:00Z")).expect("保存 c");

        let ids: Vec<String> = list_teams_in(&t)
            .expect("列出")
            .into_iter()
            .map(|x| x.id)
            .collect();
        assert_eq!(ids, vec!["b", "c", "a"], "最近更新的排前面");
    }

    #[test]
    fn corrupt_record_is_skipped_without_killing_the_list() {
        let db = TempDb::new();
        let t = db.tree();

        save_team_in(&t, &team("good", "2026-01-01T00:00:00Z")).expect("保存正常记录");
        t.insert(key(TEAM_PREFIX, "broken"), b"{not-json".to_vec())
            .expect("写入坏记录");

        let list = list_teams_in(&t).expect("坏记录不能让整份列表读失败");
        assert_eq!(list.len(), 1, "坏记录跳过，正常记录保留");
        assert_eq!(list[0].id, "good");
    }

    #[test]
    fn delete_removes_only_the_target() {
        let db = TempDb::new();
        let t = db.tree();
        save_team_in(&t, &team("a", "2026-01-01T00:00:00Z")).expect("保存 a");
        save_team_in(&t, &team("b", "2026-01-01T00:00:00Z")).expect("保存 b");

        delete_team_in(&t, "a").expect("删除 a");

        assert!(get_team_in(&t, "a").expect("读取 a").is_none());
        assert!(get_team_in(&t, "b").expect("读取 b").is_some());
    }

    #[test]
    fn worker_model_falls_back_to_manager() {
        let mut cfg = team("t", "2026-01-01T00:00:00Z");
        cfg.workers[0].model.clear();

        assert_eq!(
            cfg.worker_model(&cfg.workers[0]),
            "deepseek-chat",
            "空模型跟随经理"
        );
        assert_eq!(
            cfg.worker_model(&cfg.workers[1]),
            "deepseek-chat",
            "自配模型保持"
        );
    }

    #[test]
    fn manager_model_empty_falls_back() {
        let mut cfg = team("t", "2026-01-01T00:00:00Z");
        cfg.manager.model.clear();

        assert_eq!(cfg.manager_model_or("fallback"), "fallback");
        cfg.manager.model = "m".to_string();
        assert_eq!(cfg.manager_model_or("fallback"), "m");
    }
}
