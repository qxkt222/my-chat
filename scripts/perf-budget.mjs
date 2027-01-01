#!/usr/bin/env node
/**
 * scripts/perf-budget.mjs — 耗时预算检查（0.6.0 · 防「速度退化」）
 *
 * 测量四项的墙钟耗时与退出码（热缓存）：
 *   1. tsc --noEmit                       （利用 tsconfig incremental 的 tsbuildinfo 热缓存）
 *   2. eslint src/**\/*.{ts,tsx}           （--max-warnings 0 --cache --cache-location node_modules/.cache/eslint）
 *   3. vite build
 *   4. vitest run
 *
 * 说明：
 *   - 墙钟耗时包含 node 启动与结果落盘临时文件的 I/O，反映「跑这条命令实际等多久」。
 *   - 若 tsc / eslint 的缓存尚不存在，脚本会先跑一次不计时的预热，再测热缓存耗时。
 *   - 子进程 stdout/stderr 重定向到临时文件后读回，不用管道（与 gate.mjs capture 同因：
 *     某些沙箱下命名管道会 EPERM）；全部用 node 直接调用 node_modules 下入口，不经 npm/npx。
 *   - 0.6.0 基线（FREEZE §10.2）：W3 收尾实测重设，阈值 = 实测 × 2（见 scripts/perf-budget.json
 *     的 measuredSeconds / thresholdsSeconds）；W10 复测。
 *   - 超限阈值来自 scripts/perf-budget.json；阈值与机器强相关 —— 换机 / CI 可放宽阈值，或加
 *     `--warn-only`（或环境变量 PERF_BUDGET_WARN_ONLY=1，或配置 "warnOnly": true）让耗时超限
 *     仅告警、不改退出码；但命令本身非 0 退出（编译/lint/build/测试失败）在仅告警模式下仍算失败。
 *
 * 用法：
 *   node scripts/perf-budget.mjs [--warn-only]
 *     // 打印读数表；超限或任一命令非 0 退出 → exit 1（--warn-only 时耗时超限不失败，仅告警）
 *
 * 也被 scripts/gate.mjs 的 perf-budget 命令调用（不纳入 all，避免重复跑 vitest）。
 */

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { cpus, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE = process.execPath;
const CONFIG_REL = path.join("scripts", "perf-budget.json");
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const FAIL_TAIL_LINES = 15;

/** 从 tsconfig.json 解析 tsc incremental 的 tsbuildinfo 落盘位置；未启用增量返回 null。 */
function resolveTsBuildInfo(root) {
  try {
    const cfg = JSON.parse(readFileSync(path.join(root, "tsconfig.json"), "utf8"));
    const co = cfg.compilerOptions ?? {};
    if (co.incremental !== true && co.composite !== true) return null;
    if (typeof co.tsBuildInfoFile === "string") return path.resolve(root, co.tsBuildInfoFile);
    return path.join(root, "tsconfig.tsbuildinfo");
  } catch {
    return null;
  }
}

function tailLines(text, n) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-n);
}

function loadConfig(root) {
  const abs = path.join(root, CONFIG_REL);
  if (!existsSync(abs)) throw new Error(`预算文件不存在：${CONFIG_REL}`);
  const cfg = JSON.parse(readFileSync(abs, "utf8"));
  const t = cfg.thresholdsSeconds;
  if (!t || typeof t !== "object") throw new Error(`${CONFIG_REL} 缺少 thresholdsSeconds 字段`);
  for (const key of ["tsc", "eslint", "viteBuild", "vitest"]) {
    if (!Number.isFinite(t[key]) || t[key] <= 0) {
      throw new Error(`${CONFIG_REL} 的 thresholdsSeconds.${key} 必须是正数`);
    }
  }
  return cfg;
}

