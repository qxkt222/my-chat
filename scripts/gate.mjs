#!/usr/bin/env node
/**
 * scripts/gate.mjs — 项目闸门统一入口
 *
 * ══════════════════════════════════════════════════════════════════════
 * 一、为什么存在
 * ══════════════════════════════════════════════════════════════════════
 * 实测:本次审查环境的执行层把 `npm` / `npx` 解析到了损坏的 DSH runtime shim
 *   …/Oh-DSH Desktop/resources/node-runtime/npm
 * 而该 runtime 的 node_modules/ 里只有 pnpm、根本没有 npm 包,所以那几个 shim
 * 是残留物,必然报 "Could not determine Node.js install directory"。
 * (真实 npm 在 C:\Program Files\nodejs\npm.cmd,可用绝对路径调用。)
 * `node` 本身可用,node_modules 下的本地二进制也都完好 —— 故此处直接以 node 调用。
 *
 * ⚠️ 这是审查/升级期间的一致验证面,不替代 package.json。npm 正常的机器上继续用
 *    `npm run build` / `npm test` / `npm run lint`,语义等价。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 二、为什么有 assert-* 这一组(重要)
 * ══════════════════════════════════════════════════════════════════════
 * 最初本脚本只有「跑一条命令、看退出码」式闸门,被判为「判据空转」:
 *   `git ls-remote origin main` 无论有没有 push 过都返回 0 ——
 *   它验的是「远端存在」,不是「事做完了」。判据能被字符串本身满足 = 假绿。
 * assert-* 因此改为「真跑 + 读数 + 断言期望值」:命令把产物/报告落盘,
 * 再逐条核对数字,任一条不符即非 0 退出并打印原因。
 * 这类判据能被证伪 —— 把事情做坏它就会红,才算真闸门。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 三、沙箱约束
 * ══════════════════════════════════════════════════════════════════════
 * 子进程输出一律重定向到临时文件后读文件,不用管道(stdio:'pipe')。
 * 某些执行档(pwsh 沙箱)下程序无法打开命名管道,管道 stdio 会 EPERM;
 * 重定向到文件在两种环境下都稳。
 *
 * 用法:
 *   node scripts/gate.mjs contract | typecheck | lint | format | rustfmt | test | coverage | build | all
 *   node scripts/gate.mjs size-budget    代码量预算：源码行数对照 scripts/size-budget.json（已纳入 all）
 *   node scripts/gate.mjs perf-budget    耗时预算：tsc/eslint/vite build/vitest 热缓存耗时对照
 *                                        scripts/perf-budget.json（不纳入 all：整套跑会重复执行 vitest）
 *   node scripts/gate.mjs rust-check | rust-test | rust-clippy
 *   node scripts/gate.mjs assert-git     版本控制基线是否真的成立
 *   node scripts/gate.mjs assert-tests   0 失败、通过数 ≥ 基线、跳过数 ≤ 上限
 *   node scripts/gate.mjs assert-lint    0 错误且告警数不超基线
 *   node scripts/gate.mjs assert-format  prettier 不合格文件数不超基线
 *   node scripts/gate.mjs assert-rustfmt rustfmt 无 diff
 *   node scripts/gate.mjs assert-coverage 覆盖率四项读数不低于地板
 *   node scripts/gate.mjs assert-build   构建产物真实可用
 *   node scripts/gate.mjs assert-bundle-budget 包体预算（dist/resources/exe/NSIS/MSI）不超上限
 *
 * ⚠️ 2026-09-25 最严健康度审查补录：format 与 rustfmt 这两道闸门是**新接的**。
 *    在此之前「prettier 全绿 · fmt 0 diff」只写在 PROGRESS.md 的标准行里，
 *    gate 里没有任何对应检查 —— 实测当时 prettier 有 42 个文件不合格、
 *    rustfmt 有 diff，而这两项「全绿」被当成事实用了好几轮。
 *    文档承诺 ≠ 闸门：凡是写进标准行的读数，都必须有一道能变红的闸门兜着。
 *    lint 闸门同理补 --max-warnings 0 —— 否则告警不改退出码，又是假绿（与 clippy 同型）。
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

/** 基线读数(2026-10-23 实测)。断言以此为地板/天花板。 */
const BASELINE = {
  trackedFiles: 280, // git ls-files 实测(2026-10-23,分支 audit-fixes-20261023)
  // 2026-12-06 UI 重设计收口实测:vitest numPassedTests = 938。
  // 旧值 180 是 2026-10-23 的读数,之后用例涨到 900+ 却没人抬 ——
  // 删掉几百条用例闸门照样绿灯,与「判据要能证伪」相悖。
  // 地板下留 38 条余量,容许合理的测试合并;成批删除必须先解释并同步改这里。
  minTests: 900,
  // 2026-10-23 实测 numPendingTests(skipped)= 5,全部来自
  // src/lib/real-suite-check.test.tsx —— 依赖本机 FF5 Regex 3.0 Suite.json,
  // 文件不存在时 describe.skipIf 整组跳过。assert-tests 原先只查 failed=0,
  // 这 5 条静默消失仍是绿灯;现加跳过上限,超限直接红并列出被跳过的用例。
  maxSkippedTests: 5,
  // 2026-09-25 最严健康度审查：4 → 0。
  // 原值把「升级前的实测值」当成了容忍上限，于是 eslint 报 3 条告警时 lint 闸门照样绿灯 ——
  // 标准写着「0 警告」，闸门却放行 4 条。现清零，并给 lint 闸门加 --max-warnings 0。
  maxLintWarnings: 0,
  lintErrors: 0,
  // 2026-09-25 新增：这两条标准此前只写在文档里，闸门里根本没有对应检查 ——
  // 实测当时 prettier 有 42 个文件不合格、rustfmt 有 diff，全都没人发现。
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

/** 解析 cargo:优先 $CARGO,其次 rustup 默认安装位置,最后退回 PATH 里的 cargo */
function resolveCargo() {
  const bin = process.platform === "win32" ? "cargo.exe" : "cargo";
  const candidates = [process.env.CARGO, path.join(homedir(), ".cargo", "bin", bin)].filter(
    Boolean
  );
  for (const c of candidates) if (existsSync(c)) return c;
  // 前两者都不存在时才退回 PATH:交给 step() 执行,起不来会以 127 报错,不静默跳过
  return "cargo";
}
const CARGO = resolveCargo();

/** 直接跑,stdio 全继承(给人看的闸门) */
function step(cmd, args, cwd = ".") {
  console.log(`\n▸ ${[cmd, ...args].join(" ")}`);
  const r = spawnSync(cmd, args, {
    cwd: path.resolve(ROOT, cwd),
    stdio: "inherit",
    env: process.env,
  });
  if (r.error) {
    console.error(`✗ 无法启动:${r.error.message}`);
    return 127;
  }
  return r.status ?? 1;
}

/** 跑并把 stdout+stderr 重定向到临时文件后读回(不用管道,规避 EPERM) */
function capture(cmd, args, cwd = ".") {
  const out = path.join(TMP, `cap-${Math.random().toString(36).slice(2)}.txt`);
  const fd = openSync(out, "w");
  try {
    const r = spawnSync(cmd, args, {
      cwd: path.resolve(ROOT, cwd),
      stdio: ["ignore", fd, fd],
      env: process.env,
    });
    return { status: r.status ?? 1, text: existsSync(out) ? readFileSync(out, "utf8") : "" };
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

// ── 断言小工具 ──────────────────────────────────────────────
const failures = [];
function check(ok, label, detail) {
  if (ok) console.log(`  ✓ ${label}`);
  else {
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
    failures.push(label);
  }
}
function finish(title) {
  if (failures.length) {
    console.error(`\n✗ ${title}: ${failures.length} 条断言未过`);
    failures.forEach((f) => console.error(`   · ${f}`));
    return 1;
  }
  console.log(`\n✓ ${title}: 全部断言通过`);
  return 0;
}

// ── 闸门 ────────────────────────────────────────────────────
const GATES = {
  contract: {
    desc: "前后端契约与文案完整性审计(scripts/audit.mjs)",
    // 与其他闸门的分工：这里查编译器抓不到的断裂（invoke 命令名、i18n key、
    // 设置键、模块测试）。默认只对 error 失败，warn 仅提示。
    run: () => step(NODE, [path.join("scripts", "audit.mjs")]),
  },
  typecheck: {
    desc: "TypeScript 严格类型检查(tsc --noEmit)",
    run: () => step(NODE, [BIN.tsc, "--noEmit"]),
  },
  lint: {
    desc: "ESLint(flat config,与 package.json 同 glob，警告即失败；带磁盘缓存)",
    // ⚠️ 必须带 --max-warnings 0：eslint 默认「有告警仍 exit 0」，
    //    与 clippy 不带 -D warnings 是同一类假绿。实测证据（2026-09-25）：
    //    同一份代码不带该参数 exit 0，带上 exit 1。
    // 缓存写在 node_modules/.cache/eslint（已被 node_modules/ 忽略），
    // 只加速重复运行；assert-lint 仍不带缓存跑，确保读数不依赖缓存状态。
    run: () =>
      step(NODE, [
        BIN.eslint,
        LINT_GLOB,
        "--max-warnings",
        "0",
        "--cache",
        "--cache-location",
        path.join("node_modules", ".cache", "eslint"),
      ]),
  },
  format: {
    desc: "Prettier 格式检查(只读,不改文件)",
    run: () => step(NODE, [BIN.prettier, "--check", SRC_GLOB]),
  },
  rustfmt: {
    desc: "rustfmt 格式检查(cargo fmt --check,只读)",
    run: () => step(CARGO, ["fmt", "--check"], "src-tauri"),
  },
  test: {
    desc: "vitest run(单元 + 组件冒烟)",
    run: () => step(NODE, [BIN.vitest, "run"]),
  },
  coverage: {
    desc: "vitest run --coverage(覆盖率地板阈值见 vite.config.ts)",
    // 阈值写在 vite.config.ts 的 test.coverage.thresholds ——
    // 覆盖率不足时 vitest 自己 exit 1，闸门无需另算百分比。
    run: () => step(NODE, [BIN.vitest, "run", "--coverage"]),
  },
  build: {
    desc: "生产构建(= npm run build)",
    run: () => {
      const a = step(NODE, [BIN.tsc, "--noEmit"]);
      if (a !== 0) {
        console.error("✗ typecheck 未过,不继续 vite build");
        return a;
      }
      return step(NODE, [BIN.vite, "build"]);
    },
  },
  "size-budget": {
    desc: "代码量预算：源码行数统计对照 scripts/size-budget.json（防反弹）",
    // 与 assert-bundle-budget 同型：直接 import 预算脚本取回结果行并打印，
    // 由闸门退出码统一反映是否超预算（超限时 runSizeBudget 已给出超哪项/超多少/Top10 文件）。
    run: () => {
      const { ok, lines } = runSizeBudget(ROOT);
      for (const line of lines) console.log(line);
      return ok ? 0 : 1;
    },
  },
  "perf-budget": {
    desc: "耗时预算：tsc/eslint/vite build/vitest 热缓存耗时对照 scripts/perf-budget.json",
    // ⚠️ 不纳入 all：整套 all 本身已跑 test/coverage/build，再跑一次 vitest 太慢。
    //    需要时单独执行 `node scripts/gate.mjs perf-budget`；支持 `-- --warn-only` 仅告警。
    run: () => step(NODE, [path.join("scripts", "perf-budget.mjs"), ...process.argv.slice(3)]),
  },
  all: {
    // 口径与 CLAUDE.md 的八项门禁一致(顺序也照抄);coverage / build 是额外项,放八项之后;
    // size-budget 放最后(纯读文件,毫秒级,防止整套跑完才发现代码量反弹)。
    // ⚠️ 不再单列 test:coverage 本身就是跑全量 vitest 并额外校验覆盖率地板阈值,
    //    在 all 里再跑一遍 test 只是把同一份全量测试重复执行(约 20s 白烧)。
    //    这不会造成假绿:coverage 任一用例失败或覆盖率低于地板都会 exit 1,
    //    all 的循环遇非 0 立即中断并返回该退出码;独立 `test` 闸门与 assert-tests 保持不变。
    desc: "全套闸门:contract → typecheck → lint → format → rustfmt → rust-test → rust-clippy → coverage(全量测试+覆盖率阈值,已含 test) → build → assert-bundle-budget → size-budget",
    run: () => {
      const gates = [
        "contract",
        "typecheck",
        "lint",
        "format",
        "rustfmt",
        "rust-test",
        "rust-clippy",
        "coverage",
        "build",
        "assert-bundle-budget",
        "size-budget",
      ];
      for (const g of gates) {
        const code = GATES[g].run();
        if (code !== 0) {
          console.error(`\n✗ 闸门 "${g}" 失败(exit ${code})`);
          return code;
        }
      }
      return 0;
    },
  },

  "rust-check": {
    desc: "cargo check --all-targets",
    run: () => step(CARGO, ["check", "--all-targets"], "src-tauri"),
  },
  "rust-test": { desc: "cargo test", run: () => step(CARGO, ["test"], "src-tauri") },
  "rust-clippy": {
    // ⚠️ 必须带 `-- -D warnings`：cargo clippy 的警告默认**不改退出码**，
    //    只传 --all-targets 时即使有告警也会 exit 0 —— 那是假绿。
    //    实测证据（2026-09-19）：同一份代码无参 exit 0，加 -- -D warnings exit 101。
    //    假绿与假红同样有害，闸门必须读数准。
    desc: "cargo clippy --all-targets（pedantic，警告即失败）",
    run: () => step(CARGO, ["clippy", "--all-targets", "--", "-D", "warnings"], "src-tauri"),
  },

  // ── 行为型断言闸门:真跑 + 读数 + 核对期望值 ──────────────
  "assert-git": {
    desc: "版本控制基线断言(local HEAD == remote main,索引干净且不含巨物)",
    run: () => {
      console.log("\n读真实 git 状态:");
      const head = capture("git", ["rev-parse", "HEAD"]);
      const remote = capture("git", ["ls-remote", "origin", "main"]);
      const files = capture("git", ["ls-files"]);
      const status = capture("git", ["status", "--porcelain"]);

      const localSha = head.text.trim();
      const remoteSha = (remote.text.trim().split(/\s+/)[0] ?? "").trim();
      const tracked = files.text.split("\n").filter(Boolean);
      const targetN = tracked.filter((f) => f.startsWith("src-tauri/target")).length;
      const nmN = tracked.filter((f) => f.includes("node_modules")).length;
      const dirty = status.text.split("\n").filter(Boolean).length;

      console.log(`  local HEAD  = ${localSha || "(空)"}`);
      console.log(`  remote main = ${remoteSha || "(空)"}`);
      console.log(`  tracked     = ${tracked.length}`);
      console.log(`  dirty paths = ${dirty}`);

      check(remote.status === 0, "远端 main 可读取", `exit ${remote.status}`);
      check(
        localSha.length === 40 && localSha === remoteSha,
        "本地 HEAD 与远端 main 完全一致(即已真正推送)",
        `local=${localSha.slice(0, 8)} remote=${remoteSha.slice(0, 8)}`
      );
      check(
        tracked.length >= BASELINE.trackedFiles,
        `索引文件数 ≥ 基线 ${BASELINE.trackedFiles}`,
        `实测 ${tracked.length}`
      );
      check(targetN === 0, "src-tauri/target 零文件入索引", `实测 ${targetN}`);
      check(nmN === 0, "node_modules 零文件入索引", `实测 ${nmN}`);
      check(dirty === 0, "工作区干净(无未跟踪/未提交改动)", `实测 ${dirty} 条`);
      return finish("assert-git");
    },
  },

  "assert-tests": {
    desc: "单测断言:0 失败、通过数 ≥ 基线、跳过数 ≤ 上限",
    run: () => {
      const report = path.join(TMP, "vitest-report.json");
      console.log("\n跑 vitest 并产出 JSON 报告…");
      const r = spawnSync(NODE, [BIN.vitest, "run", "--reporter=json", `--outputFile=${report}`], {
        cwd: ROOT,
        stdio: "inherit",
        env: process.env,
      });
      if (!existsSync(report)) {
        console.error(`✗ 未能产出测试报告(${r.error?.message ?? "报告文件不存在"})`);
        return 1;
      }
      const j = JSON.parse(readFileSync(report, "utf8"));
      // vitest 的 JSON 是 Jest 形状:跳过数记在 numPendingTests,
      // 并没有 numSkippedTests 这个键。两个都读,兼容 reporter 变化。
      const skipped = j.numSkippedTests ?? j.numPendingTests ?? 0;
      console.log(
        `  total=${j.numTotalTests} passed=${j.numPassedTests} failed=${j.numFailedTests} skipped=${skipped} files=${j.testResults?.length ?? "?"}`
      );
      check(j.numFailedTests === 0, "失败用例数 == 0", `实测 ${j.numFailedTests}`);
      check(
        j.numPassedTests >= BASELINE.minTests,
        `通过用例数 ≥ 基线 ${BASELINE.minTests}`,
        `实测 ${j.numPassedTests}`
      );
      check(
        skipped <= BASELINE.maxSkippedTests,
        `跳过用例数 ≤ 上限 ${BASELINE.maxSkippedTests}`,
        `实测 ${skipped}`
      );
      // 超限时把被跳过的用例逐条列出来 —— 只报一个数字无法定位是哪组静静消失了。
      if (skipped > BASELINE.maxSkippedTests) {
        console.error(`✗ 跳过用例超上限 ${BASELINE.maxSkippedTests}(实测 ${skipped} 条):`);
        for (const f of j.testResults ?? []) {
          for (const a of f.assertionResults ?? []) {
            if (a.status === "skipped" || a.status === "pending" || a.status === "todo") {
              const file = path.basename(f.name ?? "?");
              console.error(`   · ${file} :: ${a.fullName ?? a.title ?? "(未命名)"}`);
            }
          }
        }
      }
      check(j.success === true, "vitest success == true", `实测 ${j.success}`);
      return finish("assert-tests");
    },
  },

  "assert-lint": {
    desc: "lint 断言:0 错误且告警数不超基线",
    run: () => {
      const r = capture(NODE, [BIN.eslint, "src/**/*.{ts,tsx}"]);
      // ⚠️ 只认汇总行,不能随便抓「数字 + warning」:
      //    ESLint 每条形如 "  297:5  warning  ...",用 /(\d+)\s+warnings?/ 会
      //    先匹配到行:列里的列号(297:5 → "5  warning"),把 4 条告警误读成 5 条。
      //    此坑已实测踩过:闸门报了假红,而真实读数自始至终是 4。
      //    假红与假绿同样有害 —— 闸门必须读数准。
      let errors = NaN;
      let warnings = NaN;
      const sum = r.text.match(
        /(\d+)\s+problems?\s*\(\s*(\d+)\s+errors?\s*,\s*(\d+)\s+warnings?\s*\)/i
      );
      if (sum) {
        errors = Number(sum[2]);
        warnings = Number(sum[3]);
      } else {
        // 回退:按「行:列  级别」的行首形态逐行计数
        const lines = r.text.split("\n");
        errors = lines.filter((l) => /^\s*\d+:\d+\s+error\b/.test(l)).length;
        warnings = lines.filter((l) => /^\s*\d+:\d+\s+warning\b/.test(l)).length;
      }
      console.log(`  errors=${errors} warnings=${warnings}`);
      check(errors === BASELINE.lintErrors, `错误数 == ${BASELINE.lintErrors}`, `实测 ${errors}`);
      check(
        Number.isFinite(warnings) && warnings <= BASELINE.maxLintWarnings,
        `告警数 ≤ 基线 ${BASELINE.maxLintWarnings}`,
        `实测 ${warnings}`
      );
      return finish("assert-lint");
    },
  },

  "assert-format": {
    desc: "格式断言:prettier 不合格文件数 ≤ 基线",
    run: () => {
      const r = capture(NODE, [BIN.prettier, "--check", SRC_GLOB]);
      // 口径：prettier --check 每个不合格文件打一行 "[warn] <路径>"。
      // 不解析汇总行——没有汇总行，只有逐文件 warn + 结尾一句提示。
      const bad = r.text.split("\n").filter((l) => l.startsWith("[warn]")).length;
      console.log(`  prettier 不合格文件 = ${bad}`);
      check(r.status === 0, "prettier --check 退出码 == 0", `实测 ${r.status}`);
      check(
        bad <= BASELINE.maxPrettierUnformatted,
        `不合格文件数 ≤ ${BASELINE.maxPrettierUnformatted}`,
        `实测 ${bad}`
      );
      return finish("assert-format");
    },
  },

  "assert-rustfmt": {
    desc: "Rust 格式断言:rustfmt 无 diff",
    run: () => {
      const r = capture(CARGO, ["fmt", "--check"], "src-tauri");
      // 口径：--check 只列「Diff in <文件>:<行>」首部，每个文件一段。
      // 按文件去重计数，避免同一文件的多个 diff 段被当成多个文件。
      const files = new Set(
        [...r.text.matchAll(/^Diff in (.+?):\d+/gm)].map((m) => m[1].replace(/^\\\\\?\\/, ""))
      );
      console.log(`  rustfmt 有 diff 的文件 = ${files.size}`);
      check(r.status === 0, "cargo fmt --check 退出码 == 0", `实测 ${r.status}`);
      check(
        files.size <= BASELINE.maxRustfmtDiffFiles,
        `有 diff 的文件数 ≤ ${BASELINE.maxRustfmtDiffFiles}`,
        `实测 ${files.size}`
      );
      return finish("assert-rustfmt");
    },
  },

  "assert-coverage": {
    desc: "覆盖率断言:真跑 --coverage，解析控制台 All files 行并与地板比较",
    run: () => {
      // ⚠️ 必须读**控制台**那行，不能读 coverage-summary.json。
      //    2026-09-25 实测：同一次跑，JSON 的 total 报 60.46%（它只含有覆盖的 25 个文件），
      //    控制台 "All files" 报 22.6%（含全部源文件为分母）——两个数不是同一个量；
      //    而且当时读到的 JSON 还是前一晚 23:49 的旧文件（当天根本没更新）。
      //    地板与 vite.config.ts 的 thresholds 都按控制台口径，才能与闸门退出码同源。
      //    2026-10-23 起 vitest 的 json-summary 也显式写到仓库根 coverage/(见 vite.config.ts
      //    的 reportsDirectory),读数与这里同源;但断言仍只认控制台,不读 JSON。
      const r = capture(NODE, [BIN.vitest, "run", "--coverage"]);
      if (r.status !== 0) {
        console.error(`✗ 覆盖率闸门本身失败(exit ${r.status}),无法断言读数`);
        return r.status;
      }
      const line = r.text.split("\n").find((l) => l.trim().startsWith("All files"));
      if (!line) {
        check(false, "控制台存在 'All files' 汇总行");
        return finish("assert-coverage");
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
        `  All files: stmts=${got.statements} branch=${got.branches} funcs=${got.functions} lines=${got.lines}`
      );
      // 2026-10-23 实测 24.89/19.46/15.75/25.84(stmts/branch/funcs/lines)。
      // 地板取实测下方约 2 个点:拦断崖式倒退,不追求好看。
      const floors = { lines: 23, statements: 22, functions: 13, branches: 17 };
      for (const [k, floor] of Object.entries(floors)) {
        const v = got[k];
        console.log(`  ${k} = ${v}% (地板 ${floor}%)`);
        check(Number.isFinite(v) && v >= floor, `${k} ≥ ${floor}%`, `实测 ${v}%`);
      }
      return finish("assert-coverage");
    },
  },

  "assert-build": {
    desc: "构建产物断言:dist 真实可用",

    run: () => {
      const code = GATES.build.run();
      if (code !== 0) {
        console.error(`✗ 构建本身失败(exit ${code}),无法断言产物`);
        return code;
      }
      const dist = path.join(ROOT, "dist");
      const indexPath = path.join(dist, "index.html");
      check(existsSync(indexPath), "dist/index.html 存在");
      if (existsSync(indexPath)) {
        const html = readFileSync(indexPath, "utf8");
        check(/<script/i.test(html) || /<link/i.test(html), "index.html 含 script/link 引用");
        const refs = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+)"/g)].map((m) => m[1]);
        check(refs.length > 0, "index.html 至少引用一个 assets 资源", `实测 ${refs.length}`);
        const missing = refs.filter((rel) => !existsSync(path.join(dist, rel)));
        check(missing.length === 0, "所有被引用的 assets 均真实存在", `缺失:${missing.join(",")}`);
      }
      const assetsDir = path.join(dist, "assets");
      if (existsSync(assetsDir)) {
        const js = readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
        const total = js.reduce((s, f) => s + statSync(path.join(assetsDir, f)).size, 0);
        console.log(`  assets: ${js.length} 个 js,合计 ${(total / 1024).toFixed(1)} kB`);
        check(js.length > 0, "产出至少一个 js chunk");
        check(
          total > 100 * 1024,
          "js 总量 > 100 kB(排除空构建)",
          `实测 ${(total / 1024).toFixed(1)} kB`
        );
      } else {
        check(false, "dist/assets 目录存在");
      }
      return finish("assert-build");
    },
  },

  "assert-bundle-budget": {
    desc: "包体预算断言:dist/resources/release exe/NSIS/MSI 不超上限（缺失项 skip）",
    run: () => {
      const { ok, lines } = runBundleBudget(ROOT);
      for (const line of lines) console.log(line);
      check(ok, "包体预算：全部实测项不超上限（缺产物项 skip）");
      return finish("assert-bundle-budget");
    },
  },
};

const which = process.argv[2];
if (!which || !GATES[which]) {
  console.log("用法: node scripts/gate.mjs <gate>\n");
  console.log("可用闸门:");
  for (const [name, g] of Object.entries(GATES)) console.log(`  ${name.padEnd(14)} ${g.desc}`);
  console.log(`\n项目根: ${ROOT}`);
  console.log(`cargo:  ${CARGO}`);
  console.log(
    `基线:   文件 ${BASELINE.trackedFiles} · 用例 ${BASELINE.minTests} · 跳过 ≤${BASELINE.maxSkippedTests} · 告警 ≤${BASELINE.maxLintWarnings}`
  );
  process.exit(which ? 2 : 0);
}

console.log(`▸ gate: ${which} — ${GATES[which].desc}`);
const code = GATES[which].run();
if (code === 0 && !which.startsWith("assert-")) console.log(`\n✓ gate "${which}" 通过`);
process.exit(code);
