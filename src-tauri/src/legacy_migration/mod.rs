//! legacy_migration — 旧数据根（v0.5.0 sled + 磁盘 JSON 目录 + localStorage）只读导出与
//! 新根 `v6\` 全量迁移（FREEZE §5 C6；design/02-data-migration.md）。
//!
//! **归属：W4-A**。结构：
//! - [`util`]：sha256/sha1、ISO 时间、原子写、引用名派生（FR-CRED-2/R18）；
//! - [`state`]：`v6\migration\state.json` 阶段状态机与迁移路径表；
//! - [`inventory`]：`v6_preflight` 只读盘点（19 树计数、磁盘余量、v6 现状）；
//! - [`sled_dump`]：19 棵树（+未知树）逻辑 dump + 脱敏（密文 → `@@secret:REF`，栈内 rewrap 入 vault）；
//! - [`files`]：旧根文件清单 + sha256、文件库字节拷贝（`v6\files`）、adapters 明文 key 入 vault；
//! - [`ls`]：`v6_register_ls` localStorage 登记；
//! - [`cli`]：`kernel-migrate` 子进程（`--phase convert|verify`，NDJSON 进度）编排；
//! - [`verify`]：Rust 独立复核（D1/D3/D5/泄漏扫描）+ 合并 `verify-node.json` → `report.json`；
//! - [`rollback`]：`v6\` 整体改名 `v6.rolledback-<ts>`（旧根不动）；
//! - [`pipeline`]：给 `commands/migrate.rs` 与测试 harness 用的门面。
//!
//! 约束提醒（§12）：
//! - 旧根 `%APPDATA%\com.my-chat`（不含 `components\`）只读，任何时刻不得写/删/改名（唯一副作用：
//!   sled 0.34 打开旧库时会在 `sled_db\` 下确保空的 `blobs\` 目录存在；不写任何数据）；
//! - 密文只在同一栈帧 `unprotect → protect`，明文不得进 staging/ledger/report/logs；
//! - 旧根真机数据不得用于测试（只用临时目录合成数据）。

pub mod cli;
pub mod files;
pub mod inventory;
pub mod ls;
pub mod pipeline;
pub mod rollback;
pub mod sled_dump;
pub mod state;
pub mod util;
pub mod verify;

#[cfg(test)]
mod harness;
#[cfg(test)]
mod tests;

/// 旧库 19 棵已知树（W1-C §2.2；`db_meta` 为版本簿记树）。
pub const KNOWN_TREES: &[&str] = &[
    "conversations",
    "messages",
    "models",
    "settings",
    "knowledge_bases",
    "knowledge_files",
    "knowledge_chunks",
    "memories",
    "skills",
    "mcp_servers",
    "mcp_permissions",
    "mcp_grants",
    "mcp_audit",
    "mcp_lite_tools",
    "teams",
    "team_messages",
    "plugins",
    "draw_history",
    "db_meta",
];

/// 迁移进度事件（Rust→前端，FREEZE §8.3）。
pub const EVENT_PROGRESS: &str = "migration://progress";
/// 迁移完成/失败事件（Rust→前端，FREEZE §8.3）。
pub const EVENT_DONE: &str = "migration://done";
