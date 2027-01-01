// plugins/v2/archive.ts — `.mychat-plugin` 单文件 zip 导入导出（旧 src/plugins/plugin-archive.ts 移植，0.6.0 新壳适配）。
//
// 口径（03 §5.3 / plugins-ecosystem-contract §5.1 / FREEZE FC-05）：
//   · 限额：zip 解压 ≤200 文件 / 单文件 ≤2MB / 总量 ≤5MB（src/lib/zip.ts，路径逃逸由 zip 层拒）；
//     导出递归 ≤4 层 / ≤100 文件 / ≤5MB；
//   · 导出：仅 user v2 插件 → `<filesRoot>/exports/<id>-<version>.mychat-plugin`；
//   · 导入：读 zip 字节 → unzip → 根定位（根 manifest.json 或唯一顶层目录剥前缀）→ validateUserPluginManifest
//     → 入口在包内 → 路径白名单（manifest.json / entry / 根层文件 / assets/**）→ 冲突检查（内置 id/面板 id/已存在）
//     → 写 `<filesRoot>/plugins/<id>/`（失败 remove 兜底）。
//   · 文件面经 host.fs（`v6\files` 子树）；测试用 createMockHost 的内存文件系统。

import type { HostFsStat } from "@/host/types";
import { unzip, zipFiles, type ZipEntryInput } from "@/lib/zip";
import { BUILTIN_PANEL_IDS } from "@/panels/loaders";
import { PLUGIN_ID_RE, validateUserPluginManifest, type UserPluginManifest } from "./manifest";

export const V2_ARCHIVE_EXT = "mychat-plugin";

/** `.mychat-plugin` 解压限额（冻结；与 lib/zip 默认一致）。 */
export const PLUGIN_ARCHIVE_LIMITS = {
  maxFiles: 200,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 5 * 1024 * 1024,
} as const;

export const EXPORT_LIMITS = {
  maxDepth: 4,
  maxFiles: 100,
  maxTotalBytes: 5 * 1024 * 1024,
} as const;

const SAFE_FILE_RE = /^[A-Za-z0-9._/-]+$/;
const EXPORT_VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;
const FALLBACK_VERSION = "0.0.0";

