#!/usr/bin/env node
/**
 * scripts/gate.mjs — my-chat 0.6.0 项目闸门统一入口（00-FREEZE §10.2 新链）
 *
 * ══════════════════════════════════════════════════════════════════════
 * 一、为什么存在
 * ══════════════════════════════════════════════════════════════════════
 * 项目以 node 直接调用 node_modules 下的二进制（不用 npm/npx shim）；
 * 所有闸门都是「能证伪」的判据：真跑 + 读数 + 断言期望值，任一条不符即非 0 退出。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 二、0.6.0 `all` 链（FREEZE §10.2 终稿顺序；04-waves 注明含 ui-contract v3 与 plugin-unit）
 * ══════════════════════════════════════════════════════════════════════
 *   contract（audit 命令对账 + 线协议参数名对账）
 *   → ui-contract（v3：27 面板 / 8 组 / 快捷键唯一 / nameKey 存在 / loader 全等）
 *   → typecheck → lint（--max-warnings 0 + 新壳禁字面颜色/字号规则）
 *   → format → rust-check（cargo fmt --check + clippy -D warnings）
 *   → test（vitest 断言 + cargo test 断言 + plugin-unit）
 *   → coverage → build（tsc + vite build）→ size-budget → bundle-budget
 *   → kernel-smoke（kernel-tests/，需先 assemble:kernel；无资源时显式 skip 并打印原因，CI 必跑）
 *   → secrets-scan
 *
 * ══════════════════════════════════════════════════════════════════════
 * 三、沙箱约束
 * ══════════════════════════════════════════════════════════════════════
 * 子进程输出一律重定向到临时文件后读文件，不用管道（stdio:'pipe'）。
 * 子进程环境剔除 HTTP(S)_PROXY/ALL_PROXY 等代理变量（BRIEF 硬约束）。
 *
 * 用法:
 *   node scripts/gate.mjs all
 *   node scripts/gate.mjs contract | ui-contract | typecheck | lint | format | rust-check
 *   node scripts/gate.mjs test | coverage | build | size-budget | bundle-budget
 *   node scripts/gate.mjs kernel-smoke [-- --require-assembled]
 *   node scripts/gate.mjs plugin-unit | secrets-scan | perf-budget [-- --warn-only]
 *   node scripts/gate.mjs rustfmt | rust-clippy | rust-test
 *   node scripts/gate.mjs assert-tests | assert-coverage | assert-lint | assert-format
 *   node scripts/gate.mjs assert-rustfmt | assert-bundle-budget | assert-build
 *
 * 退出码:0 通过;1 断言失败;其它非 0 = 子进程退出码;127 = 无法启动。
 */

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runBundleBudget } from "./bundle-budget.mjs";
import { runSizeBudget } from "./size-budget.mjs";

/** 项目根:始终由脚本自身位置推导,与调用时 cwd 无关 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE = process.execPath;

/**
 * 基线读数（00-FREEZE §10.2；每波收尾由 gate-owner 按实测量化更新，只升不降）。
 * 规则：
 *   minTests        := floor(实测 passed × 0.98 / 10) × 10（只升不降）
 *   maxSkippedTests := 实测 skipped 数（只降不升；skippedWhitelist 命中的本机依赖跳过不计入）
 *   coverageFloors  := max(上一波地板, floor(实测 − 1pp))
 *   rustMinPassed       := cargo test 实测 passed 合计（只升不降）
 *   pluginUnitMinPassed := node --test sidecar/plugins/kernel-*\/test/*.test.mjs 实测 pass 合计（只升不降）
 */
