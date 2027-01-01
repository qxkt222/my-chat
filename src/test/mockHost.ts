// src/test/mockHost.ts — 宿主桥 PanelHostApi 的内存版 mock（W7-A 初版；W9-I 扩展 e2e）。
// 用途：面板单测 / 壳集成测试 / e2e 冒烟注入 `AppServices.host`（或经 narrowHostApi 收窄给 PanelHost）。
// 行为：
//   · fs：内存文件表（路径 `\` → `/` 归一）；readText/readBytes/writeText/writeBytes/list/stat/mkdir/remove/rename；
//   · window：openSecondary 记录到 openedSecondary（并回调 onOpenSecondary）、closeSelf 记录次数、置顶/迷你状态表；
//   · 其余命名空间记录调用到 calls（{api, method, args}）并返回确定值；不触碰 Tauri/真实磁盘/真机 %APPDATA%。
// 所有断言用的「可观察量」都是普通数组/Map，测试可直接读：calls / openedSecondary / notifications / openedUrls / ttss / restarts …

import type {
  ComponentProgress,
  HostFsStat,
  OpenSecondaryOptions,
  PanelHostApi,
  TtsOptions,
} from "@/host/types";

export interface MockHostCall {
  api: string;
  method: string;
  args: unknown[];
}

export interface MockHostOptions {
  /** 初始内存文件（`dir/name.txt` → 文本或字节）。 */
  files?: Record<string, string | Uint8Array>;
  /** `%APPDATA%\com.my-chat\v6` 的替身（缺省 "C:/mock/com.my-chat/v6"）。 */
  dataRoot?: string;
  /** `v6\files` 的替身（缺省 `${dataRoot}/files`）。 */
  filesRoot?: string;
  version?: string;
  logTail?: string;
  /** dialog.openFile 的返回值（缺省 ""，模拟取消）。 */
  openFileResult?: string;
  /** components.transcribe（whisper 转写）的返回值（缺省 ""）。 */
  transcribeResult?: string;
  /** components.whisperStatus 的返回值（缺省 { installed: false }）。 */
  whisperStatus?: unknown;
  /** docs.extractDocumentText 的返回值（缺省 ""）。 */
  extractedText?: string;
  /** docs.ocrImage 的返回值（缺省 ""）。 */
  ocrText?: string;
  /** 初始剪贴板图片（base64 PNG；缺省 null）。 */
  clipboardImage?: string | null;
  /** openSecondary 被调用时的同步回调（测试可在此断言/记录）。 */
  onOpenSecondary?: (opts: OpenSecondaryOptions) => void;
}

export interface MockHost {
  host: PanelHostApi;
  calls: MockHostCall[];
  files: Map<string, string | Uint8Array>;
  openedSecondary: OpenSecondaryOptions[];
  notifications: { title: string; body: string }[];
  openedUrls: string[];
  revealedPaths: string[];
  clipboard: { text: string; image: string | null };
  ttss: { text: string; opts: TtsOptions | undefined }[];
  windowState: {
    alwaysOnTop: Record<string, boolean>;
    mini: Record<string, boolean>;
    closed: number;
  };
  restarts: number;
  launchedInstallers: string[];
  installedComponents: string[];
  startedComponents: string[];
  backupCalls: MockHostCall[];
  migrationCalls: MockHostCall[];
  setFile(path: string, content: string | Uint8Array): void;
  getFile(path: string): string | Uint8Array | undefined;
  reset(): void;
}

const DEFAULT_DATA_ROOT = "C:/mock/com.my-chat/v6";

function norm(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/g, "");
}

function encodeText(data: Uint8Array): string {
  return new TextDecoder().decode(data);
}

function encodeBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function createMockHost(options: MockHostOptions = {}): MockHost {
  const dataRoot = norm(options.dataRoot ?? DEFAULT_DATA_ROOT);
  const filesRoot = norm(options.filesRoot ?? `${dataRoot}/files`);
  const version = options.version ?? "0.6.0";

  const calls: MockHostCall[] = [];
  const files = new Map<string, string | Uint8Array>();
  const openedSecondary: OpenSecondaryOptions[] = [];
  const notifications: { title: string; body: string }[] = [];
  const openedUrls: string[] = [];
  const revealedPaths: string[] = [];
  const clipboard = { text: "", image: (options.clipboardImage ?? null) as string | null };
  const ttss: { text: string; opts: TtsOptions | undefined }[] = [];
  const windowState: MockHost["windowState"] = {
    alwaysOnTop: {},
    mini: {},
    closed: 0,
  };
  const launchInstallers: string[] = [];
  const installedComponents: string[] = [];
  const startedComponents: string[] = [];
  const backupCalls: MockHostCall[] = [];
  const migrationCalls: MockHostCall[] = [];
  const progressListeners = new Set<(p: ComponentProgress) => void>();
  let restarts = 0;

  const record = (api: string, method: string, args: unknown[]): void => {
    calls.push({ api, method, args });
  };

  const setFile = (path: string, content: string | Uint8Array): void => {
    files.set(norm(path), content);
  };
  const getFile = (path: string): string | Uint8Array | undefined => files.get(norm(path));

  if (options.files !== undefined) {
    for (const [path, content] of Object.entries(options.files)) setFile(path, content);
  }

  const readText = async (path: string): Promise<string> => {
    record("fs", "readText", [path]);
    const key = norm(path);
    const hit = files.get(key);
    if (hit === undefined) throw new Error(`mockHost.fs: file not found: ${key}`);
    return typeof hit === "string" ? hit : encodeText(hit);
  };
  const readBytes = async (path: string): Promise<Uint8Array> => {
    record("fs", "readBytes", [path]);
    const key = norm(path);
    const hit = files.get(key);
    if (hit === undefined) throw new Error(`mockHost.fs: file not found: ${key}`);
    return typeof hit === "string" ? encodeBytes(hit) : hit;
  };
  const writeText = async (path: string, content: string): Promise<void> => {
    record("fs", "writeText", [path, content]);
    files.set(norm(path), content);
  };
  const writeBytes = async (path: string, data: Uint8Array): Promise<void> => {
    record("fs", "writeBytes", [path, data.byteLength]);
    files.set(norm(path), data);
  };
  const list = async (path: string): Promise<string[]> => {
    record("fs", "list", [path]);
    const dir = norm(path);
    const prefix = dir === "" ? "" : `${dir}/`;
    const names = new Set<string>();
    for (const key of files.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const head = rest.split("/")[0];
      if (head !== undefined && head !== "") names.add(head);
    }
    return [...names].sort();
  };
  const stat = async (path: string): Promise<HostFsStat> => {
    record("fs", "stat", [path]);
    const key = norm(path);
    const hit = files.get(key);
    if (hit !== undefined) {
      return {
        exists: true,
        isFile: true,
        isDir: false,
        size: typeof hit === "string" ? encodeBytes(hit).byteLength : hit.byteLength,
        modifiedMs: Date.now(),
      };
    }
    const prefix = `${key}/`;
    let isDir = false;
    for (const k of files.keys()) {
      if (k.startsWith(prefix)) {
        isDir = true;
        break;
      }
    }
    if (key === filesRoot || key === dataRoot) isDir = true;
    return { exists: isDir, isFile: false, isDir, size: 0, modifiedMs: isDir ? Date.now() : null };
  };
  const mkdir = async (path: string): Promise<void> => {
    record("fs", "mkdir", [path]);
  };
  const remove = async (path: string): Promise<void> => {
    record("fs", "remove", [path]);
    const key = norm(path);
    files.delete(key);
    for (const k of [...files.keys()]) {
      if (k.startsWith(`${key}/`)) files.delete(k);
    }
  };
  const rename = async (from: string, to: string): Promise<void> => {
    record("fs", "rename", [from, to]);
    const src = norm(from);
    const dst = norm(to);
    for (const [k, v] of [...files.entries()]) {
      if (k === src) {
        files.delete(k);
        files.set(dst, v);
      } else if (k.startsWith(`${src}/`)) {
        files.delete(k);
        files.set(`${dst}${k.slice(src.length)}`, v);
      }
    }
  };

  const host: PanelHostApi = {
    fs: {
      readText,
      readBytes,
      writeText,
      writeBytes,
      list,
      stat,
      mkdir,
      remove,
      rename,
      dataRoot: async () => {
        record("fs", "dataRoot", []);
        return dataRoot;
      },
      filesRoot: async () => {
        record("fs", "filesRoot", []);
        return filesRoot;
      },
    },
    dialog: {
      openFile: async (opts) => {
        record("dialog", "openFile", [opts]);
        return options.openFileResult ?? "";
      },
    },
    docs: {
      extractDocumentText: async (path) => {
        record("docs", "extractDocumentText", [path]);
        return options.extractedText ?? "";
      },
      ocrImage: async (path) => {
        record("docs", "ocrImage", [path]);
        return options.ocrText ?? "";
      },
    },
    window: {
      openSecondary: async (opts) => {
        record("window", "openSecondary", [opts]);
        openedSecondary.push(opts);
        options.onOpenSecondary?.(opts);
      },
      closeSelf: async () => {
        record("window", "closeSelf", []);
        windowState.closed += 1;
      },
      setAlwaysOnTop: async (label, alwaysOnTop) => {
        record("window", "setAlwaysOnTop", [label, alwaysOnTop]);
        windowState.alwaysOnTop[label] = alwaysOnTop;
      },
      setMiniMode: async (label, enabled) => {
        record("window", "setMiniMode", [label, enabled]);
        windowState.mini[label] = enabled;
      },
    },
    components: {
      status: async () => {
        record("components", "status", []);
        return {
          llama: { installed: false, running: false },
          sdcpp: { installed: false, running: false },
          whisper: { installed: false },
          tessdata: { installed: false },
          ffmpeg: { installed: false },
        };
      },
      bundledRuntimes: async () => {
        record("components", "bundledRuntimes", []);
        return {};
      },
      install: async (id, opts) => {
        record("components", "install", [id, opts]);
        installedComponents.push(String(id));
        for (const cb of [...progressListeners]) cb({ id: String(id), percent: 100 });
      },
      ensureOcrData: async () => {
        record("components", "ensureOcrData", []);
      },
      start: async (id, cfg) => {
        record("components", "start", [id, cfg]);
        startedComponents.push(id);
        return { ok: true, id };
      },
      stop: async (id) => {
        record("components", "stop", [id]);
        const idx = startedComponents.indexOf(id);
        if (idx >= 0) startedComponents.splice(idx, 1);
      },
      onProgress: async (cb) => {
        record("components", "onProgress", []);
        progressListeners.add(cb);
        return () => {
          progressListeners.delete(cb);
        };
      },
      transcribe: async (audioPath) => {
        record("components", "transcribe", [audioPath]);
        return options.transcribeResult ?? "";
      },
      whisperStatus: async () => {
        record("components", "whisperStatus", []);
        return options.whisperStatus ?? { installed: false };
      },
      whisperDownloadModel: async (size) => {
        record("components", "whisperDownloadModel", [size]);
      },
      whisperCancel: async () => {
        record("components", "whisperCancel", []);
      },
    },
    app: {
      version: async () => {
        record("app", "version", []);
        return version;
      },
      appDir: async () => {
        record("app", "appDir", []);
        return dataRoot.replace(/\/v6$/, "");
      },
      restart: async () => {
        record("app", "restart", []);
        restarts += 1;
      },
      bundleBreakdown: async () => {
        record("app", "bundleBreakdown", []);
        return "";
      },
      logTail: async (file, maxBytes) => {
        record("app", "logTail", [file, maxBytes]);
        return options.logTail ?? "";
      },
      checkUpdate: async (manifestUrl) => {
        record("app", "checkUpdate", [manifestUrl]);
        return "";
      },
      downloadUpdate: async (url, dest, expectedSha256) => {
        record("app", "downloadUpdate", [url, dest, expectedSha256]);
        return dest;
      },
      launchInstaller: async (path) => {
        record("app", "launchInstaller", [path]);
        launchInstallers.push(path);
      },
      applyIncrementalUpdate: async (manifestUrl) => {
        record("app", "applyIncrementalUpdate", [manifestUrl]);
      },
    },
    backup: {
      create: async (destDir) => {
        backupCalls.push({ api: "backup", method: "create", args: [destDir] });
        record("backup", "create", [destDir]);
      },
      list: async (destDir) => {
        backupCalls.push({ api: "backup", method: "list", args: [destDir] });
        record("backup", "list", [destDir]);
        return [];
      },
      restore: async (backupDir) => {
        backupCalls.push({ api: "backup", method: "restore", args: [backupDir] });
        record("backup", "restore", [backupDir]);
      },
      remove: async (backupDir) => {
        backupCalls.push({ api: "backup", method: "remove", args: [backupDir] });
        record("backup", "remove", [backupDir]);
      },
      webdavUpload: async (url, username, password, filePath) => {
        backupCalls.push({
          api: "backup",
          method: "webdavUpload",
          args: [url, username, password, filePath],
        });
        record("backup", "webdavUpload", [url, filePath]);
        return null;
      },
      webdavList: async (url, username, password) => {
        backupCalls.push({ api: "backup", method: "webdavList", args: [url, username, password] });
        record("backup", "webdavList", [url]);
        return null;
      },
      webdavDownload: async (url, username, password, name) => {
        backupCalls.push({
          api: "backup",
          method: "webdavDownload",
          args: [url, username, password, name],
        });
        record("backup", "webdavDownload", [url, name]);
      },
    },
    voice: {
      ttsSpeak: async (text, opts) => {
        record("voice", "ttsSpeak", [text, opts]);
        ttss.push({ text, opts });
      },
    },
    notify: {
      notify: async (title, body) => {
        record("notify", "notify", [title, body]);
        notifications.push({ title, body });
      },
    },
    clipboard: {
      readText: async () => {
        record("clipboard", "readText", []);
        return clipboard.text;
      },
      writeText: async (text) => {
        record("clipboard", "writeText", [text]);
        clipboard.text = text;
      },
      readImage: async () => {
        record("clipboard", "readImage", []);
        return clipboard.image;
      },
    },
    opener: {
      openUrl: async (url) => {
        record("opener", "openUrl", [url]);
        openedUrls.push(url);
      },
      revealPath: async (path) => {
        record("opener", "revealPath", [path]);
        revealedPaths.push(path);
      },
    },
    migration: {
      preflight: async () => {
        migrationCalls.push({ api: "migration", method: "preflight", args: [] });
        record("migration", "preflight", []);
        return { ok: true };
      },
      dumpSled: async () => {
        migrationCalls.push({ api: "migration", method: "dumpSled", args: [] });
        record("migration", "dumpSled", []);
        return { ok: true };
      },
      collectFiles: async () => {
        migrationCalls.push({ api: "migration", method: "collectFiles", args: [] });
        record("migration", "collectFiles", []);
        return { ok: true };
      },
      registerLs: async (entries) => {
        migrationCalls.push({ api: "migration", method: "registerLs", args: [entries] });
        record("migration", "registerLs", [entries]);
        return { ok: true, registered: Array.isArray(entries) ? entries.length : 0 };
      },
      run: async () => {
        migrationCalls.push({ api: "migration", method: "run", args: [] });
        record("migration", "run", []);
        return { ok: true };
      },
      verify: async () => {
        migrationCalls.push({ api: "migration", method: "verify", args: [] });
        record("migration", "verify", []);
        return { ok: true };
      },
      rollback: async () => {
        migrationCalls.push({ api: "migration", method: "rollback", args: [] });
        record("migration", "rollback", []);
      },
      onProgress: async (cb) => {
        record("migration", "onProgress", [cb]);
        return () => undefined;
      },
      onDone: async (cb) => {
        record("migration", "onDone", [cb]);
        return () => undefined;
      },
    },
  };

  return {
    host,
    calls,
    files,
    openedSecondary,
    notifications,
    openedUrls,
    revealedPaths,
    clipboard,
    ttss,
    windowState,
    get restarts() {
      return restarts;
    },
    launchedInstallers: launchInstallers,
    installedComponents,
    startedComponents,
    backupCalls,
    migrationCalls,
    setFile,
    getFile,
    reset() {
      calls.length = 0;
      files.clear();
      openedSecondary.length = 0;
      notifications.length = 0;
      openedUrls.length = 0;
      revealedPaths.length = 0;
      clipboard.text = "";
      clipboard.image = (options.clipboardImage ?? null) as string | null;
      ttss.length = 0;
      windowState.alwaysOnTop = {};
      windowState.mini = {};
      windowState.closed = 0;
      restarts = 0;
      launchInstallers.length = 0;
      installedComponents.length = 0;
      startedComponents.length = 0;
      backupCalls.length = 0;
      migrationCalls.length = 0;
      progressListeners.clear();
    },
  };
}
