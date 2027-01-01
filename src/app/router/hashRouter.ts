// app/router/hashRouter.ts — 零依赖 hash 路由（FC-13，沿用旧 router/hashRouter 思路并升级 v3）：
//   #/<panelId>?k=v[&…]；宽容解析（可带/不带 "#"、尾斜杠、裸面板名、坏 %xx 原样保留）。
// 旧链接兼容：
//   · 旧 legacyView 别名：translation → translate、drawing → draw、home → dashboard；
//   · settings 旧 tab 别名：performance|reports → reports（页内）；app-plugins → plugins?tab=installed（跨面板）；
//   · 非法/停用/失败面板 → resolveFallbackPanel（dashboard 可用则 dashboard，否则第一个可用面板）；
//   · 跨空间深链：直接进入某面板时由壳把当前空间切到该面板的 space（不改正空间偏好）。
// 本文件为纯函数 + window 胶水；不依赖 React。

import { BUILTIN_PANEL_IDS } from "@/panels/loaders";
import type { Space } from "@/panels/types";

export const DEFAULT_PANEL_ID = "dashboard";

/** 旧 legacyView / 旧称 → 面板 id（FC-13）。 */
export const ROUTE_ALIASES: Readonly<Record<string, string>> = {
  translation: "translate",
  drawing: "draw",
  home: "dashboard",
  index: "dashboard",
};

/** settings 面板内旧页签 → 新页签（03 §1.5：performance 与 reports 合并为 reports）。 */
export const SETTINGS_TAB_ALIASES: Readonly<Record<string, string>> = {
  performance: "reports",
  reports: "reports",
  appearance: "appearance",
  generation: "generation",
  kernel: "kernel",
  data: "data",
  voice: "voice",
  shortcuts: "shortcuts",
  extensions: "extensions",
  about: "about",
};

/** 旧 settings tab `app-plugins` → 面板 plugins?tab=installed（跨面板别名）。 */
export const LEGACY_APP_PLUGINS_TAB = "app-plugins";

/** 旧 9 个内置 settings 页签（兼容校验/测试）。 */
export const LEGACY_SETTINGS_TABS: readonly string[] = [
  "appearance",
  "generation",
  "data",
  "voice",
  "shortcuts",
  "about",
  "app-plugins",
  "reports",
  "performance",
];

/** 新 9 个 settings 页签（03 §1.5）。 */
export const NEW_SETTINGS_TABS: readonly string[] = [
  "appearance",
  "generation",
  "kernel",
  "data",
  "voice",
  "shortcuts",
  "extensions",
  "about",
  "reports",
];

export interface HashLocation {
  /** 规范化后的面板 id（别名已解析；未校验是否注册）。 */
  panelId: string;
  params: Record<string, string>;
}

export interface RouteLocation extends HashLocation {
  /** 原始 hash（未规范化）。 */
  raw: string;
  /** 是否发生了别名/回退重定向。 */
  redirected: boolean;
  /** 面板所属空间（由调用方提供 def 时出现）。 */
  space?: Space;
}

