// src/commands/llama.rs :: config (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::{Child, Command};

use super::types::{LlamaConfig, PORT_ALLOC_ATTEMPTS};

/// 校验路径与参数；纯函数，便于单测。
pub(crate) fn validate_config(cfg: &LlamaConfig) -> Result<(), String> {
    validate_file(&cfg.server_path, "llama-server 可执行文件")?;
    validate_file(&cfg.model_path, "GGUF 模型文件")?;
    let is_gguf = Path::new(&cfg.model_path)
        .extension()
        .is_some_and(|ext| ext.to_str().is_some_and(|e| e.eq_ignore_ascii_case("gguf")));
    if !is_gguf {
        return Err(format!(
            "模型文件必须是 .gguf 格式（大小写不敏感）: {}",
            cfg.model_path
        ));
    }
    if cfg.port == Some(0) {
        return Err("端口不能为 0：不指定端口（port=null）时由应用自动分配".to_string());
    }
    Ok(())
}

pub(crate) fn validate_file(raw: &str, label: &str) -> Result<(), String> {
    match std::fs::metadata(Path::new(raw)) {
        Ok(meta) if meta.is_file() => Ok(()),
        Ok(_) => Err(format!("{label}不是普通文件: {raw}")),
        Err(_) => Err(format!("{label}不存在或不可访问: {raw}")),
    }
}

/// 取一个当前可用的本地端口：bind 后立即释放，交给 llama-server 重新绑定。
pub(crate) fn allocate_port() -> Result<u16, String> {
    let mut last_err = "未知错误".to_owned();
    for _ in 0..PORT_ALLOC_ATTEMPTS {
        match TcpListener::bind("127.0.0.1:0") {
            Ok(listener) => match listener.local_addr() {
                Ok(addr) => return Ok(addr.port()),
                Err(e) => last_err = e.to_string(),
            },
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!(
        "分配本地端口失败（已尝试 {PORT_ALLOC_ATTEMPTS} 次）: {last_err}"
    ))
}
