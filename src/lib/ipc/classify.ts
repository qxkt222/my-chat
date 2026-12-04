import type { ErrorKind } from "@/types";

// ── 错误分类（错误命名化）──────────────────────────────
// Rust 侧把上游错误统一格式化为 `API error {status}: {text}`，前端在这里按
// 类型归类，让气泡能按 kind 渲染差异化文案与重试建议（限流/超时/拒绝/未知）。

export interface ClassifiedError {
  kind: ErrorKind;
  message: string;
}

/**
 * Rust 侧结构化状态码：`API error {status}: {body}`（chat.rs），
 * 以及常见的 `HTTP 504` / `status code: 500` / `error code 429` 写法。
 */
const STATUS_CODE_RE =
  /\b(?:api\s+error|http(?:\s+status)?(?:\s+code)?|status(?:\s+code)?|error\s+code)\s*[:=]?\s*(\d{3})\b/i;

/** 无结构化前缀时的裸 5xx：只认开头或 HTTP/status/code/error 之后的 3 位数。 */
const BARE_5XX_RE = /(?:^|\b(?:http|status|code|error)[\s:=-]*)(5\d{2})(?!\d)/i;

function classifyStatus(status: number): ErrorKind | null {
  if (status === 429) return "rate_limit";
  if (status === 401 || status === 403) return "auth";
  // 500/502/503/504/529 等 5xx 都是服务端侧失败。现有枚举里 overload 的
  // 标题/提示就是「服务过载 (5xx)」，选它最接近；timeout 只留给真正的
  // 客户端超时文案（504 的 Gateway Timeout 也按服务端错误处理）。
  if (status >= 500 && status <= 599) return "overload";
  return null;
}

/**
 * 把错误字符串分类为结构化错误（带 kind），用于差异化横幅渲染。
 *
 * Rust 的真实超时文案是中文（net.rs：`首字节超时（180 秒无响应）` /
 * `响应超时（60 秒无数据）`），只匹配英文会让每次真实超时都归 unknown，
 * 既没有超时标题/提示，也没有重试按钮。
 */
export function classifyError(raw: string): ClassifiedError {
  const s = raw || "";
  const lower = s.toLowerCase();

  // 1) 结构化状态码优先：`API error 504: Gateway Timeout` 里的 "timeout"
  //    不能把服务端 5xx 误判成客户端超时。
  const statusMatch = STATUS_CODE_RE.exec(s);
  if (statusMatch) {
    const kind = classifyStatus(Number(statusMatch[1]));
    if (kind) return { kind, message: s };
  }

  if (/\b429\b|rate.?limit|too many requests|限流/i.test(lower))
    return { kind: "rate_limit", message: s };
  // 裸 5xx 码先于 timeout：`504 Gateway Timeout` 是服务端失败，按现有枚举
  // 归 overload；timeout 只给真正的超时文案（含中文）。
  if (BARE_5XX_RE.test(s)) return { kind: "overload", message: s };
  // 中文「超时」是 Rust 超时文案的唯一共同特征（英文 path 仍保留）。
  if (/timeout|timed out|deadline|took too long|etimedout|超时/i.test(lower))
    return { kind: "timeout", message: s };
  if (/\b(?:401|403)\b|unauthorized|forbidden|invalid api key|permission/i.test(lower))
    return { kind: "auth", message: s };
  if (
    /overloaded|capacity|busy|temporarily unavailable|server error|bad gateway|service unavailable|internal server error/i.test(
      lower
    )
  )
    return { kind: "overload", message: s };
  if (/refused|rejected|econnrefused|connection refused|certificate|ssl|dns/i.test(lower))
    return { kind: "rejected", message: s };
  return { kind: "unknown", message: s };
}

/** 错误横幅标题的 i18n key（按 kind）——保持纯函数，渲染层用 t() 取文案 */
export function errorTitleKey(kind: ErrorKind): string {
  switch (kind) {
    case "rate_limit":
      return "error.rateLimitTitle";
    case "timeout":
      return "error.timeoutTitle";
    case "auth":
      return "error.authTitle";
    case "overload":
      return "error.overloadTitle";
    case "rejected":
      return "error.rejectedTitle";
    default:
      return "error.genericTitle";
  }
}

/** 错误重试建议的 i18n key（按 kind）——null = 不显示 */
export function errorHintKey(kind: ErrorKind): string | null {
  switch (kind) {
    case "rate_limit":
      return "error.rateLimitHint";
    case "timeout":
      return "error.timeoutHint";
    case "auth":
      return "error.authHint";
    case "overload":
      return "error.overloadHint";
    case "rejected":
      return "error.rejectedHint";
    default:
      return null;
  }
}
