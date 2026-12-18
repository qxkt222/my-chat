// plugin/http.ts — 声明式插件的受限网络能力
//
// 约束（任务书冻结）：
//   1. 只允许 https；http / file / data / javascript / 相对地址一律拒绝。
//   2. 首次使用需要显式授权。授权按 (pluginId, httpId) 记录在 localStorage，
//      调用方可以注入 authorize() 弹确认框（PluginsPanelBody 用 ConfirmDialog 实现）；
//      未注入时直接以 authorization-required 拦截并提示，绝不静默放行。
//   3. 不跟随重定向：跟随会把 https 降级成 http 或跳到未知主机，安全边界失效。
//   4. 响应体限制长度，避免一个坏接口把会话撑爆。
//
// 该模块不依赖 Tauri / React，可在 node 单测中注入 fetchImpl。

import type { DeclarativeHttp, HttpMethod } from "./schema";

export type PluginHttpErrorCode =
  | "authorization-required"
  | "authorization-denied"
  | "invalid-url"
  | "forbidden-header"
  | "redirect-blocked"
  | "http-error"
  | "response-too-large"
  | "network-error";

export class PluginHttpError extends Error {
  readonly code: PluginHttpErrorCode;
  readonly status: number | undefined;

  constructor(code: PluginHttpErrorCode, message: string, status?: number) {
    super(message);
    this.name = "PluginHttpError";
    this.code = code;
    this.status = status;
  }
}

export interface HttpAuthorizationRequest {
  pluginId: string;
  httpId: string;
  method: HttpMethod;
  url: string;
}

export interface ExecuteHttpOptions {
  pluginId: string;
  spec: DeclarativeHttp;
  /** 模板变量（会做 URL 编码后替换） */
  variables?: Record<string, string>;
  /** 首次使用时的授权回调；返回 true 才继续。缺省按拒绝处理。 */
  authorize?: (request: HttpAuthorizationRequest) => boolean | Promise<boolean>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 响应正文最多保留多少字符 */
  maxChars?: number;
}

export interface HttpExecutionResult {
  status: number;
  url: string;
  body: string;
  truncated: boolean;
}

const GRANT_KEY = "plugin_http_grants_v1";
const TEMPLATE_RE = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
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
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_CHARS = 100_000;

function storage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function grantKey(pluginId: string, httpId: string): string {
  return `${pluginId}::${httpId}`;
}

function readGrants(): Set<string> {
  const store = storage();
  if (!store) return new Set();
  try {
    const raw = store.getItem(GRANT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
    );
  } catch {
    return new Set();
  }
}

function writeGrants(grants: Set<string>): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(GRANT_KEY, JSON.stringify([...grants]));
  } catch {
    // 配额满 / 隐私模式：授权只在本次运行内存里生效，不阻断请求。
  }
}

export function isHttpGranted(pluginId: string, httpId: string): boolean {
  return readGrants().has(grantKey(pluginId, httpId));
}

export function grantHttp(pluginId: string, httpId: string): void {
  const grants = readGrants();
  grants.add(grantKey(pluginId, httpId));
  writeGrants(grants);
}

export function revokeHttp(pluginId: string, httpId: string): void {
  const grants = readGrants();
  grants.delete(grantKey(pluginId, httpId));
  writeGrants(grants);
}

export function listHttpGrants(pluginId?: string): string[] {
  const prefix = pluginId ? `${pluginId}::` : "";
  return [...readGrants()].filter((key) => key.startsWith(prefix));
}

/** 替换 URL 模板变量并做安全校验。 */
export function buildHttpUrl(template: string, variables: Record<string, string> = {}): URL {
  const filled = template.replace(TEMPLATE_RE, (whole: string, key: string) => {
    const value = variables[key];
    return value === undefined ? whole : encodeURIComponent(value);
  });
  if (filled.includes("{{")) {
    throw new PluginHttpError("invalid-url", "URL 模板仍有未填写的变量");
  }
  let url: URL;
  try {
    url = new URL(filled);
  } catch {
    throw new PluginHttpError("invalid-url", `URL 非法：${filled}`);
  }
  if (url.protocol !== "https:") {
    throw new PluginHttpError("invalid-url", `只允许 https:// 请求，收到 ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new PluginHttpError("invalid-url", "URL 不允许包含账号密码");
  }
  return url;
}

function sanitizeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (FORBIDDEN_HEADERS.has(name.toLowerCase())) {
      throw new PluginHttpError("forbidden-header", `不允许覆盖 header：${name}`);
    }
    out[name] = value;
  }
  return out;
}

/**
 * 执行一条声明的 http 能力。未授权时：
 *   - 有 authorize 回调 → 交给它询问用户，true 则写入授权并继续；
 *   - 没有 → 抛 authorization-required，由 UI 提示用户去插件面板授权。
 */
export async function executeHttp(options: ExecuteHttpOptions): Promise<HttpExecutionResult> {
  const {
    pluginId,
    spec,
    variables = {},
    authorize,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxChars = DEFAULT_MAX_CHARS,
  } = options;

  const url = buildHttpUrl(spec.urlTemplate, variables);

  if (!isHttpGranted(pluginId, spec.id)) {
    if (!authorize) {
      throw new PluginHttpError(
        "authorization-required",
        `插件「${pluginId}」请求访问 ${url.host}，请先在插件面板授权该网络能力`
      );
    }
    const request: HttpAuthorizationRequest = {
      pluginId,
      httpId: spec.id,
      method: spec.method,
      url: url.toString(),
    };
    const allowed = await authorize(request);
    if (!allowed) {
      throw new PluginHttpError("authorization-denied", "用户拒绝了本次网络请求授权");
    }
    grantHttp(pluginId, spec.id);
  }

  const headers = sanitizeHeaders(spec.headers);

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: spec.method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new PluginHttpError(
      "network-error",
      `请求失败：${e instanceof Error ? e.message : String(e)}`
    );
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    throw new PluginHttpError(
      "redirect-blocked",
      "请求被重定向，出于安全考虑已拒绝",
      response.status
    );
  }
  if (!response.ok) {
    throw new PluginHttpError("http-error", `接口返回 HTTP ${response.status}`, response.status);
  }

  let body: string;
  try {
    body = await response.text();
  } catch (e) {
    throw new PluginHttpError(
      "network-error",
      `读取响应失败：${e instanceof Error ? e.message : String(e)}`,
      response.status
    );
  }

  const truncated = body.length > maxChars;
  return {
    status: response.status,
    url: response.url || url.toString(),
    body: truncated ? body.slice(0, maxChars) : body,
    truncated,
  };
}
