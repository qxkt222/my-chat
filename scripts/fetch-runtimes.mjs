#!/usr/bin/env node
/**
 * 构建前拉取内置运行时到 src-tauri/resources/。
 *
 *   node scripts/fetch-runtimes.mjs            // 缺什么补什么
 *   node scripts/fetch-runtimes.mjs --force    // 全部重下
 *
 * 产物（都被 .gitignore 忽略，不进仓库）：
 *   src-tauri/resources/llama/   llama-server.exe 及依赖 DLL（CPU 版）
 *   src-tauri/resources/sdcpp/   sd-server.exe / sd-cli.exe 及依赖 DLL（CPU 版）
 *
 * 这些目录由 tauri.conf.json 的 bundle.resources 打进安装包。
 *
 * 说明：OCR 用 Windows 系统 OCR / 前端 tesseract.js，不再分发 tesseract 二进制。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RES = path.join(ROOT, "src-tauri", "resources");
const CACHE = path.join(ROOT, ".runtime-cache");
const FORCE = process.argv.includes("--force");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

const SOURCES = {
  llama: "https://github.com/ggml-org/llama.cpp/releases/download/b12600/llama-b12600-bin-win-cpu-x64.zip",
  sdcpp:
    "https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1106-532d2c1/sd-master-532d2c1-bin-win-cpu-x64.zip",
  chiSim: "https://tessdata.projectnaptha.com/4.0.0/chi_sim.traineddata.gz",
};

function log(msg) {
  console.log(`[fetch-runtimes] ${msg}`);
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function download(url, dest) {
  if (existsSync(dest) && !FORCE && statSync(dest).size > 0) {
    log(`跳过下载（已存在）: ${path.basename(dest)}`);
    return dest;
  }
  log(`下载 ${url}`);
  ensureDir(path.dirname(dest));
  execFileSync("curl", ["-sL", "--fail", "-A", UA, "-o", dest, url], { stdio: "inherit" });
  log(`完成 ${path.basename(dest)} (${(statSync(dest).size / 1024 / 1024).toFixed(1)} MB)`);
  return dest;
}

/** PowerShell 自带的 Expand-Archive 解 zip（不依赖 7z / unzip） */
function expandZip(zip, outDir) {
  rmSync(outDir, { recursive: true, force: true });
  ensureDir(outDir);
  log(`解压 ${path.basename(zip)} -> ${path.relative(ROOT, outDir)}`);
  const q = (s) => s.replace(/'/g, "''");
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Expand-Archive -LiteralPath '${q(zip)}' -DestinationPath '${q(outDir)}' -Force`,
    ],
    { stdio: "inherit" },
  );
}

async function fetchLlama() {
  const outDir = path.join(RES, "llama");
  if (existsSync(path.join(outDir, "llama-server.exe")) && !FORCE) {
    log("跳过 llama.cpp（已存在）");
    return;
  }
  const zip = path.join(CACHE, "llama-cpu-x64.zip");
  download(SOURCES.llama, zip);
  expandZip(zip, outDir);
  log(`llama.cpp 就绪: ${path.relative(ROOT, outDir)}`);
}

async function fetchSdcpp() {
  const outDir = path.join(RES, "sdcpp");
  if (existsSync(path.join(outDir, "sd-server.exe")) && !FORCE) {
    log("跳过 stable-diffusion.cpp（已存在）");
    return;
  }
  const zip = path.join(CACHE, "sdcpp-cpu-x64.zip");
  download(SOURCES.sdcpp, zip);
  expandZip(zip, outDir);
  log(`stable-diffusion.cpp 就绪: ${path.relative(ROOT, outDir)}`);
}

/** 准备内置 OCR 资源：从 node_modules 拷 worker/wasm，下载中文语言包 */
async function prepareOcrAssets() {
  const tesseractDir = path.join(ROOT, "src", "public", "tesseract");
  const tessdataDir = path.join(ROOT, "src", "public", "tessdata");
  ensureDir(tesseractDir);
  ensureDir(tessdataDir);

  const copies = [
    ["node_modules/tesseract.js/dist/worker.min.js", "worker.min.js"],
    ["node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js"],
  ];
  for (const [rel, name] of copies) {
    const from = path.join(ROOT, rel);
    const to = path.join(tesseractDir, name);
    if (!existsSync(from)) throw new Error(`缺少 ${rel}，先执行 npm install`);
    if (existsSync(to) && !FORCE) {
      log(`跳过 OCR 资源（已存在）: ${name}`);
      continue;
    }
    copyFileSync(from, to);
    log(`复制 OCR 资源: ${name}`);
  }

  download(SOURCES.chiSim, path.join(tessdataDir, "chi_sim.traineddata.gz"));
  log("OCR 资源就绪");
}

const t0 = Date.now();
ensureDir(RES);
ensureDir(CACHE);
await fetchLlama();
await fetchSdcpp();
await prepareOcrAssets();
log(`全部完成，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
