#!/usr/bin/env node
/**
 * scripts/audit.mjs — my-chat 功能完整性审计
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么需要这个脚本
 * ══════════════════════════════════════════════════════════════════════
 * gate.mjs 全是「编译器/测试能不能过」。但本应用有四处断裂是编译器
 * 抓不到的，改功能时最容易在这里悄悄坏掉：
 *
 *   1. 前端 invoke("xxx") 是字符串，Rust generate_handler! 改名后
 *      前端编译照样过、测试不覆盖就没人发现，运行时才炸。
 *   2. t("a.b") 缺 key 不报错，UI 直接把 "a.b" 显示给用户。
 *   3. dbGetSetting/dbSaveSetting 的键写错一个字，配置就永远读默认值。
 *   4. 新增模块忘了配测试，行为回归无人兜底。
 *
 * 本脚本对这四处做静态对账，外加可选的运行时产物检查与门禁汇总。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 它能证明什么、不能证明什么
 * ══════════════════════════════════════════════════════════════════════
 * 能证明：接线没断（命令名、文案 key、设置键、测试文件都在）。
 * 不能证明：功能真的能用。参数键名对不上、逻辑写错、服务起不来，
 * 静态分析看不见 —— 那要靠 gate.mjs 的测试和真机冒烟。
 * 所以本脚本的定位是「回归防线的前置探针」，不是测试的替代品。
 *
 * 用法:
 *   node scripts/audit.mjs               静态对账（默认，<2s）
 *   node scripts/audit.mjs --smoke       加查运行时产物是否就位
 *   node scripts/audit.mjs --runtime     加查内置二进制能否真的启动（缺 DLL 会红）
 *   node scripts/audit.mjs --gates       加跑 gate.mjs 八项门禁（慢）
 *   node scripts/audit.mjs --strict      警告也当失败
 *   node scripts/audit.mjs --json        机读输出
 *
 * 退出码: 0 通过；1 有 error（或 --strict 下有 warn）；2 脚本自身异常。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

/** 项目根：由脚本自身位置推导，与调用时 cwd 无关 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 跳过的大目录，避免把 node_modules 扫进来 */
const SKIP_DIRS = new Set(["node_modules", "target", "dist", "coverage", ".git"]);

const ARGS = new Set(process.argv.slice(2));
const OPT = {
  smoke: ARGS.has("--smoke"),
  runtime: ARGS.has("--runtime"),
  gates: ARGS.has("--gates"),
  strict: ARGS.has("--strict"),
  json: ARGS.has("--json"),
};

// ── 基础工具 ──────────────────────────────────────────────

/** 递归收集文件；pred 收到绝对路径 */
function walk(dir, pred, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, pred, out);
    else if (pred(p)) out.push(p);
  }
  return out;
}

/** 读文件内容，按绝对路径缓存（同一文件多处扫描只读一次） */
const readCache = new Map();
function read(abs) {
  if (!readCache.has(abs)) readCache.set(abs, readFileSync(abs, "utf8"));
  return readCache.get(abs);
}

/** 相对项目根的展示路径 */
function rel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join("/");
}

const isTestFile = (p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
const isSourceTs = (p) => /\.(ts|tsx)$/.test(p) && !isTestFile(p);

// ── 结果收集 ──────────────────────────────────────────────

/** @type {{title: string, lines: {level: "ok"|"info"|"warn"|"error", text: string, detail?: string[]}[]}[]} */
const SECTIONS = [];
let current = null;

function section(title) {
  current = { title, lines: [] };
  SECTIONS.push(current);
  return current;
}

function push(level, text, detail) {
  current.lines.push({ level, text, detail });
}

/** 小工具：把一组项显示成「首个 + 等 N 个」 */
function brief(list, n = 8) {
  if (list.length <= n) return list.slice();
  return [...list.slice(0, n), `…共 ${list.length} 项`];
}

// ══════════════════════════════════════════════════════════
// 1. 前后端命令契约
// ══════════════════════════════════════════════════════════

/** 从 main.rs 的 generate_handler![...] 抽出注册的命令名 */
function rustCommands() {
  const abs = path.join(ROOT, "src-tauri", "src", "main.rs");
  const src = read(abs);
  const m = src.match(/generate_handler!\s*\[([\s\S]*?)\n\s*\]\)/);
  if (!m) throw new Error("main.rs 里找不到 generate_handler![ ... ]) 块，注册方式可能改了");
  // 去掉行注释后按逗号分割；命令列表里不会有字符串字面量，安全
  const body = m[1].replace(/\/\/[^\n]*/g, "");
  const names = body
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.split("::").pop().trim())
    .filter((s) => /^[a-z_][a-z0-9_]*$/.test(s));
  return new Set(names);
}