export interface RouteResolveOptions {
  /** 面板 id 是否已注册（缺省：27 个内置 id）。 */
  isKnown?: (id: string) => boolean;
  /** 面板是否可用（缺省同 isKnown）。 */
  isAvailable?: (id: string) => boolean;
  /** 回退落点（缺省 dashboard；dashboard 不可用时由调用方按 resolveFallbackPanel 传入）。 */
  fallback?: string;
  /** 面板空间查询（用于跨空间深链自动切空间）。 */
  spaceOf?: (id: string) => Space | undefined;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const BUILTIN_ID_SET: ReadonlySet<string> = new Set<string>(BUILTIN_PANEL_IDS);

function defaultIsKnown(id: string): boolean {
  return BUILTIN_ID_SET.has(id);
}

/** 解析查询串（宽容：空段跳过、坏 %xx 原样保留、重复键后者覆盖）。 */
export function parseParams(query: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (query === "") return params;
  for (const piece of query.split("&")) {
    if (piece === "") continue;
    const eq = piece.indexOf("=");
    const rawKey = eq >= 0 ? piece.slice(0, eq) : piece;
    const rawValue = eq >= 0 ? piece.slice(eq + 1) : "";
    const key = decode(rawKey);
    if (key === "") continue;
    params[key] = decode(rawValue);
  }
  return params;
}

/** 序列化参数（按传入顺序；空键跳过）。 */
export function serializeParams(params: Record<string, string>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (key === "") continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  return parts.join("&");
}

/** 解析 hash（纯函数）：去掉 "#"、前导/尾随斜杠与查询串；不做别名/回退。 */
export function parseHash(rawHash: string): HashLocation {
  const raw = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const queryIndex = raw.indexOf("?");
  const pathPart = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
  const queryPart = queryIndex >= 0 ? raw.slice(queryIndex + 1) : "";
  const token = decode(pathPart.replace(/^\/+/, "").replace(/\/+$/, ""));
  return {
    panelId: token === "" ? DEFAULT_PANEL_ID : token,
    params: parseParams(queryPart),
  };
}

/** 生成 hash（含前导 "#"）；空参数不写 "?"。 */
export function buildHash(panelId: string, params?: Record<string, string>): string {
  const search = params === undefined ? "" : serializeParams(params);
  return search === "" ? `#/${panelId}` : `#/${panelId}?${search}`;
}

/** 规范化导航目标：接受 `#/panel?…`、`/panel?…`、裸 `panel`；返回带 "#/" 前缀的 hash。 */
export function normalizeTargetHash(target: string): string {
  const trimmed = target.trim();
  if (trimmed.startsWith("#/")) return trimmed;
  if (trimmed.startsWith("#")) return `#/${trimmed.slice(1).replace(/^\/+/, "")}`;
  if (trimmed.startsWith("/")) return `#${trimmed}`;
  const hasQuery = trimmed.includes("?");
  if (!hasQuery && !trimmed.includes("/")) return `#/${trimmed}`;
  return `#/${trimmed}`;
}

/**
 * 完整路由解析：解析 → 别名 → settings tab 别名 → 可用性校验 → 回退。
 * @param rawHash window.location.hash 或任意 hash 字符串
 */
export function resolveRoute(rawHash: string, opts: RouteResolveOptions = {}): RouteLocation {
  const isKnown = opts.isKnown ?? defaultIsKnown;
  const isAvailable = opts.isAvailable ?? isKnown;
  const fallback = opts.fallback ?? DEFAULT_PANEL_ID;
  const parsed = parseHash(rawHash);
  let panelId = ROUTE_ALIASES[parsed.panelId] ?? parsed.panelId;
  let params = parsed.params;
  let redirected = panelId !== parsed.panelId;

  // settings 旧页签别名
  if (panelId === "settings" && params["tab"] !== undefined) {
    const tab = params["tab"];
    if (tab === LEGACY_APP_PLUGINS_TAB) {
      panelId = "plugins";
      params = { ...params, tab: "installed" };
      redirected = true;
    } else {
      const mapped = SETTINGS_TAB_ALIASES[tab];
      if (mapped !== undefined && mapped !== tab) {
        params = { ...params, tab: mapped };
        redirected = true;
      }
    }
  }

  // 可用性校验：未知/停用/失败 → 回退（回退目标自身不可用时兜底 dashboard）
  if (!isKnown(panelId) || !isAvailable(panelId)) {
    const target = isAvailable(fallback) ? fallback : DEFAULT_PANEL_ID;
    return {
      panelId: target,
      params: target === panelId ? params : {},
      raw: rawHash,
      redirected: true,
    };
  }

  const space = opts.spaceOf?.(panelId);
  return {
    panelId,
    params,
    raw: rawHash,
    redirected,
    ...(space === undefined ? {} : { space }),
  };
}

/** 当前地址栏对应的路由（无 window 回落 dashboard）。 */
export function readWindowHash(
  win: Window | undefined = typeof window === "undefined" ? undefined : window
): string {
  return win === undefined ? "" : win.location.hash;
}

/** 写 hash：相同 hash 不重复赋值；replace 用 history.replaceState 并手动派发 hashchange。 */
export function navigateHash(
  target: string,
  opts: { replace?: boolean } = {},
  win: Window | undefined = typeof window === "undefined" ? undefined : window
): void {
  if (win === undefined) return;
  const next = normalizeTargetHash(target);
  if (opts.replace === true) {
    if (win.location.hash === next) return;
    win.history.replaceState(null, "", next);
    win.dispatchEvent(new Event("hashchange"));
    return;
  }
  if (win.location.hash === next) return;
  win.location.hash = next;
}

/** 订阅 hashchange（回调拿到事件触发时地址栏的原始 hash）。 */
export function subscribeHash(
  listener: (rawHash: string) => void,
  win: Window | undefined = typeof window === "undefined" ? undefined : window
): () => void {
  if (win === undefined) return () => undefined;
  const onHashChange = (): void => {
    listener(win.location.hash);
  };
  win.addEventListener("hashchange", onHashChange);
  return () => {
    win.removeEventListener("hashchange", onHashChange);
  };
}
