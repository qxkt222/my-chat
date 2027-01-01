// host/narrow.ts — 按面板能力令牌收窄宿主桥（FC-02 / FC-03：内置面板 = builtin 全量；插件面板按 manifest.permissions）。
// 未声明的命名空间/子能力调用即抛 HostError(host/denied, capability)，不触达 Tauri。

import { HostError, HOST_ERROR_CODES } from "./tauri";
import type {
  HostApi,
  HostBackupApi,
  HostComponentsApi,
  HostDialogApi,
  HostDocsApi,
  HostFsApi,
  HostMigrationApi,
  HostOpenerApi,
  HostVoiceApi,
  HostWindowApi,
  HostAppApi,
  HostClipboardApi,
  HostNotifyApi,
  PanelHostApi,
} from "./types";

/** 面板能力令牌集合；`"builtin"` 表示内置面板（视为全量，含 host:backup）。 */
export type PanelCapabilities = readonly string[] | "builtin";

function denied(capability: string): HostError {
  return new HostError(
    HOST_ERROR_CODES.denied,
    `host capability denied: ${capability}`,
    capability
  );
}

function allowBuiltin(full: HostApi | PanelHostApi): PanelHostApi {
  const {
    fs,
    dialog,
    docs,
    window: win,
    components,
    app,
    backup,
    voice,
    notify,
    clipboard,
    opener,
    migration,
  } = full;
  return {
    fs,
    dialog,
    docs,
    window: win,
    components,
    app,
    backup,
    voice,
    notify,
    clipboard,
    opener,
    migration,
  };
}

function deniedAll<T extends object>(names: readonly (keyof T)[], capability: string): T {
  const out: Record<string, unknown> = {};
  for (const name of names) {
    out[String(name)] = () => Promise.reject(denied(capability));
  }
  return out as T;
}

const FS_METHODS: readonly (keyof HostFsApi)[] = [
  "readText",
  "readBytes",
  "writeText",
  "writeBytes",
  "list",
  "stat",
  "mkdir",
  "remove",
  "rename",
];
const DIALOG_METHODS: readonly (keyof HostDialogApi)[] = ["openFile"];
const DOCS_METHODS: readonly (keyof HostDocsApi)[] = ["extractDocumentText", "ocrImage"];
const WINDOW_METHODS: readonly (keyof HostWindowApi)[] = [
  "openSecondary",
  "closeSelf",
  "setAlwaysOnTop",
  "setMiniMode",
];
const COMPONENTS_METHODS: readonly (keyof HostComponentsApi)[] = [
  "status",
  "bundledRuntimes",
  "install",
  "ensureOcrData",
  "start",
  "stop",
  "onProgress",
  "transcribe",
  "whisperStatus",
  "whisperDownloadModel",
  "whisperCancel",
];
const APP_METHODS: readonly (keyof HostAppApi)[] = [
  "version",
  "appDir",
  "restart",
  "bundleBreakdown",
  "logTail",
  "checkUpdate",
  "downloadUpdate",
  "launchInstaller",
  "applyIncrementalUpdate",
];
const BACKUP_METHODS: readonly (keyof HostBackupApi)[] = [
  "create",
  "list",
  "restore",
  "remove",
  "webdavUpload",
  "webdavList",
  "webdavDownload",
];
const VOICE_METHODS: readonly (keyof HostVoiceApi)[] = ["ttsSpeak"];
const NOTIFY_METHODS: readonly (keyof HostNotifyApi)[] = ["notify"];
const CLIPBOARD_METHODS: readonly (keyof HostClipboardApi)[] = [
  "readText",
  "writeText",
  "readImage",
];
const OPENER_METHODS: readonly (keyof HostOpenerApi)[] = ["openUrl", "revealPath"];
const MIGRATION_METHODS: readonly (keyof HostMigrationApi)[] = [
  "preflight",
  "dumpSled",
  "collectFiles",
  "registerLs",
  "run",
  "verify",
  "rollback",
  "onProgress",
  "onDone",
];

