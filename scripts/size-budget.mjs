#!/usr/bin/env node
/**
 * scripts/size-budget.mjs — 代码量预算检查（防「代码量反弹」）
 *
 * 统计范围（与 RUN.md 基线口径对应）：
 *   src/**\/*.{ts,tsx,css,html}
 *   src-tauri/src/**\/*.rs
 *   scripts/**\/*.mjs
 *
 * 行数口径（纯 Node，不依赖 tokei）：
 *   按 "\n" 分行；文件末尾的换行符不额外产生一行（等价于 `wc -l` + 末尾无换行的残行）。
 *   CRLF 的 "\r\n" 仍按一个 "\n" 计一行。
 *   注意：这是「物理行数」，与 tokei 的「代码行」口径不同（含空行/注释），
 *   两者会有差异；本脚本的预算以本脚本实测工作区数字为基线。
 *
 * 用法：
 *   node scripts/size-budget.mjs      // 打印读数；超预算 → exit 1，否则 exit 0
 *
 * 也被 scripts/gate.mjs（size-budget 命令，并纳入 all）以 import 方式调用：
 *   const { ok, lines } = runSizeBudget(ROOT);
 *
 * 预算文件：scripts/size-budget.json
 *   { total: <总行数上限>, areas: { "<顶层分区>": <该分区行数上限>, ... } }
 *   - 分区规则：
 *       src/<二级目录>/...        → "src/<二级目录>"（src 根下散文件归 "src"）
 *       src-tauri/src/<二级目录>/... → "src-tauri/src/<二级目录>"（根下散文件归 "src-tauri/src"）
 *       scripts/...               → "scripts"
 *   - 配置里缺失的分区按 0 预算计（新分区必须先显式立预算）；
 *     配置里有但实测为 0 的分区照常显示（不会失败）。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_REL = path.join("scripts", "size-budget.json");
const TOP_N = 10;

/** 需要统计的根目录 + 允许的扩展名 */
const ROOTS = [
  { dir: "src", exts: new Set([".ts", ".tsx", ".css", ".html"]) },
  { dir: path.join("src-tauri", "src"), exts: new Set([".rs"]) },
  { dir: "scripts", exts: new Set([".mjs"]) },
];

/** 按 "\n" 计物理行数：末尾换行不额外计行，无末尾换行的残行计 1 行。 */
function countLines(text) {
  if (text.length === 0) return 0;
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) n += 1;
  }
  if (!text.endsWith("\n")) n += 1;
  return n;
}

/** 递归收集指定根目录下符合扩展名的文件（不跟随符号链接，避免环）。 */
function collectFiles(root, relDir, exts) {
  const absDir = path.join(root, relDir);
  if (!existsSync(absDir)) return [];
  const out = [];
  const stack = [relDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(path.join(root, cur), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const rel = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(rel);
      } else if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase())) {
        out.push(rel);
      }
    }
  }
  return out;
}

/** 由相对路径推导分区名（详见文件头注释）。 */
function areaOf(relPosix) {
  const parts = relPosix.split("/");
  if (parts[0] === "scripts") return "scripts";
  if (parts[0] === "src") return parts.length > 2 ? `src/${parts[1]}` : "src";
  if (parts[0] === "src-tauri" && parts[1] === "src") {
    return parts.length > 3 ? `src-tauri/src/${parts[2]}` : "src-tauri/src";
  }
  return parts[0];
}

function loadBudget(root) {
  const abs = path.join(root, CONFIG_REL);
  if (!existsSync(abs)) {
    throw new Error(`预算文件不存在：${CONFIG_REL}`);
  }
  const cfg = JSON.parse(readFileSync(abs, "utf8"));
  if (!Number.isFinite(cfg.total) || cfg.total < 0) {
    throw new Error(`${CONFIG_REL} 缺少合法的 total 字段`);
  }
  if (!cfg.areas || typeof cfg.areas !== "object") {
    throw new Error(`${CONFIG_REL} 缺少 areas 字段`);
  }
  return cfg;
}

/** 统计工作区当前读数（导出给测试/工具复用）。 */
export function measureSize(root = ROOT) {
  const files = [];
  for (const { dir, exts } of ROOTS) {
    for (const rel of collectFiles(root, dir, exts)) {
      let text;
      try {
        text = readFileSync(path.join(root, rel), "utf8");
      } catch {
        continue;
      }
      const relPosix = rel.split(path.sep).join("/");
      files.push({ path: relPosix, area: areaOf(relPosix), lines: countLines(text) });
    }
  }
  const areas = new Map();
  let total = 0;
  for (const f of files) {
    total += f.lines;
    areas.set(f.area, (areas.get(f.area) ?? 0) + f.lines);
  }
  files.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  const areaRows = [...areas.entries()]
    .map(([area, lines]) => ({ area, lines }))
    .sort((a, b) => b.lines - a.lines || a.area.localeCompare(b.area));
  return { total, areas: areaRows, files, fileCount: files.length };
}

