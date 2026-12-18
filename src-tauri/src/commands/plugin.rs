// commands/plugin.rs — 声明式插件存储命令
//
// 契约（冻结）：
//   plugin_list() -> Vec<PluginRecord>
//   plugin_save(record_json: String) -> ()
//   plugin_delete(id: String) -> ()
//
// 返回值里的 PluginRecord 直接是安装时的 JSON 对象：前端解释器定义插件
// 结构，后端不复制一份结构体，避免两边字段名各自漂移。

use crate::db::plugin;

#[tauri::command]
pub fn plugin_list() -> Result<Vec<serde_json::Value>, String> {
    plugin::list()
}

/// 保存（安装 / 升级）。校验失败返回可读中文原因，前端据此提示。
#[tauri::command]
pub fn plugin_save(record_json: String) -> Result<(), String> {
    plugin::save(&record_json).map(|_id| ())
}

#[tauri::command]
pub fn plugin_delete(id: String) -> Result<(), String> {
    plugin::delete(&id)
}

#[cfg(test)]
mod tests {
    use crate::db::plugin::validate_record;

    const VALID: &str = r#"{"schemaVersion":1,"id":"example.summarize","name":"总结"}"#;

    /// 命令层只做转发；这里钉住「校验规则本身」在未来改动时不被放松。
    #[test]
    fn frozen_schema_passes_validation() {
        let (id, bytes) = validate_record(VALID).expect("冻结示例必须通过");
        assert_eq!(id, "example.summarize");
        assert!(std::str::from_utf8(&bytes)
            .expect("UTF-8")
            .contains("schemaVersion"));
    }

    #[test]
    fn schema_version_must_be_integer_one() {
        let err = validate_record(r#"{"schemaVersion":2,"id":"x"}"#).expect_err("版本 2 必须拒绝");
        assert!(err.contains("schemaVersion"), "错误应点名版本字段: {err}");
        assert!(validate_record(r#"{"schemaVersion":"1","id":"x"}"#).is_err());
    }

    #[test]
    fn id_must_not_be_blank() {
        let err = validate_record(r#"{"schemaVersion":1,"id":"  "}"#).expect_err("空 id 必须拒绝");
        assert!(err.contains("id"), "错误应点名 id 字段: {err}");
    }
}
