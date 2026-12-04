// src/commands/sdcpp/process.rs — 进程树清理
//
// sd-server 与 llama-server 都是 Windows 服务进程，清理语义完全一致：
// `/T` 连子孙进程、`/F` 强制终止。直接复用 llama 的实现，避免两份 taskkill。
#![allow(unused_imports)]

#[cfg(windows)]
pub(crate) use crate::commands::llama::taskkill_args;
pub(crate) use crate::commands::llama::{kill_process_tree, kill_process_tree_blocking};
