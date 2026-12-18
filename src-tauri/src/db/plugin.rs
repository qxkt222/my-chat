// db/plugin.rs — 声明式插件存储（JSON 原样落 sled）
//
// 插件格式由前端解释器定义（schemaVersion = 1）。后端只做两件事：
//   1. 基本校验：必须是 JSON 对象、id 非空、schemaVersion == 1；
//   2. 原样保存 JSON 文本。
// 刻意**不**在 Rust 侧为每个能力（commands / prompts / http / transforms）
// 建结构体：插件格式会随前端演进而扩展，后端跟着建一份镜像结构等于制造
// 第二份真相，任何字段变化都要两边同改。这里只守「能解析 + 有 id + 版本对」。
//
// 键：`pl:<转义后的 id>`。用 id 而不是随机键：同一插件重复安装就是覆盖。

use super::{log_corrupt_record, tree, try_scan_prefix};
use serde_json::Value;

pub const PLUGIN_TREE: &str = "plugins";
pub const SUPPORTED_SCHEMA_VERSION: u64 = 1;
const PREFIX: &str = "pl";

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

fn record_key(id: &str) -> Vec<u8> {
    format!("{PREFIX}:{}", encode_component(id)).into_bytes()
}

/// 校验一条插件 JSON，返回 `(id, 规范化后的 JSON 字节)`。
///
/// 规范化 = 重新序列化解析结果：能顺带拒绝尾随垃圾，也让落盘内容统一紧凑。
pub(crate) fn validate_record(raw: &str) -> Result<(String, Vec<u8>), String> {
    let value: Value = serde_json::from_str(raw).map_err(|e| format!("插件 JSON 解析失败: {e}"))?;
    let Some(obj) = value.as_object() else {
        return Err("插件记录必须是 JSON 对象".to_string());
    };
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if id.is_empty() {
        return Err("插件 id 不能为空".to_string());
    }
    if id.len() > 200 {
        return Err("插件 id 过长（上限 200 字符）".to_string());
    }
    let Some(schema) = obj.get("schemaVersion") else {
        return Err("插件缺少 schemaVersion 字段".to_string());
    };
    // 只认整数 1：`"1"` 与 `1.0` 都不算——前者是类型写错，后者是没有意义
    // 的浮点写法，放过它们等于让前端解释器自己去猜。
    if schema.as_u64() != Some(SUPPORTED_SCHEMA_VERSION) {
        return Err(format!(
            "不支持的插件 schemaVersion（只支持 {SUPPORTED_SCHEMA_VERSION}）"
        ));
    }
    let normalized =
        serde_json::to_vec(&value).map_err(|e| format!("插件 JSON 规范化失败: {e}"))?;
    Ok((id.to_string(), normalized))
}

pub(crate) fn save_in(t: &sled::Tree, record_json: &str) -> Result<String, String> {
    let (id, bytes) = validate_record(record_json)?;
    t.insert(record_key(&id), bytes)
        .map_err(|e| format!("Save: {e}"))?;
    Ok(id)
}

/// 列出全部插件（原样返回 JSON 值，字段名与安装时完全一致）。
pub(crate) fn list_in(t: &sled::Tree) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    for (k, v) in try_scan_prefix(t, &format!("{PREFIX}:"))? {
        match serde_json::from_slice::<Value>(&v) {
            Ok(value) => {
                // 排序键：id。历史数据可能被手工改过，缺 id 的记录仍然返回
                // （不吞数据），排序时按空串处理、排在最前。
                let id = value
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                out.push((id, value));
            }
            Err(e) => log_corrupt_record("plugins", &k, &e.to_string()),
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out.into_iter().map(|(_, v)| v).collect())
}

pub(crate) fn delete_in(t: &sled::Tree, id: &str) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("插件 id 不能为空".to_string());
    }
    t.remove(record_key(id)).map_err(|e| format!("Del: {e}"))?;
    Ok(())
}

pub fn save(record_json: &str) -> Result<String, String> {
    save_in(&tree(PLUGIN_TREE)?, record_json)
}

pub fn list() -> Result<Vec<Value>, String> {
    list_in(&tree(PLUGIN_TREE)?)
}

