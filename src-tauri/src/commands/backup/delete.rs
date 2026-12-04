//! 删除备份（普通备份与恢复前保护快照）。

use super::common::{app_data_dir, resolve_app_data, BACKUP_PREFIX};
use std::path::{Path, PathBuf};

/// 删除一个备份目录（普通备份或恢复前的保护快照）。
///
/// 安全边界比 [`validate_backup_dir`] 更严 —— 恢复有快照兜底，删除不可逆：
/// 1. `canonicalize` 成功且是目录：顺带解掉 `..`、符号链接与目录联接，
///    后续判断都基于**解析后的真实路径**；
/// 2. 目录名必须以 `my-chat-backup-` 开头。`PRE_RESTORE_PREFIX` 也以它开头，
///    所以普通备份与 pre-restore 快照都能删，任意用户目录不能；
/// 3. 不能是应用数据目录本身，也不能是它的**祖先** —— 否则
///    `delete_backup("C:\\")` 这类调用会连用户数据一起删光；
/// 4. 只删这个目录本身（`remove_dir_all` 的目标就是它），不会向外部递归。
#[tauri::command]
pub fn delete_backup(backup_dir: String) -> Result<(), String> {
    delete_backup_at(&PathBuf::from(&backup_dir), &app_data_dir())
}

