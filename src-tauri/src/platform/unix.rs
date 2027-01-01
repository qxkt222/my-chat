//! platform::unix — 非 Windows 平台的最小预留实现（0.6.0 只发 Windows；见 01 §6）。
//!
//! - 进程树回收：记录 PID，终止时 `kill -KILL -<pgid>`（依赖子进程 `setsid`，
//!   由 supervisor 在非 Windows 上设置；未设置时退化为只杀主进程）。
//! - 隐藏控制台：no-op。
//! - DPAPI：明确返回 `Err`（不静默降级成明文落盘）。

/// 进程组占位实现（记录 PID；子进程在 supervisor 中以 `process_group(0)` 自成进程组）。
pub struct ProcessGroup {
    pid: std::sync::atomic::AtomicU32,
}

impl ProcessGroup {
    pub fn create() -> Result<Self, String> {
        Ok(Self {
            pid: std::sync::atomic::AtomicU32::new(0),
        })
    }

    pub fn attach_pid(&self, pid: u32) -> Result<(), String> {
        self.pid.store(pid, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    pub fn pid(&self) -> u32 {
        self.pid.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn terminate(&self) -> bool {
        let pid = self.pid();
        if pid == 0 {
            return false;
        }
        std::process::Command::new("kill")
            .args(["-KILL", &format!("-{pid}")])
            .status()
            .is_ok_and(|s| s.success())
    }
}

pub fn hide_console_std(_cmd: &mut std::process::Command) {}

pub fn hide_console_tokio(_cmd: &mut tokio::process::Command) {}

pub fn pid_alive(pid: u32) -> bool {
    std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .status()
        .is_ok_and(|s| s.success())
}

/// 非 Windows：没有 DPAPI。显式报错，避免把密钥明文写盘。
pub fn protect(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI 仅在 Windows 可用（跨平台密钥存储待接入系统钥匙串）".to_string())
}

pub fn unprotect(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI 仅在 Windows 可用（跨平台密钥存储待接入系统钥匙串）".to_string())
}
