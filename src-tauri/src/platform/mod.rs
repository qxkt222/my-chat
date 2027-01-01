//! platform — 平台相关封装（01 §6）：进程树回收（Job Object / 进程组）、隐藏控制台、
//! DPAPI 密文保护。Windows 为 0.6.0 首发平台；其它平台只做可编译的预留占位。

#[cfg(not(windows))]
pub mod unix;
#[cfg(windows)]
pub mod windows;

#[cfg(not(windows))]
pub use unix as imp;
#[cfg(windows)]
pub use windows as imp;

/// 进程组/作业对象：把 sidecar 及其派生子进程（pwsh/bash/ripgrep 等）绑在一起，
/// 退出或关闭句柄时整棵树一起回收（F14）。
pub use imp::ProcessGroup;

/// 隐藏控制台窗口（`CREATE_NO_WINDOW`）：std 子进程用。
pub fn hide_console_std(cmd: &mut std::process::Command) {
    imp::hide_console_std(cmd);
}

/// 隐藏控制台窗口：tokio 子进程用。
pub fn hide_console_tokio(cmd: &mut tokio::process::Command) {
    imp::hide_console_tokio(cmd);
}

/// 当前用户 DPAPI 保护（`CryptProtectData`：UI_FORBIDDEN、当前用户、无熵）。
///
/// 非 Windows 平台返回 `Err`（不静默降级成明文落盘）。
pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    imp::protect(data)
}

/// 当前用户 DPAPI 解保护（`CryptUnprotectData`）。
pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    imp::unprotect(data)
}

/// 原生进程 ID 是否仍存活（`taskkill` 兜底前判断用）。
#[allow(dead_code)] // 诊断与单测使用
pub fn pid_alive(pid: u32) -> bool {
    imp::pid_alive(pid)
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn dpapi_roundtrip_and_rejects_garbage() {
        let secret = b"sk-test-roundtrip-0123456789";
        let blob = super::protect(secret).expect("DPAPI protect 应成功");
        assert_ne!(blob.as_slice(), secret.as_slice(), "密文不得等于明文");
        let back = super::unprotect(&blob).expect("DPAPI unprotect 应成功");
        assert_eq!(back, secret);
        assert!(
            super::unprotect(b"not a dpapi blob").is_err(),
            "坏密文必须报错"
        );
    }

    #[cfg(windows)]
    #[test]
    fn job_object_kills_child_tree_on_close() {
        // 起一个会稍后自己退出的子进程，挂到 Job 上；关闭 Job 后进程应立刻消失。
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "ping -n 30 127.0.0.1 > nul"]);
        let mut child = cmd.spawn().expect("spawn cmd");
        let pid = child.id();
        let job = super::ProcessGroup::create().expect("创建 Job Object");
        job.attach_pid(pid).expect("加入 Job");
        assert!(job.terminate(), "TerminateJobObject 应成功");
        // 等待 OS 回收（退出码不再是 STILL_ACTIVE）
        let mut gone = false;
        for _ in 0..50 {
            if !super::pid_alive(pid) {
                gone = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        let _ = child.wait();
        assert!(gone, "TerminateJobObject 后子进程应退出");
        drop(job);
    }
}
