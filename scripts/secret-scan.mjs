#!/usr/bin/env node
/**
 * scripts/secret-scan.mjs — 旧明文秘密模式扫描（0.6.0 · 00-FREEZE §10.2 / §12）
 *
 * 规则：脚本与产物中 `sk-` 类密钥、`ENC:` / `enc:v1:` 密文前缀、
 * `mvp_` 类旧明文令牌，只允许出现在测试 fixture 白名单内（合成数据）。
 * 生产源码、脚本、自研内核插件源码与前端构建产物（dist/）中一律 0 命中。
 *
 * 扫描范围（存在才扫）：
 *   src/**（排除白名单）      前端生产源码
 *   scripts/**                全部脚本（含本文件自身——模式用拼接构造，避免自命中）
 *   sidecar/plugins/**        自研内核插件（排除各包 test/ 与 fixtures）
 *   sdk/**                    对外 SDK（排除测试/fixtures）
 *   dist/**                   前端构建产物（不设白名单；构建产物必须干净）
 * 不在范围（写明理由）：
 *   docs/**、README.md        说明文字会合法提及 "ENC:" 等前缀，不构成泄漏
 *   src-tauri/src/**          Rust 侧合法处理 ENC:/enc:v1: 前缀（自身单测为合成密文）
 *   sidecar/vendor/**         第三方包（由 vendor-kernel 的禁包自检负责）
 *   tests/**、kernel-tests/**、*.test.*、fixtures/** —— 测试 fixture 白名单
 *
 * 白名单（命中即跳过、不判失败）：路径含 tests/、fixtures/、__fixtures__/、testdata/、
 *   __mocks__/、test/ 目录段，或文件名以 .test./.spec. 结尾，或位于 kernel-tests/。
 *
 * 用法：
 *   node scripts/secret-scan.mjs        // 命中 → exit 1；0 命中 → exit 0
 *   node scripts/secret-scan.mjs --json // 机读输出
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 扫描根（仓库相对）。 */
const SCAN_ROOTS = ["src", "scripts", "sidecar/plugins", "sdk", "dist"];

/** 目录跳过（依赖、构建缓存、二进制资源）。 */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "target",
  "coverage",
  "vendor",
  ".vite",
  ".cache",
  "tesseract",
  "tessdata",
]);

/** 二进制/媒体扩展名（不做文本扫描）。 */
const BINARY_EXT = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".wasm",
  ".zip",
  ".gz",
  ".7z",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".node",
  ".pdf",
  ".mp3",
  ".mp4",
  ".wav",
  ".ogg",
  ".webm",
  ".onnx",
  ".bin",
  ".dat",
]);
const MAX_SCAN_BYTES = 16 * 1024 * 1024;

/** 测试 fixture 白名单（仓库相对 POSIX 路径）。 */
const WHITELIST = [
  /(^|\/)tests\//,
  /(^|\/)kernel-tests\//,
  /(^|\/)fixtures\//,
  /(^|\/)__fixtures__\//,
  /(^|\/)testdata\//,
  /(^|\/)__mocks__\//,
  /(^|\/)test\//,
  /\.test\.[cm]?[jt]sx?$/,
  /\.spec\.[cm]?[jt]sx?$/,
];

// ── 模式定义 ──────────────────────────────────────────────
// ⚠️ 前缀在运行时拼接，源码里不出现连续字面量：本脚本自身也在扫描范围内。
const P_SK = ["s", "k", "-"].join("");
const P_ENC = ["EN", "C", ":"].join("");
const P_ENCV1 = ["enc", ":", "v1", ":"].join("");
const P_MVP = ["mv", "p", "_"].join("");

const PATTERNS = [
  {
    id: "sk-key",
    label: "OpenAI 风格密钥 " + P_SK + "…",
    re: new RegExp("(?<![A-Za-z0-9_-])" + P_SK + "[A-Za-z0-9_-]{6,}", "g"),
  },
  {
    id: "dpapi-enc",
    label: "DPAPI 密文 " + P_ENC + "…",
    re: new RegExp("(?<![A-Za-z0-9_])" + P_ENC + "[A-Za-z0-9+/=!_-]{6,}", "g"),
  },
  {
    id: "mcp-enc-v1",
    label: "MCP env 密文 " + P_ENCV1 + "…",
    re: new RegExp("(?<![A-Za-z0-9_])" + P_ENCV1 + "[A-Za-z0-9+/=!_-]{6,}", "g"),
  },
  {
    id: "mvp-token",
    label: "旧明文令牌 " + P_MVP + "…",
    re: new RegExp("(?<![A-Za-z0-9_])" + P_MVP + "[A-Za-z0-9_-]{4,}", "g"),
  },
];