function buildSteps(root) {
  const eslintCacheRel = path.join("node_modules", ".cache", "eslint");
  return [
    {
      key: "tsc",
      label: "tsc --noEmit (热缓存)",
      bin: "typescript/bin/tsc",
      args: ["--noEmit"],
      /** 返回预热所需缓存路径；无缓存概念的步骤省略 */
      warmCache: () => {
        const p = resolveTsBuildInfo(root);
        return p ? { path: p, hint: "tsconfig incremental (tsbuildinfo)" } : null;
      },
    },
    {
      key: "eslint",
      label: "eslint (热缓存)",
      bin: "eslint/bin/eslint.js",
      // 与 gate.mjs lint 的 glob / 参数保持一致，才能命中同一份磁盘缓存
      args: [
        "src/**/*.{ts,tsx}",
        "--max-warnings",
        "0",
        "--cache",
        "--cache-location",
        eslintCacheRel,
      ],
      warmCache: () => ({ path: path.join(root, eslintCacheRel), hint: "--cache" }),
    },
    {
      key: "viteBuild",
      label: "vite build",
      bin: "vite/bin/vite.js",
      args: ["build"],
    },
    {
      key: "vitest",
      label: "vitest run",
      bin: "vitest/vitest.mjs",
      args: ["run"],
    },
  ];
}

