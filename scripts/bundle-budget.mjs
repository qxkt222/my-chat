#!/usr/bin/env node
/**
 * scripts/bundle-budget.mjs — 包体预算检查（0.6.0；00-FREEZE §10.1 终稿）
 *
 * 测量项（存在才测；缺失标 skip，不失败）：
 *   dist/                                             ≤ 20 MB
 *   src-tauri/resources/（合计）                      ≤ 300 MB
 *     ├ resources/kernel/app                          ≤ 130 MB   （裁剪后的 DSH 内核闭包）
 *     ├ resources/kernel/node/node.exe                ≤ 100 MB   （只许捆绑 Node 24.22.3）
 *     └ resources/{llama,sdcpp,whisper}（合计）       ≤ 75 MB
 *   src-tauri/target/release/my-chat.exe              ≤ 45 MB
 *   src-tauri/target/release/bundle/nsis/*.exe（最新） ≤ 130 MB
 *   src-tauri/target/release/bundle/msi/*.msi（最新）  ≤ 150 MB
 *
 * 1 MB = 1024 × 1024 B；上限按字节精确比较（130.04 MB 也算超）。
 *
 * 用法：
 *   node scripts/bundle-budget.mjs               // 打印读数表；超限 → exit 1，否则 exit 0
 *   node scripts/bundle-budget.mjs --warn-only   // 超限只告警不改退出码（CI 的至少 warn 用）
 *
 * 也被 scripts/gate.mjs 的 bundle-budget / assert-bundle-budget 以 import 方式调用：
 *   const { ok, lines } = runBundleBudget(ROOT);
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MB = 1024 * 1024;

/** 00-FREEZE §10.1 bundle 预算上限（单位 MB）。数字只按 FREEZE 修订，不按实测放宽。 */
export const LIMITS_MB = {
  dist: 20,
  resourcesTotal: 300,
  kernelApp: 130,
  kernelNode: 100,
  legacyRuntimes: 75, // resources/{llama,sdcpp,whisper} 合计
  releaseExe: 45,
  nsis: 130,
  msi: 150,
};

