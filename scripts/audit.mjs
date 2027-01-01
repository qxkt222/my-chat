#!/usr/bin/env node
/**
 * scripts/audit.mjs — my-chat 0.6.0 契约静态对账（00-FREEZE §8.3 / §10.2 的 contract 步）
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么存在
 * ══════════════════════════════════════════════════════════════════════
 * 编译器抓不到的断裂，改功能时最容易悄悄坏掉：
 *   1. 前端经 src/host / src/kernel 的静态命令表 invoke("<name>")，Rust
 *      generate_handler! 里改名/漏登记 —— 前端照常编译，运行时才炸。
 *   2. Rust 注册了命令但前端从不引用（孤儿命令）。
 *   3. 内核线协议：src/kernel/remote/registry.ts 声明的 (ns, method, args[])
 *      与 kernel-tests/w3-protocol-args.test.mjs 里真实发出的参数名对不上
 *      —— 编译能过，RPC 运行时 invalid arguments。
 *   3b. 前端 RPC 实参形状：src 下 .ts/.tsx 里 kernel.rpc/stream(ns, method, {...}) 的第三参
 *      顶层键与 docs/kernel-namespaces.md 方法表的 wire args 对不上
 *      —— 内核 typert 校验返回 gateway/arguments-invalid（W7 验收 P0-1）。
 *   4. t("ns.key") 引用了未定义的 i18n key，UI 直接把 key 显示给用户。
 *
 * 本脚本只做静态对账：能证明「接线没断」，不能证明「功能能用」。
 *
 * 用法:
 *   node scripts/audit.mjs            静态对账（<2s）
 *   node scripts/audit.mjs --strict   警告也当失败
 *   node scripts/audit.mjs --json     机读输出
 *   （--smoke / --runtime / --gates 为旧 audit:full 兼容参数，已废弃，仅提示）
 *
 * 退出码: 0 通过；1 有 error（或 --strict 下有 warn）；2 脚本自身异常。
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** 项目根：由脚本自身位置推导，与调用时 cwd 无关 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 跳过的大目录 */
const SKIP_DIRS = new Set(["node_modules", "target", "dist", "coverage", ".git"]);

const ARGS = new Set(process.argv.slice(2));
const OPT = {
  strict: ARGS.has("--strict"),
  json: ARGS.has("--json"),
};

// ── 00-FREEZE §8 命令终稿（frozen）──────────────────────────────
/** §8.1 保留的旧命令 40 条（Rust #[command] 名不变）。 */
const EXPECTED_RETAINED = [
  // 根 fs/app 7
  "get_app_dir",
  "restart_app",
  "read_file",
  "write_file",
  "delete_item",
  "list_dir",
  "create_dir",
  // card_io 2
  "read_file_bytes",
  "write_file_bytes",
  // docs 3
  "pick_file",
  "extract_document_text",
  "ocr_image",
  // backup 7
  "create_backup",
  "list_backups",
  "restore_backup",
  "delete_backup",
  "webdav_upload",
  "webdav_list",
  "webdav_download",
  // llama 3
  "llama_start",
  "llama_stop",
  "llama_status",
  // sdcpp 3
  "sd_start",
  "sd_stop",
  "sd_status",
  // runtime 1
  "bundled_runtimes",
  // whisper 4
  "whisper_status",
  "whisper_download_model",
  "whisper_transcribe",
  "whisper_cancel",
  // ops 10
  "get_app_version",
  "check_update",
  "download_update",
  "launch_installer",
  "apply_incremental_update",
  "bundle_breakdown",
  "read_log_tail",
  "components_status",
  "install_component",
  "ensure_ocr_data",
];
/**
 * §8.3 新增命令（表内实际列出 26 条：kernel 3 + secrets 4 + fs 扩展 4 + window 3 +
 * notify 1 + clipboard 3 + voice 1 + migration 7）。FREEZE 标题写「27 条」是合计笔误
 * （40+84+27=151 也对不上 124）；W3-B 按表内 26 个名字登记，40+26=66 条。
 */
const EXPECTED_NEW = [
  // kernel 3
  "kernel_info",
  "kernel_restart",
  "kernel_log_tail",
  // secrets 4
  "secrets_set",
  "secrets_unset",
  "secrets_list_ids",
  "secrets_describe",
  // fs 扩展 4
  "host_fs_stat",
  "host_fs_rename",
  "host_fs_read_bytes",
  "host_fs_write_bytes",
  // window 3
  "host_window_open_secondary",
  "host_window_set_always_on_top",
  "host_window_set_mini_mode",
  // notify 1
  "host_notify_send",
  // clipboard 3
  "host_clipboard_read_text",
  "host_clipboard_write_text",
  "host_clipboard_read_image",
  // voice 1
  "host_tts_speak",
  // migration 7
  "v6_preflight",
  "v6_dump_sled",
  "v6_collect_files",
  "v6_register_ls",
  "v6_run",
  "v6_verify",
  "v6_rollback",
];
const EXPECTED_COMMANDS = new Set([...EXPECTED_RETAINED, ...EXPECTED_NEW]);

/** 前端不参与对账的目录（待接线旧壳遗留 / 测试基建）。 */
const FRONTEND_SKIP_PREFIXES = ["src/games/", "src/test/"];

// ── 基础工具 ──────────────────────────────────────────────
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

const readCache = new Map();
function read(abs) {
  if (!readCache.has(abs)) readCache.set(abs, readFileSync(abs, "utf8"));
  return readCache.get(abs);
}

function rel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join("/");
}

const isTestFile = (p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
const isSourceTs = (p) => /\.(ts|tsx)$/.test(p) && !isTestFile(p);

function brief(list, n = 12) {
  if (list.length <= n) return list.slice();
  return [...list.slice(0, n), `…共 ${list.length} 项`];
}

/** 去掉 JS/TS 的 // 与 /* *\/ 注释（粗暴版：用于不含字符串字面量的结构区）。 */
function stripCComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

/** 去掉 Rust 的 // 与 /* *\/ 注释（用于 generate_handler! 结构区）。 */
function stripRustComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/**
 * 从 text[start]（必须是 openChar）开始做括号配对（跳过字符串字面量），返回闭括号下标；找不到返回 -1。
 */
function matchBracket(text, start, openChar = "[", closeChar = "]") {
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === openChar) depth++;
    else if (c === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 把数组字面量 [ ... ] 的 body 切成顶层 `{...}` 对象文本列表。 */
function topLevelObjects(body) {
  const out = [];
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === "{") {
      const end = matchBracket(body, i, "{", "}");
      if (end < 0) break;
      out.push(body.slice(i, end + 1));
      i = end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      // 跳过字符串，避免把字符串里的 { 当对象
      for (i++; i < body.length; i++) {
        if (body[i] === "\\") i++;
        else if (body[i] === c) break;
      }
    }
    i++;
  }
  return out;
}

