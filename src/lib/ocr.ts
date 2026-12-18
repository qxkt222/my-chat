// src/lib/ocr.ts — 内置 OCR（tesseract.js WASM）
//
// 不依赖用户机器上安装 tesseract：worker / wasm core 随应用分发
// （/tesseract/worker.min.js、/tesseract/tesseract-core-simd-lstm.wasm.js）；
// 中文语言包不再打进安装包，由后端 `ensure_ocr_data` 按需下载到
// `<app_data>/components/tessdata/`，再经 Tauri asset 协议（convertFileSrc）
// 作为 langPath 交给 tesseract.js（它会请求 `${langPath}/chi_sim.traineddata.gz`）。
//
// worker 常驻复用：首次识别要加载 ~20MB 语言包，之后同一 worker 直接复用；
// 出错（含 ensureOcrData 失败）时清掉缓存的 promise，下次调用重新初始化。

import { convertFileSrc } from "@tauri-apps/api/core";
import { createWorker, type Worker } from "tesseract.js";
import { readFileBytes } from "@/lib/tauri";
import { ensureOcrData } from "@/lib/ipc/ops";

const WORKER_PATHS = {
  workerPath: "/tesseract/worker.min.js",
  corePath: "/tesseract/tesseract-core-simd-lstm.wasm.js",
  workerBlobURL: false,
} as const;

let workerPromise: Promise<Worker> | null = null;

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function createOcrWorker(): Promise<Worker> {
  const dir = await ensureOcrData();
  const langPath = convertFileSrc(dir);
  return createWorker("chi_sim", 1, { ...WORKER_PATHS, langPath });
}

function getWorker(): Promise<Worker> {
  workerPromise ??= createOcrWorker().catch((e: unknown) => {
    // 不缓存 rejected promise：失败后清空，下次调用可重试。
    workerPromise = null;
    throw e;
  });
  return workerPromise;
}

/** 识别图片文字。路径须是文件对话框选过的或应用数据目录内的（read_file_bytes 准入）。 */
export async function ocrImage(path: string): Promise<string> {
  const bytes = base64ToBytes(await readFileBytes(path));
  const worker = await getWorker();
  const { data } = await worker.recognize(bytes);
  return data.text;
}

/** 释放常驻 worker（切页 / 卸载时可调用，非必需）。 */
export async function disposeOcr(): Promise<void> {
  const pending = workerPromise;
  workerPromise = null;
  if (pending) await (await pending).terminate();
}
