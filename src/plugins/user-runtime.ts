// plugins/user-runtime.ts — user 外部插件：manifest 校验、目录扫描、注册、入口模块加载（契约 §2）
//
// 目录：<app_data>/plugins/<id>/manifest.json + 入口 ESM（缺省 index.js）。
// - 扫描只读不写；目录不存在时尝试 createDir 再列；单个插件失败只进 errors，不中断。
// - 注册为 BuiltinPlugin（source: "user"），activate 在热/冷开启时由 store 调 importEntry 触发：
//   动态 import 入口模块 → 填充 loaders/commands/tools → 调模块 activate(ctx)。
// - 本模块不 import routes（避免 routes → registry → store → user-runtime → routes 循环）；
//   registeredPanelIds 由调用方传入。

import React from "react";
import type { ComponentType } from "react";
import { validatePluginManifest } from "./manifest";
import { getPlugin, listPlugins, registerBuiltin, unregisterPlugin } from "./registry";
import type {
  BuiltinPlugin,
  PluginCommand,
  PluginHostContext,
  PluginManifestV2,
  PluginTool,
} from "./types";
import { createDir, getAppDir, listDir, readFile } from "@/lib/ipc/fs";
import { logDiag } from "@/lib/ipc/diag";

export const PLUGINS_DIR_NAME = "plugins";
export const USER_PLUGIN_ENTRY_DEFAULT = "index.js";

/** 入口 JS 大小上限（字符数）。 */
const MAX_ENTRY_BYTES = 512_000;
const ENTRY_RE = /^[A-Za-z0-9._-]{1,64}\.m?js$/;

declare global {
  interface Window {
    /** 插件入口 JS 可用的宿主运行时（不打包 React 时用 `window.__MYCHAT_PLUGIN_RUNTIME__`）。 */
    __MYCHAT_PLUGIN_RUNTIME__?: {
      React: typeof React;
      h: typeof React.createElement;
    };
  }
}

export type UserPluginManifest = PluginManifestV2 & { entry: string };

export interface UserPluginScanEntry {
  id: string;
  dir: string;
  manifest: UserPluginManifest;
  entryPath: string;
}

export interface UserPluginModule {
  /** 返回组件（或 `{ default: ComponentType }`）。 */
  loadPanel?: () => unknown | Promise<unknown>;
  loadSettingsPage?: () => unknown | Promise<unknown>;
  commands?: PluginCommand[];
  tools?: PluginTool[];
  activate?: (ctx: PluginHostContext) => void | Promise<void>;
}

