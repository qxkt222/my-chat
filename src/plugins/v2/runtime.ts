// plugins/v2/runtime.ts — v2 `.mychat-plugin` 兼容宿主（旧 user-runtime.ts + usePluginRuntimeStore 语义，0.6.0 新壳适配）。
//
// 语义（03 §5.3 / FC-05 / plugins-ecosystem-contract §2）：
//   · 目录：`<filesRoot>/plugins/<id>/manifest.json` + 入口 ESM（缺省 index.js，≤512,000 字符）；
//   · 扫描只读不写；单个插件坏掉只进 errors，不中断其它；
//   · 启用表 `app_plugins_enabled_v1`（localStorage，`{ [id]: boolean }`）；user 插件**默认停用**；
//   · 启用（热开启）：读入口源码 → 主窗口兼容路径注入 `window.__MYCHAT_PLUGIN_RUNTIME__ = { React, h }`
//     → Blob URL 动态 import（每次新建 blob，天然无缓存）→ 归一 loadPanel/loadSettingsPage → 过滤 commands/tools
//     → 调 `mod.activate(ctx)`（ctx = buildV2HostContext(enforce=true)，storage 读写 localStorage 同名键）；
//   · 失败：status='failed' + error 文案（面板可重试/禁用）；写审计（enable/disable）。
//   · v2 非沙箱（同窗运行，明示风险等级「中」）；新壳不授予 v2 任何 kernel:* 能力（T7）。

import type { PanelDefV3 } from "@/panels/types";
import { createAuditTrail, type PluginAuditTrail } from "../v3/audit";
import { v2HasPanel, v2PanelIdOf, v2ToV3 } from "./adapter";
import { MAX_ENTRY_BYTES, validateUserPluginManifest, type UserPluginManifest } from "./manifest";
import { buildV2HostContext, type V2HostDeps } from "./permissions";
import type {
  PluginCommand,
  PluginHostContext,
  PluginTool,
  StorageLike,
  UserPluginModule,
  V2PluginRecord,
} from "./types";

export const V2_ENABLED_KEY = "app_plugins_enabled_v1";
export const V2_PLUGINS_DIR_NAME = "plugins";

export interface V2ScanStat {
  exists?: boolean;
  isDir: boolean;
  isFile?: boolean;
}

export interface V2ScanFs {
  list(path: string): Promise<string[]>;
  readText(path: string): Promise<string>;
  /**
   * 可选目录判定：给出时扫描只把**目录**当 v2 插件候选（`<pluginsDir>` 下的普通文件，如
   * kernel-plugins 写的 `plugin_state.json`，直接忽略、不报错）。缺省时回退到「路径本身可按文件读出 → 忽略」。
   */
  stat?: (path: string) => Promise<V2ScanStat>;
}

export interface V2ScanEntry {
  id: string;
  dir: string;
  entryPath: string;
  manifest: UserPluginManifest;
  /** 入口源码（扫描时已读出并校验长度）。 */
  source: string;
}

export interface V2ModuleLoadInput {
  pluginId: string;
  entryPath: string;
  source: string;
}

export type V2ModuleLoader = (input: V2ModuleLoadInput) => Promise<UserPluginModule>;

export interface V2RuntimeOptions {
  fs: V2ScanFs;
  /** 插件根目录（`<filesRoot>/plugins`）。 */
  pluginsDir: string;
  /** localStorage 替身（缺省全局 localStorage）。 */
  storage?: StorageLike | null;
  /** 入口模块加载器（缺省：注入运行时全局 + Blob URL import；测试注入桩）。 */
  loadModule?: V2ModuleLoader;
  /** 注入 `window.__MYCHAT_PLUGIN_RUNTIME__`（缺省写全局 window；测试注入收集器）。 */
  installRuntimeGlobal?: (runtime: { React: unknown; h: unknown }) => void;
  react?: unknown;
  /** 宿主能力依赖（notify/navigate/settings/fetchImpl）；storage 由本运行时统一注入。 */
  hostDeps?: Omit<V2HostDeps, "storage">;
  /** 内置/已注册面板 id（冲突拒绝 + scope.panel 校验；缺省取壳的 27 个内置 id）。 */
  registeredPanelIds?: readonly string[];
  audit?: PluginAuditTrail;
  log?: (message: string) => void;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function trimTrailing(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

function normalizeLoader(raw: () => unknown): () => Promise<{ default: unknown }> {
  return async () => {
    const result = await raw();
    if (isRecord(result) && "default" in result) return result as { default: unknown };
    return { default: result };
  };
}

function filterCommands(raw: unknown): PluginCommand[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is PluginCommand =>
      isRecord(item) &&
      typeof item["id"] === "string" &&
      typeof item["title"] === "string" &&
      typeof item["run"] === "function"
  );
}

function filterTools(raw: unknown): PluginTool[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is PluginTool =>
      isRecord(item) &&
      typeof item["name"] === "string" &&
      typeof item["description"] === "string" &&
      typeof item["execute"] === "function"
  );
}