const BASELINE = {
  measuredAt: "W10-F 冻结（2027-01-01，W10-F gate-owner 实测：HEAD 99e1ced（W10-fix 合并后：设置→关于懒加载 THIRD_PARTY_NOTICES + 1 用例）；assemble-kernel 重装配 + kernel-tests 107/107 + tests/migration 38/38；gate all 两次 exit 0；承接 W9-fix 基线）",
  // vitest：W10-F 实测 173 文件 / 2223 passed / 0 failed / 0 skipped（vitest run + vitest run --coverage 同读数；W10-fix 新增 1 用例）。
  // minTests := floor(2223 × 0.98 / 10) × 10 = floor(217.854) × 10 = 2170（与 W9-fix 持平；只升不降，不重设）
  minTests: 2170,
  // 实测 skipped = 0（只降不升）
  maxSkippedTests: 0,
  // 本机依赖跳过白名单（不计入 maxSkippedTests）：当前为空；新增白名单必须写明理由。
  skippedWhitelist: [],
  // vitest coverage（v8，控制台 All files 口径：% Stmts / % Branch / % Funcs / % Lines）
  // W10-F 实测（2027-01-01 gate-owner 跑 `vitest run --coverage`，173 文件 / 2223 passed）：statements 83.85 / branches 74.15 / functions 86.65 / lines 87.69。
  // 口径（主代理裁决 A，W9-close2）：vite.config.ts coverage.exclude 增加 "src/test/e2e/**"——测试基建（rpcDefaults.ts 默认应答表 / harness）不计入覆盖率；src/test 其余（mockKernel/mockHost/helpers）照计。
  // 地板 := max(上一波地板 86/82/85/73, floor(实测 − 1pp) = 86/82/85/73) = 86 / 82 / 85 / 73（按 §10.2 只升不降，数值不变）
  coverageFloors: { lines: 86, statements: 82, functions: 85, branches: 73 },
  // cargo test（src-tauri，全部 test binary 的 passed 合计）
  // W10-F 未触动 Rust；实测 278 passed / 0 failed / 1 ignored（ignored=gateway::tests::real_kernel_smoke）→ floor 保持 278
  rustMinPassed: 278,
  // plugin-unit（sidecar/plugins/kernel-*/test/*.test.mjs；node --test）
  // W10-F 实测：39 个测试文件 / 548 passed / 0 failed / 0 skipped → floor 保持 548（只升不降）
  pluginUnitMinPassed: 548,
  // lint / format
  maxLintWarnings: 0,
  lintErrors: 0,
  maxPrettierUnformatted: 0,
  maxRustfmtDiffFiles: 0,
};

const BIN = {
  tsc: "node_modules/typescript/bin/tsc",
  vite: "node_modules/vite/bin/vite.js",
  vitest: "node_modules/vitest/vitest.mjs",
  eslint: "node_modules/eslint/bin/eslint.js",
  prettier: "node_modules/prettier/bin/prettier.cjs",
};

/** 源码 glob：与 package.json scripts 一致，防两处漂移 */
const SRC_GLOB = "src/**/*.{ts,tsx,css,html}";
const LINT_GLOB = "src/**/*.{ts,tsx}";

const TMP = mkdtempSync(path.join(tmpdir(), "my-chat-gate-"));

/** 子进程环境：剔除代理变量（BRIEF 硬约束：跑 node/cargo 前 unset 代理）。 */
const PROXY_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "grpc_proxy",
];
function cleanEnv() {
  const env = { ...process.env };
  for (const k of PROXY_KEYS) delete env[k];
  return env;
}

/** 解析 cargo:优先 $CARGO,其次 rustup 默认安装位置,最后退回 PATH 里的 cargo */
function resolveCargo() {
  const bin = process.platform === "win32" ? "cargo.exe" : "cargo";
  const candidates = [process.env.CARGO, path.join(homedir(), ".cargo", "bin", bin)].filter(
    Boolean
  );
  for (const c of candidates) if (existsSync(c)) return c;
  return "cargo";
}
const CARGO = resolveCargo();

/** 直接跑,stdio 全继承(给人看的闸门) */
function step(cmd, args, cwd = ".") {
  console.log(`\n▸ ${[cmd, ...args].join(" ")}`);
  const r = spawnSync(cmd, args, {
    cwd: path.resolve(ROOT, cwd),
    stdio: "inherit",
    env: cleanEnv(),
  });
  if (r.error) {
    console.error(`✗ 无法启动:${r.error.message}`);
    return 127;
  }
  return r.status ?? 1;
}

/** 去掉 ANSI 转义（TERM=xterm-256color 下 chalk/prettier 重定向后仍可能上色，会干扰读数解析）。 */
function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u001b\[[0-9;]*m/g, "");
}

/** 跑并把 stdout+stderr 重定向到临时文件后读回(不用管道,规避 EPERM) */
function capture(cmd, args, cwd = ".") {
  const out = path.join(TMP, `cap-${Math.random().toString(36).slice(2)}.txt`);
  const fd = openSync(out, "w");
  try {
    const r = spawnSync(cmd, args, {
      cwd: path.resolve(ROOT, cwd),
      stdio: ["ignore", fd, fd],
      env: cleanEnv(),
    });
    return {
      status: r.status ?? 1,
      text: existsSync(out) ? stripAnsi(readFileSync(out, "utf8")) : "",
    };
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

function tailLines(text, n) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-n);
}

