// plugins/v3/manifest.ts — `mychat plugin v3` 的 plugin.json 校验（FC-04 / docs/plugin-v3-contract.md §3）。
//
// 前端侧校验器（纯函数、不抛异常）：与内核 @mychat/kernel-plugins/src/pure.ts 的 validatePluginManifest
// 同规则同词表；差别只在错误呈现——返回 `{ok:false, code, errors}`：
//   · SCHEMA_TOO_NEW：schemaVersion 是 > 3 的数字（比当前支持的 v3 更新）→ 失败态文案「不支持的 manifest 版本」；
//   · INVALID_MANIFEST / INVALID_PERMISSION / RESERVED_ID：其余格式/词表/保留 id 违规。
// 引擎满足性不在此判定（由 semver.checkMychatEngine 单独给出，与内核 inspectZip 的 engineSatisfied 一致）。

import { BUILTIN_PANEL_IDS } from "@/panels/loaders";
import { isSafeRelativePath } from "./paths";
import { MYCHAT_NAMESPACE_SET, isValidHostPermission, isValidUiPermission } from "./permissions";
import { isValidSemver, isValidRange } from "../semver";

export const MANIFEST_SCHEMA_VERSION = 3 as const;
const MAX_ICON_DATA_URL_BYTES = 16 * 1024;
const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$/;
const PANEL_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const SETTINGS_PAGE_ID_RE = /^[a-z0-9][a-z0-9-_.]{0,63}$/;
const LUCIDE_ICON_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SCRIPT_HOOKS = [
  "chat.beforeSend",
  "chat.afterResponse",
  "command",
  "event",
  "workflow.step",
] as const;

export type ScriptHook = (typeof SCRIPT_HOOKS)[number];

export interface V3Engines {
  mychat: string;
  dsh?: string;
}

export interface V3ContributedPanel {
  id?: string;
  [key: string]: unknown;
}

export interface V3SettingsPage {
  id: string;
  label: string;
  searchItems?: unknown;
}

export interface V3CommandContribution {
  id: string;
  title: string;
  keywords?: string[];
}

export interface V3UiContribution {
  entry: string;
  contributes: {
    panels: V3ContributedPanel[];
    settingsPages: V3SettingsPage[];
    commands: V3CommandContribution[];
    palette: boolean;
  };
}

export interface V3HostContribution {
  bundle: "host";
  permissions: string[];
}

export interface V3ScriptContribution {
  id: string;
  hooks: string[];
  permissions: string[];
  entry: string;
}

export interface V3Manifest {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  homepage?: string;
  license?: string;
  icon?: string;
  engines: V3Engines;
  permissions: string[];
  ui?: V3UiContribution;
  host?: V3HostContribution;
  scripts?: V3ScriptContribution[];
  market?: Record<string, unknown>;
}

export type V3ManifestErrorCode =
  "SCHEMA_TOO_NEW" | "INVALID_MANIFEST" | "INVALID_PERMISSION" | "RESERVED_ID";

export type V3ManifestValidation =
  | { ok: true; manifest: V3Manifest; warnings: string[] }
  | { ok: false; code: V3ManifestErrorCode; errors: string[] };

export interface V3ManifestOptions {
  /** 归档内相对路径集合：给出时校验 ui.entry 存在、host 半存在 host/package.json。 */
  files?: Iterable<string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 校验用的可变结果：收集错误并记录首个错误码（SCHEMA_TOO_NEW 优先）。 */
class Fail {
  errors: string[] = [];
  code: V3ManifestErrorCode = "INVALID_MANIFEST";

