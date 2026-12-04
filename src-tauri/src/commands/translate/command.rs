// src/commands/translate.rs :: command (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use reqwest::Client;
use serde::Deserialize;
use std::time::Duration;

use super::local::local_translate;

use super::providers::{deepl_translate, google_translate, libre_translate};

use super::types::TranslateOptions;

#[tauri::command]
pub async fn translate_text(text: String, opts: TranslateOptions) -> Result<String, String> {
    match opts.engine.as_str() {
        "deepl" => {
            deepl_translate(&text, &opts.target_lang, &opts.deepl_key, &opts.proxy_url).await
        }
        "libre" => {
            libre_translate(&text, &opts.target_lang, &opts.libre_url, &opts.proxy_url).await
        }
        "local" => local_translate(&text, &opts.target_lang, opts.local.as_ref()).await,
        _ => google_translate(&text, &opts.target_lang, &opts.proxy_url).await,
    }
}

/// 构造 HTTP 客户端;`proxy_url` 非空时走代理(国内访问 Google 必需,
/// 如 <http://127.0.0.1:7890>)。统一走 `net` 模块,继承 10s 建连 / 120s 总超时 /
/// 不跟随重定向的策略(RS-07)。
pub(crate) fn build_client(proxy_url: &str) -> Result<Client, String> {
    crate::net::client_with_proxy(proxy_url)
}
