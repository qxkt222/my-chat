// commands/whisper.rs — 本地 Whisper 语音转写（whisper-cli 优先，Python 兜底）
//
// 为什么选 sidecar 而不是 whisper-rs：
//   本机 Windows 构建链没有 CMake / MSVC / libclang，whisper-rs 底下的
//   whisper.cpp 原生构建必然失败。独立进程路线零新增 Rust 依赖，构建链风险最小。
//
// 两条路线，命令契约完全一致（前端不用改）：
//   1. whisper-cli.exe（原路线）：下载 ggml-{tiny|base|small}.bin，拼命令行转写。
//   2. whisper_sidecar.py（兜底）：本机没有 CMake/MSVC，whisper-cli 编译不出来，
//      而 Python 已装 faster_whisper。Rust spawn 脚本，模型缓存走
//      `models--Systran--faster-whisper-<size>` 布局。
//
// 查找顺序（安装包优先，其次用户目录，最后 PATH）：
//   whisper-cli.exe:
//     1. <resource_dir>/resources/whisper/whisper-cli.exe
//     2. <CARGO_MANIFEST_DIR>/resources/whisper/whisper-cli.exe（开发模式）
//     3. %APPDATA%\com.my-chat\whisper\whisper-cli.exe
//     4. PATH 里的 whisper-cli.exe
//   whisper_sidecar.py（仅在没有 whisper-cli 时才会去找 Python 解释器）:
//     1. <resource_dir>/resources/whisper/whisper_sidecar.py
//     2. <CARGO_MANIFEST_DIR>/resources/whisper/whisper_sidecar.py（开发模式）
//     3. %APPDATA%\com.my-chat\whisper\whisper_sidecar.py
//
// 并发/取消：下载用原子布尔取消；下载与转写各自记住子进程 PID，取消时杀
// 进程树（Windows 上 whisper-cli / Python 可能再拉子进程，必须按树清理）。

use serde::Serialize;
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// 下载进度事件名（前端 `listen("whisper-download-progress")`）。
pub const WHISPER_PROGRESS_EVENT: &str = "whisper-download-progress";

/// 模型所在目录（相对 `%APPDATA%\com.my-chat`）。
const MODEL_DIR: &str = "whisper";
/// 用户选择档位的设置键。
const MODEL_SIZE_SETTING: &str = "whisper_model_size";
const ALLOWED_SIZES: [&str; 3] = ["tiny", "base", "small"];
const DEFAULT_SIZE: &str = "small";
/// whisper.cpp 官方模型仓库。
const MODEL_URL_BASE: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
/// Python 兜底脚本文件名。
const SIDECAR_SCRIPT: &str = "whisper_sidecar.py";
/// faster-whisper 的 HF 缓存目录名前缀（`Systran/faster-whisper-<size>` 转义）。
const FASTER_WHISPER_CACHE_PREFIX: &str = "models--Systran--faster-whisper-";
/// 下载镜像；仅在调用方未设置 `HF_ENDPOINT` 时注入。
const HF_ENDPOINT_DEFAULT: &str = "https://hf-mirror.com";
/// 允许交给 whisper-cli 的音频后缀（whisper.cpp 官方支持这几类容器）。
const ALLOWED_AUDIO_EXTS: [&str; 7] = ["wav", "mp3", "m4a", "webm", "ogg", "flac", "mp4"];
/// 单次转写音频上限：超过它多半是误选了视频/镜像文件。
const MAX_AUDIO_BYTES: u64 = 512 * 1024 * 1024;
/// 转写墙钟上限：模型损坏或音频异常时避免阻塞线程永久挂住。
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_mins(10);
/// 模型下载墙钟上限：网络卡死时同样要有终点。
const DOWNLOAD_TIMEOUT: Duration = Duration::from_hours(1);

static DOWNLOAD_CANCEL: AtomicBool = AtomicBool::new(false);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);
static TRANSCRIBE_CANCEL: AtomicBool = AtomicBool::new(false);
static DOWNLOAD_PID: Mutex<Option<u32>> = Mutex::new(None);
static TRANSCRIBE_PID: Mutex<Option<u32>> = Mutex::new(None);

/// 前端契约（camelCase）：`{ modelPresent, modelPath, modelSize }`。
///
/// 加 `struct_field_names` allow：三个字段都以 model 开头是外部契约决定的，
/// 改名会破坏前端 wrapper，不值得为 lint 让路。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_field_names)]
pub struct WhisperStatus {
    pub model_present: bool,
    pub model_path: String,
    /// 字节数；模型不存在时为 0。
    pub model_size: i64,
}

/// 只接受 tiny / base / small。挡掉 `../../evil` 这类把文件名拼出目录的输入。
pub(crate) fn validate_size(size: &str) -> Result<&'static str, String> {
    let normalized = size.trim().to_ascii_lowercase();
    ALLOWED_SIZES
        .iter()
        .copied()
        .find(|allowed| *allowed == normalized)
        .ok_or_else(|| format!("不支持的 Whisper 模型档位「{size}」：可选 tiny / base / small"))
}

