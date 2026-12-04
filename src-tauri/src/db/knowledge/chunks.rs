// src/db/knowledge.rs :: chunks (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

use super::types::KnowledgeChunk;

// T-070 起索引改用 sled 事务直写（rag/mod.rs），这两个逐条 API 保留给
// 外部调用/后续维护；当前 bin target 无调用点，显式豁免 dead_code。
#[allow(dead_code)]
pub fn save_chunk(c: &KnowledgeChunk) -> Result<(), String> {
    tree("knowledge_chunks")?
        .insert(
            key(
                "kc",
                &format!("{}:{}:{}", c.kb_id, c.file_id, c.chunk_index),
            ),
            serde_json::to_vec(c).map_err(|e| format!("Ser: {e}"))?,
        )
        .map_err(|e| format!("Save: {e}"))?;
    Ok(())
}

pub fn list_chunks(kb_id: &str) -> Result<Vec<KnowledgeChunk>, String> {
    let mut list = Vec::new();
    // T-037：扫描 IO 错误向上传播（半份 chunk 列表会让检索结果失真）
    for (k, v) in try_scan_prefix(&tree("knowledge_chunks")?, &format!("kc:{kb_id}:"))? {
        match serde_json::from_slice::<KnowledgeChunk>(&v) {
            Ok(c) => list.push(c),
            Err(e) => log_corrupt_record("list_chunks", &k, &e.to_string()),
        }
    }
    list.sort_by_key(|c| c.chunk_index);
    Ok(list)
}

pub fn list_all_chunks_with_embeddings() -> Result<Vec<KnowledgeChunk>, String> {
    let mut list = Vec::new();
    for (k, v) in try_scan_prefix(&tree("knowledge_chunks")?, "kc:")? {
        match serde_json::from_slice::<KnowledgeChunk>(&v) {
            Ok(c) if c.embedding.is_some() => list.push(c),
            Ok(_) => {}
            Err(e) => log_corrupt_record("list_all_chunks", &k, &e.to_string()),
        }
    }
    Ok(list)
}

/// Remove all chunks of one file. Chunk keys are `kc:{kb_id}:{file_id}:{idx`},
/// so this is a direct prefix delete — no full-table scan (the old version
/// scanned every chunk and did a `contains()` substring match).
#[allow(dead_code)] // T-070：索引改事务内按前缀删，保留 API 供外部/测试使用。
pub fn delete_chunks_by_file(kb_id: &str, file_id: &str) -> Result<(), String> {
    let t = tree("knowledge_chunks")?;
    let prefix = format!("kc:{kb_id}:{file_id}:");
    // T-037：先扫描再删，扫描失败时一条都不删
    let keys: Vec<Vec<u8>> = try_scan_prefix(&t, &prefix)?
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    for k in keys {
        t.remove(k).map_err(|e| format!("Del: {e}"))?;
    }
    Ok(())
}

/// 单个分块的字数上限。`20000` 字已远超 embedding 模型输入窗口的常见上限，
/// 再大只会把整篇文档塞进一次请求；封顶是为了给前端/外部调用一个可预期边界。
pub const MAX_CHUNK_SIZE: usize = 20_000;

/// 把外部传入的分块参数收敛到安全区间（RS-06）。
///
/// 旧实现的 `start = end.saturating_sub(overlap)` 在 `chunk_size == 0` 或
/// `overlap >= chunk_size` 时算出 `next_start <= start`，循环永不前进：
/// 每轮都向 `Vec` 压一块，直到内存耗尽。这里保证：
/// - `chunk_size ∈ [1, MAX_CHUNK_SIZE]`（0 抬到 1）
/// - `overlap ≤ chunk_size - 1`（`usize` 无负值，`max(0)` 天然成立）
///
/// 于是步长 `chunk_size - overlap ≥ 1`，循环必然在有限步内结束。
#[must_use]
pub fn clamp_chunk_params(chunk_size: usize, overlap: usize) -> (usize, usize) {
    let chunk_size = chunk_size.clamp(1, MAX_CHUNK_SIZE);
    let overlap = overlap.min(chunk_size - 1);
    (chunk_size, overlap)
}

pub fn chunk_text(text: &str, chunk_size: usize, overlap: usize) -> Vec<String> {
    let (chunk_size, overlap) = clamp_chunk_params(chunk_size, overlap);
    let text = text.trim();
    if text.is_empty() {
        return vec![];
    }
    if text.len() <= chunk_size {
        return vec![text.to_string()];
    }
    let chars: Vec<char> = text.chars().collect();
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let end = (start + chunk_size).min(chars.len());
        chunks.push(chars[start..end].iter().collect());
        if end >= chars.len() {
            break;
        }
        let next_start = end.saturating_sub(overlap);
        // 兜底：即便将来的 clamp 逻辑被改坏，也不允许在这里死循环吃内存。
        if next_start <= start {
            break;
        }
        start = next_start;
    }
    chunks
}

pub fn encode_embedding(vec: &[f32]) -> Vec<u8> {
    vec.iter().flat_map(|f| f.to_le_bytes()).collect()
}

pub fn decode_embedding(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .filter_map(|b| b.try_into().ok().map(f32::from_le_bytes))
        .collect()
}

/// 余弦相似度。维度不一致或为空时返回 `None`，调用方必须显式跳过 ——
/// 旧实现返回 0.0，被 `rank_vector` 当成真实相似度混进 RRF。
#[must_use]
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> Option<f32> {
    if a.len() != b.len() || a.is_empty() {
        return None;
    }
    let (dot, na, nb) = a
        .iter()
        .zip(b.iter())
        .fold((0.0, 0.0, 0.0), |(d, na, nb), (&x, &y)| {
            (d + x * y, na + x * x, nb + y * y)
        });
    let denom = (na * nb).sqrt();
    if denom == 0.0 {
        Some(0.0)
    } else {
        Some(dot / denom)
    }
}
