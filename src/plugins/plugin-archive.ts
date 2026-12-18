// plugins/plugin-archive.ts — 用户插件 .mychat-plugin 单文件 zip 导入导出（契约 §5.1）
//
// 模块与游戏包（src/games/user-games.ts）保持一致口径：
//   · 导出：仅 source === "user" 的插件；递归读 <app_data>/plugins/<id>/ → zipFiles(deflate)
//     → base64 → <app_data>/exports/<id>-<version>.mychat-plugin；
//   · 导入：readFileBytes → 解码 → unzip（路径逃逸/超限由 zip 层拒绝）→ 根定位
//     （根 manifest.json 或唯一顶层目录）→ validateUserPluginManifest → 路径白名单
//     → 落盘 <app_data>/plugins/<id>/；失败 deleteItem 兜底，错误透传 Rust 文案。
//
// 不新增 Rust 命令：只用既有 fs IPC（getAppDir/listDir/readFileBytes/writeFileBytes/
// createDir/deleteItem）与前端 zip。

import {
  createDir,
  deleteItem,
  getAppDir,
  listDir,
  readFileBytes,
  writeFileBytes,
} from "@/lib/ipc/fs";
import { unzip, zipFiles, type ZipEntryInput } from "@/lib/zip";
import { ROUTES } from "@/router/routes";
import { PLUGIN_ID_RE } from "./manifest";
import { getPlugin, listPanelPlugins, listPlugins } from "./registry";
import { validateUserPluginManifest, type UserPluginManifest } from "./user-runtime";

export const PLUGIN_ARCHIVE_EXT = "mychat-plugin";

const MAX_DEPTH = 4;
const MAX_FILES = 100;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const UNZIP_LIMITS = {
  maxFiles: 200,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 5 * 1024 * 1024,
};
const SAFE_FILE_RE = /^[A-Za-z0-9._/-]+$/;
/** 导出文件名用的安全 version 正则（与 manifest 校验口径一致，禁止路径分隔符）。 */
const EXPORT_VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;
const FALLBACK_VERSION = "0.0.0";

export type ExportPluginResult = { ok: true; path: string } | { ok: false; error: string };
export type ImportPluginResult = { ok: true; id: string } | { ok: false; error: string };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function stripTrailingSlash(dir: string): string {
  return dir.replace(/[\\/]+$/, "");
}

/** 分块 base64 编码（0x8000 步长，避免 fromCharCode 参数过多栈溢出）。 */
function encodeBase64(data: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < data.length; i += CHUNK) {
    const slice = data.subarray(i, i + CHUNK);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** base64 → 字节（忽略空白）。 */
function decodeBase64(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i) & 0xff;
  }
  return out;
}

// ── 导出 ─────────────────────────────────────────────────

interface CollectState {
  count: number;
  total: number;
}

/**
 * 递归读目录：listDir 成功视为子目录继续下钻；失败视为文件 → readFileBytes。
 * 相对路径统一用 `/`；深度 ≤ MAX_DEPTH、文件数 ≤ MAX_FILES、总字节 ≤ MAX_TOTAL_BYTES。
 */
async function collectDirFiles(
  dir: string,
  rel: string,
  depth: number,
  out: ZipEntryInput[],
  state: CollectState
): Promise<void> {
  if (depth > MAX_DEPTH) {
    throw new Error(`插件目录层级过深（最多 ${MAX_DEPTH} 层）`);
  }
  const names = await listDir(dir);
  const sorted = [...names].sort();
  for (const name of sorted) {
    const childRel = rel === "" ? name : `${rel}/${name}`;
    const childAbs = `${dir}/${name}`;
    let sub: string[] | null = null;
    try {
      sub = await listDir(childAbs);
    } catch {
      sub = null;
    }
    if (sub !== null) {
      await collectDirFiles(childAbs, childRel, depth + 1, out, state);
      continue;
    }
    if (state.count >= MAX_FILES) {
      throw new Error(`插件文件数超过上限（最多 ${MAX_FILES} 个）`);
    }
    const data = decodeBase64(await readFileBytes(childAbs));
    state.total += data.length;
    if (state.total > MAX_TOTAL_BYTES) {
      throw new Error(`插件总大小超过上限（最多 ${MAX_TOTAL_BYTES / 1024 / 1024}MB）`);
    }
    state.count += 1;
    out.push({ name: childRel, data });
  }
}

/**
 * 导出用户插件为 `<app_data>/exports/<id>-<version>.mychat-plugin`。
 * 仅 source === "user" 可导出；非用户插件返回错误。
 */
