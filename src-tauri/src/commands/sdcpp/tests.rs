// src/commands/sdcpp/tests.rs — sd.cpp 运行时单测
//
// 进程相关用例全部用 `cmd` 假进程 / 回环假 HTTP 服务，不启动真实 sd-server。

use super::*;
use std::io::{self, Read as _, Write as _};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

fn temp_dir(tag: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let p = std::env::temp_dir().join(format!(
        "my-chat-sdcpp-test-{tag}-{}-{stamp}",
        std::process::id()
    ));
    std::fs::create_dir_all(&p).expect("创建临时目录");
    p
}

fn write_file(dir: &Path, name: &str, content: &[u8]) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, content).expect("写临时文件");
    path
}

fn config_for(server: &Path, model: &Path) -> SdConfig {
    SdConfig {
        model_path: model.to_string_lossy().into_owned(),
        server_path: Some(server.to_string_lossy().into_owned()),
        port: None,
        extra_args: None,
    }
}

// ── 配置校验 ──────────────────────────────────────────

/// 路径不存在 → 可读错误（点名 sd-server）。
#[test]
fn rejects_missing_server_path() {
    let dir = temp_dir("missing-server");
    let model = write_file(&dir, "m.safetensors", b"x");
    let cfg = config_for(&dir.join("no-such-sd-server.exe"), &model);

    let err = validate_config(&cfg).expect_err("不存在的可执行文件必须被拒绝");
    assert!(err.contains("sd-server"), "错误应点名可执行文件: {err}");
    assert!(err.contains("不存在"), "错误应说明原因: {err}");

    let _ = std::fs::remove_dir_all(&dir);
}

/// 目录冒充可执行文件 → 明确说「不是普通文件」。
#[test]
fn rejects_directory_as_server_path() {
    let dir = temp_dir("dir-server");
    let model = write_file(&dir, "m.safetensors", b"x");
    let cfg = config_for(&dir, &model);

    let err = validate_config(&cfg).expect_err("目录不能被当成可执行文件");
    assert!(err.contains("不是普通文件"), "错误应说明类型: {err}");

    let _ = std::fs::remove_dir_all(&dir);
}

/// 非允许后缀 → 拒绝，并列出支持的后缀。
#[test]
fn rejects_non_sd_model_suffix() {
    let dir = temp_dir("bad-model");
    let server = write_file(&dir, "sd-server.exe", b"fake");
    let model = write_file(&dir, "model.bin", b"x");
    let cfg = config_for(&server, &model);

    let err = validate_config(&cfg).expect_err("非模型后缀必须被拒绝");
    assert!(err.contains(".safetensors"), "错误应列出支持的后缀: {err}");
    assert!(err.contains(".ckpt") && err.contains(".gguf"), "{err}");

    let _ = std::fs::remove_dir_all(&dir);
}

