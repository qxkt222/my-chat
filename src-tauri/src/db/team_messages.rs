// db/team_messages.rs — 团队对话历史（按 team 分桶的 sled 存储）
//
// 为什么单独建树、不复用 conversations：
// - 团队消息只有 role / content / created_at 三个字段，也没有「会话」这一层；
//   套用 conversations 得伪造 conv_id 和一堆无关字段，导入导出与清理都更脆。
// - 删除团队要按 team 整体清理，独立树只扫一个前缀就够，不会误伤工作区会话。
//
// 键：`tm:<转义后的 team_id>:<20 位单调序号>`。
//   · 转义把 ':' 与 '%' 编码掉：否则 team_id "a" 的前缀 `tm:a:` 会匹配到
//     `tm:a:b:...`（team_id "a:b"）的消息，两个团队互相串数据；
//   · 序号来自 sled 的 `generate_id`（全树单调），同一毫秒内连续写入也能
//     保持先后，重启后顺序不变。

use super::{log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

pub const TEAM_MESSAGE_TREE: &str = "team_messages";
const PREFIX: &str = "tm";

/// 一条团队对话消息。字段名与前端契约一致（`snake_case`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TeamMessage {
    pub role: String,
    pub content: String,
    pub created_at: String,
}

/// 把 id 里会破坏前缀语义的字符编码掉。
///
/// 只编码 `%` 与 `:`：`%` 自身必须先编码，否则 "a%3Ab" 会与 "a:b" 撞键。
fn encode_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '%' => out.push_str("%25"),
            ':' => out.push_str("%3A"),
            _ => out.push(c),
        }
    }
    out
}

/// 一个团队的键前缀（调用方须先校验 `team_id` 非空）。
fn prefix_for(team_id: &str) -> String {
    format!("{PREFIX}:{}:", encode_component(team_id))
}

fn checked_team_id(team_id: &str) -> Result<&str, String> {
    let trimmed = team_id.trim();
    if trimmed.is_empty() {
        return Err("团队 id 不能为空".to_string());
    }
    Ok(trimmed)
}

/// 全局单调序号键。刻意不带 `tm:` 前缀，`scan_prefix` 不会扫到它。
///
/// sled 0.34 只在 `Db` 上有 `generate_id`，`Tree` 没有；这里用同一棵树里的
/// 计数器 + `update_and_fetch`（CAS 重试）实现，既保持单调，又不需要把
/// `Db` 句柄穿进本模块。
const SEQ_KEY: &[u8] = b"!seq";