pub fn delete(id: &str) -> Result<(), String> {
    delete_in(&tree(PLUGIN_TREE)?, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDb {
        dir: PathBuf,
        db: Option<sled::Db>,
    }

    impl TempDb {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("mychat-plugins-{}", uuid::Uuid::new_v4()));
            let db = sled::open(&dir).expect("打开临时 sled 库");
            Self { dir, db: Some(db) }
        }

        fn tree(&self) -> sled::Tree {
            self.db
                .as_ref()
                .expect("库未关闭")
                .open_tree(PLUGIN_TREE)
                .expect("打开 tree")
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            self.db.take();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// 任务书冻结的插件格式示例。
    const EXAMPLE: &str = r#"{
        "schemaVersion": 1,
        "id": "example.summarize",
        "name": "总结",
        "version": "1.0.0",
        "description": "把对话压成三句话",
        "author": "demo",
        "commands": [{"name": "summarize", "description": "d", "template": "请总结：{{conversation}}"}],
        "prompts": [{"id": "daily", "label": "日报", "template": "..."}],
        "http": [{"id": "search", "method": "GET", "urlTemplate": "https://example.com", "headers": {}}],
        "transforms": [{"id": "strip", "pattern": "x", "replacement": ""}]
    }"#;

    #[test]
    fn saves_lists_and_deletes_a_record() {
        let db = TempDb::new();
        let t = db.tree();

        let id = save_in(&t, EXAMPLE).expect("保存");
        assert_eq!(id, "example.summarize");

        let all = list_in(&t).expect("列表");
        assert_eq!(all.len(), 1);
        assert_eq!(all[0]["name"], "总结", "字段名与安装时完全一致");
        assert_eq!(all[0]["schemaVersion"], 1);

        delete_in(&t, &id).expect("删除");
        assert!(list_in(&t).expect("列表").is_empty());
    }

    #[test]
    fn same_id_overwrites_instead_of_duplicating() {
        let db = TempDb::new();
        let t = db.tree();

        save_in(&t, EXAMPLE).expect("首次安装");
        let updated = EXAMPLE.replace("总结", "总结 2");
        save_in(&t, &updated).expect("升级安装");

        let all = list_in(&t).expect("列表");
        assert_eq!(all.len(), 1);
        assert_eq!(all[0]["name"], "总结 2");
    }

    #[test]
    fn invalid_json_is_rejected() {
        let db = TempDb::new();
        let t = db.tree();

        for bad in [
            "{not json",
            "[]",
            "42",
            r#"{"schemaVersion":1}"#,
            r#"{"schemaVersion":1,"id":"   "}"#,
            r#"{"schemaVersion":2,"id":"x"}"#,
            r#"{"schemaVersion":"1","id":"x"}"#,
            r#"{"schemaVersion":1.0,"id":"x"}"#,
            r#"{"id":"x"}"#,
        ] {
            let err = save_in(&t, bad).expect_err(&format!("必须拒绝: {bad}"));
            assert!(!err.is_empty(), "错误信息不能为空");
        }
        assert!(
            list_in(&t).expect("列表").is_empty(),
            "非法记录一条都不应落库"
        );
    }

    #[test]
    fn delete_rejects_empty_id_and_only_removes_target() {
        let db = TempDb::new();
        let t = db.tree();
        save_in(&t, EXAMPLE).expect("写 a");
        let b = r#"{"schemaVersion":1,"id":"b.plugin","name":"B"}"#;
        save_in(&t, b).expect("写 b");

        assert!(delete_in(&t, " ").is_err());
        delete_in(&t, "example.summarize").expect("删 a");

        let all = list_in(&t).expect("列表");
        assert_eq!(all.len(), 1);
        assert_eq!(all[0]["id"], "b.plugin");
    }

    /// id 含 ':' 时不能与另一个 id 的前缀串键。
    #[test]
    fn ids_with_colon_are_isolated() {
        let db = TempDb::new();
        let t = db.tree();
        save_in(&t, r#"{"schemaVersion":1,"id":"a"}"#).expect("写 a");
        save_in(&t, r#"{"schemaVersion":1,"id":"a:b"}"#).expect("写 a:b");

        delete_in(&t, "a").expect("删 a");
        let all = list_in(&t).expect("列表");
        assert_eq!(all.len(), 1, "删 a 不能带走 a:b");
        assert_eq!(all[0]["id"], "a:b");
    }
}
