//! host — 「主机桥」新命令（FREEZE §8.3）：文件库扩展 fs、次级窗口、系统通知、
//! 剪贴板、Windows SAPI 语音。旧 40 条保留命令仍在 `commands/*`。
//!
//! 这些命令只应由 `src/host/*` façade 调用；面板不得直接 `invoke`（§12.7，由
//! W3-D audit 规则约束）。

pub mod fs;
pub mod system;
pub mod window;