/** 是否位于某目录内（规范化后前缀匹配；拒绝 `..`）。 */
export function isWithinDirectory(path: string, dir: string): boolean {
  const norm = (s: string): string => s.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const segments = path.replace(/\//g, "\\").split("\\");
  if (segments.includes("..")) return false;
  const p = norm(path);
  const d = norm(dir);
  return p === d || p.startsWith(`${d}\\`);
}

/** 主机侧路径分隔符（与 filesRoot 一致）。 */
function separatorOf(root: string): string {
  return root.includes("\\") ? "\\" : "/";
}

/**
 * 收窄宿主桥。`capabilities === "builtin"` 返回全量（不含 secrets）。
 * 令牌：host:fs:appdata/<sub> | host:dialog | host:window | host:clipboard | host:opener | host:notify |
 *       host:components | host:app | host:voice | host:backup。
 * `host.docs` 与 `host.migration` 不在能力词表内：仅 builtin（内置面板）可用，令牌列表一律拒绝。
 */
export function narrowHostApi(
  full: HostApi | PanelHostApi,
  capabilities: PanelCapabilities
): PanelHostApi {
  if (capabilities === "builtin") return allowBuiltin(full as HostApi);
  const caps = new Set(capabilities);
  const has = (token: string): boolean => caps.has(token);

  // ── fs：host:fs:appdata/<sub> 子树（相对路径自动前缀；绝对路径必须落在子树内）──
  const subs = [...caps]
    .filter((c) => c.startsWith("host:fs:appdata/"))
    .map((c) => c.slice("host:fs:appdata/".length))
    .filter((s) => s.length > 0 && !s.includes(".."));
  let fs: HostFsApi;
  if (subs.length === 0) {
    fs = deniedAll<HostFsApi>(FS_METHODS, "host:fs:appdata/<sub>");
  } else {
    const resolve = async (path: string): Promise<string> => {
      const root = await full.fs.filesRoot();
      const sep = separatorOf(root);
      const normalized = path.replace(/\//g, sep);
      const isAbsolute =
        /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\") || path.startsWith("/");
      let candidate: string;
      if (isAbsolute) {
        candidate = normalized;
      } else {
        const sub = subs[0] ?? "";
        if (path.split(/[\\/]/).includes("..")) throw denied("host:fs:appdata/<sub>");
        candidate = [
          root.replace(/[\\/]+$/, ""),
          sub,
          path.replace(/^[\\/]+/, "").replace(/\//g, sep),
        ]
          .filter((part) => part !== "")
          .join(sep);
      }
      const inside = subs.some((sub) => isWithinDirectory(candidate, [root, sub].join(sep)));
      if (!inside) throw denied(`host:fs:appdata/${subs.join("|")}`);
      return candidate;
    };
    fs = {
      readText: async (p) => full.fs.readText(await resolve(p)),
      readBytes: async (p) => full.fs.readBytes(await resolve(p)),
      writeText: async (p, c) => full.fs.writeText(await resolve(p), c),
      writeBytes: async (p, d) => full.fs.writeBytes(await resolve(p), d),
      list: async (p) => full.fs.list(await resolve(p)),
      stat: async (p) => full.fs.stat(await resolve(p)),
      mkdir: async (p) => full.fs.mkdir(await resolve(p)),
      remove: async (p) => full.fs.remove(await resolve(p)),
      rename: async (from, to) => full.fs.rename(await resolve(from), await resolve(to)),
      dataRoot: () => full.fs.dataRoot(),
      filesRoot: () => full.fs.filesRoot(),
    };
  }

  const dialog = has("host:dialog")
    ? full.dialog
    : deniedAll<HostDialogApi>(DIALOG_METHODS, "host:dialog");
  const win = has("host:window")
    ? full.window
    : deniedAll<HostWindowApi>(WINDOW_METHODS, "host:window");
  const components = has("host:components")
    ? full.components
    : deniedAll<HostComponentsApi>(COMPONENTS_METHODS, "host:components");
  const app = has("host:app") ? full.app : deniedAll<HostAppApi>(APP_METHODS, "host:app");
  const backup = has("host:backup")
    ? full.backup
    : deniedAll<HostBackupApi>(BACKUP_METHODS, "host:backup");
  const voice = has("host:voice")
    ? full.voice
    : deniedAll<HostVoiceApi>(VOICE_METHODS, "host:voice");
  const notify = has("host:notify")
    ? full.notify
    : deniedAll<HostNotifyApi>(NOTIFY_METHODS, "host:notify");
  const clipboard = has("host:clipboard")
    ? full.clipboard
    : deniedAll<HostClipboardApi>(CLIPBOARD_METHODS, "host:clipboard");
  const opener = has("host:opener")
    ? full.opener
    : deniedAll<HostOpenerApi>(OPENER_METHODS, "host:opener");
  // docs（extract_document_text / ocr_image）与 migration 不在面板能力词表内：仅内置面板（builtin）可用。
  // 不挂在 host:dialog 下：docs 可读出应用数据目录内文本（txt/md/json/csv/log），仅获对话框权限的插件
  // 不应顺带获得读能力；也不新增 host:docs 令牌（涉及插件词表，不在 host 层改动范围）。
  const docs = deniedAll<HostDocsApi>(DOCS_METHODS, "builtin");
  // migration 不在面板能力词表内：仅内置面板（builtin）可用。
  const migration = deniedAll<HostMigrationApi>(MIGRATION_METHODS, "builtin");

  return {
    fs,
    dialog,
    docs,
    window: win,
    components,
    app,
    backup,
    voice,
    notify,
    clipboard,
    opener,
    migration,
  };
}
