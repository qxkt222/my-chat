// commands/chat.rs
// SSE streaming chat command
//
// 实现按职责拆到同目录的子模块；本文件只保留入口与再导出，保证
// `commands::chat::<命令>` 路径不变（main.rs 的 generate_handler! 依赖）。
//
// bin crate 没有外部消费者，原先对外可达的类型再导出会被判「未使用」；
// 用模块级 allow 保留与原文件一致的 pub 可达性。
#![allow(unused_imports)]

mod request;
mod sse;
mod sse_parse;
mod state;
mod template;
mod types;
mod validate;
mod wait;

pub use request::{__cmd__stream_chat, __tauri_command_name_stream_chat, stream_chat};
pub use state::{
    __cmd__cancel_chat, __cmd__log_diag, __tauri_command_name_cancel_chat,
    __tauri_command_name_log_diag, cancel_chat, log_diag,
};
pub(crate) use state::{clear_cancelled, is_cancelled, log_chat_error};
pub use types::{ApiTemplateDto, ChatRequest, Message, ModelConfig};
