#!/usr/bin/env node
/**
 * scripts/ui-contract.mjs — 内置面板插件 / 导航契约检查
 *
 * 为什么存在：
 * 19 个内置面板已从 routes.ts 的静态表迁到「内置插件清单」（schemaVersion 2）。
 * 最容易「改烂」的不是编译错误，而是：
 *   - panels.json 少一个面板 / 多一个面板 / id 重复；
 *   - 侧栏 6 个分组漏了某组，或某面板没归组；
 *   - 快捷键（Ctrl+1..7、Ctrl+,）漂移或撞车；
 *   - 某个面板没有 loadPanel（注册了但 PanelHost 渲染不出来）；
 *   - 新增/改名 labelKey 忘了补 src/lib/i18n；
 *   - PanelHost 又悄悄退回静态面板列表。
 * 这些编译器都抓不到，只能靠这份契约。
 *
 * 契约源：docs/plugin-runtime-contract.md §6（冻结清单）+ src/plugins/builtin/panels.json。
 * 改契约先改文档，再改这里。
 *
 * 用法：node scripts/ui-contract.mjs
 * 退出码：0 = 全过，1 = 有缺口。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 契约：19 个内置面板 id（原 PanelId，顺序即文档顺序）。 */
const EXPECTED_PANELS = [
  "dashboard",
  "chat",
  "team",
  "translate",
  "draw",
  "roleplay",
  "simulate",
  "search",
  "games",
  "characters",
  "lorebook",
  "knowledge",
  "skills",
  "memory",
  "mcp",
  "plugins",
  "presets",
  "models",
  "settings",
];

/** 契约：侧栏 6 个分组（顺序即展示顺序）。 */
const EXPECTED_GROUPS = ["概览", "工作", "创作", "资源", "工具", "系统"];

/** 契约：8 条冻结快捷键（App.test 与外部可见契约）。 */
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

/** 契约：总功能归属（docs/plugin-runtime-contract.md §6）。 */
const EXPECTED_CATEGORIES = {
  work: [
    "dashboard",
    "chat",
    "team",
    "translate",
    "draw",
    "knowledge",
    "skills",
    "memory",
    "mcp",
    "plugins",
    "presets",
    "models",
    "settings",
  ],
  entertain: ["roleplay", "simulate", "search", "games", "characters", "lorebook"],
};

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

