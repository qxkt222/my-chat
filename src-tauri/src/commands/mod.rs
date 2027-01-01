//! commands — 0.6.0 保留的旧 Tauri 命令模块（FREEZE §8.1 的 40 条）。
//!
//! 保留：根 fs/app 7 条（在 `lib.rs`）、`card_io`(2)、`docs`(3)、`backup`(7)、`llama`(3)、
//! `sdcpp`(3)、`runtime`(1)、`whisper`(4)、`ops`(10)。已删除：chat/db/mcp/team/plugin/rag/
//! memory/draw/translate/search/protection（§8.2 的 84 条）。
//!
//! `migrate` 为 W4-A 占位 stub（7 条 `v6_*` 命令名已在此登记）。

pub mod backup;
pub mod card_io;
pub mod docs;
pub mod llama;
pub mod migrate;
pub mod ops;
pub mod runtime;
pub mod sdcpp;
pub mod whisper;
