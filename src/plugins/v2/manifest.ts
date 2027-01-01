// plugins/v2/manifest.ts — App Plugin manifest（schemaVersion 2）校验（移植自 9ebddc2 src/plugins/manifest.ts，
// 规则/文案逐条保持；只改错误码呈现：schemaVersion 数字 > 2 → code "SCHEMA_TOO_NEW"）。
//
// 纯数据校验，不抛异常：非法值返回 errors 列表。
//   · 必填/长度/id 格式；scope.level 组合约束；panel.id / panel.shortcut 唯一性（调用方传集合时校验）；
//   · commands / tools 只做数组 + 必含字符字段的结构检查（函数成员不校验，builtin 由 TS 保证）。
// 另含 user 插件附加约束（旧 user-runtime.ts::validateUserPluginManifest）：入口文件名安全、
// manifest 不得含 commands/tools、不支持快捷键。

import type {
  PanelContribution,
  PluginCommand,
  PluginManifestV2,
  PluginScope,
  PluginTool,
  SettingsPageContribution,
  TopCategory,
} from "./types";

export const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** version 字符集：仅字母/数字/`.`/`_`/`-`，≤32（用于导出文件名，禁止路径分隔符与 `..` 片段）。 */
export const PLUGIN_VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;

export const MANIFEST_LIMITS = {
  id: 64,
  name: 80,
  version: 32,
  description: 500,
  author: 100,
  /** settingsPage.id / commands[].id / tools[].name 的宽松上限 */
  contributionId: 64,
} as const;

export const USER_PLUGIN_ENTRY_DEFAULT = "index.js";
/** user 插件入口文件名正则（旧 entry 规则）。 */
export const USER_PLUGIN_ENTRY_RE = /^[A-Za-z0-9._-]{1,64}\.m?js$/;
/** 入口 JS 大小上限（字符数，旧 user-runtime MAX_ENTRY_BYTES）。 */
export const MAX_ENTRY_BYTES = 512_000;

const TOP_CATEGORIES: readonly string[] = ["work", "entertain"];
const PANEL_GROUPS: readonly string[] = ["概览", "工作", "创作", "资源", "工具", "系统"];
const LEGACY_VIEWS: readonly string[] = ["chat", "translation", "drawing", "team"];

export interface ManifestValidationOptions {
  /** 已注册面板插件 id 集合：校验 scope.level === "panel" 时 panel 指向的目标 */
  registeredPanelIds?: Iterable<string>;
  /** 已被占用的 panel.id 集合（不含本次 manifest 自身；缺省 id 用 plugin.id 比较） */
  usedPanelIds?: Iterable<string>;
  /** 已被占用的 panel.shortcut 集合 */
  usedShortcuts?: Iterable<string>;
}

export type ManifestErrorCode = "SCHEMA_TOO_NEW";

export type ManifestValidationResult =
  | { ok: true; manifest: PluginManifestV2 }
  | { ok: false; errors: string[]; code?: ManifestErrorCode };

export type UserPluginManifest = PluginManifestV2 & { entry: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readRequiredString(
  obj: Record<string, unknown>,
  path: string,
  field: string,
  errors: string[],
  opts: { max?: number; pattern?: RegExp; patternHint?: string } = {}
): string | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) {
    errors.push(`${path} 必填`);
    return undefined;
  }
  if (typeof raw !== "string") {
    errors.push(`${path} 必须是字符串`);
    return undefined;
  }
  if (raw.length === 0) {
    errors.push(`${path} 不能为空`);
    return undefined;
  }
  if (opts.max !== undefined && raw.length > opts.max) {
    errors.push(`${path} 不能超过 ${opts.max} 字符`);
  }
  if (opts.pattern && !opts.pattern.test(raw)) {
    errors.push(`${path} 格式非法${opts.patternHint ? `（${opts.patternHint}）` : ""}`);
  }
  return raw;
}