// ── 1. 内置插件清单 src/plugins/builtin/panels.json ─────
const panelsSrc = read("src/plugins/builtin/panels.json");
let manifests = null;
if (!panelsSrc) {
  fail("src/plugins/builtin/panels.json 不存在（内置 19 面板清单缺失）");
} else {
  try {
    const parsed = JSON.parse(panelsSrc);
    if (!Array.isArray(parsed)) fail("panels.json 顶层必须是数组");
    else manifests = parsed;
  } catch (e) {
    fail(`panels.json 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
}

if (manifests) {
  if (manifests.length !== EXPECTED_PANELS.length) {
    fail(`panels.json 应有 ${EXPECTED_PANELS.length} 个插件，实际 ${manifests.length} 个`);
  }

  const seenIds = new Map();
  const seenShortcuts = new Map();
  const groupCounts = new Map(EXPECTED_GROUPS.map((g) => [g, 0]));
  const shortcutOf = new Map();
  const categoryOf = new Map();

  manifests.forEach((m, index) => {
    const where = `panels.json[${index}]`;
    if (!isPlainObject(m)) {
      fail(`${where} 不是对象`);
      return;
    }
    const id = m.id;
    if (typeof id !== "string" || id.length === 0) {
      fail(`${where}.id 必须是非空字符串`);
      return;
    }
    if (seenIds.has(id))
      fail(`插件 id 重复：${id}（第 ${seenIds.get(id) + 1} 与 ${index + 1} 项）`);
    seenIds.set(id, index);
    if (!EXPECTED_PANELS.includes(id)) {
      fail(`panels.json 多出未登记的面板 ${id}（先更新 docs/plugin-runtime-contract.md §6）`);
    }

    if (m.schemaVersion !== 2) fail(`${id}: schemaVersion 必须为 2`);
    if (typeof m.name !== "string" || m.name.length === 0) fail(`${id}: name 必填`);
    if (m.version !== "1.0.0") fail(`${id}: version 应为 "1.0.0"`);
    if (typeof m.icon !== "string" || m.icon.length === 0) fail(`${id}: icon 必填（lucide 名）`);

    // 总功能归属与通用程度：内置 19 面板 scope = { level: "top", top: category }
    const expectedCategory = Object.keys(EXPECTED_CATEGORIES).find((c) =>
      EXPECTED_CATEGORIES[c].includes(id)
    );
    if (expectedCategory === undefined) {
      fail(`${id}: 未在契约 §6 的业务/娱乐归类里登记`);
    } else if (m.category !== expectedCategory) {
      fail(`${id}: category 应为 ${expectedCategory}，实际 ${String(m.category)}`);
    }
    categoryOf.set(id, m.category);
    if (!isPlainObject(m.scope) || m.scope.level !== "top" || m.scope.top !== m.category) {
      fail(`${id}: scope 应为 { level: "top", top: "${String(m.category)}" }`);
    }

    // 面板贡献：labelKey + group（6 组之一）+ 可选 shortcut / legacyView
    if (!isPlainObject(m.panel)) {
      fail(`${id}: 缺少 panel 贡献`);
      return;
    }
    const panel = m.panel;
    if (typeof panel.labelKey !== "string" || panel.labelKey.length === 0) {
      fail(`${id}: panel.labelKey 必填`);
    }
    if (!EXPECTED_GROUPS.includes(panel.group)) {
      fail(
        `${id}: panel.group 必须是 ${EXPECTED_GROUPS.join(" / ")} 之一（实际 ${String(panel.group)}）`
      );
    } else {
      groupCounts.set(panel.group, (groupCounts.get(panel.group) ?? 0) + 1);
    }
    if (panel.shortcut !== undefined) {
      if (typeof panel.shortcut !== "string" || panel.shortcut.length === 0) {
        fail(`${id}: panel.shortcut 必须是非空字符串`);
      } else {
        if (seenShortcuts.has(panel.shortcut)) {
          fail(
            `快捷键 ${panel.shortcut} 被 ${seenShortcuts.get(panel.shortcut)} 和 ${id} 同时占用`
          );
        }
        seenShortcuts.set(panel.shortcut, id);
        shortcutOf.set(panel.shortcut, id);
      }
    }
  });

  // 19 个面板齐全（无缺、无重复）
  for (const p of EXPECTED_PANELS) {
    if (!seenIds.has(p)) fail(`panels.json 缺少面板 ${p}`);
  }

  // 6 个分组全部出现；每个面板恰好一组（单值字段，逐一计入）
  for (const g of EXPECTED_GROUPS) {
    if ((groupCounts.get(g) ?? 0) === 0) fail(`panels.json 缺分组「${g}」（没有任何面板归属）`);
  }
  const groupedTotal = [...groupCounts.values()].reduce((a, b) => a + b, 0);
  if (groupedTotal !== EXPECTED_PANELS.length) {
    fail(`分组覆盖应恰好覆盖 19 个面板，实际 ${groupedTotal} 个`);
  }

  // 8 条冻结快捷键逐条一致，且没有多余/缺失
  for (const [combo, panel] of Object.entries(EXPECTED_SHORTCUTS)) {
    const actual = shortcutOf.get(combo);
    if (actual === undefined) fail(`缺少快捷键 ${combo} → ${panel}`);
    else if (actual !== panel) fail(`快捷键 ${combo} 应指向 ${panel}，实际 ${actual}`);
  }
  for (const combo of shortcutOf.keys()) {
    if (!Object.prototype.hasOwnProperty.call(EXPECTED_SHORTCUTS, combo)) {
      fail(`出现未登记的快捷键 ${combo} → ${shortcutOf.get(combo)}`);
    }
  }
  if (shortcutOf.size !== Object.keys(EXPECTED_SHORTCUTS).length) {
    fail(`快捷键应有 ${Object.keys(EXPECTED_SHORTCUTS).length} 条，实际 ${shortcutOf.size} 条`);
  }

  // labelKey 必须真的定义在 src/lib/i18n/*.ts
  const i18nDir = path.join(ROOT, "src/lib/i18n");
  let allI18n = "";
  if (fs.existsSync(i18nDir)) {
    for (const f of fs.readdirSync(i18nDir)) {
      if (f.endsWith(".ts") && !f.endsWith(".test.ts")) {
        allI18n += fs.readFileSync(path.join(i18nDir, f), "utf8") + "\n";
      }
    }
  }
  for (const m of manifests) {
    const key = isPlainObject(m) && isPlainObject(m.panel) ? m.panel.labelKey : undefined;
    if (typeof key !== "string" || key.length === 0) continue;
    const defRe = new RegExp(`^\\s*"${escapeRe(key)}"\\s*:\\s*\\{`, "m");
    if (!defRe.test(allI18n)) {
      fail(`labelKey "${key}"（面板 ${String(m.id)}）在 src/lib/i18n 里找不到定义`);
    }
  }
}

// ── 2. 内置插件入口 src/plugins/builtin/index.ts ─────────
const builtinSrc = read("src/plugins/builtin/index.ts");
if (!builtinSrc) {
  fail("src/plugins/builtin/index.ts 不存在（内置插件注册入口缺失）");
} else {
  if (!/export\s+const\s+BUILTIN_PANEL_IDS\b/.test(builtinSrc)) {
    fail("plugins/builtin/index.ts 未导出 BUILTIN_PANEL_IDS");
  }
  const loadersMatch = builtinSrc.match(/const\s+PANEL_LOADERS\b[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!loadersMatch) {
    fail("plugins/builtin/index.ts 里找不到 const PANEL_LOADERS = { ... } 加载表");
  } else {
    const body = loadersMatch[1];
    for (const p of EXPECTED_PANELS) {
      const entryRe = new RegExp(
        `(?:^|\\n)\\s*${escapeRe(p)}\\s*:\\s*\\(\\s*\\)\\s*=>\\s*import\\(`
      );
      if (!entryRe.test(body)) {
        fail(`plugins/builtin/index.ts 没有为 ${p} 提供 loadPanel（动态 import）`);
      }
    }
    // 加载表里的 key 不能多出契约外的面板
    for (const m of body.matchAll(/^\s*([A-Za-z0-9_-]+)\s*:/gm)) {
      const id = m[1];
      if (!EXPECTED_PANELS.includes(id)) {
        fail(`plugins/builtin/index.ts 的 PANEL_LOADERS 多出未登记面板 ${id}`);
      }
    }
  }
}

// ── 3. routes.ts 必须由注册表派生 ───────────────────────
const routesSrc = read("src/router/routes.ts");
if (!routesSrc) {
  warn("src/router/routes.ts 不存在，跳过派生检查");
} else {
  if (!/@\/plugins\/(?:builtin|registry)/.test(routesSrc)) {
    fail("routes.ts 未从插件注册表（@/plugins/builtin 或 @/plugins/registry）派生面板清单");
  }
  if (/export\s+type\s+PanelId\s*=\s*["']/.test(routesSrc)) {
    fail("routes.ts 又出现了硬编码的 PanelId 字面量联合类型（应放宽为 string 并由注册表校验）");
  }
}

// ── 4. PanelHost.tsx 不再持有静态面板列表 ───────────────
const hostSrc = read("src/router/PanelHost.tsx");
if (!hostSrc) {
  if (routesSrc) warn("PanelHost.tsx 还不存在，跳过渲染检查");
} else {
  if (/LAZY_PANELS/.test(hostSrc)) {
    fail("PanelHost.tsx 仍包含静态面板表 LAZY_PANELS（应由 registry.loadPanel 动态取）");
  }
  if (/import\s*\(\s*["']@\/(?:components|workspaces)\//.test(hostSrc)) {
    fail("PanelHost.tsx 仍直接静态 import 面板组件（应只通过 registry 的 loadPanel）");
  }
  for (const p of EXPECTED_PANELS) {
    const quoted = new RegExp(`["'\`]${escapeRe(p)}["'\`]`);
    if (quoted.test(hostSrc)) {
      fail(`PanelHost.tsx 仍出现面板 id 字面量 "${p}"（静态面板列表残留）`);
    }
  }
  if (!/loadPanel/.test(hostSrc)) {
    fail("PanelHost.tsx 未通过 registry 的 loadPanel 取面板组件");
  }
  if (!/\b(?:findPanelOwner|getPlugin|listPanelPlugins)\s*\(/.test(hostSrc)) {
    fail("PanelHost.tsx 未调用 registry 查询面板插件（findPanelOwner/getPlugin）");
  }
}

// ── 5. 分类壳（docs/category-shell-contract.md §6）──────
// 侧栏从 6 组替换为「工作 | 娱乐」总功能 + 子功能 + 每子功能 ⚙ 设置；
// 6 组（panel.group）仅作过渡兼容保留，新 UI 不得再消费。
const categoryShellSrc = read("src/lib/category-shell.ts");
if (!categoryShellSrc) {
  fail("src/lib/category-shell.ts 不存在（分类壳纯函数层缺失）");
} else {
  if (!/CATEGORY_SHELL_KEY/.test(categoryShellSrc)) {
    fail("src/lib/category-shell.ts 未定义 CATEGORY_SHELL_KEY");
  }
  for (const fn of ["listTopPanels", "validateScope", "resolveEffectiveScope"]) {
    if (!new RegExp(`export\\s+(?:function|const)\\s+${fn}\\b`).test(categoryShellSrc)) {
      fail(`src/lib/category-shell.ts 未导出 ${fn}`);
    }
  }
}

const sidebarSrc = read("src/components/layout/Sidebar.tsx");
if (!sidebarSrc) {
  fail("src/components/layout/Sidebar.tsx 不存在");
} else {
  if (/SIDEBAR_GROUPS|GROUP_LABEL_KEY/.test(sidebarSrc)) {
    fail("Sidebar.tsx 仍引用旧 6 组（SIDEBAR_GROUPS / GROUP_LABEL_KEY），应只消费分类壳");
  }
  if (!/useCategoryShellStore/.test(sidebarSrc)) {
    fail("Sidebar.tsx 未引用 useCategoryShellStore");
  }
  if (!/category\.work/.test(sidebarSrc) || !/category\.entertain/.test(sidebarSrc)) {
    fail("Sidebar.tsx 缺少总功能文案 category.work / category.entertain");
  }
}

const subfeatureDialogSrc = read("src/components/layout/SubfeatureSettingsDialog.tsx");
if (!subfeatureDialogSrc) {
  fail("src/components/layout/SubfeatureSettingsDialog.tsx 不存在（子功能设置对话框缺失）");
} else if (!/\bsetScope\b/.test(subfeatureDialogSrc)) {
  fail("SubfeatureSettingsDialog.tsx 未调用 setScope");
}

const topbarSrc = read("src/components/layout/Topbar.tsx");
if (!topbarSrc) {
  fail("src/components/layout/Topbar.tsx 不存在");
} else if (/SIDEBAR_GROUPS|GROUP_LABEL_KEY/.test(topbarSrc)) {
  fail("Topbar.tsx 仍引用旧 6 组（SIDEBAR_GROUPS / GROUP_LABEL_KEY），面包屑应走分类壳");
}

if (routesSrc) {
  const buildRoutesMatch = routesSrc.match(/function\s+buildRoutes\b[\s\S]*?\n\}/);
  if (!buildRoutesMatch) {
    fail("routes.ts 找不到 buildRoutes()（无法校验 category / scope 派生）");
  } else {
    if (!/\bcategory\s*:/.test(buildRoutesMatch[0])) {
      fail("routes.ts 的 buildRoutes 未派生 category 字段");
    }
    if (!/\bscope\s*:/.test(buildRoutesMatch[0])) {
      fail("routes.ts 的 buildRoutes 未派生 scope 字段");
    }
  }
}

// ── 输出 ────────────────────────────────────────────────
const line = "─".repeat(56);
console.log(line);
console.log(
  `UI 契约检查：${EXPECTED_PANELS.length} 个面板 / ${EXPECTED_GROUPS.length} 个分组 / 2 总功能（工作 / 娱乐）`
);
console.log("契约源：src/plugins/builtin/panels.json");
console.log(line);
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
