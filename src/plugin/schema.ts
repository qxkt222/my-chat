// plugin/schema.ts — 声明式插件清单（schemaVersion 1）类型与校验
//
// 插件是「数据」而不是「代码」：宿主只解释 commands / prompts / http / transforms
// 四类声明，任何字段都不允许承载可执行脚本。校验器同时承担两层职责：
//   1. 安装前拒绝畸形 JSON（未知字段忽略，已知字段逐项校验）；
//   2. 把可选字段归一成稳定形状（空数组 / 空串），解释器与 UI 不需要到处判空。
//
// 注意：本模块只做纯数据校验，不 import Tauri / store，便于在 node 环境单测。

export const PLUGIN_SCHEMA_VERSION = 1 as const;

export type PluginCapability = "command" | "prompt" | "http" | "transform";
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
export type TransformStage = "input" | "output" | "both";

export interface DeclarativeCommand {
  name: string;
  description: string;
  template: string;
}

export interface DeclarativePrompt {
  id: string;
  label: string;
  template: string;
}

export interface DeclarativeHttp {
  id: string;
  method: HttpMethod;
  urlTemplate: string;
  headers: Record<string, string>;
}

export interface DeclarativeTransform {
  id: string;
  pattern: string;
  replacement: string;
  /** 扩展字段：缺省 both（同时作用于发送前与回复后），格式冻结字段之外的可选提示 */
  stage: TransformStage;
}

export interface DeclarativePluginManifest {
  schemaVersion: typeof PLUGIN_SCHEMA_VERSION;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  commands: DeclarativeCommand[];
  prompts: DeclarativePrompt[];
  http: DeclarativeHttp[];
  transforms: DeclarativeTransform[];
}

/** 落库记录 = 清单 + 启停位（后端 plugin_save 的输入） */
export interface PluginRecord extends DeclarativePluginManifest {
  enabled: boolean;
}

export type ValidationResult =
  { ok: true; value: DeclarativePluginManifest } | { ok: false; errors: string[] };

const LIMITS = {
  commands: 50,
  prompts: 100,
  http: 20,
  transforms: 20,
  description: 500,
  author: 100,
  template: 20_000,
  headers: 30,
  headerValue: 2_000,
  regexSource: 500,
} as const;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const COMMAND_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const PROMPT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const HTTP_METHODS = new Set<string>(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
  "keep-alive",
  "proxy-connection",
  "te",
]);
const TRANSFORM_STAGES = new Set<string>(["input", "output", "both"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
  opts: { max: number; pattern?: RegExp; patternHint?: string }
): string {
  const value = obj[key];
  if (typeof value !== "string") {
    errors.push(`${path} 必须是字符串`);
    return "";
  }
  const s = value.trim();
  if (s.length === 0) {
    errors.push(`${path} 不能为空`);
    return "";
  }
  if (s.length > opts.max) errors.push(`${path} 不能超过 ${opts.max} 字符`);
  if (opts.pattern && !opts.pattern.test(s)) {
    errors.push(`${path} 格式非法${opts.patternHint ? `（${opts.patternHint}）` : ""}`);
  }
  return s;
}

/**
 * 模板 / 正则这类内容必须保留原始空白：
 * `"翻译：\n\n"` 和 `"^ "` 的空白是语义的一部分，trim 会悄悄改掉行为。
 */
function requireRawText(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
  max: number
): string {
  const value = obj[key];
  if (typeof value !== "string") {
    errors.push(`${path} 必须是字符串`);
    return "";
  }
  if (value.trim().length === 0) {
    errors.push(`${path} 不能为空`);
    return "";
  }
  if (value.length > max) errors.push(`${path} 不能超过 ${max} 字符`);
  return value;
}

function optionalString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
  max: number
): string {
  const value = obj[key];
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    errors.push(`${path} 必须是字符串`);
    return "";
  }
  const s = value.trim();
  if (s.length > max) errors.push(`${path} 不能超过 ${max} 字符`);
  return s;
}

function arrayField(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
  max: number
): unknown[] {
  const value = obj[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    errors.push(`${path} 必须是数组`);
    return [];
  }
  if (value.length > max) {
    errors.push(`${path} 最多 ${max} 项`);
    return value.slice(0, max);
  }
  return value;
}

/** 模板里的 `{{var}}` 在真实请求时会替换成值；校验时用占位符探测 URL 结构 */
function validateHttpsUrlTemplate(template: string, path: string, errors: string[]): void {
  const probe = template.replace(/\{\{\s*[A-Za-z0-9_.-]+\s*\}\}/g, "x");
  if (probe.length === 0) {
    errors.push(`${path} 不能为空`);
    return;
  }
  let url: URL;
  try {
    url = new URL(probe);
  } catch {
    errors.push(`${path} 不是合法 URL`);
    return;
  }
  if (url.protocol !== "https:") errors.push(`${path} 只允许 https://`);
  if (url.username || url.password) errors.push(`${path} 不允许包含账号密码`);
}