/** 用 node 直接跑 node_modules 下的入口；输出重定向到临时文件，返回耗时与退出码。 */
function makeRunner(root, tmp) {
  let seq = 0;
  return function run(binRel, args, timeoutMs) {
    seq += 1;
    const outFile = path.join(tmp, `run-${seq}.txt`);
    const binAbs = path.join(root, "node_modules", ...binRel.split("/"));
    const fd = openSync(outFile, "w");
    const started = performance.now();
    let r;
    try {
      r = spawnSync(NODE, [binAbs, ...args], {
        cwd: root,
        stdio: ["ignore", fd, fd],
        env: process.env,
        timeout: timeoutMs,
        windowsHide: true,
      });
    } finally {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    const elapsedMs = performance.now() - started;
    let text = "";
    try {
      text = readFileSync(outFile, "utf8");
    } catch {
      /* ignore */
    }
    let status = r.status ?? 1;
    let timedOut = false;
    if (r.error) {
      if (r.error.code === "ETIMEDOUT") {
        status = 124;
        timedOut = true;
      } else {
        status = 127;
      }
    }
    return {
      status,
      signal: r.signal ?? null,
      error: r.error ?? null,
      timedOut,
      elapsedMs,
      text,
    };
  };
}

/**
 * 运行耗时预算检查。
 * @param {string} [root] 项目根目录
 * @param {{ warnOnly?: boolean, onProgress?: (line: string) => void }} [options]
 * @returns {{ ok: boolean, lines: string[], results: Array<{key: string, label: string, seconds: number, budgetSeconds: number, exitCode: number, timedOut: boolean, withinBudget: boolean}> }}
 */
export function runPerfBudget(root = ROOT, options = {}) {
  const lines = [];
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  const emit = (line) => {
    lines.push(line);
    if (onProgress) onProgress(line);
  };

  let cfg;
  try {
    cfg = loadConfig(root);
  } catch (e) {
    emit(`[perf-budget] ✗ 无法读取预算配置：${e.message}`);
    return { ok: false, lines, results: [] };
  }

  const envWarn = /^(1|true|yes)$/i.test(process.env.PERF_BUDGET_WARN_ONLY ?? "");
  const warnOnly =
    typeof options.warnOnly === "boolean" ? options.warnOnly : Boolean(cfg.warnOnly) || envWarn;
  const timeoutMs =
    Number.isFinite(cfg.timeoutSeconds) && cfg.timeoutSeconds > 0
      ? cfg.timeoutSeconds * 1000
      : DEFAULT_TIMEOUT_MS;

  const thresholds = cfg.thresholdsSeconds;
  const steps = buildSteps(root);
  const tmp = mkdtempSync(path.join(tmpdir(), "my-chat-perf-"));
  const run = makeRunner(root, tmp);
  const results = [];
  const timingOver = [];
  const commandFailed = [];

  emit("[perf-budget] 耗时预算（墙钟，含 node 启动与结果落盘；阈值与机器相关，见 scripts/perf-budget.json）");
  if (typeof cfg.machine === "string" && cfg.machine) emit(`  机器: ${cfg.machine}`);
  if (typeof cfg.measuredAt === "string" && cfg.measuredAt) emit(`  基线实测日期: ${cfg.measuredAt}`);
  const cpu0 = cpus()[0]?.model;
  if (cpu0) emit(`  当前机器 CPU: ${cpu0}`);

  try {
    for (const step of steps) {
      // 缓存不存在时先不计时预热一次，确保测到的是「热缓存」耗时
      if (step.warmCache) {
        const c = step.warmCache();
        if (c && !existsSync(c.path)) {
          emit(`  … 预热 ${step.key}：${c.hint} 缓存不存在，先跑一次不计时`);
          const w = run(step.bin, step.args, timeoutMs);
          if (w.status !== 0) {
            emit(`  … 预热 ${step.key} exit ${w.status}（仅预热，不计入结果；正式测量会再次记录退出码）`);
          }
        }
      }

      const r = run(step.bin, step.args, timeoutMs);
      const seconds = r.elapsedMs / 1000;
      const budgetSeconds = thresholds[step.key];
      const withinBudget = seconds <= budgetSeconds;
      const exitOk = r.status === 0 && !r.timedOut;

      results.push({
        key: step.key,
        label: step.label,
        seconds,
        budgetSeconds,
        exitCode: r.status,
        timedOut: r.timedOut,
        withinBudget,
        exitOk,
      });

      let verdict;
      if (!exitOk && !withinBudget) verdict = r.timedOut ? "超时且超限" : "失败且超限";
      else if (!exitOk) verdict = r.timedOut ? "超时" : "失败";
      else if (!withinBudget) verdict = `超限 +${(seconds - budgetSeconds).toFixed(2)}s`;
      else verdict = "ok";

      emit(
        `  ${withinBudget && exitOk ? "ok  " : "FAIL"}  ${step.label.padEnd(26)} ${seconds
          .toFixed(2)
          .padStart(7)}s / 上限 ${budgetSeconds.toFixed(1).padStart(6)}s  exit ${String(
          r.status
        ).padStart(3)}  ${verdict}`
      );

      if (!withinBudget) timingOver.push({ key: step.key, seconds, budgetSeconds, excess: seconds - budgetSeconds });
      if (!exitOk) {
        commandFailed.push({ key: step.key, exitCode: r.status, timedOut: r.timedOut });
        if (r.error) emit(`       错误: ${r.error.message}`);
        const tail = tailLines(r.text, FAIL_TAIL_LINES);
        if (tail.length > 0) {
          emit(`       输出末尾（最后 ${tail.length} 行）:`);
          for (const l of tail) emit(`         | ${l}`);
        }
      }
    }
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  const commandsOk = commandFailed.length === 0;
  const timingOk = timingOver.length === 0;
  const ok = commandsOk && (timingOk || warnOnly);

  if (commandsOk && timingOk) {
    emit("[perf-budget] 全部通过（四项均在预算内且 exit 0）");
  } else {
    emit("[perf-budget] ✗ 未通过:");
    for (const f of commandFailed) {
      const detail = f.timedOut ? "执行超时" : `exit ${f.exitCode}`;
      emit(`    · ${f.key} 命令失败（${detail}）`);
    }
    for (const t of timingOver) {
      emit(
        `    · ${t.key} 耗时 ${t.seconds.toFixed(2)}s > 上限 ${t.budgetSeconds.toFixed(1)}s（超出 +${t.excess.toFixed(
          2
        )}s）`
      );
    }
    if (!timingOk && commandsOk && warnOnly) {
      emit("[perf-budget] ⚠ 仅告警模式：耗时超限不改退出码（--warn-only / PERF_BUDGET_WARN_ONLY=1 / warnOnly=true）");
      emit("[perf-budget] ⚠ 仅告警完成（有耗时超限，命令本身均 exit 0）");
    }
  }

  return { ok, lines, results };
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const warnOnlyFlag = process.argv.includes("--warn-only");
  const { ok } = runPerfBudget(ROOT, {
    warnOnly: warnOnlyFlag ? true : undefined,
    onProgress: (line) => console.log(line),
  });
  process.exit(ok ? 0 : 1);
}