/// 后缀大小写不敏感：MODEL.SAFETENSORS / MODEL.CKPT / MODEL.GGUF 都应放行。
#[test]
fn accepts_allowed_suffixes_case_insensitively() {
    let dir = temp_dir("upper-model");
    let server = write_file(&dir, "sd-server.exe", b"fake");
    for name in ["MODEL.SAFETENSORS", "MODEL.CKPT", "MODEL.GGUF"] {
        let model = write_file(&dir, name, b"x");
        let cfg = config_for(&server, &model);
        assert!(validate_config(&cfg).is_ok(), "{name} 应被放行");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// 目录冒充模型文件 → 「不是普通文件」。
#[test]
fn rejects_directory_as_model() {
    let dir = temp_dir("dir-model");
    let server = write_file(&dir, "sd-server.exe", b"fake");
    let model_dir = dir.join("fake.safetensors");
    std::fs::create_dir_all(&model_dir).expect("造同名目录");
    let cfg = config_for(&server, &model_dir);

    let err = validate_config(&cfg).expect_err("目录不能被当成模型文件");
    assert!(err.contains("不是普通文件"), "{err}");

    let _ = std::fs::remove_dir_all(&dir);
}

/// 端口 0 是「自动分配」的占位，不应由前端显式传入。
#[test]
fn rejects_explicit_zero_port() {
    let dir = temp_dir("zero-port");
    let server = write_file(&dir, "sd-server.exe", b"fake");
    let model = write_file(&dir, "m.safetensors", b"x");
    let mut cfg = config_for(&server, &model);
    cfg.port = Some(0);

    let err = validate_config(&cfg).expect_err("端口 0 应被拒绝");
    assert!(err.contains("端口"), "{err}");

    let _ = std::fs::remove_dir_all(&dir);
}

// ── 路径解析与端口 ────────────────────────────────────

#[test]
fn explicit_server_path_wins() {
    let got = resolve_server_path(
        Some("D:/custom/sd-server.exe"),
        Some("D:/bundled/sd-server.exe"),
    );
    assert_eq!(got, Ok("D:/custom/sd-server.exe".to_string()));
}

#[test]
fn bundled_server_used_when_explicit_missing() {
    let got = resolve_server_path(None, Some("D:/bundled/sd-server.exe"));
    assert_eq!(got, Ok("D:/bundled/sd-server.exe".to_string()));
}

/// 两者都没有时必须给出可操作的中文错误，而不是空路径。
#[test]
fn missing_both_server_paths_is_readable_error() {
    let err = resolve_server_path(None, None).expect_err("没有可用路径必须报错");
    assert!(err.contains("内置"), "错误应提示内置运行时缺失: {err}");
    assert!(err.contains("serverPath"), "错误应给出补救方式: {err}");
}

/// 自动分配的端口必须真的能再次绑定。
#[test]
fn allocated_port_is_bindable() {
    let port = crate::commands::llama::allocate_port().expect("应能分配端口");
    assert_ne!(port, 0, "不能把 0 当端口返回");
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("分配到的端口应可绑定");
    drop(listener);
}

/// 复用 llama 的 taskkill 参数：/T 清进程树、/F 强制终止。
#[cfg(windows)]
#[test]
fn taskkill_args_clear_process_tree() {
    let args = taskkill_args(4321);
    assert_eq!(
        args,
        [
            String::from("/PID"),
            String::from("4321"),
            String::from("/T"),
            String::from("/F"),
        ]
    );
}

// ── 以下用例会真的起子进程：仅 Windows ────────────────

#[cfg(windows)]
fn pid_is_alive(pid: u32) -> bool {
    let filter = format!("PID eq {pid}");
    std::process::Command::new("tasklist")
        .args(["/FI", filter.as_str(), "/NH", "/FO", "CSV"])
        .output()
        .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\"")))
}

