// games/test-helpers.tsx — 游戏测试辅助（非测试文件；仅被 *.test.tsx 引入）
//
// 提供三件套：
//   - createFakeApi()：内存版 GameApi（recordScore 只升不降、saveState/loadState/clearSave
//     走内存 Map、actionOf/keyList/exit 可断言）；
//   - createMockCanvasContext() / installMockCanvas()：假 CanvasRenderingContext2D
//     （jsdom 没有 canvas，游戏里 get2d 会拿到它；方法全是 vi.fn，可断言调用）；
//   - renderGame()：render 一个 GameProps 组件并注入 fake api（返回结果上带 api），
//     或直接 render 任意 ReactElement。

import { createElement, type ComponentType, type ReactElement } from "react";
import { render, type RenderResult } from "@testing-library/react";
import { vi } from "vitest";
import type { GameApi, GameProps } from "@/games/types";

// ── fake api ─────────────────────────────────────────────

function loadStateImpl<T>(saves: Map<string, unknown>): T | null {
  return saves.has("current") ? (saves.get("current") as T) : null;
}

/** 内存版 GameApi；overrides 可覆盖任意方法。 */
export function createFakeApi(overrides: Partial<GameApi> = {}): GameApi {
  const saves = new Map<string, unknown>();
  let best = 0;

  const recordScore = vi.fn((score: number): boolean => {
    const value = Number.isFinite(score) ? score : 0;
    if (value > best) {
      best = value;
      return true;
    }
    return false;
  });
  const saveState = vi.fn((state: unknown): void => {
    saves.set("current", state);
  });
  const clearSave = vi.fn((): void => {
    saves.clear();
  });
  const exit = vi.fn((): void => undefined);

  const api: GameApi = {
    recordScore,
    saveState,
    loadState: vi.fn(<T,>(): T | null =>
      loadStateImpl<T>(saves)
    ) as unknown as GameApi["loadState"],
    clearSave,
    actionOf: vi.fn((): string | null => null),
    keyList: vi.fn((): string[] => []),
    exit,
    ...overrides,
  };
  return api;
}

export const createGameApi = createFakeApi;
export const makeFakeApi = createFakeApi;
export const fakeApi = createFakeApi;
export const createMockApi = createFakeApi;

// ── fake canvas ──────────────────────────────────────────

/** 创建假 2D 上下文（全部绘制方法为 vi.fn；属性可写）。 */
export function createMockCanvasContext(): CanvasRenderingContext2D {
  const emptyImageData = (): ImageData =>
    ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }) as ImageData;
  const gradient = { addColorStop: vi.fn() };
  const ctx: Record<string, unknown> = {
    canvas: null,
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    direction: "inherit",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    imageSmoothingEnabled: true,
    shadowBlur: 0,
    shadowColor: "transparent",
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    transform: vi.fn(),
    setTransform: vi.fn(),
    resetTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    arcTo: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: String(text).length * 8 })),
    drawImage: vi.fn(),
    setLineDash: vi.fn(),
    getLineDash: vi.fn((): number[] => []),
    createLinearGradient: vi.fn(() => gradient),
    createRadialGradient: vi.fn(() => gradient),
    createPattern: vi.fn(() => null),
    getImageData: vi.fn(() => emptyImageData()),
    putImageData: vi.fn(),
    createImageData: vi.fn(() => emptyImageData()),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

export const mockCanvasContext = createMockCanvasContext;

/**
 * 让 document.createElement("canvas").getContext("2d") 返回同一个假上下文。
 * 返回 { ctx, restore }；在 afterEach 里调用 restore() 还原原型。
 */
export function installMockCanvas(): { ctx: CanvasRenderingContext2D; restore: () => void } {
  const ctx = createMockCanvasContext();
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as unknown as typeof original;
  return {
    ctx,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = original;
    },
  };
}

export const mockCanvas = installMockCanvas;

// ── renderGame ───────────────────────────────────────────

export interface RenderGameOptions {
  best?: number;
  api?: Partial<GameApi>;
}

/**
 * 渲染一个 GameProps 组件并注入 fake api：
 *   const { api, unmount } = renderGame(SnakeGame, { best: 10 });
 * 也可以直接传 ReactElement：renderGame(<BoardRow cells={[]} />)。
 */
export function renderGame(
  input: ComponentType<GameProps> | ReactElement,
  opts?: RenderGameOptions
): RenderResult & { api?: GameApi } {
  if (typeof input === "function") {
    const api = createFakeApi(opts?.api ?? {});
    const result = render(createElement(input, { api, best: opts?.best ?? 0 }));
    return Object.assign(result, { api });
  }
  return render(input);
}

export const renderGameComponent = renderGame;