// ── 命令签名参数（Rust 侧）─────────────────────────────────

/**
 * Tauri 自动注入、前端不需要传的参数类型。
 * 用子串匹配而不是前缀：实际写法有 `AppHandle`、`tauri::AppHandle`、`State<'_, T>` 三种。
 */
const INJECTED_TYPE_RE = [/AppHandle/, /State\s*</, /\bWindow\b/, /WebviewWindow/, /\bApp\s*</];

/** snake_case → camelCase（Tauri 2 默认的前端参数命名） */
function toCamel(s) {
  return s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/**
 * 按顶层逗号切分参数列表，括号/尖括号/引号内的逗号不切。
 *
 * `quoteChars` 必须按语言给：Rust 的生命周期 `'_` / `'a` 用单引号，
 * 把它当字符串引号会让后面的参数全被吞进同一段（踩过：llama_start 的
 * `state: State<'_, LlamaState>` 吃掉了 `cfg: LlamaConfig`）。
 */
function splitTopLevel(text, sep = ",", quoteChars = "\"'`") {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = null;
      cur += c;
      continue;
    }
    if (quoteChars.includes(c)) {
      quote = c;
      cur += c;
      continue;
    }
    if ("{([<".includes(c)) depth++;
    if ("})]>".includes(c)) depth--;
    if (c === sep && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** 扫 src-tauri 下所有 #[tauri::command]，返回 Map<命令名, 前端应传的参数名[]> */
function rustCommandSignatures() {
  const files = walk(path.join(ROOT, "src-tauri", "src"), (p) => p.endsWith(".rs"));
  const sigs = new Map();
  // #[tauri::command] 与 fn 之间可能有其他属性（如 #[allow(...)]）
  const RE = /#\[tauri::command\][\s\S]{0,200}?\bfn\s+([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\)\s*->/g;
  for (const f of files) {
    for (const m of read(f).matchAll(RE)) {
      const name = m[1];
      const params = splitTopLevel(m[2], ",", '"')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const mm = p.match(/^([a-z_][a-z0-9_]*)\s*:\s*([\s\S]*)$/);
          if (!mm) return null;
          const [, pname, ptype] = mm;
          if (INJECTED_TYPE_RE.some((re) => re.test(ptype))) return null;
          return toCamel(pname);
        })
        .filter(Boolean);
      sigs.set(name, params);
    }
  }
  return sigs;
}

/** 提取一个对象字面量文本里的顶层 key（不含最外层花括号） */
function topLevelKeys(objText) {
  const entries = splitTopLevel(objText);
  const keys = [];
  let spread = false;
  for (const raw of entries) {
    const e = raw.trim();
    if (!e) continue;
    if (e.startsWith("...")) {
      spread = true;
      continue;
    }
    const m = e.match(/^([A-Za-z_$][\w$]*)\s*(?::|$)/);
    if (m) keys.push(m[1]);
  }
  return { keys, spread };
}

/** 从前端源码解析 invoke 调用的 payload key。返回 Map<命令名, {file, keys, spread}[]> */
function frontendInvokePayloads() {
  const files = walk(path.join(ROOT, "src"), isSourceTs);
  const result = new Map();
  for (const f of files) {
    const text = read(f);
    const RE = /invoke\s*(?:<[^(]*>)?\s*\(\s*["'`]([A-Za-z0-9_]+)["'`]/g;
    for (const m of text.matchAll(RE)) {
      const cmd = m[1];
      const afterName = m.index + m[0].length;
      // 找到紧跟的 ")" 或 ","
      let i = afterName;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] !== ",") {
        // 无 payload
        add(cmd, { file: rel(f), keys: [], spread: false });
        continue;
      }
      i++;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] !== "{") {
        // 非对象字面量（变量/数组），无法静态解析
        add(cmd, { file: rel(f), keys: [], spread: true, opaque: true });
        continue;
      }
      // 括号配对找到字面量结尾
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        const c = text[j];
        if (c === "{") depth++;
        else if (c === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
      const { keys, spread } = topLevelKeys(text.slice(i + 1, j));
      add(cmd, { file: rel(f), keys, spread });
    }
  }
  return result;

  function add(cmd, entry) {
    if (!result.has(cmd)) result.set(cmd, []);
    result.get(cmd).push(entry);
  }
}