#[cfg(windows)]
async fn wait_until_dead(pid: u32) -> bool {
    for _ in 0..60 {
        if !pid_is_alive(pid) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

#[cfg(windows)]
fn test_health_options() -> HealthOptions {
    HealthOptions {
        deadline: Duration::from_secs(10),
        interval: Duration::from_millis(50),
        request_timeout: Duration::from_secs(2),
    }
}

/// 假健康检查服务：按给定序列返回状态码（序列耗尽后沿用最后一个）。
#[cfg(windows)]
struct FakeServer {
    port: u16,
    stop: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

#[cfg(windows)]
impl FakeServer {
    fn start(statuses: &[u16]) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("绑定假健康检查端口");
        listener.set_nonblocking(true).expect("设为非阻塞");
        let port = listener.local_addr().expect("取本地地址").port();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let statuses: Vec<u16> = statuses.to_vec();
        let handle = std::thread::spawn(move || {
            let mut served = 0usize;
            while !stop_thread.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut buf = [0u8; 512];
                        let _ = stream.read(&mut buf);
                        let fallback = statuses.last().copied().unwrap_or(200);
                        let code = statuses.get(served).copied().unwrap_or(fallback);
                        served += 1;
                        let body = b"{}";
                        let head = format!(
                            "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = stream.write_all(head.as_bytes());
                        let _ = stream.write_all(body);
                        let _ = stream.flush();
                    }
                    Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            port,
            stop,
            handle: Some(handle),
        }
    }
}

#[cfg(windows)]
impl Drop for FakeServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

/// 临时脚本扮演 sd-server：忽略参数，长命 ping 撑住进程。
#[cfg(windows)]
fn fake_server_script(dir: &Path) -> PathBuf {
    write_file(
        dir,
        "fake-sd-server.cmd",
        b"@echo off\r\nping -n 120 127.0.0.1 >nul\r\n",
    )
}

/// 健康检查超时：deadline 到期必须返回可读错误，且清理后进程树不残留。
#[cfg(windows)]
#[tokio::test]
async fn health_timeout_kills_process_and_leaves_no_residue() {
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", "ping -n 60 127.0.0.1"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let child = cmd.spawn().expect("启动假 server");
    let pid = child.id().expect("取 PID");
    let port = crate::commands::llama::allocate_port().expect("分配端口");
    let mut managed = ManagedSd { child, pid, port };

    let opts = HealthOptions {
        deadline: Duration::from_millis(800),
        interval: Duration::from_millis(100),
        request_timeout: Duration::from_millis(300),
    };
    let err = tokio::time::timeout(
        Duration::from_secs(10),
        wait_until_healthy(&mut managed.child, port, opts),
    )
    .await
    .expect("健康检查不得挂起")
    .expect_err("没有服务监听，必须超时");
    assert!(err.contains("超时"), "错误应为健康检查超时: {err}");

    tokio::time::timeout(Duration::from_secs(10), stop_managed(managed))
        .await
        .expect("清理不得挂起");
    assert!(
        wait_until_dead(pid).await,
        "超时后假 server 进程（树）必须被清理，不能残留"
    );
}

/// 503（加载中）应继续轮询，直到 200。
#[cfg(windows)]
#[tokio::test]
async fn health_polls_through_503_until_ready() {
    let server = FakeServer::start(&[503, 503, 200]);
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", "ping -n 60 127.0.0.1"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let child = cmd.spawn().expect("启动假 server");
    let pid = child.id().expect("取 PID");
    let mut managed = ManagedSd {
        child,
        pid,
        port: server.port,
    };

    tokio::time::timeout(
        Duration::from_secs(10),
        wait_until_healthy(&mut managed.child, server.port, test_health_options()),
    )
    .await
    .expect("健康检查不得挂起")
    .expect("503 之后出现 200 应判定为就绪");

    tokio::time::timeout(Duration::from_secs(10), stop_managed(managed))
        .await
        .expect("清理不得挂起");
    assert!(wait_until_dead(pid).await, "假 server 必须被清理");
}

/// 重复 start：旧进程必须先被停掉，新进程接管状态。
#[cfg(windows)]
#[tokio::test]
async fn second_start_stops_previous_process() {
    let dir = temp_dir("dup-start");
    let model = write_file(&dir, "m.safetensors", b"x");
    let script = fake_server_script(&dir);
    let state = SdState::default();

    let first_server = FakeServer::start(&[200]);
    let mut cfg1 = config_for(&script, &model);
    cfg1.port = Some(first_server.port);
    let first = state
        .start_with_health(cfg1, test_health_options())
        .await
        .expect("第一次启动应成功");
    assert!(first.running, "第一次启动后应处于运行状态");
    let pid1 = first.pid.expect("第一次启动的 PID");

    let second_server = FakeServer::start(&[200]);
    let mut cfg2 = config_for(&script, &model);
    cfg2.port = Some(second_server.port);
    let second = state
        .start_with_health(cfg2, test_health_options())
        .await
        .expect("第二次启动应成功");
    let pid2 = second.pid.expect("第二次启动的 PID");
    assert_ne!(pid1, pid2, "第二次启动必须换一个新进程");
    assert!(
        wait_until_dead(pid1).await,
        "重复 start 必须先停掉旧进程 {pid1}"
    );
    assert!(pid_is_alive(pid2), "新进程 {pid2} 应仍在运行");

    let status = state.status();
    assert!(status.running, "状态应反映新进程在运行");
    assert_eq!(status.pid, Some(pid2));

    state.stop().await.expect("停止应成功");
    assert!(wait_until_dead(pid2).await, "stop 后进程必须退出");
    assert!(!state.status().running, "stop 后状态必须为未运行");

    let _ = std::fs::remove_dir_all(&dir);
}

/// 进程自行退出后，status 必须给出 running=false 与可读原因。
#[cfg(windows)]
#[tokio::test]
async fn status_reports_exited_process() {
    let state = SdState::default();
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", "exit 7"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let child = cmd.spawn().expect("启动短命进程");
    let pid = child.id().expect("取 PID");
    *lock(&state.process) = Some(ManagedSd {
        child,
        pid,
        port: 6553,
    });

    // 等一小会儿让进程真正退出。
    for _ in 0..40 {
        if !pid_is_alive(pid) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let status = state.status();
    assert!(!status.running, "进程已退出时必须报告 running=false");
    assert!(status.pid.is_none());
    assert!(status.port.is_none());
    let err = status.error.expect("应附带退出原因");
    assert!(err.contains("已退出"), "错误应说明进程已退出: {err}");
}