  add(message: string, code: V3ManifestErrorCode = "INVALID_MANIFEST"): void {
    this.errors.push(message);
    if (code !== "INVALID_MANIFEST" && this.code === "INVALID_MANIFEST") this.code = code;
  }
}

function optionalString(
  f: Fail,
  raw: Record<string, unknown>,
  field: string,
  max: number
): string | undefined {
  const value = raw[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    f.add(`${field} 必须是字符串`);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length > max) f.add(`${field} 超过 ${max} 字符上限`);
  return trimmed;
}

function validatePermissions(
  f: Fail,
  raw: unknown,
  where: string,
  check: (token: unknown) => boolean
): string[] {
  if (!Array.isArray(raw)) {
    f.add(`${where} 必须是字符串数组`);
    return [];
  }
  if (raw.length > 64) f.add(`${where} 最多 64 项`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of raw) {
    if (typeof token !== "string" || !check(token)) {
      f.add(
        `能力令牌非法：${where} 含未知/非法令牌 ${JSON.stringify(token)}`,
        "INVALID_PERMISSION"
      );
      continue;
    }
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

function validateIcon(f: Fail, raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    f.add("icon 必须是 data URL 或 lucide 图标名");
    return undefined;
  }
  if (raw.startsWith("data:image/svg+xml") || raw.startsWith("data:image/png")) {
    if (utf8Length(raw) > MAX_ICON_DATA_URL_BYTES)
      f.add(`icon data URL 超过 ${MAX_ICON_DATA_URL_BYTES} 字节上限`);
    return raw;
  }
  if (LUCIDE_ICON_RE.test(raw)) return raw;
  f.add("icon 必须是 data:image/svg+xml / data:image/png（≤16KB）或 lucide 图标名");
  return undefined;
}

function validateEnginesField(f: Fail, raw: unknown): V3Engines {
  if (!isPlainObject(raw)) {
    f.add("engines 必填且必须是对象");
    return { mychat: "*" };
  }
  const range = raw["mychat"];
  if (typeof range !== "string" || !isValidRange(range)) {
    f.add("engines.mychat 必填且必须是合法版本区间");
  }
  const dsh = raw["dsh"];
  if (dsh !== undefined && (typeof dsh !== "string" || dsh.length === 0 || dsh.length > 64)) {
    f.add("engines.dsh 必须是非空字符串（≤64 字符）");
  }
  const out: V3Engines = { mychat: typeof range === "string" ? range : "*" };
  if (typeof dsh === "string" && dsh.length > 0) out.dsh = dsh;
  return out;
}

function validateUi(
  f: Fail,
  raw: unknown,
  files: Set<string> | null
): V3UiContribution | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    f.add("ui 必须是对象");
    return undefined;
  }
  const entry = raw["entry"];
  if (typeof entry !== "string" || !isSafeRelativePath(entry)) {
    f.add("ui.entry 必须是插件目录内的相对路径");
    return undefined;
  }
  if (!entry.startsWith("ui/")) f.add("ui.entry 必须位于 ui/ 目录下（例：ui/index.js）");
  if (!/\.(m?js)$/.test(entry)) f.add("ui.entry 必须是 .js / .mjs（ESM）");
  if (files !== null && !files.has(entry)) f.add(`ui.entry 指向的文件不存在：${entry}`);

  const contributesRaw =
    raw["contributes"] === undefined || raw["contributes"] === null ? {} : raw["contributes"];
  if (!isPlainObject(contributesRaw)) {
    f.add("ui.contributes 必须是对象");
    return { entry, contributes: { panels: [], settingsPages: [], commands: [], palette: false } };
  }
  for (const key of Object.keys(contributesRaw)) {
    if (!["panels", "settingsPages", "commands", "palette"].includes(key)) {
      f.add(`ui.contributes 含未知字段 ${key}`);
    }
  }

  const panels: V3ContributedPanel[] = [];
  const panelsRaw = contributesRaw["panels"];
  if (panelsRaw !== undefined) {
    if (!Array.isArray(panelsRaw)) f.add("ui.contributes.panels 必须是数组");
    else if (panelsRaw.length > 32) f.add("ui.contributes.panels 最多 32 项");
    else {
      const seen = new Set<string>();
      for (const item of panelsRaw) {
        if (!isPlainObject(item)) {
          f.add("ui.contributes.panels[] 必须是对象");
          continue;
        }
        const id = item["id"];
        if (id !== undefined) {
          if (typeof id !== "string" || !PANEL_ID_RE.test(id)) {
            f.add(`ui.contributes.panels[].id 非法：${JSON.stringify(id)}`);
          } else {
            if ((BUILTIN_PANEL_IDS as readonly string[]).includes(id)) {
              f.add(`面板 id "${id}" 与内置面板冲突`, "RESERVED_ID");
            }
            if (seen.has(id)) f.add(`ui.contributes.panels 含重复 id ${id}`);
            seen.add(id);
          }
        }
        panels.push(jsonClone(item));
      }
    }
  }

  const settingsPages: V3SettingsPage[] = [];
  const pagesRaw = contributesRaw["settingsPages"];
  if (pagesRaw !== undefined) {
    if (!Array.isArray(pagesRaw)) f.add("ui.contributes.settingsPages 必须是数组");
    else if (pagesRaw.length > 16) f.add("ui.contributes.settingsPages 最多 16 项");
    else {
      for (const page of pagesRaw) {
        if (
          !isPlainObject(page) ||
          typeof page["id"] !== "string" ||
          !SETTINGS_PAGE_ID_RE.test(page["id"])
        ) {
          f.add("ui.contributes.settingsPages[].id 非法");
          continue;
        }
        const label = page["label"];
        if (typeof label !== "string" || label.trim() === "" || label.length > 80) {
          f.add("ui.contributes.settingsPages[].label 必填（≤80 字符）");
          continue;
        }
        const out: V3SettingsPage = { id: page["id"], label };
        if (page["searchItems"] !== undefined) out.searchItems = jsonClone(page["searchItems"]);
        settingsPages.push(out);
      }
    }
  }