function checkCommandParams() {
  section("命令参数键名对账");
  const sigs = rustCommandSignatures();
  const payloads = frontendInvokePayloads();

  const extra = [];
  const missing = [];
  const opaque = [];

  for (const [cmd, calls] of payloads) {
    const params = sigs.get(cmd);
    if (!params) continue; // 未注册的命令已在上一节报过
    const paramSet = new Set(params);
    for (const call of calls) {
      if (call.opaque) {
        opaque.push(`${cmd} (${call.file})`);
        continue;
      }
      for (const k of call.keys) {
        if (!paramSet.has(k)) extra.push(`${cmd}.${k}  ← ${call.file}`);
      }
      if (!call.spread) {
        const passed = new Set(call.keys);
        for (const p of params) {
          if (!passed.has(p)) missing.push(`${cmd}.${p}  ← ${call.file}`);
        }
      }
    }
  }

  if (extra.length === 0 && missing.length === 0) {
    push("ok", `${payloads.size} 个调用点的参数键名与 Rust 签名一致`);
  } else {
    if (extra.length) {
      push("error", `${extra.length} 个前端参数在 Rust 签名里不存在 —— 运行时会报 invalid args`, extra);
    }
    if (missing.length) {
      push("warn", `${missing.length} 个 Rust 参数前端没传（若是必填会运行时报错）`, missing);
    }
  }
  if (opaque.length) {
    push("info", `${opaque.length} 个调用点 payload 不是对象字面量，跳过检查`, opaque);
  }
}

