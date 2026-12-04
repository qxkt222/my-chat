//! 备份目录来源校验（恢复、删除、`WebDAV` 上传共用）。

use super::common::{
    resolve_app_data, BACKUP_PREFIX, SLED_DB_DATA_FILE, SLED_DB_DIR, SLED_EXPORT_FILE,
    V1_REQUIRED_DIRS,
};
use std::path::{Path, PathBuf};

/// 校验一个目录确实是本应用生成的备份（RS-08）。
///
/// 旧实现只查 `is_dir()`：任意目录（例如攻击者放置的 `D:\evil\`）都能在下次
/// 启动时整棵覆盖应用数据，从而劫持 `adapters/models` 配置把 API key 外送。
/// 现在要求三点同时成立：
/// 1. canonicalize 成功（路径真实存在，顺带解掉符号链接/目录联接）；
/// 2. 目录名以 `my-chat-backup-` 开头（`create_backup` 的固定命名）；
/// 3. 目录内有**数据库本体**的标记：v2 的 `sled_db.export.json`（文件），
///    或 v1 的 `sled_db/db`（文件）。
///
/// v1 判据曾经只看 `sled_db/` 是否是目录，太松：旧版 `create_backup` 被 sled
/// 文件锁打断时，留下的目录里只有 `conf` 和空的 `blobs/`，没有 `db`。恢复这种
/// 目录时整目录复制只会覆盖 `conf`，不会覆盖 `db`，等于一次**静默的空操作**，
/// 用户却以为恢复成功。因此判据落在真正承载数据的 `db` 文件上。
///
/// `schema_version.txt` 曾经也被当作标记，已移除：它是复制顺序里较早出现的普通
/// 文件，一次半截 v1 复制完全可能"已拷到它、还没拷到 `sled_db/`"，那样会被当成
/// 合法备份恢复成**空库**。判据必须落在数据本身上。
///
/// 另加一条：不能就是应用数据目录本身（否则恢复=自我覆盖，语义也不成立）。
///
/// v1 还要求关键目录齐全（T-045）：旧版整目录复制被中断时，可能已经拷到
/// `sled_db/db`、却还没拷到 `characters/`、`presets/`。只凭数据库文件会把它
/// 当成完整备份恢复，用户数据静默缺失。
///
/// `app_data` 作为参数注入，便于在临时目录里单测。恢复与 `WebDAV` 上传共用
/// 本校验（T-048）。
pub(super) fn validate_backup_dir(src: &Path, app_data: &Path) -> Result<PathBuf, String> {
    let canonical = std::fs::canonicalize(src)
        .map_err(|e| format!("备份目录不存在或不可访问: {} ({e})", src.display()))?;
    if !canonical.is_dir() {
        return Err(format!("备份路径不是目录: {}", canonical.display()));
    }
    // 自我覆盖/自我上传：先于内容检查，避免「缺 db」之类的误导性错误。
    if let Some(app_canonical) = resolve_app_data(app_data) {
        if canonical == app_canonical {
            return Err("拒绝：不能使用应用数据目录自身作为备份".to_string());
        }
    }
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.starts_with(BACKUP_PREFIX) {
        return Err(format!(
            "拒绝：目录名必须以 {BACKUP_PREFIX} 开头（实际 {name}）"
        ));
    }
    let has_v2 = canonical.join(SLED_EXPORT_FILE).is_file();
    let sled_db_dir = canonical.join(SLED_DB_DIR);
    let has_v1 = sled_db_dir.join(SLED_DB_DATA_FILE).is_file();
    if !has_v2 && !has_v1 {
        // `sled_db/` 存在但缺 `db`：典型的「旧版备份被文件锁打断」半成品。
        // 单独给出可操作的错误，而不是笼统的「不是本应用的备份」。
        if sled_db_dir.is_dir() {
            return Err(format!(
                "拒绝：旧格式备份缺少 {SLED_DB_DIR}/{SLED_DB_DATA_FILE}，\
                 可能是不完整备份（备份中断或被文件锁打断）。请改用应用内\
                 「立即备份」重新生成一份，或手工确认该目录内含数据库文件"
            ));
        }
        return Err(format!(
            "拒绝：目录内既没有 {SLED_EXPORT_FILE}，也没有 {SLED_DB_DIR}/ \
             {SLED_DB_DATA_FILE}，不是本应用的备份"
        ));
    }
    // v1 完整性：数据库文件在、但关键目录不在，就是复制中途被打断的半成品。
    if has_v1 && !has_v2 {
        let missing: Vec<&str> = V1_REQUIRED_DIRS
            .iter()
            .copied()
            .filter(|d| !canonical.join(d).is_dir())
            .collect();
        if !missing.is_empty() {
            return Err(format!(
                "拒绝：旧格式（v1）备份不完整，缺少关键目录 {}。\
                 这类备份通常是复制到一半被中断；请改用应用内「立即备份」\
                 重新生成，或在确认备份完整后手工补齐这些目录再试",
                missing.join("、")
            ));
        }
    }
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::test_util::*;
    #[test]
    fn valid_backup_dir_passes() {
        let tmp = TempDir::new("valid");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let backup = make_backup(
            tmp.path(),
            "my-chat-backup-1700000000",
            Some(SLED_EXPORT_FILE),
        );
        let got = validate_backup_dir(&backup, &app_data).expect("合法备份应通过");
        assert_eq!(got, std::fs::canonicalize(&backup).expect("canonicalize"));
        // marker 里写的是 canonical 路径（Windows 上是 `\\?\` 形式）；
        // 启动时把这段路径再喂回校验必须仍然通过。
        assert!(
            validate_backup_dir(&got, &app_data).is_ok(),
            "canonical（verbatim）路径往返校验失败"
        );
    }

    /// 真机实测的坏备份：`sled_db/` 只有 `conf` 和空的 `blobs/`，没有 `db`。
    /// 这是旧版 `create_backup` 被 sled 文件锁打断留下的半成品 —— 恢复它只会覆盖
    /// `conf`，不覆盖 `db`，等于静默空操作。必须拒绝。
    #[test]
    fn v1_backup_without_db_file_is_rejected() {
        let tmp = TempDir::new("v1-no-db");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let backup = make_backup(tmp.path(), "my-chat-backup-1792753368", None);
        let sled = backup.join(SLED_DB_DIR);
        std::fs::create_dir_all(sled.join("blobs")).expect("建空 blobs");
        std::fs::write(sled.join("conf"), b"segment_size: 524288\n").expect("写 conf");

        let err = validate_backup_dir(&backup, &app_data)
            .expect_err("缺 sled_db/db 的半截 v1 备份必须拒绝");
        assert!(
            err.contains("sled_db/db"),
            "错误应点名缺失的 db 文件: {err}"
        );
        assert!(err.contains("不完整"), "错误应说明可能是不完整备份: {err}");
    }

    /// 完整 v1 备份：`sled_db/db` + 关键目录齐全才接受（T-045）。
    #[test]
    fn v1_backup_with_db_file_passes() {
        let tmp = TempDir::new("v1-ok");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let backup = make_backup(tmp.path(), "my-chat-backup-1", None);
        let sled = backup.join(SLED_DB_DIR);
        std::fs::create_dir_all(sled.join("blobs")).expect("建 blobs");
        std::fs::write(sled.join("conf"), b"segment_size: 524288\n").expect("写 conf");
        std::fs::write(sled.join(SLED_DB_DATA_FILE), b"\x00").expect("写 db");
        for dir in V1_REQUIRED_DIRS {
            std::fs::create_dir_all(backup.join(dir)).expect("建关键目录");
        }
        assert!(validate_backup_dir(&backup, &app_data).is_ok());
    }

    /// T-045：`sled_db/db` 已在、但 `characters/`、`presets/` 还没拷到的半份
    /// v1 必须拒绝 —— 恢复它会让角色/预设静默缺失。
    #[test]
    fn v1_backup_without_key_dirs_is_rejected() {
        let tmp = TempDir::new("v1-partial");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let backup = make_backup(tmp.path(), "my-chat-backup-3", None);
        let sled = backup.join(SLED_DB_DIR);
        std::fs::create_dir_all(&sled).expect("建 sled_db");
        std::fs::write(sled.join(SLED_DB_DATA_FILE), b"\x00").expect("写 db");
        std::fs::create_dir_all(backup.join("characters")).expect("只拷到 characters");

        let err =
            validate_backup_dir(&backup, &app_data).expect_err("缺关键目录的半份 v1 必须拒绝");
        assert!(err.contains("不完整"), "错误应说明不完整: {err}");
        assert!(
            err.contains("presets") && !err.contains("characters"),
            "错误应只点名缺失的 presets（characters 已存在）: {err}"
        );
        assert!(err.contains("立即备份"), "错误应给出可操作建议: {err}");
    }

    /// v2 备份只有 `sled_db.export.json`、没有 `sled_db/`，必须被接受。
    #[test]
    fn v2_export_marker_alone_is_enough() {
        let tmp = TempDir::new("v2-marker");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let backup = make_backup(tmp.path(), "my-chat-backup-42", None);
        std::fs::write(backup.join(SLED_EXPORT_FILE), b"[]").expect("写导出");
        assert!(validate_backup_dir(&backup, &app_data).is_ok());
    }

    #[test]
    fn arbitrary_directory_is_rejected() {
        let tmp = TempDir::new("arbitrary");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        // 内容看起来像备份，但目录名不是本应用的命名 → 拒绝
        let evil = make_backup(tmp.path(), "my-chat-data-copy", Some(SLED_EXPORT_FILE));
        let err = validate_backup_dir(&evil, &app_data).expect_err("任意目录必须拒绝");
        assert!(err.contains("my-chat-backup-"), "错误应说明前缀要求: {err}");
    }

    #[test]
    fn backup_without_marker_is_rejected() {
        let tmp = TempDir::new("nomarker");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let empty = make_backup(tmp.path(), "my-chat-backup-2", None);
        let err = validate_backup_dir(&empty, &app_data).expect_err("缺标记必须拒绝");
        assert!(
            err.contains(SLED_EXPORT_FILE) && err.contains(SLED_DB_DIR),
            "错误应说明两个可接受标记: {err}"
        );
    }

    /// 半截 v1 复制可能先拷到 `schema_version.txt`、还没拷到 `sled_db/`。
    /// 这种目录必须拒绝 —— 否则会恢复成空库。
    #[test]
    fn schema_version_only_directory_is_rejected() {
        let tmp = TempDir::new("schema-only");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let partial = make_backup(tmp.path(), "my-chat-backup-77", Some("schema_version.txt"));
        let err = validate_backup_dir(&partial, &app_data)
            .expect_err("只有 schema_version.txt 的半截备份必须拒绝");
        assert!(err.contains("不是本应用的备份"), "错误应说明判据: {err}");
    }

    #[test]
    fn missing_directory_is_rejected() {
        let tmp = TempDir::new("missing");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let ghost = tmp.child("my-chat-backup-404");
        assert!(validate_backup_dir(&ghost, &app_data).is_err());
    }

    // ── 删除备份 ──────────────────────────────────────────

    #[test]
    fn app_data_dir_itself_is_rejected() {
        let tmp = TempDir::new("self");
        // 故意让 app data 目录本身也符合“备份”命名与标记，专门验证自我覆盖规则
        let app_data = make_backup(tmp.path(), "my-chat-backup-self", None);
        std::fs::create_dir_all(app_data.join(SLED_DB_DIR)).expect("建 sled_db");
        // 先满足 v1 数据判据，确保错误来自「自身」规则而不是「缺 db」规则。
        std::fs::write(app_data.join(SLED_DB_DIR).join(SLED_DB_DATA_FILE), b"\x00").expect("写 db");
        let err = validate_backup_dir(&app_data, &app_data).expect_err("不能从自身恢复");
        assert!(err.contains("自身"), "错误应说明自我覆盖: {err}");
    }
}