/** 注入 `window.__MYCHAT_PLUGIN_RUNTIME__ = { React, h }`（v2 入口 JS 的宿主运行时全局；主窗口兼容路径）。 */
export function installWindowPluginRuntime(runtime: { React: unknown; h: unknown }): void {
  if (typeof window === "undefined") return;
  (
    window as unknown as { __MYCHAT_PLUGIN_RUNTIME__?: { React: unknown; h: unknown } }
  ).__MYCHAT_PLUGIN_RUNTIME__ = runtime;
}

/** 从入口源码加载 v2 模块：Blob URL → 动态 import → revoke（每次新建 blob，无缓存）。 */
export async function loadV2ModuleFromSource(source: string): Promise<UserPluginModule> {
  const blob = new Blob([source], { type: "text/javascript" });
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

export interface V2EnableResult {
  ok: boolean;
  error?: string;
  record?: V2PluginRecord | undefined;
}

export class V2PluginHost {
  private readonly fs: V2ScanFs;
  private readonly pluginsDir: string;
  private readonly storage: StorageLike | null;
  private readonly loadModule: V2ModuleLoader;
  private readonly installGlobal: (runtime: { React: unknown; h: unknown }) => void;
  private readonly react: unknown;
  private readonly hostDeps: Omit<V2HostDeps, "storage">;
  private readonly registeredPanelIds: readonly string[];
  private readonly audit: PluginAuditTrail;
  private readonly log: (message: string) => void;
  private readonly records = new Map<string, V2PluginRecord>();
  private scanErrors: string[] = [];
  private scanned = false;

  constructor(options: V2RuntimeOptions) {
    this.fs = options.fs;
    this.pluginsDir = trimTrailing(options.pluginsDir);
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.installGlobal = options.installRuntimeGlobal ?? installWindowPluginRuntime;
    this.react = options.react;
    this.hostDeps = options.hostDeps ?? {};
    this.registeredPanelIds = options.registeredPanelIds ?? [];
    this.audit = options.audit ?? createAuditTrail();
    this.log = options.log ?? (() => undefined);
    this.loadModule =
      options.loadModule ??
      ((input) =>
        (async () => {
          await Promise.resolve();
          this.installGlobal({
            React: this.react,
            h: isRecord(this.react) ? this.react["createElement"] : undefined,
          });
          return loadV2ModuleFromSource(input.source);
        })());
  }

  // ── 启用表（localStorage `app_plugins_enabled_v1`）──────────────

  enabledMap(): Record<string, boolean> {
    try {
      const raw = this.storage?.getItem(V2_ENABLED_KEY) ?? null;
      if (raw === null) return {};
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return {};
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "boolean") out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }

  private writeEnabledMap(map: Record<string, boolean>): void {
    try {
      this.storage?.setItem(V2_ENABLED_KEY, JSON.stringify(map));
    } catch {
      // 配额满 / 隐私模式：本次运行内仍生效
    }
  }

  /** user 插件默认停用：只有显式 `true` 才算启用。 */
  isEnabled(id: string): boolean {
    return this.enabledMap()[id] === true;
  }

  // ── 扫描 ─────────────────────────────────────────────────────

  /**
   * `<pluginsDir>/<name>` 是否**不是**目录（普通文件 / stat 不可得或消失）：是 → 调用方静默忽略。
   * 背景（W8 验收 P2-1）：`<filesRoot>/plugins/plugin_state.json` 是 kernel-plugins 写的状态文件，
   * 不是 v2 插件目录；旧逻辑按目录读 `manifest.json` 失败后报「缺少 manifest.json」红条。
   *   · 有 `fs.stat`（host.fs / mockHost 都有）：`isDir === false` → 忽略；stat 抛错（不存在/竞态）→ 忽略；
   *   · 无 `stat`（极简注入 fs）：若路径本身可按文件读出 → 它是普通文件 → 忽略；否则当作目录继续。
   */
  private async isNonDirectoryEntry(dir: string): Promise<boolean> {
    if (this.fs.stat !== undefined) {
      try {
        const st = await this.fs.stat(dir);
        return st.isDir !== true;
      } catch {
        return true;
      }
    }
    try {
      await this.fs.readText(dir);
      return true;
    } catch {
      return false;
    }
  }

  async scan(): Promise<{ entries: V2ScanEntry[]; errors: string[] }> {
    this.scanned = true;
    const errors: string[] = [];
    let names: string[];
    try {
      names = await this.fs.list(this.pluginsDir);
    } catch (err) {
      this.scanErrors = [`无法读取插件目录：${errorMessage(err)}`];
      return { entries: [], errors: this.scanErrors };
    }
    const registered = new Set<string>(this.registeredPanelIds);
    const usedPluginIds = new Set<string>();
    const usedPanelIds = new Set<string>(this.registeredPanelIds);
    const usedShortcuts = new Set<string>();
    const entries: V2ScanEntry[] = [];
    for (const name of [...names].sort()) {
      // 隐藏/临时条目（.staging / .trash / .DS_Store 等）不是插件目录
      if (name.startsWith(".")) continue;
      const dir = `${this.pluginsDir}/${name}`;
      try {
        if (await this.isNonDirectoryEntry(dir)) continue;
        let manifestText: string;
        try {
          manifestText = await this.fs.readText(`${dir}/manifest.json`);
        } catch {
          // v3 插件目录（plugin.json）与其它非 v2 目录：静默跳过（不算 v2 扫描错误）
          let isV3 = false;
          try {
            await this.fs.readText(`${dir}/plugin.json`);
            isV3 = true;
          } catch {
            isV3 = false;
          }
          if (isV3) continue;
          throw new Error("缺少 manifest.json");
        }
        let raw: unknown;
        try {
          raw = JSON.parse(manifestText);
        } catch {
          throw new Error("manifest.json 解析失败");
        }
        const validation = validateUserPluginManifest(raw, {
          registeredPanelIds: [...registered],
          usedPanelIds: [...usedPanelIds],
          usedShortcuts: [...usedShortcuts],
        });
        if (!validation.ok) {
          const codeSuffix = validation.code === "SCHEMA_TOO_NEW" ? "[SCHEMA_TOO_NEW] " : "";
          throw new Error(`${codeSuffix}${validation.errors.join("；")}`);
        }
        const manifest = validation.manifest;
        const panelId = v2PanelIdOf(manifest);
        if (
          usedPluginIds.has(manifest.id) ||
          usedPluginIds.has(panelId) ||
          usedPanelIds.has(panelId)
        ) {
          throw new Error(`插件 id 重复或冲突：${manifest.id}`);
        }
        let source: string;
        try {
          source = await this.fs.readText(`${dir}/${manifest.entry}`);
        } catch {
          throw new Error(`缺少入口文件：${manifest.entry}`);
        }
        if (source.length === 0) throw new Error(`入口文件为空：${manifest.entry}`);
        if (source.length > MAX_ENTRY_BYTES)
          throw new Error(`入口文件超过 512KB：${manifest.entry}`);
        usedPluginIds.add(manifest.id);
        usedPanelIds.add(panelId);
        registered.add(panelId);
        if (manifest.panel?.shortcut !== undefined) usedShortcuts.add(manifest.panel.shortcut);
        entries.push({
          id: manifest.id,
          dir,
          entryPath: `${dir}/${manifest.entry}`,
          manifest,
          source,
        });
      } catch (err) {
        errors.push(`${name}: ${errorMessage(err)}`);
      }
    }
    // 记录（保留已有运行时状态；新条目默认 idle）
    const seen = new Set<string>();
    for (const entry of entries) {
      seen.add(entry.id);
      const existing = this.records.get(entry.id);
      if (existing !== undefined) {
        existing.manifest = entry.manifest;
        existing.dir = entry.dir;
        existing.entryPath = entry.entryPath;
      } else {
        this.records.set(entry.id, {
          source: "user",
          manifest: entry.manifest,
          dir: entry.dir,
          entryPath: entry.entryPath,
          status: "idle",
        });
      }
    }
    for (const id of [...this.records.keys()]) {
      if (!seen.has(id)) this.records.delete(id);
    }
    this.scanErrors = errors;
    return { entries, errors };
  }

  /** 最近一次扫描的错误（不含运行期激活错误）。 */
  lastScanErrors(): string[] {
    return [...this.scanErrors];
  }

  /** 全部已扫描到的 v2 插件记录（按 id 排序）。 */
  list(): V2PluginRecord[] {
    return [...this.records.values()].sort((a, b) => (a.manifest.id < b.manifest.id ? -1 : 1));
  }

  get(id: string): V2PluginRecord | undefined {
    return this.records.get(id);
  }

  /** 组装某插件的 v2 宿主上下文（enforce=true；storage 注入了 localStorage 替身）。 */
  contextFor(id: string): PluginHostContext {
    const record = this.records.get(id);
    if (record === undefined) throw new Error(`v2 插件不存在：${id}`);
    return buildV2HostContext(
      record.manifest,
      { ...this.hostDeps, storage: this.storage },
      { enforce: true }
    );
  }

  // ── 启用 / 停用 / 激活 ───────────────────────────────────────

  /** 启用（热开启）：写启用表 → 加载入口模块 → activate(ctx)。失败记 failed + 恢复启用表。 */
  async enable(id: string): Promise<V2EnableResult> {
    if (!this.scanned) await this.scan();
    const record = this.records.get(id);
    const errors = this.lastScanErrors();
    if (record === undefined) {
      const hint = errors.find((e) => e.startsWith(`${id}:`));
      const error = hint ?? `v2 插件不存在：${id}`;
      this.audit.record({
        pluginId: id,
        action: "enable",
        detail: { ok: false, error },
        actor: "user",
      });
      return { ok: false, error };
    }
    record.status = "loading";
    record.error = undefined;
    try {
      await this.activate(id);
      const map = this.enabledMap();
      map[id] = true;
      this.writeEnabledMap(map);
      this.audit.record({
        pluginId: id,
        action: "enable",
        detail: { half: "ui", source: "user-v2" },
        actor: "user",
      });
      return { ok: true, record: this.records.get(id) };
    } catch (err) {
      const error = errorMessage(err);
      record.status = "failed";
      record.error = error;
      this.log(`v2 plugin ${id} enable failed: ${error}`);
      this.audit.record({
        pluginId: id,
        action: "enable",
        detail: { ok: false, error },
        actor: "user",
      });
      return { ok: false, error, record };
    }
  }

  /** 停用：清启用表，状态回 idle（保留已加载模块，重启用会重新加载）。 */
  disable(id: string): V2EnableResult {
    const record = this.records.get(id);
    const map = this.enabledMap();
    delete map[id];
    this.writeEnabledMap(map);
    if (record !== undefined) {
      record.status = "idle";
      record.error = undefined;
    }
    this.audit.record({
      pluginId: id,
      action: "disable",
      detail: { half: "ui", source: "user-v2" },
      actor: "user",
    });
    return record !== undefined
      ? { ok: true, record }
      : { ok: false, error: `v2 插件不存在：${id}` };
  }

  /** 加载入口模块并激活（不做启用表写入；enable() 内调用）。 */
  async activate(id: string): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined) throw new Error(`v2 插件不存在：${id}`);
    const source = await this.fs.readText(record.entryPath);
    if (source.length === 0) throw new Error("插件入口文件为空");
    if (source.length > MAX_ENTRY_BYTES) throw new Error("插件入口文件超过 512KB");
    const mod = await this.loadModule({ pluginId: id, entryPath: record.entryPath, source });
    if (isRecord(mod)) {
      const loadPanel = mod["loadPanel"];
      if (typeof loadPanel === "function") {
        record.loadPanel = normalizeLoader(
          loadPanel as () => unknown
        ) as V2PluginRecord["loadPanel"];
      }
      const loadSettingsPage = mod["loadSettingsPage"];
      if (typeof loadSettingsPage === "function") {
        record.loadSettingsPage = normalizeLoader(
          loadSettingsPage as () => unknown
        ) as V2PluginRecord["loadSettingsPage"];
      }
      const commands = filterCommands(mod["commands"]);
      if (commands !== undefined) record.commands = commands;
      const tools = filterTools(mod["tools"]);
      if (tools !== undefined) record.tools = tools;
      const activate = mod["activate"];
      if (typeof activate === "function") {
        await (activate as (ctx: PluginHostContext) => unknown).call(mod, this.contextFor(id));
      }
    }
    record.status = "active";
    record.error = undefined;
  }

  /** 已启用且激活成功、带面板贡献的 v2 插件 → PanelDefV3 列表（供壳注册；不授予 kernel:*）。 */
  panelDefs(): PanelDefV3[] {
    const out: PanelDefV3[] = [];
    for (const record of this.list()) {
      if (!this.isEnabled(record.manifest.id)) continue;
      if (record.status !== "active") continue;
      if (!v2HasPanel(record.manifest)) continue;
      if (record.loadPanel === undefined) continue;
      out.push(v2ToV3(record.manifest));
    }
    return out;
  }
}
