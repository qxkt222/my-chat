// src/db/knowledge.rs :: types (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct KnowledgeBase {
    pub id: String,
    pub name: String,
    pub description: String,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct KnowledgeFile {
    pub id: String,
    pub kb_id: String,
    pub filename: String,
    pub content: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct KnowledgeChunk {
    pub id: String,
    pub kb_id: String,
    pub file_id: String,
    pub chunk_index: i64,
    pub content: String,
    pub embedding: Option<Vec<u8>>,
    /// 生成该分块 embedding 的 provider（`keyword` / `openai`）。
    /// 旧数据没有该字段 → `None` → 按 `keyword` 处理，不需要迁移。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding_provider: Option<String>,
    /// 该分块 embedding 的维度。旧数据没有该字段 → `None` →
    /// 由 `effective_embedding_dim` 按 keyword 缺省维度 256 处理。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding_dim: Option<usize>,
    pub metadata_json: String,
}

/// keyword embedder 的输出维度，也是旧数据缺 metadata 时的缺省维度。
pub const KEYWORD_EMBEDDING_DIM: usize = 256;

impl KnowledgeChunk {
    /// 生成该分块 embedding 的 provider；旧数据缺 metadata 时视为 `keyword`。
    /// 当前检索只按维度过滤，provider 名保留给诊断/测试读取。
    #[allow(dead_code)]
    #[must_use]
    pub fn embedding_provider_name(&self) -> &str {
        self.embedding_provider.as_deref().unwrap_or("keyword")
    }

    /// 该分块 embedding 的有效维度。
    ///
    /// 新数据直接读写入时记录的 `embedding_dim`；旧数据缺字段时按
    /// keyword 缺省维度 256 处理（无需迁移）。没有 embedding 时为 `None`。
    /// 旧数据若实际存了别的维度（例如修复前 `OpenAI` 重建的 1536 维），
    /// `rank_vector` 还会用解码后的真实长度再校验一次，不会误入向量轨。
    #[must_use]
    pub fn effective_embedding_dim(&self) -> Option<usize> {
        self.embedding
            .as_ref()
            .map(|_| self.embedding_dim.unwrap_or(KEYWORD_EMBEDDING_DIM))
    }
}