/** 断言小工具（每次运行独立一份失败表）。 */
function makeChecker(title) {
  const failures = [];
  return {
    check(ok, label, detail) {
      if (ok) console.log(`  ✓ ${label}`);
      else {
        console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
        failures.push(label);
      }
    },
    finish() {
      if (failures.length) {
        console.error(`\n✗ ${title}: ${failures.length} 条断言未过`);
        failures.forEach((f) => console.error(`   · ${f}`));
        return 1;
      }
      console.log(`\n✓ ${title}: 全部断言通过`);
      return 0;
    },
  };
}

function script(rel) {
  return path.join(...rel.split("/"));
}

// ── 各闸门实现 ──────────────────────────────────────────────

function runContract() {
  return step(NODE, [script("scripts/audit.mjs")]);
}
function runUiContract() {
  return step(NODE, [script("scripts/ui-contract.mjs")]);
}
function runTypecheck() {
  return step(NODE, [BIN.tsc, "--noEmit"]);
}
function runLint() {
  // ⚠️ 必须带 --max-warnings 0：eslint 默认「有告警仍 exit 0」= 假绿。
  return step(NODE, [
    BIN.eslint,
    LINT_GLOB,
    "--max-warnings",
    "0",
    "--cache",
    "--cache-location",
    path.join("node_modules", ".cache", "eslint"),
  ]);
}
function runFormat() {
  return step(NODE, [BIN.prettier, "--check", SRC_GLOB]);
}
function runRustfmt() {
  return step(CARGO, ["fmt", "--check"], "src-tauri");
}
function runRustClippy() {
  // ⚠️ 必须 `-- -D warnings`：clippy 告警默认不改退出码。
  return step(CARGO, ["clippy", "--all-targets", "--", "-D", "warnings"], "src-tauri");
}
/** rust-check = fmt + clippy -D warnings（§10.2）。 */
function runRustCheck() {
  const a = runRustfmt();
  if (a !== 0) {
    console.error("✗ rustfmt 未过，不继续 clippy");
    return a;
  }
  return runRustClippy();
}

/** vitest：真跑 + JSON 报告 + 断言（0 失败 / passed ≥ minTests / 非白名单 skipped ≤ maxSkippedTests）。 */
function runVitestAsserts() {
  const c = makeChecker("vitest 测试断言");
  const report = path.join(TMP, `vitest-report-${Date.now()}.json`);
  console.log(
    `\n▸ vitest run（断言：0 失败 · passed ≥ ${BASELINE.minTests} · skipped ≤ ${BASELINE.maxSkippedTests}；基线：${BASELINE.measuredAt}）`
  );
  const r = spawnSync(
    NODE,
    [BIN.vitest, "run", "--reporter=json", `--outputFile=${report}`],
    { cwd: ROOT, stdio: "inherit", env: cleanEnv() }
  );
  if (!existsSync(report)) {
    c.check(false, "vitest 产出 JSON 报告", r.error?.message ?? "报告文件不存在（vitest 启动失败？）");
    return c.finish();
  }
  let j;
  try {
    j = JSON.parse(readFileSync(report, "utf8"));
  } catch (e) {
    c.check(false, "vitest JSON 报告可解析", e?.message ?? String(e));
    return c.finish();
  }
  const skippedAll = j.numSkippedTests ?? j.numPendingTests ?? 0;
  const skippedList = [];
  const skippedWhitelisted = [];
  for (const f of j.testResults ?? []) {
    const rel = path.relative(ROOT, f.name ?? "").split(path.sep).join("/");
    const whitelisted = BASELINE.skippedWhitelist.some((pat) => rel.includes(pat));
    for (const a of f.assertionResults ?? []) {
      if (a.status === "skipped" || a.status === "pending" || a.status === "todo") {
        const item = `${rel} :: ${a.fullName ?? a.title ?? "(未命名)"}`;
        if (whitelisted) skippedWhitelisted.push(item);
        else skippedList.push(item);
      }
    }
  }
  // 若报告没有逐条明细（跳过数 > 0 但列不出条目），不做白名单抵扣
  const nonWhitelistedSkipped = skippedAll === 0 ? 0 : skippedList.length > 0 ? skippedList.length : skippedAll;
  console.log(
    `  total=${j.numTotalTests} passed=${j.numPassedTests} failed=${j.numFailedTests} skipped=${skippedAll}（白名单 ${skippedWhitelisted.length}） files=${j.testResults?.length ?? "?"}`
  );
  c.check(j.numFailedTests === 0, "失败用例数 == 0", `实测 ${j.numFailedTests}`);
  c.check(
    j.numPassedTests >= BASELINE.minTests,
    `通过用例数 ≥ 基线 ${BASELINE.minTests}`,
    `实测 ${j.numPassedTests}`
  );
  c.check(
    nonWhitelistedSkipped <= BASELINE.maxSkippedTests,
    `非白名单跳过用例数 ≤ 上限 ${BASELINE.maxSkippedTests}`,
    `实测 ${nonWhitelistedSkipped}（总跳过 ${skippedAll}）`
  );
  if (nonWhitelistedSkipped > BASELINE.maxSkippedTests) {
    console.error("✗ 非白名单跳过用例超上限：");
    for (const s of skippedList) console.error(`   · ${s}`);
  }
  c.check(j.success === true, "vitest success == true", `实测 ${j.success}`);
  return c.finish();
}

