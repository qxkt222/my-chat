// @vitest-environment jsdom
// games/engine/canvas.test.ts — 画布 helper（get2d 可空守护、fitCanvas dpr、clear、drawText）
import { afterEach, describe, it, expect, vi } from "vitest";
import { clear, clearCanvas, drawText, fitCanvas, get2d } from "./canvas";

function fakeCtx() {
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
    scale: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn(),
  };
  return ctx;
}

function asCtx(ctx: ReturnType<typeof fakeCtx>): CanvasRenderingContext2D {
  return ctx as unknown as CanvasRenderingContext2D;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("get2d", () => {
  it("canvas 为 null → null", () => {
    expect(get2d(null)).toBeNull();
  });

  it("getContext 抛错时返回 null（不崩）", () => {
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockImplementation(() => {
      throw new Error("canvas not supported");
    });
    expect(get2d(canvas)).toBeNull();
  });

  it("getContext 返回 null → null；返回上下文时原样给出", () => {
    const canvas = document.createElement("canvas");
    const spy = vi.spyOn(canvas, "getContext").mockReturnValue(null);
    expect(get2d(canvas)).toBeNull();
    expect(spy).toHaveBeenCalledWith("2d");

    const ctx = fakeCtx();
    spy.mockReturnValue(asCtx(ctx));
    expect(get2d(canvas)).toBe(asCtx(ctx));
  });
});

describe("fitCanvas", () => {
  it("按 dpr 设置像素尺寸并 scale(dpr, dpr)", () => {
    const canvas = document.createElement("canvas");
    const ctx = fakeCtx();
    vi.spyOn(canvas, "getContext").mockReturnValue(asCtx(ctx));

    const ret = fitCanvas(canvas, 300, 150, 2);
    expect(ret).toBe(asCtx(ctx));
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(300);
    expect(ctx.scale).toHaveBeenCalledWith(2, 2);
  });

  it("未给 dpr 时使用 window.devicePixelRatio", () => {
    const canvas = document.createElement("canvas");
    const ctx = fakeCtx();
    vi.spyOn(canvas, "getContext").mockReturnValue(asCtx(ctx));
    vi.stubGlobal("devicePixelRatio", 1.5);
    try {
      fitCanvas(canvas, 100, 80);
      expect(canvas.width).toBe(150);
      expect(canvas.height).toBe(120);
      expect(ctx.scale).toHaveBeenCalledWith(1.5, 1.5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("拿不到上下文时仍设尺寸并返回 null", () => {
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(null);
    const ret = fitCanvas(canvas, 320, 200, 2);
    expect(ret).toBeNull();
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(400);
  });
});

describe("clearCanvas / clear", () => {
  it("给了 color 用 fillRect 填底色", () => {
    const ctx = fakeCtx();
    clearCanvas(asCtx(ctx), 200, 100, "#112233");
    expect(ctx.fillStyle).toBe("#112233");
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 200, 100);
    expect(ctx.clearRect).not.toHaveBeenCalled();
  });

  it("未给 color 用 clearRect；别名 clear 行为一致", () => {
    const ctx = fakeCtx();
    clear(asCtx(ctx), 50, 60);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 50, 60);
    expect(ctx.fillRect).not.toHaveBeenCalled();

    const ctx2 = fakeCtx();
    clear(asCtx(ctx2), 10, 20, "white");
    expect(ctx2.fillStyle).toBe("white");
    expect(ctx2.fillRect).toHaveBeenCalledWith(0, 0, 10, 20);
  });
});

describe("drawText", () => {
  it("默认 left / alphabetic，不改 font 与 color", () => {
    const ctx = fakeCtx();
    ctx.font = "12px monospace";
    ctx.fillStyle = "red";
    drawText(asCtx(ctx), "hello", 10, 20);
    expect(ctx.fillText).toHaveBeenCalledWith("hello", 10, 20);
    expect(ctx.textAlign).toBe("left");
    expect(ctx.textBaseline).toBe("alphabetic");
    expect(ctx.font).toBe("12px monospace");
    expect(ctx.fillStyle).toBe("red");
  });

  it("opts 覆盖 color / font / align / baseline", () => {
    const ctx = fakeCtx();
    drawText(asCtx(ctx), "Score", 100, 30, {
      color: "#fff",
      font: "bold 20px sans-serif",
      align: "center",
      baseline: "middle",
    });
    expect(ctx.fillStyle).toBe("#fff");
    expect(ctx.font).toBe("bold 20px sans-serif");
    expect(ctx.textAlign).toBe("center");
    expect(ctx.textBaseline).toBe("middle");
    expect(ctx.fillText).toHaveBeenCalledWith("Score", 100, 30);
  });
});