/// 模型下载地址（纯函数，单测钉住 URL 形状）。
pub(crate) fn model_url(size: &str) -> Result<String, String> {
    let size = validate_size(size)?;
    Ok(format!("{MODEL_URL_BASE}/ggml-{size}.bin"))
}

fn model_dir() -> PathBuf {
    crate::app_data_dir().join(MODEL_DIR)
}

fn model_path(dir: &Path, size: &str) -> PathBuf {
    dir.join(format!("ggml-{size}.bin"))
}

/// faster-whisper 的缓存目录：`<root>/models--Systran--faster-whisper-<size>`。
fn faster_whisper_dir(dir: &Path, size: &str) -> PathBuf {
    dir.join(format!("{FASTER_WHISPER_CACHE_PREFIX}{size}"))
}

/// 递归统计目录内普通文件总字节数（不跟随符号链接，避免缓存自引用）。
fn dir_total_size(dir: &Path) -> u64 {
    let mut total = 0_u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_dir() {
                stack.push(entry.path());
            } else if file_type.is_file() {
                if let Ok(meta) = entry.metadata() {
                    total = total.saturating_add(meta.len());
                }
            }
        }
    }
    total
}

/// 用户选择的档位；设置缺失/非法时回退 small（任务书默认档位）。
fn selected_size() -> String {
    crate::db::settings::get_setting(MODEL_SIZE_SETTING)
        .ok()
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| ALLOWED_SIZES.contains(&v.as_str()))
        .unwrap_or_else(|| DEFAULT_SIZE.to_string())
}

/// 状态计算（注入目录，便于在临时目录里单测）。
///
/// 优先识别 whisper.cpp 的 ggml 文件；不存在时再看 faster-whisper 缓存目录。
/// 两者都没有时，`modelPath` 指向 faster-whisper 的计划缓存目录（前端仅展示）。
pub(crate) fn status_for(dir: &Path, size: &str) -> WhisperStatus {
    let ggml = model_path(dir, size);
    if let Ok(meta) = std::fs::metadata(&ggml) {
        if meta.is_file() {
            return WhisperStatus {
                model_present: true,
                model_path: ggml.to_string_lossy().into_owned(),
                model_size: meta.len() as i64,
            };
        }
    }

    let cache = faster_whisper_dir(dir, size);
    let present = cache.is_dir();
    WhisperStatus {
        model_present: present,
        model_path: cache.to_string_lossy().into_owned(),
        model_size: if present {
            dir_total_size(&cache) as i64
        } else {
            0
        },
    }
}

#[tauri::command]
pub fn whisper_status() -> WhisperStatus {
    status_for(&model_dir(), &selected_size())
}

/// 可用运行器：whisper-cli 优先，其次 Python sidecar。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WhisperRunner {
    Cli(PathBuf),
    Python {
        script: PathBuf,
        python: PythonLauncher,
    },
}

/// Python 启动器：`python` 或 `py -3`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PythonLauncher {
    program: String,
    prefix_args: Vec<String>,
}

impl PythonLauncher {
    fn python() -> Self {
        Self {
            program: "python".to_string(),
            prefix_args: Vec::new(),
        }
    }

    fn py3() -> Self {
        Self {
            program: "py".to_string(),
            prefix_args: vec!["-3".to_string()],
        }
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(&self.program);
        cmd.args(&self.prefix_args);
        cmd
    }

    /// 探测解释器是否真的可执行（`--version` 成功）。
    fn probe(&self) -> bool {
        let mut cmd = self.command();
        cmd.arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        no_window(&mut cmd);
        cmd.status().is_ok_and(|status| status.success())
    }

    fn display(&self) -> String {
        if self.prefix_args.is_empty() {
            self.program.clone()
        } else {
            format!("{} {}", self.program, self.prefix_args.join(" "))
        }
    }
}

/// 纯选择逻辑（单测直接调用，不碰文件系统）：
/// 有 CLI 用 CLI；否则有 sidecar + Python 用 Python；都没有则报错。
pub(crate) fn select_runner(
    cli: Option<PathBuf>,
    sidecar: Option<PathBuf>,
    python: Option<PythonLauncher>,
) -> Result<WhisperRunner, String> {
    if let Some(cli) = cli {
        return Ok(WhisperRunner::Cli(cli));
    }

    let Some(script) = sidecar else {
        return Err(format!(
            "未找到 {} 或 {SIDECAR_SCRIPT}：请把 whisper.cpp 的 {} 放到 resources/whisper/ 或 %APPDATA%\\com.my-chat\\{MODEL_DIR}\\，或确认随应用安装的 Python 兜底脚本存在",
            cli_name(),
            cli_name()
        ));
    };

    let Some(python) = python else {
        return Err(
            "未找到可用的 Python 解释器（已尝试 `python` 与 `py -3`）：Python 兜底路线需要安装 Python 3 和 faster-whisper"
                .to_string(),
        );
    };

    Ok(WhisperRunner::Python { script, python })
}