/** cargo test：真跑 + 解析 test result 行 + 断言（0 失败 / passed 合计 ≥ rustMinPassed）。 */
function runCargoTestAsserts() {
  const c = makeChecker("cargo test 断言");
  console.log(
    `\n▸ cargo test（src-tauri；断言：0 失败 · passed 合计 ≥ ${BASELINE.rustMinPassed}；基线：${BASELINE.measuredAt}）`
  );
  if (!existsSync(path.join(ROOT, "src-tauri", "Cargo.toml"))) {
    c.check(false, "src-tauri/Cargo.toml 存在", "不存在");
    return c.finish();
  }
  const r = capture(CARGO, ["test"], "src-tauri");
  const text = r.text;
  const rows = [
    ...text.matchAll(
      /test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out/g
    ),
  ];
  let passed = 0;
  let failed = 0;
  let ignored = 0;
  for (const m of rows) {
    passed += Number(m[2]);
    failed += Number(m[3]);
    ignored += Number(m[4]);
    console.log(`  · test result: ${m[1]}. ${m[2]} passed; ${m[3]} failed; ${m[4]} ignored`);
  }
  if (r.status !== 0) {
    console.error(`✗ cargo test 失败（exit ${r.status}）`);
    for (const l of tailLines(text, 40)) console.error(`   | ${l}`);
    c.check(false, "cargo test 退出码 == 0", `实测 ${r.status}`);
    return c.finish();
  }
  c.check(rows.length > 0, "解析到 cargo test 的 test result 行", `实测 ${rows.length} 行`);
  c.check(failed === 0, "Rust 失败用例数 == 0", `实测 ${failed}`);
  c.check(passed >= BASELINE.rustMinPassed, `Rust passed 合计 ≥ 基线 ${BASELINE.rustMinPassed}`, `实测 ${passed}（ignored ${ignored}）`);
  return c.finish();
}

/**
 * plugin-unit：node --test sidecar/plugins/kernel-<x>/test/<name>.test.mjs（W4 起 5 个文件 / 39 用例）。
 * 真跑 + 解析 node --test 的 TAP 汇总 + 断言（exit 0 / 0 失败 / 0 跳过 / pass ≥ pluginUnitMinPassed）。
 * W3-D 时尚无内核插件单测（0 个文件 → 显式 skip）；W4-A 起 kernel-credentials / kernel-migrate 已带单测，
 * 故「0 个文件」改为断言失败（防止单测被误删后静默假绿）。
 */