function readHeaders(
  item: Record<string, unknown>,
  path: string,
  errors: string[]
): Record<string, string> {
  const headers: Record<string, string> = {};
  const raw = item["headers"];
  if (raw === undefined || raw === null) return headers;
  if (!isPlainObject(raw)) {
    errors.push(`${path} 必须是对象`);
    return headers;
  }
  let count = 0;
  for (const [name, value] of Object.entries(raw)) {
    if (count >= LIMITS.headers) {
      errors.push(`${path} 最多 ${LIMITS.headers} 个`);
      break;
    }
    count += 1;
    if (!HEADER_NAME_RE.test(name)) {
      errors.push(`${path}.${name} 不是合法 header 名`);
      continue;
    }
    if (FORBIDDEN_HEADERS.has(name.toLowerCase())) {
      errors.push(`${path}.${name} 是不允许覆盖的 header`);
      continue;
    }
    if (typeof value !== "string") {
      errors.push(`${path}.${name} 必须是字符串`);
      continue;
    }
    if (value.length > LIMITS.headerValue) {
      errors.push(`${path}.${name} 不能超过 ${LIMITS.headerValue} 字符`);
      continue;
    }
    headers[name] = value;
  }
  return headers;
}

function readCommands(obj: Record<string, unknown>, errors: string[]): DeclarativeCommand[] {
  const out: DeclarativeCommand[] = [];
  const seen = new Set<string>();
  const items = arrayField(obj, "commands", "commands", errors, LIMITS.commands);
  items.forEach((item, index) => {
    const path = `commands[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} 必须是对象`);
      return;
    }
    const name = requireString(item, "name", `${path}.name`, errors, {
      max: 32,
      pattern: COMMAND_RE,
      patternHint: "字母/数字开头，仅含字母、数字、_、-",
    });
    const template = requireRawText(item, "template", `${path}.template`, errors, LIMITS.template);
    const description = optionalString(item, "description", `${path}.description`, errors, 200);
    if (name) {
      if (seen.has(name)) errors.push(`${path}.name 与前面的命令重复：${name}`);
      seen.add(name);
    }
    out.push({ name, description, template });
  });
  return out;
}

function readPrompts(obj: Record<string, unknown>, errors: string[]): DeclarativePrompt[] {
  const out: DeclarativePrompt[] = [];
  const seen = new Set<string>();
  const items = arrayField(obj, "prompts", "prompts", errors, LIMITS.prompts);
  items.forEach((item, index) => {
    const path = `prompts[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} 必须是对象`);
      return;
    }
    const id = requireString(item, "id", `${path}.id`, errors, {
      max: 64,
      pattern: PROMPT_ID_RE,
    });
    const label = requireString(item, "label", `${path}.label`, errors, { max: 80 });
    const template = requireRawText(item, "template", `${path}.template`, errors, LIMITS.template);
    if (id) {
      if (seen.has(id)) errors.push(`${path}.id 与前面的提示词重复：${id}`);
      seen.add(id);
    }
    out.push({ id, label, template });
  });
  return out;
}

function readHttp(obj: Record<string, unknown>, errors: string[]): DeclarativeHttp[] {
  const out: DeclarativeHttp[] = [];
  const seen = new Set<string>();
  const items = arrayField(obj, "http", "http", errors, LIMITS.http);
  items.forEach((item, index) => {
    const path = `http[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} 必须是对象`);
      return;
    }
    const id = requireString(item, "id", `${path}.id`, errors, { max: 64, pattern: PROMPT_ID_RE });
    const methodRaw = item["method"];
    let method: HttpMethod = "GET";
    if (typeof methodRaw !== "string" || !HTTP_METHODS.has(methodRaw.toUpperCase())) {
      errors.push(`${path}.method 必须是 GET/POST/PUT/PATCH/DELETE/HEAD 之一`);
    } else {
      method = methodRaw.toUpperCase() as HttpMethod;
    }
    const urlTemplate = requireString(item, "urlTemplate", `${path}.urlTemplate`, errors, {
      max: 2_000,
    });
    if (urlTemplate) validateHttpsUrlTemplate(urlTemplate, `${path}.urlTemplate`, errors);
    const headers = readHeaders(item, `${path}.headers`, errors);
    if (id) {
      if (seen.has(id)) errors.push(`${path}.id 与前面的 http 能力重复：${id}`);
      seen.add(id);
    }
    out.push({ id, method, urlTemplate, headers });
  });
  return out;
}