function readOptionalString(
  obj: Record<string, unknown>,
  path: string,
  field: string,
  errors: string[],
  max?: number
): string | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    errors.push(`${path} 必须是字符串`);
    return undefined;
  }
  if (max !== undefined && raw.length > max) {
    errors.push(`${path} 不能超过 ${max} 字符`);
  }
  return raw;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && (v as unknown[]).every((x) => typeof x === "string");
}

/** 贡献项 id/name 的宽松格式校验：非空、≤64、不含空白。 */
function checkContributionId(value: string, path: string, errors: string[]): void {
  if (value.length === 0) {
    errors.push(`${path} 不能为空`);
    return;
  }
  if (value.length > MANIFEST_LIMITS.contributionId) {
    errors.push(`${path} 不能超过 ${MANIFEST_LIMITS.contributionId} 字符`);
  }
  if (/\s/.test(value)) {
    errors.push(`${path} 不能包含空白字符`);
  }
}

function readStringArray(v: unknown): string[] | undefined {
  if (!isStringArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v as unknown[]) {
    if (typeof item === "string") out.push(item);
  }
  return out;
}

function parseScope(
  raw: unknown,
  category: TopCategory | undefined,
  registeredPanelIds: Set<string> | undefined,
  errors: string[]
): PluginScope {
  if (raw === undefined || raw === null) {
    return category ? { level: "top", top: category } : { level: "global" };
  }
  if (!isPlainObject(raw)) {
    errors.push("scope 必须是对象");
    return { level: "global" };
  }
  const levelRaw = raw["level"];
  if (levelRaw !== "global" && levelRaw !== "top" && levelRaw !== "panel") {
    errors.push("scope.level 必须是 global / top / panel 之一");
    return { level: "global" };
  }

  const topRaw = raw["top"];
  let top: TopCategory | undefined;
  if (topRaw !== undefined && topRaw !== null) {
    if (topRaw === "work" || topRaw === "entertain") top = topRaw;
    else errors.push("scope.top 必须是 work / entertain 之一");
  }

  if (levelRaw === "global") return { level: "global" };

  if (topRaw === undefined || topRaw === null) {
    errors.push(`scope.level 为 ${levelRaw} 时 scope.top 必填`);
  }

  if (levelRaw === "top") {
    return top ? { level: "top", top } : { level: "top" };
  }

  // level === "panel"
  const panelRaw = raw["panel"];
  let panelId: string | undefined;
  if (panelRaw === undefined || panelRaw === null) {
    errors.push("scope.level 为 panel 时 scope.panel 必填");
  } else if (typeof panelRaw !== "string" || panelRaw.length === 0) {
    errors.push("scope.panel 必须是非空字符串");
  } else {
    panelId = panelRaw;
    if (registeredPanelIds && !registeredPanelIds.has(panelId)) {
      errors.push(`scope.panel 指向未注册的面板：${panelId}`);
    }
  }
  const scope: PluginScope = { level: "panel" };
  if (top !== undefined) scope.top = top;
  if (panelId !== undefined) scope.panel = panelId;
  return scope;
}