  const commands: V3CommandContribution[] = [];
  const commandsRaw = contributesRaw["commands"];
  if (commandsRaw !== undefined) {
    if (!Array.isArray(commandsRaw)) f.add("ui.contributes.commands 必须是数组");
    else if (commandsRaw.length > 64) f.add("ui.contributes.commands 最多 64 项");
    else {
      for (const cmd of commandsRaw) {
        if (
          !isPlainObject(cmd) ||
          typeof cmd["id"] !== "string" ||
          !SETTINGS_PAGE_ID_RE.test(cmd["id"])
        ) {
          f.add("ui.contributes.commands[].id 非法");
          continue;
        }
        const title = cmd["title"];
        if (typeof title !== "string" || title.trim() === "" || title.length > 100) {
          f.add("ui.contributes.commands[].title 必填（≤100 字符）");
          continue;
        }
        const out: V3CommandContribution = { id: cmd["id"], title };
        if (Array.isArray(cmd["keywords"])) {
          const kws = cmd["keywords"]
            .filter((w): w is string => typeof w === "string" && w.length <= 40)
            .slice(0, 12);
          out.keywords = kws;
        }
        commands.push(out);
      }
    }
  }

  const paletteRaw = contributesRaw["palette"];
  let palette = false;
  if (paletteRaw !== undefined) {
    if (typeof paletteRaw !== "boolean") f.add("ui.contributes.palette 必须是布尔值");
    else palette = paletteRaw;
  }

  return { entry, contributes: { panels, settingsPages, commands, palette } };
}

function validateHostField(f: Fail, raw: unknown): V3HostContribution | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    f.add("host 必须是对象");
    return undefined;
  }
  if (raw["bundle"] !== "host") {
    f.add('host.bundle 必须是 "host"（Host 半目录固定为 host/）');
    return undefined;
  }
  const permissions = validatePermissions(
    f,
    raw["permissions"],
    "host.permissions",
    isValidHostPermission
  );
  return { bundle: "host", permissions };
}

function validateScriptsField(f: Fail, raw: unknown): V3ScriptContribution[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    f.add("scripts 必须是数组");
    return undefined;
  }
  if (raw.length > 32) {
    f.add("scripts 最多 32 项");
    return undefined;
  }
  const out: V3ScriptContribution[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) {
      f.add("scripts[] 必须是对象");
      continue;
    }
    const id = item["id"];
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) {
      f.add("scripts[].id 非法");
      continue;
    }
    const hooks = item["hooks"];
    if (!Array.isArray(hooks) || hooks.length === 0) {
      f.add("scripts[].hooks 必须是非空数组");
      continue;
    }
    const badHook = hooks.find(
      (hook) => typeof hook !== "string" || !(SCRIPT_HOOKS as readonly string[]).includes(hook)
    );
    if (badHook !== undefined) {
      f.add(`scripts[].hooks 含未知钩子 ${JSON.stringify(badHook)}`);
      continue;
    }
    const entry = item["entry"];
    if (typeof entry !== "string" || !isSafeRelativePath(entry)) {
      f.add("scripts[].entry 必须是相对路径");
      continue;
    }
    const permissionsRaw = item["permissions"] === undefined ? [] : item["permissions"];
    if (
      !Array.isArray(permissionsRaw) ||
      permissionsRaw.some((p) => typeof p !== "string" || p.length === 0 || p.length > 80)
    ) {
      f.add("scripts[].permissions 必须是字符串数组");
      continue;
    }
    out.push({
      id,
      hooks: hooks.filter((h): h is string => typeof h === "string"),
      permissions: permissionsRaw.filter((p): p is string => typeof p === "string"),
      entry,
    });
  }
  return out;
}

/**
 * 校验 plugin.json（v3）。`opts.files` 给出归档内路径集合时一并校验 ui.entry / host/package.json 存在。
 * 非对象 / schemaVersion 非 3 时立即返回；schemaVersion > 3 → `SCHEMA_TOO_NEW`。
 */
