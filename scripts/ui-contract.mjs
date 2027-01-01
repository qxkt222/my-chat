#!/usr/bin/env node
/**
 * scripts/ui-contract.mjs — 内置面板清单 / 导航契约检查 v3（0.6.0 · 00-FREEZE FC-01）
 *
 * 为什么存在：
 * 27 个内置面板由「内置面板清单 v3」（src/panels/builtin.panels.json，schemaVersion 3）
 * + 懒加载表（src/panels/loaders.ts）驱动。最容易「改烂」的不是编译错误，而是：
 *   - 清单少一个/多一个/重复 id（旧 19 id 冻结、新 8 id 保留字）；
 *   - 8 个分组缺组、面板归错组/空间（旧 19 的 space/group/快捷键必须与 v0.5 完全一致）；
 *   - 快捷键（Ctrl+1..7、Ctrl+,）漂移、撞车，或新 8 面板私占全局键；
 *   - nameKey（旧称 labelKey）在 src/lib/i18n（旧分片 + v6 分片）里找不到定义；
 *   - loaders.ts 与清单不「全等」（缺 loader / 多 loader / 指向别的目录）。
 *
 * 契约源：design/00-FREEZE.md FC-01、design/03-product-ui-ecosystem.md §1.4 面板总表。
 * 改契约先改 FREEZE，再改这里。
 *
 * 用法：node scripts/ui-contract.mjs
 * 退出码：0 = 全过，1 = 有缺口。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 契约：27 个内置面板（03 §1.4 面板总表终稿）。
 * id 冻结；space/group/shortcut/nameKey 与 v0.5 完全一致（旧 19）/ 新增冻结（新 8）。
 * shortcut: null = 无全局默认键（新 8 面板默认不占全局键）。
 */
const EXPECTED_PANELS = [
  { id: "dashboard", space: "work", group: "overview", shortcut: null, nameKey: "nav.dashboard" },
  { id: "chat", space: "work", group: "work", shortcut: "Ctrl+1", nameKey: "header.chat" },
  { id: "team", space: "work", group: "work", shortcut: "Ctrl+2", nameKey: "team.title" },
  { id: "translate", space: "work", group: "work", shortcut: "Ctrl+3", nameKey: "header.translate" },
  { id: "draw", space: "work", group: "work", shortcut: "Ctrl+4", nameKey: "header.draw" },
  { id: "notes", space: "work", group: "productivity", shortcut: null, nameKey: "nav.notes" },
  { id: "todo", space: "work", group: "productivity", shortcut: null, nameKey: "nav.todo" },
  { id: "code", space: "work", group: "productivity", shortcut: null, nameKey: "nav.code" },
  { id: "rss", space: "work", group: "productivity", shortcut: null, nameKey: "nav.rss" },
  { id: "knowledge", space: "work", group: "resource", shortcut: null, nameKey: "kb.title" },
  { id: "skills", space: "work", group: "resource", shortcut: null, nameKey: "settings.skills" },
  { id: "memory", space: "work", group: "resource", shortcut: null, nameKey: "settings.memory" },
  { id: "mcp", space: "work", group: "tools", shortcut: null, nameKey: "settings.mcp" },
  { id: "plugins", space: "work", group: "tools", shortcut: null, nameKey: "settings.plugins" },
  { id: "presets", space: "work", group: "tools", shortcut: null, nameKey: "settings.presets" },
  { id: "models", space: "work", group: "system", shortcut: "Ctrl+7", nameKey: "nav.models" },
  { id: "settings", space: "work", group: "system", shortcut: "Ctrl+,", nameKey: "settings.title" },
  { id: "roleplay", space: "entertain", group: "create", shortcut: "Ctrl+5", nameKey: "nav.roleplay" },
  { id: "simulate", space: "entertain", group: "create", shortcut: "Ctrl+6", nameKey: "settings.simulate" },
  { id: "search", space: "entertain", group: "create", shortcut: null, nameKey: "search.title" },
  { id: "games", space: "entertain", group: "create", shortcut: null, nameKey: "games.title" },
  { id: "music", space: "entertain", group: "play", shortcut: null, nameKey: "nav.music" },
  { id: "video", space: "entertain", group: "play", shortcut: null, nameKey: "nav.video" },
  { id: "gallery", space: "entertain", group: "play", shortcut: null, nameKey: "nav.gallery" },
  { id: "companion", space: "entertain", group: "play", shortcut: null, nameKey: "nav.companion" },
  { id: "characters", space: "entertain", group: "resource", shortcut: null, nameKey: "char.title" },
  { id: "lorebook", space: "entertain", group: "resource", shortcut: null, nameKey: "nav.lorebook" },
];

