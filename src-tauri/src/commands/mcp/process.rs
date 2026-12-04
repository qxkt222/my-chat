//! MCP 子进程生命周期：RAII 守卫、stderr 环形缓冲与进程树清理。

use super::constants::{STDERR_TAIL_MAX_BYTES, STDERR_TAIL_MAX_LINES};
use std::collections::VecDeque;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};

pub(super) type StdoutLines = tokio::io::Lines<BufReader<ChildStdout>>;

/// MCP 子进程的 RAII 守卫。
///
/// 为什么需要它：`rpc_call` 有握手/调用两段读循环、十余条错误与超时返回路径，
/// 逐条手写 kill 必然漏掉一条（T-007 的实测缺陷）。此外 `tokio::spawn` 出来的
/// stderr drain 任务在 `JoinHandle` 被丢弃后是 **detach 而不是停止**，进程一旦
/// 泄漏，读任务就跟着长期占着 stderr 管道。
///
/// 守卫保证：
///   - 正常路径：`cleanup()` 在返回结果前统一杀进程树 + wait + abort drain；
///   - 提前 return / `?`：同样在 `rpc_call_with_timeouts` 尾部走 `cleanup()`；
///   - 未来被取消 / panic / 其他 drop：`Drop` abort drain，子进程由 spawn 时
///     设置的 `kill_on_drop(true)` 兜底终止。
pub(super) struct ChildGuard {
    child: Option<Child>,
    stderr_task: Option<tokio::task::JoinHandle<String>>,
    pid: Option<u32>,
}

impl ChildGuard {
    pub(super) fn new(child: Child) -> Self {
        let pid = child.id();
        Self {
            child: Some(child),
            stderr_task: None,
            pid,
        }
    }

    pub(super) fn take_pipes(&mut self) -> Result<(ChildStdin, ChildStdout, ChildStderr), String> {
        let child = self.child.as_mut().ok_or("MCP 子进程句柄缺失")?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        Ok((stdin, stdout, stderr))
    }

    /// 异步排空 stderr，防止子进程写满管道后阻塞；只保留最后若干行，
    /// 避免恶意服务器用海量 stderr 撑爆内存（T-053）。
    pub(super) fn attach_stderr_drain(&mut self, stderr: ChildStderr) {
        self.stderr_task = Some(tokio::spawn(async move {
            let mut lines: VecDeque<String> = VecDeque::new();
            let mut bytes = 0usize;
            let mut reader = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = reader.next_line().await {
                bytes += l.len() + 1;
                lines.push_back(l);
                while lines.len() > STDERR_TAIL_MAX_LINES
                    || (bytes > STDERR_TAIL_MAX_BYTES && lines.len() > 1)
                {
                    if let Some(front) = lines.pop_front() {
                        bytes = bytes.saturating_sub(front.len() + 1);
                    }
                }
            }
            lines.into_iter().collect::<Vec<_>>().join("\n")
        }));
    }

    /// 统一清理：杀整棵进程树 → wait 回收 → 等待 stderr drain 收尾并取回尾部。
    ///
    /// 返回 `(退出状态, 进入 cleanup 时 drain 是否仍在运行, stderr 尾部)`。
    /// 第二个值留给测试断言「确有 reader 需要收尾」；第三个值用于把服务器的
    /// stderr 附到失败信息里（旧实现收完即丢，只剩「提前退出」一句废话）。
    pub(super) async fn cleanup(&mut self) -> (Option<std::process::ExitStatus>, bool, String) {
        // 在杀进程之前观测：kill 会关闭 stderr 管道，drain 往往因此自然结束。
        let drain_was_running = self
            .stderr_task
            .as_ref()
            .is_some_and(|task| !task.is_finished());
        if let Some(pid) = self.pid {
            // 子进程句柄一直持有到此刻；Windows 在句柄关闭前不会回收 PID，
            // 所以按 PID 杀不会误伤复用了同一 PID 的进程。
            kill_process_tree(pid).await;
        }
        let status = if let Some(mut child) = self.child.take() {
            // Windows 上通常已被 taskkill 结束；这一刀兜住其他平台与 taskkill 失败。
            let _ = child.kill().await;
            child.wait().await.ok()
        } else {
            None
        };
        let stderr_tail = if let Some(mut task) = self.stderr_task.take() {
            // 进程退出后 stderr 管道会 EOF，正常几毫秒内 drain 就能返回。
            // 给一个短兜底：极端情况下（孙进程仍持有管道）才 abort，保证不挂起。
            match tokio::time::timeout(std::time::Duration::from_secs(2), &mut task).await {
                Ok(Ok(tail)) => tail,
                Ok(Err(_)) => String::new(),
                Err(_) => {
                    task.abort();
                    let _ = task.await;
                    String::new()
                }
            }
        } else {
            String::new()
        };
        (status, drain_was_running, stderr_tail)
    }
}

