// @vitest-environment jsdom
//
// lib/ocr.test.ts — OCR worker 创建链路（docs/ops-update-contract.md §2.3）
//
// 钉住：建 worker 前先 ensureOcrData()；langPath 取 convertFileSrc(dir)（不再写死
// "/tessdata"）；worker/core 仍走 /tesseract；识别结果透传；失败不缓存可重试。

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  createWorker: vi.fn(),
  ensureOcrData: vi.fn(),
  convertFileSrc: vi.fn(),
  readFileBytes: vi.fn(),
}));

vi.mock("tesseract.js", () => ({ createWorker: mocks.createWorker }));
vi.mock("@/lib/ipc/ops", () => ({ ensureOcrData: mocks.ensureOcrData }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: mocks.convertFileSrc }));
vi.mock("@/lib/tauri", () => ({ readFileBytes: mocks.readFileBytes }));

const LANG_PATH = "http://asset.localhost/C%3A%5Cdir";
const DATA_DIR = "C:\\data\\components\\tessdata";

function makeWorker() {
  return {
    recognize: vi.fn(async (_bytes: Uint8Array) => ({ data: { text: "识别结果" } })),
    terminate: vi.fn(async () => undefined),
  };
}

/** 每个用例重新求值模块，避免 workerPromise 跨用例泄漏 */
async function freshOcr() {
  vi.resetModules();
  return import("./ocr");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ensureOcrData.mockResolvedValue(DATA_DIR);
  mocks.convertFileSrc.mockReturnValue(LANG_PATH);
  mocks.readFileBytes.mockResolvedValue(btoa("img"));
  mocks.createWorker.mockImplementation(async () => makeWorker());
});

describe("ocrImage 建 worker 链路", () => {
  it("先 ensureOcrData，再用 convertFileSrc(dir) 作 langPath 创建 worker", async () => {
    const worker = makeWorker();
    mocks.createWorker.mockResolvedValue(worker);
    const { ocrImage } = await freshOcr();

    await expect(ocrImage("C:/pics/a.png")).resolves.toBe("识别结果");

    expect(mocks.ensureOcrData).toHaveBeenCalledTimes(1);
    expect(mocks.convertFileSrc).toHaveBeenCalledWith(DATA_DIR);
    expect(mocks.createWorker).toHaveBeenCalledTimes(1);
    expect(mocks.createWorker).toHaveBeenCalledWith("chi_sim", 1, {
      langPath: LANG_PATH,
      workerPath: "/tesseract/worker.min.js",
      corePath: "/tesseract/tesseract-core-simd-lstm.wasm.js",
      workerBlobURL: false,
    });
    expect(worker.recognize).toHaveBeenCalledTimes(1);
  });

  it("readFileBytes 的 base64 解码为字节后透传给 worker.recognize", async () => {
    const worker = makeWorker();
    mocks.createWorker.mockResolvedValue(worker);
    mocks.readFileBytes.mockResolvedValue(btoa("abc"));
    const { ocrImage } = await freshOcr();

    await ocrImage("C:/pics/b.png");

    expect(mocks.readFileBytes).toHaveBeenCalledWith("C:/pics/b.png");
    const arg = worker.recognize.mock.calls[0]?.[0] as unknown;
    expect(arg).toBeInstanceOf(Uint8Array);
    expect(Array.from(arg as Uint8Array)).toEqual([97, 98, 99]);
  });

  it("worker 常驻复用：第二次识别不再调 ensureOcrData / createWorker", async () => {
    const worker = makeWorker();
    mocks.createWorker.mockResolvedValue(worker);
    const { ocrImage } = await freshOcr();

    await ocrImage("C:/pics/a.png");
    await ocrImage("C:/pics/b.png");

    expect(mocks.ensureOcrData).toHaveBeenCalledTimes(1);
    expect(mocks.createWorker).toHaveBeenCalledTimes(1);
    expect(worker.recognize).toHaveBeenCalledTimes(2);
  });
});

describe("失败可重试（不缓存 rejected promise）", () => {
  it("ensureOcrData 失败 → 抛错且不建 worker；下次调用重试成功", async () => {
    const worker = makeWorker();
    mocks.ensureOcrData.mockRejectedValueOnce(new Error("download failed"));
    mocks.createWorker.mockResolvedValue(worker);
    const { ocrImage } = await freshOcr();

    await expect(ocrImage("C:/pics/a.png")).rejects.toThrow("download failed");
    expect(mocks.createWorker).not.toHaveBeenCalled();

    await expect(ocrImage("C:/pics/a.png")).resolves.toBe("识别结果");
    expect(mocks.ensureOcrData).toHaveBeenCalledTimes(2);
    expect(mocks.createWorker).toHaveBeenCalledTimes(1);
  });

  it("createWorker 失败 → 抛错；下次调用重新创建成功", async () => {
    const worker = makeWorker();
    mocks.createWorker.mockRejectedValueOnce(new Error("worker init failed"));
    mocks.createWorker.mockResolvedValueOnce(worker);
    const { ocrImage } = await freshOcr();

    await expect(ocrImage("C:/pics/a.png")).rejects.toThrow("worker init failed");
    await expect(ocrImage("C:/pics/a.png")).resolves.toBe("识别结果");
    expect(mocks.createWorker).toHaveBeenCalledTimes(2);
    expect(worker.recognize).toHaveBeenCalledTimes(1);
  });
});

describe("disposeOcr", () => {
  it("terminate 常驻 worker 并清缓存，下次识别重新创建", async () => {
    const first = makeWorker();
    const second = makeWorker();
    mocks.createWorker.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { ocrImage, disposeOcr } = await freshOcr();

    await ocrImage("C:/pics/a.png");
    await disposeOcr();
    expect(first.terminate).toHaveBeenCalledTimes(1);

    await ocrImage("C:/pics/a.png");
    expect(mocks.createWorker).toHaveBeenCalledTimes(2);
    expect(second.recognize).toHaveBeenCalledTimes(1);
  });
});
