// games/user-games.ts — 用户游戏：manifest 校验、目录扫描、zip 导入导出、ESM 加载（契约 §6；0.6.0 宿主适配）
//
// 0.6.0 适配点（W7-B）：不再 import 已删除的 `@/lib/ipc/fs`；所有文件操作改走注入的 `GameFs`
// （= `PanelHostApi["fs"]` 的结构子集，指向 `v6\files\games` 子树，即 `host:fs:appdata/games`）：
//   · 目录 = `<filesRoot>/games/<id>/manifest.json` + 入口 js + 任意资源（由调用方传 gamesDir）；
//   · zip 导入/导出沿用 `lib/zip`（限额 ≤5MB / ≤100 条 / 单文件 ≤2MB）；
//   · 不依赖 builtin 游戏模块（builtinIds 由调用方注入，避免把 34 个游戏拉进非面板 chunk / 单测）。
// - 每个失败项都有中文原因；单个用户游戏坏掉不中断扫描。
// - importGameZip 在 import 层校验路径与大小，写盘失败会 remove(gameDir) 兜底。

import { unzip, zipFiles } from "@/lib/zip";
import { normalizeKeys } from "@/games/keymap";
import {
  GAME_CATEGORIES,
  type GameCategory,
  type GameMeta,
  type UserGameEntry,
  type UserGameManifest,
  type UserGameModule,
} from "@/games/types";

export const GAMES_DIR_NAME = "games";

/** 用户游戏入口文件大小上限（字节） */
export const MAX_ENTRY_BYTES = 512 * 1024;

/** `.mychat-game` 包限额（契约 §6 / FC-05：≤5MB / ≤100 条 / 单文件 ≤2MB）。 */
export const GAME_ZIP_LIMITS = {
  maxFiles: 100,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 5 * 1024 * 1024,
} as const;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ENTRY_RE = /^[A-Za-z0-9._-]+(\.js|\.mjs)$/;
const SAFE_FILE_RE = /^[A-Za-z0-9._/-]+$/;
const MAX_NAME_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 300;
const MAX_KEYS_PER_ACTION = 4;
const USER_GAME_ORDER = 1000;

