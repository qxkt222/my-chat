#!/usr/bin/env node
/**
 * scripts/size-budget.mjs — 代码量预算检查（0.6.0 · 00-FREEZE §10.2 新口径）
 *
 * 统计范围（FREEZE §10.2）：
 *   src/**\/*.{ts,tsx,css,html}
 *   src-tauri/src/**\/*.rs
 *   sidecar/plugins/**\/*.{ts,tsx,js,mjs,yml,json}
 *   scripts/**\/*.mjs
 *   kernel-tests/**\/*.mjs
 *   tests/**（全部文件；按字节里的 \n 计数，二进制同样确定）
 * 排除（任何层级命中即跳过）：sidecar/vendor/**、sidecar/node_modules/**、
 *   resources/**、dist/**、coverage/**、target/**，以及任何 node_modules/ 目录；
 *   另排除 sidecar/plugins/<pkg>/lib/**（esbuild 构建产物，与 dist/** 同性质；FREEZE §10.2
 *   排除表未点名，W3-D 按「只计源码不计生成物」补列，见 size-budget.json note）。
 *
 * 行数口径（纯 Node，不依赖 tokei）：
 *   按 "\n" 分行；文件末尾的换行符不额外产生一行（无末尾换行的残行计 1 行）。
 *   CRLF 的 "\r\n" 仍按一个 "\n" 计一行。
 *   这是「物理行数」（含空行/注释），与 tokei 的「代码行」口径不同；预算以本脚本实测为准。
 *
 * 用法：
 *   node scripts/size-budget.mjs               // 打印读数；超预算 → exit 1，否则 exit 0
 *   node scripts/size-budget.mjs --print-json  // 按当前实测打印建议的 baseline JSON（给 gate-owner 收尾更新用）
 *
 * 也被 scripts/gate.mjs（size-budget 命令，并纳入 all）以 import 方式调用：
 *   const { ok, lines } = runSizeBudget(ROOT);
 *
 * 预算文件：scripts/size-budget.json
 *   { total: <总行数上限>, areas: { "<分区>": <该分区行数上限>, ... }, note: "..." }
 *   分区规则：
 *     src/<二级目录>/...                 → "src/<二级目录>"（src 根下散文件归 "src"）
 *     src-tauri/src/<二级目录>/...       → "src-tauri/src/<二级目录>"（根下散文件归 "src-tauri/src"）
 *     sidecar/plugins/<包目录>/...       → "sidecar/plugins/<包目录>"
 *     scripts/...                       → "scripts"
 *     kernel-tests/...                  → "kernel-tests"
 *     tests/<一级子目录>/...             → "tests/<一级子目录>"（tests 根下散文件归 "tests"）
 *   配置里缺失的分区按 0 预算计（新分区必须先显式立预算）；
 *   配置里有但实测为 0 的分区照常显示（不会失败）。
 *   棘轮：只按实测上调并在 note 写明理由；同一分区不得无理由净增。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_REL = path.join("scripts", "size-budget.json");
const TOP_N = 10;

/** 需要统计的根目录 + 允许的扩展名（null = 该目录下全部文件） */
const ROOTS = [
  { dir: "src", exts: new Set([".ts", ".tsx", ".css", ".html"]) },
  { dir: path.join("src-tauri", "src"), exts: new Set([".rs"]) },
  { dir: path.join("sidecar", "plugins"), exts: new Set([".ts", ".tsx", ".js", ".mjs", ".yml", ".json"]) },
  { dir: "scripts", exts: new Set([".mjs"]) },
  { dir: "kernel-tests", exts: new Set([".mjs"]) },
  { dir: "tests", exts: null },
];

/** FREEZE §10.2 排除表：任何层级命中即跳过。 */
const EXCLUDED_PREFIXES = [
  "sidecar/vendor/",
  "sidecar/node_modules/",
  "resources/",
  "dist/",
  "coverage/",
  "target/",
  "src-tauri/resources/",
  "src-tauri/target/",
];
const EXCLUDED_ROOT_DIRS = new Set(["resources", "dist", "coverage", "target"]);