fn next_seq(t: &sled::Tree) -> Result<u64, String> {
    let updated = t
        .update_and_fetch(SEQ_KEY, |old| {
            let current = old
                .and_then(|raw| std::str::from_utf8(raw).ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            Some(sled::IVec::from(
                current.saturating_add(1).to_string().into_bytes(),
            ))
        })
        .map_err(|e| format!("生成消息序号失败: {e}"))?
        .ok_or_else(|| "生成消息序号失败：计数器没有返回新值".to_string())?;
    std::str::from_utf8(&updated)
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or_else(|| "消息序号计数器内容损坏".to_string())
}

/// 追加一条消息。序号由存储层生成：前端不传 id，也就不会出现重复键。
pub(crate) fn save_message_in(
    t: &sled::Tree,
    team_id: &str,
    msg: &TeamMessage,
) -> Result<(), String> {
    let team_id = checked_team_id(team_id)?;
    if msg.role.trim().is_empty() {
        return Err("消息 role 不能为空".to_string());
    }
    let seq = next_seq(t)?;
    let k = format!("{}{seq:020}", prefix_for(team_id));
    t.insert(
        k.as_bytes(),
        serde_json::to_vec(msg).map_err(|e| format!("Ser: {e}"))?,
    )
    .map_err(|e| format!("Insert: {e}"))?;
    Ok(())
}

/// 读一个团队的全部消息，按写入顺序返回。
///
/// `scan_prefix` 按字节序返回，键里的 20 位定长序号正好等于写入顺序；
/// 坏记录留痕后跳过，不拖垮整段历史（与 teams.rs 同口径）。
pub(crate) fn list_messages_in(t: &sled::Tree, team_id: &str) -> Result<Vec<TeamMessage>, String> {
    let team_id = checked_team_id(team_id)?;
    let mut out = Vec::new();
    for (k, v) in try_scan_prefix(t, &prefix_for(team_id))? {
        match serde_json::from_slice::<TeamMessage>(&v) {
            Ok(m) => out.push(m),
            Err(e) => log_corrupt_record("team_messages", &k, &e.to_string()),
        }
    }
    Ok(out)
}

/// 删除一个团队的全部消息，返回删除条数。
///
/// 先扫全量键再逐个删：扫描失败时一个都不删，不会留下删了一半的历史。
pub(crate) fn delete_messages_in(t: &sled::Tree, team_id: &str) -> Result<usize, String> {
    let team_id = checked_team_id(team_id)?;
    let keys: Vec<Vec<u8>> = try_scan_prefix(t, &prefix_for(team_id))?
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    let removed = keys.len();
    for k in keys {
        t.remove(k).map_err(|e| format!("Del msg: {e}"))?;
    }
    Ok(removed)
}

/// 删除团队配置并级联清理消息（两棵树注入，便于单测）。
///
/// 顺序是「先删配置、后删消息」：消息清失败只会留下无主的孤儿消息（可重试），
/// 反过来则可能团队还在、历史已经没了——那才是用户真正不可恢复的损失。
pub(crate) fn delete_team_cascade_in(
    teams: &sled::Tree,
    messages: &sled::Tree,
    team_id: &str,
) -> Result<usize, String> {
    super::teams::delete_team_in(teams, team_id)?;
    delete_messages_in(messages, team_id)
}

pub fn save_message(team_id: &str, msg: &TeamMessage) -> Result<(), String> {
    save_message_in(&tree(TEAM_MESSAGE_TREE)?, team_id, msg)
}

pub fn list_messages(team_id: &str) -> Result<Vec<TeamMessage>, String> {
    list_messages_in(&tree(TEAM_MESSAGE_TREE)?, team_id)
}

/// 删除团队 + 级联清理历史（命令层唯一入口）。
pub fn delete_team_cascade(team_id: &str) -> Result<usize, String> {
    let teams = tree(super::teams::TEAM_TREE)?;
    let messages = tree(TEAM_MESSAGE_TREE)?;
    delete_team_cascade_in(&teams, &messages, team_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::teams::{self, ManagerSpec, TeamConfig, TEAM_TREE};
    use std::path::PathBuf;

    /// 隔离的临时 sled 库；`Drop` 时先关库再删目录，绝不碰用户 `%APPDATA%`。
    struct TempDb {
        dir: PathBuf,
        db: Option<sled::Db>,
    }

    impl TempDb {
        fn new() -> Self {
            let dir =
                std::env::temp_dir().join(format!("mychat-team-msg-{}", uuid::Uuid::new_v4()));
            let db = sled::open(&dir).expect("打开临时 sled 库");
            Self { dir, db: Some(db) }
        }

        fn tree(&self, name: &str) -> sled::Tree {
            self.db
                .as_ref()
                .expect("库未关闭")
                .open_tree(name)
                .expect("打开 tree")
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            self.db.take();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn msg(role: &str, content: &str, created_at: &str) -> TeamMessage {
        TeamMessage {
            role: role.to_string(),
            content: content.to_string(),
            created_at: created_at.to_string(),
        }
    }

    fn team(id: &str) -> TeamConfig {
        TeamConfig {
            id: id.to_string(),
            name: format!("团队 {id}"),
            manager: ManagerSpec {
                model: "deepseek-chat".to_string(),
                system_prompt: String::new(),
                temperature: None,
            },
            workers: vec![],
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn saves_and_lists_in_insertion_order() {
        let db = TempDb::new();
        let t = db.tree(TEAM_MESSAGE_TREE);

        save_message_in(&t, "t1", &msg("user", "第一条", "2026-01-01T00:00:00Z")).expect("写一");
        save_message_in(&t, "t1", &msg("manager", "第二条", "2026-01-01T00:00:01Z")).expect("写二");
        save_message_in(&t, "t1", &msg("user", "第三条", "2026-01-01T00:00:02Z")).expect("写三");

        let got = list_messages_in(&t, "t1").expect("读");
        assert_eq!(got.len(), 3);
        assert_eq!(got[0].content, "第一条", "必须按写入顺序返回");
        assert_eq!(got[1].role, "manager");
        assert_eq!(got[2].content, "第三条");
    }

    /// `team_id` 里的 ':' 若原样进键，"a" 的前缀会命中 "a:b" 的消息。
    #[test]
    fn team_ids_with_colon_do_not_leak_into_each_other() {
        let db = TempDb::new();
        let t = db.tree(TEAM_MESSAGE_TREE);

        save_message_in(&t, "a", &msg("user", "A 的消息", "2026-01-01T00:00:00Z")).expect("写 a");
        save_message_in(&t, "a:b", &msg("user", "B 的消息", "2026-01-01T00:00:00Z"))
            .expect("写 a:b");
        // 一个带 % 的 id 也不能与编码结果撞键
        save_message_in(
            &t,
            "a%3Ab",
            &msg("user", "C 的消息", "2026-01-01T00:00:00Z"),
        )
        .expect("写 a%3Ab");

        let a = list_messages_in(&t, "a").expect("读 a");
        assert_eq!(a.len(), 1, "team a 只能看到自己的消息");
        assert_eq!(a[0].content, "A 的消息");

        let ab = list_messages_in(&t, "a:b").expect("读 a:b");
        assert_eq!(ab.len(), 1);
        assert_eq!(ab[0].content, "B 的消息");

        let escaped = list_messages_in(&t, "a%3Ab").expect("读 a%3Ab");
        assert_eq!(escaped.len(), 1);
        assert_eq!(escaped[0].content, "C 的消息");
    }

    #[test]
    fn delete_removes_only_the_target_team() {
        let db = TempDb::new();
        let t = db.tree(TEAM_MESSAGE_TREE);
        save_message_in(&t, "a", &msg("user", "A", "2026-01-01T00:00:00Z")).expect("写 a");
        save_message_in(&t, "b", &msg("user", "B", "2026-01-01T00:00:00Z")).expect("写 b");

        let removed = delete_messages_in(&t, "a").expect("删 a");
        assert_eq!(removed, 1);
        assert!(list_messages_in(&t, "a").expect("读 a").is_empty());
        assert_eq!(
            list_messages_in(&t, "b").expect("读 b").len(),
            1,
            "b 不受影响"
        );
    }

    #[test]
    fn deleting_team_cascades_its_messages() {
        let db = TempDb::new();
        let teams = db.tree(TEAM_TREE);
        let messages = db.tree(TEAM_MESSAGE_TREE);
        teams::save_team_in(&teams, &team("t1")).expect("保存团队");
        teams::save_team_in(&teams, &team("t2")).expect("保存团队");
        save_message_in(&messages, "t1", &msg("user", "T1", "2026-01-01T00:00:00Z"))
            .expect("写 t1");
        save_message_in(&messages, "t2", &msg("user", "T2", "2026-01-01T00:00:00Z"))
            .expect("写 t2");

        let removed = delete_team_cascade_in(&teams, &messages, "t1").expect("级联删除");
        assert_eq!(removed, 1, "应清掉 t1 的一条消息");
        assert!(teams::get_team_in(&teams, "t1").expect("读团队").is_none());
        assert!(list_messages_in(&messages, "t1").expect("读 t1").is_empty());
        assert!(
            teams::get_team_in(&teams, "t2").expect("读团队").is_some(),
            "t2 配置保留"
        );
        assert_eq!(list_messages_in(&messages, "t2").expect("读 t2").len(), 1);
    }

    #[test]
    fn corrupt_record_is_skipped_without_killing_the_history() {
        let db = TempDb::new();
        let t = db.tree(TEAM_MESSAGE_TREE);
        save_message_in(&t, "t1", &msg("user", "正常", "2026-01-01T00:00:00Z")).expect("写");
        t.insert(b"tm:t1:99999999999999999999", b"{not-json".to_vec())
            .expect("写坏记录");

        let got = list_messages_in(&t, "t1").expect("坏记录不能让整段历史读失败");
        assert_eq!(got.len(), 1, "坏记录跳过，正常消息保留");
    }

    #[test]
    fn empty_team_id_and_role_are_rejected() {
        let db = TempDb::new();
        let t = db.tree(TEAM_MESSAGE_TREE);

        let err =
            save_message_in(&t, "  ", &msg("user", "x", "t")).expect_err("空 team id 必须拒绝");
        assert!(err.contains("团队 id"));
        assert!(list_messages_in(&t, "").is_err(), "空 team id 读取必须拒绝");
        assert!(
            delete_messages_in(&t, "").is_err(),
            "空 team id 删除必须拒绝"
        );

        let err = save_message_in(&t, "t1", &msg("", "x", "t")).expect_err("空 role 必须拒绝");
        assert!(err.contains("role"));
    }
}