function pluginUnitFiles() {
  const dir = path.join(ROOT, "sidecar", "plugins");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith("kernel-")) continue;
    const tdir = path.join(dir, e.name, "test");
    if (!existsSync(tdir)) continue;
    for (const f of readdirSync(tdir)) {
      if (/\.test\.m?js$/.test(f)) out.push(path.join("sidecar", "plugins", e.name, "test", f));
    }
  }
  return out.sort();
}
function runPluginUnit() {
  const c = makeChecker("plugin-unit 断言");
  const files = pluginUnitFiles();
  console.log(
    `\n▸ plugin-unit: node --test sidecar/plugins/kernel-*/test/*.test.mjs（断言：0 失败 · 0 跳过 · pass ≥ ${BASELINE.pluginUnitMinPassed}；基线：${BASELINE.measuredAt}）`
  );
  if (files.length === 0) {
    c.check(
      false,
      "发现 sidecar/plugins/kernel-*/test/*.test.mjs",
      "0 个文件（W4 起 kernel-credentials / kernel-migrate 必须带单测）"
    );
    return c.finish();
  }
  console.log(`  发现 ${files.length} 个插件单测文件：${files.join(", ")}`);
  const r = capture(NODE, ["--test", ...files]);
  process.stdout.write(r.text.endsWith("\n") ? r.text : r.text + "\n");
  const num = (label) => {
    const m = [...r.text.matchAll(new RegExp(`^# ${label} (\\d+)\\s*$`, "gm"))];
    return m.length ? Number(m[m.length - 1][1]) : NaN;
  };
  const tests = num("tests");
  const pass = num("pass");
  const fail = num("fail");
  const skipped = num("skipped");
  console.log(
    `  plugin-unit: tests=${tests} pass=${pass} fail=${fail} skipped=${skipped} exit=${r.status}`
  );
  c.check(r.status === 0, "node --test 退出码 == 0", `实测 ${r.status}`);
  c.check(Number.isFinite(tests) && tests > 0, "解析到 node --test 汇总（# tests）", `实测 ${tests}`);
  c.check(fail === 0, "失败用例数 == 0", `实测 ${fail}`);
  c.check(
    pass >= BASELINE.pluginUnitMinPassed,
    `通过用例数 ≥ 基线 ${BASELINE.pluginUnitMinPassed}`,
    `实测 ${pass}`
  );
  c.check(skipped === 0, "跳过用例数 == 0", `实测 ${skipped}`);
  return c.finish();
}

/** gate `test` = vitest 断言 + cargo test 断言 + plugin-unit。 */
function runTest() {
  const a = runVitestAsserts();
  if (a !== 0) return a;
  const b = runCargoTestAsserts();
  if (b !== 0) return b;
  return runPluginUnit();
}

/** coverage：vitest --coverage，解析控制台 All files 行与地板比较（FREEZE §10.2 新地板）。 */
function runCoverage() {
  const c = makeChecker("coverage 断言");
  const floors = BASELINE.coverageFloors;
  console.log(
    `\n▸ vitest run --coverage（断言覆盖率四项地板 lines≥${floors.lines} statements≥${floors.statements} functions≥${floors.functions} branches≥${floors.branches}；基线：${BASELINE.measuredAt}）`
  );
  const r = capture(NODE, [BIN.vitest, "run", "--coverage"]);
  const lines = r.text.replace(/\r\n/g, "\n").split("\n");
  if (r.status !== 0) {
    console.error("✗ vitest --coverage 本身失败，无法断言读数；输出末尾：");
    for (const l of tailLines(r.text, 40)) console.error(`   | ${l}`);
    return r.status || 1;
  }
  const line = lines.find((l) => l.trim().startsWith("All files"));
  if (!line) {
    c.check(false, "控制台存在 'All files' 汇总行");
    for (const l of tailLines(r.text, 20)) console.error(`   | ${l}`);
    return c.finish();
  }
  // 列序：% Stmts | % Branch | % Funcs | % Lines
  const cells = line
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  const got = {
    statements: Number(cells[1]),
    branches: Number(cells[2]),
    functions: Number(cells[3]),
    lines: Number(cells[4]),
  };
  console.log(
    `  All files: statements=${got.statements}% branches=${got.branches}% functions=${got.functions}% lines=${got.lines}%`
  );
  for (const k of ["lines", "statements", "functions", "branches"]) {
    const floor = floors[k];
    c.check(Number.isFinite(got[k]) && got[k] >= floor, `${k} ≥ ${floor}%`, `实测 ${got[k]}%`);
  }
  return c.finish();
}

function runBuild() {
  const a = step(NODE, [BIN.tsc, "--noEmit"]);
  if (a !== 0) {
    console.error("✗ typecheck 未过,不继续 vite build");
    return a;
  }
  return step(NODE, [BIN.vite, "build"]);
}

