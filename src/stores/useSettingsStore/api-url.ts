// stores/useSettingsStore/api-url.ts — api_url 归一化（从 useSettingsStore.ts 拆出）
//
// 与 Rust `normalize_api_url` 保持同一套判定，避免「前端能存、后端自愈丢弃」。

/** api_url 归一化结果；reason 供向导选择提示文案。 */
export type ApiUrlNormalization =
  | { ok: true; url: string; changed: boolean }
  | { ok: false; reason: "empty" | "scheme" | "invalid" };

/** 无 scheme 的输入是否「像主机名」——避免把误贴的 API key 补成 http://sk-xxx */
function looksLikeHost(parsed: URL): boolean {
  const host = parsed.hostname;
  return (
    host === "localhost" ||
    host.includes(".") ||
    host.startsWith("[") || // IPv6 字面量（URL.hostname 带动方括号）
    parsed.port !== ""
  );
}

/**
 * 把用户输入的 api_url 归一化为 http(s) 地址（T-033）。
 *
 * - 缺 scheme 且形如 `host:port/path` → 自动补 `http://`；
 * - 非 http(s) scheme → 拒绝（reason: "scheme"），不允许保存；
 * - 保存前统一去首尾空白与尾斜杠。
 *
 * 与 Rust `normalize_api_url` 保持同一套判定，避免「前端能存、后端自愈丢弃」。
 */
export function normalizeApiUrl(raw: string): ApiUrlNormalization {
  const input = raw.trim();
  if (!input) return { ok: false, reason: "empty" };
  if (/[\s\u0000-\u001f\u007f]/.test(input)) return { ok: false, reason: "invalid" };

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(input);
  let candidate: string;
  if (schemeMatch) {
    const scheme = schemeMatch[1]?.toLowerCase() ?? "";
    if (scheme !== "http" && scheme !== "https") return { ok: false, reason: "scheme" };
    candidate = input;
  } else {
    if (input.startsWith("/") || input.startsWith("\\")) {
      return { ok: false, reason: "invalid" };
    }
    candidate = `http://${input}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "scheme" };
  }
  if (!parsed.hostname) return { ok: false, reason: "invalid" };
  if (!schemeMatch && !looksLikeHost(parsed)) return { ok: false, reason: "invalid" };

  const url = candidate.replace(/\/+$/, "");
  return { ok: true, url, changed: url !== raw };
}