/// 探测 Python：优先 `python`，其次 `py -3`。
fn probe_python() -> Option<PythonLauncher> {
    [PythonLauncher::python(), PythonLauncher::py3()]
        .into_iter()
        .find(PythonLauncher::probe)
}

/// 运行时解析 runner：CLI 优先；只有在没有 CLI 时才探测 Python。
fn resolve_runner(app: &AppHandle) -> Result<WhisperRunner, String> {
    let cli = find_cli(app);
    let sidecar = find_sidecar(app);
    let python = if cli.is_none() && sidecar.is_some() {
        probe_python()
    } else {
        None
    };
    select_runner(cli, sidecar, python)
}

/// 下载互斥守卫：无论成功、失败还是取消，`Drop` 都会把 DOWNLOADING 复位。
struct DownloadGuard;

impl DownloadGuard {
    fn acquire() -> Result<Self, String> {
        if DOWNLOADING.swap(true, Ordering::SeqCst) {
            return Err("已有模型下载在进行中".to_string());
        }
        DOWNLOAD_CANCEL.store(false, Ordering::SeqCst);
        Ok(Self)
    }
}

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        DOWNLOADING.store(false, Ordering::SeqCst);
    }
}

/// 下载模型，进度以 `whisper-download-progress { percent }` 事件推送。
///
/// 有 whisper-cli 时走原来的 HTTP 下载（ggml 模型）；否则 spawn Python
/// sidecar（faster-whisper 缓存），从 stderr 的 `PROGRESS n` 解析进度。
#[tauri::command]
pub async fn whisper_download_model(app: AppHandle, size: String) -> Result<(), String> {
    let size = validate_size(&size)?.to_string();
    let _guard = DownloadGuard::acquire()?;

    match resolve_runner(&app)? {
        WhisperRunner::Cli(_) => download_ggml(&app, &size).await?,
        WhisperRunner::Python { script, python } => {
            download_with_python(&app, &script, &python, &size).await?;
        }
    }

    // 下载即选中：否则用户下载了 tiny、但设置里仍是默认 small，status 会一直
    // 报「small 缺失」。失败不影响本次下载（下次 status 仍回退默认档位）。
    if let Err(e) = crate::db::settings::save_setting(MODEL_SIZE_SETTING, &size) {
        crate::commands::chat::log_chat_error(&format!(
            "WHISPER: 保存模型档位 {size} 失败（不影响本次下载）: {e}"
        ));
    }
    let _ = app.emit(
        WHISPER_PROGRESS_EVENT,
        serde_json::json!({ "percent": 100 }),
    );
    Ok(())
}

/// 原 whisper.cpp 路线：直接 HTTP 下载 ggml 模型（先写 .part 再 rename）。
async fn download_ggml(app: &AppHandle, size: &str) -> Result<(), String> {
    let url = model_url(size)?;

    let dir = model_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建模型目录失败: {e}"))?;
    let final_path = model_path(&dir, size);
    // 先写 .part 再 rename：下载中断不会留下一个看似完整的模型文件。
    let tmp_path = dir.join(format!(".ggml-{size}.bin.part"));
    let _ = std::fs::remove_file(&tmp_path);

    let client = crate::net::upload_client();
    let mut resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载 Whisper 模型失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "下载 Whisper 模型失败: HTTP {}（{url}）",
            resp.status().as_u16()
        ));
    }
    let total = resp.content_length().unwrap_or(0);

    {
        use tokio::io::AsyncWriteExt;
        let mut file = tokio::fs::File::create(&tmp_path)
            .await
            .map_err(|e| format!("创建临时模型文件失败: {e}"))?;
        let mut got: u64 = 0;
        let mut last_percent = u64::MAX;
        loop {
            let chunk = match resp.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(e) => {
                    drop(file);
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return Err(format!("读取模型数据失败: {e}"));
                }
            };
            if DOWNLOAD_CANCEL.load(Ordering::SeqCst) {
                drop(file);
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return Err("已取消模型下载".to_string());
            }
            if let Err(e) = file.write_all(&chunk).await {
                drop(file);
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return Err(format!("写入模型文件失败: {e}"));
            }
            got += chunk.len() as u64;
            // 只有百分比变化才发事件：避免每 8KB 一条事件把前端刷死。
            // total 未知（服务端没给 Content-Length）时按 0 处理，只发 100% 终态。
            let percent = got
                .saturating_mul(100)
                .checked_div(total)
                .unwrap_or(0)
                .min(100);
            if percent != last_percent {
                last_percent = percent;
                let _ = app.emit(
                    WHISPER_PROGRESS_EVENT,
                    serde_json::json!({ "percent": percent }),
                );
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("写入模型文件失败: {e}"))?;

        if got == 0 {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err("下载到的模型为空".to_string());
        }
        if total > 0 && got != total {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(format!("模型下载不完整（{got}/{total} 字节），请重试"));
        }
    }

    tokio::fs::rename(&tmp_path, &final_path)
        .await
        .map_err(|e| format!("模型落盘失败: {e}"))?;
    Ok(())
}

