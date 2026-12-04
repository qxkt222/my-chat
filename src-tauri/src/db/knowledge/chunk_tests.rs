// src/db/knowledge.rs :: `chunk_tests` tests (split from the original file)

use super::{
    chunk_text, cosine_similarity, encode_embedding, KnowledgeChunk, KEYWORD_EMBEDDING_DIM,
};

/// 拼接后按原顺序「子序列匹配」：保证每个字符都出现过且没有乱序。
fn assert_covers_in_order(text: &str, chunks: &[String]) {
    let joined: String = chunks.concat();
    let mut it = joined.chars();
    for ch in text.chars() {
        assert!(
            it.any(|c| c == ch),
            "字符 {ch:?} 在分块结果中丢失或顺序被打乱"
        );
    }
}

#[test]
fn chunk_size_zero_terminates_without_panic() {
    // 修复前：end = start + 0，start 永不前进 → 无限循环 + Vec 无限增长。
    let chunks = chunk_text("abcdef", 0, 0);
    assert_eq!(
        chunks,
        vec![
            "a".to_string(),
            "b".to_string(),
            "c".to_string(),
            "d".to_string(),
            "e".to_string(),
            "f".to_string()
        ],
        "chunk_size=0 应被抬到 1（每字符一块），而不是死循环"
    );
}

#[test]
fn overlap_equal_to_chunk_size_terminates_and_keeps_content() {
    // 修复前：start = end - overlap = start → 死循环。
    let text = "abcdefghij";
    let chunks = chunk_text(text, 4, 4);
    assert!(!chunks.is_empty());
    assert!(
        chunks.len() <= text.chars().count(),
        "overlap>=chunk_size 时步长被收敛到 1，块数不应超过字符数（实际 {}）",
        chunks.len()
    );
    assert_covers_in_order(text, &chunks);
}

#[test]
fn overlap_larger_than_chunk_size_terminates_and_keeps_content() {
    // 修复前：saturating_sub(overlap) 恒为 0 → 死循环。
    let text = "abcdefghij";
    let chunks = chunk_text(text, 4, 99);
    assert!(!chunks.is_empty());
    assert!(chunks.len() <= text.chars().count());
    assert_covers_in_order(text, &chunks);
}

#[test]
fn normal_parameters_still_produce_overlapping_chunks() {
    let chunks = chunk_text("abcdefghij", 4, 1);
    assert_eq!(
        chunks,
        vec!["abcd".to_string(), "defg".to_string(), "ghij".to_string()]
    );
}

#[test]
fn empty_and_short_text_are_unchanged() {
    assert!(chunk_text("   ", 10, 2).is_empty());
    assert_eq!(chunk_text(" hello ", 10, 2), vec!["hello".to_string()]);
}

#[test]
fn clamp_bounds_chunk_size_and_overlap() {
    use super::{clamp_chunk_params, MAX_CHUNK_SIZE};
    assert_eq!(clamp_chunk_params(0, 0), (1, 0));
    assert_eq!(clamp_chunk_params(0, 50), (1, 0));
    assert_eq!(clamp_chunk_params(10, 10), (10, 9));
    assert_eq!(clamp_chunk_params(10, 99), (10, 9));
    assert_eq!(clamp_chunk_params(10, 3), (10, 3));
    assert_eq!(
        clamp_chunk_params(usize::MAX, usize::MAX),
        (MAX_CHUNK_SIZE, MAX_CHUNK_SIZE - 1)
    );
}

/// T-014：维度不等时 cosine 必须返回 None，而不是伪装成 0 分。
#[test]
fn cosine_similarity_rejects_dimension_mismatch() {
    assert_eq!(cosine_similarity(&[1.0, 0.0], &[1.0, 0.0, 0.0]), None);
    assert_eq!(cosine_similarity(&[], &[]), None);
    let same = cosine_similarity(&[1.0, 0.0], &[1.0, 0.0]).expect("同维应返回分数");
    assert!((same - 1.0).abs() < 1e-6, "相同向量余弦应为 1，实际 {same}");
}

/// T-014：旧数据缺 metadata → 按 keyword/256 处理，可被 256 维查询命中。
#[test]
fn legacy_chunk_without_metadata_defaults_to_keyword_256() {
    let chunk = KnowledgeChunk {
        id: "legacy".into(),
        kb_id: "kb".into(),
        file_id: "f".into(),
        chunk_index: 0,
        content: "旧索引".into(),
        embedding: Some(encode_embedding(&[0.1f32; KEYWORD_EMBEDDING_DIM])),
        embedding_provider: None,
        embedding_dim: None,
        metadata_json: "{}".into(),
    };
    assert_eq!(chunk.effective_embedding_dim(), Some(KEYWORD_EMBEDDING_DIM));
    assert_eq!(chunk.embedding_provider_name(), "keyword");
}

/// T-014：旧 sled value 没有新字段时仍能反序列化，不需要迁移。
#[test]
fn legacy_chunk_json_without_embedding_metadata_deserializes() {
    let json = r#"{"id":"c","kb_id":"kb","file_id":"f","chunk_index":0,
            "content":"旧数据","embedding":null,"metadata_json":"{}"}"#;
    let chunk: KnowledgeChunk = serde_json::from_str(json).expect("旧数据必须能读");
    assert!(chunk.embedding_provider.is_none());
    assert!(chunk.embedding_dim.is_none());
    assert_eq!(chunk.effective_embedding_dim(), None);
}

/// T-014：新数据写下的 provider/dim 能原样往返。
#[test]
fn chunk_embedding_metadata_round_trips() {
    let chunk = KnowledgeChunk {
        id: "c".into(),
        kb_id: "kb".into(),
        file_id: "f".into(),
        chunk_index: 0,
        content: "x".into(),
        embedding: Some(encode_embedding(&[0.1f32; 8])),
        embedding_provider: Some("openai".into()),
        embedding_dim: Some(8),
        metadata_json: "{}".into(),
    };
    let json = serde_json::to_string(&chunk).unwrap();
    let back: KnowledgeChunk = serde_json::from_str(&json).unwrap();
    assert_eq!(back.embedding_provider_name(), "openai");
    assert_eq!(back.effective_embedding_dim(), Some(8));
}
