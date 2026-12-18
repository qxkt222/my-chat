// router/hashRouter.ts — 零依赖 hash 路由。
//
// 为什么不用 React Router：B0 只有 17 个平铺面板 + 少量查询参数，
// 一份 parse/build 纯函数 + 一个 hashchange 监听就够；引入路由库会带来
// 额外的包体与迁移成本，而 Tauri 里也没有真正的多页 URL。
//
// 约定：
//   #/panel                → { panel, params: {} }
//   #/chat?conv=<id>       → { panel: "chat", params: { conv: "<id>" } }
//   非法/空 hash           → resolveFallbackPanel()（dashboard 可用则 dashboard，否则第一个可用面板）

import {
  DEFAULT_PANEL,
  isPanelId,
  isPanelAvailable,
  resolveFallbackPanel,
  type PanelId,
} from "./routes";

export interface HashLocation {
  panel: PanelId;
  params: Record<string, string>;
}

const EMPTY_LOCATION: HashLocation = { panel: DEFAULT_PANEL, params: {} };

/**
 * 解析 hash。纯函数、不碰 window，便于单测。
 *
 * 宽容策略：允许带不带 "#"、允许尾斜杠、允许裸面板名 —— 地址栏是用户可编辑的，
 * 没必要因为多一个斜杠就回落到首页。
 */
export function parseHash(rawHash: string): HashLocation {
  const raw = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const queryIndex = raw.indexOf("?");
  const pathPart = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
  const queryPart = queryIndex >= 0 ? raw.slice(queryIndex + 1) : "";
  const token = pathPart.replace(/^\/+/, "").replace(/\/+$/, "");

  return {
    // 已注册但被停用/加载失败的面板同样视为非法：回退 resolveFallbackPanel()（与 useNavStore 同源），参数保留。
    panel: isPanelId(token) && isPanelAvailable(token) ? token : resolveFallbackPanel(),
    params: parseParams(queryPart),
  };
}

function parseParams(query: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (!query) return params;

  for (const piece of query.split("&")) {
    if (!piece) continue;
    const eq = piece.indexOf("=");
    const rawKey = eq >= 0 ? piece.slice(0, eq) : piece;
    const rawValue = eq >= 0 ? piece.slice(eq + 1) : "";
    const key = decode(rawKey);
    if (!key) continue;
    params[key] = decode(rawValue);
  }
  return params;
}

/** 手写 decode：坏掉的 %xx 不应让整条路由崩掉，宁可原样保留。 */
function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 生成 hash 字符串（含前导 "#"）。参数按传入顺序输出，空参数不写 "?"。 */
export function buildHash(panel: PanelId, params?: Record<string, string>): string {
  const search = params ? serializeParams(params) : "";
  return search ? `#/${panel}?${search}` : `#/${panel}`;
}

function serializeParams(params: Record<string, string>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (!key) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  return parts.join("&");
}

/**
 * 写 hash。相同 hash 不重复赋值 —— 重复赋值在部分 WebView 里仍会触发
 * hashchange，造成「navigate 一次、状态回写两次」的无谓重渲染。
 */
export function navigate(panel: PanelId, params?: Record<string, string>): void {
  if (typeof window === "undefined") return;
  const next = buildHash(panel, params);
  if (window.location.hash === next) return;
  window.location.hash = next;
}

function noop(): void {
  // 无 window（node 单测 / SSR）时的清理函数占位
}

/** 订阅 hashchange。回调拿到的是「事件触发时的地址栏」而不是事件负载，兼容手改地址。 */
export function subscribeHash(listener: (location: HashLocation) => void): () => void {
  if (typeof window === "undefined") return noop;
  const onHashChange = (): void => {
    listener(parseHash(window.location.hash));
  };
  window.addEventListener("hashchange", onHashChange);
  return () => window.removeEventListener("hashchange", onHashChange);
}

/** 当前地址栏对应的路由。非浏览器环境回落 dashboard，保证 store 初始化不炸。 */
export function currentLocation(): HashLocation {
  if (typeof window === "undefined") return { panel: EMPTY_LOCATION.panel, params: {} };
  return parseHash(window.location.hash);
}
