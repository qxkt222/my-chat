// games/engine/canvas.ts — 画布 helper（契约 §5）
//
// 所有 Canvas 游戏必须容忍 get2d 返回 null（jsdom 无 canvas，getContext 可能
// 返回 null 或直接抛错）：本文件的 helper 对 null 安全，调用方拿到 null 直接跳过绘制。

export interface DrawTextOptions {
  color?: string;
  font?: string;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
}

/** 安全取 2D 上下文：canvas 为空 / getContext 抛错 / 返回 null → null。 */
export function get2d(canvas: HTMLCanvasElement | null): CanvasRenderingContext2D | null {
  if (!canvas) return null;
  try {
    return canvas.getContext("2d");
  } catch {
    return null;
  }
}

function currentDpr(): number {
  if (typeof window !== "undefined") {
    const dpr = window.devicePixelRatio;
    if (typeof dpr === "number" && Number.isFinite(dpr) && dpr > 0) return dpr;
  }
  return 1;
}

/**
 * 按逻辑尺寸与 devicePixelRatio 设置画布像素尺寸，并把坐标系缩放回逻辑像素。
 * 返回 2D 上下文（取不到返回 null，调用方必须 guard）。
 */
export function fitCanvas(
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  dpr?: number
): CanvasRenderingContext2D | null {
  const ratio = typeof dpr === "number" && Number.isFinite(dpr) && dpr > 0 ? dpr : currentDpr();
  const logicalW = Number.isFinite(w) && w > 0 ? w : 0;
  const logicalH = Number.isFinite(h) && h > 0 ? h : 0;
  canvas.width = Math.round(logicalW * ratio);
  canvas.height = Math.round(logicalH * ratio);
  const ctx = get2d(canvas);
  if (ctx) ctx.scale(ratio, ratio);
  return ctx;
}

/** 清空/填充画布：给了 color 用 fillRect 填底色，否则 clearRect。 */
export function clearCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  color?: string
): void {
  if (!ctx) return;
  if (color) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
  } else {
    ctx.clearRect(0, 0, w, h);
  }
}

/** 契约 §5 中的别名（`clear(ctx, w, h, color)`）。 */
export function clear(ctx: CanvasRenderingContext2D, w: number, h: number, color?: string): void {
  clearCanvas(ctx, w, h, color);
}

/** 绘制一行文字；未给的 opts 字段使用当前上下文默认值（对齐/基线缺省 left/alphabetic）。 */
export function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts?: DrawTextOptions
): void {
  if (!ctx) return;
  if (opts?.font !== undefined) ctx.font = opts.font;
  if (opts?.color !== undefined) ctx.fillStyle = opts.color;
  ctx.textAlign = opts?.align ?? "left";
  ctx.textBaseline = opts?.baseline ?? "alphabetic";
  ctx.fillText(text, x, y);
}
