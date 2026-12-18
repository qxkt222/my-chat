// stores/usePluginRuntimeStore.ts — App Plugin 运行时状态（契约 §3）
//
// 状态：启用表 + 每插件状态 + 错误 + 待重启标记 + initialized。
// - loadEnabledAtStartup(): 冷启动按启用表加载（builtin 默认启用；builtin 的 manifest 随
//   应用编译，冷启动只置 active、不 import 组件，组件由 PanelHost 首次渲染时按需加载；
//   user 插件才动态 import 入口），单插件失败写 plugin-load-error 报告并标 failed，
//   不影响其它插件与启动流程。
// - enable(id): 热开启，loading → 动态 import 入口 → active；失败置 pending-restart、
//   记 errors、toast「开启失败」、写 plugin-hot-start 报告。并发/重复调用只加载一次。
// - disable(id): 落 enabled=false、status=idle、清 pendingRestart/error。
//
// 依赖方向：reports / registry / Toast / i18n；不 import 任何面板组件。
// 重启按钮由 UI 波次调用 restartApp()，不在本 store 内。

import { create } from "zustand";
import { getPlugin, listPanelPlugins, listPlugins } from "@/plugins/registry";
import {
  registerUserPlugins,
  rescanUserPlugins as rescanUserPluginsCore,
  scanUserPlugins,
} from "@/plugins/user-runtime";
import type { BuiltinPlugin, PluginStatus } from "@/plugins/types";
import { writeReport, type ReportCategory, type ReportPayload } from "@/lib/reports";
import { logDiag } from "@/lib/ipc/diag";
import { showToast } from "@/components/ui/Toast";

/**
 * 热开启失败提示文案。动态取 i18n：i18n 会连带初始化依赖 localStorage 的
 * useAppConfigStore，静态 import 会让本 store 无法在 node 环境的纯函数测试里加载
 * （routes/hashRouter 现在依赖本 store 判定面板可用性）。
 */
async function hotStartFailedText(): Promise<string> {
  const { t } = await import("@/lib/i18n");
  return t("plugin.hotStartFailed");
}

export const PLUGIN_ENABLED_KEY = "app_plugins_enabled_v1";

type LoadStage = "import" | "activate" | "validate" | "startup";

export interface PluginLoadFailure {
  stage: LoadStage;
  message: string;
  stack?: string;
}

type LoadFailure = PluginLoadFailure;

