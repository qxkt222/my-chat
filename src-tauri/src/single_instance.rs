// src/main.rs :: single_instance（原内嵌模块，内容原样搬出）

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::time::Duration;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, SetLastError, ERROR_ALREADY_EXISTS, HANDLE, WAIT_OBJECT_0,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE,
    INFINITE,
};

/// 命名对象都在当前登录会话内（无 `Global\` 前缀），多用户互不干扰。
const MUTEX_NAME: &str = "Local\\com.my-chat.single-instance";
const FOCUS_EVENT_NAME: &str = "Local\\com.my-chat.focus-event";
/// 第二个实例等第一个实例建好事件的最长时间（冷启动竞态）。
const NOTIFY_RETRY_TIMES: usize = 40;
const NOTIFY_RETRY_INTERVAL: Duration = Duration::from_millis(50);

fn wide(name: &str) -> Vec<u16> {
    OsStr::new(name)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// 首个实例持有的内核对象句柄；进程存活期间必须一直持有。
pub struct InstanceGuard {
    mutex: HANDLE,
    event: HANDLE,
}

impl InstanceGuard {
    pub fn event(&self) -> HANDLE {
        self.event
    }
}

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        // SAFETY: 句柄由本进程创建，且只在 Drop 里关闭一次。
        unsafe {
            if self.mutex != 0 {
                CloseHandle(self.mutex);
            }
            if self.event != 0 {
                CloseHandle(self.event);
            }
        }
    }
}

pub enum Instance {
    First(InstanceGuard),
    Second,
}

/// 判定本次启动是不是第一个实例。
///
/// mutex 创建失败（极罕见）时降级为放行启动：宁可重复启动，也不要因为
/// 判重机制本身把用户挡在门外。
pub fn acquire() -> Instance {
    acquire_named(MUTEX_NAME, FOCUS_EVENT_NAME)
}

pub(super) fn acquire_named(mutex_name: &str, event_name: &str) -> Instance {
    let mutex_name = wide(mutex_name);
    let event_name = wide(event_name);
    // SAFETY: 传入合法的以 NUL 结尾的 UTF-16 字符串；句柄由 InstanceGuard 关闭。
    unsafe {
        // ⚠️ 必须先清零 last-error：CreateMutexW **新建**对象时不会设置
        // last-error，上一次调用残留的 ERROR_ALREADY_EXISTS 会造成假阳性。
        SetLastError(0);
        let mutex = CreateMutexW(std::ptr::null(), 0, mutex_name.as_ptr());
        if mutex == 0 {
            return Instance::First(InstanceGuard { mutex: 0, event: 0 });
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(mutex);
            return Instance::Second;
        }
        let event = CreateEventW(std::ptr::null(), 0, 0, event_name.as_ptr());
        Instance::First(InstanceGuard { mutex, event })
    }
}

/// 第二个实例：通知第一个实例聚焦主窗口。
///
/// 第一个实例可能还在初始化、尚未创建事件，因此短暂重试。
pub fn notify_existing() -> bool {
    let name = wide(FOCUS_EVENT_NAME);
    for _ in 0..NOTIFY_RETRY_TIMES {
        // SAFETY: 合法名字指针；OpenEventW 返回的句柄在本函数内关闭。
        unsafe {
            let event = OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr());
            if event != 0 {
                let ok = SetEvent(event) != 0;
                let _ = CloseHandle(event);
                return ok;
            }
        }
        std::thread::sleep(NOTIFY_RETRY_INTERVAL);
    }
    false
}

/// 第一个实例：后台等待聚焦事件。
///
/// `event == 0` 说明事件创建失败，静默跳过 —— 单实例判重本身仍然有效。
pub fn spawn_focus_listener(event: HANDLE, app: tauri::AppHandle) {
    if event == 0 {
        return;
    }
    std::thread::spawn(move || loop {
        // SAFETY: event 句柄由 InstanceGuard 持有，进程退出前一直有效。
        let rc = unsafe { WaitForSingleObject(event, INFINITE) };
        if rc != WAIT_OBJECT_0 {
            return;
        }
        focus_main_window(&app);
    });
}

/// 把已有主窗口置前。窗口尚未创建完时短暂重试（第二个实例可能在
/// 第一个实例初始化期间启动）。
fn focus_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    for _ in 0..100 {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            // Windows 前台锁：置顶再取消是常见的强制前置手段。
            let _ = window.set_always_on_top(true);
            let _ = window.set_always_on_top(false);
            let _ = window.set_focus();
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
