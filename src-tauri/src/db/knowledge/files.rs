// src/db/knowledge.rs :: files (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

use super::types::{KnowledgeChunk, KnowledgeFile};

#[allow(dead_code)]
pub fn save_file(f: &KnowledgeFile) -> Result<(), String> {
    tree("knowledge_files")?
        .insert(
            key("kf", &format!("{}:{}", f.kb_id, f.filename)),
            serde_json::to_vec(f).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Save: {e}"))?;
    Ok(())
}

#[allow(dead_code)]
pub fn list_files(kb_id: &str) -> Result<Vec<KnowledgeFile>, String> {
    let mut list = Vec::new();
    for (k, v) in try_scan_prefix(&tree("knowledge_files")?, &format!("kf:{kb_id}:"))? {
        match serde_json::from_slice::<KnowledgeFile>(&v) {
            Ok(f) => list.push(f),
            Err(e) => log_corrupt_record("list_files", &k, &e.to_string()),
        }
    }
    Ok(list)
}

#[allow(dead_code)]
pub fn delete_file(kb_id: &str, filename: &str) -> Result<(), String> {
    let tf = tree("knowledge_files")?;
    tf.remove(key("kf", &format!("{kb_id}:{filename}"))).ok();
    let tc = tree("knowledge_chunks")?;
    // T-037：先扫描（失败即返回），再逐条删
    let keys: Vec<Vec<u8>> = try_scan_prefix(&tc, &format!("kc:{kb_id}:{filename}:"))?
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    for k in keys {
        tc.remove(k).ok();
    }
    Ok(())
}

/// 删除一个文档在 sled 中的全部索引数据，返回删除的 chunk 数（T-016）。
///
/// 键布局有两代：
/// - 新：`kc:{kb_id}:{file_id}:{idx}` —— 直接按 `file_id` 前缀删；
/// - 旧：键里放的是 filename，而 chunk 载荷的 `file_id` 可能是生成 id ——
///   先按 `file_id` 删，再通过 `knowledge_files` 记录解析出 filename 补删。
///
/// 最后再扫一遍本库残留 chunk，按载荷 `file_id` 兜底。
///
/// 同时删除该文档的 `knowledge_files` 记录，避免「文件记录还在、块已没了」
/// 或反过来的半删除状态。
pub fn delete_document(kb_id: &str, file_id: &str) -> Result<usize, String> {
    delete_document_in(
        &tree("knowledge_chunks")?,
        &tree("knowledge_files")?,
        kb_id,
        file_id,
    )
}

pub(crate) fn delete_document_in(
    tc: &sled::Tree,
    tf: &sled::Tree,
    kb_id: &str,
    file_id: &str,
) -> Result<usize, String> {
    let mut prefixes = vec![format!("kc:{kb_id}:{file_id}:")];
    // 旧数据：file_id 是生成 id，键里用的是 filename，查文件记录补上 filename 前缀。
    // T-037：扫描错误向上传播；坏文件记录记日志（不静默跳过）
    for (k, v) in try_scan_prefix(tf, &format!("kf:{kb_id}:"))? {
        let Ok(f) = serde_json::from_slice::<KnowledgeFile>(&v) else {
            log_corrupt_record("delete_document/files", &k, "JSON 解析失败");
            continue;
        };
        if f.id == file_id || f.filename == file_id {
            let legacy = format!("kc:{kb_id}:{}:", f.filename);
            if !prefixes.contains(&legacy) {
                prefixes.push(legacy);
            }
            tf.remove(k).map_err(|e| format!("Del file: {e}"))?;
        }
    }

    let mut deleted = 0usize;
    for prefix in &prefixes {
        for (k, _) in try_scan_prefix(tc, prefix)? {
            tc.remove(k).map_err(|e| format!("Del chunk: {e}"))?;
            deleted += 1;
        }
    }
    // 兜底：键布局再不同，只要 chunk 载荷里的 file_id 匹配也删掉。
    for (k, v) in try_scan_prefix(tc, &format!("kc:{kb_id}:"))? {
        let Ok(c) = serde_json::from_slice::<KnowledgeChunk>(&v) else {
            log_corrupt_record("delete_document/chunks", &k, "JSON 解析失败");
            continue;
        };
        if c.file_id == file_id {
            tc.remove(k).map_err(|e| format!("Del chunk: {e}"))?;
            deleted += 1;
        }
    }
    Ok(deleted)
}