export interface UserPluginValidateOptions {
  registeredPanelIds?: string[];
  usedPanelIds?: string[];
  usedShortcuts?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function safeLogDiag(message: string): void {
  try {
    logDiag(message);
  } catch {
    // 诊断通道自身失败：忽略
  }
}

/**
 * 全部内置插件占用的 id：plugin id 与 panel id（panel.id 缺省 = plugin.id）。
 * 从注册表读取而非 import routes/builtin，避免循环依赖；user 插件不得命中这些 id。
 */
function builtinIdSets(): { pluginIds: Set<string>; panelIds: Set<string> } {
  const pluginIds = new Set<string>();
  const panelIds = new Set<string>();
  for (const plugin of listPlugins()) {
    if ((plugin.source ?? "builtin") !== "builtin") continue;
    pluginIds.add(plugin.manifest.id);
    panelIds.add(plugin.manifest.panel?.id ?? plugin.manifest.id);
  }
  return { pluginIds, panelIds };
}

function pluginsDirOf(appDir: string): string {
  const base = appDir.replace(/[\\/]+$/, "");
  return `${base}/${PLUGINS_DIR_NAME}`;
}

// ── manifest 校验 ────────────────────────────────────────

/**
 * 校验用户插件 manifest：先走通用 v2 校验，再附加 user 插件约束
 * （入口文件名安全、不得在 manifest 里写 commands/tools、不支持快捷键）。
 */
export function validateUserPluginManifest(
  raw: unknown,
  opts?: UserPluginValidateOptions
): { ok: true; manifest: UserPluginManifest } | { ok: false; errors: string[] } {
  const base = validatePluginManifest(raw, opts);
  if (!base.ok) return { ok: false, errors: base.errors };
  if (!isRecord(raw)) return { ok: false, errors: ["manifest 必须是对象"] };

  const errors: string[] = [];

  if (Array.isArray(raw["commands"]) || Array.isArray(raw["tools"])) {
    errors.push("用户插件 manifest 不得包含 commands/tools，请在入口 JS 中导出");
  }

  const rawEntry = raw["entry"];
  if (rawEntry !== undefined && rawEntry !== null) {
    if (typeof rawEntry !== "string" || !ENTRY_RE.test(rawEntry)) {
      errors.push("entry 必须是安全的 .js 文件名");
    }
  }

  const rawPanel = raw["panel"];
  if (isRecord(rawPanel)) {
    const shortcut = rawPanel["shortcut"];
    if (shortcut !== undefined && shortcut !== null) {
      errors.push("用户插件不支持快捷键");
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const entry =
    typeof rawEntry === "string" && rawEntry.length > 0 ? rawEntry : USER_PLUGIN_ENTRY_DEFAULT;
  return { ok: true, manifest: { ...base.manifest, entry } };
}

// ── 目录扫描 ─────────────────────────────────────────────

/**
 * 扫描 <app_data>/plugins/<name>/。目录不存在时尝试 createDir 再列；
 * 单个目录失败（manifest 坏 / 校验失败 / 缺入口 / 入口超限）只进 errors。
 */
export async function scanUserPlugins(opts?: {
  registeredPanelIds?: string[];
}): Promise<{ entries: UserPluginScanEntry[]; errors: string[] }> {
  let appDir: string;
  try {
    appDir = await getAppDir();
  } catch (err) {
    return { entries: [], errors: [`无法获取应用目录：${errorMessage(err)}`] };
  }
  const pluginsDir = pluginsDirOf(appDir);

  let names: string[];
  try {
    names = await listDir(pluginsDir);
  } catch {
    try {
      await createDir(pluginsDir);
      names = await listDir(pluginsDir);
    } catch (err) {
      return { entries: [], errors: [`无法读取插件目录：${errorMessage(err)}`] };
    }
  }

  const registeredIds = new Set<string>(opts?.registeredPanelIds ?? []);
  const builtin = builtinIdSets();
  const usedPanelIds = new Set<string>(builtin.panelIds);
  const usedShortcuts = new Set<string>();
  const usedPluginIds = new Set<string>(builtin.pluginIds);
  const entries: UserPluginScanEntry[] = [];
  const errors: string[] = [];

  for (const name of [...names].sort()) {
    if (name.startsWith(".")) continue;
    const dir = `${pluginsDir}/${name}`;
    try {
      const manifestText = await readFile(`${dir}/manifest.json`);
      let raw: unknown;
      try {
        raw = JSON.parse(manifestText);
      } catch {
        throw new Error("manifest.json 解析失败");
      }
      const validation = validateUserPluginManifest(raw, {
        registeredPanelIds: [...registeredIds],
        usedPanelIds: [...usedPanelIds],
        usedShortcuts: [...usedShortcuts],
      });
      if (!validation.ok) {
        throw new Error(validation.errors.join("；"));
      }
      const manifest = validation.manifest;
      const panelId = manifest.panel?.id ?? manifest.id;
      if (
        builtin.pluginIds.has(manifest.id) ||
        builtin.panelIds.has(manifest.id) ||
        builtin.panelIds.has(panelId)
      ) {
        throw new Error(`插件 id 与内置插件冲突：${manifest.id}`);
      }
      if (usedPluginIds.has(manifest.id) || usedPluginIds.has(panelId)) {
        throw new Error(`插件 id 重复：${manifest.id}`);
      }
      if (usedPanelIds.has(manifest.id) || usedPanelIds.has(panelId)) {
        throw new Error(`panel.id 已被占用：${panelId}`);
      }
      const entryPath = `${dir}/${manifest.entry}`;
      let code: string;
      try {
        code = await readFile(entryPath);
      } catch {
        throw new Error(`缺少入口文件：${manifest.entry}`);
      }
      if (code.length === 0) {
        throw new Error(`入口文件为空：${manifest.entry}`);
      }
      if (code.length > MAX_ENTRY_BYTES) {
        throw new Error(`入口文件超过 512KB：${manifest.entry}`);
      }

      usedPluginIds.add(manifest.id);
      registeredIds.add(panelId);
      usedPanelIds.add(panelId);
      if (manifest.panel?.shortcut !== undefined) {
        usedShortcuts.add(manifest.panel.shortcut);
      }
      entries.push({ id: manifest.id, dir, manifest, entryPath });
    } catch (err) {
      errors.push(`${name}: ${errorMessage(err)}`);
    }
  }

  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { entries, errors };
}

// ── 入口模块加载 ─────────────────────────────────────────

let userModuleLoaderForTests: ((entryPath: string) => Promise<UserPluginModule>) | null = null;

/** 仅测试用：注入入口模块加载器；传 null 恢复默认（Blob URL import）。 */
export function __setUserModuleLoaderForTests(
  fn: ((entryPath: string) => Promise<UserPluginModule>) | null
): void {
  userModuleLoaderForTests = fn;
}

/**
 * 读取入口源码 → Blob URL → 动态 import（每次新建 blob，天然无缓存）→ revoke。
 * 导入前确保 window.__MYCHAT_PLUGIN_RUNTIME__ 已注入 React 与 h。
 */
export async function loadUserModule(entryPath: string): Promise<UserPluginModule> {
  if (userModuleLoaderForTests !== null) {
    return await userModuleLoaderForTests(entryPath);
  }
  const code = await readFile(entryPath);
  if (code.length === 0) throw new Error("插件入口文件为空");
  if (code.length > MAX_ENTRY_BYTES) throw new Error("插件入口文件超过 512KB");
  if (typeof window !== "undefined") {
    window.__MYCHAT_PLUGIN_RUNTIME__ = { React, h: React.createElement };
  }
  const blob = new Blob([code], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    const mod: unknown = await import(/* @vite-ignore */ url);
    return mod as UserPluginModule;
  } finally {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // revoke 失败无影响
    }
  }
}

// ── 注册 / 反注册 / 重新扫描 ─────────────────────────────

type RawLoader = () => unknown | Promise<unknown>;

/** 包装 loader：把裸组件返回值规范成 `{ default: ComponentType }`。 */
function normalizeLoader(raw: RawLoader): () => Promise<{ default: ComponentType }> {
  return async () => {
    const result = await raw();
    if (result !== null && typeof result === "object" && "default" in result) {
      return result as { default: ComponentType };
    }
    return { default: result as ComponentType };
  };
}

/**
 * 入口模块导出命令的形状过滤：必须为数组；每项需 id/title 字符串且 run 函数。
 * 不合规项丢弃并记诊断；导出为 undefined 时返回 undefined（不挂运行时字段）。
 */
function filterCommands(raw: unknown, pluginId: string): PluginCommand[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    safeLogDiag(`user plugin ${pluginId}: commands 导出不是数组，已忽略`);
    return [];
  }
  const out: PluginCommand[] = [];
  raw.forEach((item, index) => {
    if (
      isRecord(item) &&
      typeof item["id"] === "string" &&
      typeof item["title"] === "string" &&
      typeof item["run"] === "function"
    ) {
      out.push(item as unknown as PluginCommand);
    } else {
      safeLogDiag(`user plugin ${pluginId}: commands[${index}] 形状非法，已过滤`);
    }
  });
  return out.length === raw.length ? (raw as PluginCommand[]) : out;
}

/**
 * 入口模块导出工具的形状过滤：必须为数组；每项需 name/description 字符串且 execute 函数。
 * 不合规项丢弃并记诊断；导出为 undefined 时返回 undefined（不挂运行时字段）。
 */
function filterTools(raw: unknown, pluginId: string): PluginTool[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    safeLogDiag(`user plugin ${pluginId}: tools 导出不是数组，已忽略`);
    return [];
  }
  const out: PluginTool[] = [];
  raw.forEach((item, index) => {
    if (
      isRecord(item) &&
      typeof item["name"] === "string" &&
      typeof item["description"] === "string" &&
      typeof item["execute"] === "function"
    ) {
      out.push(item as unknown as PluginTool);
    } else {
      safeLogDiag(`user plugin ${pluginId}: tools[${index}] 形状非法，已过滤`);
    }
  });
  return out.length === raw.length ? (raw as PluginTool[]) : out;
}