function isWhitelisted(relPosix) {
  return WHITELIST.some((re) => re.test(relPosix));
}

function isProbablyBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function mask(text) {
  if (text.length <= 8) return text.slice(0, 2) + "…";
  return text.slice(0, 4) + "…" + text.slice(-2);
}

/** 收集待扫描文件。 */
function collectFiles() {
  const scan = [];
  const whitelisted = [];
  const skippedBig = [];
  const stackRoots = SCAN_ROOTS.map((r) => r).filter((r) => existsSync(path.join(ROOT, r)));
  const stack = [...stackRoots];
  while (stack.length > 0) {
    const relDir = stack.pop();
    const absDir = path.join(ROOT, relDir);
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const rel = relDir + "/" + e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        stack.push(rel);
        continue;
      }
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (BINARY_EXT.has(ext)) continue;
      // dist/ 产物不设白名单（产物必须干净）；其余根按白名单跳过测试/fixture
      if (!rel.startsWith("dist/") && isWhitelisted(rel)) {
        whitelisted.push(rel);
        continue;
      }
      let size = 0;
      try {
        size = statSync(path.join(ROOT, rel)).size;
      } catch {
        continue;
      }
      if (size > MAX_SCAN_BYTES) {
        skippedBig.push(rel);
        continue;
      }
      scan.push(rel);
    }
  }
  scan.sort();
  return { scan, whitelisted, skippedBig };
}

function scan() {
  const { scan: files, whitelisted, skippedBig } = collectFiles();
  const hits = [];
  for (const rel of files) {
    let buf;
    try {
      buf = readFileSync(path.join(ROOT, rel));
    } catch {
      continue;
    }
    if (isProbablyBinary(buf)) continue;
    const text = buf.toString("utf8");
    const lines = text.split("\n");
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      for (const p of PATTERNS) {
        p.re.lastIndex = 0;
        let m;
        while ((m = p.re.exec(line)) !== null) {
          hits.push({
            file: rel,
            line: li + 1,
            col: m.index + 1,
            pattern: p.id,
            label: p.label,
            preview: mask(m[0]),
          });
        }
      }
    }
  }
  return { files, whitelisted, skippedBig, hits };
}

const result = scan();
const json = process.argv.includes("--json");

if (json) {
  console.log(
    JSON.stringify(
      {
        scanned: result.files.length,
        whitelisted: result.whitelisted.length,
        skippedBig: result.skippedBig,
        hits: result.hits,
      },
      null,
      2
    )
  );
} else {
  console.log("[secret-scan] 旧明文秘密模式扫描（0.6.0 · 00-FREEZE §10.2）");
  console.log(`  扫描根: ${SCAN_ROOTS.filter((r) => existsSync(path.join(ROOT, r))).join(", ")}`);
  console.log(`  已扫描 ${result.files.length} 个文件；白名单（测试/fixture）跳过 ${result.whitelisted.length} 个文件`);
  if (result.files.length === 0) {
    console.log("  ⚠ 没有可扫描文件（根目录都不存在？）——按 0 命中处理");
  }
  if (result.skippedBig.length > 0) {
    console.log(`  跳过超大文件 ${result.skippedBig.length} 个: ${result.skippedBig.join(", ")}`);
  }
  console.log("  不在范围（合法提及前缀，非泄漏）: docs/**、README.md、src-tauri/src/**、sidecar/vendor/**");
  if (result.hits.length === 0) {
    console.log("[secret-scan] ✓ 0 命中");
  } else {
    console.log(`[secret-scan] ✗ ${result.hits.length} 处命中（只允许在测试 fixture 白名单内出现）:`);
    for (const h of result.hits) {
      console.log(`  · ${h.file}:${h.line}:${h.col}  [${h.label}]  ${h.preview}`);
    }
  }
}

process.exit(result.hits.length === 0 ? 0 : 1);