/** 从对象文本里取 `key: "str"`。 */
function pickString(objText, keys) {
  for (const k of keys) {
    const re = new RegExp(`(?:^|[,{\\s])${k}\\s*:\\s*["'\`]([^"'\`]+)["'\`]`);
    const m = objText.match(re);
    if (m) return m[1];
  }
  return null;
}

/** 从对象文本里取 `key: ["a", "b"]` → ["a","b"]。 */
function pickStringArray(objText, keys) {
  for (const k of keys) {
    const re = new RegExp(`(?:^|[,{\\s])${k}\\s*:\\s*\\[([^\\]]*)\\]`);
    const m = objText.match(re);
    if (m) {
      const arr = [];
      const reStr = /["'`]([^"'`]*)["'`]/g;
      let sm;
      while ((sm = reStr.exec(m[1])) !== null) arr.push(sm[1]);
      return arr;
    }
  }
  return null;
}

// ── 结果收集 ──────────────────────────────────────────────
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
const failures = [];
function check(ok, label, detail) {
  if (ok) push("ok", label);
  else {
    push("error", `${label}${detail ? ` — ${detail}` : ""}`);
    failures.push(label);
  }
}

// ══════════════════════════════════════════════════════════
// 1. Rust 命令注册表 + 签名
// ══════════════════════════════════════════════════════════

/** 扫 src-tauri/src/**\/*.rs 的 generate_handler![...]，返回 { names:Set, file, list }。 */
function rustRegisteredCommands() {
  const dir = path.join(ROOT, "src-tauri", "src");
  const files = walk(dir, (p) => p.endsWith(".rs"));
  const names = new Set();
  let file = null;
  let blocks = 0;
  for (const f of files) {
    const src = stripRustComments(read(f));
    let from = 0;
    for (;;) {
      const idx = src.indexOf("generate_handler!", from);
      if (idx < 0) break;
      const open = src.indexOf("[", idx);
      if (open < 0) break;
      const end = matchBracket(src, open, "[", "]");
      if (end < 0) break;
      blocks++;
      file = file ?? rel(f);
      for (const raw of src.slice(open + 1, end).split(",")) {
        let s = raw.trim();
        if (!s) continue;
        s = s.split(/\s+as\s+/)[0].trim(); // 别名 `module::f as g` → 取原名（Tauri 不支持别名，防御）
        const name = s.split("::").pop().trim();
        if (/^[a-z_][a-z0-9_]*$/.test(name)) names.add(name);
      }
      from = end + 1;
    }
  }
  return { names, file, blocks };
}

/** Tauri 自动注入、前端不需要传的参数类型。 */
const INJECTED_TYPE_RE = [
  /AppHandle/,
  /State\s*</,
  /\bWindow\b/,
  /WebviewWindow/,
  /\bApp\s*</,
  /CommandScope/,
  /\bChannel\s*</,
  /\bRequest\s*</,
];

function toCamel(s) {
  return s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/** 按顶层逗号切分参数列表（括号/尖括号/引号内不切；Rust 生命周期 'a 不当作引号）。 */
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

/** 扫 #[tauri::command] fn 签名 → Map<命令名, 前端应传的参数名[]（camelCase）>。 */
function rustCommandSignatures() {
  const files = walk(path.join(ROOT, "src-tauri", "src"), (p) => p.endsWith(".rs"));
  const sigs = new Map();
  const RE =
    /#\[(?:tauri::)?command(?:\s*\(([^)]*)\))?\][\s\S]{0,240}?\bfn\s+([a-z_][a-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([\s\S]*?)\)\s*(?:->|where|\{)/g;
  for (const f of files) {
    for (const m of read(f).matchAll(RE)) {
      const attr = m[1] ?? "";
      const name = m[2];
      const snakeRename = /rename_all\s*=\s*"snake_case"/.test(attr);
      const params = splitTopLevel(m[3], ",", '"')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const mm = p.match(/^(?:mut\s+)?([a-z_][a-z0-9_]*)\s*:\s*([\s\S]*)$/);
          if (!mm) return null;
          const [, pname, ptype] = mm;
          if (INJECTED_TYPE_RE.some((re) => re.test(ptype))) return null;
          if (/^(?:tauri::)?ipc::(?:Channel|Request)/.test(ptype.trim())) return null;
          return snakeRename ? pname : toCamel(pname);
        })
        .filter(Boolean);
      sigs.set(name, params);
    }
  }
  return sigs;
}

// ══════════════════════════════════════════════════════════
// 2. 前端命令引用（src/host/**、src/kernel/** 的静态表 + 字面量 invoke）
// ══════════════════════════════════════════════════════════

function frontendFiles(dirRel) {
  return walk(path.join(ROOT, dirRel), isSourceTs).filter(
    (f) => !FRONTEND_SKIP_PREFIXES.some((p) => rel(f).startsWith(p))
  );
}

/** 解析 `const XXX_COMMANDS = { a: "cmd", ... }` 形式的静态命令表。 */
function parseCommandTables(files) {
  const tables = [];
  const RE = /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+?)?=\s*\{/g;
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(RE)) {
      const name = m[1];
      const open = m.index + m[0].length - 1;
      const end = matchBracket(src, open, "{", "}");
      if (end < 0) continue;
      const body = src.slice(open + 1, end);
      const entries = [];
      const pairRe = /([A-Za-z_$][\w$]*)\s*:\s*["'`]([^"'`]+)["'`]/g;
      let pm;
      while ((pm = pairRe.exec(body)) !== null) entries.push({ key: pm[1], value: pm[2] });
      if (entries.length) tables.push({ name, file: rel(f), entries });
    }
  }
  return tables;
}

function frontendCommandRefs() {
  const hostFiles = frontendFiles("src/host");
  const kernelFiles = frontendFiles("src/kernel");
  const tables = parseCommandTables([...hostFiles, ...kernelFiles]).filter((t) =>
    /COMMAND/i.test(t.name)
  );
  const tableValues = new Map(); // cmd → [table.key (file)]
  for (const t of tables) {
    for (const e of t.entries) {
      if (!tableValues.has(e.value)) tableValues.set(e.value, []);
      tableValues.get(e.value).push(`${t.name}.${e.key} (${t.file})`);
    }
  }

  // 所有 src 下的字面量 invoke("name")（若有）
  const literalInvokes = new Map();
  const dynamicInvokeFiles = [];
  for (const f of frontendFiles("src")) {
    const text = read(f);
    const RE = /\binvoke\s*(?:<[^(]*>)?\s*\(\s*["'`]([A-Za-z0-9_]+)["'`]/g;
    for (const m of text.matchAll(RE)) {
      if (!literalInvokes.has(m[1])) literalInvokes.set(m[1], new Set());
      literalInvokes.get(m[1]).add(rel(f));
    }
    if (/\binvoke\s*(?:<[^(]*>)?\s*\(\s*[A-Za-z_$]/.test(text)) dynamicInvokeFiles.push(rel(f));
  }

  // src/host/** 与 src/kernel/** 里出现过的全部字符串字面量（对 registered 名的引用证据）
  const literals = new Set();
  for (const f of [...hostFiles, ...kernelFiles]) {
    const text = read(f);
    const LIT = /["'`]([A-Za-z0-9_]+)["'`]/g;
    for (const m of text.matchAll(LIT)) literals.add(m[1]);
  }
  return { tables, tableValues, literalInvokes, dynamicInvokeFiles, literals, hostFiles, kernelFiles };
}

/** 解析字面量 invoke("x", { ... }) 的顶层 payload key（旧式逐命令调用才可静态解析）。 */
function literalInvokePayloads() {
  const out = [];
  for (const f of frontendFiles("src")) {
    const text = read(f);
    const RE = /\binvoke\s*(?:<[^(]*>)?\s*\(\s*["'`]([A-Za-z0-9_]+)["'`]\s*,\s*/g;
    for (const m of text.matchAll(RE)) {
      let i = m.index + m[0].length;
      if (text[i] !== "{") continue;
      const end = matchBracket(text, i, "{", "}");
      if (end < 0) continue;
      const inner = text.slice(i + 1, end);
      const entries = splitTopLevel(inner, ",", "\"'`");
      let spread = false;
      const keys = [];
      for (const raw of entries) {
        const e = raw.trim();
        if (!e) continue;
        if (e.startsWith("...")) {
          spread = true;
          continue;
        }
        const km = e.match(/^([A-Za-z_$][\w$]*)\s*(?::|$)/);
        if (km) keys.push(km[1]);
      }
      out.push({ cmd: m[1], file: rel(f), keys, spread });
    }
  }
  return out;
}

function checkCommandContract() {
  section("前后端命令契约（invoke ↔ Rust #[command] 双向对账）");
  const reg = rustRegisteredCommands();
  if (reg.blocks === 0 || reg.names.size === 0) {
    check(
      false,
      "src-tauri/src 下找到 generate_handler![...] 注册块",
      "未找到（W3-B 产物缺失？）src-tauri/src/lib.rs 或 main.rs 应有 tauri::generate_handler![...]"
    );
    return;
  }
  const sigs = rustCommandSignatures();
  const fe = frontendCommandRefs();

  // ① 终稿表 ⊆ Rust 注册
  const missingExpected = [...EXPECTED_COMMANDS].filter((c) => !reg.names.has(c)).sort();
  const extraRegistered = [...reg.names].filter((c) => !EXPECTED_COMMANDS.has(c)).sort();
  check(
    missingExpected.length === 0,
    `FREEZE §8 终稿 ${EXPECTED_COMMANDS.size} 条（保留 ${EXPECTED_RETAINED.length} + 新增 ${EXPECTED_NEW.length}）全部在 generate_handler! 注册`,
    `缺 ${missingExpected.length} 条：${missingExpected.join(", ")}`
  );
  if (extraRegistered.length > 0) {
    push(
      "warn",
      `${extraRegistered.length} 条已注册命令不在 FREEZE §8 终稿表内（若为冻结后新增需同步冻结文档）`,
      extraRegistered
    );
  }

  // ② 前端 → Rust（claimed 全部必须已注册）
  const claimed = new Map(); // cmd → sources[]
  const addClaim = (cmd, src) => {
    if (!claimed.has(cmd)) claimed.set(cmd, []);
    claimed.get(cmd).push(src);
  };
  for (const [cmd, files] of fe.literalInvokes) {
    for (const f of files) addClaim(cmd, `invoke("${cmd}") @ ${f}`);
  }
  for (const [cmd, sources] of fe.tableValues) {
    for (const s of sources) addClaim(cmd, s);
  }
  const missing = [...claimed.keys()].filter((c) => !reg.names.has(c)).sort();
  if (missing.length === 0) {
    push(
      "ok",
      `前端静态命令表 ${claimed.size} 条（${fe.tables.length} 张表：${fe.tables.map((t) => t.name).join(", ") || "无"}）全部已在 Rust 注册`
    );
  } else {
    push(
      "error",
      `${missing.length} 条前端引用的命令 Rust 未注册 —— 运行时必定失败`,
      missing.map((c) => `${c}  ← ${claimed.get(c).join("; ")}`)
    );
    failures.push("frontend→rust missing");
  }

  // ③ Rust → 前端（孤儿命令）
  const referenced = new Set([...claimed.keys()]);
  for (const c of reg.names) if (fe.literals.has(c)) referenced.add(c);
  const orphans = [...reg.names].filter((c) => !referenced.has(c)).sort();
  if (orphans.length === 0) {
    push("ok", `Rust 注册 ${reg.names.size} 条命令全部被前端 src/host 或 src/kernel 的静态表/字面量引用（无孤儿）`);
  } else {
    push(
      "error",
      `${orphans.length} 条 Rust 已注册命令在前端 src/host/**、src/kernel/** 中找不到任何字面量引用（孤儿/改名后遗留）`,
      orphans
    );
    failures.push("rust→frontend orphan");
  }

  // ④ 参数个数概况（camelCase）
  const noSig = [...reg.names].filter((c) => !sigs.has(c));
  if (noSig.length === 0) {
    push("ok", `#[tauri::command] 签名解析：${sigs.size} 条（generate_handler! 于 ${reg.file}）`);
  } else {
    push("warn", `${noSig.length} 条注册命令找不到 #[tauri::command] fn 签名`, noSig);
  }

  // ⑤ 字面量 invoke("x", {...}) 的 payload key 对账（新壳用泛型 invokeTauri(name,args)，通常为 0 个调用点）
  const payloads = literalInvokePayloads();
  const extraKeys = [];
  const missingKeys = [];
  for (const call of payloads) {
    const params = sigs.get(call.cmd);
    if (!params) continue;
    const set = new Set(params);
    for (const k of call.keys) if (!set.has(k)) extraKeys.push(`${call.cmd}.${k} ← ${call.file}`);
    if (!call.spread) {
      for (const p of params) if (!call.keys.includes(p)) missingKeys.push(`${call.cmd}.${p} ← ${call.file}`);
    }
  }
  if (payloads.length === 0) {
    push(
      "info",
      `无字面量 invoke("cmd", {...}) 调用点（新壳统一经泛型 invokeTauri(name, args)）；payload 键名由各 host façade 的类型签名保证。动态 invoke 文件 ${fe.dynamicInvokeFiles.length} 个: ${fe.dynamicInvokeFiles.join(", ") || "无"}`
    );
  } else if (extraKeys.length === 0 && missingKeys.length === 0) {
    push("ok", `${payloads.length} 个字面量 invoke 调用点的 payload 键名与 Rust 签名一致`);
  } else {
    if (extraKeys.length) {
      push("error", `${extraKeys.length} 个前端 payload 键在 Rust 签名里不存在`, extraKeys);
      failures.push("invoke payload extra keys");
    }
    if (missingKeys.length) push("warn", `${missingKeys.length} 个 Rust 参数前端未传（若必填会运行时报错）`, missingKeys);
  }
}

// ══════════════════════════════════════════════════════════
// 3. 线协议参数名契约（registry.ts ↔ kernel-tests/w3-protocol-args.test.mjs）
// ══════════════════════════════════════════════════════════

/** 在 TS 文本里找数组字面量 `const NAME... = [ ... ]` 并切出顶层对象文本。 */
function findArrayLiteral(src, name, prefer = true) {
  let idx = -1;
  if (name) {
    const re = new RegExp(`(?:export\\s+)?const\\s+${name}\\b`);
    const m = re.exec(src);
    if (m) idx = m.index;
  }
  if (idx < 0 && prefer) {
    // 退化：任意 `const X ... = [` 且 body 里同时含 ns/method 形式
    const re = /(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*(?::[^=]+?)?=\s*\[/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const open = m.index + m[0].length - 1;
      const end = matchBracket(src, open, "[", "]");
      if (end > 0 && /\bns\b[\s\S]*\bmethod\b/.test(src.slice(open, end))) return src.slice(open + 1, end);
    }
    return null;
  }
  if (idx < 0) return null;
  const eq = src.indexOf("=", idx);
  const open = src.indexOf("[", eq);
  if (eq < 0 || open < 0) return null;
  const end = matchBracket(src, open, "[", "]");
  if (end < 0) return null;
  return src.slice(open + 1, end);
}

function parseRegistry(src) {
  const body = findArrayLiteral(src, "REMOTE_METHODS", true);
  if (!body) return { entries: [], error: "找不到 REMOTE_METHODS 数组（或任何 {ns, method, args} 数组）" };
  const entries = [];
  for (const obj of topLevelObjects(body)) {
    const ns = pickString(obj, ["ns", "namespace"]);
    const method = pickString(obj, ["method"]);
    if (!ns || !method) continue;
    const args = pickStringArray(obj, ["args", "argNames", "params"]) ?? [];
    entries.push({ ns, method, argNames: args });
  }
  return { entries, error: null };
}

function parseProtocolCallsText(src) {
  const body = findArrayLiteral(src, "PROTOCOL_CALLS", false);
  if (!body) return [];
  const entries = [];
  for (const obj of topLevelObjects(body)) {
    const ns = pickString(obj, ["ns", "namespace"]);
    const method = pickString(obj, ["method"]);
    if (!ns || !method) continue;
    const argNames = pickStringArray(obj, ["argNames", "args"]) ?? [];
    entries.push({ ns, method, argNames });
  }
  return entries;
}

async function loadProtocolCalls() {
  const abs = path.join(ROOT, "kernel-tests", "w3-protocol-args.test.mjs");
  if (!existsSync(abs)) {
    return {
      calls: null,
      error:
        "kernel-tests/w3-protocol-args.test.mjs 不存在（W3-A 产物缺失：线协议参数名契约测试）",
    };
  }
  const text = read(abs);
  const parsed = parseProtocolCallsText(text);
  if (parsed.length > 0) return { calls: parsed, error: null, via: "static" };
  // 退化：动态 import 取导出数组（W3-A 约定该文件为无副作用纯 ESM，导出 PROTOCOL_CALLS）
  try {
    const url = pathToFileURL(abs).href + `?t=${Date.now()}`;
    const mod = await import(url);
    if (Array.isArray(mod.PROTOCOL_CALLS)) {
      return {
        calls: mod.PROTOCOL_CALLS.map((c) => ({
          ns: c.ns,
          method: c.method,
          argNames: Array.isArray(c.argNames) ? [...c.argNames] : [],
        })),
        error: null,
        via: "import",
      };
    }
    return { calls: null, error: "kernel-tests/w3-protocol-args.test.mjs 未导出数组 PROTOCOL_CALLS" };
  } catch (e) {
    return {
      calls: null,
      error: `kernel-tests/w3-protocol-args.test.mjs 静态解析 0 条且动态 import 失败：${e?.message ?? e}`,
    };
  }
}

async function checkProtocolArgs() {
  section("线协议参数名契约（src/kernel/remote/registry.ts ↔ kernel-tests/w3-protocol-args.test.mjs）");
  const regAbs = path.join(ROOT, "src", "kernel", "remote", "registry.ts");
  if (!existsSync(regAbs)) {
    check(
      false,
      "src/kernel/remote/registry.ts 存在",
      "不存在（W3-C 产物缺失？register 表是线协议参数名的唯一前端真相源）"
    );
    return;
  }
  const reg = parseRegistry(read(regAbs));
  if (reg.error || reg.entries.length === 0) {
    check(false, "registry.ts 可静态解析出 (ns, method, args[])", reg.error ?? "解析到 0 条");
    return;
  }

  // 重复键检查
  const seen = new Map();
  const dupes = [];
  for (const e of reg.entries) {
    const k = `${e.ns}/${e.method}`;
    if (seen.has(k)) {
      if (JSON.stringify(seen.get(k).argNames) !== JSON.stringify(e.argNames)) dupes.push(k);
    } else seen.set(k, e);
  }
  if (dupes.length) {
    push("warn", `${dupes.length} 个 (ns, method) 在 registry.ts 重复声明且 argNames 不一致`, dupes);
  }

  const loaded = await loadProtocolCalls();
  if (loaded.error || !loaded.calls) {
    check(false, "kernel-tests/w3-protocol-args.test.mjs 的 PROTOCOL_CALLS 可读取", loaded.error ?? "无数据");
    return;
  }
  const calls = new Map();
  for (const c of loaded.calls) calls.set(`${c.ns}/${c.method}`, c);

  const notCalled = [];
  const argMismatch = [];
  for (const e of reg.entries) {
    const k = `${e.ns}/${e.method}`;
    const c = calls.get(k);
    if (!c) {
      notCalled.push(k);
      continue;
    }
    if (JSON.stringify(e.argNames) !== JSON.stringify(c.argNames)) {
      argMismatch.push(
        `${k}: registry args=[${e.argNames.join(", ")}] ≠ kernel-tests argNames=[${c.argNames.join(", ")}]`
      );
    }
  }
  const extra = [...calls.keys()].filter((k) => !seen.has(k));

  if (notCalled.length === 0 && argMismatch.length === 0) {
    push(
      "ok",
      `registry.ts ${reg.entries.length} 个 (ns, method, argNames[]) 与 kernel-tests 真实调用逐项一致（${loaded.via === "import" ? "import" : "静态解析"} ${loaded.calls.length} 条调用）`
    );
  } else {
    if (notCalled.length) {
      push(
        "error",
        `${notCalled.length} 个 registry 声明的方法在 kernel-tests/w3-protocol-args.test.mjs 里没有真实调用（参数名契约未验证）`,
        notCalled
      );
      failures.push("protocol not called");
    }
    if (argMismatch.length) {
      push("error", `${argMismatch.length} 个方法的线协议参数名与真实调用不一致`, argMismatch);
      failures.push("protocol arg mismatch");
    }
  }
  if (extra.length) {
    push("info", `kernel-tests 另有 ${extra.length} 条调用未在 registry.ts 声明（允许；信息）`, brief(extra));
  }
}

// ══════════════════════════════════════════════════════════
// 3b. 前端 RPC wire 实参契约（src/**/*.ts(x) ↔ docs/kernel-namespaces.md 方法表）
// ══════════════════════════════════════════════════════════
// 背景（W7 验收 FAIL P0-1）：内核 typert 按 wire 参数名（= 方法形参名）校验 RPC 实参，
// 前端 `kernel.rpc(ns, method, args)` 的 args 顶层键必须与文档方法表 `wire args` 集合相等。
// 本检查解析 docs/kernel-namespaces.md 全部方法表（§4 DSH 原生 + §5 my-chat 28 ns）：
//   | `<ns>/<method>` | `['arg1','arg2']`（备注…） | ...
// 取该行第二个单元格里第一个 `[...]` 反引号串中的字符串字面量作为 wire argNames。
// 再扫 src/**/*.{ts,tsx}（排除测试与 src/kernel/remote/**）里字面量目标调用：
//   <ident>.rpc / <ident>.stream（以及裸 rpc / stream）前两参为字符串字面量、第三参为对象字面量
//   （或省略 → 等同默认 `{}`；空 `{}` 对应 `[]`；同文件「单 return 对象字面量/形参透传」的小工具函数
//   如 `requestArgs(x)` 也静态还原；其余变量/函数调用/展开 → 无法静态判定，info 不算错）。
// 比对规则：前端实参顶层键集合（去重排序）必须与文档 wire args（去重排序）集合相等；
// 文档表未收录的 (ns, method) 只报一条汇总 warn（是否升级为 error 由主代理裁决）。

/** 从 text[i] 起跳过 JS/TS 字符串、模板字符串或注释；不是这三类时返回 -1。 */
function skipLiteralOrComment(text, i) {
  const c = text[i];
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === "\\") {
        j++;
        continue;
      }
      if (text[j] === c) return j + 1;
      if (text[j] === "\n") return j + 1; // 未闭合的普通字符串：防御性止损
    }
    return text.length;
  }
  if (c === "`") return skipTemplateLiteral(text, i);
  if (c === "/" && text[i + 1] === "/") {
    const nl = text.indexOf("\n", i + 2);
    return nl < 0 ? text.length : nl + 1;
  }
  if (c === "/" && text[i + 1] === "*") {
    const end = text.indexOf("*/", i + 2);
    return end < 0 ? text.length : end + 2;
  }
  return -1;
}

/** 跳过模板字符串（含 `${...}` 插值嵌套）；返回闭合反引号之后的下标。 */
function skipTemplateLiteral(text, i) {
  let j = i + 1;
  while (j < text.length) {
    const c = text[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") return j + 1;
    if (c === "$" && text[j + 1] === "{") {
      let depth = 1;
      j += 2;
      while (j < text.length && depth > 0) {
        const skipped = skipLiteralOrComment(text, j);
        if (skipped > j) {
          j = skipped;
          continue;
        }
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      continue;
    }
    j++;
  }
  return text.length;
}

/** 括号配对（跳过字符串/模板/注释）。start 必须是 openChar；找不到返回 -1。 */
function matchBracketRobust(text, start, openChar, closeChar) {
  let depth = 0;
  for (let i = start; i < text.length; ) {
    const skipped = skipLiteralOrComment(text, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const c = text[i];
    if (c === openChar) depth++;
    else if (c === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/** 按顶层分隔符切分（括号/字符串/模板/注释内不切）。 */
function splitTopLevelRobust(text, sep = ",") {
  const out = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < text.length; ) {
    const skipped = skipLiteralOrComment(text, i);
    if (skipped > i) {
      cur += text.slice(i, skipped);
      i = skipped;
      continue;
    }
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    if (c === sep && depth === 0) {
      out.push(cur);
      cur = "";
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  out.push(cur);
  return out;
}

/** 解析泛型实参 `<...>`（start 指向 `<`，跳过 `=>` 与字符串）；返回闭合 `>` 下标或 -1。 */
function matchAngleBrackets(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; ) {
    const skipped = skipLiteralOrComment(text, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const c = text[i];
    if (c === "<") depth++;
    else if (c === ">") {
      if (text[i - 1] === "=") {
        i++;
        continue; // 箭头函数 =>
      }
      depth--;
      if (depth === 0) return i;
    } else if (c === ";" || c === "{" || c === "}") {
      return -1; // 不是泛型实参（例如比较运算）
    }
    i++;
  }
  return -1;
}

/** 若 s 整体是一个无插值的字符串字面量则返回其值，否则 null。 */
function parseStringLiteral(s) {
  const t = s.trim();
  if (t.length < 2) return null;
  const q = t[0];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  let out = "";
  for (let i = 1; i < t.length; i++) {
    const c = t[i];
    if (c === "\\") {
      const n = t[i + 1];
      if (n === undefined) return null;
      out += n === "n" ? "\n" : n === "t" ? "\t" : n;
      i++;
      continue;
    }
    if (q === "`" && c === "$" && t[i + 1] === "{") return null; // 带插值的模板：不是静态字面量
    if (c === q) return i === t.length - 1 ? out : null; // 必须闭合在末尾
    out += c;
  }
  return null;
}

function stripLeadingComments(s) {
  let i = 0;
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === "/" && s[i + 1] === "/") {
      const nl = s.indexOf("\n", i + 2);
      i = nl < 0 ? s.length : nl + 1;
      continue;
    }
    if (s[i] === "/" && s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      i = end < 0 ? s.length : end + 2;
      continue;
    }
    break;
  }
  return s.slice(i).trim();
}

function uniqSorted(arr) {
  return [...new Set(arr)].sort();
}

/**
 * 解析对象字面量 `{ ... }` 的顶层键名（正确处理嵌套对象/数组/字符串/模板/注释）。
 * 返回 { keys: string[] | null, dynamic: string | null }；含展开/计算键/无法解析项时 keys=null。
 */
function parseObjectTopLevelKeys(objSrc) {
  const entries = splitTopLevelRobust(objSrc.slice(1, -1));
  const keys = [];
  for (const rawEntry of entries) {
    const e = stripLeadingComments(rawEntry.trim());
    if (!e) continue;
    if (e.startsWith("...")) return { keys: null, dynamic: "对象展开 ..." };
    if (e.startsWith("[")) return { keys: null, dynamic: "计算键名 [..]" };
    let m = e.match(/^(?:'([^']*)'|"([^"]*)")\s*(?::|$)/);
    if (m) {
      keys.push(m[1] ?? m[2]);
      continue;
    }
    let rest = e.replace(/^async\s+/, "");
    rest = rest.replace(/^(?:get|set)\s+/, "").replace(/^\*\s*/, "");
    m = rest.match(/^([A-Za-z_$][\w$]*|\d+)\s*(?::|\(|$|\?)/);
    if (m) {
      keys.push(m[1]);
      continue;
    }
    return { keys: null, dynamic: "无法解析的属性项" };
  }
  return { keys: uniqSorted(keys), dynamic: null };
}

function lineOfIndex(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * 收集同文件里「函数体只有一个 return，返回对象字面量或透传某一形参」的小工具函数，
 * 用于把 `kernel.rpc(ns, method, requestArgs(x))` 这类调用静态还原成 wire 顶层键。
 * 仅支持 `function NAME(...): SimpleType { return {...}; }` / `return param;`；
 * 其它形态（多语句/条件返回/箭头函数/跨文件导入）一律不还原 → 调用按「无法静态判定」处理。
 */
function collectSimpleHelpers(src) {
  const helpers = new Map(); // name → { kind: "object", keys } | { kind: "passthrough", paramIndex } | null
  const RE = /\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g;
  let m;
  while ((m = RE.exec(src)) !== null) {
    const name = m[1];
    if (helpers.has(name)) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBracketRobust(src, open, "(", ")");
    if (close < 0) continue;
    const params = splitTopLevelRobust(src.slice(open + 1, close)).map((p) => {
      const pm = p.trim().match(/^(?:\.\.\.)?([A-Za-z_$][\w$]*)/);
      return pm ? pm[1] : null;
    });
    // 签名后：可选的不含花括号的返回类型注解（如 `: JsonObject`），然后是函数体 `{`
    const bm = src.slice(close + 1).match(/^\s*(?::\s*[A-Za-z_$0-9<>.,\s|?\[\]]*)?\s*\{/);
    if (!bm) {
      helpers.set(name, null);
      continue;
    }
    const bodyOpen = close + 1 + bm[0].length - 1;
    const bodyClose = matchBracketRobust(src, bodyOpen, "{", "}");
    if (bodyClose < 0) {
      helpers.set(name, null);
      continue;
    }
    helpers.set(name, analyzeSimpleHelperBody(src.slice(bodyOpen + 1, bodyClose), params));
  }
  return helpers;
}

function analyzeSimpleHelperBody(body, params) {
  const stripped = stripLeadingComments(body);
  if (!/^return\b/.test(stripped)) return null;
  const rest = stripped.slice("return".length).trimStart();
  // 找到顶层 `;`；其后的剩余代码必须为空（只有一条 return 语句）
  let exprEnd = -1;
  let depth = 0;
  for (let i = 0; i < rest.length; ) {
    const skipped = skipLiteralOrComment(rest, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const c = rest[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === ";" && depth === 0) {
      exprEnd = i;
      break;
    }
    i++;
  }
  const expr = (exprEnd >= 0 ? rest.slice(0, exprEnd) : rest).trim();
  const tail = exprEnd >= 0 ? stripLeadingComments(rest.slice(exprEnd + 1)) : "";
  if (tail !== "") return null;
  let e = expr;
  while (e.startsWith("(") && matchBracketRobust(e, 0, "(", ")") === e.length - 1) e = e.slice(1, -1).trim();
  if (e.startsWith("{")) {
    const end = matchBracketRobust(e, 0, "{", "}");
    if (end !== e.length - 1) return null;
    const parsed = parseObjectTopLevelKeys(e);
    return parsed.dynamic ? null : { kind: "object", keys: parsed.keys };
  }
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    const idx = params.indexOf(e);
    if (idx >= 0) return { kind: "passthrough", paramIndex: idx };
  }
  return null;
}

/** 把第三参表达式静态还原为顶层键列表；无法还原时 keys=null + reason。 */
function resolveArgObjectKeys(third, helpers) {
  if (third.startsWith("{")) {
    const end = matchBracketRobust(third, 0, "{", "}");
    const tail = end > 0 ? third.slice(end + 1).trim() : null;
    const tailOk = tail !== null && (tail === "" || /^(?:as|satisfies)\b/.test(tail));
    if (end > 0 && tailOk) {
      const parsed = parseObjectTopLevelKeys(third.slice(0, end + 1));
      if (parsed.dynamic) return { keys: null, reason: `第三参对象含${parsed.dynamic}` };
      return { keys: parsed.keys, reason: null };
    }
    return { keys: null, reason: "第三参为复合表达式" };
  }
  const hc = third.match(/^([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/);
  if (hc && helpers.has(hc[1])) {
    const helper = helpers.get(hc[1]);
    const open = hc[0].lastIndexOf("(");
    const close = matchBracketRobust(third, open, "(", ")");
    if (helper && close === third.length - 1) {
      if (helper.kind === "object") return { keys: helper.keys, reason: null };
      if (helper.kind === "passthrough") {
        const callArgs = splitTopLevelRobust(third.slice(open + 1, close)).map((s) => s.trim());
        const inner = callArgs[helper.paramIndex];
        if (inner !== undefined) return resolveArgObjectKeys(inner, new Map());
      }
    }
  }
  return { keys: null, reason: "第三参非对象字面量（变量/函数调用/表达式）" };
}

/** 解析 docs/kernel-namespaces.md 全部方法表行 → Map<"ns/method", {argNames, line}> + 统计。 */
function parseKernelNamespacesDoc() {
  const abs = path.join(ROOT, "docs", "kernel-namespaces.md");
  const entries = new Map();
  const stats = { exists: existsSync(abs), file: rel(abs), rows: 0, skipped: 0, duplicates: [] };
  if (!stats.exists) return { entries, stats };
  const lines = read(abs).split(/\r?\n/);
  // 行首 `| `ns/method`（备注…） | `['a','b']`…`：ns/method 允许字母数字 _ $ . -（不含 @ 的包名行）；
  // 第一单元格方法名后可有备注（如 workflows 的 `（impl `listWorkflows`）`），跳过到第一个 `|`；
  // argNames 只取第二单元格里第一个反引号包住的 `[...]`（其后括号备注如 `（signal 末参）` 忽略）。
  const ROW_RE = /^\|\s*`([A-Za-z0-9_$.-]+)\/([A-Za-z0-9_$.-]+)`[^|]*\|\s*`\[([^\]]*)\]`/;
  const MAYBE_RE = /^\|\s*`[A-Za-z0-9_$.-]+\/[A-Za-z0-9_$.-]+`/;
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].trim();
    if (!row.startsWith("|")) continue;
    const m = row.match(ROW_RE);
    if (!m) {
      if (MAYBE_RE.test(row)) stats.skipped++; // 形似方法行但 wire args 单元格格式异常：忽略并计数
      continue;
    }
    const [, ns, method, bracketBody] = m;
    const argNames = [];
    const STR_RE = /'([^']*)'|"([^"]*)"/g;
    let sm;
    // 文档里可选形参写作 `options?` / `kbId?`（TS 可选标记）；wire 实参名不含 `?`，解析时剥掉尾部 `?`。
    while ((sm = STR_RE.exec(bracketBody)) !== null) argNames.push((sm[1] ?? sm[2]).replace(/\?$/, ""));
    // 方括号内除字符串字面量与空白/逗号外不应有别的记号（如 `...` 占位）：有则视为格式异常行
    if (bracketBody.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[\s,]/g, "") !== "") {
      stats.skipped++;
      continue;
    }
    stats.rows++;
    const key = `${ns}/${method}`;
    if (entries.has(key)) {
      const prev = entries.get(key);
      if (JSON.stringify(uniqSorted(prev.argNames)) !== JSON.stringify(uniqSorted(argNames))) {
        stats.duplicates.push(
          `${key}: 第 ${prev.line} 行 [${prev.argNames.join(",")}] ≠ 第 ${i + 1} 行 [${argNames.join(",")}]`
        );
      }
      continue;
    }
    entries.set(key, { ns, method, argNames, line: i + 1 });
  }
  return { entries, stats };
}

/**
 * 扫 src 下全部 .ts/.tsx（排除测试文件与 src/kernel/remote/）里的 rpc/stream 字面量目标调用。
 * 返回 { file, line, via, ns, method, key, kind: "static"|"dynamic", keys, reason }[]。
 */
function scanFrontendRpcCalls() {
  const files = walk(path.join(ROOT, "src"), (p) => /\.(ts|tsx)$/.test(p) && !isTestFile(p)).filter(
    (f) => !rel(f).startsWith("src/kernel/remote/")
  );
  const calls = [];
  for (const f of files) {
    const src = read(f);
    const helpers = collectSimpleHelpers(src);
    for (let i = 0; i < src.length; ) {
      const skipped = skipLiteralOrComment(src, i);
      if (skipped > i) {
        i = skipped;
        continue;
      }
      const c = src[i];
      if (!/[A-Za-z_$]/.test(c)) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      if (word !== "rpc" && word !== "stream") {
        i = j;
        continue;
      }
      const member = i > 0 && src[i - 1] === ".";
      // 名称后：跳过空白，可选泛型实参 <...>，随后必须是 `(`
      let k = j;
      while (k < src.length && /\s/.test(src[k])) k++;
      if (src[k] === "<") {
        const end = matchAngleBrackets(src, k);
        if (end < 0) {
          i = j;
          continue;
        }
        k = end + 1;
        while (k < src.length && /\s/.test(src[k])) k++;
      }
      if (src[k] !== "(") {
        i = j;
        continue;
      }
      const close = matchBracketRobust(src, k, "(", ")");
      if (close < 0) {
        i = j;
        continue;
      }
      i = j; // 内部若还有嵌套调用（极罕见）仍会被继续扫描，字符串/注释已跳过
      const argTexts = splitTopLevelRobust(src.slice(k + 1, close)).map((s) => s.trim());
      if (argTexts.length < 2) continue;
      const ns = parseStringLiteral(argTexts[0]);
      const method = parseStringLiteral(argTexts[1]);
      if (ns === null || method === null || ns === "" || method === "") continue;
      const call = {
        file: rel(f),
        line: lineOfIndex(src, i),
        via: member ? "member" : "bare",
        ns,
        method,
        key: `${ns}/${method}`,
        kind: "static",
        keys: null,
        reason: null,
      };
      if (argTexts.length === 2) {
        // 第三参省略：KernelClient.rpc/stream 签名的默认值即 `{}`，等价空对象
        call.kind = "static";
        call.keys = [];
        call.reason = "第三参省略（默认 {}）";
      } else {
        const resolved = resolveArgObjectKeys(argTexts[2], helpers);
        if (resolved.keys === null) {
          call.kind = "dynamic";
          call.reason = resolved.reason;
        } else {
          call.kind = "static";
          call.keys = resolved.keys;
        }
      }
      calls.push(call);
    }
  }
  return calls;
}

function checkFrontendRpcWireArgs() {
  section("前端 RPC wire 实参契约（src/**/*.ts(x) rpc/stream ↔ docs/kernel-namespaces.md 方法表）");
  const doc = parseKernelNamespacesDoc();
  if (!doc.stats.exists) {
    check(false, "docs/kernel-namespaces.md 存在", "不存在（wire 参数文档表缺失）");
    return;
  }
  if (doc.entries.size === 0) {
    check(false, "docs/kernel-namespaces.md 可解析出 `ns/method` → wire args[] 表", "解析到 0 条");
    return;
  }
  const calls = scanFrontendRpcCalls();
  const mismatches = [];
  const dynamic = [];
  const undocumented = new Map(); // key → [`file:line`]
  let judged = 0;
  for (const call of calls) {
    const wire = doc.entries.get(call.key);
    if (!wire) {
      if (!undocumented.has(call.key)) undocumented.set(call.key, []);
      undocumented.get(call.key).push(`${call.file}:${call.line}`);
      continue;
    }
    if (call.kind !== "static") {
      dynamic.push(`${call.file}:${call.line} ${call.key} — ${call.reason}`);
      continue;
    }
    judged++;
    const front = uniqSorted(call.keys);
    const want = uniqSorted(wire.argNames);
    if (JSON.stringify(front) !== JSON.stringify(want)) {
      mismatches.push(
        `${call.file}:${call.line} ${call.key} 前端实参顶层键 [${front.join(",")}] ≠ 文档 wire args [${want.join(",")}]`
      );
    }
  }

  const summary = `前端 rpc wire 实参核对 ${calls.length} 处调用（静态可判 ${judged} 处），${mismatches.length} 处不一致（wire 表 ${doc.entries.size} 条）`;
  if (mismatches.length === 0) {
    push("ok", summary);
  } else {
    push("error", summary, mismatches);
    failures.push("frontend rpc wire args mismatch");
  }

  push(
    "info",
    `docs/kernel-namespaces.md 方法表解析到 ${doc.entries.size} 条（覆盖 §4 DSH 原生 + §5 my-chat 28 ns；${doc.stats.rows} 行命中，${doc.stats.skipped} 行格式异常已忽略）${doc.stats.duplicates.length ? `；${doc.stats.duplicates.length} 个重复键取值不一致` : ""}`,
    doc.stats.duplicates.length ? doc.stats.duplicates : undefined
  );
  if (dynamic.length > 0) {
    push(
      "info",
      `${dynamic.length} 处调用无法静态判定第三参对象形状（变量/函数调用/展开），跳过比对不算错误`,
      dynamic
    );
  }
  if (undocumented.size > 0) {
    const locs = [...undocumented.values()].reduce((n, a) => n + a.length, 0);
    push(
      "warn",
      `${undocumented.size} 个 (ns, method) 不在 docs/kernel-namespaces.md wire 表中（${locs} 处调用；文档表缺失，待主代理裁决是否升级）`,
      [...undocumented.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(
        ([k, where]) => `${k} ← ${where.join(", ")}`
      )
    );
  }
}

// ══════════════════════════════════════════════════════════
// 4. i18n 文案
// ══════════════════════════════════════════════════════════

function definedI18nKeys() {
  const dir = path.join(ROOT, "src", "lib", "i18n");
  const files = walk(dir, (p) => /\.tsx?$/.test(p) && !isTestFile(p));
  const keys = new Set();
  const RE_OBJ = /^\s*["']([A-Za-z0-9_.\-]+)["']\s*:\s*\{/gm;
  const RE_STR = /^\s*["']([A-Za-z0-9_.\-]+)["']\s*:\s*["'`]/gm;
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(RE_OBJ)) if (m[1].includes(".")) keys.add(m[1]);
    for (const m of text.matchAll(RE_STR)) if (m[1].includes(".")) keys.add(m[1]);
  }
  return keys;
}

function usedI18nKeys() {
  const i18nDir = path.join(ROOT, "src", "lib", "i18n") + path.sep;
  const files = frontendFiles("src").filter((f) => !f.startsWith(i18nDir));
  const map = new Map();
  const add = (key, f) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(rel(f));
  };
  const RE_DIRECT = /(?<![\w$.])t\(\s*["']([A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+)["']/g;
  const RE_I18N_T = /\.i18n\.t\(\s*["']([A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+)["']/g;
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(RE_DIRECT)) add(m[1], f);
    for (const m of text.matchAll(RE_I18N_T)) add(m[1], f);
  }
  // 内置面板清单里的 nameKey / descriptionKey / labelKey
  const panelsAbs = path.join(ROOT, "src", "panels", "builtin.panels.json");
  if (existsSync(panelsAbs)) {
    const RE_KEY = /"(?:nameKey|descriptionKey|labelKey)"\s*:\s*"([A-Za-z0-9_.\-]+)"/g;
    for (const m of read(panelsAbs).matchAll(RE_KEY)) {
      if (!map.has(m[1])) map.set(m[1], new Set(["src/panels/builtin.panels.json"]));
    }
  }
  return map;
}

function sourceLiteralCounts() {
  const i18nDir = path.join(ROOT, "src", "lib", "i18n") + path.sep;
  const files = frontendFiles("src").filter((f) => !f.startsWith(i18nDir));
  const LIT = /["'`]([A-Za-z0-9_.\-]+)["'`]/g;
  const counts = new Map();
  for (const f of files) {
    for (const m of read(f).matchAll(LIT)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  }
  return counts;
}

function checkI18n() {
  section("i18n 文案（t() 引用 ↔ 定义）");
  const defined = definedI18nKeys();
  if (defined.size === 0) {
    check(false, "src/lib/i18n 下解析到已定义 key", "0 条（i18n 分片缺失？）");
    return;
  }
  const used = usedI18nKeys();
  const literals = sourceLiteralCounts();
  const missing = [...used.keys()].filter((k) => !defined.has(k)).sort();
  const unused = [...defined].filter((k) => !used.has(k) && !literals.has(k)).sort();

  if (missing.length === 0) {
    push("ok", `引用 ${used.size} 个 key，全部有定义（已定义总数 ${defined.size}，含旧 1327 key + v6 分片）`);
  } else {
    push(
      "error",
      `${missing.length} 个 key 被引用但未定义 —— UI 会直接显示原始 key`,
      brief(missing, 30).map((k) => `${k}  ← ${[...(used.get(k) ?? [])].join(", ")}`)
    );
    failures.push("i18n missing keys");
  }
  if (unused.length) {
    // 迁移期：旧面板未重建，旧 key 暂时未引用属预期；只报总数，不逐条刷屏
    push(
      "info",
      `${unused.length} 个已定义 key 当前源码中无引用（迁移期旧面板未重建属预期；W9 全量面板后复核）`,
      brief(unused, 10)
    );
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
  process.stdout.write(`\n${"─".repeat(56)}\n结果：${errors} 错误 · ${warns} 警告 · ${oks} 通过\n`);
  process.stdout.write(
    [
      "",
      "未覆盖（静态分析看不见，需靠测试/真机）：",
      "  · 命令参数在泛型 invokeTauri(name, args) 里的运行时键名",
      "  · 内核 RPC 的真实往返（kernel-tests / kernel-smoke）",
      "",
    ].join("\n")
  );
  return errors > 0 || (OPT.strict && warns > 0) ? 1 : 0;
}

async function main() {
  if (ARGS.has("--gates")) {
    section("门禁（--gates 已废弃）");
    push(
      "info",
      "audit.mjs 自身是 `node scripts/gate.mjs all` 的 contract 步；--gates 不再嵌套执行门禁（避免递归），请直接跑 gate all。"
    );
  }
  if (ARGS.has("--smoke") || ARGS.has("--runtime")) {
    section("运行时产物（--smoke / --runtime 已废弃）");
    push("info", "0.6.0 的内核装配检查已移至 `node scripts/gate.mjs kernel-smoke` 与 bundle-budget。");
  }
  checkCommandContract();
  await checkProtocolArgs();
  checkFrontendRpcWireArgs();
  checkI18n();

  if (OPT.json) {
    process.stdout.write(JSON.stringify(SECTIONS, null, 2) + "\n");
    const errors = SECTIONS.flatMap((s) => s.lines).filter((l) => l.level === "error").length;
    return errors > 0 ? 1 : 0;
  }
  render();
  return summarize();
}

try {
  process.exitCode = await main();
} catch (e) {
  process.stderr.write(`audit.mjs 自身异常：${e?.stack || e}\n`);
  process.exitCode = 2;
}