function runSizeBudgetGate() {
  console.log("\n▸ size-budget");
  const { ok, lines } = runSizeBudget(ROOT);
  for (const line of lines) console.log(line);
  return ok ? 0 : 1;
}

function runBundleBudgetGate() {
  console.log("\n▸ bundle-budget");
  const { ok, lines } = runBundleBudget(ROOT);
  for (const line of lines) console.log(line);
  return ok ? 0 : 1;
}

/** kernel-smoke：装配后跑 kernel-tests/run.mjs；无资源显式 skip（CI / --require-assembled 时必跑）。 */
function runKernelSmoke() {
  const extra = process.argv.slice(3).filter((a) => a !== "--");
  const requireAssembled =
    extra.includes("--require-assembled") || /^(1|true)$/i.test(process.env.CI ?? "");
  const runMjs = path.join(ROOT, "kernel-tests", "run.mjs");
  const binMarker = path.join(
    ROOT,
    "src-tauri",
    "resources",
    "kernel",
    "app",
    "node_modules",
    "@deepseek-ai",
    "dsh",
    "lib",
    "bin.js"
  );
  console.log("\n▸ kernel-smoke: kernel-tests/（node kernel-tests/run.mjs）");
  if (!existsSync(runMjs)) {
    console.error("✗ kernel-tests/run.mjs 不存在（W3-A 产物缺失：kernel-tests/run.mjs + w3-*.test.mjs）");
    return 1;
  }
  if (!existsSync(binMarker)) {
    const why =
      "src-tauri/resources/kernel/app 未装配（缺 node_modules/@deepseek-ai/dsh/lib/bin.js）——先跑 node scripts/assemble-kernel.mjs";
    if (requireAssembled) {
      console.error(`✗ kernel-smoke 在 CI / --require-assembled 下必须实跑：${why}`);
      return 1;
    }
    console.log(`  ⚠ kernel-smoke 显式 skip：${why}。`);
    console.log("  （无装配资源时本闸门显式跳过并打印原因；CI Windows job 装配后必跑；W3 验收：assemble:kernel 后应为 6/6）");
    return 0;
  }
  const args = [runMjs, ...extra.filter((a) => a !== "--require-assembled")];
  const r = capture(NODE, args);
  process.stdout.write(r.text.endsWith("\n") ? r.text : r.text + "\n");
  if (r.status !== 0) {
    console.error(`✗ kernel-smoke 失败（exit ${r.status}）`);
    return r.status || 1;
  }
  if (/\[kernel-smoke\]\s*SKIP/i.test(r.text)) {
    console.log("  ⚠ kernel-smoke 显式跳过（原因见上）");
    return 0;
  }
  console.log("✓ kernel-smoke 通过（kernel-tests 全部用例）");
  return 0;
}

function runSecretsScan() {
  return step(NODE, [script("scripts/secret-scan.mjs")]);
}
function runPerfBudget() {
  return step(NODE, [script("scripts/perf-budget.mjs"), ...process.argv.slice(3)]);
}

/** lint 断言：0 错误且告警数不超基线（无缓存重跑）。 */
function runAssertLint() {
  const c = makeChecker("assert-lint");
  const r = capture(NODE, [BIN.eslint, LINT_GLOB]);
  let errors = NaN;
  let warnings = NaN;
  const sum = r.text.match(/(\d+)\s+problems?\s*\(\s*(\d+)\s+errors?\s*,\s*(\d+)\s+warnings?\s*\)/i);
  if (sum) {
    errors = Number(sum[2]);
    warnings = Number(sum[3]);
  } else {
    const lines = r.text.split("\n");
    errors = lines.filter((l) => /^\s*\d+:\d+\s+error\b/.test(l)).length;
    warnings = lines.filter((l) => /^\s*\d+:\d+\s+warning\b/.test(l)).length;
  }
  console.log(`  errors=${errors} warnings=${warnings}`);
  c.check(errors === BASELINE.lintErrors, `错误数 == ${BASELINE.lintErrors}`, `实测 ${errors}`);
  c.check(
    Number.isFinite(warnings) && warnings <= BASELINE.maxLintWarnings,
    `告警数 ≤ 基线 ${BASELINE.maxLintWarnings}`,
    `实测 ${warnings}`
  );
  return c.finish();
}

