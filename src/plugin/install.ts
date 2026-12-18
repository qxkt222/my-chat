// plugin/install.ts — 插件安装来源校验：本地文本由 store 直接解析，URL 在这里拉取
//
// URL 安装只允许 https，并且拒绝跟随重定向（详见 ./http.ts 的同一条理由），
// 因此下载阶段就能挡住 http/内网重定向/超大响应，不会把问题留到落库之后。

export const MAX_PLUGIN_BYTES = 256 * 1024;

export type PluginInstallErrorCode = "invalid-url" | "insecure-url" | "fetch-failed" | "too-large";

export class PluginInstallError extends Error {
  readonly code: PluginInstallErrorCode;

  constructor(code: PluginInstallErrorCode, message: string) {
    super(message);
    this.name = "PluginInstallError";
    this.code = code;
  }
}

/** 校验安装 URL；非 https 在发起任何网络请求之前就被拒绝。 */
export function assertInstallUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new PluginInstallError("invalid-url", "URL 不能为空");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new PluginInstallError("invalid-url", `URL 非法：${trimmed}`);
  }
  if (url.protocol !== "https:") {
    throw new PluginInstallError("insecure-url", "只允许从 https:// 安装插件");
  }
  if (url.username || url.password) {
    throw new PluginInstallError("invalid-url", "URL 不允许包含账号密码");
  }
  return url;
}

/** 下载插件 JSON 文本；任何失败都以 PluginInstallError 抛出，便于 UI 统一展示。 */
export async function fetchPluginJson(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 15_000
): Promise<string> {
  const url = assertInstallUrl(rawUrl);

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new PluginInstallError(
      "fetch-failed",
      `下载失败：${e instanceof Error ? e.message : String(e)}`
    );
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    throw new PluginInstallError("insecure-url", "下载地址发生重定向，已拒绝");
  }
  if (!response.ok) {
    throw new PluginInstallError("fetch-failed", `下载失败：HTTP ${response.status}`);
  }

  let finalUrl: URL | null = null;
  if (response.url) {
    try {
      finalUrl = new URL(response.url);
    } catch {
      finalUrl = null;
    }
  }
  if (finalUrl && finalUrl.protocol !== "https:") {
    throw new PluginInstallError("insecure-url", "下载被重定向到非 https 地址，已拒绝");
  }

  let declaredLength: number | null = null;
  try {
    const header = response.headers.get("content-length");
    declaredLength = header ? Number(header) : null;
  } catch {
    declaredLength = null;
  }
  if (
    declaredLength !== null &&
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_PLUGIN_BYTES
  ) {
    throw new PluginInstallError("too-large", `插件文件超过 ${MAX_PLUGIN_BYTES} 字节上限`);
  }

  let text: string;
  try {
    text = await response.text();
  } catch (e) {
    throw new PluginInstallError(
      "fetch-failed",
      `读取下载内容失败：${e instanceof Error ? e.message : String(e)}`
    );
  }
  if (text.length > MAX_PLUGIN_BYTES) {
    throw new PluginInstallError("too-large", `插件文件超过 ${MAX_PLUGIN_BYTES} 字符上限`);
  }
  return text;
}
