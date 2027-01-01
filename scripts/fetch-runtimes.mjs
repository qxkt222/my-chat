#!/usr/bin/env node
/**
 * 构建前拉取内置运行时到 src-tauri/resources/。
 *
 *   node scripts/fetch-runtimes.mjs            // 缺什么补什么（llama/sdcpp/OCR + node，node 找不到本机 DSH 时仅警告）
 *   node scripts/fetch-runtimes.mjs --force    // 全部重下
 *   node scripts/fetch-runtimes.mjs --node     // 只准备内核 sidecar 的 node.exe（不联网；缺失即失败）
 *   node scripts/fetch-runtimes.mjs --node --node-from <node.exe 路径>
 *
 * 产物（都被 .gitignore 忽略，不进仓库）：
 *   src-tauri/resources/llama/   llama-server.exe 及依赖 DLL（CPU 版）
 *   src-tauri/resources/sdcpp/   sd-server.exe 及依赖 DLL（CPU 版）
 *   .runtime-cache/node-24.22.3-win32-x64/node.exe  ← 内核 sidecar 的 Node 运行时（24.22.3，来自本机
 *        DSH 安装 `resources/runtime/primary-runtime/dependencies/node/bin/node.exe`，按
 *        scripts/runtime-pins.json 的 size + sha256 校验；assemble-kernel.mjs 再拷进 resources/kernel/node）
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
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RES = path.join(ROOT, "src-tauri", "resources");
const CACHE = path.join(ROOT, ".runtime-cache");
const FORCE = process.argv.includes("--force");
const NODE_ONLY = process.argv.includes("--node");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

/** Node runtime bundled with the DSH 0.4.0-rc.2 desktop install (see scripts/runtime-pins.json). */
const NODE_VERSION = "24.22.3";
const NODE_PLATFORM_DIR = `node-${NODE_VERSION}-win32-x64`;
const NODE_CACHE = path.join(CACHE, NODE_PLATFORM_DIR, "node.exe");
const NODE_PINS_PATH = path.join(ROOT, "scripts", "runtime-pins.json");
/** 本机 DSH 安装自带的 Node（只读；不修改安装目录）。 */
const NODE_SOURCE_DEFAULT = "C:/Users/1/AppData/Local/Programs/DeepSeek Harness/resources/runtime/primary-runtime/dependencies/node/bin/node.exe";

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : undefined;
}

function sha256File(file) {
  const hash = createHash("sha256");
  hash.update(readFileSync(file));
  return hash.digest("hex");
}

function readNodePin() {
  if (!existsSync(NODE_PINS_PATH)) {
    throw new Error(`缺少 ${path.relative(ROOT, NODE_PINS_PATH)}（node ${NODE_VERSION} 的 size/sha256 钉值）`);
  }
  const pins = JSON.parse(readFileSync(NODE_PINS_PATH, "utf8"));
  const pin = pins?.runtimes?.node;
  if (!pin || pin.version !== NODE_VERSION) {
    throw new Error(`${path.relative(ROOT, NODE_PINS_PATH)} 没有 node ${NODE_VERSION} 的钉值`);
  }
  return pin;
}

function verifyNodeFile(file, pin) {
  const size = statSync(file).size;
  if (pin.sizeBytes !== undefined && size !== pin.sizeBytes) {
    return `size ${size} != pinned ${pin.sizeBytes}`;
  }
  if (pin.sha256 !== undefined) {
    const digest = sha256File(file);
    if (digest !== pin.sha256) return `sha256 ${digest} != pinned ${pin.sha256}`;
  }
  return undefined;
}

/**
 * 准备内核 sidecar 的 node.exe 到 .runtime-cache/node-24.22.3-win32-x64/（不联网）。
 * required=false 时，本机没有 DSH 安装且缓存也缺失 → 只打印警告（兼容未装 DSH 的开发机）。
 */
export function ensureNode({ required = true } = {}) {
  const pin = readNodePin();
  if (existsSync(NODE_CACHE) && !FORCE) {
    const problem = verifyNodeFile(NODE_CACHE, pin);
    if (problem === undefined) {
      log(`跳过 node ${NODE_VERSION}（缓存已存在且校验通过）: ${path.relative(ROOT, NODE_CACHE)}`);
      return NODE_CACHE;
    }
    log(`缓存 node.exe 校验失败（${problem}），重新复制`);
    rmSync(NODE_CACHE, { force: true });
  }
  const source = argValue("--node-from") ?? process.env.DSH_NODE_SOURCE ?? NODE_SOURCE_DEFAULT;
  if (!existsSync(source)) {
    const message = `找不到 node.exe 来源: ${source}（可用 --node-from <path> 指定本机 DSH 自带的 node.exe）`;
    if (required) throw new Error(message);
    log(`警告: ${message}；跳过 node ${NODE_VERSION}`);
    return undefined;
  }
  ensureDir(path.dirname(NODE_CACHE));
  const temp = `${NODE_CACHE}.tmp`;
  copyFileSync(source, temp);
  const problem = verifyNodeFile(temp, pin);
  if (problem !== undefined) {
    rmSync(temp, { force: true });
    throw new Error(`node.exe 校验失败（${problem}）: ${source}；需要 DSH 自带的 Node ${NODE_VERSION}`);
  }
  renameSync(temp, NODE_CACHE);
  log(`node ${NODE_VERSION} 就绪: ${path.relative(ROOT, NODE_CACHE)} (${(pin.sizeBytes / 1024 / 1024).toFixed(1)} MB, sha256 ${pin.sha256.slice(0, 12)}…)`);
  return NODE_CACHE;
}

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
if (NODE_ONLY) {
  // --node：只准备内核 sidecar 的 Node 运行时（离线；失败即 exit 1）。
  ensureNode({ required: true });
  log(`完成（--node），用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} else {
  await fetchLlama();
  await fetchSdcpp();
  await prepareOcrAssets();
  ensureNode({ required: false });
  log(`全部完成，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
