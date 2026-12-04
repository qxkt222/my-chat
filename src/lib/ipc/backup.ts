import { invoke } from "@tauri-apps/api/core";
import type { BackupInfoDto } from "@/types";

// ── Backup / WebDAV ──────────────────────────────────────
export function createBackup(destDir: string): Promise<string> {
  return invoke("create_backup", { destDir });
}
export function listBackups(destDir: string): Promise<BackupInfoDto[]> {
  return invoke("list_backups", { destDir });
}
export function restoreBackup(backupDir: string): Promise<string> {
  return invoke("restore_backup", { backupDir });
}
/** 删除一个备份目录（普通备份或恢复前快照）；后端只接受 `my-chat-backup-` 前缀。 */
export function deleteBackup(backupDir: string): Promise<void> {
  return invoke("delete_backup", { backupDir });
}
export function webdavUpload(
  url: string,
  username: string,
  password: string,
  filePath: string
): Promise<void> {
  return invoke("webdav_upload", { url, username, password, filePath });
}
