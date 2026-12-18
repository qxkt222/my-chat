// plugins/wizard-template.ts — 新建插件向导的纯函数模板（契约 §6.4）
//
// 输入 WizardInput → 输出：
//   · manifest（schemaVersion 2，entry "index.js"；不写 commands/tools，入口 JS 导出）
//   · 入口 ESM 源码（用宿主注入的 window.__MYCHAT_PLUGIN_RUNTIME__，零打包依赖）
// 纯函数，不 import fs / registry / React 组件，便于单测。

import type { PluginManifestV2, PluginScope, TopCategory } from "./types";

export interface WizardInput {
  id: string;
  name: string;
  description: string;
  category: TopCategory;
  scopeLevel: "global" | "top" | "panel";
  top: TopCategory;
  panel: string;
  withPanel: boolean;
  withSettingsPage: boolean;
  withCommand: boolean;
  withTool: boolean;
  permissions: string[];
}

export type WizardManifest = PluginManifestV2 & { entry: string };

/** 向导生成的 id 规则：小写字母/数字开头，仅含 [a-z0-9._-]，最长 64。 */
const WIZARD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** 常见 i18n 错误 key（返回给 UI 直接 t()）。 */
export const WIZARD_ERROR_KEYS = {
  idInvalid: "plugins.wizard.idInvalid",
  nameRequired: "plugins.wizard.nameRequired",
  nameTooLong: "plugins.wizard.nameTooLong",
  descTooLong: "plugins.wizard.descTooLong",
  panelRequired: "plugins.wizard.panelRequired",
} as const;

/** 与 manifest 校验上限对齐（src/plugins/manifest.ts MANIFEST_LIMITS）。 */
export const WIZARD_NAME_MAX = 80;
export const WIZARD_DESCRIPTION_MAX = 500;

/**
 * 归一化插件 id：小写；非 [a-z0-9._-] → "-"；合并连续 "-"；去首尾 "-"；截 64。
 */
export function sanitizeWizardId(raw: string): string {
  const lowered = String(raw ?? "").toLowerCase();
  const replaced = lowered.replace(/[^a-z0-9._-]+/g, "-");
  const collapsed = replaced.replace(/-+/g, "-");
  const trimmed = collapsed.replace(/^-+/, "").replace(/-+$/, "");
  return trimmed.slice(0, 64).replace(/-+$/, "");
}

/** 校验向导输入，返回错误 key 数组（空数组 = 通过）。 */
export function validateWizardInput(input: WizardInput): string[] {
  const errors: string[] = [];
  if (!WIZARD_ID_RE.test(input.id)) {
    errors.push(WIZARD_ERROR_KEYS.idInvalid);
  }
  const nameLen = input.name.trim().length;
  if (nameLen === 0) {
    errors.push(WIZARD_ERROR_KEYS.nameRequired);
  } else if (nameLen > WIZARD_NAME_MAX) {
    errors.push(WIZARD_ERROR_KEYS.nameTooLong);
  }
  if (input.description.trim().length > WIZARD_DESCRIPTION_MAX) {
    errors.push(WIZARD_ERROR_KEYS.descTooLong);
  }
  if (input.scopeLevel === "panel" && input.panel.trim().length === 0) {
    errors.push(WIZARD_ERROR_KEYS.panelRequired);
  }
  return errors;
}

/**
 * 由输入构建用户插件 manifest：
 * - schemaVersion 2、version "1.0.0"、entry "index.js"；
 * - scope 按 scopeLevel 组合；
 * - panel 仅 withPanel 时给 `{ group: "工具" }`（不写 labelKey，展示用 manifest.name）；
 * - settingsPage 仅 withSettingsPage 时给 `{}`（字段全可选）；
 * - 不写 commands / tools（由入口 JS 导出）；
 * - permissions 空则省略；undefined 字段不写出。
 */
export function buildWizardManifest(input: WizardInput): WizardManifest {
  const id = sanitizeWizardId(input.id);
  const name = input.name.trim();
  const description = input.description.trim();

  let scope: PluginScope;
  if (input.scopeLevel === "global") {
    scope = { level: "global" };
  } else if (input.scopeLevel === "panel") {
    scope = { level: "panel", top: input.top, panel: input.panel.trim() };
  } else {
    scope = { level: "top", top: input.top };
  }

  const permissions = [
    ...new Set(input.permissions.filter((p): p is string => typeof p === "string" && p.length > 0)),
  ];

  const manifest: WizardManifest = {
    schemaVersion: 2,
    id,
    name,
    version: "1.0.0",
    category: input.category,
    scope,
    entry: "index.js",
    ...(description.length > 0 ? { description } : {}),
    ...(input.withPanel ? { panel: { group: "工具" as const } } : {}),
    ...(input.withSettingsPage ? { settingsPage: {} } : {}),
    ...(permissions.length > 0 ? { permissions } : {}),
  };
  return manifest;
}

/** 把字符串编码成安全的 JS 双引号字面量（引号、反斜杠、换行等全部转义）。 */
function jsString(value: string): string {
  return JSON.stringify(value);
}

/**
 * 生成入口 ESM 源码（index.js）：始终注入 rt；按开关追加 loadPanel /
 * loadSettingsPage / commands / tools。字符串统一走 JSON.stringify 转义。
 */
export function buildWizardEntry(input: WizardInput): string {
  const name = input.name.trim();
  const nameLiteral = jsString(name);
  const parts: string[] = [];

  parts.push(
    [
      `// ${name.replace(/[\r\n\u2028\u2029]+/g, " ")} — 由 MyChat 新建插件向导生成`,
      `// 宿主运行时：window.__MYCHAT_PLUGIN_RUNTIME__ = { React, h }`,
      `const rt = window.__MYCHAT_PLUGIN_RUNTIME__;`,
    ].join("\n")
  );

  if (input.withPanel) {
    parts.push(
      [
        `export async function loadPanel() {`,
        `  const { React, h } = window.__MYCHAT_PLUGIN_RUNTIME__;`,
        `  function Panel() {`,
        `    return h("div", { style: { padding: 16 } }, ${nameLiteral});`,
        `  }`,
        `  return { default: Panel };`,
        `}`,
      ].join("\n")
    );
  }

  if (input.withSettingsPage) {
    parts.push(
      [
        `export async function loadSettingsPage() {`,
        `  const { h } = window.__MYCHAT_PLUGIN_RUNTIME__;`,
        `  function SettingsPage() {`,
        `    return h("div", { style: { padding: 16 } }, ${jsString(`${name} · 设置页`)});`,
        `  }`,
        `  return { default: SettingsPage };`,
        `}`,
      ].join("\n")
    );
  }

  if (input.withCommand) {
    parts.push(
      [
        `export const commands = [`,
        `  {`,
        `    id: "hello",`,
        `    title: ${nameLiteral},`,
        `    run(ctx) {`,
        `      ctx.notify(${jsString(`Hello from ${name}`)});`,
        `    },`,
        `  },`,
        `];`,
      ].join("\n")
    );
  }

  if (input.withTool) {
    parts.push(
      [
        `export const tools = [`,
        `  {`,
        `    name: "echo",`,
        `    description: "Echo the given text",`,
        `    parameters: {`,
        `      type: "object",`,
        `      properties: { text: { type: "string" } },`,
        `    },`,
        `    async execute(args) {`,
        `      return String((args && args.text) || "");`,
        `    },`,
        `  },`,
        `];`,
      ].join("\n")
    );
  }

  // 「始终」保留 rt 绑定（即使没选任何扩展点）：与契约一致，也便于用户后续手改。
  return `${parts.join("\n\n")}\n`;
}
