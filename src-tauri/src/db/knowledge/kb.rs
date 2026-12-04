// src/db/knowledge.rs :: kb (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

use super::types::KnowledgeBase;

#[allow(dead_code)]
pub fn create_kb(kb: &KnowledgeBase) -> Result<(), String> {
    tree("knowledge_bases")?
        .insert(
            key("kb", &kb.id),
            serde_json::to_vec(kb).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Save: {e}"))?;
    Ok(())
}

#[allow(dead_code)]
pub fn list_kbs() -> Result<Vec<KnowledgeBase>, String> {
    let mut list = Vec::new();
    // T-037：扫描 IO 错误向上传播；坏记录记日志后跳过
    for (k, v) in try_scan_prefix(&tree("knowledge_bases")?, "kb:")? {
        match serde_json::from_slice::<KnowledgeBase>(&v) {
            Ok(kb) => list.push(kb),
            Err(e) => log_corrupt_record("list_kbs", &k, &e.to_string()),
        }
    }
    Ok(list)
}

#[allow(dead_code)]
pub fn delete_kb(id: &str) -> Result<(), String> {
    let tkb = tree("knowledge_bases")?;
    tkb.remove(key("kb", id)).ok();
    let tf = tree("knowledge_files")?;
    // T-037：先扫描再删，扫描失败时不留下「删了一半」的知识库
    let file_keys: Vec<Vec<u8>> = try_scan_prefix(&tf, &format!("kf:{id}:"))?
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    let tc = tree("knowledge_chunks")?;
    let chunk_keys: Vec<Vec<u8>> = try_scan_prefix(&tc, &format!("kc:{id}:"))?
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    for k in file_keys {
        tf.remove(k).ok();
    }
    for k in chunk_keys {
        tc.remove(k).ok();
    }
    Ok(())
}
