// plugins/v3/permissions.ts — mychat plugin v3 能力令牌词表 + 风险分级 + 沙箱 RPC 白名单（FC-03 / 03 §5.7）。
//
// 词表与内核 @mychat/kernel-plugins/src/pure.ts 逐项对齐（docs/plugin-v3-contract.md §4）：
//   · UI 半（manifest.permissions）：低风险精确令牌 + 中风险 host:* 安全子集 + net:fetch:<https origin>
//     + kernel:<ns>[.read]（<ns> ∈ 28 个 my-chat Remote 命名空间）；host:fs:appdata/* / host:components /
//     host:app / host:voice / host:backup 不授予 v3（出现即非法）。
//   · Host 半（host.permissions）：tools:register / storage:domain / llm:provider / web:provider / schedule /
//     fs:workspace / fs:appdata / process:spawn / credentials:use-ref / remote:expose / net:outbound:<domains>。
//   · 风险分级（安装确认三级）：low = UI 低风险；medium = 其余 UI 令牌；high = Host 半（host.bundle + host:<perm>）。
// 命名空间词表与只读方法判定直接复用壳的 `@/kernel/remote/registry`（只读导入，不复制第二份）。

import { MYCHAT_NAMESPACES, isReadOnlyMethod } from "@/kernel/remote/registry";

/** 低风险 UI 令牌（直接可）。 */
export const UI_PERMISSION_LOW: ReadonlySet<string> = new Set([
  "ui:notify",
  "ui:navigate",
  "ui:palette",
  "ui:command",
  "ui:inspector",
  "ui:statusbar",
  "storage:kv",
  "settings:kv",
]);

/** 中风险 UI 精确令牌（勾选确认）。 */
export const UI_PERMISSION_MEDIUM: ReadonlySet<string> = new Set([
  "host:dialog",
  "host:window",
  "host:clipboard",
  "host:opener",
  "host:notify",
]);

/** Host 半令牌词表（03 §5.2）。 */
export const HOST_PERMISSION_EXACT: ReadonlySet<string> = new Set([
  "tools:register",
  "storage:domain",
  "llm:provider",
  "web:provider",
  "schedule",
  "fs:workspace",
  "fs:appdata",
  "process:spawn",
  "credentials:use-ref",
  "remote:expose",
]);

/** 不授予 v3 的内置面板专用令牌（出现即 invalid-permission，语义提示用）。 */
export const V3_FORBIDDEN_HOST_TOKENS: readonly string[] = [
  "host:fs:appdata/",
  "host:components",
  "host:app",
  "host:voice",
  "host:backup",
];

/** v2 权限名 → v3 能力令牌（FC-03 / 03 §5.3 映射表）。 */
export const V2_PERMISSION_MAP: Readonly<Record<string, string>> = {
  notify: "ui:notify",
  navigate: "ui:navigate",
  storage: "storage:kv",
  http: "net:fetch",
  settings: "settings:kv",
};

const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;
// 与 kernel-plugins pure.ts 的 DOMAIN_RE 同口径。
const DOMAIN_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

export const MYCHAT_NAMESPACE_SET: ReadonlySet<string> = new Set<string>(MYCHAT_NAMESPACES);