function parsePanel(
  raw: unknown,
  pluginId: string | undefined,
  usedPanelIds: Set<string> | undefined,
  usedShortcuts: Set<string> | undefined,
  errors: string[]
): PanelContribution | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    errors.push("panel 必须是对象");
    return undefined;
  }
  const panel: PanelContribution = {};
  const idRaw = raw["id"];
  let effectiveId = pluginId;
  if (idRaw !== undefined && idRaw !== null) {
    if (typeof idRaw !== "string" || idRaw.length === 0) {
      errors.push("panel.id 必须是非空字符串");
    } else {
      panel.id = idRaw;
      effectiveId = idRaw;
    }
  }
  if (effectiveId !== undefined && usedPanelIds?.has(effectiveId)) {
    errors.push(`panel.id 已被占用：${effectiveId}`);
  }

  const labelKey = readOptionalString(raw, "panel.labelKey", "labelKey", errors);
  if (labelKey !== undefined) {
    if (labelKey.length === 0) errors.push("panel.labelKey 不能为空");
    else panel.labelKey = labelKey;
  }

  const groupRaw = raw["group"];
  if (groupRaw !== undefined && groupRaw !== null) {
    if (typeof groupRaw !== "string" || !PANEL_GROUPS.includes(groupRaw)) {
      errors.push(`panel.group 必须是 ${PANEL_GROUPS.join(" / ")} 之一`);
    } else {
      panel.group = groupRaw as NonNullable<PanelContribution["group"]>;
    }
  }

  const shortcutRaw = raw["shortcut"];
  if (shortcutRaw !== undefined && shortcutRaw !== null) {
    if (typeof shortcutRaw !== "string" || shortcutRaw.length === 0) {
      errors.push("panel.shortcut 必须是非空字符串");
    } else {
      if (usedShortcuts?.has(shortcutRaw)) errors.push(`panel.shortcut 已被占用：${shortcutRaw}`);
      panel.shortcut = shortcutRaw;
    }
  }

  const legacyRaw = raw["legacyView"];
  if (legacyRaw !== undefined && legacyRaw !== null) {
    if (typeof legacyRaw !== "string" || !LEGACY_VIEWS.includes(legacyRaw)) {
      errors.push(`panel.legacyView 必须是 ${LEGACY_VIEWS.join(" / ")} 之一`);
    } else {
      panel.legacyView = legacyRaw as NonNullable<PanelContribution["legacyView"]>;
    }
  }

  const disableableRaw = raw["disableable"];
  if (disableableRaw !== undefined && disableableRaw !== null) {
    if (typeof disableableRaw !== "boolean") errors.push("panel.disableable 必须是布尔值");
    else panel.disableable = disableableRaw;
  }

  return panel;
}

function parseSettingsPage(
  raw: unknown,
  pluginId: string | undefined,
  errors: string[]
): SettingsPageContribution | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    errors.push("settingsPage 必须是对象");
    return undefined;
  }
  const page: SettingsPageContribution = {};

  const idRaw = raw["id"];
  let effectiveId = pluginId;
  if (idRaw !== undefined && idRaw !== null) {
    if (typeof idRaw !== "string" || idRaw.length === 0) {
      errors.push("settingsPage.id 必须是非空字符串");
    } else {
      checkContributionId(idRaw, "settingsPage.id", errors);
      page.id = idRaw;
      effectiveId = idRaw;
    }
  }
  if ((idRaw === undefined || idRaw === null) && effectiveId !== undefined) {
    checkContributionId(effectiveId, "settingsPage.id", errors);
  }
  const labelKey = readOptionalString(raw, "settingsPage.labelKey", "labelKey", errors);
  if (labelKey !== undefined) {
    if (labelKey.length === 0) errors.push("settingsPage.labelKey 不能为空");
    else page.labelKey = labelKey;
  }

  const searchRaw = raw["searchItems"];
  if (searchRaw !== undefined && searchRaw !== null) {
    if (!Array.isArray(searchRaw)) {
      errors.push("settingsPage.searchItems 必须是数组");
    } else {
      const items: NonNullable<SettingsPageContribution["searchItems"]> = [];
      searchRaw.forEach((item, index) => {
        const path = `settingsPage.searchItems[${index}]`;
        if (!isPlainObject(item)) {
          errors.push(`${path} 必须是对象`);
          return;
        }
        const itemId = item["id"];
        const itemLabel = item["labelKey"];
        if (typeof itemId !== "string" || itemId.length === 0) {
          errors.push(`${path}.id 必须是非空字符串`);
        }
        if (typeof itemLabel !== "string" || itemLabel.length === 0) {
          errors.push(`${path}.labelKey 必须是非空字符串`);
        }
        const kwRaw = item["keywords"];
        let keywords: string[] | undefined;
        if (kwRaw !== undefined && kwRaw !== null) {
          if (!isStringArray(kwRaw)) {
            errors.push(`${path}.keywords 必须是字符串数组`);
          } else {
            keywords = readStringArray(kwRaw);
          }
        }
        if (
          typeof itemId === "string" &&
          itemId.length > 0 &&
          typeof itemLabel === "string" &&
          itemLabel.length > 0
        ) {
          const out: { id: string; labelKey: string; keywords?: string[] } = {
            id: itemId,
            labelKey: itemLabel,
          };
          if (keywords !== undefined) out.keywords = keywords;
          items.push(out);
        }
      });
      page.searchItems = items;
    }
  }
  return page;
}

