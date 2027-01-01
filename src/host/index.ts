// host/index.ts — 宿主桥 façade 实现（Tauri 命令 ↔ host.fs/dialog/docs/window/notify/clipboard/opener/
// components/app/voice/backup/migration/secrets）。命令名一律取自 HOST_COMMANDS；参数名对齐 Rust 侧
// （W3-B 约定：Tauri 默认 camelCase 映射；保留命令沿用 9ebddc2 的旧键名）。

import { HOST_COMMANDS } from "./commands";
import { isWithinDirectory } from "./narrow";
import {
  HostError,
  HOST_ERROR_CODES,
  base64ToBytes,
  bytesToBase64,
  invokeTauri,
  isTauriRuntime,
  listenTauri,
  type InvokeFn,
  type ListenFn,
} from "./tauri";
import type {
  ComponentId,
  ComponentProgress,
  HostApi,
  HostMigrationProgress,
  OpenFileOptions,
  OpenSecondaryOptions,
  TtsOptions,
} from "./types";

export interface HostApiDeps {
  invoke?: InvokeFn;
  listen?: ListenFn;
}

/** 把 Rust 返回的 JSON 字符串尝试解析为对象（解析失败原样返回）。 */
export function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function joinPath(base: string, ...parts: string[]): string {
  const sep = base.includes("\\") ? "\\" : "/";
  const trimmed = base.replace(/[\\/]+$/, "");
  return [trimmed, ...parts].join(sep);
}

/**
 * 是否落在 host_fs_read_bytes 的 Rust 准入根内（v6\files\** 与 v6\reports\**，见 src-tauri/src/host/fs.rs）。
 * 其余路径（对话框选取的外部 PNG 角色卡 / 头像 / .mychat-game zip 等）由 readBytes 回退到保留命令 read_file_bytes。
 */
async function isInDirectReadRoots(appDirPath: string, path: string): Promise<boolean> {
  return (
    isWithinDirectory(path, joinPath(appDirPath, "v6", "files")) ||
    isWithinDirectory(path, joinPath(appDirPath, "v6", "reports"))
  );
}

function defined<T extends Record<string, unknown>>(record: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) if (v !== undefined) out[k] = v;
  return out;
}

/**
 * 把 docs 命令的 reject 值归一为 HostError（Rust 侧是 `Result<_, String>`，Tauri invoke 以字符串 reject）。
 * - HostError（如非 Tauri 环境的 host/not-tauri）原样透传；
 * - 读侧准入拒绝（`resolve_readable_path` 的「未授权」）→ host/denied；
 * - 不支持的扩展名（`暂不支持的文件类型`）→ host/unsupported；
 * - 其余（未装 tesseract / 解析失败 / 文件过大 / OCR 空结果 / 线程错误等）→ host/unavailable。
 * 原始消息保留在 HostError.message。
 */
function normalizeHostError(err: unknown): HostError {
  if (err instanceof HostError) return err;
  const message = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
  if (message.includes("未授权")) return new HostError(HOST_ERROR_CODES.denied, message);
  if (message.includes("暂不支持")) return new HostError(HOST_ERROR_CODES.unsupported, message);
  return new HostError(HOST_ERROR_CODES.unavailable, message);
}

/**
 * 创建宿主桥。默认走 Tauri invoke/listen；测试可注入 deps。
 * 返回完整 HostApi（含 secrets）；给面板时用 narrowHostApi / builtinPanelHost。
 */
