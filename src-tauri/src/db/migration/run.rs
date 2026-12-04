// src/db/migration.rs :: run (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, try_scan_prefix};
use sled::Db;
use std::path::{Path, PathBuf};

use super::snapshot::{clear_migration_marker, preflight_snapshot};

use super::version::{
    app_data_dir, current_version, marker_path, write_file_version_at, write_version, MIGRATIONS,
    SCHEMA_FILE, SCHEMA_VERSION_LATEST,
};

/// 主入口:读版本 → 顺序执行迁移 → 写回版本 → flush → 写文件版本。
/// 由 `init_db` 调用(sled 已打开,因此【不在此处做文件快照】——
/// 快照由 `preflight_snapshot` 在 DB 打开前完成)。
/// 迁移失败返回 Err 并保留回滚 marker(下次启动 rollback 后重试)。
pub fn run_migrations() -> Result<(), String> {
    let db = crate::db::db()?;
    if let Err(e) = migrate_db(db) {
        // 除返回值外再落一份文件:setup 的错误最终只会变成启动失败,
        // 用户看不到 stderr;migration_error.log 至少能在排障时读到原因。
        let _ = std::fs::write(app_data_dir().join("migration_error.log"), format!("{e}\n"));
        return Err(e);
    }
    let _ = db.flush();
    clear_migration_marker();
    // 双版本同步:文件侧版本写为 LATEST(下次启动 preflight 跳过快照)
    write_file_version_at(&app_data_dir(), SCHEMA_VERSION_LATEST);
    Ok(())
}

/// 迁移核心(可单测):读版本 → 检查 → 顺序执行迁移 → 写回版本。
///
/// RS-19:库版本**高于**本程序支持的最新版本时直接 Err。旧实现
/// `if from >= LATEST { return Ok(()) }` 会让旧版程序照常打开新版库、
/// 继续读写成"看似正常"的状态,直到某次写入把新字段/新结构破坏。
/// 现在启动即失败(main.rs setup 返回 Err,应用不进入主界面),错误信息
/// 明确告知"数据由更新版本创建"。
pub(crate) fn migrate_db(db: &Db) -> Result<(), String> {
    migrate_db_at(db, &app_data_dir())
}

/// [`migrate_db`] 的可测核心（`app_data` 路径注入）。
pub(crate) fn migrate_db_at(db: &Db, app_data: &Path) -> Result<(), String> {
    let from = current_version(db);
    if from > SCHEMA_VERSION_LATEST {
        return Err(format!(
            "数据库 schema 版本为 {from},高于本程序支持的最新版本 {SCHEMA_VERSION_LATEST};\
             数据可能由更新版本的 my-chat 创建。请升级程序后再打开(已停止迁移与读写,避免损坏数据)。"
        ));
    }
    if from == SCHEMA_VERSION_LATEST {
        return Ok(());
    }
    ensure_migration_rollback_point(db, app_data, from)?;
    let mut v = from;
    for (i, m) in MIGRATIONS.iter().enumerate() {
        let target = i as i64 + 2;
        if v < target {
            m(db)?;
            v = target;
            write_version(db, v)?;
        }
    }
    Ok(())
}

/// T-038：迁移前必须已有回滚点（marker → 快照）。
///
/// 旧实现只信文件侧 `schema_version.txt`：恢复一份旧备份后，若该文件仍写着
/// 新版本（恢复只替换 `sled_db` 时就是这样），preflight 会跳过快照，迁移在
/// **没有回滚点**的情况下改数据。现在 DB 打开后按库内 `current_version` 再判一次：
///
/// - marker 存在 → 回滚点齐全，放行；
/// - 库是全新的空库 → 没有可丢的数据，放行（否则首次启动会永远拒绝迁移）；
/// - 有数据但无 marker → 拒绝迁移。此时 sled 已被 Windows 锁住，无法安全补拍
///   物理快照；把文件侧版本写回库内真实版本，下次启动的 preflight 就会拍快照，
///   重启后即可正常迁移。数据在本次拒绝中分毫未动。
pub(crate) fn ensure_migration_rollback_point(
    db: &Db,
    app_data: &Path,
    from: i64,
) -> Result<(), String> {
    if marker_path(app_data).exists() {
        return Ok(());
    }
    if crate::db::ensure_db_empty(db).is_ok() {
        return Ok(());
    }
    let schema_file = app_data.join(SCHEMA_FILE);
    let hint = if std::fs::write(&schema_file, from.to_string()).is_ok() {
        "已把文件侧版本号修正为库内版本，请重启应用完成迁移前快照后重试".to_string()
    } else {
        format!(
            "且无法写入 {}（请检查该目录是否可写）",
            schema_file.display()
        )
    };
    Err(format!(
        "数据库 schema 版本为 {from}，低于最新 {SCHEMA_VERSION_LATEST}，但没有迁移前快照\
         （{} 不存在）；为避免无回滚点地改动数据，本次迁移已中止，数据未改动。{hint}。",
        marker_path(app_data).display()
    ))
}

/// m2: memories 急切回填 embedding(此前靠 `search_memories` 查询时逐条自愈)。
/// 幂等:已有合法 embedding(len >= 4)的跳过。
pub(crate) fn migrate_1_to_2(db: &Db) -> Result<(), String> {
    let t = db
        .open_tree("memories")
        .map_err(|e| format!("打开 memories: {e}"))?;
    let mut updated = 0usize;
    // T-037：扫描 IO 错误向上传播（迁移不能基于半份数据继续写库）
    for (k, v) in try_scan_prefix(&t, "mem:")? {
        let Ok(mut mem) = serde_json::from_slice::<crate::db::memory::Memory>(&v) else {
            log_corrupt_record("migrate_1_to_2", &k, "JSON 解析失败");
            continue;
        };
        let ok = mem.embedding.as_ref().is_some_and(|b| b.len() >= 4);
        if ok {
            continue;
        }
        let emb = crate::rag::embedder::keyword_embed(&mem.content);
        mem.embedding = Some(crate::db::memory::encode_embedding(&emb));
        t.insert(
            k,
            serde_json::to_vec(&mem).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("写回: {e}"))?;
        updated += 1;
    }
    if updated > 0 {
        let _ = t.flush();
    }
    Ok(())
}

/// m3: `knowledge_chunks` 回填缺失 embedding(缺失的 chunk 无法参与向量检索)。
/// 幂等:已有合法 embedding 的跳过。
pub(crate) fn migrate_2_to_3(db: &Db) -> Result<(), String> {
    let t = db
        .open_tree("knowledge_chunks")
        .map_err(|e| format!("打开 chunks: {e}"))?;
    let mut updated = 0usize;
    // T-037：同上，读错误必须中止迁移而不是跳过
    for (k, v) in try_scan_prefix(&t, "kc:")? {
        let Ok(mut chunk) = serde_json::from_slice::<crate::db::knowledge::KnowledgeChunk>(&v)
        else {
            log_corrupt_record("migrate_2_to_3", &k, "JSON 解析失败");
            continue;
        };
        let ok = chunk.embedding.as_ref().is_some_and(|b| b.len() >= 4);
        if ok {
            continue;
        }
        let emb = crate::rag::embedder::keyword_embed(&chunk.content);
        chunk.embedding = Some(crate::db::knowledge::encode_embedding(&emb));
        t.insert(
            k,
            serde_json::to_vec(&chunk).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("写回: {e}"))?;
        updated += 1;
    }
    if updated > 0 {
        let _ = t.flush();
    }
    Ok(())
}
