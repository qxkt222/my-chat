// host/types.ts — 宿主桥 façade 类型（03 §3.3-B 的 host.* 命名空间；FREEZE §8 命令终稿）。
// 面板只拿 PanelHostApi（不含 secrets）；host.secrets 仅迁移/内置内部使用，不向任何面板/插件开放。

/** 本地组件 id（FC-11：llama | sdcpp | whisper | tessdata | ffmpeg）。 */
export type ComponentId = "llama" | "sdcpp" | "whisper" | "tessdata" | "ffmpeg";

/** 文件条目（host_fs_stat / list_dir 的归一结果）。 */
export interface HostFsStat {
  exists: boolean;
  isFile: boolean;
  isDir: boolean;
  size: number;
  modifiedMs: number | null;
}

export interface HostDialogFilter {
  name: string;
  extensions: string[];
}

export interface OpenFileOptions {
  filters?: HostDialogFilter[];
}

export interface OpenSecondaryOptions {
  /** 窗口 label：必须以 `secondary-`、`game-` 或 `pip-` 开头（capabilities/default.json）。 */
  label: string;
  /** 窗口要加载的 hash 路由（如 `#/games?play=snake&standalone=1`）。 */
  hash: string;
  width?: number;
  height?: number;
  title?: string;
}

export interface ComponentProgress {
  id: string;
  percent: number;
}

export interface TtsOptions {
  /** 语速 -10..10 */
  rate?: number;
  /** 音量 0..100 */
  volume?: number;
  /** 声线名（SAPI voice） */
  voice?: string;
}

/** host.fs — 限定在 `v6\files\<sub>` 子树（内置面板可传绝对路径）；文件域见 FREEZE §2.2。 */
export interface HostFsApi {
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  writeText(path: string, content: string): Promise<void>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  list(path: string): Promise<string[]>;
  stat(path: string): Promise<HostFsStat>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** `%APPDATA%\com.my-chat\v6`（由 get_app_dir 推导）。 */
  dataRoot(): Promise<string>;
  /** `%APPDATA%\com.my-chat\v6\files`。 */
  filesRoot(): Promise<string>;
}

export interface HostDialogApi {
  /** 原生打开文件对话框；取消返回空串。 */
  openFile(opts?: OpenFileOptions): Promise<string>;
}

/**
 * host.docs — 文档文本提取 / OCR（Rust `commands::docs::{extract_document_text, ocr_image}`）。
 * 仅内置面板（builtin）可用；不在插件能力词表内（见 narrow.ts）。
 */
export interface HostDocsApi {
  /**
   * 提取文档文本：pdf / docx / txt / md / json / csv / log 直接解析；图片走本地 tesseract OCR。
   * 对应 `invoke("extract_document_text", { path })`。
   * 准入（Rust `resolve_readable_path`）：`path` 须经 `host.dialog.openFile()`（`pick_file` 登记
   * 10 分钟读令牌）选择，或位于应用数据目录内；其余路径由 Rust 拒绝。
   */
  extractDocumentText(path: string): Promise<string>;
  /** 图片 OCR（tesseract chi_sim），对应 `invoke("ocr_image", { path })`；准入同上。 */
  ocrImage(path: string): Promise<string>;
}

export interface HostWindowApi {
  openSecondary(opts: OpenSecondaryOptions): Promise<void>;
  /** 关闭当前窗口（次级窗口内使用）。 */
  closeSelf(): Promise<void>;
  setAlwaysOnTop(label: string, alwaysOnTop: boolean): Promise<void>;
  setMiniMode(label: string, enabled: boolean): Promise<void>;
}

export interface HostComponentsApi {
  /** components_status 的原始读数（Rust 返回 JSON 字符串时已尝试解析）。 */
  status(): Promise<unknown>;
  /** 组件状态 + 内置运行时读数（bundled_runtimes）。 */
  bundledRuntimes(): Promise<unknown>;
  install(id: ComponentId | string, opts?: { url?: string; sha256?: string }): Promise<void>;
  ensureOcrData(): Promise<void>;
  start(id: "llama" | "sdcpp", cfg?: Record<string, unknown>): Promise<unknown>;
  stop(id: "llama" | "sdcpp"): Promise<void>;
  onProgress(cb: (progress: ComponentProgress) => void): Promise<() => void>;
  /** whisper 转写（FC-11：语音转写 = Rust 既有 whisper 命令）。 */
  transcribe(audioPath: string): Promise<string>;
  whisperStatus(): Promise<unknown>;
  whisperDownloadModel(size: "tiny" | "base" | "small"): Promise<void>;
  whisperCancel(): Promise<void>;
}

