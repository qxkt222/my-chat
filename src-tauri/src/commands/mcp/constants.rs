//! MCP 子模块共享的常量。

/// 后端 → 前端：请求用户对一次 MCP 工具调用授权。
pub const MCP_PERMISSION_REQUEST_EVENT: &str = "mcp-permission-request";

/// 权限询问的默认超时：超时按「拒绝」处理，避免调用方无限挂起。
pub(super) const PERMISSION_TIMEOUT_SECS: u64 = 60;

/// env 值在 sled 中的密文前缀。带前缀 = DPAPI 密文；无前缀 = 旧版明文，
/// 读取时按明文使用并惰性迁移为密文（T-042）。
pub(super) const ENV_CIPHER_PREFIX: &str = "enc:v1:";

/// env 中禁止覆盖的高危变量（大小写不敏感）。它们能改变子进程的动态库 /
/// 模块解析 / 解释器启动文件，等价于任意代码执行。`DYLD_` 前缀另外单独判定。
pub(super) const BLOCKED_ENV_KEYS: [&str; 12] = [
    "PATH",
    "NODE_OPTIONS",
    "NODE_PATH",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "PYTHONPATH",
    "PYTHONHOME",
    "PYTHONSTARTUP",
    "BASH_ENV",
    "ENV",
    "RUBYOPT",
    "PERL5OPT",
];

/// 权限/白名单键内的分隔符：US(0x1F)。旧版用 `server_id:tool` 冒号拼接，
/// `server_id` / `tool` 自身含冒号时两组权限会映射到同一个键互相覆盖（T-056）。
pub(super) const KEY_PART_SEP: char = '\u{1f}';

/// stderr 环形缓冲上限：失败信息里带最后 50 行 / 8 KiB，够定位启动错误，
/// 又不会被刷屏的服务器把内存吃光。
pub(super) const STDERR_TAIL_MAX_LINES: usize = 50;
pub(super) const STDERR_TAIL_MAX_BYTES: usize = 8 * 1024;
