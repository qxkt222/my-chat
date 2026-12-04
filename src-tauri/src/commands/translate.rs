// commands/translate.rs — 翻译引擎(专业翻译服务 / 本地 OpenAI 兼容模型)
//
// 用户明确要求:翻译用专业翻译服务而非对话 LLM。
// 引擎:
//  - google:免费免 key 网页接口(client=gtx,2026 仍可用),默认
//  - deepl:官方 API(免费档 500k 字符/月),需 key
//  - libre:LibreTranslate(开源,可自托管或公共实例),需 URL
//  - local:OpenAI 兼容本地端点(Ollama / LM Studio / llama.cpp server)
//
// T-015 修复:旧实现 `split("\n\n")` 不认 CRLF、单段超长不切、Google 走 GET
// 触发 414。这里统一 `chunk_text`：先归一化换行，再按 byte 上限在 char 边界
// 硬切；所有引擎共用同一分块器，各自使用自己的上限。

#![allow(unused_imports)]

use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

mod chunk;
mod command;
mod local;
mod providers;
mod retry;
#[cfg(test)]
mod tests;
mod types;

pub(crate) use chunk::{chunk_text, hard_split, normalize_newlines, CHUNK_MAX, LOCAL_CHUNK_MAX};
pub(crate) use command::build_client;
pub use command::{__cmd__translate_text, __tauri_command_name_translate_text, translate_text};
pub use local::{__cmd__probe_local_llm, __tauri_command_name_probe_local_llm, probe_local_llm};
pub(crate) use local::{local_request_body, local_system_prompt, local_timeout, local_translate};
pub(crate) use providers::{deepl_translate, google_translate, libre_translate};
pub(crate) use retry::{
    fail, is_retryable_status, retry_backoff, send_text, TRANSLATE_MAX_ATTEMPTS,
    TRANSLATE_RETRY_BASE,
};
pub(crate) use types::RetryFailure;
pub use types::{LocalLlm, TranslateOptions};
