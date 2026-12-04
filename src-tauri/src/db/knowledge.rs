// db/knowledge.rs — Knowledge bases, files, chunks & embeddings
//
// NOTE: create_kb/list_kbs/save_file/list_files/delete_file are the KB/file
// management half of this subsystem. The UI drives them indirectly through
// rag_index_document / delete_kb / the file-based KnowledgeManager; they are
// kept as the complete storage API for future expansion.

#![allow(unused_imports)]

use super::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

#[cfg(test)]
mod chunk_tests;
mod chunks;
#[cfg(test)]
mod delete_tests;
mod files;
mod kb;
mod types;

pub use chunks::{
    chunk_text, clamp_chunk_params, cosine_similarity, decode_embedding, delete_chunks_by_file,
    encode_embedding, list_all_chunks_with_embeddings, list_chunks, save_chunk, MAX_CHUNK_SIZE,
};
pub(crate) use files::delete_document_in;
pub use files::{delete_document, delete_file, list_files, save_file};
pub use kb::{create_kb, delete_kb, list_kbs};
pub use types::{KnowledgeBase, KnowledgeChunk, KnowledgeFile, KEYWORD_EMBEDDING_DIM};