function parseCommands(raw: unknown, errors: string[]): PluginCommand[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    errors.push("commands 必须是数组");
    return undefined;
  }
  const out: PluginCommand[] = [];
  const seenIds = new Set<string>();
  raw.forEach((item, index) => {
    const path = `commands[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} 必须是对象`);
      return;
    }
    const id = item["id"];
    const title = item["title"];
    if (typeof id !== "string" || id.length === 0) {
      errors.push(`${path}.id 必须是非空字符串`);
    } else {
      checkContributionId(id, `${path}.id`, errors);
      if (seenIds.has(id)) errors.push(`${path}.id 重复：${id}`);
      seenIds.add(id);
    }
    if (typeof title !== "string" || title.length === 0) {
      errors.push(`${path}.title 必须是非空字符串`);
    }
    const kwRaw = item["keywords"];
    if (kwRaw !== undefined && kwRaw !== null && !isStringArray(kwRaw)) {
      errors.push(`${path}.keywords 必须是字符串数组`);
    }
    if (typeof id === "string" && id.length > 0 && typeof title === "string" && title.length > 0) {
      // 函数成员（run）不校验：builtin 由 TS 保证，用户插件在入口 JS 注册
      out.push({ ...item, id, title } as unknown as PluginCommand);
    }
  });
  return out;
}

function parseTools(raw: unknown, errors: string[]): PluginTool[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    errors.push("tools 必须是数组");
    return undefined;
  }
  const out: PluginTool[] = [];
  const seenNames = new Set<string>();
  raw.forEach((item, index) => {
    const path = `tools[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} 必须是对象`);
      return;
    }
    const name = item["name"];
    const description = item["description"];
    if (typeof name !== "string" || name.length === 0) {
      errors.push(`${path}.name 必须是非空字符串`);
    } else {
      checkContributionId(name, `${path}.name`, errors);
      if (seenNames.has(name)) errors.push(`${path}.name 重复：${name}`);
      seenNames.add(name);
    }
    if (typeof description !== "string" || description.length === 0) {
      errors.push(`${path}.description 必须是非空字符串`);
    }
    if (
      typeof name === "string" &&
      name.length > 0 &&
      typeof description === "string" &&
      description.length > 0
    ) {
      // execute / parameters 不校验：函数成员不校验
      out.push({ ...item, name, description } as unknown as PluginTool);
    }
  });
  return out;
}

