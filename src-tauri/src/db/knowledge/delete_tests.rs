// src/db/knowledge.rs :: `delete_tests` tests (split from the original file)

use super::{delete_document_in, KnowledgeChunk, KnowledgeFile};
use crate::db::{key, scan_prefix};
use sled::{Db, Tree};
use std::path::PathBuf;

/// 临时 sled 库；`Drop` 里先关库再删目录（Windows 上库开着时删目录会静默失败）。
struct TempDb {
    dir: PathBuf,
    db: Option<Db>,
}

impl TempDb {
    fn new(tag: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("mychat-kb-delete-{tag}-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = sled::open(&dir).expect("打开临时 sled");
        Self { dir, db: Some(db) }
    }

    fn trees(&self) -> (Tree, Tree) {
        let db = self.db.as_ref().expect("db 存活");
        (
            db.open_tree("knowledge_chunks").expect("建 chunks 树"),
            db.open_tree("knowledge_files").expect("建 files 树"),
        )
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        drop(self.db.take());
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn chunk(kb_id: &str, file_id: &str, idx: i64) -> KnowledgeChunk {
    KnowledgeChunk {
        id: format!("{file_id}-{idx}"),
        kb_id: kb_id.into(),
        file_id: file_id.into(),
        chunk_index: idx,
        content: format!("chunk {file_id} {idx}"),
        embedding: None,
        embedding_provider: None,
        embedding_dim: None,
        metadata_json: "{}".into(),
    }
}

/// 按 `save_chunk` 的键布局写入：`kc:{kb}:{file_id}:{idx}`。
fn put_chunk(tc: &Tree, c: &KnowledgeChunk, key_file_segment: &str) {
    tc.insert(
        key(
            "kc",
            &format!("{}:{}:{}", c.kb_id, key_file_segment, c.chunk_index),
        ),
        serde_json::to_vec(c).expect("序列化 chunk"),
    )
    .expect("写 chunk");
}

fn put_file(tf: &Tree, f: &KnowledgeFile) {
    tf.insert(
        key("kf", &format!("{}:{}", f.kb_id, f.filename)),
        serde_json::to_vec(f).expect("序列化 file"),
    )
    .expect("写 file");
}

/// 按 `file_id` 前缀删除：目标文件的块全删，其他文件不动，返回值是删除块数。
#[test]
fn delete_document_removes_chunks_by_file_id() {
    let tmp = TempDb::new("by-file-id");
    let (tc, tf) = tmp.trees();
    put_chunk(&tc, &chunk("kb1", "doc-a", 0), "doc-a");
    put_chunk(&tc, &chunk("kb1", "doc-a", 1), "doc-a");
    put_chunk(&tc, &chunk("kb1", "doc-b", 0), "doc-b");
    put_chunk(&tc, &chunk("kb2", "doc-a", 0), "doc-a");

    let removed = delete_document_in(&tc, &tf, "kb1", "doc-a").expect("删除应成功");

    assert_eq!(removed, 2, "应只统计目标文档删掉的块");
    assert!(scan_prefix(&tc, "kc:kb1:doc-a:").is_empty());
    assert_eq!(
        scan_prefix(&tc, "kc:kb1:doc-b:").len(),
        1,
        "其他文件不得误删"
    );
    assert_eq!(
        scan_prefix(&tc, "kc:kb2:doc-a:").len(),
        1,
        "其他知识库不得误删"
    );
}

/// 旧数据：键用 `filename`，`chunk.file_id` 是生成 id。按 id 删除时须经文件记录
/// 解析出 `filename`，再按 `filename` 前缀删。
#[test]
fn delete_document_removes_legacy_filename_keyed_chunks() {
    let tmp = TempDb::new("legacy");
    let (tc, tf) = tmp.trees();
    let legacy = chunk("kb1", "uuid-1", 0);
    put_chunk(&tc, &legacy, "report.pdf");
    put_file(
        &tf,
        &KnowledgeFile {
            id: "uuid-1".into(),
            kb_id: "kb1".into(),
            filename: "report.pdf".into(),
            content: "legacy".into(),
        },
    );

    let removed = delete_document_in(&tc, &tf, "kb1", "uuid-1").expect("删除应成功");

    assert_eq!(removed, 1);
    assert!(scan_prefix(&tc, "kc:kb1:").is_empty(), "旧键的块必须删掉");
    assert!(
        scan_prefix(&tf, "kf:kb1:").is_empty(),
        "文件记录也应一并删除"
    );
}

/// 兜底：键布局再不同，只要 chunk 载荷里的 `file_id` 匹配也要删掉。
#[test]
fn delete_document_falls_back_to_chunk_payload_file_id() {
    let tmp = TempDb::new("payload");
    let (tc, tf) = tmp.trees();
    put_chunk(&tc, &chunk("kb1", "target", 0), "some-other-key");

    let removed = delete_document_in(&tc, &tf, "kb1", "target").expect("删除应成功");

    assert_eq!(removed, 1);
    assert!(scan_prefix(&tc, "kc:kb1:").is_empty());
}