impl Drop for ChildGuard {
    fn drop(&mut self) {
        // JoinHandle 被丢弃只是 detach；不 abort 的话读任务会继续挂在管道上。
        // 子进程此时由 spawn 时的 kill_on_drop(true) 负责终止。
        if let Some(task) = self.stderr_task.take() {
            task.abort();
        }
    }
}

/// `taskkill` 参数：`/T` 连子孙进程一起杀（`npx.cmd` / `cmd /c` 包装的核心
/// 诉求），`/F` 强制终止。抽成函数是为了单测能钉住 `/T` 不被简化掉。
#[cfg(windows)]
fn taskkill_args(pid: u32) -> [String; 4] {
    [
        "/PID".to_string(),
        pid.to_string(),
        "/T".to_string(),
        "/F".to_string(),
    ]
}

/// Windows：`Child::kill` 只结束直接子进程，`npx.cmd` / `cmd /c` 拉起的孙进程
/// 会活下来（T-007）。这里用系统自带的 `taskkill /T` 清整棵树，不新增依赖。
///
/// 为什么不用 Job Object：Cargo.toml 的 windows-sys 只启用了加密/基础 feature，
/// Job Object 需要额外 feature + unsafe FFI；且「spawn 后再
/// `AssignProcessToJobObject`」存在子进程抢先创建孙进程的竞态，而 taskkill
/// 是在清理时刻按当前进程树一次性处理，对本场景更直接。
#[cfg(windows)]
async fn kill_process_tree(pid: u32) {
    let args = taskkill_args(pid);
    let _ = Command::new("taskkill")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
}

