// commands/backup.rs — Local backup snapshots + WebDAV upload (Cherry data protection)
//
// 实现按职责拆到同目录的子模块；本文件只保留入口与再导出，保证
// `commands::backup::<命令>` 路径不变（main.rs 的 generate_handler! 依赖）。

mod apply;
mod common;
mod create;
mod delete;
mod list;
mod restore;
mod startup;
mod validate;
mod webdav;

#[cfg(test)]
mod test_util;

pub use common::copy_dir_all;
#[allow(unused_imports)] // 保持原先的 pub 可达性（bin crate 内无调用点会被判未使用）
pub use create::create_backup_from;
pub use create::{__cmd__create_backup, __tauri_command_name_create_backup, create_backup};
pub use delete::{__cmd__delete_backup, __tauri_command_name_delete_backup, delete_backup};
pub use list::{__cmd__list_backups, __tauri_command_name_list_backups, list_backups};
pub use restore::{__cmd__restore_backup, __tauri_command_name_restore_backup, restore_backup};
pub use startup::run_pending_restore;
pub use webdav::{
    __cmd__webdav_download, __cmd__webdav_list, __cmd__webdav_upload,
    __tauri_command_name_webdav_download, __tauri_command_name_webdav_list,
    __tauri_command_name_webdav_upload, webdav_download, webdav_list, webdav_upload,
};