/** 是否在排除表内（relPosix 为仓库相对 POSIX 路径）。 */
function isExcluded(relPosix) {
  if (EXCLUDED_PREFIXES.some((p) => relPosix.startsWith(p))) return true;
  // sidecar/plugins/<pkg>/lib/** = esbuild 构建产物（sidecar/build.mjs 生成，含 vendored 运行时；
  // 与 dist/** 同理只计源码不计生成物；源码在 src/** 已计入）。W3-D 注明于 size-budget.json note。
  if (/^sidecar\/plugins\/[^/]+\/lib\//.test(relPosix)) return true;
  const segs = relPosix.split("/");
  if (EXCLUDED_ROOT_DIRS.has(segs[0])) return true;
  // 任何层级的 node_modules/ 目录（只检查目录段）
  for (let i = 0; i < segs.length - 1; i++) {
    if (segs[i] === "node_modules") return true;
  }
  return false;
}

/** 按 "\n" 计物理行数（字节级；末尾换行不额外计行，无末尾换行的残行计 1 行）。 */
function countLines(buf) {
  if (buf.length === 0) return 0;
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 10) n += 1;
  }
  if (buf[buf.length - 1] !== 10) n += 1;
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
      const relPosix = rel.split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (isExcluded(relPosix + "/")) continue;
        stack.push(rel);
      } else if (entry.isFile()) {
        if (isExcluded(relPosix)) continue;
        if (exts === null || exts.has(path.extname(entry.name).toLowerCase())) {
          out.push(rel);
        }
      }
    }
  }
  return out;
}

/** 由相对路径推导分区名（详见文件头注释）。 */
function areaOf(relPosix) {
  const parts = relPosix.split("/");
  if (parts[0] === "scripts") return "scripts";
  if (parts[0] === "kernel-tests") return "kernel-tests";
  if (parts[0] === "tests") return parts.length > 2 ? `tests/${parts[1]}` : "tests";
  if (parts[0] === "src") return parts.length > 2 ? `src/${parts[1]}` : "src";
  if (parts[0] === "sidecar" && parts[1] === "plugins") {
    return parts.length > 3 ? `sidecar/plugins/${parts[2]}` : "sidecar/plugins";
  }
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
      let buf;
      try {
        buf = readFileSync(path.join(root, rel));
      } catch {
        continue;
      }
      const relPosix = rel.split(path.sep).join("/");
      files.push({ path: relPosix, area: areaOf(relPosix), lines: countLines(buf) });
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

const SCOPE_LINE =
  "口径：按 \\n 分行的物理行数，末尾换行不额外计行；范围 src/**/*.{ts,tsx,css,html} + src-tauri/src/**/*.rs + sidecar/plugins/**/*.{ts,tsx,js,mjs,yml,json} + scripts/**/*.mjs + kernel-tests/**/*.mjs + tests/**；排除 sidecar/vendor/**、sidecar/node_modules/**、resources/**、dist/**、coverage/**、target/**";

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

  lines.push(`[size-budget] 代码量预算（0.6.0 · ${SCOPE_LINE}）`);
  lines.push(
    `  ${totalOk ? "ok  " : "OVER"}  ${"总计".padEnd(24)} 实测 ${String(m.total).padStart(8)} / 预算 ${String(
      cfg.total
    ).padStart(8)}  ${totalOk ? "ok" : `超限 +${totalExcess}`}  (${m.fileCount} 个文件)`
  );

  lines.push("  分区分布（按行数降序）:");
  for (const r of [...areaRows].sort((a, b) => b.lines - a.lines || a.area.localeCompare(b.area))) {
    if (r.lines === 0) continue;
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
      if (o.actual === 0 && !o.configured) continue;
      lines.push(`    · 分区 ${o.area} 超 ${o.excess} 行（实测 ${o.actual} / 预算 ${o.budget}）`);
    }
    lines.push("  请削减对应区域代码，或在 scripts/size-budget.json 的 note 中说明理由并显式上调预算。");
  } else {
    lines.push("[size-budget] 全部通过");
  }

  return {
    ok: totalOk && overBudgetAreas.every((o) => o.actual === 0 && !o.configured),
    lines,
    measured: {
      total: m.total,
      files: m.fileCount,
      areas: areaRows,
    },
    violations,
  };
}

/** --print-json：按当前实测输出建议的 baseline（只含实测 > 0 的分区）。 */
function printSuggestedBaseline() {
  const m = measureSize(ROOT);
  const areas = {};
  for (const a of m.areas) areas[a.area] = a.lines;
  const out = {
    measuredAt: new Date().toISOString().slice(0, 10),
    measuredTotal: m.total,
    measuredFiles: m.fileCount,
    total: m.total,
    areas,
  };
  console.log(JSON.stringify(out, null, 2));
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  if (process.argv.includes("--print-json")) {
    printSuggestedBaseline();
  } else {
    const { ok, lines } = runSizeBudget();
    for (const line of lines) console.log(line);
    process.exit(ok ? 0 : 1);
  }
}