/// [`delete_backup`] 的可测核心（`app_data` 注入，便于临时目录单测）。
fn delete_backup_at(target: &Path, app_data: &Path) -> Result<(), String> {
    let canonical = std::fs::canonicalize(target)
        .map_err(|e| format!("备份目录不存在或不可访问: {} ({e})", target.display()))?;
    if !canonical.is_dir() {
        return Err(format!("备份路径不是目录: {}", canonical.display()));
    }
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.starts_with(BACKUP_PREFIX) {
        return Err(format!(
            "拒绝删除：目录名必须以 {BACKUP_PREFIX} 开头（实际 {name}）"
        ));
    }
    if let Some(app_canonical) = resolve_app_data(app_data) {
        if canonical == app_canonical {
            return Err("拒绝删除：不能删除应用数据目录自身".to_string());
        }
        // 逐组件前缀比较：目标若是 app data 的祖先，删除会连用户数据一起丢掉。
        if app_canonical.starts_with(&canonical) {
            return Err(format!(
                "拒绝删除：{} 是应用数据目录的上级，删除会连带用户数据",
                canonical.display()
            ));
        }
    }
    std::fs::remove_dir_all(&canonical)
        .map_err(|e| format!("删除备份失败: {} ({e})", canonical.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::backup::common::{PRE_RESTORE_PREFIX, SLED_EXPORT_FILE};
    use crate::commands::backup::test_util::*;
    #[test]
    fn delete_backup_removes_valid_backup_dir() {
        let tmp = TempDir::new("delete-ok");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let backup = make_backup(
            tmp.path(),
            "my-chat-backup-1700000000",
            Some(SLED_EXPORT_FILE),
        );
        std::fs::write(backup.join("schema_version.txt"), b"1").expect("写数据文件");

        delete_backup_at(&backup, &app_data).expect("合法备份应可删除");

        assert!(!backup.exists(), "备份目录应被整棵删除");
        assert!(app_data.is_dir(), "应用数据目录不得受影响");
    }

    /// 恢复前保护快照与普通备份共用前缀，也必须能删。
    #[test]
    fn delete_backup_removes_pre_restore_snapshot() {
        let tmp = TempDir::new("delete-snapshot");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let snap = make_backup(
            tmp.path(),
            &format!("{PRE_RESTORE_PREFIX}1700000000123"),
            Some(SLED_EXPORT_FILE),
        );

        delete_backup_at(&snap, &app_data).expect("保护快照应可删除");
        assert!(!snap.exists());
    }

    #[test]
    fn delete_backup_rejects_arbitrary_directory() {
        let tmp = TempDir::new("delete-arbitrary");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let user_dir = make_backup(tmp.path(), "别删我", None);
        std::fs::write(user_dir.join("important.txt"), b"keep").expect("写用户文件");

        let err = delete_backup_at(&user_dir, &app_data).expect_err("任意目录必须拒绝");
        assert!(err.contains(BACKUP_PREFIX), "错误应说明前缀要求: {err}");
        assert!(
            user_dir.join("important.txt").is_file(),
            "用户文件必须原样保留"
        );
    }

    #[test]
    fn delete_backup_rejects_app_data_dir_itself() {
        let tmp = TempDir::new("delete-self");
        // 让 app data 目录本身也带备份前缀，专门验证自我保护规则
        let app_data = make_backup(tmp.path(), "my-chat-backup-self", None);
        let err = delete_backup_at(&app_data, &app_data).expect_err("不能删除应用数据目录自身");
        assert!(err.contains("应用数据目录"), "错误应说明原因: {err}");
        assert!(app_data.is_dir(), "应用数据目录必须保留");
    }

    /// `delete_backup("C:\\")` 之类：目标是 app data 的祖先时必须拒绝，
    /// 否则一次调用能连用户数据一起删掉。
    #[test]
    fn delete_backup_rejects_ancestor_of_app_data() {
        let tmp = TempDir::new("delete-ancestor");
        let outer = make_backup(tmp.path(), "my-chat-backup-outer", None);
        let app_data = outer.join("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        std::fs::write(app_data.join("schema_version.txt"), b"7").expect("写标记");

        let err = delete_backup_at(&outer, &app_data).expect_err("应用数据目录的祖先必须拒绝删除");
        assert!(err.contains("应用数据目录"), "错误应说明原因: {err}");
        assert!(
            app_data.join("schema_version.txt").is_file(),
            "数据必须原样保留"
        );
    }

    /// 全新安装、app data 目录还没建出来时，祖先保护同样必须生效。
    /// （此时 `canonicalize(app_data)` 会失败，不能因此跳过检查。）
    #[test]
    fn delete_backup_rejects_ancestor_even_when_app_data_missing() {
        let tmp = TempDir::new("delete-ancestor-missing");
        let outer = make_backup(tmp.path(), "my-chat-backup-fresh", None);
        let app_data = outer.join("com.my-chat"); // 故意不创建

        let err = delete_backup_at(&outer, &app_data).expect_err("app data 不存在也要保护");
        assert!(err.contains("应用数据目录"), "错误应说明原因: {err}");
        assert!(outer.is_dir(), "祖先目录必须保留");
    }

    #[test]
    fn delete_backup_rejects_missing_path() {
        let tmp = TempDir::new("delete-missing");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let ghost = tmp.child("my-chat-backup-404");

        assert!(
            delete_backup_at(&ghost, &app_data).is_err(),
            "不存在的路径必须拒绝"
        );
    }

    /// `..` 规范化后落到一个非备份目录 —— 必须被前缀规则拦住，且上级目录不能被动。
    #[test]
    fn delete_backup_rejects_dotdot_escaping_to_parent() {
        let tmp = TempDir::new("delete-dotdot");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let backup = make_backup(tmp.path(), "my-chat-backup-1", None);

        let escape = backup.join("..");
        let err = delete_backup_at(&escape, &app_data).expect_err(".. 规范化到上级必须拒绝");
        assert!(err.contains(BACKUP_PREFIX), "错误应说明前缀要求: {err}");
        assert!(tmp.path().is_dir(), "上级目录必须保留");
        assert!(backup.is_dir(), "备份目录本身（未被指向）必须保留");
    }

    /// 名字带前缀但是普通文件（不是目录）—— 不是备份，拒绝。
    #[test]
    fn delete_backup_rejects_regular_file() {
        let tmp = TempDir::new("delete-file");
        let app_data = tmp.child("com.my-chat");
        std::fs::create_dir_all(&app_data).expect("建 app data");
        let file = tmp.child("my-chat-backup-not-a-dir");
        std::fs::write(&file, b"x").expect("写文件");

        let err = delete_backup_at(&file, &app_data).expect_err("普通文件必须拒绝");
        assert!(err.contains("不是目录"), "错误应说明类型: {err}");
        assert!(file.is_file(), "文件必须保留");
    }
}
