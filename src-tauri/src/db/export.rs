// src/db/mod.rs :: export (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use sled::Db;
use std::path::{Path, PathBuf};

use super::instance::{db, key, tree};

/// 恢复流程留下的待导入文件（与 `sled_db` 同级，即 `app_data/sled_import.pending.json`）。
/// 内容是一份 `SledExport` 的 JSON —— 而不是 sled 的物理文件：运行中的 sled 持有
/// 字节范围锁，物理复制必然 `os error 33`。
pub const SLED_IMPORT_PENDING: &str = "sled_import.pending.json";

/// sled 逻辑导出的**物化**形式：`(collection_type, collection_name, [[key, value], ...])`。
///
/// `sled::Db::export()` 的第三项是惰性迭代器，必须先收集才能跨函数传递 / 序列化。
/// 注意 `Vec<u8>` 经 `serde_json` 会写成数字数组，体积约为原始数据的数倍（实测见
/// `commands::backup` 的 `backup_export_size_ratio`），换来的是与 sled 物理格式解耦。
pub type SledExport = Vec<(Vec<u8>, Vec<u8>, Vec<Vec<Vec<u8>>>)>;

/// 把整个库导出为可 JSON 序列化的物化结构（只读，不 flush、不改库）。
pub fn export_all(db: &Db) -> SledExport {
    db.export()
        .into_iter()
        .map(|(collection_type, name, iter)| (collection_type, name, iter.collect()))
        .collect()
}

/// 解析并校验导出数据，**不触碰数据库**。
///
/// 恢复流程在删掉现有 `sled_db` 之前先用它验证文件可解析：否则坏文件会让用户
/// 既没了旧库、也没导入新库。
pub fn parse_export(bytes: &[u8]) -> Result<SledExport, String> {
    let export: SledExport =
        serde_json::from_slice(bytes).map_err(|e| format!("sled 导出数据无法解析: {e}"))?;
    validate_collections(&export)?;
    Ok(export)
}

/// `sled::Db::import` 遇到未知 collection type 会 `panic!`（db.rs:384），
/// 对同一 (tree, key) 的第二次插入还会 `assert!(old.is_none())` panic
/// （db.rs:381）——两类输入都必须在进入 import 之前返回可读 Err。
///
/// 同一棵 tree 可能被拆成多个条目出现在导出里，因此去重键是
/// `(tree 名, key)` 且跨条目累计；键值项不是 `[key, value]` 两条时同样
/// 会让 sled 的 `kv[0] / kv[1]` 越界 panic，一并前置拒绝。
pub(crate) fn validate_collections(export: &SledExport) -> Result<(), String> {
    use std::collections::HashSet;

    let mut seen: HashSet<(&[u8], &[u8])> = HashSet::new();
    for (collection_type, name, kvs) in export {
        if collection_type.as_slice() != b"tree" {
            return Err(format!(
                "未知集合类型 {:?}（tree {}），已拒绝导入",
                String::from_utf8_lossy(collection_type),
                String::from_utf8_lossy(name)
            ));
        }
        for kv in kvs {
            let [k, _v] = kv.as_slice() else {
                return Err(format!(
                    "tree {} 中有格式非法的键值项（长度 {}，应为 2）",
                    String::from_utf8_lossy(name),
                    kv.len()
                ));
            };
            if !seen.insert((name.as_slice(), k.as_slice())) {
                return Err(format!(
                    "导出数据中存在重复键（tree {}，key {}），导入会触发 sled panic，已拒绝",
                    String::from_utf8_lossy(name),
                    String::from_utf8_lossy(k)
                ));
            }
        }
    }
    Ok(())
}

/// 导入目标必须是空库：`sled::Db::import` 对已存在的 key 会
/// `assert!(old.is_none())` **panic**（db.rs:381-384）。
///
/// 用 `export()` 直接判断「是否还有任何键」——与 import 实际遍历的集合完全一致，
/// 不依赖 sled 内部文件布局。
///
/// `pub(crate)`：迁移预检（T-038）也要用它区分「全新空库」与「有数据但
/// 版本落后的旧库」——空库没有可丢的数据，不需要回滚快照。
pub(crate) fn ensure_db_empty(db: &Db) -> Result<(), String> {
    for (_collection_type, name, mut iter) in db.export() {
        if iter.next().is_some() {
            return Err(format!(
                "目标数据库非空（tree {}），已取消导入以免覆盖已有数据",
                String::from_utf8_lossy(&name)
            ));
        }
    }
    Ok(())
}

/// 把导出数据导入**空库**并落盘。拒绝（Err）而非 panic 的所有情况都在这里前置判断。
pub fn import_export_into(db: &Db, export: SledExport) -> Result<(), String> {
    validate_collections(&export)?;
    ensure_db_empty(db)?;
    // import 要求第三项是**同一个**具体迭代器类型；Vec::into_iter 满足。
    let rebuilt = export
        .into_iter()
        .map(|(collection_type, name, kvs)| (collection_type, name, kvs.into_iter()))
        .collect::<Vec<_>>();
    db.import(rebuilt);
    db.flush().map_err(|e| format!("导入后 flush 失败: {e}"))?;
    Ok(())
}
