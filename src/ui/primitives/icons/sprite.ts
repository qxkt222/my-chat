/**
 * Adapted from @deepseek-ai/dsh-client-ui-theme@0.4.0-rc.2 src/client/icon-sprite.ts
 * (MIT, Copyright (c) 2026 DeepSeek; see ../../styles/dsw/LICENSE).
 * Local change: a plain DOM installer instead of a cordis plugin — `ctx.effect` /
 * `theme/change` hooks are removed; the sprite mounts once at app bootstrap.
 */
import { ICON_SYMBOLS, type IconSymbolId } from "./artwork";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Root attributes that size or label one rendering, not the reusable artwork. */
const DROPPED_ATTRIBUTES = new Set(["width", "height", "xmlns", "class", "aria-hidden"]);

function toSymbol(doc: Document, id: string, markup: string): SVGSymbolElement {
  const root = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  const symbol = doc.createElementNS(SVG_NS, "symbol");
  for (const { name, value } of root.attributes) {
    if (!DROPPED_ATTRIBUTES.has(name)) symbol.setAttribute(name, value);
  }
  symbol.id = id;
  symbol.append(...[...root.childNodes].map((node) => doc.importNode(node, true)));
  return symbol;
}

/**
 * Mount the hidden icon sprite (one `<symbol>` per product glyph weight) into
 * `doc.body`, so `icons/index.tsx` renders through `<use href="#dsw-icon-…">`.
 * Idempotent: an existing `[data-dsh-icon-sprite]` is reused. Returns a disposer.
 */
export function installIconSprite(
  doc: Document | undefined = typeof document === "undefined" ? undefined : document
): () => void {
  if (doc === undefined) return () => undefined;
  const existing = doc.querySelector("svg[data-dsh-icon-sprite]");
  if (existing !== null) return () => undefined;
  const sprite = doc.createElementNS(SVG_NS, "svg");
  sprite.setAttribute("aria-hidden", "true");
  sprite.setAttribute("data-dsh-icon-sprite", "");
  sprite.style.cssText = "position: absolute; width: 0; height: 0; overflow: hidden";
  for (const [id, markup] of Object.entries(ICON_SYMBOLS) as [IconSymbolId, string][]) {
    sprite.append(toSymbol(doc, id, markup));
  }
  doc.body.prepend(sprite);
  return () => {
    sprite.remove();
  };
}
