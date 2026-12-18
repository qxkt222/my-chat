#!/usr/bin/env node
/**
 * scripts/bundle-budget.mjs — 包体预算检查（docs/ops-update-contract.md §5）
 *
 * 测量项（存在才测；缺失标 skip，不失败）：
 *   dist/                                          ≤ 12 MB
 *   src-tauri/resources/                           ≤ 75 MB
 *   src-tauri/target/release/my-chat.exe           ≤ 45 MB
 *   src-tauri/target/release/bundle/nsis/ 最新 *.exe  ≤ 80 MB（按 mtime 选）
 *   src-tauri/target/release/bundle/msi/  最新 *.msi  ≤ 90 MB（按 mtime 选）
 *
 * 用法：
 *   node scripts/bundle-budget.mjs     // 打印读数表；有超限 → exit 1，否则 exit 0
 *
 * 也被 scripts/gate.mjs 的 assert-bundle-budget 以 import 方式调用：
 *   const { ok, lines } = runBundleBudget();
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MB = 1024 * 1024;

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
 * 运行预算检查。
 * @param {string} [root] 项目根目录（默认脚本所在仓库根）
 * @returns {{ ok: boolean, lines: string[] }}
 */
export function runBundleBudget(root = ROOT) {
  const lines = [];
  const targets = [
    {
      label: "dist",
      budget: 12 * MB,
      measure: () => {
        const dir = path.join(root, "dist");
        if (!existsSync(dir)) return { status: "skip", detail: "dist/ 不存在" };
        return { status: "measured", bytes: dirSize(dir), detail: "dist/" };
      },
    },
    {
      label: "resources",
      budget: 75 * MB,
      measure: () => {
        const dir = path.join(root, "src-tauri", "resources");
        if (!existsSync(dir)) return { status: "skip", detail: "src-tauri/resources/ 不存在" };
        return { status: "measured", bytes: dirSize(dir), detail: "src-tauri/resources/" };
      },
    },
    {
      label: "release exe",
      budget: 45 * MB,
      measure: () => {
        const abs = path.join(root, "src-tauri", "target", "release", "my-chat.exe");
        const bytes = fileSizeIfExists(abs);
        if (bytes === null)
          return { status: "skip", detail: "src-tauri/target/release/my-chat.exe 不存在" };
        return { status: "measured", bytes, detail: "my-chat.exe" };
      },
    },
    {
      label: "nsis installer",
      budget: 80 * MB,
      measure: () => {
        const dir = path.join(root, "src-tauri", "target", "release", "bundle", "nsis");
        const file = newestFile(dir, ".exe");
        if (file === null) return { status: "skip", detail: "bundle/nsis/*.exe 不存在" };
        return { status: "measured", bytes: file.bytes, detail: file.name };
      },
    },
    {
      label: "msi installer",
      budget: 90 * MB,
      measure: () => {
        const dir = path.join(root, "src-tauri", "target", "release", "bundle", "msi");
        const file = newestFile(dir, ".msi");
        if (file === null) return { status: "skip", detail: "bundle/msi/*.msi 不存在" };
        return { status: "measured", bytes: file.bytes, detail: file.name };
      },
    },
  ];

  lines.push(`[bundle-budget] 包体预算检查（1 MB = ${MB} B）`);
  const over = [];
  let skipped = 0;
  for (const target of targets) {
    const r = target.measure();
    if (r.status === "skip") {
      skipped += 1;
      lines.push(`  skip  ${target.label.padEnd(15)} ${r.detail}`);
      continue;
    }
    const ok = r.bytes <= target.budget;
    const diff = r.bytes - target.budget;
    const verdict = ok ? "ok" : `超限 +${mb(diff)}`;
    if (!ok) over.push(target.label);
    lines.push(
      `  ${ok ? "ok  " : "OVER"}  ${target.label.padEnd(15)} 实测 ${mb(r.bytes).padStart(10)} / 预算 ${mb(
        target.budget
      ).padStart(10)}  ${verdict}  (${r.detail})`
    );
  }

  if (over.length > 0) {
    lines.push(
      `[bundle-budget] 超预算 ${over.length} 项：${over.join(", ")}（跳过 ${skipped} 项）`
    );
  } else {
    lines.push(`[bundle-budget] 全部通过（跳过 ${skipped} 项）`);
  }
  return { ok: over.length === 0, lines };
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const { ok, lines } = runBundleBudget();
  for (const line of lines) console.log(line);
  process.exit(ok ? 0 : 1);
}
