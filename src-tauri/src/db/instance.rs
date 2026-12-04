// src/db/mod.rs :: instance (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use sled::Db;
use std::path::{Path, PathBuf};

use super::migration;

use super::pending::open_db_with_pending_at;

pub(crate) static DB_INSTANCE: std::sync::LazyLock<Result<Db, String>> =
    std::sync::LazyLock::new(|| {
        let path = app_db_path();
        // 恢复流程留下的逻辑导出必须在迁移之前导入（迁移按库里的版本号决定动作）。
        // 非空库 + pending 视为半成品隔离重导，绝不 panic、也绝不删除已有数据。
        open_db_with_pending_at(&path)
    });

pub fn app_db_path() -> PathBuf {
    let base = std::env::var("APPDATA").map_or_else(
        |_| {
            PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
                .join("AppData")
                .join("Roaming")
        },
        PathBuf::from,
    );
    base.join("com.my-chat").join("sled_db")
}

pub fn init_db() -> Result<(), String> {
    let _ = db()?;
    // Schema 迁移:读版本 → 顺序执行 → 写回版本(幂等;失败保留回滚 marker,
    // 下次启动 run_pending_migration_rollback 恢复快照)
    migration::run_migrations()?;
    Ok(())
}

pub fn db() -> Result<&'static Db, String> {
    match DB_INSTANCE.as_ref() {
        Ok(db) => Ok(db),
        Err(e) => Err(e.clone()),
    }
}

pub fn tree(name: &str) -> Result<sled::Tree, String> {
    db()?
        .open_tree(name)
        .map_err(|e| format!("Tree '{name}': {e}"))
}

pub fn key(prefix: &str, id: &str) -> Vec<u8> {
    format!("{prefix}:{id}").into_bytes()
}

/// 一次前缀扫描的键值对。
pub type ScanKv = (Vec<u8>, Vec<u8>);

/// 收集一次前缀扫描的结果，**迭代器错误向上传播**（T-037）。
///
/// 旧实现是 `filter_map(Result::ok)`：读到一半 IO 出错时，剩下没读到的键
/// 被无声丢掉，调用方把半份数据当完整结果返回。抽成泛型是为了让单测能
/// 注入「先成功、再报错」的迭代器，验证错误不会被吞掉。
pub fn collect_scan<I>(prefix: &str, iter: I) -> Result<Vec<ScanKv>, String>
where
    I: Iterator<Item = sled::Result<(sled::IVec, sled::IVec)>>,
{
    let mut out = Vec::new();
    for item in iter {
        let (k, v) = item.map_err(|e| format!("扫描前缀 {prefix} 失败: {e}"))?;
        out.push((k.to_vec(), v.to_vec()));
    }
    Ok(out)
}

/// 可失败的 `scan_prefix`：读错误一律返回 `Err`，由调用方决定如何上报。
pub fn try_scan_prefix(tree: &sled::Tree, prefix: &str) -> Result<Vec<ScanKv>, String> {
    collect_scan(prefix, tree.scan_prefix(prefix.as_bytes()))
}

/// 兼容包装（`commands/mcp.rs` 仍用此签名，本轮不在改动范围内）。
///
/// 错误不再静默：落 `chat_errors.log` 后返回**空**结果，而不是把读到的
/// 半份数据当完整结果交出去。db 层内部一律用 [`try_scan_prefix`]。
pub fn scan_prefix(tree: &sled::Tree, prefix: &str) -> Vec<ScanKv> {
    match try_scan_prefix(tree, prefix) {
        Ok(v) => v,
        Err(e) => {
            crate::commands::chat::log_chat_error(&format!("DB_SCAN: {e}"));
            Vec::new()
        }
    }
}

/// 反序列化失败的统一留痕（T-037：坏记录不许静默丢弃）。
pub fn log_corrupt_record(context: &str, key: &[u8], err: &str) {
    crate::commands::chat::log_chat_error(&format!(
        "DB_CORRUPT: {context}: key={} ({err})",
        String::from_utf8_lossy(key)
    ));
}