/// Python 兜底下载：spawn `whisper_sidecar.py --download`。
async fn download_with_python(
    app: &AppHandle,
    script: &Path,
    python: &PythonLauncher,
    size: &str,
) -> Result<(), String> {
    let root = model_dir();
    std::fs::create_dir_all(&root).map_err(|e| format!("创建模型目录失败: {e}"))?;
    let script = script.to_path_buf();
    let python = python.clone();
    let size = size.to_string();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        run_python_download(&app, &python, &script, &size, &root)
    })
    .await
    .map_err(|e| format!("下载线程错误: {e}"))?
}

/// 同步执行 Python 下载：并行读 stderr（解析 PROGRESS）并轮询子进程退出。
fn run_python_download(
    app: &AppHandle,
    python: &PythonLauncher,
    script: &Path,
    size: &str,
    root: &Path,
) -> Result<(), String> {
    let mut cmd = python.command();
    cmd.arg(script)
        .arg("--download")
        .arg(size)
        .arg("--root")
        .arg(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    apply_hf_endpoint(&mut cmd);
    no_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 Python 下载失败（{}）: {e}", python.display()))?;
    let pid = child.id();
    if let Ok(mut slot) = DOWNLOAD_PID.lock() {
        *slot = Some(pid);
    }

    let stderr_pipe = child.stderr.take();
    let app_for_reader = app.clone();
    let reader = std::thread::spawn(move || read_progress_lines(stderr_pipe, &app_for_reader));

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => {
                if DOWNLOAD_CANCEL.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err("已取消模型下载".to_string());
                }
                if started.elapsed() >= DOWNLOAD_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err("模型下载超时（60 分钟），已中止".to_string());
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => {
                let _ = child.kill();
                break Err(format!("等待 Python 下载失败: {e}"));
            }
        }
    };

    if let Ok(mut slot) = DOWNLOAD_PID.lock() {
        *slot = None;
    }
    let stderr_text = reader.join().unwrap_or_default();

    let status = status?;
    if DOWNLOAD_CANCEL.load(Ordering::SeqCst) {
        return Err("已取消模型下载".to_string());
    }
    if !status.success() {
        return Err(format!(
            "faster-whisper 下载失败（退出码 {:?}）：{}",
            status.code(),
            tail_of(&stderr_text)
        ));
    }
    Ok(())
}

/// 读 stderr 行：`PROGRESS n` 转成事件，其余原样收集用于错误回显。
fn read_progress_lines<R: Read>(pipe: Option<R>, app: &AppHandle) -> String {
    let mut collected = String::new();
    let mut last_percent: Option<u64> = None;
    if let Some(pipe) = pipe {
        for line in std::io::BufReader::new(pipe).lines().map_while(Result::ok) {
            collected.push_str(&line);
            collected.push('\n');
            if let Some(rest) = line.trim().strip_prefix("PROGRESS ") {
                if let Ok(raw) = rest.trim().parse::<u64>() {
                    let percent = raw.min(100);
                    if last_percent != Some(percent) {
                        last_percent = Some(percent);
                        let _ = app.emit(
                            WHISPER_PROGRESS_EVENT,
                            serde_json::json!({ "percent": percent }),
                        );
                    }
                }
            }
        }
    }
    collected
}

#[tauri::command]
#[allow(clippy::unnecessary_wraps)] // Tauri 命令签名统一 Result，前端 wrapper 也按 Promise<void> 写
pub fn whisper_cancel() -> Result<(), String> {
    DOWNLOAD_CANCEL.store(true, Ordering::SeqCst);
    TRANSCRIBE_CANCEL.store(true, Ordering::SeqCst);

    let download_pid = DOWNLOAD_PID
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    if let Some(pid) = download_pid {
        kill_child_tree(pid);
    }

    let transcribe_pid = TRANSCRIBE_PID
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    if let Some(pid) = transcribe_pid {
        kill_child_tree(pid);
    }
    Ok(())
}

/// 结束当前子进程树（whisper-cli 或 Python）。Windows 上 `/T` 连子孙进程一起杀。
fn kill_child_tree(pid: u32) {
    #[cfg(windows)]
    crate::commands::llama::kill_process_tree_blocking(pid);
    #[cfg(not(windows))]
    let _ = pid;
}