/** 契约：8 个分组（顺序即展示顺序）及成员数。 */
const EXPECTED_GROUPS = ["overview", "work", "productivity", "create", "play", "resource", "tools", "system"];
const EXPECTED_GROUP_COUNTS = {
  overview: 1,
  work: 4,
  productivity: 4,
  create: 4,
  play: 4,
  resource: 5,
  tools: 3,
  system: 2,
};
const EXPECTED_SPACE_COUNTS = { work: 17, entertain: 10 };

/** 契约：旧 8 条冻结快捷键。 */
const EXPECTED_SHORTCUTS = {
  "Ctrl+1": "chat",
  "Ctrl+2": "team",
  "Ctrl+3": "translate",
  "Ctrl+4": "draw",
  "Ctrl+5": "roleplay",
  "Ctrl+6": "simulate",
  "Ctrl+7": "models",
  "Ctrl+,": "settings",
};

const EXPECTED_IDS = EXPECTED_PANELS.map((p) => p.id);
const EXPECTED_BY_ID = new Map(EXPECTED_PANELS.map((p) => [p.id, p]));

const problems = [];
const notes = [];

function read(rel) {
  const abs = path.join(ROOT, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
}

function fail(msg) {
  problems.push(msg);
}

function warn(msg) {
  notes.push(msg);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 递归收集 src/lib/i18n 下的非测试 .ts 文件内容（旧分片 + v6/ 分片）。 */
function i18nText() {
  const dir = path.join(ROOT, "src", "lib", "i18n");
  let all = "";
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!fs.existsSync(cur)) continue;
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      const abs = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(abs);
      else if (e.isFile() && e.name.endsWith(".ts") && !/\.(test|spec)\.ts$/.test(e.name)) {
        all += fs.readFileSync(abs, "utf8") + "\n";
      }
    }
  }
  return all;
}

/** 应用版本（内置面板 version 必须等于应用版本）。 */
function appVersion() {
  try {
    return JSON.parse(read("package.json") ?? "{}").version ?? null;
  } catch {
    return null;
  }
}

