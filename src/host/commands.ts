// host/commands.ts — 宿主桥 ↔ Tauri 命令名静态映射表（FREEZE §8.1 保留 40 条 + §8.3 新增 23 条非内核命令）。
// 规则（FREEZE §8 / scripts/audit.mjs）：
//   · 每条命令名都以字符串字面量出现在本文件；全部调用经 src/host/tauri.ts 的 invokeTauri(name) 泛型入口；
//   · 内核命令 kernel_info / kernel_restart / kernel_log_tail 不在本表（在 src/kernel/gateway.ts 的 KERNEL_COMMANDS）；
//   · 本表 63 条 + 内核 3 条 = 66 条 = 40 保留 + 26 新增（FREEZE §8.3 表行合计 26：「27」为节标题笔误）；
//   · 未在本表登记的旧命令（84 条）已删除，前端不得再 invoke。

export const HOST_COMMANDS = {
  // ── 根 fs/app（7）──────────────────────────────────────────
  getAppDir: "get_app_dir",
  restartApp: "restart_app",
  readFile: "read_file",
  writeFile: "write_file",
  deleteItem: "delete_item",
  listDir: "list_dir",
  createDir: "create_dir",

  // ── card_io（2，角色卡 PNG 字节）────────────────────────────
  readFileBytes: "read_file_bytes",
  writeFileBytes: "write_file_bytes",

  // ── docs（3）──────────────────────────────────────────────
  pickFile: "pick_file",
  extractDocumentText: "extract_document_text",
  ocrImage: "ocr_image",

  // ── backup（7，仅内置面板 host.backup）──────────────────────
  createBackup: "create_backup",
  listBackups: "list_backups",
  restoreBackup: "restore_backup",
  deleteBackup: "delete_backup",
  webdavUpload: "webdav_upload",
  webdavList: "webdav_list",
  webdavDownload: "webdav_download",

  // ── llama（3）─────────────────────────────────────────────
  llamaStart: "llama_start",
  llamaStop: "llama_stop",
  llamaStatus: "llama_status",

  // ── sdcpp（3）─────────────────────────────────────────────
  sdStart: "sd_start",
  sdStop: "sd_stop",
  sdStatus: "sd_status",

  // ── runtime（1）───────────────────────────────────────────
  bundledRuntimes: "bundled_runtimes",

  // ── whisper（4）───────────────────────────────────────────
  whisperStatus: "whisper_status",
  whisperDownloadModel: "whisper_download_model",
  whisperTranscribe: "whisper_transcribe",
  whisperCancel: "whisper_cancel",

  // ── ops（10）──────────────────────────────────────────────
  getAppVersion: "get_app_version",
  checkUpdate: "check_update",
  downloadUpdate: "download_update",
  launchInstaller: "launch_installer",
  applyIncrementalUpdate: "apply_incremental_update",
  bundleBreakdown: "bundle_breakdown",
  readLogTail: "read_log_tail",
  componentsStatus: "components_status",
  installComponent: "install_component",
  ensureOcrData: "ensure_ocr_data",

  // ── secrets（4，新增；仅 host.secrets 内部通道，不向面板/插件开放）──
  secretsSet: "secrets_set",
  secretsUnset: "secrets_unset",
  secretsListIds: "secrets_list_ids",
  secretsDescribe: "secrets_describe",

  // ── fs 扩展（4，新增）──────────────────────────────────────
  hostFsStat: "host_fs_stat",
  hostFsRename: "host_fs_rename",
  hostFsReadBytes: "host_fs_read_bytes",
  hostFsWriteBytes: "host_fs_write_bytes",

  // ── window（3，新增）──────────────────────────────────────
  hostWindowOpenSecondary: "host_window_open_secondary",
  hostWindowSetAlwaysOnTop: "host_window_set_always_on_top",
  hostWindowSetMiniMode: "host_window_set_mini_mode",

  // ── notify（1，新增）──────────────────────────────────────
  hostNotifySend: "host_notify_send",

  // ── clipboard（3，新增）───────────────────────────────────
  hostClipboardReadText: "host_clipboard_read_text",
  hostClipboardWriteText: "host_clipboard_write_text",
  hostClipboardReadImage: "host_clipboard_read_image",

  // ── voice（1，新增：Windows SAPI TTS）─────────────────────
  hostTtsSpeak: "host_tts_speak",

  // ── migration（7，新增：v6 全量迁移编排，W4-A 实现）──────────
  v6Preflight: "v6_preflight",
  v6DumpSled: "v6_dump_sled",
  v6CollectFiles: "v6_collect_files",
  v6RegisterLs: "v6_register_ls",
  v6Run: "v6_run",
  v6Verify: "v6_verify",
  v6Rollback: "v6_rollback",
} as const;