export interface HostAppApi {
  version(): Promise<string>;
  appDir(): Promise<string>;
  restart(): Promise<void>;
  bundleBreakdown(): Promise<string>;
  /** 读取日志尾（file 为旧根/新根 logs 下的文件名，maxBytes 可选）。 */
  logTail(file: string, maxBytes?: number): Promise<string>;
  checkUpdate(manifestUrl: string): Promise<string>;
  downloadUpdate(url: string, dest: string, expectedSha256: string): Promise<string>;
  launchInstaller(path: string): Promise<void>;
  applyIncrementalUpdate(manifestUrl: string): Promise<void>;
}

export interface HostBackupApi {
  create(destDir: string): Promise<void>;
  list(destDir: string): Promise<unknown>;
  restore(backupDir: string): Promise<void>;
  remove(backupDir: string): Promise<void>;
  webdavUpload(url: string, username: string, password: string, filePath: string): Promise<unknown>;
  webdavList(url: string, username: string, password: string): Promise<unknown>;
  webdavDownload(url: string, username: string, password: string, name: string): Promise<void>;
}

export interface HostVoiceApi {
  /** Windows SAPI 朗读（host_tts_speak；返回时朗读结束）。 */
  ttsSpeak(text: string, opts?: TtsOptions): Promise<void>;
}

export interface HostNotifyApi {
  /** 系统通知（host_notify_send）。toast 归壳的 ui 面。 */
  notify(title: string, body: string): Promise<void>;
}

export interface HostClipboardApi {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
  /** 剪贴板图片（base64 PNG）；无图片为 null。 */
  readImage(): Promise<string | null>;
}

export interface HostOpenerApi {
  /** 仅 http/https/mailto。 */
  openUrl(url: string): Promise<void>;
  revealPath(path: string): Promise<void>;
}

/**
 * `migration://progress` 载荷（Rust `legacy_migration::cli::parse_progress_line` 转发）：
 * `{ phase, entity, done, total, percent? }`；`done` / `total` 是计数（Rust u64），
 * `percent` 仅在 `total > 0` 时由 Rust 计算给出。
 * `onDone` 的 `migration://done` 载荷复用本类型：`{ status, runId, phase, reportPath, failures, secrets }`，
 * 或失败时的 `{ status: "failed", phase: "failed", error }`。
 */
export interface HostMigrationProgress {
  phase?: string;
  /** progress：实体名（如 `messages` / `conversations`；未细分时为空串）。 */
  entity?: string;
  /** progress：已完成计数（数字，不是布尔）。 */
  done?: number;
  /** progress：总数（数字；0 表示未知）。 */
  total?: number;
  /** progress：完成百分比 0..100（仅 `total > 0` 时出现）。 */
  percent?: number;
  /** done：`complete` | `failed` | … */
  status?: string;
  runId?: string;
  reportPath?: string;
  failures?: number;
  secrets?: unknown;
  error?: string;
  [key: string]: unknown;
}

/** host.migration — v6 全量迁移编排命令（W4-A 实现；W3 为返回 Err 的 stub）。 */
export interface HostMigrationApi {
  preflight(): Promise<unknown>;
  dumpSled(): Promise<unknown>;
  collectFiles(): Promise<unknown>;
  registerLs(entries: unknown[]): Promise<unknown>;
  /** `v6_run(force?)`：`force=true` 跳过输入指纹漂移校验（Rust 形参 `force: Option<bool>`）。 */
  run(force?: boolean): Promise<unknown>;
  verify(): Promise<unknown>;
  rollback(): Promise<void>;
  onProgress(cb: (p: HostMigrationProgress) => void): Promise<() => void>;
  onDone(cb: (p: HostMigrationProgress) => void): Promise<() => void>;
}

/** host.secrets — 仅内部（迁移/内置）；不进入 PanelHostApi 收窄面。 */
export interface HostSecretsApi {
  set(refName: string, value: string): Promise<void>;
  unset(refName: string): Promise<void>;
  listIds(): Promise<string[]>;
  describe(refName: string): Promise<{ configured: boolean; masked?: string }>;
}

/** 完整宿主桥（builtin 面板的 host 对象 = 去掉 secrets 的全部命名空间）。 */
export interface HostApi {
  fs: HostFsApi;
  dialog: HostDialogApi;
  docs: HostDocsApi;
  window: HostWindowApi;
  components: HostComponentsApi;
  app: HostAppApi;
  backup: HostBackupApi;
  voice: HostVoiceApi;
  notify: HostNotifyApi;
  clipboard: HostClipboardApi;
  opener: HostOpenerApi;
  migration: HostMigrationApi;
  secrets: HostSecretsApi;
}

/** PanelProps.host 的形状（03 §3.3-B）。 */
export type PanelHostApi = Omit<HostApi, "secrets">;