// ── 1. 内置面板清单 src/panels/builtin.panels.json ─────────
const panelsSrc = read("src/panels/builtin.panels.json");
let manifests = null;
if (!panelsSrc) {
  fail("src/panels/builtin.panels.json 不存在（内置 27 面板清单缺失）");
} else {
  try {
    const parsed = JSON.parse(panelsSrc);
    if (Array.isArray(parsed)) manifests = parsed;
    else if (isPlainObject(parsed) && Array.isArray(parsed.panels)) manifests = parsed.panels;
    else fail("builtin.panels.json 顶层必须是数组（或 { panels: [...] }）");
  } catch (e) {
    fail(`builtin.panels.json 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
}

const allI18n = i18nText();
const hasI18nKey = (key) =>
  new RegExp(`^\\s*["']?${escapeRe(key)}["']?\\s*:\\s*(?:\\{|["'\`])`, "m").test(allI18n);

let stats = { panels: 0, groups: 0, shortcuts: 0, loaders: 0 };

if (manifests) {
  const version = appVersion();
  if (manifests.length !== EXPECTED_PANELS.length) {
    fail(`builtin.panels.json 应有 ${EXPECTED_PANELS.length} 条面板，实际 ${manifests.length} 条`);
  }

  const seenIds = new Map();
  const seenShortcuts = new Map();
  const groupCounts = new Map(EXPECTED_GROUPS.map((g) => [g, 0]));
  const spaceCounts = new Map([
    ["work", 0],
    ["entertain", 0],
  ]);
  const shortcutOf = new Map();

  manifests.forEach((m, index) => {
    const where = `builtin.panels.json[${index}]`;
    if (!isPlainObject(m)) {
      fail(`${where} 不是对象`);
      return;
    }
    const id = m.id;
    if (typeof id !== "string" || id.length === 0) {
      fail(`${where}.id 必须是非空字符串`);
      return;
    }
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(id)) fail(`${id}: id 必须满足 ^[a-z][a-z0-9-]{1,31}$`);
    if (seenIds.has(id)) fail(`面板 id 重复：${id}（第 ${seenIds.get(id) + 1} 与 ${index + 1} 项）`);
    seenIds.set(id, index);
    const exp = EXPECTED_BY_ID.get(id);
    if (!exp) {
      fail(`${id}: 不在冻结的 27 个内置面板 id 内（新面板只能追加并先改 FREEZE FC-01）`);
      return;
    }

    // schemaVersion / version / source / name
    if (m.schemaVersion !== 3) fail(`${id}: schemaVersion 必须为 3（实际 ${String(m.schemaVersion)}）`);
    if (m.version !== version) {
      fail(`${id}: version 应等于应用版本 "${String(version)}"（实际 ${String(m.version)}）`);
    }
    if (m.source !== undefined && m.source !== "builtin") {
      fail(`${id}: source 应为 "builtin"（实际 ${String(m.source)}）`);
    }
    if (typeof m.name !== "string" || m.name.length === 0) fail(`${id}: name 必填（中文展示名）`);

    // space / group / scope
    if (m.space !== exp.space) fail(`${id}: space 应为 "${exp.space}"，实际 ${String(m.space)}`);
    if (m.group !== exp.group) fail(`${id}: group 应为 "${exp.group}"，实际 ${String(m.group)}`);
    if (!EXPECTED_GROUPS.includes(m.group)) {
      fail(`${id}: group 必须是 ${EXPECTED_GROUPS.join(" / ")} 之一（实际 ${String(m.group)}）`);
    } else {
      groupCounts.set(m.group, (groupCounts.get(m.group) ?? 0) + 1);
    }
    if (EXPECTED_GROUP_COUNTS[exp.group] !== undefined) {
      // 计数在循环后统一核对
    }
    if (m.space === "work" || m.space === "entertain") {
      spaceCounts.set(m.space, (spaceCounts.get(m.space) ?? 0) + 1);
    }
    if (!isPlainObject(m.scope) || m.scope.level !== "top" || m.scope.top !== m.space) {
      fail(`${id}: scope 应为 { level: "top", top: "${String(m.space)}" }（实际 ${JSON.stringify(m.scope)}）`);
    }

    // nameKey（FREEZE FC-01 旧称 labelKey；旧 19 沿用旧 key，新 8 用 nav.<id>）
    const nameKey = m.nameKey ?? m.labelKey;
    if (typeof nameKey !== "string" || nameKey.length === 0) {
      fail(`${id}: nameKey 必填（i18n key）`);
    } else {
      if (nameKey !== exp.nameKey) fail(`${id}: nameKey 应为 "${exp.nameKey}"，实际 "${nameKey}"`);
      if (!hasI18nKey(nameKey)) fail(`${id}: nameKey "${nameKey}" 在 src/lib/i18n（含 v6/）里找不到定义`);
    }
    if (typeof m.descriptionKey === "string" && m.descriptionKey.length > 0) {
      if (!hasI18nKey(m.descriptionKey)) {
        fail(`${id}: descriptionKey "${m.descriptionKey}" 在 src/lib/i18n 里找不到定义`);
      }
    }

    // shortcut：旧 8 条冻结唯一；新 8 面板不得占全局键
    const shortcut = m.shortcut ?? null;
    if (shortcut !== null && (typeof shortcut !== "string" || shortcut.length === 0)) {
      fail(`${id}: shortcut 必须是非空字符串或省略`);
    } else {
      if (shortcut !== exp.shortcut) {
        fail(
          `${id}: shortcut 应为 ${exp.shortcut === null ? "（无全局键）" : `"${exp.shortcut}"`}，实际 ${
            shortcut === null ? "（无全局键）" : `"${shortcut}"`
          }`
        );
      }
      if (shortcut !== null) {
        if (seenShortcuts.has(shortcut)) {
          fail(`快捷键 ${shortcut} 被 ${seenShortcuts.get(shortcut)} 和 ${id} 同时占用（必须唯一）`);
        }
        seenShortcuts.set(shortcut, id);
        shortcutOf.set(shortcut, id);
      }
    }

    // window / capabilities / keywords / disableable / settingsPage
    if (m.window !== undefined) {
      if (!isPlainObject(m.window) || !["main", "standalone"].includes(m.window.mode)) {
        fail(`${id}: window.mode 必须是 "main" | "standalone"（实际 ${JSON.stringify(m.window)}）`);
      }
    }
    if (m.capabilities !== undefined && !Array.isArray(m.capabilities)) {
      fail(`${id}: capabilities 必须是数组`);
    }
    if (m.keywords !== undefined && !Array.isArray(m.keywords)) {
      fail(`${id}: keywords 必须是数组`);
    }
    if (m.disableable !== undefined && typeof m.disableable !== "boolean") {
      fail(`${id}: disableable 必须是布尔值`);
    }
    if (id === "settings" && m.disableable !== false) {
      fail(`settings: disableable 必须为 false（防自锁，03 §3.1）`);
    }
    if (m.settingsPage !== undefined) {
      if (!isPlainObject(m.settingsPage)) fail(`${id}: settingsPage 必须是对象`);
      else if (typeof m.settingsPage.labelKey === "string") {
        if (!hasI18nKey(m.settingsPage.labelKey)) {
          fail(`${id}: settingsPage.labelKey "${m.settingsPage.labelKey}" 在 src/lib/i18n 里找不到定义`);
        }
      }
    }
  });

  // 27 个 id 齐全（无缺、无重复）
  for (const p of EXPECTED_IDS) {
    if (!seenIds.has(p)) fail(`builtin.panels.json 缺少面板 ${p}`);
  }

  // 8 组：全部出现且成员数与 03 §1.4 终稿一致
  for (const g of EXPECTED_GROUPS) {
    const got = groupCounts.get(g) ?? 0;
    if (got === 0) fail(`builtin.panels.json 缺分组「${g}」（没有任何面板归属）`);
    else if (got !== EXPECTED_GROUP_COUNTS[g]) {
      fail(`分组「${g}」应有 ${EXPECTED_GROUP_COUNTS[g]} 个面板，实际 ${got} 个`);
    }
  }
  for (const [sp, n] of Object.entries(EXPECTED_SPACE_COUNTS)) {
    const got = spaceCounts.get(sp) ?? 0;
    if (got !== n) fail(`空间「${sp}」应有 ${n} 个面板，实际 ${got} 个`);
  }
  const usedGroups = EXPECTED_GROUPS.filter((g) => (groupCounts.get(g) ?? 0) > 0).length;

  // 8 条冻结快捷键：逐条一致 + 唯一 + 无多余
  for (const [combo, panel] of Object.entries(EXPECTED_SHORTCUTS)) {
    const actual = shortcutOf.get(combo);
    if (actual === undefined) fail(`缺少快捷键 ${combo} → ${panel}`);
    else if (actual !== panel) fail(`快捷键 ${combo} 应指向 ${panel}，实际 ${actual}`);
  }
  for (const combo of shortcutOf.keys()) {
    if (!Object.prototype.hasOwnProperty.call(EXPECTED_SHORTCUTS, combo)) {
      fail(`出现未登记的全局快捷键 ${combo} → ${shortcutOf.get(combo)}（新 8 面板默认不占全局键）`);
    }
  }
  if (shortcutOf.size !== Object.keys(EXPECTED_SHORTCUTS).length) {
    fail(`冻结快捷键应有 ${Object.keys(EXPECTED_SHORTCUTS).length} 条，实际 ${shortcutOf.size} 条`);
  }

  stats.panels = manifests.length;
  stats.groups = usedGroups;
  stats.shortcuts = shortcutOf.size;
}

// ── 2. 懒加载表 src/panels/loaders.ts 与清单全等 ─────────────
const loadersSrc = read("src/panels/loaders.ts");
if (!loadersSrc) {
  fail("src/panels/loaders.ts 不存在（内置面板懒加载表缺失）");
} else {
  if (!/export\s+const\s+PANEL_LOADERS\b/.test(loadersSrc)) {
    fail("src/panels/loaders.ts 未导出 const PANEL_LOADERS");
  }
  // `dashboard: () => import("./dashboard"),`（允许行内注释/尾逗号/可选 index 后缀）
  const RE =
    /^[ \t]*["']?([a-z][a-z0-9-]*)["']?\s*:\s*\(\s*\)\s*=>\s*import\(\s*["']\.\/([a-z0-9-]+)(?:\/index(?:\.tsx?|\.js)?)?["']\s*\)/gm;
  const loaders = new Map();
  for (const m of loadersSrc.matchAll(RE)) {
    const [, id, target] = m;
    if (loaders.has(id)) fail(`loaders.ts 中 ${id} 重复声明`);
    loaders.set(id, target);
  }
  if (loaders.size === 0) {
    fail("loaders.ts 里解析不到任何 `id: () => import(\"./<id>\")` 条目（形状应为 PANEL_LOADERS = { <id>: () => import(...) }）");
  }
  for (const id of EXPECTED_IDS) {
    if (!loaders.has(id)) fail(`loaders.ts 缺少面板 ${id} 的 loader（清单与 loader 必须全等）`);
    else if (loaders.get(id) !== id) {
      fail(`loaders.ts 中 ${id} 的 loader 指向 "./${loaders.get(id)}"（应为 "./${id}"）`);
    }
  }
  for (const [id, target] of loaders) {
    if (!EXPECTED_BY_ID.has(id)) fail(`loaders.ts 多出未登记面板 ${id}（清单与 loader 必须全等）`);
    // 占位模块必须真实存在（否则 vite build 会在动态 import 处报错）
    const dir = path.join(ROOT, "src", "panels", target);
    const hasEntry =
      fs.existsSync(path.join(dir, "index.tsx")) ||
      fs.existsSync(path.join(dir, "index.ts")) ||
      fs.existsSync(path.join(dir, "index.jsx")) ||
      fs.existsSync(path.join(dir, "index.js"));
    if (!hasEntry) fail(`loader ${id} 指向的模块 src/panels/${target}/index.tsx 不存在`);
  }
  stats.loaders = loaders.size;
}

// ── 3. 契约相关文件存在性（结构提示，不判失败）──────────────
for (const rel of ["src/panels/registry.ts", "src/panels/types.ts", "src/panels/host/index.ts"]) {
  if (!fs.existsSync(path.join(ROOT, rel))) warn(`${rel} 不存在（面板契约 v3 结构文件，W3-C 归属）`);
}

// ── 输出 ────────────────────────────────────────────────
const line = "─".repeat(56);
console.log(line);
console.log(
  `UI 契约检查 v3：${EXPECTED_PANELS.length} 个面板 / ${EXPECTED_GROUPS.length} 个分组 / ${Object.keys(EXPECTED_SHORTCUTS).length} 条冻结快捷键 / loader 全等`
);
console.log("契约源：src/panels/builtin.panels.json + src/panels/loaders.ts（FREEZE FC-01 · 03 §1.4）");
console.log(line);
console.log(
  `读数：清单 ${stats.panels} 条 · 用到分组 ${stats.groups}/${EXPECTED_GROUPS.length} · 快捷键 ${stats.shortcuts} 条 · loader ${stats.loaders}/${EXPECTED_PANELS.length}`
);
if (notes.length) {
  console.log("提示：");
  for (const n of notes) console.log(`  · ${n}`);
}
if (problems.length === 0) {
  console.log("✓ 全部通过");
  process.exit(0);
}
console.error(`✗ ${problems.length} 处缺口：`);
for (const p of problems) console.error(`  · ${p}`);
process.exit(1);
