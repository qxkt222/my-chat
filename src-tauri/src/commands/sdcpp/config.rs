// src/commands/sdcpp/config.rs — 配置校验与路径解析（纯函数，便于单测）
#![allow(unused_imports)]

use std::path::Path;

use super::types::SdConfig;

/// 复用 llama 的端口分配与普通文件校验：语义完全一致。
pub(crate) use crate::commands::llama::{allocate_port, validate_file};

/// 允许的模型后缀（大小写不敏感）。
pub(crate) const MODEL_EXTENSIONS: [&str; 3] = ["safetensors", "ckpt", "gguf"];

/// 校验路径、模型后缀与端口；纯函数，不触碰进程。
pub(crate) fn validate_config(cfg: &SdConfig) -> Result<(), String> {
    if let Some(server) = cfg.server_path.as_deref() {
        validate_file(server, "sd-server 可执行文件")?;
    }
    validate_model_file(&cfg.model_path)?;
    if cfg.port == Some(0) {
        return Err("端口不能为 0：不指定端口（port=null）时由应用自动分配".to_string());
    }
    Ok(())
}

/// 模型文件校验：存在、是普通文件、后缀在允许集合内。
pub(crate) fn validate_model_file(raw: &str) -> Result<(), String> {
    validate_file(raw, "Stable Diffusion 模型文件")?;
    let ext_ok = Path::new(raw)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            MODEL_EXTENSIONS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        });
    if !ext_ok {
        return Err(format!(
            "模型文件必须是 .safetensors / .ckpt / .gguf 格式（大小写不敏感）: {raw}"
        ));
    }
    Ok(())
}

/// 解析最终使用的 `sd-server` 路径：显式路径优先，否则用内置运行时。
///
/// 两条路都没有时给出可操作的中文错误，而不是让命令以空路径启动。
pub(crate) fn resolve_server_path(
    explicit: Option<&str>,
    bundled: Option<&str>,
) -> Result<String, String> {
    if let Some(path) = explicit {
        return Ok(path.to_string());
    }
    bundled.map(str::to_owned).ok_or_else(|| {
        "未找到内置 sd-server.exe；请在配置中提供 serverPath，或重新安装包含内置运行时的版本"
            .to_string()
    })
}