function readTransforms(obj: Record<string, unknown>, errors: string[]): DeclarativeTransform[] {
  const out: DeclarativeTransform[] = [];
  const seen = new Set<string>();
  const items = arrayField(obj, "transforms", "transforms", errors, LIMITS.transforms);
  items.forEach((item, index) => {
    const path = `transforms[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} 必须是对象`);
      return;
    }
    const id = requireString(item, "id", `${path}.id`, errors, { max: 64, pattern: PROMPT_ID_RE });
    const pattern = requireRawText(item, "pattern", `${path}.pattern`, errors, LIMITS.regexSource);
    const replacementRaw = item["replacement"];
    let replacement = "";
    if (typeof replacementRaw !== "string") {
      errors.push(`${path}.replacement 必须是字符串`);
    } else if (replacementRaw.length > LIMITS.template) {
      errors.push(`${path}.replacement 不能超过 ${LIMITS.template} 字符`);
    } else {
      replacement = replacementRaw;
    }
    if (pattern) {
      try {
        new RegExp(pattern, "g");
      } catch {
        errors.push(`${path}.pattern 不是合法正则表达式`);
      }
    }
    const stageRaw = item["stage"];
    let stage: TransformStage = "both";
    if (stageRaw !== undefined && stageRaw !== null) {
      if (typeof stageRaw === "string" && TRANSFORM_STAGES.has(stageRaw)) {
        stage = stageRaw as TransformStage;
      } else {
        errors.push(`${path}.stage 必须是 input / output / both`);
      }
    }
    if (id) {
      if (seen.has(id)) errors.push(`${path}.id 与前面的变换重复：${id}`);
      seen.add(id);
    }
    out.push({ id, pattern, replacement, stage });
  });
  return out;
}

/** 校验并归一化一份插件清单；未知字段被忽略，可选字段补默认值。 */
export function validatePluginManifest(input: unknown): ValidationResult {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["插件文件必须是 JSON 对象"] };
  }
  const errors: string[] = [];

  if (input["schemaVersion"] !== PLUGIN_SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须为 ${PLUGIN_SCHEMA_VERSION}`);
  }
  const id = requireString(input, "id", "id", errors, {
    max: 64,
    pattern: ID_RE,
    patternHint: "字母/数字开头，仅含字母、数字、.、_、-",
  });
  const name = requireString(input, "name", "name", errors, { max: 80 });
  const version = requireString(input, "version", "version", errors, { max: 32 });
  const description = optionalString(
    input,
    "description",
    "description",
    errors,
    LIMITS.description
  );
  const author = optionalString(input, "author", "author", errors, LIMITS.author);

  const commands = readCommands(input, errors);
  const prompts = readPrompts(input, errors);
  const http = readHttp(input, errors);
  const transforms = readTransforms(input, errors);

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      schemaVersion: PLUGIN_SCHEMA_VERSION,
      id,
      name,
      version,
      description,
      author,
      commands,
      prompts,
      http,
      transforms,
    },
  };
}

/** 解析插件 JSON 文本（本地文件 / URL 下载内容）。 */
export function parsePluginJson(text: string): ValidationResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`JSON 解析失败：${e instanceof Error ? e.message : String(e)}`] };
  }
  return validatePluginManifest(raw);
}

/** 后端返回的单条记录可能是对象、JSON 字符串，或包了一层 record_json。 */
export function normalizePluginRecord(input: unknown): PluginRecord | null {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      return null;
    }
  } else if (isPlainObject(input)) {
    const wrapped = input["record_json"] ?? input["recordJson"] ?? input["json"];
    if (typeof wrapped === "string") {
      try {
        raw = JSON.parse(wrapped);
      } catch {
        return null;
      }
    } else {
      // 兼容后端把清单嵌在 manifest / manifest_json 里的记录形状。
      const nested = input["manifest"] ?? input["manifest_json"] ?? input["manifestJson"];
      if (nested !== undefined && nested !== null) {
        let parsedNested: unknown = nested;
        if (typeof nested === "string") {
          try {
            parsedNested = JSON.parse(nested);
          } catch {
            return null;
          }
        }
        if (isPlainObject(parsedNested)) {
          raw = { ...parsedNested, enabled: input["enabled"] ?? parsedNested["enabled"] };
        }
      }
    }
  }
  const result = validatePluginManifest(raw);
  if (!result.ok) return null;
  const enabledRaw = isPlainObject(raw) ? raw["enabled"] : false;
  return {
    ...result.value,
    enabled: typeof enabledRaw === "boolean" ? enabledRaw : false,
  };
}

export function normalizePluginRecords(input: unknown): PluginRecord[] {
  let list: unknown = input;
  if (typeof input === "string") {
    try {
      list = JSON.parse(input);
    } catch {
      return [];
    }
  } else if (isPlainObject(input)) {
    // 兼容 { records: [...] } / { plugins: [...] } 包裹。
    const nested = input["records"] ?? input["plugins"];
    if (Array.isArray(nested)) list = nested;
  }
  if (!Array.isArray(list)) return [];
  const out: PluginRecord[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const record = normalizePluginRecord(item);
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    out.push(record);
  }
  return out;
}

/** 清单 → 落库记录（默认停用，避免安装即静默改写消息）。 */
export function toPluginRecord(manifest: DeclarativePluginManifest, enabled = false): PluginRecord {
  return { ...manifest, enabled };
}

export function pluginCapabilities(manifest: DeclarativePluginManifest): PluginCapability[] {
  const caps: PluginCapability[] = [];
  if (manifest.commands.length > 0) caps.push("command");
  if (manifest.prompts.length > 0) caps.push("prompt");
  if (manifest.http.length > 0) caps.push("http");
  if (manifest.transforms.length > 0) caps.push("transform");
  return caps;
}
