// legacy-plugins/pipeline.ts — legacy v1 前端管线 + slash 注册（移植自 9ebddc2 src/plugin/PluginHost.ts +
// src/plugin/commands.ts + usePluginStore 的启停/安装语义，0.6.0 新壳适配）。
//
// 契约（03 §5.5 / FC-05）：
//   · 解释器在**前端管线**执行：`executeBeforeSend` 在提交前改写用户输入，`executeAfterResponse` 对最终消息做展示层
//     变换（不改日志），`executeCommand` 分发 `/命令`；内核不重复实现 legacy v1。
//   · 持久化键沿用旧名（迁移后不删旧键，R20）：`plugin_enabled`（启用 id 数组 JSON）、`plugin_records_v1`
//     （声明式已装记录）、`plugin_deleted_ids_v1`（墓碑）、`plugin_http_grants_v1`（见 http.ts）。
//   · 单个插件 hook 抛错只影响该插件（记日志后继续下一个）；命令返回 `null` 表示「不是我的命令」。
//   · slash 注册表：`slashCommands()` = 已启用插件的 `commands`（内置 8 条 + 声明式 commands 派生）。
//   · storage 可注入（测试用内存实现；缺省全局 localStorage）。

import { executeHttp, type ExecuteHttpOptions, type HttpExecutionResult } from "./http";
import { createBuiltinLegacyPlugins } from "./builtin";
import {
  createDeclarativePlugin,
  declarativeSlashCommands,
  derivePluginCapabilities,
} from "./interpreter";
import {
  parsePluginJson,
  toPluginRecord,
  validatePluginManifest,
  type PluginRecord,
} from "./schema";
import type {
  ChatPlugin,
  ConversationMessage,
  LegacyCapabilityBridge,
  PluginContext,
  SlashCommandInfo,
} from "./types";
import type { StorageLike } from "@/plugins/v2/types";

export const LEGACY_ENABLED_KEY = "plugin_enabled";
export const LEGACY_RECORDS_KEY = "plugin_records_v1";
export const LEGACY_TOMBSTONES_KEY = "plugin_deleted_ids_v1";

export interface LegacyHostDeps {
  bridge: LegacyCapabilityBridge;
  /** localStorage 替身（缺省全局 localStorage）。 */
  storage?: StorageLike | null;
  /** 初始插件集合（缺省：8 个内置 legacy 插件）。 */
  plugins?: ChatPlugin[];
  notify?: (message: string) => void;
  getConversationMessages?: () => ConversationMessage[];
  log?: (message: string) => void;
}