export async function exportUserPlugin(id: string): Promise<ExportPluginResult> {
  const plugin = getPlugin(id);
  if (!plugin || plugin.source !== "user") {
    return { ok: false, error: "仅支持导出用户插件" };
  }
  if (!PLUGIN_ID_RE.test(id)) {
    return { ok: false, error: "插件 id 非法，无法导出" };
  }
  try {
    const appDir = stripTrailingSlash(await getAppDir());
    const srcDir = `${appDir}/plugins/${id}`;
    const files: ZipEntryInput[] = [];
    await collectDirFiles(srcDir, "", 0, files, { count: 0, total: 0 });
    const bytes = await zipFiles(files, { deflate: true });
    const base64 = encodeBase64(bytes);
    try {
      await createDir(`${appDir}/exports`);
    } catch {
      // 目录可能已存在；写文件失败会在下面捕获
    }
    const rawVersion = plugin.manifest.version;
    const safeVersion =
      typeof rawVersion === "string" && EXPORT_VERSION_RE.test(rawVersion)
        ? rawVersion
        : FALLBACK_VERSION;
    const path = `${appDir}/exports/${id}-${safeVersion}.${PLUGIN_ARCHIVE_EXT}`;
    await writeFileBytes(path, base64);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

// ── 导入 ─────────────────────────────────────────────────

/** 根定位：根层有 manifest.json 直接用；否则若所有条目共享单一顶层目录则剥前缀。 */
function normalizeZipRoot(files: Map<string, Uint8Array>): Map<string, Uint8Array> | null {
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
function isAllowedZipFile(name: string, manifest: UserPluginManifest): boolean {
  if (name === "manifest.json" || name === manifest.entry) return true;
  if (!SAFE_FILE_RE.test(name)) return false;
  if (name.startsWith("/") || name.includes("\\")) return false;
  const segments = name.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
  if (segments.length === 1) return true;
  return segments[0] === "assets";
}

/**
 * 导入 `.mychat-plugin` 单文件 zip 到 `<app_data>/plugins/<id>/`。
 * 任何失败都返回 `{ ok: false, error }`；写盘失败尝试 deleteItem 兜底。
 */
export async function importUserPluginZip(sourcePath: string): Promise<ImportPluginResult> {
  try {
    const base64 = await readFileBytes(sourcePath);
    const bytes = decodeBase64(base64);
    const rawFiles = await unzip(bytes, UNZIP_LIMITS);
    const files = normalizeZipRoot(rawFiles);
    if (!files) return { ok: false, error: "压缩包缺少 manifest.json" };

    const manifestBytes = files.get("manifest.json");
    if (!manifestBytes) return { ok: false, error: "压缩包缺少 manifest.json" };
    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    } catch {
      return { ok: false, error: "manifest.json 不是合法 JSON" };
    }

    const validation = validateUserPluginManifest(rawManifest, {
      registeredPanelIds: Object.keys(ROUTES),
    });
    if (!validation.ok) return { ok: false, error: validation.errors.join("；") };
    const manifest = validation.manifest;

    if (!files.has(manifest.entry)) {
      return { ok: false, error: `压缩包缺少入口文件：${manifest.entry}` };
    }

    const entries: Array<[string, Uint8Array]> = [];
    for (const [name, data] of files) {
      if (name.endsWith("/")) continue; // 目录条目
      if (!isAllowedZipFile(name, manifest)) {
        return { ok: false, error: `压缩包含不允许的路径：${name}` };
      }
      entries.push([name, data]);
    }
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

    const appDir = stripTrailingSlash(await getAppDir());
    const pluginsDir = `${appDir}/plugins`;
    const pluginDir = `${pluginsDir}/${manifest.id}`;

    const manifestId = manifest.id;
    const panelId = manifest.panel?.id ?? manifest.id;

    const existing = getPlugin(manifestId);
    if (existing) {
      if ((existing.source ?? "builtin") === "builtin") {
        return { ok: false, error: "与内置插件 id 冲突" };
      }
      return { ok: false, error: `插件 ${manifestId} 已存在，请先删除` };
    }

    const builtinPanelIds = new Set<string>();
    const userPanelIds = new Set<string>();
    for (const p of listPlugins()) {
      if ((p.source ?? "builtin") === "builtin") continue;
      userPanelIds.add(p.manifest.panel?.id ?? p.manifest.id);
    }
    for (const p of listPanelPlugins()) {
      if ((p.source ?? "builtin") !== "builtin") continue;
      builtinPanelIds.add(p.manifest.panel?.id ?? p.manifest.id);
    }
    if (builtinPanelIds.has(manifestId)) {
      return { ok: false, error: "与内置插件 id 冲突" };
    }
    if (builtinPanelIds.has(panelId)) {
      return { ok: false, error: "插件 panel.id 与内置面板冲突" };
    }
    if (userPanelIds.has(panelId) || userPanelIds.has(manifestId)) {
      const conflictId = userPanelIds.has(panelId) ? panelId : manifestId;
      return { ok: false, error: `插件 panel.id 与已存在面板冲突：${conflictId}` };
    }

    let names: string[];
    try {
      names = await listDir(pluginsDir);
    } catch {
      names = [];
    }
    const lowerId = manifest.id.toLowerCase();
    if (names.some((n) => n.toLowerCase() === lowerId)) {
      return { ok: false, error: `插件 ${manifest.id} 已存在，请先删除` };
    }

    let dirCreated = false;
    try {
      // 不单独创建 plugins 根：保护程序规则 0 永远拒绝 IPC 创建
      // <app_data>/plugins（该根由 Rust setup 预建）；create_dir_all 会顺带建父目录。
      // plugin 模式下 <app_data>/plugins/<id> 路径深度 ≥2 不被规则 0 拦；
      // normal 模式会被规则 3 拒绝并报「正常模式下拒绝写入插件目录」。
      await createDir(pluginDir);
      dirCreated = true;
      for (const [name, data] of entries) {
        await writeFileBytes(`${pluginDir}/${name}`, encodeBase64(data));
      }
      return { ok: true, id: manifest.id };
    } catch (err) {
      if (dirCreated) {
        try {
          await deleteItem(pluginDir);
        } catch {
          // 兜底清理失败忽略
        }
      }
      return { ok: false, error: errorMessage(err) };
    }
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