/// 音频路径校验：存在、非空、体积有上限、后缀在白名单内。
pub(crate) fn validate_audio_path(path: &Path) -> Result<(), String> {
    let raw = path.to_string_lossy();
    if raw.trim().is_empty() {
        return Err("音频路径为空".to_string());
    }
    if raw.contains('\0') {
        return Err("音频路径含非法字符".to_string());
    }
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("音频文件不可访问: {} ({e})", path.display()))?;
    if !meta.is_file() {
        return Err(format!("不是普通音频文件: {}", path.display()));
    }
    if meta.len() == 0 {
        return Err("音频文件为空".to_string());
    }
    if meta.len() > MAX_AUDIO_BYTES {
        return Err(format!(
            "音频过大（{} MB，上限 {} MB）",
            meta.len() / 1_048_576,
            MAX_AUDIO_BYTES / 1_048_576
        ));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !ALLOWED_AUDIO_EXTS.contains(&ext.as_str()) {
        return Err(format!(
            "不支持的音频格式「.{ext}」：请使用 {}",
            ALLOWED_AUDIO_EXTS.join(" / ")
        ));
    }
    Ok(())
}

fn cli_name() -> &'static str {
    if cfg!(windows) {
        "whisper-cli.exe"
    } else {
        "whisper-cli"
    }
}

/// 运行时文件候选路径（按优先级）：
/// 资源目录 → `<app_data>/components/whisper`（可选组件安装目录）→
/// 开发目录 → 用户模型目录。
fn runner_candidates(
    resource_dir: Option<&Path>,
    app_data: &Path,
    dev_dir: &Path,
    file_name: &str,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(resource_dir) = resource_dir {
        candidates.push(
            resource_dir
                .join("resources")
                .join("whisper")
                .join(file_name),
        );
    }
    candidates.push(app_data.join("components").join("whisper").join(file_name));
    candidates.push(dev_dir.join("resources").join("whisper").join(file_name));
    candidates.push(app_data.join(MODEL_DIR).join(file_name));
    candidates
}