/** 扫前端所有 invoke 目标；返回 Map<命令名, 文件集合> */
function frontendInvokes() {
  const files = walk(path.join(ROOT, "src"), isSourceTs);
  // invoke("x") / invoke<Foo[]>("x") / invoke<Record<string, number>>("x")
  const RE = /invoke\s*(?:<[^(]*>)?\s*\(\s*["'`]([A-Za-z0-9_]+)["'`]/g;
  const DYNAMIC = /invoke\s*(?:<[^(]*>)?\s*\(\s*[`$]/g;
  const map = new Map();
  const dynamic = [];
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(RE)) {
      const cmd = m[1];
      if (!map.has(cmd)) map.set(cmd, new Set());
      map.get(cmd).add(rel(f));
    }
    if (DYNAMIC.test(text)) dynamic.push(rel(f));
  }
  return { map, dynamic };
}

function checkCommandContract() {
  section("前后端命令契约");
  const rust = rustCommands();
  const { map: fe, dynamic } = frontendInvokes();

  const missing = [...fe.keys()].filter((c) => !rust.has(c)).sort();
  const unused = [...rust].filter((c) => !fe.has(c)).sort();

  if (missing.length === 0) {
    push("ok", `前端 invoke 目标 ${fe.size} 个，全部在 Rust 注册（注册总数 ${rust.size}）`);
  } else {
    push("error", `${missing.length} 个命令前端调用但 Rust 未注册 —— 运行时必定失败`, [
      ...brief(missing).map((c) => `${c}  ← ${[...fe.get(c)].join(", ")}`),
    ]);
  }

  if (unused.length) {
    push(
      "warn",
      `${unused.length} 个 Rust 命令前端从未调用（可能是历史遗留，也可能是改名后的孤儿）`,
      brief(unused)
    );
  }

  if (dynamic.length) {
    push("info", `${dynamic.length} 个文件含无法静态解析的动态 invoke`, dynamic);
  }
}

// ══════════════════════════════════════════════════════════
// 1b. 团队事件名（前端 listen ↔ 后端常量）
// ══════════════════════════════════════════════════════════
//
// 事件名是字符串：前端 listen("team-stream") 与后端 TEAM_STREAM_EVENT 改名
// 任一侧漏改都能编译通过，运行时监听不到、静默失效。这里按常量值对账。

/** 读后端 TEAM_STREAM_EVENT 的字符串值 */
function teamStreamEventConstant() {
  for (const f of walk(path.join(ROOT, "src-tauri", "src"), (p) => p.endsWith(".rs"))) {
    const m = read(f).match(/\bconst\s+TEAM_STREAM_EVENT\s*:\s*&str\s*=\s*"([^"]+)"/);
    if (m) return { value: m[1], file: rel(f) };
  }
  return null;
}

/** 前端 listen<T>("literal", ...) 调用点（字面量事件名才纳入） */
function frontendListens() {
  const out = [];
  const RE = /listen\s*(?:<([^(]*?)>)?\s*\(\s*["'`]([^"'`]+)["'`]/g;
  for (const f of walk(path.join(ROOT, "src"), isSourceTs)) {
    for (const m of read(f).matchAll(RE)) {
      out.push({ type: (m[1] ?? "").trim(), event: m[2], file: rel(f) });
    }
  }
  return out;
}

function checkTeamStreamEvent() {
  section("团队事件名对账（listen ↔ TEAM_STREAM_EVENT）");
  const constant = teamStreamEventConstant();
  if (!constant) {
    push("warn", "Rust 侧找不到 TEAM_STREAM_EVENT 常量，无法对账");
    return;
  }
  // 只判定「团队流」调用点：泛型写了 TeamStreamEvent，或字面量就是团队事件名
  // （后者保证后端改名、前端没跟上的情况也能被抓到）。
  const teamListens = frontendListens().filter(
    (l) =>
      l.type.includes("TeamStreamEvent") ||
      l.event === "team-stream" ||
      l.event === constant.value
  );
  const wrong = teamListens.filter((l) => l.event !== constant.value);
  if (teamListens.length === 0) {
    push("warn", "前端没有团队流 listen 调用点（若事件已下线，请同步删掉后端常量）");
  } else if (wrong.length === 0) {
    push(
      "ok",
      `前端 ${teamListens.length} 个团队流 listen 与后端常量一致（"${constant.value}"）`
    );
  } else {
    push(
      "error",
      `${wrong.length} 个团队流 listen 的事件名与后端 TEAM_STREAM_EVENT 不一致`,
      wrong.map((l) => `"${l.event}" ← ${l.file}（后端为 "${constant.value}"）`)
    );
  }
}

// ══════════════════════════════════════════════════════════
// 1c. 团队 DTO 字段名（Rust struct ↔ 前端 interface）
// ══════════════════════════════════════════════════════════
//
// 浅层检查：只比「同名 struct / interface」的**顶层字段名**，用来兜住
// team_id ↔ teamId 这类两边各自编译、运行时才断的漂移。
//
// 已知盲区（不硬塞的部分）：serde 的 rename/skip/flatten、内联匿名结构、
// 以及 TeamStreamEvent 这种标签联合（type + kind 判别）都不在比对范围内；
// 字段类型也不比，只比名字。

/** 收集团队相关 Rust 结构体的顶层字段名：Map<结构体名, {fields:Set, file}> */
function rustStructFields() {
  const files = [
    ...walk(path.join(ROOT, "src-tauri", "src", "commands", "team"), (p) => p.endsWith(".rs")),
    path.join(ROOT, "src-tauri", "src", "db", "teams.rs"),
  ].filter(existsSync);
  const map = new Map();
  for (const f of files) {
    const RE = /pub\s+struct\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)\n\}/g;
    for (const m of read(f).matchAll(RE)) {
      const fields = new Set();
      for (const fm of m[2].matchAll(/^\s*pub\s+([a-z_][a-z0-9_]*)\s*:/gm)) fields.add(fm[1]);
      if (fields.size) map.set(m[1], { fields, file: rel(f) });
    }
  }
  return map;
}

/** 只取对象体顶层的字段名（跳过嵌套对象/数组内部） */
function topLevelFieldNames(body) {
  const names = new Set();
  let depth = 0;
  for (const line of body.split("\n")) {
    if (depth === 0) {
      const m = line.trim().match(/^([A-Za-z_$][\w$]*)\??\s*:/);
      if (m) names.add(m[1]);
    }
    for (const c of line) {
      if ("{([".includes(c)) depth++;
      else if ("})]".includes(c)) depth--;
    }
  }
  return names;
}

/** 收集前端 interface 的顶层字段名：Map<接口名, {fields:Set, file}> */
function tsInterfaceFields() {
  const map = new Map();
  const RE = /export\s+interface\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)\n\}/g;
  for (const f of walk(path.join(ROOT, "src"), isSourceTs)) {
    for (const m of read(f).matchAll(RE)) {
      map.set(m[1], { fields: topLevelFieldNames(m[2]), file: rel(f) });
    }
  }
  return map;
}

function checkTeamDtos() {
  section("团队 DTO 字段名对账（Rust ↔ 前端 interface）");
  const rust = rustStructFields();
  const ts = tsInterfaceFields();
  const paired = [...rust.keys()].filter((n) => ts.has(n)).sort();
  if (paired.length === 0) {
    push("info", "没有同名的 Rust struct / 前端 interface，跳过");
    return;
  }
  const problems = [];
  for (const name of paired) {
    const r = rust.get(name);
    const t = ts.get(name);
    for (const f of r.fields) {
      if (!t.fields.has(f)) problems.push(`${name}.${f}  Rust 有、前端没有（${r.file}）`);
    }
    for (const f of t.fields) {
      if (!r.fields.has(f)) problems.push(`${name}.${f}  前端有、Rust 没有（${t.file}）`);
    }
  }
  if (problems.length === 0) {
    push("ok", `${paired.length} 个团队 DTO 的顶层字段名前后端一致`);
  } else {
    push(
      "warn",
      `${problems.length} 处团队 DTO 字段名对不上（serde rename / 可选字段可能误报）`,
      problems
    );
  }
}

// ══════════════════════════════════════════════════════════
// 2. i18n 文案
// ══════════════════════════════════════════════════════════

/** 收集所有已定义的 i18n key */
function definedI18nKeys() {
  const dir = path.join(ROOT, "src", "lib", "i18n");
  const files = walk(dir, (p) => /\.ts$/.test(p) && !isTestFile(p));
  // 形如  "namespace.key": { zh: "...", en: "..." },
  const RE = /^\s*"([A-Za-z0-9_.\-]+)"\s*:\s*\{/gm;
  const keys = new Set();
  for (const f of files) {
    for (const m of read(f).matchAll(RE)) keys.add(m[1]);
  }
  return keys;
}

/** 收集前端引用的 i18n key（硬引用：t("key")） */
function usedI18nKeys() {
  const files = walk(path.join(ROOT, "src"), isSourceTs);
  // 要求 key 带点：i18n key 全部是 namespace.name，能过滤掉 t("x") 这类同名调用
  // lookbehind 排除 foo.t( 之类的链式调用
  const RE = /(?<![\w$.])t\(\s*["']([A-Za-z0-9_\-]+\.[A-Za-z0-9_.\-]+)["']/g;
  const map = new Map();
  for (const f of files) {
    for (const m of read(f).matchAll(RE)) {
      if (!map.has(m[1])) map.set(m[1], new Set());
      map.get(m[1]).add(rel(f));
    }
  }
  return map;
}

/**
 * 源码里出现的所有字符串字面量（排除 i18n 定义目录）。
 *
 * 为什么需要：有些 key 不以 t("key") 形式出现 —— 例如 classify.ts 返回
 * "error.authTitle"，调用方再把这个返回值交给渲染层查表。只看 t() 会把
 * 这类「间接引用」误判为未使用。这里把所有字面量收集起来兜底。
 */
function sourceLiteralCounts() {
  const i18nDir = path.join(ROOT, "src", "lib", "i18n") + path.sep;
  const files = walk(path.join(ROOT, "src"), isSourceTs).filter((f) => !f.startsWith(i18nDir));
  const LIT = /["'`]([A-Za-z0-9_.\-]+)["'`]/g;
  const counts = new Map();
  for (const f of files) {
    for (const m of read(f).matchAll(LIT)) {
      counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * 内置插件清单（src/plugins/builtin/panels.json）里声明的 labelKey。
 * 这些引用不在 .ts/.tsx 里，单独抽取后并入「已引用 key」：
 * 既避免被当作未使用，也让未定义的 labelKey 被报成错误。
 */
function panelLabelKeys() {
  const abs = path.join(ROOT, "src", "plugins", "builtin", "panels.json");
  if (!existsSync(abs)) return [];
  const keys = [];
  const RE = /"labelKey"\s*:\s*"([A-Za-z0-9_.\-]+)"/g;
  for (const m of read(abs).matchAll(RE)) keys.push(m[1]);
  return keys;
}

function checkI18n() {
  section("i18n 文案");
  const defined = definedI18nKeys();
  const used = usedI18nKeys();
  for (const key of panelLabelKeys()) {
    if (!used.has(key)) used.set(key, new Set(["src/plugins/builtin/panels.json"]));
  }
  const literalCounts = sourceLiteralCounts();

  // 硬错误：t("key") 直接引用但没定义 —— 只有当 key 是 t() 的立即参数时才确定
  const missing = [...used.keys()].filter((k) => !defined.has(k)).sort();
  // 未使用：既没有 t("key")，其字符串也没在别处出现过（含被当作返回值传递的间接引用）
  const unused = [...defined]
    .filter((k) => !used.has(k) && !literalCounts.has(k))
    .sort();

  if (missing.length === 0) {
    push("ok", `引用 ${used.size} 个 key，全部有定义（已定义总数 ${defined.size}）`);
  } else {
    push("error", `${missing.length} 个 key 被引用但未定义 —— UI 会直接显示原始 key`, [
      ...brief(missing).map((k) => `${k}  ← ${[...used.get(k)].join(", ")}`),
    ]);
  }

  if (unused.length) {
    // 死 key 要一个个删，列全才有用，不截断
    push("warn", `${unused.length} 个 key 已定义但源码里找不到任何引用`, unused);
  }
}

// ══════════════════════════════════════════════════════════
// 3. 设置键配对
// ══════════════════════════════════════════════════════════

function checkSettingsKeys() {
  section("设置键配对（dbGetSetting / dbSaveSetting）");
  const files = walk(path.join(ROOT, "src"), isSourceTs);
  const GET = /dbGetSetting\(\s*["']([^"']+)["']/g;
  const SAVE = /dbSaveSetting\(\s*["']([^"']+)["']\s*,/g;

  const get = new Map();
  const save = new Map();
  for (const f of files) {
    const text = read(f);
    const r = rel(f);
    for (const m of text.matchAll(GET)) if (!get.has(m[1])) get.set(m[1], r);
    for (const m of text.matchAll(SAVE)) if (!save.has(m[1])) save.set(m[1], r);
  }

  // 读取可能被包装（例如 useSettingsStore/parse.ts 的 safe("draw_engine")），
  // 所以「只读/只写」只对**在源码里仅出现一次**的键下结论；出现多次说明还有
  // 别的引用路径，静态判断不了，直接放过。
  const counts = sourceLiteralCounts();
  const isOrphan = (k) => (counts.get(k) ?? 0) <= 1;

  const readOnly = [...get.keys()].filter((k) => !save.has(k) && isOrphan(k)).sort();
  const writeOnly = [...save.keys()].filter((k) => !get.has(k) && isOrphan(k)).sort();

  if (get.size === 0 && save.size === 0) {
    push("info", "没有字面量形式的设置键（全部走常量），本项跳过");
  } else {
    push("ok", `字面量设置键：读 ${get.size} 个 / 写 ${save.size} 个`);
    if (readOnly.length) {
      push("warn", `${readOnly.length} 个键只读不写（永远拿到默认值）`, brief(readOnly));
    }
    if (writeOnly.length) {
      push("warn", `${writeOnly.length} 个键只写不读（存了没人用）`, brief(writeOnly));
    }
    const skipped = [...new Set([...get.keys(), ...save.keys()])].filter((k) => !isOrphan(k));
    if (skipped.length) {
      push("info", `${skipped.length} 个键有多处引用（可能是包装函数），未做只读/只写判定`);
    }
  }
}

// ══════════════════════════════════════════════════════════
// 4. 模块测试覆盖
// ══════════════════════════════════════════════════════════

function checkTestCoverage() {
  section("模块测试覆盖");

  // 测试文件名的命名不统一（theme-store.test.ts 测 useThemeStore），按文件名判会
  // 大量误报。改成看「模块名是否在任何测试文件里出现过」—— import 路径、变量名
  // 都算，比文件名可靠。
  const testFiles = walk(path.join(ROOT, "src"), isTestFile);
  const testText = testFiles.map(read).join("\n");

  const targets = [
    { dir: path.join(ROOT, "src", "lib"), label: "src/lib" },
    { dir: path.join(ROOT, "src", "stores"), label: "src/stores" },
  ];
  const missingFe = [];
  for (const { dir, label } of targets) {
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !isSourceTs(e.name)) continue;
      if (e.name === "index.ts" || e.name === "tauri.ts") continue;
      const base = e.name.replace(/\.(ts|tsx)$/, "");
      if (!testText.includes(base)) missingFe.push(`${label}/${e.name}`);
    }
  }
  if (missingFe.length === 0) {
    push("ok", "src/lib 与 src/stores 下每个模块都在测试里出现过");
  } else {
    push("warn", `${missingFe.length} 个前端模块在测试里从未出现`, brief(missingFe, 12));
  }

  // Rust：commands/ 下每个模块都要有测试。
  //   · 顶层 foo.rs 与同名目录 foo/ 属同一模块（测试常拆在子目录 tests.rs 里），
  //     由该 .rs 统一判定；
  //   · 没有同名 .rs 的目录（如 commands/team/）是独立模块，递归检查其中每个
  //     非 mod.rs 的 .rs —— team 的测试是内联 #[cfg(test)] mod tests，不是独立文件。
  const rustDir = path.join(ROOT, "src-tauri", "src", "commands");
  const missingRs = [];
  const hasTest = (p) => /#\[cfg\(test\)\]/.test(read(p));
  const relToCommands = (p) => `commands/${path.relative(rustDir, p).split(path.sep).join("/")}`;
  if (existsSync(rustDir)) {
    for (const e of readdirSync(rustDir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      if (e.isDirectory()) {
        // 有同名 .rs 的目录已由该文件统一判定（测试可在任意子文件）
        if (existsSync(path.join(rustDir, `${e.name}.rs`))) continue;
        // 目录即模块：递归检查其中每个 .rs
        for (const abs of walk(path.join(rustDir, e.name), (p) => p.endsWith(".rs"))) {
          if (path.basename(abs) === "mod.rs") continue; // 纯模块声明
          if (!hasTest(abs)) missingRs.push(relToCommands(abs));
        }
        continue;
      }
      if (!e.isFile() || !e.name.endsWith(".rs") || e.name === "mod.rs") continue;
      const abs = path.join(rustDir, e.name);
      const stem = e.name.replace(/\.rs$/, "");
      // 拆分后的模块：实现在同名目录里，测试可能在任何子文件
      const subDir = path.join(rustDir, stem);
      const subHasTest =
        existsSync(subDir) && walk(subDir, (p) => p.endsWith(".rs")).some(hasTest);
      if (!hasTest(abs) && !subHasTest) missingRs.push(relToCommands(abs));
    }
  }
  if (existsSync(rustDir)) {
    if (missingRs.length === 0) {
      push("ok", "src-tauri/src/commands 下每个模块都有测试");
    } else {
      push("warn", `${missingRs.length} 个 Rust 命令模块没有测试`, brief(missingRs, 12));
    }
  }
}

// ══════════════════════════════════════════════════════════
// 5. 运行时产物（--smoke）
// ══════════════════════════════════════════════════════════

const RUNTIME_ASSETS = [
  { path: "src-tauri/resources/llama/llama-server.exe", what: "内置 llama-server" },
  { path: "src-tauri/resources/sdcpp/sd-server.exe", what: "内置 sd-server" },
  { path: "src/public/tesseract/worker.min.js", what: "OCR worker" },
  { path: "src/public/tesseract/tesseract-core-simd-lstm.wasm.js", what: "OCR WASM 核心" },
];

function checkRuntimeAssets() {
  section("运行时产物");
  const missing = [];
  for (const a of RUNTIME_ASSETS) {
    const abs = path.join(ROOT, a.path);
    if (!existsSync(abs)) {
      missing.push(`${a.path}  (${a.what})`);
      continue;
    }
    const size = statSync(abs).size;
    if (size === 0) missing.push(`${a.path}  (${a.what}，文件为空)`);
  }
  if (missing.length === 0) {
    push("ok", `${RUNTIME_ASSETS.length} 项运行时产物全部就位`);
  } else {
    push("warn", `${missing.length} 项运行时产物缺失 —— 跑 node scripts/fetch-runtimes.mjs`, missing);
  }
}

// ══════════════════════════════════════════════════════════
// 5b. 运行时二进制可执行性（--runtime）
// ══════════════════════════════════════════════════════════
//
// 文件存在 ≠ 能跑。打包最容易踩的坑是缺 DLL / 依赖，构建机上好好的，
// 换台机器一启动就 STATUS_DLL_NOT_FOUND。这里真把二进制拉起来一次。

const RUNTIME_BINS = [
  { path: "src-tauri/resources/llama/llama-server.exe", what: "llama-server" },
  { path: "src-tauri/resources/sdcpp/sd-server.exe", what: "sd-server" },
];

function checkRuntimeBins() {
  section("运行时二进制可执行性");
  for (const b of RUNTIME_BINS) {
    const abs = path.join(ROOT, b.path);
    if (!existsSync(abs)) {
      push("warn", `${b.what} 文件不存在，跳过`);
      continue;
    }
    // --version 打印后退出；即使退出码非 0，只要能输出就说明 DLL 依赖齐了
    const r = spawnSync(abs, ["--version"], {
      timeout: 20_000,
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.error) {
      push("error", `${b.what} 无法启动：${r.error.code ?? r.error.message}`);
      continue;
    }
    // Windows 上异常退出（缺 DLL 等）status 是负数或超大无符号数
    const crashed = typeof r.status === "number" && (r.status < 0 || r.status > 0x80000000);
    if (crashed) {
      push("error", `${b.what} 启动即崩（status ${r.status}，常见是缺 DLL）`);
    } else {
      push("ok", `${b.what} 可执行（退出码 ${r.status}）`);
    }
  }
}

// ══════════════════════════════════════════════════════════
// 6. 门禁汇总（--gates）
// ══════════════════════════════════════════════════════════

const GATES = ["typecheck", "lint", "format", "test", "rustfmt", "rust-test", "rust-clippy"];

function checkGates() {
  section("门禁（gate.mjs）");
  for (const g of GATES) {
    // inherit stdio：门禁的进度直接给用户看，不吞输出
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "gate.mjs"), g], {
      cwd: ROOT,
      stdio: "inherit",
      timeout: 10 * 60 * 1000,
    });
    if (r.status === 0) push("ok", `${g} 通过`);
    else push("error", `${g} 失败（退出码 ${r.status ?? r.signal}）`);
  }
}

// ══════════════════════════════════════════════════════════
// 输出
// ══════════════════════════════════════════════════════════

const ICON = { ok: "✓", info: "·", warn: "⚠", error: "✗" };
const COLOR = {
  ok: "\x1b[32m",
  info: "\x1b[36m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
  reset: "\x1b[0m",
};

function render() {
  for (let i = 0; i < SECTIONS.length; i++) {
    const s = SECTIONS[i];
    process.stdout.write(`\n[${i + 1}/${SECTIONS.length}] ${s.title}\n`);
    for (const l of s.lines) {
      process.stdout.write(`  ${COLOR[l.level]}${ICON[l.level]}${COLOR.reset} ${l.text}\n`);
      if (l.detail) for (const d of l.detail) process.stdout.write(`      ${d}\n`);
    }
  }
}

function summarize() {
  const all = SECTIONS.flatMap((s) => s.lines);
  const count = (lv) => all.filter((l) => l.level === lv).length;
  const errors = count("error");
  const warns = count("warn");
  const oks = count("ok");
  process.stdout.write(
    `\n${"─".repeat(56)}\n结果：${errors} 错误 · ${warns} 警告 · ${oks} 通过\n`
  );

  // 未覆盖的能力，明说不装懂
  process.stdout.write(
    [
      "",
      "未覆盖（静态分析看不见，需靠测试/真机）：",
      "  · 功能逻辑与状态机是否正确",
      "  · 外部服务能否真的出结果（--runtime 只验二进制能启动）",
      "",
    ].join("\n")
  );

  return errors > 0 || (OPT.strict && warns > 0) ? 1 : 0;
}

// ══════════════════════════════════════════════════════════
// 主流程
// ══════════════════════════════════════════════════════════

function main() {
  checkCommandContract();
  checkTeamStreamEvent();
  checkTeamDtos();
  checkCommandParams();
  checkI18n();
  checkSettingsKeys();
  checkTestCoverage();
  if (OPT.smoke) checkRuntimeAssets();
  if (OPT.runtime) checkRuntimeBins();
  if (OPT.gates) checkGates();

  if (OPT.json) {
    process.stdout.write(
      JSON.stringify(
        SECTIONS.map((s) => ({ title: s.title, lines: s.lines })),
        null,
        2
      ) + "\n"
    );
    const errors = SECTIONS.flatMap((s) => s.lines).filter((l) => l.level === "error").length;
    return errors > 0 ? 1 : 0;
  }

  render();
  return summarize();
}

try {
  process.exitCode = main();
} catch (e) {
  process.stderr.write(`audit.mjs 自身异常：${e?.stack || e}\n`);
  process.exitCode = 2;
}