export function createHostApi(deps: HostApiDeps = {}): HostApi {
  const invoke: InvokeFn = deps.invoke ?? invokeTauri;
  const listen: ListenFn = deps.listen ?? listenTauri;
  const call = (command: string, args?: Record<string, unknown>): Promise<unknown> =>
    args === undefined ? invoke(command, {}) : invoke(command, args);

  let appDirPromise: Promise<string> | null = null;
  const appDir = (): Promise<string> => {
    appDirPromise ??= call(HOST_COMMANDS.getAppDir).then((v) => String(v));
    return appDirPromise;
  };

  const fs: HostApi["fs"] = {
    readText: (path) => call(HOST_COMMANDS.readFile, { path }).then((v) => String(v)),
    readBytes: async (path) => {
      const inRoots = await isInDirectReadRoots(await appDir(), path);
      if (inRoots) {
        return base64ToBytes(String(await call(HOST_COMMANDS.hostFsReadBytes, { path })));
      }
      // 回退：保留命令 read_file_bytes（Rust 侧准入 = 应用数据目录内 或 pick_file 登记过的 10 分钟读令牌；
      // 未登记的外部路径 / 越权路径仍由 Rust 拒绝，前端不自行放行）。
      return base64ToBytes(String(await call(HOST_COMMANDS.readFileBytes, { path })));
    },
    writeText: (path, content) =>
      call(HOST_COMMANDS.writeFile, { path, content }).then(() => undefined),
    writeBytes: (path, data) =>
      call(HOST_COMMANDS.hostFsWriteBytes, { path, dataBase64: bytesToBase64(data) }).then(
        () => undefined
      ),
    list: (path) => call(HOST_COMMANDS.listDir, { path }).then((v) => asStringArray(v)),
    stat: (path) =>
      call(HOST_COMMANDS.hostFsStat, { path }).then((v) => {
        const r = asRecord(v);
        return {
          exists: r.exists === true,
          isFile: r.isFile === true || r.is_file === true,
          isDir: r.isDir === true || r.is_dir === true,
          size: typeof r.size === "number" ? r.size : 0,
          modifiedMs:
            typeof r.modifiedMs === "number"
              ? r.modifiedMs
              : typeof r.modified_ms === "number"
                ? r.modified_ms
                : null,
        };
      }),
    mkdir: (path) => call(HOST_COMMANDS.createDir, { path }).then(() => undefined),
    remove: (path) => call(HOST_COMMANDS.deleteItem, { path }).then(() => undefined),
    rename: (from, to) => call(HOST_COMMANDS.hostFsRename, { from, to }).then(() => undefined),
    dataRoot: () => appDir().then((dir) => joinPath(dir, "v6")),
    filesRoot: () => appDir().then((dir) => joinPath(dir, "v6", "files")),
  };

  const dialog: HostApi["dialog"] = {
    openFile: (opts?: OpenFileOptions): Promise<string> => {
      const filter = opts?.filters?.[0];
      const args =
        filter === undefined ? {} : { filterName: filter.name, filterExts: filter.extensions };
      return call(HOST_COMMANDS.pickFile, args).then((v) => (typeof v === "string" ? v : ""));
    },
  };

  // docs：Rust 侧 `extract_document_text(path)` / `ocr_image(path)`（commands/docs.rs），参数名均为 `path`。
  // 路径准入由 Rust `resolve_readable_path` 把关（pick_file 令牌或应用数据目录内），前端不自行放行。
  const docsCall = (command: string, path: string): Promise<string> =>
    call(command, { path }).then(
      (v) => String(v),
      (err: unknown): never => {
        throw normalizeHostError(err);
      }
    );
  const docs: HostApi["docs"] = {
    extractDocumentText: (path) => docsCall(HOST_COMMANDS.extractDocumentText, path),
    ocrImage: (path) => docsCall(HOST_COMMANDS.ocrImage, path),
  };

  const windowApi: HostApi["window"] = {
    openSecondary: (opts: OpenSecondaryOptions) =>
      call(
        HOST_COMMANDS.hostWindowOpenSecondary,
        defined({
          label: opts.label,
          hash: opts.hash,
          width: opts.width,
          height: opts.height,
          title: opts.title,
        })
      ).then(() => undefined),
    closeSelf: async () => {
      if (!isTauriRuntime()) {
        throw new HostError(HOST_ERROR_CODES.notTauri, "closeSelf requires the Tauri runtime");
      }
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    },
    setAlwaysOnTop: (label, alwaysOnTop) =>
      call(HOST_COMMANDS.hostWindowSetAlwaysOnTop, { label, alwaysOnTop }).then(() => undefined),
    setMiniMode: (label, enabled) =>
      call(HOST_COMMANDS.hostWindowSetMiniMode, { label, enabled }).then(() => undefined),
  };

  const components: HostApi["components"] = {
    status: () => call(HOST_COMMANDS.componentsStatus).then(parseMaybeJson),
    bundledRuntimes: () => call(HOST_COMMANDS.bundledRuntimes).then(parseMaybeJson),
    install: (id: ComponentId | string, opts?: { url?: string; sha256?: string }) =>
      call(
        HOST_COMMANDS.installComponent,
        defined({ id, url: opts?.url, sha256: opts?.sha256 })
      ).then(() => undefined),
    ensureOcrData: () => call(HOST_COMMANDS.ensureOcrData).then(() => undefined),
    start: (id, cfg) => {
      if (id === "llama")
        return call(HOST_COMMANDS.llamaStart, { cfg: cfg ?? {} }).then(parseMaybeJson);
      return call(HOST_COMMANDS.sdStart, { cfg: cfg ?? {} }).then(parseMaybeJson);
    },
    stop: (id) =>
      (id === "llama" ? call(HOST_COMMANDS.llamaStop) : call(HOST_COMMANDS.sdStop)).then(
        () => undefined
      ),
    onProgress: async (cb: (progress: ComponentProgress) => void) => {
      const offInstall = await listen<unknown>("component-install-progress", (payload) => {
        const r = asRecord(payload);
        cb({
          id: typeof r.id === "string" ? r.id : typeof r.component === "string" ? r.component : "",
          percent: Number(r.percent ?? 0),
        });
      });
      const offWhisper = await listen<unknown>("whisper-download-progress", (payload) => {
        const r = asRecord(payload);
        cb({ id: "whisper", percent: Number(r.percent ?? 0) });
      });
      return () => {
        offInstall();
        offWhisper();
      };
    },
    transcribe: (audioPath) =>
      call(HOST_COMMANDS.whisperTranscribe, { audioPath }).then((v) => String(v)),
    whisperStatus: () => call(HOST_COMMANDS.whisperStatus).then(parseMaybeJson),
    whisperDownloadModel: (size) =>
      call(HOST_COMMANDS.whisperDownloadModel, { size }).then(() => undefined),
    whisperCancel: () => call(HOST_COMMANDS.whisperCancel).then(() => undefined),
  };

  const app: HostApi["app"] = {
    version: () => call(HOST_COMMANDS.getAppVersion).then((v) => String(v)),
    appDir,
    restart: () => call(HOST_COMMANDS.restartApp).then(() => undefined),
    bundleBreakdown: () => call(HOST_COMMANDS.bundleBreakdown).then((v) => String(v)),
    logTail: (file, maxBytes) =>
      call(HOST_COMMANDS.readLogTail, defined({ file, maxBytes })).then((v) => String(v)),
    checkUpdate: (manifestUrl) =>
      call(HOST_COMMANDS.checkUpdate, { manifestUrl }).then((v) => String(v)),
    downloadUpdate: (url, dest, expectedSha256) =>
      call(HOST_COMMANDS.downloadUpdate, { url, dest, expectedSha256 }).then((v) => String(v)),
    launchInstaller: (path) => call(HOST_COMMANDS.launchInstaller, { path }).then(() => undefined),
    applyIncrementalUpdate: (manifestUrl) =>
      call(HOST_COMMANDS.applyIncrementalUpdate, { manifestUrl }).then(() => undefined),
  };

  const backup: HostApi["backup"] = {
    create: (destDir) => call(HOST_COMMANDS.createBackup, { destDir }).then(() => undefined),
    list: (destDir) => call(HOST_COMMANDS.listBackups, { destDir }).then(parseMaybeJson),
    restore: (backupDir) => call(HOST_COMMANDS.restoreBackup, { backupDir }).then(() => undefined),
    remove: (backupDir) => call(HOST_COMMANDS.deleteBackup, { backupDir }).then(() => undefined),
    webdavUpload: (url, username, password, filePath) =>
      call(HOST_COMMANDS.webdavUpload, { url, username, password, filePath }).then(parseMaybeJson),
    webdavList: (url, username, password) =>
      call(HOST_COMMANDS.webdavList, { url, username, password }).then(parseMaybeJson),
    webdavDownload: (url, username, password, name) =>
      call(HOST_COMMANDS.webdavDownload, { url, username, password, name }).then(() => undefined),
  };

  const voice: HostApi["voice"] = {
    ttsSpeak: (text, opts?: TtsOptions) =>
      call(
        HOST_COMMANDS.hostTtsSpeak,
        defined({ text, rate: opts?.rate, volume: opts?.volume, voice: opts?.voice })
      ).then(() => undefined),
  };

  const notify: HostApi["notify"] = {
    notify: (title, body) =>
      call(HOST_COMMANDS.hostNotifySend, { title, body }).then(() => undefined),
  };

  const clipboard: HostApi["clipboard"] = {
    readText: () => call(HOST_COMMANDS.hostClipboardReadText).then((v) => String(v ?? "")),
    writeText: (text) => call(HOST_COMMANDS.hostClipboardWriteText, { text }).then(() => undefined),
    readImage: () =>
      call(HOST_COMMANDS.hostClipboardReadImage).then((v) => (typeof v === "string" ? v : null)),
  };

  const opener: HostApi["opener"] = {
    openUrl: async (url) => {
      if (!/^(https?:|mailto:)/i.test(url)) {
        throw new HostError(
          HOST_ERROR_CODES.denied,
          `opener.openUrl only allows http/https/mailto`
        );
      }
      const mod = await import("@tauri-apps/plugin-opener");
      await mod.openUrl(url);
    },
    revealPath: async (path) => {
      const mod = await import("@tauri-apps/plugin-opener");
      await mod.revealItemInDir(path);
    },
  };

  const migration: HostApi["migration"] = {
    preflight: () => call(HOST_COMMANDS.v6Preflight).then(parseMaybeJson),
    dumpSled: () => call(HOST_COMMANDS.v6DumpSled).then(parseMaybeJson),
    collectFiles: () => call(HOST_COMMANDS.v6CollectFiles).then(parseMaybeJson),
    registerLs: (entries) => call(HOST_COMMANDS.v6RegisterLs, { entries }).then(parseMaybeJson),
    run: (force?: boolean) => call(HOST_COMMANDS.v6Run, defined({ force })).then(parseMaybeJson),
    verify: () => call(HOST_COMMANDS.v6Verify).then(parseMaybeJson),
    rollback: () => call(HOST_COMMANDS.v6Rollback).then(() => undefined),
    onProgress: (cb) =>
      listen<HostMigrationProgress>("migration://progress", (payload) => {
        cb(payload);
      }),
    onDone: (cb) =>
      listen<HostMigrationProgress>("migration://done", (payload) => {
        cb(payload);
      }),
  };

  const secrets: HostApi["secrets"] = {
    set: (refName, value) =>
      call(HOST_COMMANDS.secretsSet, { refName, value }).then(() => undefined),
    unset: (refName) => call(HOST_COMMANDS.secretsUnset, { refName }).then(() => undefined),
    listIds: () => call(HOST_COMMANDS.secretsListIds).then(asStringArray),
    describe: (refName) =>
      call(HOST_COMMANDS.secretsDescribe, { refName }).then((v) => {
        const r = asRecord(v);
        return {
          configured: r.configured === true,
          ...(typeof r.masked === "string" ? { masked: r.masked } : {}),
        };
      }),
  };

  return {
    fs,
    dialog,
    docs,
    window: windowApi,
    components,
    app,
    backup,
    voice,
    notify,
    clipboard,
    opener,
    migration,
    secrets,
  };
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}