#[cfg(not(windows))]
#[allow(clippy::unused_async)]
async fn kill_process_tree(_pid: u32) {
    // 非 Windows：直接子进程由 cleanup 里的 child.kill() 结束；整树语义
    // （进程组）不在本项目的目标平台上，保持最小行为。
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::mcp::test_util::*;
    /// 合成测试：Windows 必须用 `taskkill /T`（整棵进程树），否则 npx.cmd /
    /// cmd 包装出来的孙进程会成为孤儿。单独钉参数，防止以后被简化掉。
    #[cfg(windows)]
    #[test]
    fn taskkill_args_target_whole_tree_and_force() {
        assert_eq!(
            taskkill_args(4321),
            [
                "/PID".to_string(),
                "4321".to_string(),
                "/T".to_string(),
                "/F".to_string()
            ]
        );
    }

    /// 真机测试辅助进程：被当成「MCP 服务器」启动，先拉起一个长命 ping 孙进程
    /// 并把它的 PID 写进文件，然后装死（不回应 JSON-RPC）。父测试超时清理后，
    /// 这个孙进程必须一起消失——它正是 npx/cmd 包装孙进程的最小复现。
    ///
    /// 辅助进程按 `MYCHAT_MCP_TEST_HELPER_MODE` 扮演不同故障形态：
    /// - `init_then_hang`：回 initialize 后装死（调用阶段超时）；
    /// - `init_then_flood`：回 initialize 后持续刷 notification（总时限）；
    /// - `stderr_then_exit`：往 stderr 写一行错误后直接退出（stderr 尾部）；
    /// - `echo_tools`：正常完成握手并对 tools/list 回包（正例）；
    /// - 缺省：拉起长命 ping 孙进程后装死（握手超时 + 进程树清理）。
    ///
    /// ping 孙进程故意不 wait：它的存在就是为了验证 taskkill `/T` 能否清掉；
    /// 辅助进程自己也会被整树杀掉，不会留下可回收的僵尸句柄。
    #[cfg(windows)]
    #[test]
    #[allow(clippy::zombie_processes)]
    fn mcp_process_tree_helper() {
        use std::io::{BufRead as _, Write as _};

        let Ok(pid_file) = std::env::var("MYCHAT_MCP_TEST_HELPER_PIDFILE") else {
            return;
        };
        let mode = std::env::var("MYCHAT_MCP_TEST_HELPER_MODE").unwrap_or_default();
        let init = serde_json::json!({
            "jsonrpc": "2.0", "id": 1,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "serverInfo": { "name": "helper", "version": "0" }
            }
        });
        match mode.as_str() {
            "stderr_then_exit" => {
                eprintln!("mcp boom: missing config file");
                return;
            }
            "init_then_flood" => {
                println!("{init}");
                std::io::stdout().flush().ok();
                loop {
                    println!(
                        "{}",
                        serde_json::json!({
                            "jsonrpc": "2.0",
                            "method": "notifications/message",
                            "params": { "level": "info", "data": "flood" }
                        })
                    );
                    std::io::stdout().flush().ok();
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
            }
            "echo_tools" => {
                println!("{init}");
                std::io::stdout().flush().ok();
                let stdin = std::io::stdin();
                for line in stdin.lock().lines().map_while(std::result::Result::ok) {
                    let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
                        continue;
                    };
                    if v["id"] == 2 {
                        println!(
                            "{}",
                            serde_json::json!({
                                "jsonrpc": "2.0", "id": 2,
                                "result": { "tools": [] }
                            })
                        );
                        std::io::stdout().flush().ok();
                    }
                }
                return;
            }
            _ => {}
        }
        if mode == "init_then_hang" {
            println!("{init}");
            std::io::stdout().flush().ok();
        }
        let grandchild = std::process::Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("辅助进程启动 ping 孙进程");
        std::fs::write(&pid_file, grandchild.id().to_string()).expect("写入孙进程 PID");
        loop {
            std::thread::sleep(std::time::Duration::from_mins(1));
        }
    }

    /// 真机测试（Windows）：cleanup 必须 kill/wait 子进程并 abort stderr drain，
    /// 不能留下挂起的读任务（T-007 的「错误路径遗留 reader」）。
    #[cfg(windows)]
    #[tokio::test]
    async fn cleanup_aborts_stderr_drain_and_reaps_child() {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "ping -n 60 127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let child = cmd.spawn().expect("启动 cmd/ping");
        let mut guard = ChildGuard::new(child);
        let stderr = guard
            .child
            .as_mut()
            .expect("child 存活")
            .stderr
            .take()
            .expect("stderr 管道");
        guard.attach_stderr_drain(stderr);
        assert!(
            !guard
                .stderr_task
                .as_ref()
                .expect("drain 任务")
                .is_finished(),
            "子进程还活着时 stderr drain 应在等 EOF"
        );

        let (status, drain_was_running, stderr_tail) =
            tokio::time::timeout(std::time::Duration::from_secs(10), guard.cleanup())
                .await
                .expect("cleanup 不得挂起（挂起说明 child.wait 没等到进程退出）");

        assert!(status.is_some(), "cleanup 必须 wait 到子进程退出状态");
        assert!(
            drain_was_running,
            "cleanup 应观测到仍在运行的 stderr drain（证明 reader 确实需要收尾）"
        );
        assert!(guard.child.is_none(), "cleanup 后不得再持有子进程句柄");
        assert!(guard.stderr_task.is_none(), "cleanup 后不得遗留 drain 句柄");
        assert!(stderr_tail.is_empty(), "ping 不写 stderr：{stderr_tail}");
    }
}