/** 用户游戏文件系统面（`HostFsApi` 的结构子集；测试可注入内存实现）。 */
export interface GameFs {
  list(path: string): Promise<string[]>;
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  writeText(path: string, content: string): Promise<void>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export type ManifestValidation =
  { ok: true; manifest: UserGameManifest } | { ok: false; error: string };

export type ImportGameZipResult = { ok: true; id: string } | { ok: false; error: string };

export type ModuleLoader = (url: string) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function trimTrailingSeparators(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

/** `<root>/games` 目录路径（root = 文件库根 `<v6>/files`，或旧契约里的 appDir）。 */
export function gamesDirOf(root: string): string {
  return `${trimTrailingSeparators(root)}/${GAMES_DIR_NAME}`;
}

function joinPath(dir: string, rel: string): string {
  const base = trimTrailingSeparators(dir);
  const tail = rel.replace(/^\/+/, "");
  return tail === "" ? base : `${base}/${tail}`;
}

// ── manifest 校验 ────────────────────────────────────────

/**
 * 校验并归一化用户游戏 manifest（补默认值：category "casual"、entry "game.js"、
 * controls {}、hasScore/hasSave false、description ""）。
 */
export function validateUserGameManifest(
  raw: unknown,
  opts: { builtinIds: readonly string[] }
): ManifestValidation {
  if (!isRecord(raw)) return { ok: false, error: "manifest 必须是 JSON 对象" };
  if (raw.schemaVersion !== 1) {
    return { ok: false, error: "manifest.schemaVersion 必须为 1" };
  }

  const idRaw = raw.id;
  if (typeof idRaw !== "string" || !ID_RE.test(idRaw)) {
    return {
      ok: false,
      error: "manifest.id 缺失或格式非法（需匹配 ^[a-z0-9][a-z0-9-]{0,31}$）",
    };
  }
  if (opts.builtinIds.includes(idRaw)) {
    return { ok: false, error: `游戏 id 与内置游戏冲突：${idRaw}` };
  }

  const nameRaw = raw.name;
  if (typeof nameRaw !== "string") {
    return { ok: false, error: "manifest.name 必须为字符串" };
  }
  const name = nameRaw.trim();
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    return { ok: false, error: `manifest.name 长度必须为 1–${MAX_NAME_LENGTH} 个字符` };
  }

  let description = "";
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string") {
      return { ok: false, error: "manifest.description 必须为字符串" };
    }
    if (raw.description.length > MAX_DESCRIPTION_LENGTH) {
      return { ok: false, error: `manifest.description 不能超过 ${MAX_DESCRIPTION_LENGTH} 个字符` };
    }
    description = raw.description;
  }

  let category: GameCategory = "casual";
  if (raw.category !== undefined) {
    if (
      typeof raw.category !== "string" ||
      !(GAME_CATEGORIES as readonly string[]).includes(raw.category)
    ) {
      return { ok: false, error: `manifest.category 非法：${String(raw.category)}` };
    }
    category = raw.category as GameCategory;
  }

  const controls: Record<string, string[]> = {};
  if (raw.controls !== undefined) {
    if (!isRecord(raw.controls)) {
      return { ok: false, error: "manifest.controls 必须为对象" };
    }
    for (const [action, keysRaw] of Object.entries(raw.controls)) {
      if (!action) {
        return { ok: false, error: "manifest.controls 的动作名不能为空" };
      }
      if (!Array.isArray(keysRaw)) {
        return { ok: false, error: `manifest.controls.${action} 必须为字符串数组` };
      }
      if (keysRaw.length > MAX_KEYS_PER_ACTION) {
        return {
          ok: false,
          error: `manifest.controls.${action} 最多 ${MAX_KEYS_PER_ACTION} 个键`,
        };
      }
      if (!keysRaw.every((k): k is string => typeof k === "string")) {
        return { ok: false, error: `manifest.controls.${action} 的键必须为字符串` };
      }
      controls[action] = normalizeKeys(keysRaw);
    }
  }

  if (raw.hasScore !== undefined && typeof raw.hasScore !== "boolean") {
    return { ok: false, error: "manifest.hasScore 必须为布尔值" };
  }
  if (raw.hasSave !== undefined && typeof raw.hasSave !== "boolean") {
    return { ok: false, error: "manifest.hasSave 必须为布尔值" };
  }

  let entry = "game.js";
  if (raw.entry !== undefined) {
    if (typeof raw.entry !== "string" || !ENTRY_RE.test(raw.entry) || raw.entry.includes("..")) {
      return {
        ok: false,
        error: "manifest.entry 必须为 .js/.mjs 文件名（不含目录与 ..）",
      };
    }
    entry = raw.entry;
  }

  const manifest: UserGameManifest = {
    schemaVersion: 1,
    id: idRaw,
    name,
    description,
    category,
    controls,
    hasScore: raw.hasScore === true,
    hasSave: raw.hasSave === true,
    entry,
  };
  return { ok: true, manifest };
}

/** 归一化 manifest + 目录 → 列表项（meta.order 固定 1000、宽高 0、source "user"）。 */
export function userEntryFromManifest(dir: string, manifest: UserGameManifest): UserGameEntry {
  const cleanDir = trimTrailingSeparators(dir);
  const entry = manifest.entry || "game.js";
  const meta: GameMeta = {
    id: manifest.id,
    titleKey: manifest.name,
    descKey: manifest.description ?? "",
    category: manifest.category ?? "casual",
    controls: { ...(manifest.controls ?? {}) },
    hasScore: manifest.hasScore ?? false,
    hasSave: manifest.hasSave ?? false,
    order: USER_GAME_ORDER,
    width: 0,
    height: 0,
    source: "user",
  };
  return { meta, dir: cleanDir, entryPath: `${cleanDir}/${entry}`, manifest };
}

// ── 目录扫描 ─────────────────────────────────────────────

/**
 * 扫描 `<gamesDir>/` 下所有用户游戏。
 * 目录不存在时先 mkdir 再列；单个游戏失败只进 errors，不中断。
 */