function storage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function readEnabled(): Record<string, boolean> {
  try {
    const raw = storage()?.getItem(PLUGIN_ENABLED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "boolean") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function persistEnabled(enabled: Record<string, boolean>): void {
  try {
    storage()?.setItem(PLUGIN_ENABLED_KEY, JSON.stringify(enabled));
  } catch {
    // 私密模式/配额不可用时忽略：内存状态仍然生效
  }
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/** 删除已不在注册表中的 id（rescan 后清理被移除 user 插件的残留状态）。 */
function pruneUnknown<T>(record: Record<string, T>, known: ReadonlySet<string>): Record<string, T> {
  let out: Record<string, T> | null = null;
  for (const key of Object.keys(record)) {
    if (known.has(key)) continue;
    if (out === null) out = { ...record };
    delete out[key];
  }
  return out ?? record;
}

function toFailure(err: unknown, stage: LoadStage): LoadFailure {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  return stack !== undefined ? { stage, message, stack } : { stage, message };
}

function payloadOf(phase: "hot" | "cold", failure: LoadFailure): ReportPayload {
  return failure.stack !== undefined
    ? { phase, stage: failure.stage, message: failure.message, stack: failure.stack }
    : { phase, stage: failure.stage, message: failure.message };
}

/** 动态 import 入口；user 插件先 activate（填充 loaders/commands/tools），再调各 loader。 */
async function importEntry(plugin: BuiltinPlugin): Promise<LoadFailure | null> {
  if (plugin.activate) {
    try {
      await plugin.activate();
    } catch (err) {
      return toFailure(err, "activate");
    }
  }
  try {
    if (plugin.loadPanel) await plugin.loadPanel();
    if (plugin.loadSettingsPage) await plugin.loadSettingsPage();
    return null;
  } catch (err) {
    return toFailure(err, "import");
  }
}

/** 已注册内置/已知面板 id（给 user manifest 的 scope.level==="panel" 校验用）。 */
function registeredPanelIds(): string[] {
  return listPanelPlugins().map((p) => p.manifest.panel?.id ?? p.manifest.id);
}

/** 诊断日志写入失败不影响启动/扫描流程。 */
function safeLogDiag(message: string): void {
  try {
    logDiag(message);
  } catch {
    // 诊断通道自身失败：忽略
  }
}

/** 报告写入：自身失败也不能影响状态流转 */
async function safeReport(
  category: ReportCategory,
  pluginId: string,
  payload: ReportPayload
): Promise<void> {
  try {
    await writeReport(category, pluginId, payload);
  } catch {
    // writeReport 自身已静默；这里兜底 mock/替换实现抛错的场景
  }
}

export interface PluginRuntimeState {
  enabled: Record<string, boolean>;
  status: Record<string, PluginStatus>;
  errors: Record<string, string>;
  pendingRestart: Record<string, boolean>;
  initialized: boolean;
  loadEnabledAtStartup: () => Promise<void>;
  /** 重新扫描 `<app_data>/plugins`：反注册旧 user 插件 → 扫描 → 注册；新出现者默认停用。 */
  rescanUserPlugins: () => Promise<{ count: number; errors: string[] }>;
  enable: (id: string) => Promise<void>;
  disable: (id: string) => void;
  /** 冷加载（PanelHost lazy import）失败时由调用方标记 failed，不改 enabled */
  markLoadFailed: (id: string, failure: PluginLoadFailure) => void;
  isEnabled: (id: string) => boolean;
  getStatus: (id: string) => PluginStatus;
}

const inFlight = new Map<string, Promise<void>>();
let startupInFlight: Promise<void> | null = null;

export const usePluginRuntimeStore = create<PluginRuntimeState>((set, get) => ({
  enabled: readEnabled(),
  status: {},
  errors: {},
  pendingRestart: {},
  initialized: false,

  isEnabled: (id) => get().enabled[id] !== false,
  getStatus: (id) => get().status[id] ?? "idle",

  enable: (id) => {
    const existing = inFlight.get(id);
    if (existing) {
      // 加载期间被 disable 后再次 enable：命中旧 inFlight 也要把启用意图写回，
      // 否则旧加载结束看到 enabled=false 会把状态置回 idle，第二次开启被吞。
      set((s) => {
        const enabled = { ...s.enabled, [id]: true };
        persistEnabled(enabled);
        return {
          enabled,
          status: { ...s.status, [id]: "loading" },
          errors: without(s.errors, id),
          pendingRestart: without(s.pendingRestart, id),
        };
      });
      return existing;
    }
    if (get().status[id] === "active") return Promise.resolve();

    const run = (async () => {
      set((s) => {
        const enabled = { ...s.enabled, [id]: true };
        persistEnabled(enabled);
        return {
          enabled,
          status: { ...s.status, [id]: "loading" },
          errors: without(s.errors, id),
          pendingRestart: without(s.pendingRestart, id),
        };
      });

      const plugin = getPlugin(id);
      if (!plugin) {
        const failure: LoadFailure = { stage: "validate", message: `插件未注册：${id}` };
        set((s) => ({
          status: { ...s.status, [id]: "pending-restart" },
          pendingRestart: { ...s.pendingRestart, [id]: true },
          errors: { ...s.errors, [id]: failure.message },
        }));
        showToast("error", await hotStartFailedText());
        await safeReport("plugin-hot-start", id, payloadOf("hot", failure));
        return;
      }

      const failure = await importEntry(plugin);
      if (get().enabled[id] === false) {
        // 加载期间被停用：不覆盖 idle
        set((s) => ({ status: { ...s.status, [id]: "idle" } }));
        return;
      }
      if (failure) {
        set((s) => ({
          status: { ...s.status, [id]: "pending-restart" },
          pendingRestart: { ...s.pendingRestart, [id]: true },
          errors: { ...s.errors, [id]: failure.message },
        }));
        showToast("error", await hotStartFailedText());
        await safeReport("plugin-hot-start", id, payloadOf("hot", failure));
        return;
      }

      set((s) => ({
        status: { ...s.status, [id]: "active" },
        errors: without(s.errors, id),
        pendingRestart: without(s.pendingRestart, id),
      }));
    })().finally(() => {
      if (inFlight.get(id) === run) inFlight.delete(id);
    });
    inFlight.set(id, run);
    return run;
  },

  disable: (id) => {
    // 不可停用的系统面板（如 settings）：直接返回，不改 enabled / 不置 idle。
    if (getPlugin(id)?.manifest.panel?.disableable === false) return;
    const enabled = { ...get().enabled, [id]: false };
    persistEnabled(enabled);
    set((s) => ({
      enabled,
      status: { ...s.status, [id]: "idle" },
      errors: without(s.errors, id),
      pendingRestart: without(s.pendingRestart, id),
    }));
  },

  markLoadFailed: (id, failure) => {
    set((s) => ({
      status: { ...s.status, [id]: "failed" },
      errors: { ...s.errors, [id]: failure.message },
      pendingRestart: { ...s.pendingRestart, [id]: true },
    }));
  },

  rescanUserPlugins: async () => {
    const res = await rescanUserPluginsCore({ registeredPanelIds: registeredPanelIds() });
    // 新出现的 user 插件默认停用（只补 enabled 未定义的；已开/已关的保留用户选择）。
    const enabled = { ...get().enabled };
    let enabledChanged = false;
    for (const plugin of listPlugins()) {
      if (plugin.source !== "user") continue;
      const id = plugin.manifest.id;
      if (enabled[id] === undefined) {
        enabled[id] = false;
        enabledChanged = true;
      }
    }
    if (enabledChanged) persistEnabled(enabled);
    set((s) => {
      const known = new Set(listPlugins().map((p) => p.manifest.id));
      const status = pruneUnknown(s.status, known);
      const errors = pruneUnknown(s.errors, known);
      const pendingRestart = pruneUnknown(s.pendingRestart, known);
      return { enabled: { ...enabled }, status, errors, pendingRestart };
    });

    // 重新注册产生的是全新 plugin 对象（loaders/commands/tools 为空）：
    // 对仍启用（enabled !== false）的 user 插件重新走 importEntry 激活；
    // 停用的保持 idle；内置插件状态不动。
    for (const plugin of listPlugins()) {
      if (plugin.source !== "user") continue;
      const id = plugin.manifest.id;
      if (get().enabled[id] === false) continue;
      set((s) => ({
        status: { ...s.status, [id]: "loading" },
        errors: without(s.errors, id),
        pendingRestart: without(s.pendingRestart, id),
      }));
      const failure = await importEntry(plugin);
      if (get().enabled[id] === false) {
        // 加载期间被停用：不覆盖 idle
        set((s) => ({ status: { ...s.status, [id]: "idle" } }));
        continue;
      }
      if (failure) {
        set((s) => ({
          status: { ...s.status, [id]: "failed" },
          errors: { ...s.errors, [id]: failure.message },
          pendingRestart: { ...s.pendingRestart, [id]: true },
        }));
        await safeReport("plugin-load-error", id, payloadOf("cold", failure));
      } else {
        set((s) => ({
          status: { ...s.status, [id]: "active" },
          errors: without(s.errors, id),
          pendingRestart: without(s.pendingRestart, id),
        }));
      }
    }
    return res;
  },

  loadEnabledAtStartup: () => {
    if (startupInFlight) return startupInFlight;
    const run = (async () => {
      try {
        const scan = await scanUserPlugins({ registeredPanelIds: registeredPanelIds() });
        registerUserPlugins(scan.entries);
        const nextEnabled = { ...get().enabled };
        let changed = false;
        for (const e of scan.entries) {
          if (nextEnabled[e.id] === undefined) {
            nextEnabled[e.id] = false;
            changed = true;
          }
        }
        if (changed) {
          persistEnabled(nextEnabled);
          set({ enabled: nextEnabled });
        }
        for (const err of scan.errors) safeLogDiag(`user plugin scan: ${err}`);
      } catch (err) {
        safeLogDiag(`user plugin scan failed: ${String(err)}`);
      }

      for (const plugin of listPlugins()) {
        const id = plugin.manifest.id;
        if (get().enabled[id] === false) continue;
        if (get().status[id] === "active") continue;

        const source = plugin.source ?? "builtin";
        if (source === "builtin") {
          // 契约 §3：builtin 的 manifest 同步可用，只在真正需要时再 import 组件
          // （PanelHost 首次渲染 / 热开启），冷启动只把状态置为 active。
          set((s) => ({
            status: { ...s.status, [id]: "active" },
            errors: without(s.errors, id),
            pendingRestart: without(s.pendingRestart, id),
          }));
          continue;
        }

        set((s) => ({ status: { ...s.status, [id]: "loading" } }));
        const failure = await importEntry(plugin);

        if (get().enabled[id] === false) {
          set((s) => ({ status: { ...s.status, [id]: "idle" } }));
          continue;
        }
        if (failure) {
          set((s) => ({
            status: { ...s.status, [id]: "failed" },
            errors: { ...s.errors, [id]: failure.message },
            pendingRestart: { ...s.pendingRestart, [id]: true },
          }));
          await safeReport("plugin-load-error", id, payloadOf("cold", failure));
        } else {
          set((s) => ({
            status: { ...s.status, [id]: "active" },
            errors: without(s.errors, id),
            pendingRestart: without(s.pendingRestart, id),
          }));
        }
      }
      set({ initialized: true });
    })().finally(() => {
      if (startupInFlight === run) startupInFlight = null;
    });
    startupInFlight = run;
    return run;
  },
}));