export type HostCommandKey = keyof typeof HOST_COMMANDS;
export type HostCommandName = (typeof HOST_COMMANDS)[HostCommandKey];

/** 保留的旧命令（40 条中的非内核部分）。 */
export const RETAINED_OLD_COMMANDS: readonly HostCommandName[] = [
  HOST_COMMANDS.getAppDir,
  HOST_COMMANDS.restartApp,
  HOST_COMMANDS.readFile,
  HOST_COMMANDS.writeFile,
  HOST_COMMANDS.deleteItem,
  HOST_COMMANDS.listDir,
  HOST_COMMANDS.createDir,
  HOST_COMMANDS.readFileBytes,
  HOST_COMMANDS.writeFileBytes,
  HOST_COMMANDS.pickFile,
  HOST_COMMANDS.extractDocumentText,
  HOST_COMMANDS.ocrImage,
  HOST_COMMANDS.createBackup,
  HOST_COMMANDS.listBackups,
  HOST_COMMANDS.restoreBackup,
  HOST_COMMANDS.deleteBackup,
  HOST_COMMANDS.webdavUpload,
  HOST_COMMANDS.webdavList,
  HOST_COMMANDS.webdavDownload,
  HOST_COMMANDS.llamaStart,
  HOST_COMMANDS.llamaStop,
  HOST_COMMANDS.llamaStatus,
  HOST_COMMANDS.sdStart,
  HOST_COMMANDS.sdStop,
  HOST_COMMANDS.sdStatus,
  HOST_COMMANDS.bundledRuntimes,
  HOST_COMMANDS.whisperStatus,
  HOST_COMMANDS.whisperDownloadModel,
  HOST_COMMANDS.whisperTranscribe,
  HOST_COMMANDS.whisperCancel,
  HOST_COMMANDS.getAppVersion,
  HOST_COMMANDS.checkUpdate,
  HOST_COMMANDS.downloadUpdate,
  HOST_COMMANDS.launchInstaller,
  HOST_COMMANDS.applyIncrementalUpdate,
  HOST_COMMANDS.bundleBreakdown,
  HOST_COMMANDS.readLogTail,
  HOST_COMMANDS.componentsStatus,
  HOST_COMMANDS.installComponent,
  HOST_COMMANDS.ensureOcrData,
];

/** 新增的非内核命令（23 条；+ 内核 3 条 = 26）。 */
export const NEW_HOST_COMMANDS: readonly HostCommandName[] = [
  HOST_COMMANDS.secretsSet,
  HOST_COMMANDS.secretsUnset,
  HOST_COMMANDS.secretsListIds,
  HOST_COMMANDS.secretsDescribe,
  HOST_COMMANDS.hostFsStat,
  HOST_COMMANDS.hostFsRename,
  HOST_COMMANDS.hostFsReadBytes,
  HOST_COMMANDS.hostFsWriteBytes,
  HOST_COMMANDS.hostWindowOpenSecondary,
  HOST_COMMANDS.hostWindowSetAlwaysOnTop,
  HOST_COMMANDS.hostWindowSetMiniMode,
  HOST_COMMANDS.hostNotifySend,
  HOST_COMMANDS.hostClipboardReadText,
  HOST_COMMANDS.hostClipboardWriteText,
  HOST_COMMANDS.hostClipboardReadImage,
  HOST_COMMANDS.hostTtsSpeak,
  HOST_COMMANDS.v6Preflight,
  HOST_COMMANDS.v6DumpSled,
  HOST_COMMANDS.v6CollectFiles,
  HOST_COMMANDS.v6RegisterLs,
  HOST_COMMANDS.v6Run,
  HOST_COMMANDS.v6Verify,
  HOST_COMMANDS.v6Rollback,
];

/** 全部宿主命令（63 条）。 */
export const ALL_HOST_COMMANDS: readonly HostCommandName[] = Object.values(HOST_COMMANDS);