export type LegacyInstallResult =
  | { ok: true; id: string; replaced: boolean }
  | { ok: false; errors: string[]; code?: "SCHEMA_TOO_NEW" };

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export class LegacyPluginHost {
  private readonly bridge: LegacyCapabilityBridge;
  private readonly store: StorageLike | null;
  private readonly plugins = new Map<string, ChatPlugin>();
  private readonly notifyFn: ((message: string) => void) | undefined;
  private readonly getMessages: () => ConversationMessage[];
  private readonly log: (message: string) => void;

  constructor(deps: LegacyHostDeps) {
    this.bridge = deps.bridge;
    this.store = deps.storage === undefined ? defaultStorage() : deps.storage;
    this.notifyFn = deps.notify;
    this.getMessages = deps.getConversationMessages ?? (() => []);
    this.log = deps.log ?? (() => undefined);
    const initial = deps.plugins ?? createBuiltinLegacyPlugins();
    for (const plugin of initial) this.plugins.set(plugin.manifest.id, plugin);
    // 已安装的声明式插件（localStorage `plugin_records_v1`）
    for (const record of this.readRecords()) {
      if (this.plugins.has(record.id)) continue; // 内置 id 保留给代码插件，禁止被覆盖
      const plugin = createDeclarativePlugin(record);
      this.plugins.set(record.id, plugin);
    }
    this.syncEnabledFlags();
  }

  // ── 启停表（localStorage `plugin_enabled`：启用 id 数组）────────────

  private readEnabled(): Set<string> {
    try {
      const raw = this.store?.getItem(LEGACY_ENABLED_KEY) ?? null;
      const parsed: unknown = raw === null ? [] : JSON.parse(raw);
      return new Set(
        Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
      );
    } catch {
      return new Set();
    }
  }

  private writeEnabled(ids: Set<string>): void {
    try {
      this.store?.setItem(LEGACY_ENABLED_KEY, JSON.stringify([...ids]));
    } catch {
      // 配额满 / 隐私模式：本次运行内仍生效
    }
  }

  private syncEnabledFlags(): void {
    const enabled = this.readEnabled();
    for (const plugin of this.plugins.values()) {
      plugin.enabled = enabled.has(plugin.manifest.id);
    }
  }

  enabledIds(): string[] {
    return [...this.readEnabled()];
  }

  isEnabled(id: string): boolean {
    const plugin = this.plugins.get(id);
    if (plugin === undefined) return false;
    return this.readEnabled().has(id) || plugin.enabled;
  }

  /** 启停（未知 id 返回 false）。 */
  setEnabled(id: string, enabled: boolean): boolean {
    const plugin = this.plugins.get(id);
    if (plugin === undefined) return false;
    const ids = this.readEnabled();
    if (enabled) ids.add(id);
    else ids.delete(id);
    this.writeEnabled(ids);
    plugin.enabled = enabled;
    if (enabled) {
      try {
        plugin.hooks.onActivate?.(this.context(id));
      } catch (err) {
        this.log(`legacy plugin ${id} onActivate failed: ${String(err)}`);
      }
    } else {
      try {
        plugin.hooks.onDeactivate?.();
      } catch (err) {
        this.log(`legacy plugin ${id} onDeactivate failed: ${String(err)}`);
      }
    }
    return true;
  }

  // ── 列表 / 元数据 ─────────────────────────────────────────────

  list(): ChatPlugin[] {
    this.syncEnabledFlags();
    return [...this.plugins.values()].map((plugin) => ({
      ...plugin,
      capabilities: derivePluginCapabilities(plugin),
    }));
  }

  get(id: string): ChatPlugin | undefined {
    return this.plugins.get(id);
  }

  /** 已启用插件的 slash 命令（`/` 提示条）。 */
  slashCommands(): SlashCommandInfo[] {
    this.syncEnabledFlags();
    const out: SlashCommandInfo[] = [];
    for (const plugin of this.plugins.values()) {
      if (!plugin.enabled) continue;
      const cmds =
        plugin.commands ??
        (plugin.declarative !== undefined ? declarativeSlashCommands(plugin.declarative) : []);
      for (const cmd of cmds) out.push({ ...cmd, plugin: plugin.manifest.name });
    }
    return out;
  }

  // ── 管线 ─────────────────────────────────────────────────────

  private context(pluginId: string): PluginContext {
    return {
      pluginId,
      notify: (msg: string) => {
        this.notifyFn?.(msg);
      },
      getConversationMessages: () => this.getMessages(),
    };
  }

  private runSafely(pluginId: string, hook: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log(`legacy plugin ${pluginId} ${hook} failed: ${String(err)}`);
    }
  }

  /** 发送前管线：按注册顺序依次执行已启用插件的 beforeSend。 */
  executeBeforeSend(content: string): string {
    this.syncEnabledFlags();
    let result = content;
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks.beforeSend;
      if (!plugin.enabled || !hook) continue;
      this.runSafely(plugin.manifest.id, "beforeSend", () => {
        result = hook(result, this.context(plugin.manifest.id));
      });
    }
    return result;
  }

  /** 回复展示层管线：已启用插件的 afterResponse（不改日志）。 */
  executeAfterResponse(content: string): string {
    this.syncEnabledFlags();
    let result = content;
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks.afterResponse;
      if (!plugin.enabled || !hook) continue;
      this.runSafely(plugin.manifest.id, "afterResponse", () => {
        result = hook(result, this.context(plugin.manifest.id));
      });
    }
    return result;
  }

  /** slash 命令分发：第一个返回非 null 的结果胜出；异常记日志后继续。 */
  async executeCommand(cmd: string, args: string): Promise<string | null> {
    this.syncEnabledFlags();
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks.onCommand;
      if (!plugin.enabled || !hook) continue;
      try {
        const result = await hook(cmd, args, this.context(plugin.manifest.id), this.bridge);
        if (result !== null && result !== undefined) return result;
      } catch (err) {
        this.log(`legacy plugin ${plugin.manifest.id} onCommand failed: ${String(err)}`);
      }
    }
    return null;
  }

  /** 执行某声明式插件的 http 能力（授权弹窗经 options.authorize 注入）。 */
  executeDeclarativeHttp(
    pluginId: string,
    httpId: string,
    options?: Partial<ExecuteHttpOptions> & { variables?: Record<string, string> }
  ): Promise<HttpExecutionResult> {
    const plugin = this.plugins.get(pluginId);
    const spec = plugin?.declarative?.http.find((h) => h.id === httpId);
    if (spec === undefined) {
      return Promise.reject(new Error(`legacy 插件 ${pluginId} 未声明 http 能力：${httpId}`));
    }
    return executeHttp({ ...options, pluginId, spec, storage: options?.storage ?? this.store });
  }

  // ── 声明式插件安装/卸载（localStorage `plugin_records_v1`）──────

  private readRecords(): PluginRecord[] {
    try {
      const raw = this.store?.getItem(LEGACY_RECORDS_KEY) ?? null;
      if (raw === null) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const out: PluginRecord[] = [];
      for (const item of parsed) {
        const rec = item as Partial<PluginRecord> | null;
        if (rec === null || typeof rec !== "object") continue;
        const { enabled: _enabled, ...manifestLike } = rec;
        void _enabled;
        const result = validatePluginManifest(manifestLike);
        if (result.ok) out.push({ ...result.value, enabled: rec.enabled === true });
      }
      return out;
    } catch {
      return [];
    }
  }

  private writeRecords(records: PluginRecord[]): void {
    try {
      this.store?.setItem(LEGACY_RECORDS_KEY, JSON.stringify(records));
    } catch {
      // 同上
    }
  }

  /** 已安装的声明式记录（不含内置）。 */
  installedRecords(): PluginRecord[] {
    return this.readRecords();
  }

  /** 安装/替换声明式插件（JSON 文本或原始对象）；内置 id 保留不可覆盖；默认停用。 */
  installDeclarative(input: string | unknown): LegacyInstallResult {
    const result =
      typeof input === "string" ? parsePluginJson(input) : validatePluginManifest(input);
    if (!result.ok) {
      return {
        ok: false,
        errors: result.errors,
        ...(result.code === "SCHEMA_TOO_NEW" ? { code: "SCHEMA_TOO_NEW" as const } : {}),
      };
    }
    const manifest = result.value;
    const existing = this.plugins.get(manifest.id);
    if (existing !== undefined && existing.source === "builtin") {
      return { ok: false, errors: [`插件 id 与内置 legacy 插件冲突：${manifest.id}`] };
    }
    const replaced = existing !== undefined;
    const previousEnabled = replaced ? this.isEnabled(manifest.id) : false;
    const record = toPluginRecord(manifest, previousEnabled);
    const records = this.readRecords().filter((r) => r.id !== manifest.id);
    records.push(record);
    this.writeRecords(records);
    const plugin = createDeclarativePlugin(record);
    plugin.enabled = previousEnabled;
    this.plugins.set(manifest.id, plugin);
    return { ok: true, id: manifest.id, replaced };
  }

  /** 删除已安装的声明式插件（写墓碑 `plugin_deleted_ids_v1`；内置不可删）。 */
  removeDeclarative(id: string): boolean {
    const plugin = this.plugins.get(id);
    if (plugin === undefined || plugin.source === "builtin") return false;
    this.plugins.delete(id);
    const ids = this.readEnabled();
    ids.delete(id);
    this.writeEnabled(ids);
    this.writeRecords(this.readRecords().filter((r) => r.id !== id));
    try {
      const raw = this.store?.getItem(LEGACY_TOMBSTONES_KEY) ?? null;
      const parsed: unknown = raw === null ? [] : JSON.parse(raw);
      const set = new Set(
        Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
      );
      set.add(id);
      this.store?.setItem(LEGACY_TOMBSTONES_KEY, JSON.stringify([...set]));
    } catch {
      // 墓碑写失败不影响本次删除
    }
    return true;
  }

  /** 墓碑 id 列表（诊断用）。 */
  tombstones(): string[] {
    try {
      const raw = this.store?.getItem(LEGACY_TOMBSTONES_KEY) ?? null;
      const parsed: unknown = raw === null ? [] : JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  }
}
