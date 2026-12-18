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

/** 远端 WebDAV 目录里的一个备份文件。 */
export interface WebdavRemoteItem {
  name: string;
  size: number;
  modified: string;
}

/**
 * 后端命令未注册时抛这个错误，UI 据此显示「后端未就绪」。
 *
 * 与 voice.ts 里的同名类保持独立：两个 wrapper 都只依赖这一个判断，
 * 不把语音模块拖进备份面板的依赖图。
 */
export class BackendUnavailableError extends Error {
  readonly command: string;

  constructor(command: string) {
    super(`后端未就绪：${command} 命令不可用`);
    this.name = "BackendUnavailableError";
    this.command = command;
  }
}

export function isBackendUnavailable(err: unknown): boolean {
  if (err instanceof BackendUnavailableError) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /__TAURI_INTERNALS__|reading 'invoke'|command\s+[\w-]+\s+not found|unknown command|command\s+[\w-]+\s+not (?:registered|allowed)/i.test(
    message
  );
}

async function webdavCall<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    if (isBackendUnavailable(err)) throw new BackendUnavailableError(command);
    throw err;
  }
}

/**
 * 列出远端可恢复的备份。
 *
 * 契约里 `webdav_list()` 没写参数，但连接信息没有别的落盘处（本次只做会话内
 * 保留），所以这里把 url/账号/密码一起传过去。Tauri 会忽略后端未声明的多余
 * 键，因此后端若改成无参实现也能兼容。
 */
export function webdavList(
  url: string,
  username: string,
  password: string
): Promise<WebdavRemoteItem[]> {
  return webdavCall<WebdavRemoteItem[]>("webdav_list", { url, username, password });
}

/** 从远端下载一个备份并覆盖本地数据；参数约定同 webdavList。 */
export function webdavDownload(
  url: string,
  username: string,
  password: string,
  name: string
): Promise<void> {
  return webdavCall<void>("webdav_download", { url, username, password, name });
}