function isHttpsOrigin(value: string): boolean {
  if (!ORIGIN_RE.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.origin === value.replace(/\/$/, "") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

/** 解析 `kernel:<ns>` / `kernel:<ns>.read` 令牌（非法返回 null）。 */
export function parseKernelToken(token: string): { ns: string; level: "write" | "read" } | null {
  if (!token.startsWith("kernel:")) return null;
  const rest = token.slice("kernel:".length);
  if (rest.endsWith(".read")) {
    const ns = rest.slice(0, -".read".length);
    if (ns === "" || ns.includes(".")) return null;
    return { ns, level: "read" };
  }
  if (rest === "" || rest.includes(".")) return null;
  return { ns: rest, level: "write" };
}

export function isValidUiPermission(token: unknown): token is string {
  if (typeof token !== "string" || token.length === 0 || token.length > 200) return false;
  if (UI_PERMISSION_LOW.has(token) || UI_PERMISSION_MEDIUM.has(token)) return true;
  if (token.startsWith("net:fetch:")) return isHttpsOrigin(token.slice("net:fetch:".length));
  if (token.startsWith("kernel:")) {
    const parsed = parseKernelToken(token);
    return parsed !== null && MYCHAT_NAMESPACE_SET.has(parsed.ns);
  }
  return false;
}

export function isValidHostPermission(token: unknown): token is string {
  if (typeof token !== "string" || token.length === 0 || token.length > 400) return false;
  if (HOST_PERMISSION_EXACT.has(token)) return true;
  if (token.startsWith("net:outbound:")) {
    const rest = token.slice("net:outbound:".length);
    if (rest === "") return false;
    const domains = rest.split(",");
    return domains.length <= 16 && domains.every((d) => d.length <= 253 && DOMAIN_RE.test(d));
  }
  return false;
}

export type PermissionTier = "low" | "medium" | "high";

export interface PermissionRisk {
  tier: PermissionTier;
  token: string;
}

/** 单个 UI 令牌的风险分级（high 只来自 Host 半）。 */
export function classifyUiPermission(token: string): PermissionTier {
  return UI_PERMISSION_LOW.has(token) ? "low" : "medium";
}

export interface RiskInput {
  permissions: readonly string[];
  host?: { permissions: readonly string[] } | null | undefined;
}

/**
 * 安装确认三级风险表（内核 `inspectZip().risks` 同形）：逐令牌 {tier, token}；
 * 含 Host 半时追加 `{tier:'high', token:'host.bundle'}` 与每个 `host:<perm>`。
 */
export function describePermissionRisks(input: RiskInput): PermissionRisk[] {
  const out: PermissionRisk[] = input.permissions.map((token) => ({
    tier: classifyUiPermission(token),
    token,
  }));
  if (input.host != null) {
    out.push({ tier: "high", token: "host.bundle" });
    for (const perm of input.host.permissions) out.push({ tier: "high", token: `host:${perm}` });
  }
  return out;
}

export function risksByTier(risks: readonly PermissionRisk[]): Record<PermissionTier, string[]> {
  const grouped: Record<PermissionTier, string[]> = { low: [], medium: [], high: [] };
  for (const risk of risks) grouped[risk.tier].push(risk.token);
  return grouped;
}

// ── 沙箱能力 RPC 白名单 ───────────────────────────────────────────────

export type KernelAccessDecision =
  | { allowed: true; level: "write" | "read" }
  | {
      allowed: false;
      reason: "namespace-not-declared" | "read-only" | "invalid-namespace";
      message: string;
    };

/**
 * 判定沙箱内 `kernel.rpc(ns, method, args)` 是否被 manifest.permissions 放行：
 *   · `kernel:<ns>` → 该 ns 任意方法（write）；`kernel:<ns>.read` → 仅 `isReadOnlyMethod` 放行的方法；
 *   · `<ns>` 必须在 28 个 my-chat Remote 命名空间内（DSH 原生命名空间不在 v3 词表内）；
 *   · 未声明 → namespace-not-declared；声明只读但调用写方法 → read-only。
 */
export function authorizeKernelCall(
  permissions: readonly string[],
  ns: string,
  method: string
): KernelAccessDecision {
  if (!MYCHAT_NAMESPACE_SET.has(ns)) {
    return {
      allowed: false,
      reason: "invalid-namespace",
      message: `命名空间 "${ns}" 不在 v3 可授予的 28 个 my-chat 命名空间内`,
    };
  }
  let best: "write" | "read" | null = null;
  for (const token of permissions) {
    const parsed = parseKernelToken(token);
    if (parsed === null || parsed.ns !== ns) continue;
    if (parsed.level === "write") {
      best = "write";
      break;
    }
    best = "read";
  }
  if (best === null) {
    return {
      allowed: false,
      reason: "namespace-not-declared",
      message: `插件未声明 kernel:${ns} 能力，拒绝调用 ${ns}/${method}`,
    };
  }
  if (best === "read" && !isReadOnlyMethod(method)) {
    return {
      allowed: false,
      reason: "read-only",
      message: `插件只声明了 kernel:${ns}.read，拒绝写方法 ${ns}/${method}`,
    };
  }
  return { allowed: true, level: best };
}

/** `net:fetch:<origin>` 白名单判定（url 必须 https 且 origin 恰好等于某条声明的 origin）。 */
export function authorizeNetFetch(
  permissions: readonly string[],
  url: string
): { allowed: true; origin: string } | { allowed: false; origin: string | null; message: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, origin: null, message: "URL 非法" };
  }
  if (parsed.protocol !== "https:") {
    return { allowed: false, origin: parsed.origin, message: "net.fetch 仅允许 https" };
  }
  const origin = parsed.origin;
  const token = `net:fetch:${origin}`;
  if (permissions.includes(token)) return { allowed: true, origin };
  return { allowed: false, origin, message: `插件未声明 ${token} 能力，拒绝访问 ${url}` };
}

export interface HostCapabilitySpec {
  /** 令牌（manifest.permissions 中的 host:* 精确令牌）。 */
  token: string;
  /** 宿主桥方法（host.dialog.openFile 等）。 */
  method: string;
}

const HOST_CAPABILITIES: Readonly<Record<string, HostCapabilitySpec>> = {
  "host:dialog.openFile": { token: "host:dialog", method: "dialog.openFile" },
  "host:window.openSecondary": { token: "host:window", method: "window.openSecondary" },
  "host:window.closeSelf": { token: "host:window", method: "window.closeSelf" },
  "host:clipboard.readText": { token: "host:clipboard", method: "clipboard.readText" },
  "host:clipboard.writeText": { token: "host:clipboard", method: "clipboard.writeText" },
  "host:opener.openUrl": { token: "host:opener", method: "opener.openUrl" },
  "host:opener.revealPath": { token: "host:opener", method: "opener.revealPath" },
  "host:notify.notify": { token: "host:notify", method: "notify.notify" },
};

export function resolveHostCapability(capability: string): HostCapabilitySpec | null {
  return HOST_CAPABILITIES[capability] ?? null;
}

/** 沙箱 host 代理允许的 capability 名（UI 半可调用的安全子集）。 */
export const SANDBOX_HOST_CAPABILITIES: readonly string[] = Object.keys(HOST_CAPABILITIES);