/// 找 whisper-cli：资源目录 → components → 开发目录 → 用户模型目录 → PATH。
fn find_cli(app: &AppHandle) -> Option<PathBuf> {
    let resource_dir = app.path().resource_dir().ok();
    let app_data = crate::app_data_dir();
    let candidates = runner_candidates(
        resource_dir.as_deref(),
        &app_data,
        Path::new(env!("CARGO_MANIFEST_DIR")),
        cli_name(),
    );
    if let Some(found) = candidates.into_iter().find(|candidate| candidate.is_file()) {
        return Some(found);
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(cli_name());
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// 找 Python sidecar 脚本：资源目录 → components → 开发目录 → 用户模型目录。
fn find_sidecar(app: &AppHandle) -> Option<PathBuf> {
    let resource_dir = app.path().resource_dir().ok();
    let app_data = crate::app_data_dir();
    runner_candidates(
        resource_dir.as_deref(),
        &app_data,
        Path::new(env!("CARGO_MANIFEST_DIR")),
        SIDECAR_SCRIPT,
    )
    .into_iter()
    .find(|candidate| candidate.is_file())
}

/// 只在调用方尚未设置 `HF_ENDPOINT` 时注入镜像地址。
fn apply_hf_endpoint(cmd: &mut Command) {
    let configured = std::env::var("HF_ENDPOINT").is_ok_and(|value| !value.trim().is_empty());
    if !configured {
        cmd.env("HF_ENDPOINT", HF_ENDPOINT_DEFAULT);
    }
}

/// Windows 上隐藏控制台窗口（Python / whisper-cli 都会闪一下黑框）。
#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(crate::commands::llama::CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn no_window(_cmd: &mut Command) {}

/// 转写音频，返回纯文本。
///
/// 阻塞调用放 `spawn_blocking`：whisper-cli / faster-whisper 都是 CPU 密集进程，
/// 直接占 async worker 会让整个 IPC 队列卡住。
#[tauri::command]
pub async fn whisper_transcribe(app: AppHandle, audio_path: String) -> Result<String, String> {
    let audio = PathBuf::from(&audio_path);
    validate_audio_path(&audio)?;

    let size = selected_size();
    TRANSCRIBE_CANCEL.store(false, Ordering::SeqCst);

    let raw = match resolve_runner(&app)? {
        WhisperRunner::Cli(cli) => {
            let model = model_path(&model_dir(), &size);
            if !model.is_file() {
                return Err(format!(
                    "Whisper 模型缺失（{}）：请先下载 {size} 档模型",
                    model.display()
                ));
            }
            let model_arg = model.to_string_lossy().into_owned();
            let audio_arg = audio.to_string_lossy().into_owned();
            tauri::async_runtime::spawn_blocking(move || run_cli(&cli, &model_arg, &audio_arg))
                .await
                .map_err(|e| format!("转写线程错误: {e}"))??
        }
        WhisperRunner::Python { script, python } => {
            let root = model_dir();
            let cache = faster_whisper_dir(&root, &size);
            if !cache.is_dir() {
                return Err(format!(
                    "Whisper 模型缺失（{}）：请先下载 {size} 档模型",
                    cache.display()
                ));
            }
            let audio_arg = audio.to_string_lossy().into_owned();
            let size_arg = size.clone();
            tauri::async_runtime::spawn_blocking(move || {
                run_python_transcribe(&python, &script, &audio_arg, &size_arg, &root)
            })
            .await
            .map_err(|e| format!("转写线程错误: {e}"))??
        }
    };

    let text = raw.trim().to_string();
    if text.is_empty() {
        return Err("转写结果为空（音频可能没有可识别的人声）".to_string());
    }
    Ok(text)
}

/// 执行 whisper-cli：并发读 stdout/stderr 防止管道写满死锁。
fn run_cli(cli: &Path, model: &str, audio: &str) -> Result<String, String> {
    let mut cmd = Command::new(cli);
    // -m：模型；-f：音频；-nt：不带时间戳；-np：不打印系统信息。
    cmd.arg("-m")
        .arg(model)
        .arg("-f")
        .arg(audio)
        .arg("-nt")
        .arg("-np");
    run_captured(cmd, "whisper-cli", &cli.display().to_string())
}

/// 执行 Python sidecar 转写：stdout 即纯文本，stderr 用于错误回显。
fn run_python_transcribe(
    python: &PythonLauncher,
    script: &Path,
    audio: &str,
    size: &str,
    root: &Path,
) -> Result<String, String> {
    let mut cmd = python.command();
    cmd.arg(script)
        .arg("--transcribe")
        .arg(audio)
        .arg("--size")
        .arg(size)
        .arg("--root")
        .arg(root);
    let target = format!("{} {}", python.display(), script.display());
    run_captured(cmd, "faster-whisper", &target)
}

/// 通用子进程执行：并发读 stdout/stderr，轮询等待并用墙钟上限兜底。
fn run_captured(mut cmd: Command, label: &str, target: &str) -> Result<String, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // 所有子进程统一注入镜像地址；whisper-cli 不读它，未来换实现也不会漏。
    apply_hf_endpoint(&mut cmd);
    no_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 {label} 失败（{target}）: {e}"))?;
    let pid = child.id();
    if let Ok(mut slot) = TRANSCRIBE_PID.lock() {
        *slot = Some(pid);
    }
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    // 读管道必须与等待并行：长音频的转写文本可能超过管道缓冲区，
    // 先 wait 再读会造成子进程写阻塞、双方互等。
    let out_reader = std::thread::spawn(move || read_pipe(stdout_pipe));
    let err_reader = std::thread::spawn(move || read_pipe(stderr_pipe));

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => {
                if started.elapsed() >= TRANSCRIBE_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err("转写超时（10 分钟），已中止".to_string());
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => {
                let _ = child.kill();
                break Err(format!("等待 {label} 失败: {e}"));
            }
        }
    };

    if let Ok(mut slot) = TRANSCRIBE_PID.lock() {
        *slot = None;
    }
    let stdout_text = out_reader.join().unwrap_or_default();
    let stderr_text = err_reader.join().unwrap_or_default();

    let status = status?;
    if TRANSCRIBE_CANCEL.load(Ordering::SeqCst) {
        return Err("已取消转写".to_string());
    }
    if !status.success() {
        return Err(format!(
            "{label} 退出码 {:?}: {}",
            status.code(),
            tail_of(&stderr_text)
        ));
    }
    Ok(stdout_text)
}