/**
 * 注册扫描到的 user 插件并挂 activate。
 * 保护内置：registry 中已存在同 id 且来源为 builtin（含缺省）时跳过，不 replace；
 * 仅允许覆盖同 source=user 的 id。返回实际注册/跳过的 id 列表。
 */
export function registerUserPlugins(entries: UserPluginScanEntry[]): {
  registered: string[];
  skipped: string[];
} {
  const registered: string[] = [];
  const skipped: string[] = [];
  for (const entry of entries) {
    const id = entry.manifest.id;
    const existing = getPlugin(id);
    if (existing && (existing.source ?? "builtin") === "builtin") {
      skipped.push(id);
      safeLogDiag(`user plugin ${id}: 与内置插件 id 冲突，已跳过注册`);
      continue;
    }
    const manifest: PluginManifestV2 = { ...entry.manifest };
    delete manifest.commands;
    delete manifest.tools;
    const entryPath = entry.entryPath;

    const plugin: BuiltinPlugin = {
      source: "user",
      manifest,
      activate: async () => {
        const mod = await loadUserModule(entryPath);
        if (typeof mod.loadPanel === "function") {
          plugin.loadPanel = normalizeLoader(mod.loadPanel);
        }
        if (typeof mod.loadSettingsPage === "function") {
          plugin.loadSettingsPage = normalizeLoader(mod.loadSettingsPage);
        }
        const commands = filterCommands(mod.commands, manifest.id);
        if (commands !== undefined) plugin.commands = commands;
        else delete plugin.commands;
        const tools = filterTools(mod.tools, manifest.id);
        if (tools !== undefined) plugin.tools = tools;
        else delete plugin.tools;
        if (typeof mod.activate === "function") {
          // 动态 import：permissions → routes → store → user-runtime，静态 import 会成环。
          const { buildPluginHostContext } = await import("./permissions");
          await mod.activate(buildPluginHostContext(plugin.manifest, { enforce: true }));
        }
      },
    };
    registerBuiltin(plugin, { replace: true });
    registered.push(id);
  }
  return { registered, skipped };
}

/** 反注册全部 user 插件（保留内置）。 */
export function unregisterUserPlugins(): void {
  for (const plugin of listPlugins()) {
    if (plugin.source === "user") {
      unregisterPlugin(plugin.manifest.id);
    }
  }
}

/** 反注册旧 user 插件 → 重新扫描 → 注册；返回新注册数量与扫描错误。 */
export async function rescanUserPlugins(opts?: {
  registeredPanelIds?: string[];
}): Promise<{ count: number; errors: string[] }> {
  unregisterUserPlugins();
  const scan = await scanUserPlugins(opts);
  registerUserPlugins(scan.entries);
  return { count: scan.entries.length, errors: scan.errors };
}