/**
 * 运行代码量预算检查。
 * @param {string} [root] 项目根目录（默认脚本所在仓库根）
 * @returns {{ ok: boolean, lines: string[], measured: { total: number, files: number, areas: { area: string, lines: number, budget: number, excess: number }[] }, violations: string[] }}
 */
export function runSizeBudget(root = ROOT) {
  const lines = [];
  const violations = [];
  let cfg;
  try {
    cfg = loadBudget(root);
  } catch (e) {
    return {
      ok: false,
      lines: [`[size-budget] ✗ 无法读取预算配置：${e.message}`],
      measured: null,
      violations: ["config"],
    };
  }

  const m = measureSize(root);
  const overBudgetAreas = [];
  const areaRows = [];
  const seen = new Set();

  // 先列配置里声明过的分区，再列未配置的新分区（按 0 预算计）
  const configured = Object.keys(cfg.areas);
  const extra = m.areas.map((a) => a.area).filter((a) => !configured.includes(a));
  const allAreas = [...configured, ...extra];
  const measuredByArea = new Map(m.areas.map((a) => [a.area, a.lines]));

  for (const area of allAreas) {
    if (seen.has(area)) continue;
    seen.add(area);
    const actual = measuredByArea.get(area) ?? 0;
    const isConfigured = Object.prototype.hasOwnProperty.call(cfg.areas, area);
    const budget = isConfigured ? Number(cfg.areas[area]) : 0;
    const excess = actual - budget;
    const ok = actual <= budget;
    if (!ok) {
      overBudgetAreas.push({ area, actual, budget, excess });
      violations.push(`分区 ${area} 超预算 ${excess} 行（实测 ${actual} / 预算 ${budget}）`);
    }
    areaRows.push({ area, lines: actual, budget, excess, configured: isConfigured });
  }

  const totalOk = m.total <= cfg.total;
  const totalExcess = m.total - cfg.total;
  if (!totalOk) {
    violations.unshift(`总计超预算 ${totalExcess} 行（实测 ${m.total} / 预算 ${cfg.total}）`);
  }

  lines.push(
    "[size-budget] 代码量预算（口径：按 \\n 分行的物理行数，末尾换行不额外计行；src/**/*.{ts,tsx,css,html} + src-tauri/src/**/*.rs + scripts/**/*.mjs）"
  );
  lines.push(
    `  ${totalOk ? "ok  " : "OVER"}  ${"总计".padEnd(24)} 实测 ${String(m.total).padStart(8)} / 预算 ${String(
      cfg.total
    ).padStart(8)}  ${totalOk ? "ok" : `超限 +${totalExcess}`}  (${m.fileCount} 个文件)`
  );

  lines.push("  分区分布（按行数降序）:");
  for (const r of [...areaRows].sort((a, b) => b.lines - a.lines || a.area.localeCompare(b.area))) {
    const ok = r.excess <= 0;
    const note = r.configured ? (ok ? "ok" : `超限 +${r.excess}`) : "未配置预算(按 0 计)";
    lines.push(
      `  ${ok ? "ok  " : "OVER"}  ${r.area.padEnd(24)} 实测 ${String(r.lines).padStart(8)} / 预算 ${String(
        r.budget
      ).padStart(8)}  ${note}`
    );
  }

  lines.push(`  最大 Top ${TOP_N} 文件:`);
  for (const [i, f] of m.files.slice(0, TOP_N).entries()) {
    lines.push(`    ${String(i + 1).padStart(2)}. ${String(f.lines).padStart(6)} 行  ${f.path}`);
  }

  if (!totalOk || overBudgetAreas.length > 0) {
    lines.push("[size-budget] ✗ 超预算明细:");
    if (!totalOk) lines.push(`    · 总计 超 ${totalExcess} 行（实测 ${m.total} / 预算 ${cfg.total}）`);
    for (const o of overBudgetAreas) {
      lines.push(`    · 分区 ${o.area} 超 ${o.excess} 行（实测 ${o.actual} / 预算 ${o.budget}）`);
    }
    lines.push("  请削减对应区域代码，或在 scripts/size-budget.json 中说明理由并显式上调预算。");
  } else {
    lines.push("[size-budget] 全部通过");
  }

  return {
    ok: totalOk && overBudgetAreas.length === 0,
    lines,
    measured: {
      total: m.total,
      files: m.fileCount,
      areas: areaRows,
    },
    violations,
  };
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const { ok, lines } = runSizeBudget();
  for (const line of lines) console.log(line);
  process.exit(ok ? 0 : 1);
}