export function validatePluginManifest(
  raw: unknown,
  options: ManifestValidationOptions = {}
): ManifestValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["manifest 必须是对象"] };
  }

  const sv = raw["schemaVersion"];
  if (typeof sv === "number" && Number.isFinite(sv) && sv > 2) {
    return {
      ok: false,
      code: "SCHEMA_TOO_NEW",
      errors: [`不支持的 manifest 版本 ${String(sv)}（当前仅支持 schemaVersion 2）`],
    };
  }
  if (sv !== 2) {
    errors.push("schemaVersion 必须为 2");
  }

  const id = readRequiredString(raw, "id", "id", errors, {
    max: MANIFEST_LIMITS.id,
    pattern: PLUGIN_ID_RE,
    patternHint: "字母/数字开头，仅含字母、数字、.、_、-，最长 64",
  });
  const name = readRequiredString(raw, "name", "name", errors, { max: MANIFEST_LIMITS.name });
  const version = readRequiredString(raw, "version", "version", errors, {
    max: MANIFEST_LIMITS.version,
    pattern: PLUGIN_VERSION_RE,
    patternHint: "仅含字母、数字、.、_、-，最长 32",
  });
  const description = readOptionalString(
    raw,
    "description",
    "description",
    errors,
    MANIFEST_LIMITS.description
  );
  const author = readOptionalString(raw, "author", "author", errors, MANIFEST_LIMITS.author);
  const icon = readOptionalString(raw, "icon", "icon", errors);

  const categoryRaw = raw["category"];
  let category: TopCategory | undefined;
  if (categoryRaw === "work" || categoryRaw === "entertain") {
    category = categoryRaw;
  } else {
    errors.push(`category 必须是 ${TOP_CATEGORIES.join(" / ")} 之一`);
  }

  const registeredPanelIds = options.registeredPanelIds
    ? new Set(options.registeredPanelIds)
    : undefined;
  const usedPanelIds = options.usedPanelIds ? new Set(options.usedPanelIds) : undefined;
  const usedShortcuts = options.usedShortcuts ? new Set(options.usedShortcuts) : undefined;

  const scope = parseScope(raw["scope"], category, registeredPanelIds, errors);
  const panel = parsePanel(raw["panel"], id, usedPanelIds, usedShortcuts, errors);
  const settingsPage = parseSettingsPage(raw["settingsPage"], id, errors);
  const commands = parseCommands(raw["commands"], errors);
  const tools = parseTools(raw["tools"], errors);

  let permissions: string[] | undefined;
  const permsRaw = raw["permissions"];
  if (permsRaw !== undefined && permsRaw !== null) {
    if (!isStringArray(permsRaw)) {
      errors.push("permissions 必须是字符串数组");
    } else {
      permissions = readStringArray(permsRaw);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  if (!id || !name || !version || !category) {
    return { ok: false, errors: ["manifest 缺少必填字段"] };
  }

  const manifest: PluginManifestV2 = {
    schemaVersion: 2,
    id,
    name,
    version,
    category,
    scope,
    ...(description !== undefined ? { description } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(panel !== undefined ? { panel } : {}),
    ...(settingsPage !== undefined ? { settingsPage } : {}),
    ...(commands !== undefined ? { commands } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(permissions !== undefined ? { permissions } : {}),
  };
  return { ok: true, manifest };
}

export interface UserPluginValidateOptions {
  registeredPanelIds?: string[];
  usedPanelIds?: string[];
  usedShortcuts?: string[];
}

/**
 * 校验用户插件 manifest：先走通用 v2 校验，再附加 user 插件约束
 * （入口文件名安全、不得在 manifest 里写 commands/tools、不支持快捷键）。
 */
export function validateUserPluginManifest(
  raw: unknown,
  opts?: UserPluginValidateOptions
):
  | { ok: true; manifest: UserPluginManifest }
  | { ok: false; errors: string[]; code?: ManifestErrorCode } {
  const base = validatePluginManifest(raw, opts);
  if (!base.ok) return base;
  if (!isPlainObject(raw)) return { ok: false, errors: ["manifest 必须是对象"] };

  const errors: string[] = [];

  if (Array.isArray(raw["commands"]) || Array.isArray(raw["tools"])) {
    errors.push("用户插件 manifest 不得包含 commands/tools，请在入口 JS 中导出");
  }

  const rawEntry = raw["entry"];
  if (rawEntry !== undefined && rawEntry !== null) {
    if (typeof rawEntry !== "string" || !USER_PLUGIN_ENTRY_RE.test(rawEntry)) {
      errors.push("entry 必须是安全的 .js 文件名");
    }
  }

  const rawPanel = raw["panel"];
  if (isPlainObject(rawPanel)) {
    const shortcut = rawPanel["shortcut"];
    if (shortcut !== undefined && shortcut !== null) {
      errors.push("用户插件不支持快捷键");
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const entry =
    typeof rawEntry === "string" && rawEntry.length > 0 ? rawEntry : USER_PLUGIN_ENTRY_DEFAULT;
  return { ok: true, manifest: { ...base.manifest, entry } };
}
