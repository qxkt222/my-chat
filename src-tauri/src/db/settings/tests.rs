// src/db/settings.rs :: `tests` tests (split from the original file)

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
            std::env::temp_dir().join(format!("mychat-settings-test-{}", uuid::Uuid::new_v4()));
        let db = sled::open(&dir).expect("打开临时 sled 库");
        Self { dir, db: Some(db) }
    }

    fn settings_tree(&self) -> sled::Tree {
        self.db
            .as_ref()
            .expect("库未关闭")
            .open_tree("settings")
            .expect("打开 settings tree")
    }

    fn models_tree(&self) -> sled::Tree {
        self.db
            .as_ref()
            .expect("库未关闭")
            .open_tree("models")
            .expect("打开 models tree")
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        // 先释放 sled 句柄——Windows 上文件仍被占用时删不掉目录
        self.db.take();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn raw_value(t: &sled::Tree, key_name: &str) -> Vec<u8> {
    t.get(key("s", key_name))
        .expect("读 sled 失败")
        .expect("键应存在")
        .to_vec()
}

#[test]
fn is_sensitive_key_matches_secrets() {
    for k in [
        "deepl_key",
        "openai_api_key",
        "connection_profiles",
        "some_password",
        "auth_token",
        "DEEPL_KEY",
        "Connection_Profiles",
    ] {
        assert!(is_sensitive_key(k), "{k} 应判为敏感键");
    }
}

#[test]
fn is_sensitive_key_ignores_plain_settings() {
    for k in ["theme", "font_size", "last_conv"] {
        assert!(!is_sensitive_key(k), "{k} 不应判为敏感键");
    }
}

#[test]
fn sensitive_setting_stored_encrypted_and_roundtrips() {
    let tmp = TempDb::new();
    let t = tmp.settings_tree();

    save_setting_in(&t, "deepl_key", "sk-secret-123").expect("保存应成功");

    let raw = String::from_utf8(raw_value(&t, "deepl_key")).expect("落库值是 UTF-8");
    assert!(
        raw.starts_with("ENC:"),
        "敏感键在 sled 中必须以 ENC: 开头，实际: {raw}"
    );
    assert!(!raw.contains("sk-secret-123"), "落库值不应包含明文");
    assert_eq!(
        get_setting_in(&t, "deepl_key").expect("读取应成功"),
        "sk-secret-123",
        "get_setting 应返回明文"
    );
}

#[test]
fn non_sensitive_setting_stays_plaintext() {
    let tmp = TempDb::new();
    let t = tmp.settings_tree();

    save_setting_in(&t, "theme", "dark").expect("保存应成功");

    assert_eq!(raw_value(&t, "theme"), b"dark", "非敏感键不应被加密");
    assert_eq!(get_setting_in(&t, "theme").expect("读取应成功"), "dark");
}

#[test]
fn empty_sensitive_setting_is_not_wrapped() {
    let tmp = TempDb::new();
    let t = tmp.settings_tree();

    save_setting_in(&t, "deepl_key", "").expect("保存应成功");

    assert!(raw_value(&t, "deepl_key").is_empty(), "空值应原样存空串");
    assert_eq!(get_setting_in(&t, "deepl_key").expect("读取应成功"), "");
}

#[test]
fn legacy_plaintext_sensitive_setting_reads_and_migrates() {
    let tmp = TempDb::new();
    let t = tmp.settings_tree();
    let legacy = r#"[{"name":"x","api_key":"sk-old"}]"#;

    // 模拟旧版本直接写入的明文（绕过 save_setting_in）
    t.insert(key("s", "connection_profiles"), legacy.as_bytes())
        .expect("写入旧明文");

    assert_eq!(
        get_setting_in(&t, "connection_profiles").expect("旧明文应可读"),
        legacy,
        "旧明文必须原样返回，不能丢数据"
    );

    let raw = String::from_utf8(raw_value(&t, "connection_profiles")).expect("落库值是 UTF-8");
    assert!(
        raw.starts_with("ENC:"),
        "读取旧明文时应惰性迁移为密文，实际: {raw}"
    );

    assert_eq!(
        get_setting_in(&t, "connection_profiles").expect("迁移后应可读"),
        legacy,
        "迁移后仍应读回同一明文"
    );
}

// ── T-033: 模型 api_url 启动自愈 ─────────────────────────────
//
// 旧行为把 api_url 非 http(s) 的记录整条删除（含已加密 key），且用户
// 全程无提示。新契约：能补 scheme 的补全并写回；补不了的保留记录、
// 只清 active_model 且必须把原因带回给调用方落日志。

fn mk_model(name: &str, api_url: &str) -> ModelConfig {
    ModelConfig {
        name: name.to_string(),
        provider: "custom".to_string(),
        api_url: api_url.to_string(),
        api_key_encrypted: "ENC:secret".to_string(),
        model: "m".to_string(),
        params_json: "{}".to_string(),
        api_key_locked: false,
    }
}

fn insert_model(t: &sled::Tree, m: &ModelConfig) {
    t.insert(
        key("m", &m.name),
        serde_json::to_vec(m).expect("序列化模型"),
    )
    .expect("写入模型");
}

fn read_model(t: &sled::Tree, name: &str) -> ModelConfig {
    let raw = t
        .get(key("m", name))
        .expect("读模型失败")
        .expect("模型记录应存在");
    serde_json::from_slice(&raw).expect("解析模型")
}

#[test]
fn sanitize_models_fixes_missing_scheme_and_keeps_record() {
    let tmp = TempDb::new();
    let models = tmp.models_tree();
    let settings = tmp.settings_tree();
    insert_model(&models, &mk_model("Local", " localhost:11434/v1/ "));

    let report = sanitize_models_in(&models, &settings).expect("自愈应成功");

    let healed = read_model(&models, "Local");
    assert_eq!(
        healed.api_url, "http://localhost:11434/v1",
        "缺 scheme 的记录应补全并去掉首尾空白/尾斜杠后写回"
    );
    assert_eq!(
        healed.api_key_encrypted, "ENC:secret",
        "写回时不得丢失已加密的 key"
    );
    assert!(
        report
            .repaired
            .iter()
            .any(|(n, u)| n == "Local" && u == "http://localhost:11434/v1"),
        "报告应包含修复记录，供调用方落日志: {:?}",
        report.repaired
    );
    assert!(report.unusable.is_empty());
}

#[test]
fn sanitize_models_keeps_non_http_record_but_clears_active_model() {
    let tmp = TempDb::new();
    let models = tmp.models_tree();
    let settings = tmp.settings_tree();
    insert_model(&models, &mk_model("Cloud", "https://api.example.com/v1"));
    insert_model(&models, &mk_model("Ftp", "ftp://example.com/v1"));
    save_setting_in(&settings, "active_model", "Ftp").expect("写入 active_model");

    let report = sanitize_models_in(&models, &settings).expect("自愈应成功");

    assert!(
        models.get(key("m", "Ftp")).expect("读库").is_some(),
        "非 http(s) 的模型记录必须保留，不能整条删除"
    );
    assert_eq!(
        read_model(&models, "Ftp").api_url,
        "ftp://example.com/v1",
        "无法修复的地址原样保留"
    );
    assert!(report.unusable.contains(&"Ftp".to_string()));
    assert_eq!(
        get_setting_in(&settings, "active_model").expect("读 active_model"),
        "",
        "不可用模型不应继续作为 active_model"
    );
    assert_eq!(
        report.cleared_active.as_deref(),
        Some("Ftp"),
        "清空 active_model 必须带回原因供调用方落日志"
    );
    assert!(models.get(key("m", "Cloud")).expect("读库").is_some());
}

#[test]
fn sanitize_models_remaps_trimmed_active_model() {
    let tmp = TempDb::new();
    let models = tmp.models_tree();
    let settings = tmp.settings_tree();
    insert_model(
        &models,
        &mk_model("DeepSeek", "https://api.deepseek.com/v1"),
    );
    save_setting_in(&settings, "active_model", "DeepSeek ").expect("写入 active_model");

    let report = sanitize_models_in(&models, &settings).expect("自愈应成功");

    assert_eq!(
        get_setting_in(&settings, "active_model").expect("读 active_model"),
        "DeepSeek"
    );
    assert_eq!(
        report.remapped_active,
        Some(("DeepSeek ".to_string(), "DeepSeek".to_string()))
    );
}

#[test]
fn sanitize_models_keeps_unparseable_record() {
    let tmp = TempDb::new();
    let models = tmp.models_tree();
    let settings = tmp.settings_tree();
    models
        .insert(key("m", "Broken"), b"{not json".as_slice())
        .expect("写入损坏记录");

    let report = sanitize_models_in(&models, &settings).expect("自愈应成功");

    assert!(
        models.get(key("m", "Broken")).expect("读库").is_some(),
        "解析失败的记录也应保留，交由用户/日志处理"
    );
    assert!(report.unusable.iter().any(|n| n.contains("Broken")));
}

// ── T-040：解密失败/空 key 不得覆盖已存密文 ────────────────
//
// 旧行为：list_models_decrypted 解不开就返回空 key（与「本来没 key」不可区分），
// 前端下次 save 把空值写回 → 原密文永久丢失。新契约：
// 1. 解密失败 → api_key_locked 标记（专用错误通道）；
// 2. save_model 收到空 key → 保留库里已有密文。

/// 模拟 DPAPI 解不开（非法 base64 在所有平台都会失败）：标记为 locked，
/// 且随后用空 key 回写不会覆盖原密文。
#[test]
fn decrypt_failure_is_marked_and_empty_save_keeps_ciphertext() {
    let tmp = TempDb::new();
    let models = tmp.models_tree();
    let mut original = mk_model("BrokenKey", "https://api.example.com/v1");
    original.api_key_encrypted = "ENC:!!!!not-base64!!!!".to_string();
    insert_model(&models, &original);

    let list = list_models_decrypted_in(&models).expect("列表读取应成功");
    assert_eq!(list.len(), 1);
    assert!(
        list[0].api_key_locked,
        "解密失败必须带 api_key_locked 标记（与本来没 key 区分）"
    );
    assert_eq!(list[0].api_key_encrypted, "", "本次不返回不可用明文");

    // 模拟前端改了 api_url 后把空 key 回写
    let mut edited = list[0].clone();
    edited.api_url = "https://api.example.com/v2".to_string();
    save_model_in(&models, &edited).expect("空 key 保存应成功");

    let after = read_model(&models, "BrokenKey");
    assert_eq!(
        after.api_key_encrypted, "ENC:!!!!not-base64!!!!",
        "空 key 不得覆盖原密文"
    );
    assert_eq!(
        after.api_url, "https://api.example.com/v2",
        "其他字段照常更新"
    );
    assert!(!after.api_key_locked, "locked 标记不得落库");
}

/// 新增模型（库里没有记录）时，空 key 原样存空 —— 不能凭空造出密文。
#[test]
fn empty_key_on_new_model_stays_empty() {
    let tmp = TempDb::new();
    let models = tmp.models_tree();
    let mut m = mk_model("Fresh", "https://api.example.com/v1");
    m.api_key_encrypted = String::new();

    save_model_in(&models, &m).expect("保存应成功");
    assert_eq!(read_model(&models, "Fresh").api_key_encrypted, "");
}

/// 显式传入的密文（ENC: 前缀）原样保留，不重复加密。
#[test]
fn already_encrypted_key_is_not_reencrypted() {
    let tmp = TempDb::new();
    let models = tmp.models_tree();
    let m = mk_model("Keep", "https://api.example.com/v1");

    save_model_in(&models, &m).expect("保存应成功");
    assert_eq!(
        read_model(&models, "Keep").api_key_encrypted,
        "ENC:secret",
        "ENC: 前缀的密文应原样保留"
    );
}
