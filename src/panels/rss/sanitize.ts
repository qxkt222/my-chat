// panels/rss/sanitize.ts — 阅读视图的客户端 HTML 净化（W9-A；03 §4.4「条目 HTML 一律经 sanitize」）。
// 内核入库前已用 linkedom 白名单重建净化一次（kernel-rss/src/sanitize.ts）；前端不信任存储内容，二次净化：
//   · DOMParser 解析 → 白名单元素重建 React 元素（不使用 dangerouslySetInnerHTML，脚本/事件属性天然无法注入）；
//   · 丢弃 script/style/iframe/object/embed/form/svg/math/template 等元素及其内容；未知元素仅保留子节点；
//   · 只透传白名单属性；class/id/style/on* 一律剥离；链接加 rel="noopener noreferrer nofollow" + target="_blank"；
//   · URL 仅 http/https（a 另放行 mailto；img 另放行 base64 png/jpeg/gif/webp data:），
//     控制字符/空白/HTML 实体混淆的 `javascript:` 等一律拒绝（相对地址按 baseUrl 解析后复检）。
// 无 DOMParser 的环境（纯 node）退化为纯文本，绝不拼接 HTML。
import { Fragment, createElement, type ReactElement, type ReactNode } from "react";

export const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "img",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "hr",
  "span",
  "div",
  "sub",
  "sup",
  "dl",
  "dt",
  "dd",
  "mark",
  "small",
  "q",
  "cite",
  "abbr",
  "time",
]);

export const DROPPED_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "optgroup",
  "svg",
  "math",
  "template",
  "noscript",
  "link",
  "meta",
  "base",
  "title",
  "head",
  "frameset",
  "frame",
  "applet",
  "audio",
  "video",
  "source",
  "track",
  "canvas",
  "dialog",
  "marquee",
  "xmp",
  "plaintext",
  "noembed",
  "noframes",
  "portal",
  "slot",
  "prog",
  "progress",
  "meter",
  "details",
  "summary",
  "map",
  "area",
  "param",
  "picture",
  "bgsound",
  "isindex",
  "keygen",
]);

const VOID_TAGS: ReadonlySet<string> = new Set(["br", "hr", "img"]);

// 每个标签允许透传的属性（其余属性一律剥离）。
const ALLOWED_ATTRS: Readonly<Record<string, readonly string[]>> = {
  a: ["title"],
  img: ["alt", "title", "width", "height"],
  ol: ["start"],
  td: ["colspan", "rowspan"],
  th: ["colspan", "rowspan"],
  time: ["datetime"],
};

export interface SafeUrlOptions {
  allowMailto?: boolean;
  allowDataImage?: boolean;
  baseUrl?: string | null;
}

/**
 * 返回可安全渲染的 URL；不安全返回 null。
 * 步骤：去控制字符/空白 → 识别 scheme → 相对地址按 baseUrl 解析 → 复检协议白名单。
 */
export function safeUrl(raw: unknown, options: SafeUrlOptions = {}): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > 4096) return null;
  // 去掉 C0/C1 控制字符、零宽字符与所有空白（压缩 `java\tscript:`、`java\nscript:`、` javascript:`）。
  const compact = trimmed.replace(
    /[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g,
    ""
  );
  if (compact === "") return null;
  const lower = compact.toLowerCase();
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/.exec(lower);
  if (schemeMatch === null) {
    // 无 scheme：相对引用；协议相对 `//host/path` 也视为相对，按 baseUrl 解析后只允许 http(s)。
    const base = options.baseUrl ?? null;
    if (base === null || base === "") return null;
    try {
      const resolved = new URL(trimmed, base);
      if (resolved.protocol === "http:" || resolved.protocol === "https:")
        return resolved.toString();
      return null;
    } catch {
      return null;
    }
  }
  const scheme = schemeMatch[1] ?? "";
  if (scheme === "http" || scheme === "https") return compact;
  if (scheme === "mailto" && options.allowMailto === true) return compact;
  if (
    scheme === "data" &&
    options.allowDataImage === true &&
    /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(compact)
  ) {
    return compact;
  }
  return null;
}

