//! platform::windows — Job Object、`CREATE_NO_WINDOW`、DPAPI（windows-sys 0.52）。

use std::ffi::c_void;

use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE};
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    PROCESS_TERMINATE,
};

/// 进程仍在运行时的退出码（`STILL_ACTIVE`）。
#[allow(dead_code)] // 经 is_alive 使用（单测/诊断）
const STILL_ACTIVE: u32 = 259;

/// `CREATE_NO_WINDOW`（`std::os::windows::process::CommandExt::creation_flags`）。
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// std 子进程隐藏控制台。
pub fn hide_console_std(cmd: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

/// tokio 子进程隐藏控制台。
pub fn hide_console_tokio(cmd: &mut tokio::process::Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

/// Windows Job Object（F14：`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）。
///
/// 句柄关闭（进程退出 / Drop / 显式 kill）时 OS 终止 Job 内所有进程（含 sidecar
/// 再派生的子进程树）。
pub struct ProcessGroup {
    handle: HANDLE,
}

// SAFETY: HANDLE 是内核对象句柄，可跨线程传递；Job 操作本身线程安全。
unsafe impl Send for ProcessGroup {}
unsafe impl Sync for ProcessGroup {}

impl ProcessGroup {
    /// 创建匿名 Job Object（无名字 → 不与其它进程共享）。
    pub fn create() -> Result<Self, String> {
        // SAFETY: 传 null 安全属性/名字，返回的句柄归本结构体所有。
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle == 0 {
            return Err("CreateJobObjectW 失败".to_string());
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION =
            // SAFETY: 全零 POD 结构是合法初值。
            unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: info 长度即结构体大小；Job 句柄有效。
        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const info).cast::<c_void>(),
                u32::try_from(std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
                    .unwrap_or(u32::MAX),
            )
        };
        if ok == 0 {
            // SAFETY: handle 由本函数创建，尚未移交。
            unsafe { CloseHandle(handle) };
            return Err("SetInformationJobObject(KILL_ON_JOB_CLOSE) 失败".to_string());
        }
        Ok(Self { handle })
    }

    /// 把已启动进程加入 Job（按 PID 打开进程句柄）。
    ///
    /// 若进程已在别的（Windows 8+ 允许嵌套，但普通进程可能已属于父 Job 而拒绝），
    /// 返回错误由调用方记录并继续（不阻止 sidecar 启动；退出兜底还有 taskkill）。
    pub fn attach_pid(&self, pid: u32) -> Result<(), String> {
        // SAFETY: OpenProcess 只读句柄，句柄在本函数内关闭。
        let proc_handle = unsafe {
            OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            )
        };
        if proc_handle == 0 {
            return Err(format!("OpenProcess({pid}) 失败"));
        }
        // SAFETY: 两个句柄均有效。
        let ok = unsafe { AssignProcessToJobObject(self.handle, proc_handle) };
        // SAFETY: 由 OpenProcess 返回的句柄，用完即关。
        unsafe { CloseHandle(proc_handle) };
        if ok == 0 {
            return Err(format!("AssignProcessToJobObject({pid}) 失败"));
        }
        Ok(())
    }

    /// 强制终止 Job 内全部进程（`TerminateJobObject`）。返回是否调用成功。
    pub fn terminate(&self) -> bool {
        // SAFETY: handle 有效且由本结构体独占。
        unsafe { TerminateJobObject(self.handle, 1) != 0 }
    }

    /// 进程是否仍在运行：`OpenProcess` 失败视为已退出；能打开则看退出码是否
    /// `STILL_ACTIVE`（被 TerminateJobObject 终止但句柄尚未释放的进程返回真实退出码）。
    #[allow(dead_code)] // 诊断与单测使用（经 pid_alive）
    pub fn is_alive(pid: u32) -> bool {
        // SAFETY: OpenProcess 返回句柄，立即关闭。
        let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if h == 0 {
            return false;
        }
        let mut code: u32 = 0;
        // SAFETY: h 有效，code 指向可写 u32。
        let ok = unsafe { GetExitCodeProcess(h, &raw mut code) };
        // SAFETY: h 由 OpenProcess 返回。
        unsafe { CloseHandle(h) };
        ok != 0 && code == STILL_ACTIVE
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        // SAFETY: handle 由 create 返回且只关闭一次；KILL_ON_JOB_CLOSE 在此触发。
        unsafe {
            if self.handle != 0 {
                CloseHandle(self.handle);
            }
        }
    }
}

/// 进程是否存活（供 `taskkill` 兜底等待用）。
#[must_use]
#[allow(dead_code)] // 诊断与单测使用
pub fn pid_alive(pid: u32) -> bool {
    ProcessGroup::is_alive(pid)
}

fn dpapi_blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).unwrap_or(u32::MAX),
        pbData: data.as_ptr().cast_mut(),
    }
}

/// DPAPI `CryptProtectData`（UI_FORBIDDEN、当前用户、无熵）。
pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    let blob_in = dpapi_blob(data);
    let mut blob_out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: blob_in 指向调用期内有效的 data；blob_out 由 DPAPI 分配，成功后释放。
    let result = unsafe {
        CryptProtectData(
            &raw const blob_in,
            windows_sys::w!(""),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            1, // CRYPTPROTECT_UI_FORBIDDEN
            &raw mut blob_out,
        )
    };
    if result == 0 {
        return Err("DPAPI protect failed".to_string());
    }
    // SAFETY: 成功时 DPAPI 保证 blob_out.pbData 指向 cbData 字节有效缓冲区。
    let out =
        unsafe { std::slice::from_raw_parts(blob_out.pbData, blob_out.cbData as usize).to_vec() };
    // SAFETY: DPAPI 用 LocalAlloc 分配，必须 LocalFree。
    unsafe { LocalFree(blob_out.pbData.cast::<c_void>()) };
    Ok(out)
}

/// DPAPI `CryptUnprotectData`。
pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    let blob_in = dpapi_blob(data);
    let mut blob_out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: 同 protect；无熵、当前用户。
    let result = unsafe {
        CryptUnprotectData(
            &raw const blob_in,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
            &raw mut blob_out,
        )
    };
    if result == 0 {
        return Err("DPAPI unprotect failed".to_string());
    }
    // SAFETY: 成功时 blob_out.pbData 有效。
    let out =
        unsafe { std::slice::from_raw_parts(blob_out.pbData, blob_out.cbData as usize).to_vec() };
    // SAFETY: LocalFree 释放 DPAPI 分配的内存。
    unsafe { LocalFree(blob_out.pbData.cast::<c_void>()) };
    Ok(out)
}