/** 递归求目录总字节（不跟随目录符号链接，避免环）。 */
function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const abs = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
      } else if (entry.isFile()) {
        try {
          total += statSync(abs).size;
        } catch {
          /* 读取失败按 0 计 */
        }
      } else if (entry.isSymbolicLink()) {
        try {
          const st = statSync(abs);
          if (st.isFile()) total += st.size;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return total;
}

/** 目录下按 mtime 最新的指定扩展名文件；不存在返回 null。 */
function newestFile(dir, ext) {
  if (!existsSync(dir)) return null;
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  const lowerExt = ext.toLowerCase();
  let best = null;
  for (const name of entries) {
    if (!name.toLowerCase().endsWith(lowerExt)) continue;
    const abs = path.join(dir, name);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (best === null || st.mtimeMs > best.mtimeMs) {
      best = { name, bytes: st.size, mtimeMs: st.mtimeMs };
    }
  }
  return best;
}

function fileSizeIfExists(abs) {
  if (!existsSync(abs)) return null;
  try {
    const st = statSync(abs);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

function mb(bytes) {
  return `${(bytes / MB).toFixed(1)} MB`;
}

/**
 * 运行包体预算检查。
 * @param {string} [root] 项目根目录（默认脚本所在仓库根）
 * @returns {{ ok: boolean, lines: string[], over: string[], skipped: string[] }}
 */
export function runBundleBudget(root = ROOT) {
  const lines = [];
  const resDir = path.join(root, "src-tauri", "resources");
  const kernelDir = path.join(resDir, "kernel");

  const targets = [
    {
      label: "dist",
      budget: LIMITS_MB.dist * MB,
      measure: () => {
        const dir = path.join(root, "dist");
        if (!existsSync(dir)) return { status: "skip", detail: "dist/ 不存在（未构建）" };
        return { status: "measured", bytes: dirSize(dir), detail: "dist/" };
      },
    },
    {
      label: "resources total",
      budget: LIMITS_MB.resourcesTotal * MB,
      measure: () => {
        if (!existsSync(resDir)) return { status: "skip", detail: "src-tauri/resources/ 不存在" };
        return { status: "measured", bytes: dirSize(resDir), detail: "src-tauri/resources/" };
      },
    },
    {
      label: "├ kernel/app",
      budget: LIMITS_MB.kernelApp * MB,
      measure: () => {
        const dir = path.join(kernelDir, "app");
        if (!existsSync(dir)) {
          return { status: "skip", detail: "resources/kernel/app 不存在（未跑 assemble:kernel）" };
        }
        return { status: "measured", bytes: dirSize(dir), detail: "resources/kernel/app/" };
      },
    },
    {
      label: "├ kernel/node",
      budget: LIMITS_MB.kernelNode * MB,
      measure: () => {
        const abs = path.join(kernelDir, "node", "node.exe");
        const bytes = fileSizeIfExists(abs);
        if (bytes === null) {
          return { status: "skip", detail: "resources/kernel/node/node.exe 不存在（未装配）" };
        }
        return { status: "measured", bytes, detail: "resources/kernel/node/node.exe（24.22.3）" };
      },
    },
    {
      label: "└ llama+sdcpp+whisper",
      budget: LIMITS_MB.legacyRuntimes * MB,
      measure: () => {
        const dirs = ["llama", "sdcpp", "whisper"].map((d) => path.join(resDir, d));
        const present = dirs.filter((d) => existsSync(d));
        if (present.length === 0) {
          return { status: "skip", detail: "resources/{llama,sdcpp,whisper} 均不存在" };
        }
        const bytes = present.reduce((s, d) => s + dirSize(d), 0);
        const names = present.map((d) => path.basename(d)).join("+");
        return { status: "measured", bytes, detail: `resources/{${names}}` };
      },
    },
    {
      label: "release exe",
      budget: LIMITS_MB.releaseExe * MB,
      measure: () => {
        const abs = path.join(root, "src-tauri", "target", "release", "my-chat.exe");
        const bytes = fileSizeIfExists(abs);
        if (bytes === null) {
          return { status: "skip", detail: "src-tauri/target/release/my-chat.exe 不存在" };
        }
        return { status: "measured", bytes, detail: "my-chat.exe" };
      },
    },
    {
      label: "nsis installer",
      budget: LIMITS_MB.nsis * MB,
      measure: () => {
        const dir = path.join(root, "src-tauri", "target", "release", "bundle", "nsis");
        const file = newestFile(dir, ".exe");
        if (file === null) return { status: "skip", detail: "bundle/nsis/*.exe 不存在" };
        return { status: "measured", bytes: file.bytes, detail: file.name };
      },
    },
    {
      label: "msi installer",
      budget: LIMITS_MB.msi * MB,
      measure: () => {
        const dir = path.join(root, "src-tauri", "target", "release", "bundle", "msi");
        const file = newestFile(dir, ".msi");
        if (file === null) return { status: "skip", detail: "bundle/msi/*.msi 不存在" };
        return { status: "measured", bytes: file.bytes, detail: file.name };
      },
    },
  ];

  lines.push(`[bundle-budget] 包体预算检查（0.6.0 · 00-FREEZE §10.1；1 MB = ${MB} B）`);
  const over = [];
  const skipped = [];
  for (const target of targets) {
    const r = target.measure();
    if (r.status === "skip") {
      skipped.push(target.label);
      lines.push(`  skip  ${target.label.padEnd(14)} ${r.detail}`);
      continue;
    }
    const ok = r.bytes <= target.budget;
    const diff = r.bytes - target.budget;
    const verdict = ok ? "ok" : `超限 +${mb(diff)}`;
    if (!ok) over.push(target.label.trim());
    lines.push(
      `  ${ok ? "ok  " : "OVER"}  ${target.label.padEnd(14)} 实测 ${mb(r.bytes).padStart(10)} / 上限 ${mb(
        target.budget
      ).padStart(10)}  ${verdict}  (${r.detail})`
    );
  }

  // 内核合计（信息行：app + node + THIRD_PARTY_NOTICES 等 kernel 目录下全部内容）
  if (existsSync(kernelDir)) {
    lines.push(`  info  kernel 合计   ${mb(dirSize(kernelDir)).padStart(10)}  (resources/kernel/)`);
  }

  if (over.length > 0) {
    lines.push(
      `[bundle-budget] 超预算 ${over.length} 项：${over.join(", ")}（跳过 ${skipped.length} 项）`
    );
  } else {
    lines.push(`[bundle-budget] 全部通过（跳过 ${skipped.length} 项）`);
  }
  return { ok: over.length === 0, lines, over, skipped };
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const warnOnly = process.argv.includes("--warn-only");
  const { ok, lines, over } = runBundleBudget();
  for (const line of lines) console.log(line);
  if (!ok && warnOnly) {
    console.log(`[bundle-budget] ⚠ --warn-only：超限 ${over.length} 项不改退出码（${over.join(", ")}）`);
  }
  process.exit(ok || warnOnly ? 0 : 1);
}