export interface SanitizeOptions {
  /** 文章 / feed 的 URL：用于解析相对链接与相对图片。 */
  baseUrl?: string | null;
  /** 点击安全外链时回调（阅读面板接 host.opener.openUrl；不提供时仅 target=_blank 默认行为被阻止）。 */
  onOpenExternal?: ((url: string) => void) | undefined;
}

function allowedAttr(tag: string, name: string, value: string): string | null {
  const list = ALLOWED_ATTRS[tag];
  if (list === undefined || !list.includes(name)) return null;
  if (name === "width" || name === "height" || name === "colspan" || name === "rowspan") {
    return /^\d{1,5}$/.test(value.trim()) ? value.trim() : null;
  }
  if (name === "start") return /^-?\d{1,6}$/.test(value.trim()) ? value.trim() : null;
  return value.slice(0, 500);
}

function h(
  tag: string,
  props: Record<string, unknown>,
  children: ReactNode[],
  key: string
): ReactElement {
  if (VOID_TAGS.has(tag)) return createElement(tag, { key, ...props }) as ReactElement;
  return createElement(tag, { key, ...props }, ...children) as ReactElement;
}

function convertNode(node: Node, path: string, options: SanitizeOptions): ReactNode {
  if (node.nodeType === 3) {
    const text = node.nodeValue ?? "";
    return text === "" ? null : text;
  }
  if (node.nodeType !== 1) return null; // 注释 / 其它节点丢弃
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (DROPPED_TAGS.has(tag)) return null;
  const children: ReactNode[] = [];
  let i = 0;
  for (const child of Array.from(el.childNodes)) {
    const converted = convertNode(child, `${path}.${i}`, options);
    i += 1;
    if (converted !== null && converted !== undefined) children.push(converted);
  }
  if (!ALLOWED_TAGS.has(tag)) {
    // 未知元素：去壳保留子节点。
    return createElement(Fragment, { key: path }, ...children);
  }
  const props: Record<string, unknown> = {};
  for (const name of ALLOWED_ATTRS[tag] ?? []) {
    const raw = el.getAttribute(name);
    if (raw === null) continue;
    const value = allowedAttr(tag, name, raw);
    if (value !== null) props[name] = value;
  }
  if (tag === "a") {
    const rawHref = el.getAttribute("href");
    const href =
      rawHref === null
        ? null
        : safeUrl(rawHref, { allowMailto: true, baseUrl: options.baseUrl ?? null });
    if (href === null) {
      // 危险/缺失链接：降级为普通文本容器（不产生可点击链接）。
      return h("span", {}, children, path);
    }
    props["href"] = href;
    props["target"] = "_blank";
    props["rel"] = "noopener noreferrer nofollow";
    const open = options.onOpenExternal;
    props["onClick"] = (event: { preventDefault: () => void }): void => {
      event.preventDefault();
      if (open !== undefined) open(href);
    };
  } else if (tag === "img") {
    const rawSrc = el.getAttribute("src");
    const src =
      rawSrc === null
        ? null
        : safeUrl(rawSrc, { allowDataImage: true, baseUrl: options.baseUrl ?? null });
    if (src === null) return null; // 危险图片地址：整张丢弃
    props["src"] = src;
    props["loading"] = "lazy";
    if (props["alt"] === undefined) props["alt"] = "";
    props["referrerPolicy"] = "no-referrer";
  }
  return h(tag, props, children, path);
}

/** 把不可信 HTML 转成仅含白名单元素/属性的 React 节点数组（无 innerHTML，无脚本）。 */
export function sanitizeHtmlToReact(html: string, options: SanitizeOptions = {}): ReactNode[] {
  if (typeof html !== "string" || html.trim() === "") return [];
  if (typeof DOMParser === "undefined") {
    // 非 DOM 环境兜底：剥离标签后按纯文本返回（不渲染任何 HTML）。
    return [
      html
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    ];
  }
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, "text/html");
  } catch {
    return [];
  }
  const body = doc.body;
  if (body === null) return [];
  const out: ReactNode[] = [];
  let i = 0;
  for (const child of Array.from(body.childNodes)) {
    const converted = convertNode(child, `n${i}`, options);
    i += 1;
    if (converted !== null && converted !== undefined) out.push(converted);
  }
  return out;
}

/** 纯文本正文 → 段落节点（无可读 HTML 时的兜底展示；React 文本节点自动转义）。 */
export function textToParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p !== "");
}