/** format 断言：prettier 不合格文件数 ≤ 基线。 */
function runAssertFormat() {
  const c = makeChecker("assert-format");
  const r = capture(NODE, [BIN.prettier, "--check", SRC_GLOB]);
  const bad = r.text.split("\n").filter((l) => l.startsWith("[warn]")).length;
  console.log(`  prettier 不合格文件 = ${bad}`);
  c.check(r.status === 0, "prettier --check 退出码 == 0", `实测 ${r.status}`);
  c.check(
    bad <= BASELINE.maxPrettierUnformatted,
    `不合格文件数 ≤ ${BASELINE.maxPrettierUnformatted}`,
    `实测 ${bad}`
  );
  return c.finish();
}

/** rustfmt 断言：有 diff 的文件数 ≤ 基线。 */
function runAssertRustfmt() {
  const c = makeChecker("assert-rustfmt");
  const r = capture(CARGO, ["fmt", "--check"], "src-tauri");
  const files = new Set(
    [...r.text.matchAll(/^Diff in (.+?):\d+/gm)].map((m) => m[1].replace(/^\\\\\?\\/, ""))
  );
  console.log(`  rustfmt 有 diff 的文件 = ${files.size}`);
  c.check(r.status === 0, "cargo fmt --check 退出码 == 0", `实测 ${r.status}`);
  c.check(
    files.size <= BASELINE.maxRustfmtDiffFiles,
    `有 diff 的文件数 ≤ ${BASELINE.maxRustfmtDiffFiles}`,
    `实测 ${files.size}`
  );
  return c.finish();
}

/** build 断言：dist 产物真实可用。 */
function runAssertBuild() {
  const c = makeChecker("assert-build");
  const code = runBuild();
  if (code !== 0) {
    c.check(false, "build 成功", `exit ${code}`);
    return c.finish();
  }
  const dist = path.join(ROOT, "dist");
  const indexPath = path.join(dist, "index.html");
  c.check(existsSync(indexPath), "dist/index.html 存在");
  if (existsSync(indexPath)) {
    const html = readFileSync(indexPath, "utf8");
    c.check(/<script/i.test(html) || /<link/i.test(html), "index.html 含 script/link 引用");
    const refs = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((m) => m[1]);
    c.check(refs.length > 0, "index.html 至少引用一个 assets 资源", `实测 ${refs.length}`);
    const missing = refs.filter((rel) => !existsSync(path.join(dist, rel)));
    c.check(missing.length === 0, "所有被引用的 assets 均真实存在", `缺失:${missing.join(",")}`);
  }
  const assetsDir = path.join(dist, "assets");
  if (existsSync(assetsDir)) {
    const js = readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    const total = js.reduce((s, f) => s + statSync(path.join(assetsDir, f)).size, 0);
    console.log(`  assets: ${js.length} 个 js,合计 ${(total / 1024).toFixed(1)} kB`);
    c.check(js.length > 0, "产出至少一个 js chunk");
    c.check(total > 100 * 1024, "js 总量 > 100 kB(排除空构建)", `实测 ${(total / 1024).toFixed(1)} kB`);
  } else {
    c.check(false, "dist/assets 目录存在");
  }
  return c.finish();
}

function runAssertBundleBudget() {
  const c = makeChecker("assert-bundle-budget");
  const { ok, lines } = runBundleBudget(ROOT);
  for (const line of lines) console.log(line);
  c.check(ok, "包体预算：全部实测项不超上限（缺产物项 skip）");
  return c.finish();
}