export async function scanUserGames(
  fs: Pick<GameFs, "list" | "readText" | "mkdir">,
  gamesDir: string,
  opts?: { builtinIds?: readonly string[] }
): Promise<{ games: UserGameEntry[]; errors: string[] }> {
  const builtinIds = opts?.builtinIds ?? [];

  let names: string[];
  try {
    names = await fs.list(gamesDir);
  } catch {
    try {
      await fs.mkdir(gamesDir);
      names = await fs.list(gamesDir);
    } catch (err) {
      return { games: [], errors: [errorMessage(err)] };
    }
  }

  const games: UserGameEntry[] = [];
  const errors: string[] = [];
  const sortedNames = [...names].sort();
  for (const name of sortedNames) {
    const dir = joinPath(gamesDir, name);
    try {
      const manifestText = await fs.readText(joinPath(dir, "manifest.json"));
      let raw: unknown;
      try {
        raw = JSON.parse(manifestText);
      } catch {
        throw new Error("manifest.json 不是合法 JSON");
      }
      const validation = validateUserGameManifest(raw, { builtinIds });
      if (!validation.ok) throw new Error(validation.error);
      const manifest = validation.manifest;
      const code = await fs.readText(joinPath(dir, manifest.entry));
      if (code.length === 0) throw new Error(`入口文件为空：${manifest.entry}`);
      if (code.length > MAX_ENTRY_BYTES) {
        throw new Error(`入口文件超过 ${MAX_ENTRY_BYTES / 1024}KB：${manifest.entry}`);
      }
      games.push(userEntryFromManifest(dir, manifest));
    } catch (err) {
      errors.push(`${name}: ${errorMessage(err)}`);
    }
  }
  games.sort((a, b) => (a.meta.id < b.meta.id ? -1 : a.meta.id > b.meta.id ? 1 : 0));
  return { games, errors };
}

// ── ESM 加载 ─────────────────────────────────────────────

async function defaultModuleLoader(url: string): Promise<unknown> {
  const mod: unknown = await import(/* @vite-ignore */ url);
  return mod;
}

function extractMount(mod: unknown): UserGameModule["mount"] | null {
  if (!isRecord(mod)) return null;
  const named = mod.mount;
  if (typeof named === "function") return named as unknown as UserGameModule["mount"];
  const def = mod.default;
  if (isRecord(def) && typeof def.mount === "function") {
    return def.mount as unknown as UserGameModule["mount"];
  }
  return null;
}

/**
 * 读取入口源码 → Blob URL → 动态 import → 取 mount（named 或 default.mount）。
 * `loadModule` 可注入，仅测试使用；默认走真实动态 import。
 */
export async function loadUserGameModule(
  fs: Pick<GameFs, "readText">,
  entryPath: string,
  loadModule: ModuleLoader = defaultModuleLoader
): Promise<UserGameModule> {
  const code = await fs.readText(entryPath);
  if (!code || code.length === 0) throw new Error("入口文件为空");
  if (code.length > MAX_ENTRY_BYTES) {
    throw new Error(`入口文件超过 ${MAX_ENTRY_BYTES / 1024}KB`);
  }
  const blob = new Blob([code], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    const mod = await loadModule(url);
    const mount = extractMount(mod);
    if (!mount) throw new Error("入口模块未导出 mount 函数");
    return { mount };
  } finally {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // revoke 失败无影响
    }
  }
}

// ── zip 导入 ─────────────────────────────────────────────

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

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
function isAllowedZipFile(name: string, manifest: UserGameManifest): boolean {
  if (name === "manifest.json" || name === manifest.entry) return true;
  if (!SAFE_FILE_RE.test(name)) return false;
  if (name.startsWith("/") || name.includes("\\")) return false;
  const segments = name.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
  if (segments.length === 1) return true;
  return segments[0] === "assets";
}

/**
 * 导入 `.mychat-game` 单文件 zip 到 `<gamesDir>/<id>/`。
 * 五步：读字节 → 解压 → 找根 manifest → 校验 → 落盘；失败不留半成品。
 * 源路径由 `host.dialog.openFile` 选取（字节经 `fs.readBytes` 注入）。
 */
