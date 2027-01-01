//! ls — `v6_register_ls(entries)`：接收旧 WebView `localStorage` 全量 `{key,value}` 并写入
//! `staging/localstorage.json`（02 §7.2 计划 A：新壳首启迁移未完成前全量交 Rust，不删旧键）。

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::state::{
    compute_fingerprint, load_or_create_state, save_state, MigPaths, PHASE_COLLECTED, PHASE_DUMPED,
    PHASE_INIT,
};
use super::util;

/// 解析入参：支持 `[{key,value}]`（推荐）与 `[[key,value]]`（`Object.entries` 原形）。
/// 值必须是字符串（原样，不解析）；重复键后者覆盖前者；结果按键排序。
///
/// # Errors
/// 条目形状非法、key 为空、value 非字符串。
pub fn parse_entries(entries: &[Value]) -> Result<BTreeMap<String, String>, String> {
    let mut map = BTreeMap::new();
    for (i, e) in entries.iter().enumerate() {
        let (key, value) = match e {
            Value::Object(obj) => {
                let key = obj
                    .get("key")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("v6_register_ls: 第 {i} 项缺字符串 key"))?;
                let value = obj
                    .get("value")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("v6_register_ls: 第 {i} 项 value 必须是字符串"))?;
                (key.to_string(), value.to_string())
            }
            Value::Array(pair) if pair.len() == 2 => {
                let key = pair[0]
                    .as_str()
                    .ok_or_else(|| format!("v6_register_ls: 第 {i} 项 key 必须是字符串"))?;
                let value = pair[1]
                    .as_str()
                    .ok_or_else(|| format!("v6_register_ls: 第 {i} 项 value 必须是字符串"))?;
                (key.to_string(), value.to_string())
            }
            _ => {
                return Err(format!(
                    "v6_register_ls: 第 {i} 项形状非法（需 {{key,value}} 或 [key,value]）"
                ))
            }
        };
        if key.is_empty() {
            return Err(format!("v6_register_ls: 第 {i} 项 key 为空"));
        }
        map.insert(key, value);
    }
    Ok(map)
}

/// `v6_register_ls`：写 `staging/localstorage.json`，推进状态到 `collected` 并刷新输入指纹。
///
/// # Errors
/// 入参非法、写 staging/state 失败。
pub fn register(m: &MigPaths, entries: &[Value]) -> Result<Value, String> {
    let map = parse_entries(entries)?;
    m.ensure_staging_dirs()?;
    let list: Vec<Value> = map
        .iter()
        .map(|(k, v)| json!({"key": k, "value": v}))
        .collect();
    let doc = json!({
        "v": 1,
        "capturedAt": util::now_iso(),
        "entries": list,
        "count": map.len(),
    });
    let mut bytes =
        serde_json::to_vec(&doc).map_err(|e| format!("序列化 localstorage 失败: {e}"))?;
    bytes.push(b'\n');
    util::write_atomic(&m.localstorage, &bytes)?;

    let default_phase = if m.manifest.is_file() {
        PHASE_COLLECTED
    } else {
        PHASE_INIT
    };
    let mut state = load_or_create_state(m, default_phase)?;
    if matches!(
        state.phase.as_str(),
        PHASE_INIT | PHASE_DUMPED | PHASE_COLLECTED
    ) {
        if m.manifest.is_file() && m.sled_staging.is_dir() {
            state.set_phase(PHASE_COLLECTED);
        } else {
            state.updated_at = util::now_iso();
        }
    } else {
        state.updated_at = util::now_iso();
    }
    if let Some(fp) = compute_fingerprint(m)? {
        state.input_fingerprint = Some(fp);
    }
    save_state(m, &state)?;

    Ok(json!({ "count": map.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_entries_accepts_objects_and_pairs_and_sorts() {
        let entries = vec![
            json!({"key": "theme", "value": "dark"}),
            json!(["accentHue", "210"]),
            json!({"key": "theme", "value": "light"}), // 后者覆盖
        ];
        let map = parse_entries(&entries).unwrap();
        assert_eq!(map.len(), 2);
        assert_eq!(map.get("theme").map(String::as_str), Some("light"));
        assert_eq!(map.get("accentHue").map(String::as_str), Some("210"));
        let keys: Vec<&String> = map.keys().collect();
        assert_eq!(keys, vec!["accentHue", "theme"], "按键排序");
        // 非法
        assert!(parse_entries(&[json!({"key": "k"})]).is_err());
        assert!(parse_entries(&[json!({"key": "k", "value": 1})]).is_err());
        assert!(parse_entries(&[json!({"key": "", "value": "v"})]).is_err());
        assert!(parse_entries(&[json!(["only-one"])]).is_err());
        assert!(parse_entries(&[json!(42)]).is_err());
        // 空数组合法
        assert!(parse_entries(&[]).unwrap().is_empty());
    }

    #[test]
    fn register_writes_localstorage_json_and_is_idempotent() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-ls-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let m = MigPaths::from_roots(&base.join("old"), &base.join("old").join("v6"));
        let r = register(
            &m,
            &[
                json!({"key": "theme", "value": "dark"}),
                json!({"key": "fav_convs", "value": "[\"c1\",\"c2\"]"}),
            ],
        )
        .unwrap();
        assert_eq!(r["count"], 2);
        let doc: Value =
            serde_json::from_str(&std::fs::read_to_string(&m.localstorage).unwrap()).unwrap();
        assert_eq!(doc["v"], 1);
        assert_eq!(doc["count"], 2);
        assert_eq!(doc["entries"][0]["key"], "fav_convs");
        assert_eq!(doc["entries"][1]["value"], "dark");
        // 再次调用同值 → 文件内容 entries 相同
        register(
            &m,
            &[
                json!(["fav_convs", "[\"c1\",\"c2\"]"]),
                json!({"key": "theme", "value": "dark"}),
            ],
        )
        .unwrap();
        let doc2: Value =
            serde_json::from_str(&std::fs::read_to_string(&m.localstorage).unwrap()).unwrap();
        assert_eq!(doc2["entries"], doc["entries"]);
        // state 已创建（无 manifest/sled → 仍是 init）
        let st = super::super::state::load_state(&m).unwrap().unwrap();
        assert_eq!(st.phase, "init");
        let _ = std::fs::remove_dir_all(&base);
    }
}