// ── 闸门表 ──────────────────────────────────────────────────
const GATES = {
  contract: { desc: "契约静态对账（scripts/audit.mjs：命令双向 + 线协议参数名 + i18n）", run: runContract },
  "ui-contract": { desc: "内置面板清单 v3 契约（scripts/ui-contract.mjs：27/8/快捷键/nameKey/loader）", run: runUiContract },
  typecheck: { desc: "TypeScript 严格类型检查(tsc --noEmit)", run: runTypecheck },
  lint: { desc: "ESLint(flat config，--max-warnings 0；含新壳禁字面颜色/字号规则)", run: runLint },
  format: { desc: "Prettier 格式检查(只读,不改文件)", run: runFormat },
  rustfmt: { desc: "rustfmt 格式检查(cargo fmt --check,只读)", run: runRustfmt },
  "rust-clippy": { desc: "cargo clippy --all-targets（警告即失败）", run: runRustClippy },
  "rust-check": { desc: "cargo fmt --check + cargo clippy --all-targets -- -D warnings", run: runRustCheck },
  "rust-test": { desc: "cargo test + Rust #[test] 地板断言", run: runCargoTestAsserts },
  test: { desc: "vitest 断言 + cargo test 断言 + plugin-unit", run: runTest },
  coverage: { desc: "vitest run --coverage + 覆盖率地板断言（BASELINE.coverageFloors）", run: runCoverage },
  build: { desc: "生产构建(= npm run build)", run: runBuild },
  "size-budget": { desc: "代码量预算（0.6.0 新口径，对照 scripts/size-budget.json）", run: runSizeBudgetGate },
  "bundle-budget": { desc: "包体预算（FREEZE §10.1 新阈值 + kernel 分项）", run: runBundleBudgetGate },
  "perf-budget": { desc: "耗时预算（scripts/perf-budget.json；不纳入 all）", run: runPerfBudget },
  "kernel-smoke": { desc: "内核冒烟（kernel-tests/run.mjs；未装配时显式 skip，CI 必跑）", run: runKernelSmoke },
  "plugin-unit": { desc: "内核插件单测（sidecar/plugins/kernel-*/test/*.test.mjs）", run: runPluginUnit },
  "secrets-scan": { desc: "旧明文秘密模式扫描（scripts/secret-scan.mjs）", run: runSecretsScan },
  "assert-tests": { desc: "单测断言（同 test 的 vitest 部分）", run: runVitestAsserts },
  "assert-coverage": { desc: "覆盖率断言（同 coverage）", run: runCoverage },
  "assert-lint": { desc: "lint 断言（无缓存）", run: runAssertLint },
  "assert-format": { desc: "格式断言", run: runAssertFormat },
  "assert-rustfmt": { desc: "Rust 格式断言", run: runAssertRustfmt },
  "assert-build": { desc: "构建产物断言", run: runAssertBuild },
  "assert-bundle-budget": { desc: "包体预算断言（同 bundle-budget）", run: runAssertBundleBudget },
  all: {
    desc: "全套闸门（FREEZE §10.2 终稿顺序；含 ui-contract v3 与 plugin-unit）",
    run: () => {
      const chain = [
        "contract",
        "ui-contract",
        "typecheck",
        "lint",
        "format",
        "rust-check",
        "test",
        "coverage",
        "build",
        "size-budget",
        "bundle-budget",
        "kernel-smoke",
        "secrets-scan",
      ];
      console.log(`▸ gate all: ${chain.join(" → ")}`);
      const t0 = Date.now();
      for (const g of chain) {
        const code = GATES[g].run();
        if (code !== 0) {
          console.error(`\n✗ 闸门 "${g}" 失败(exit ${code})——all 链在此中断`);
          return code;
        }
      }
      console.log(`\n✓ gate all 通过（${chain.length} 步，${((Date.now() - t0) / 1000).toFixed(1)}s）`);
      return 0;
    },
  },
};

const which = process.argv[2];
if (!which || !GATES[which]) {
  console.log("用法: node scripts/gate.mjs <gate>\n");
  console.log("可用闸门:");
  for (const [name, g] of Object.entries(GATES)) console.log(`  ${name.padEnd(22)} ${g.desc}`);
  console.log(`\n项目根: ${ROOT}`);
  console.log(`cargo:  ${CARGO}`);
  console.log(
    `基线(${BASELINE.measuredAt}): vitest ≥${BASELINE.minTests} passed · skipped ≤${BASELINE.maxSkippedTests} · coverage ${BASELINE.coverageFloors.lines}/${BASELINE.coverageFloors.statements}/${BASELINE.coverageFloors.functions}/${BASELINE.coverageFloors.branches} · rust ≥${BASELINE.rustMinPassed} · plugin-unit ≥${BASELINE.pluginUnitMinPassed} · 告警 ≤${BASELINE.maxLintWarnings}`
  );
  process.exit(which ? 2 : 0);
}

console.log(`▸ gate: ${which} — ${GATES[which].desc}`);
const code = GATES[which].run();
if (code === 0 && !which.startsWith("assert-") && which !== "all") console.log(`\n✓ gate "${which}" 通过`);
process.exit(code);