export async function importGameZip(
  fs: GameFs,
  sourcePath: string,
  opts: { builtinIds?: readonly string[]; gamesDir: string }
): Promise<ImportGameZipResult> {
  try {
    const bytes = await fs.readBytes(sourcePath);
    const rawFiles = await unzip(bytes, GAME_ZIP_LIMITS);
    const files = normalizeZipRoot(rawFiles);
    if (!files) return { ok: false, error: "压缩包缺少 manifest.json" };

    const manifestBytes = files.get("manifest.json");
    if (!manifestBytes) return { ok: false, error: "压缩包缺少 manifest.json" };
    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(textDecoder.decode(manifestBytes));
    } catch {
      return { ok: false, error: "manifest.json 不是合法 JSON" };
    }

    const validation = validateUserGameManifest(rawManifest, {
      builtinIds: opts.builtinIds ?? [],
    });
    if (!validation.ok) return { ok: false, error: validation.error };
    const manifest = validation.manifest;

    if (!files.has(manifest.entry)) {
      return { ok: false, error: `压缩包缺少入口文件：${manifest.entry}` };
    }

    const entries: Array<[string, Uint8Array]> = [];
    for (const [name, data] of files) {
      if (name.endsWith("/")) continue; // 目录条目
      if (!isAllowedZipFile(name, manifest)) {
        return { ok: false, error: `压缩包包含不允许的文件路径：${name}` };
      }
      if (name === "manifest.json") continue;
      entries.push([name, data]);
    }
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

    const gamesDir = trimTrailingSeparators(opts.gamesDir);
    const gameDir = joinPath(gamesDir, manifest.id);

    let existing: string[];
    try {
      existing = await fs.list(gamesDir);
    } catch {
      await fs.mkdir(gamesDir);
      existing = [];
    }
    if (existing.includes(manifest.id)) {
      return { ok: false, error: `游戏 id 已存在：${manifest.id}` };
    }

    let dirCreated = false;
    try {
      await fs.mkdir(gameDir);
      dirCreated = true;
      await fs.writeText(joinPath(gameDir, "manifest.json"), JSON.stringify(manifest, null, 2));
      for (const [name, data] of entries) {
        const path = joinPath(gameDir, name);
        if (name === manifest.entry) {
          await fs.writeText(path, textDecoder.decode(data));
        } else {
          await fs.writeBytes(path, data);
        }
      }
      return { ok: true, id: manifest.id };
    } catch (err) {
      if (dirCreated) {
        try {
          await fs.remove(gameDir);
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

// ── zip 导出（契约 §5.2） ────────────────────────────────

export type ExportGameResult = { ok: true; path: string } | { ok: false; error: string };

const EXPORT_MAX_DEPTH = 4;
const EXPORT_MAX_FILES = 100;
const EXPORT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;

interface ExportCollectState {
  count: number;
  total: number;
}

/** 递归读目录：list 成功视为子目录继续下钻；失败视为文件 → readBytes。 */
async function collectGameFiles(
  fs: Pick<GameFs, "list" | "readBytes">,
  dir: string,
  rel: string,
  depth: number,
  out: Array<{ name: string; data: Uint8Array }>,
  state: ExportCollectState
): Promise<void> {
  if (depth > EXPORT_MAX_DEPTH) {
    throw new Error(`游戏目录层级过深（最多 ${EXPORT_MAX_DEPTH} 层）`);
  }
  const names = await fs.list(dir);
  const sorted = [...names].sort();
  for (const name of sorted) {
    const childRel = rel === "" ? name : `${rel}/${name}`;
    const childAbs = joinPath(dir, name);
    let sub: string[] | null = null;
    try {
      sub = await fs.list(childAbs);
    } catch {
      sub = null;
    }
    if (sub !== null) {
      await collectGameFiles(fs, childAbs, childRel, depth + 1, out, state);
      continue;
    }
    if (state.count >= EXPORT_MAX_FILES) {
      throw new Error(`游戏文件数超过上限（最多 ${EXPORT_MAX_FILES} 个）`);
    }
    const data = await fs.readBytes(childAbs);
    state.total += data.length;
    if (state.total > EXPORT_MAX_TOTAL_BYTES) {
      throw new Error(`游戏总大小超过上限（最多 ${EXPORT_MAX_TOTAL_BYTES / 1024 / 1024}MB）`);
    }
    state.count += 1;
    out.push({ name: childRel, data });
  }
}

/**
 * 导出用户游戏为 `<filesRoot>/exports/<id>.mychat-game`（v6\files\exports，与迁移落位一致）。
 * id 先做正则校验；游戏目录不存在返回「游戏不存在」。
 */
export async function exportGameArchive(
  fs: GameFs,
  filesRoot: string,
  id: string
): Promise<ExportGameResult> {
  if (!ID_RE.test(id)) return { ok: false, error: "游戏 id 非法" };
  try {
    const root = trimTrailingSeparators(filesRoot);
    const gameDir = joinPath(gamesDirOf(root), id);
    try {
      await fs.list(gameDir);
    } catch {
      return { ok: false, error: "游戏不存在" };
    }
    const files: Array<{ name: string; data: Uint8Array }> = [];
    await collectGameFiles(fs, gameDir, "", 0, files, { count: 0, total: 0 });
    const bytes = await zipFiles(files, { deflate: true });
    try {
      await fs.mkdir(joinPath(root, "exports"));
    } catch {
      // 目录可能已存在；写文件失败会在下面捕获
    }
    const path = joinPath(root, "exports") + `/${id}.mychat-game`;
    await fs.writeBytes(path, bytes);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** 文本 → UTF-8 字节（供测试/调用方构造 zip 条目）。 */
export function textBytes(text: string): Uint8Array {
  return textEncoder.encode(text);
}
