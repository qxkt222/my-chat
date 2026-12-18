#!/usr/bin/env node
/**
 * 构建前拉取内置运行时到 src-tauri/resources/。
 *
 *   node scripts/fetch-runtimes.mjs            // 缺什么补什么
 *   node scripts/fetch-runtimes.mjs --force    // 全部重下
 *
 * 产物（都被 .gitignore 忽略，不进仓库）：
 *   src-tauri/resources/llama/   llama-server.exe 及依赖 DLL（CPU 版）
 *   src-tauri/resources/sdcpp/   sd-server.exe 及依赖 DLL（CPU 版）
 *
 * 解压后按 PRUNE_LISTS 裁掉 CLI / bench / 示例脚本等非必需文件（只保留
 * llama-server / sd-server 与其 DLL），重拉不会把文件加回来。
 *
 * 这些目录由 tauri.conf.json 的 bundle.resources 打进安装包。
 *
 * 说明：OCR 用 Windows 系统 OCR / 前端 tesseract.js，不再分发 tesseract 二进制；
 * 中文语言包 chi_sim.traineddata.gz 改为运行时按需下载（见 lib/ocr.ts ensureOcrData），
 * 构建时不再下载到 src/public/tessdata。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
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
};

/**
 * 解压后裁掉的非必需文件（末尾 `*` 视为前缀匹配）。
 * 保留：llama-server.exe / llama-server-impl.dll / llama.dll / llama-common.dll /
 * mtmd.dll / libomp.dll / ggml.dll / ggml-base.dll / ggml-cpu-x64.dll /
 * ggml-cpu-haswell.dll / LICENSE；
 * sdcpp 保留 sd-server.exe / 其余 dll 与 ggml-cpu-x64.dll / ggml-cpu-haswell.dll。
 * 其余 ggml-cpu-* 变体裁掉以控制包体（运行时按 CPU 能力 haswell → x64 回退）。
 */
const PRUNE_LISTS = {
  llama: [
    "llama-connect.exe",
    "llama-cli.exe",
    "llama-cli-impl.dll",
    "llama.exe",
    "llama-batched-bench*",
    "llama-bench*",
    "llama-completion*",
    "llama-fit-params*",
    "llama-gemma3-cli.exe",
    "llama-gguf-split.exe",
    "llama-imatrix.exe",
    "llama-llava-cli.exe",
    "llama-minicpmv-cli.exe",
    "llama-mtmd-cli.exe",
    "llama-mtmd-debug.exe",
    "llama-perplexity*",
    "llama-quantize*",
    "llama-qwen2vl-cli.exe",
    "llama-results.exe",
    "llama-tokenize.exe",
    "llama-tts.exe",
    "ggml-rpc-server.exe",
    "ggml-rpc.dll",
    "ggml-cpu-alderlake.dll",
    "ggml-cpu-cannonlake.dll",
    "ggml-cpu-cascadelake.dll",
    "ggml-cpu-cooperlake.dll",
    "ggml-cpu-icelake.dll",
    "ggml-cpu-ivybridge.dll",
    "ggml-cpu-piledriver.dll",
    "ggml-cpu-sandybridge.dll",
    "ggml-cpu-sapphirerapids.dll",
    "ggml-cpu-skylakex.dll",
    "ggml-cpu-sse42.dll",
    "ggml-cpu-zen4.dll",
  ],
  sdcpp: [
    "sd-cli.exe",
    "start-server.bat",
    "start-server.sh",
    "ggml.txt",
    "stable-diffusion.cpp.txt",
    "ggml-cpu-alderlake.dll",
    "ggml-cpu-cannonlake.dll",
    "ggml-cpu-cascadelake.dll",
    "ggml-cpu-icelake.dll",
    "ggml-cpu-sandybridge.dll",
    "ggml-cpu-skylakex.dll",
    "ggml-cpu-sse42.dll",
  ],
};

function matchesPattern(name, pattern) {
  if (pattern.endsWith("*")) return name.startsWith(pattern.slice(0, -1));
  return name === pattern;
}

/** 按清单删除目录里的非必需文件（幂等）；返回释放的字节数。 */
function pruneDir(dir, patterns) {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  let bytes = 0;
  for (const name of readdirSync(dir)) {
    if (!patterns.some((pattern) => matchesPattern(name, pattern))) continue;
    const abs = path.join(dir, name);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    rmSync(abs, { force: true });
    removed += 1;
    bytes += st.size;
  }
  if (removed > 0) {
    log(`裁掉 ${removed} 个非必需文件，释放 ${(bytes / 1024 / 1024).toFixed(1)} MB`);
  }
  return bytes;
}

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

/**
 * PowerShell 自带的 .NET ZipFile 解 zip（不依赖 7z / unzip）。
 * 不用 Expand-Archive -Force：它在 PowerShell 7 + 部分 .NET 运行时上会调不存在的
 * 三参数 ExtractToDirectory 重载而失败（GitHub Actions windows-latest 实测）。
 * outDir 在解压前已清空重建，因此直接用两参数重载。
 */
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
      `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${q(zip)}', '${q(outDir)}')`,
    ],
    { stdio: "inherit" },
  );
}

async function fetchLlama() {
  const outDir = path.join(RES, "llama");
  if (existsSync(path.join(outDir, "llama-server.exe")) && !FORCE) {
    log("跳过 llama.cpp（已存在）");
  } else {
    const zip = path.join(CACHE, "llama-cpu-x64.zip");
    download(SOURCES.llama, zip);
    expandZip(zip, outDir);
  }
  pruneDir(outDir, PRUNE_LISTS.llama);
  log(`llama.cpp 就绪: ${path.relative(ROOT, outDir)}`);
}

async function fetchSdcpp() {
  const outDir = path.join(RES, "sdcpp");
  if (existsSync(path.join(outDir, "sd-server.exe")) && !FORCE) {
    log("跳过 stable-diffusion.cpp（已存在）");
  } else {
    const zip = path.join(CACHE, "sdcpp-cpu-x64.zip");
    download(SOURCES.sdcpp, zip);
    expandZip(zip, outDir);
  }
  pruneDir(outDir, PRUNE_LISTS.sdcpp);
  log(`stable-diffusion.cpp 就绪: ${path.relative(ROOT, outDir)}`);
}

/** 准备内置 OCR 资源：从 node_modules 拷 worker/wasm（中文语言包运行时按需下载） */
async function prepareOcrAssets() {
  const tesseractDir = path.join(ROOT, "src", "public", "tesseract");
  ensureDir(tesseractDir);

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

  log("OCR资源就绪（中文语言包改为运行时按需下载）");
}

const t0 = Date.now();
ensureDir(RES);
ensureDir(CACHE);
await fetchLlama();
await fetchSdcpp();
await prepareOcrAssets();
log(`全部完成，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