/** 文件面子集（= PanelHostApi["fs"] 的结构子集；测试可注入）。 */
export interface ArchiveFs {
  list(path: string): Promise<string[]>;
  stat(path: string): Promise<HostFsStat>;
  readBytes(path: string): Promise<Uint8Array>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export type ExportPluginResult = { ok: true; path: string } | { ok: false; error: string };
export type ImportPluginResult =
  | { ok: true; id: string; manifest: UserPluginManifest; files: number; bytes: number }
  | { ok: false; error: string; code?: "ZIP_TOO_LARGE" | "SCHEMA_TOO_NEW" | "EXISTS" | "INVALID" };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function trimTrailing(dir: string): string {
  return dir.replace(/[\\/]+$/, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStat(value: unknown): value is HostFsStat {
  return (
    isRecord(value) && typeof value["isDir"] === "boolean" && typeof value["isFile"] === "boolean"
  );
}

/** 分块 base64 编码（0x8000 步长，避免 fromCharCode 参数过多栈溢出）。 */
export function encodeBase64(data: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < data.length; i += CHUNK) {
    const slice = data.subarray(i, i + CHUNK);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** base64 → 字节（忽略空白）。 */
export function decodeBase64(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i) & 0xff;
  return out;
}

// ── 导出 ─────────────────────────────────────────────────────

interface CollectState {
  count: number;
  total: number;
}

async function collectDirFiles(
  fs: ArchiveFs,
  dir: string,
  rel: string,
  depth: number,
  out: ZipEntryInput[],
  state: CollectState
): Promise<void> {
  if (depth > EXPORT_LIMITS.maxDepth) {
    throw new Error(`插件目录层级过深（最多 ${EXPORT_LIMITS.maxDepth} 层）`);
  }
  const names = await fs.list(dir);
  const sorted = [...names].sort();
  for (const name of sorted) {
    const childRel = rel === "" ? name : `${rel}/${name}`;
    const childAbs = `${dir}/${name}`;
    let isDir = false;
    try {
      const st = await fs.stat(childAbs);
      isDir = isStat(st) && st.isDir;
    } catch {
      isDir = false;
    }
    if (isDir) {
      await collectDirFiles(fs, childAbs, childRel, depth + 1, out, state);
      continue;
    }
    if (state.count >= EXPORT_LIMITS.maxFiles) {
      throw new Error(`插件文件数超过上限（最多 ${EXPORT_LIMITS.maxFiles} 个）`);
    }
    const data = await fs.readBytes(childAbs);
    state.total += data.length;
    if (state.total > EXPORT_LIMITS.maxTotalBytes) {
      throw new Error(`插件总大小超过上限（最多 ${EXPORT_LIMITS.maxTotalBytes / 1024 / 1024}MB）`);
    }
    state.count += 1;
    out.push({ name: childRel, data });
  }
}

/**
 * 导出 user v2 插件为 `<filesRoot>/exports/<id>-<version>.mychat-plugin`。
 * 仅 `source === "user"` 可导出；目录不存在（无文件）→ 错误。
 */
export async function exportUserPluginArchive(
  fs: ArchiveFs,
  filesRoot: string,
  input: { id: string; version: string; source?: string }
): Promise<ExportPluginResult> {
  if (input.source !== undefined && input.source !== "user") {
    return { ok: false, error: "仅支持导出用户插件" };
  }
  if (!PLUGIN_ID_RE.test(input.id)) {
    return { ok: false, error: "插件 id 非法，无法导出" };
  }
  try {
    const root = trimTrailing(filesRoot);
    const srcDir = `${root}/plugins/${input.id}`;
    const st = await fs.stat(srcDir);
    if (!isStat(st) || !st.exists) return { ok: false, error: `插件目录不存在：${input.id}` };
    const files: ZipEntryInput[] = [];
    await collectDirFiles(fs, srcDir, "", 0, files, { count: 0, total: 0 });
    if (files.length === 0) return { ok: false, error: `插件目录为空：${input.id}` };
    const bytes = await zipFiles(files, { deflate: true });
    try {
      await fs.mkdir(`${root}/exports`);
    } catch {
      // 目录可能已存在；写文件失败会在下面捕获
    }
    const safeVersion = EXPORT_VERSION_RE.test(input.version) ? input.version : FALLBACK_VERSION;
    const path = `${root}/exports/${input.id}-${safeVersion}.${V2_ARCHIVE_EXT}`;
    await fs.writeBytes(path, bytes);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

// ── 导入 ─────────────────────────────────────────────────────

/** 根定位：根层有 manifest.json 直接用；否则若所有条目共享单一顶层目录则剥前缀。 */
export function normalizeZipRoot(files: Map<string, Uint8Array>): Map<string, Uint8Array> | null {
  if (files.has("manifest.json")) return files;
  let prefix: string | null = null;
  const stripped = new Map<string, Uint8Array>();
  for (const [name, data] of files) {
    const slash = name.indexOf("/");
    if (slash <= 0) return null;
    const top = name.slice(0, slash);
    if (prefix === null) prefix = top;
    else if (prefix !== top) return null;
    const rest = name.slice(slash + 1);
    if (!rest) continue;
    stripped.set(rest, data);
  }
  if (prefix === null || !stripped.has("manifest.json")) return null;
  return stripped;
}

/** 包内文件路径白名单：manifest.json、manifest.entry、根层文件、assets/**。 */
export function isAllowedArchiveFile(
  name: string,
  manifest: Pick<UserPluginManifest, "entry">
): boolean {
  if (name === "manifest.json" || name === manifest.entry) return true;
  if (!SAFE_FILE_RE.test(name)) return false;
  if (name.startsWith("/") || name.includes("\\")) return false;
  const segments = name.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
  if (segments.length === 1) return true;
  return segments[0] === "assets";
}

export interface ImportPluginOptions {
  /** 已注册的插件/面板 id（内置 27 面板默认并入；冲突拒绝）。 */
  existingPluginIds?: Iterable<string>;
  existingPanelIds?: Iterable<string>;
  builtinPanelIds?: readonly string[];
}

/**
 * 导入 `.mychat-plugin` zip（源路径 → 字节经 fs.readBytes）到 `<filesRoot>/plugins/<id>/`。
 * 任何失败返回 `{ ok: false, error, code? }`；写盘失败 remove 兜底。
 */
export async function importUserPluginArchive(
  fs: ArchiveFs,
  filesRoot: string,
  sourcePath: string,
  opts: ImportPluginOptions = {}
): Promise<ImportPluginResult> {
  try {
    const bytes = await fs.readBytes(sourcePath);
    let rawFiles: Map<string, Uint8Array>;
    try {
      rawFiles = await unzip(bytes, PLUGIN_ARCHIVE_LIMITS);
    } catch (err) {
      const message = errorMessage(err);
      const tooLarge = message.includes("超过上限") || message.includes("过大");
      return {
        ok: false,
        error: `插件包不合法：${message}`,
        code: tooLarge ? "ZIP_TOO_LARGE" : "INVALID",
      };
    }
    const files = normalizeZipRoot(rawFiles);
    if (!files) return { ok: false, error: "压缩包缺少 manifest.json", code: "INVALID" };

    const manifestBytes = files.get("manifest.json");
    if (!manifestBytes) return { ok: false, error: "压缩包缺少 manifest.json", code: "INVALID" };
    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    } catch {
      return { ok: false, error: "manifest.json 不是合法 JSON", code: "INVALID" };
    }

    const builtinIds = new Set<string>(opts.builtinPanelIds ?? BUILTIN_PANEL_IDS);
    const existingPlugins = new Set<string>(opts.existingPluginIds ?? []);
    const existingPanels = new Set<string>(opts.existingPanelIds ?? []);

    const validation = validateUserPluginManifest(rawManifest, {
      registeredPanelIds: [...builtinIds, ...existingPanels],
    });
    if (!validation.ok) {
      return {
        ok: false,
        error: validation.errors.join("；"),
        code: validation.code === "SCHEMA_TOO_NEW" ? "SCHEMA_TOO_NEW" : "INVALID",
      };
    }
    const manifest = validation.manifest;
    const panelId = manifest.panel?.id ?? manifest.id;
    if (builtinIds.has(manifest.id))
      return { ok: false, error: "与内置插件 id 冲突", code: "EXISTS" };
    if (builtinIds.has(panelId)) {
      return { ok: false, error: "插件 panel.id 与内置面板冲突", code: "EXISTS" };
    }
    if (existingPlugins.has(manifest.id) || existingPlugins.has(panelId)) {
      return { ok: false, error: `插件 ${manifest.id} 已存在，请先删除`, code: "EXISTS" };
    }
    if (existingPanels.has(panelId) || existingPanels.has(manifest.id)) {
      return { ok: false, error: `插件 panel.id 与已存在面板冲突：${panelId}`, code: "EXISTS" };
    }

    if (!files.has(manifest.entry)) {
      return { ok: false, error: `压缩包缺少入口文件：${manifest.entry}`, code: "INVALID" };
    }

    const entries: Array<[string, Uint8Array]> = [];
    let totalBytes = 0;
    for (const [name, data] of files) {
      if (name.endsWith("/")) continue;
      if (!isAllowedArchiveFile(name, manifest)) {
        return { ok: false, error: `压缩包含不允许的路径：${name}`, code: "INVALID" };
      }
      totalBytes += data.length;
      entries.push([name, data]);
    }
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

    const root = trimTrailing(filesRoot);
    const pluginsDir = `${root}/plugins`;
    const pluginDir = `${pluginsDir}/${manifest.id}`;
    let dirCreated = false;
    try {
      await fs.mkdir(pluginDir);
      dirCreated = true;
      for (const [name, data] of entries) {
        const abs = `${pluginDir}/${name}`;
        const parent = abs.slice(0, abs.lastIndexOf("/"));
        if (parent !== pluginDir) {
          try {
            await fs.mkdir(parent);
          } catch {
            // 目录可能已存在
          }
        }
        await fs.writeBytes(abs, data);
      }
      return { ok: true, id: manifest.id, manifest, files: entries.length, bytes: totalBytes };
    } catch (err) {
      if (dirCreated) {
        try {
          await fs.remove(pluginDir);
        } catch {
          // 兜底清理失败忽略
        }
      }
      return { ok: false, error: errorMessage(err), code: "INVALID" };
    }
  } catch (err) {
    return { ok: false, error: errorMessage(err), code: "INVALID" };
  }
}