/// 读管道：按字节读再 lossy 解码，避免非 UTF-8 输出把整段文本吞掉。
fn read_pipe<R: Read>(pipe: Option<R>) -> String {
    let mut bytes = Vec::new();
    if let Some(mut pipe) = pipe {
        let _ = pipe.read_to_end(&mut bytes);
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// 失败信息只带 stderr 尾部，避免把整段刷屏日志塞进 toast。
fn tail_of(stderr: &str) -> String {
    let trimmed = stderr.trim();
    if trimmed.is_empty() {
        return "(无 stderr 输出)".to_string();
    }
    let tail: String = trimmed
        .chars()
        .rev()
        .take(800)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    tail
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("mychat-whisper-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("创建临时目录");
        dir
    }

    /// 候选顺序：资源目录 → components/whisper → 开发目录 → 用户模型目录。
    #[test]
    fn runner_candidates_prefer_resource_then_components_then_dev() {
        let root = temp_dir("candidates");
        let res = root.join("res");
        let data = root.join("data");
        let dev = root.join("dev");
        let got = runner_candidates(Some(&res), &data, &dev, "whisper-cli.exe");
        assert_eq!(got.len(), 4);
        assert_eq!(
            got[0],
            res.join("resources")
                .join("whisper")
                .join("whisper-cli.exe")
        );
        assert_eq!(
            got[1],
            data.join("components")
                .join("whisper")
                .join("whisper-cli.exe"),
            "components/whisper 应位于资源目录与开发目录之间"
        );
        assert_eq!(
            got[2],
            dev.join("resources")
                .join("whisper")
                .join("whisper-cli.exe")
        );
        assert_eq!(
            got[3],
            data.join(MODEL_DIR).join("whisper-cli.exe"),
            "原用户模型目录候选保留"
        );

        let no_res = runner_candidates(None, &data, &dev, SIDECAR_SCRIPT);
        assert_eq!(no_res.len(), 3);
        assert_eq!(
            no_res[0],
            data.join("components").join("whisper").join(SIDECAR_SCRIPT)
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn status_reports_missing_model_with_zero_size() {
        let dir = temp_dir("missing");
        let status = status_for(&dir, "small");
        assert!(!status.model_present, "没有模型文件时必须报 false");
        assert_eq!(status.model_size, 0);
        assert!(
            status
                .model_path
                .ends_with("models--Systran--faster-whisper-small"),
            "未命中 ggml 时应指向 faster-whisper 缓存目录: {}",
            status.model_path
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_reports_present_ggml_model_and_its_size() {
        let dir = temp_dir("present");
        std::fs::write(dir.join("ggml-tiny.bin"), vec![1u8; 1234]).expect("写模型");
        let status = status_for(&dir, "tiny");
        assert!(status.model_present);
        assert_eq!(status.model_size, 1234);
        assert_eq!(
            status.model_path,
            dir.join("ggml-tiny.bin").to_string_lossy()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 前端 wrapper 依赖 camelCase 字段名，序列化结果必须钉住。
    #[test]
    fn status_serializes_to_camel_case_contract() {
        let dir = temp_dir("serde");
        let value = serde_json::to_value(status_for(&dir, "base")).expect("序列化");
        assert_eq!(value["modelPresent"], false);
        assert_eq!(value["modelSize"], 0);
        assert!(value["modelPath"]
            .as_str()
            .is_some_and(|p| p.ends_with("models--Systran--faster-whisper-base")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_sums_faster_whisper_cache_directory() {
        let dir = temp_dir("fw");
        let cache = dir.join("models--Systran--faster-whisper-base");
        std::fs::create_dir_all(cache.join("blobs")).expect("建 blobs");
        std::fs::create_dir_all(cache.join("snapshots")).expect("建 snapshots");
        std::fs::write(cache.join("blobs").join("model.bin"), vec![0u8; 100]).expect("写 blob");
        std::fs::write(cache.join("config.json"), vec![0u8; 23]).expect("写 config");

        let status = status_for(&dir, "base");
        assert!(status.model_present);
        assert_eq!(status.model_size, 123, "应统计目录内所有文件");
        assert_eq!(PathBuf::from(&status.model_path), cache);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_prefers_ggml_over_faster_whisper() {
        let dir = temp_dir("both");
        let cache = dir.join("models--Systran--faster-whisper-tiny");
        std::fs::create_dir_all(&cache).expect("建缓存目录");
        std::fs::write(cache.join("model.bin"), vec![0u8; 10]).expect("写缓存");
        std::fs::write(dir.join("ggml-tiny.bin"), vec![0u8; 7]).expect("写 ggml");

        let status = status_for(&dir, "tiny");
        assert!(status.model_present);
        assert_eq!(status.model_size, 7, "ggml 路线优先");
        assert!(status.model_path.ends_with("ggml-tiny.bin"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn model_urls_are_whisper_cpp_ggml_files() {
        for size in ["tiny", "base", "small"] {
            let url = model_url(size).expect("合法档位");
            assert!(url.starts_with("https://"), "必须走 https: {url}");
            assert!(
                url.ends_with(&format!("ggml-{size}.bin")),
                "URL 形状: {url}"
            );
        }
        assert!(model_url("large").is_err(), "契约只允许 tiny/base/small");
        assert!(model_url("../../evil").is_err(), "路径穿越写法必须拒绝");
        assert!(model_url("").is_err());
    }

    #[test]
    fn runner_prefers_whisper_cli_when_available() {
        let runner = select_runner(
            Some(PathBuf::from("whisper-cli.exe")),
            Some(PathBuf::from("whisper_sidecar.py")),
            Some(PythonLauncher::python()),
        )
        .expect("有 CLI 时必须选 CLI");
        assert_eq!(runner, WhisperRunner::Cli(PathBuf::from("whisper-cli.exe")));
    }

    #[test]
    fn runner_uses_python_when_only_sidecar_exists() {
        let python = PythonLauncher::py3();
        let runner = select_runner(
            None,
            Some(PathBuf::from("whisper_sidecar.py")),
            Some(python.clone()),
        )
        .expect("只有 sidecar 时应选 Python");
        assert_eq!(
            runner,
            WhisperRunner::Python {
                script: PathBuf::from("whisper_sidecar.py"),
                python,
            }
        );
    }

    #[test]
    fn runner_errors_when_no_cli_and_no_sidecar() {
        let err = select_runner(None, None, None).expect_err("都没有必须报错");
        assert!(err.contains("whisper-cli"), "{err}");
        assert!(err.contains("whisper_sidecar.py"), "{err}");
    }

    #[test]
    fn runner_errors_when_sidecar_exists_but_python_missing() {
        let err = select_runner(None, Some(PathBuf::from("whisper_sidecar.py")), None)
            .expect_err("缺少 Python 必须报错");
        assert!(err.contains("Python"), "{err}");
    }

    #[test]
    fn python_launcher_py3_carries_prefix_argument() {
        let cmd = PythonLauncher::py3().command();
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            [std::ffi::OsStr::new("-3")]
        );
    }

    #[test]
    fn audio_validation_accepts_supported_extensions() {
        let dir = temp_dir("audio-ok");
        for ext in ALLOWED_AUDIO_EXTS {
            let p = dir.join(format!("clip.{ext}"));
            std::fs::write(&p, b"RIFF").expect("写音频");
            assert!(validate_audio_path(&p).is_ok(), ".{ext} 应放行");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn audio_validation_rejects_bad_input() {
        let dir = temp_dir("audio-bad");
        assert!(
            validate_audio_path(&dir.join("missing.wav")).is_err(),
            "不存在必须拒绝"
        );

        let empty = dir.join("empty.wav");
        std::fs::write(&empty, b"").expect("写空文件");
        assert!(validate_audio_path(&empty).is_err(), "空文件必须拒绝");

        let exe = dir.join("clip.exe");
        std::fs::write(&exe, b"MZ").expect("写 exe");
        let err = validate_audio_path(&exe).expect_err("非法后缀必须拒绝");
        assert!(err.contains("音频格式"), "{err}");

        assert!(validate_audio_path(&dir).is_err(), "目录必须拒绝");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancel_flips_the_download_flag() {
        DOWNLOAD_CANCEL.store(false, Ordering::SeqCst);
        whisper_cancel().expect("取消命令不应失败");
        assert!(
            DOWNLOAD_CANCEL.load(Ordering::SeqCst),
            "取消后下载循环应看到取消标志"
        );
        DOWNLOAD_CANCEL.store(false, Ordering::SeqCst);
    }

    #[test]
    fn cli_name_is_platform_specific() {
        if cfg!(windows) {
            assert_eq!(cli_name(), "whisper-cli.exe");
        } else {
            assert_eq!(cli_name(), "whisper-cli");
        }
    }

    // ── Python sidecar 冒烟测试（没有解释器/脚本时静默跳过） ──────────

    fn sidecar_script() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("whisper")
            .join(SIDECAR_SCRIPT)
    }

    /// 运行 sidecar，返回 (退出码, stdout, stderr)。
    fn run_sidecar(
        python: &PythonLauncher,
        script: &Path,
        args: &[&std::ffi::OsStr],
    ) -> std::process::Output {
        let mut cmd = python.command();
        cmd.arg(script).args(args);
        no_window(&mut cmd);
        cmd.output().expect("运行 Python sidecar")
    }

    #[test]
    fn python_sidecar_status_reports_missing_model() {
        let script = sidecar_script();
        assert!(script.is_file(), "sidecar 脚本应存在: {}", script.display());
        let Some(python) = probe_python() else {
            eprintln!("skip: 本机没有可用 Python");
            return;
        };
        let dir = temp_dir("py-status");

        let output = run_sidecar(
            &python,
            &script,
            &[
                std::ffi::OsStr::new("--status"),
                std::ffi::OsStr::new("--size"),
                std::ffi::OsStr::new("tiny"),
                std::ffi::OsStr::new("--root"),
                dir.as_os_str(),
            ],
        );
        let _ = std::fs::remove_dir_all(&dir);

        assert!(
            output.status.success(),
            "stderr={}",
            String::from_utf8_lossy(&output.stderr)
        );
        let value: serde_json::Value =
            serde_json::from_slice(&output.stdout).expect("--status 应输出 JSON");
        assert_eq!(value["present"], false, "空目录必须报 present=false");
        assert_eq!(value["size"], 0);
    }

    #[test]
    fn python_sidecar_rejects_missing_arguments() {
        let script = sidecar_script();
        assert!(script.is_file(), "sidecar 脚本应存在: {}", script.display());
        let Some(python) = probe_python() else {
            eprintln!("skip: 本机没有可用 Python");
            return;
        };

        let output = run_sidecar(&python, &script, &[]);
        assert!(
            !output.status.success(),
            "缺少参数时必须以非 0 退出（实际 {:?}）",
            output.status.code()
        );
    }
}