export function validateV3Manifest(raw: unknown, opts?: V3ManifestOptions): V3ManifestValidation {
  if (!isPlainObject(raw))
    return { ok: false, code: "INVALID_MANIFEST", errors: ["plugin.json 顶层必须是 JSON 对象"] };

  const sv = raw["schemaVersion"];
  if (typeof sv === "number" && Number.isFinite(sv) && sv > MANIFEST_SCHEMA_VERSION) {
    return {
      ok: false,
      code: "SCHEMA_TOO_NEW",
      errors: [
        `不支持的 manifest 版本 ${String(sv)}（当前仅支持 schemaVersion ${MANIFEST_SCHEMA_VERSION}，请升级 My Chat）`,
      ],
    };
  }
  if (sv !== MANIFEST_SCHEMA_VERSION) {
    return {
      ok: false,
      code: "INVALID_MANIFEST",
      errors: [`schemaVersion 必须为 ${MANIFEST_SCHEMA_VERSION}（收到 ${JSON.stringify(sv)}）`],
    };
  }

  const f = new Fail();
  const files = opts?.files === undefined ? null : new Set<string>(opts.files);

  const id = raw["id"];
  if (typeof id !== "string" || !PLUGIN_ID_RE.test(id)) {
    f.add(`id 必须匹配 ^[a-z][a-z0-9-]{1,47}(\\.[a-z0-9-]{1,24})*$（收到 ${JSON.stringify(id)}）`);
  } else {
    if (id.length > 64) f.add("id 超过 64 字符");
    if ((BUILTIN_PANEL_IDS as readonly string[]).includes(id) || MYCHAT_NAMESPACE_SET.has(id)) {
      f.add(`插件 id "${id}" 与内置面板 id / 保留命名空间冲突`, "RESERVED_ID");
    }
  }

  const nameRaw = raw["name"];
  if (typeof nameRaw !== "string" || nameRaw.trim() === "") f.add("name 必填");
  else if (nameRaw.trim().length > 80) f.add("name 超过 80 字符");

  const version = raw["version"];
  if (!isValidSemver(version)) f.add(`version 必须是 SemVer（收到 ${JSON.stringify(version)}）`);

  const engines = validateEnginesField(f, raw["engines"]);

  let permissions: string[] = [];
  if (!Array.isArray(raw["permissions"])) {
    f.add("permissions 必填且必须是数组（可为空数组）");
  } else {
    permissions = validatePermissions(f, raw["permissions"], "permissions", isValidUiPermission);
  }

  const ui = validateUi(f, raw["ui"], files);
  const host = validateHostField(f, raw["host"]);
  if (host !== undefined && files !== null && !files.has("host/package.json")) {
    f.add("声明了 host 半但归档缺少 host/package.json");
  }

  if (f.errors.length > 0) return { ok: false, code: f.code, errors: f.errors };

  const manifest: V3Manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    id: id as string,
    name: (nameRaw as string).trim(),
    version: version as string,
    engines,
    permissions,
  };
  const description = optionalString(f, raw, "description", 500);
  if (description !== undefined && description !== "") manifest.description = description;
  const author = optionalString(f, raw, "author", 100);
  if (author !== undefined && author !== "") manifest.author = author;
  const homepage = optionalString(f, raw, "homepage", 300);
  if (homepage !== undefined && homepage !== "") {
    if (!/^https:\/\/\S+$/i.test(homepage)) f.add("homepage 必须是 https URL");
    else manifest.homepage = homepage;
  }
  const license = optionalString(f, raw, "license", 64);
  if (license !== undefined && license !== "") manifest.license = license;
  const icon = validateIcon(f, raw["icon"]);
  if (icon !== undefined) manifest.icon = icon;
  if (ui !== undefined) manifest.ui = ui;
  if (host !== undefined) manifest.host = host;
  const scripts = validateScriptsField(f, raw["scripts"]);
  if (scripts !== undefined) manifest.scripts = scripts;
  const market = raw["market"];
  if (market !== undefined && market !== null) {
    if (!isPlainObject(market)) f.add("market 必须是对象");
    else manifest.market = jsonClone(market);
  }
  if (f.errors.length > 0) return { ok: false, code: f.code, errors: f.errors };
  return { ok: true, manifest, warnings: [] };
}

/** 解析 plugin.json 文本（JSON 语法错误 → INVALID_MANIFEST）。 */
export function parseV3Manifest(text: string, opts?: V3ManifestOptions): V3ManifestValidation {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      code: "INVALID_MANIFEST",
      errors: [`plugin.json 不是合法 JSON：${err instanceof Error ? err.message : String(err)}`],
    };
  }
  return validateV3Manifest(raw, opts);
}
