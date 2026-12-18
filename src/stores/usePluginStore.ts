import { create } from "zustand";
import type { ChatPlugin } from "@/plugin/types";
import { registerPlugin, pluginAPI, listPlugins } from "@/plugin/PluginHost";
import { translatorPlugin } from "@/plugin/builtin/translator";
import { codeReviewerPlugin } from "@/plugin/builtin/code-reviewer";
import { promptTemplatesPlugin } from "@/plugin/builtin/prompt-templates";
import { webSearchPlugin } from "@/plugin/builtin/web-search";
import { summarizerPlugin } from "@/plugin/builtin/summarizer";
import { voiceInputPlugin } from "@/plugin/builtin/voice-input";
import { imageGenPlugin } from "@/plugin/builtin/image-gen";
import { ttsPlugin } from "@/plugin/builtin/tts";
import type { DeclarativePluginManifest, PluginRecord } from "@/plugin/schema";
import { normalizePluginRecords, parsePluginJson, toPluginRecord } from "@/plugin/schema";
import { createDeclarativePlugin, derivePluginCapabilities } from "@/plugin/interpreter";
import { MAX_PLUGIN_BYTES, fetchPluginJson } from "@/plugin/install";
import { pluginDelete, pluginList, pluginSave } from "@/lib/ipc/plugin";

// ── 内置插件 ──────────────────────────────────────────────
// 说明：8 个内置插件仍是「代码插件」（真实调用 translate / streamChat / generateImage
// 等宿主能力），不迁成 JSON——JSON 无法表达这些副作用。它们通过适配层与声明式
// 插件并列入列表，capabilities 由 interpreter.derivePluginCapabilities 按 hooks 推导。
const BUILTINS: ChatPlugin[] = [
  translatorPlugin,
  codeReviewerPlugin,
  promptTemplatesPlugin,
  webSearchPlugin,
  summarizerPlugin,
  voiceInputPlugin,
  imageGenPlugin,
  ttsPlugin,
];
BUILTINS.forEach(registerPlugin);
const BUILTIN_IDS = new Set(BUILTINS.map((p) => p.manifest.id));

// ── 持久化 key ───────────────────────────────────────────
// plugin_enabled 是历史 key（内置插件启停），保持兼容；声明式插件的启停同时写进
// 记录本身（enabled），后端可用时由 plugin_save 落库。
const PLUGIN_ENABLED_KEY = "plugin_enabled";
const PLUGIN_RECORDS_KEY = "plugin_records_v1";
const PLUGIN_TOMBSTONES_KEY = "plugin_deleted_ids_v1";

export type PluginStorageStatus = "detecting" | "tauri" | "local";

export interface InstallResult {
  ok: boolean;
  id?: string;
  replaced?: boolean;
  errors: string[];
}

interface PluginState {
  plugins: ChatPlugin[];
  records: PluginRecord[];
  storage: PluginStorageStatus;
  loading: boolean;
  lastError: string | null;
  load: () => void;
  refresh: () => Promise<void>;
  toggle: (id: string) => void;
  remove: (id: string) => Promise<void>;
  installJson: (text: string) => Promise<InstallResult>;
  installUrl: (url: string) => Promise<InstallResult>;
}

// ── localStorage（兜底）─────────────────────────────────
function storage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function readEnabled(): Set<string> {
  try {
    const raw = storage()?.getItem(PLUGIN_ENABLED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
    );
  } catch {
    return new Set();
  }
}

function persistEnabled(ids: string[]): void {
  try {
    storage()?.setItem(PLUGIN_ENABLED_KEY, JSON.stringify(ids));
  } catch {
    // 配额满 / 隐私模式：本次运行内仍生效。
  }
}

function readRecords(): PluginRecord[] {
  try {
    const raw = storage()?.getItem(PLUGIN_RECORDS_KEY);
    if (!raw) return [];
    return normalizePluginRecords(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeRecords(records: PluginRecord[]): void {
  try {
    storage()?.setItem(PLUGIN_RECORDS_KEY, JSON.stringify(records));
  } catch {
    // 同上：不阻断安装流程。
  }
}

function readTombstones(): Set<string> {
  try {
    const raw = storage()?.getItem(PLUGIN_TOMBSTONES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
    );
  } catch {
    return new Set();
  }
}

function writeTombstones(ids: Set<string>): void {
  try {
    storage()?.setItem(PLUGIN_TOMBSTONES_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore
  }
}

function addTombstone(id: string): void {
  const ids = readTombstones();
  ids.add(id);
  writeTombstones(ids);
}

function removeTombstone(id: string): void {
  const ids = readTombstones();
  if (!ids.delete(id)) return;
  writeTombstones(ids);
}

// ── 运行时注册 ───────────────────────────────────────────
/** 当前已注册的声明式插件 id；用于卸载「后端记录消失」的插件。 */
const installedIds = new Set<string>();

function viewPlugins(): ChatPlugin[] {
  return listPlugins().map((plugin) => ({
    ...plugin,
    source: plugin.declarative ? "installed" : "builtin",
    capabilities: derivePluginCapabilities(plugin),
  }));
}

function registerDeclarative(records: PluginRecord[]): void {
  const next = new Set<string>();
  for (const record of records) {
    if (BUILTIN_IDS.has(record.id)) continue; // 内置 id 保留给代码插件，禁止被覆盖
    registerPlugin(createDeclarativePlugin(record));
    next.add(record.id);
  }
  for (const id of [...installedIds]) {
    if (!next.has(id)) pluginAPI.remove(id);
  }
  installedIds.clear();
  for (const id of next) installedIds.add(id);
}

/** 内置插件看 plugin_enabled；声明式插件以记录里的 enabled 为准。 */
function applyEnabledState(enabled: Set<string>, records: PluginRecord[]): void {
  const recordById = new Map(records.map((r) => [r.id, r]));
  for (const plugin of listPlugins()) {
    const id = plugin.manifest.id;
    const record = recordById.get(id);
    const shouldEnable = record ? record.enabled : enabled.has(id);
    if (shouldEnable && !plugin.enabled) pluginAPI.activate(id);
    else if (!shouldEnable && plugin.enabled) pluginAPI.deactivate(id);
  }
}

function persistCurrentEnabled(): void {
  persistEnabled(
    listPlugins()
      .filter((p) => p.enabled)
      .map((p) => p.manifest.id)
  );
}

function upsertRecord(records: PluginRecord[], record: PluginRecord): PluginRecord[] {
  const index = records.findIndex((r) => r.id === record.id);
  if (index < 0) return [...records, record];
  const next = [...records];
  next[index] = record;
  return next;
}

/** 后端记录是权威清单；本地新增（后端离线时安装的）补进去；墓碑过滤掉离线删除的。 */
function mergeRecords(backend: PluginRecord[], local: PluginRecord[]): PluginRecord[] {
  const localById = new Map(local.map((r) => [r.id, r]));
  const tombstoned = readTombstones();
  const merged = new Map<string, PluginRecord>();
  for (const record of backend) {
    const localRecord = localById.get(record.id);
    merged.set(record.id, {
      ...record,
      enabled: localRecord ? localRecord.enabled : record.enabled,
    });
  }
  for (const record of local) {
    if (!merged.has(record.id)) merged.set(record.id, record);
  }
  return [...merged.values()].filter((r) => !tombstoned.has(r.id) && !BUILTIN_IDS.has(r.id));
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

let refreshInFlight: Promise<void> | null = null;

export const usePluginStore = create<PluginState>((set, get) => {
  async function doRefresh(): Promise<void> {
    set({ loading: true });
    try {
      const backendRaw: unknown = await pluginList();
      const backendRecords = normalizePluginRecords(backendRaw);
      const localRecords = readRecords();
      const merged = mergeRecords(backendRecords, localRecords);

      // 把后端没有的本地记录补写回去（localStorage 兜底时期安装的插件迁移到 DB）。
      const backendIds = new Set(backendRecords.map((r) => r.id));
      for (const record of merged) {
        if (backendIds.has(record.id)) continue;
        try {
          await pluginSave(record);
        } catch {
          // 保存失败不丢本地数据；下次 load 会再次尝试合并。
        }
      }

      // 上面的 await 期间用户可能又安装/卸载了插件：以当前缓存为准再做一次合并，
      // 避免刷新结果把刚完成的写操作覆盖掉。
      const finalRecords = mergeRecords(merged, readRecords());
      writeRecords(finalRecords);
      registerDeclarative(finalRecords);
      applyEnabledState(readEnabled(), finalRecords);
      set({
        plugins: viewPlugins(),
        records: finalRecords,
        storage: "tauri",
        loading: false,
        lastError: null,
      });
    } catch (e) {
      // 后端命令未注册 / 非 Tauri 环境：保持 localStorage 兜底，不把已装插件清空。
      set({
        storage: "local",
        loading: false,
        lastError: errorMessage(e),
        plugins: viewPlugins(),
      });
    }
  }

  function commitInstall(manifest: DeclarativePluginManifest): InstallResult {
    if (BUILTIN_IDS.has(manifest.id)) {
      return { ok: false, errors: [`插件 id 与内置插件冲突：${manifest.id}`] };
    }
    const existing = get().records.find((r) => r.id === manifest.id);
    const record = toPluginRecord(manifest, existing?.enabled ?? false);
    const records = upsertRecord(
      get().records.filter((r) => r.id !== manifest.id),
      record
    );

    removeTombstone(manifest.id);
    writeRecords(records);
    registerDeclarative(records);
    applyEnabledState(readEnabled(), records);
    set({ plugins: viewPlugins(), records, lastError: null });
    // 后端离线时静默失败：本地缓存已经写入，下一次 load/refresh 会补写。
    void pluginSave(record).catch(() => undefined);
    return { ok: true, id: manifest.id, replaced: Boolean(existing), errors: [] };
  }

  return {
    plugins: [],
    records: [],
    storage: "detecting",
    loading: false,
    lastError: null,

    load: () => {
      // 同步部分保证 App 启动与 PluginManager 挂载都能立即拿到启用状态；
      // 后端同步（refresh）异步进行，成功后再覆盖/补全记录。
      const enabled = readEnabled();
      const records = readRecords();
      registerDeclarative(records);
      applyEnabledState(enabled, records);
      set({ plugins: viewPlugins(), records, loading: false });
      void get().refresh();
    },

    refresh: () => {
      if (refreshInFlight) return refreshInFlight;
      refreshInFlight = doRefresh().finally(() => {
        refreshInFlight = null;
      });
      return refreshInFlight;
    },

    toggle: (id) => {
      const plugin = pluginAPI.getPlugin(id);
      if (!plugin) return;
      if (plugin.enabled) pluginAPI.deactivate(id);
      else pluginAPI.activate(id);

      const enabledNow = pluginAPI.getPlugin(id)?.enabled ?? false;
      const records = get().records.map((r) => (r.id === id ? { ...r, enabled: enabledNow } : r));
      writeRecords(records);
      persistCurrentEnabled();

      const record = records.find((r) => r.id === id);
      if (record) void pluginSave(record).catch(() => undefined);

      set({ plugins: viewPlugins(), records });
    },

    remove: async (id) => {
      const plugin = pluginAPI.getPlugin(id);
      if (!plugin) return;
      if (!plugin.declarative) {
        set({ lastError: "内置插件不能卸载" });
        return;
      }

      pluginAPI.remove(id);
      installedIds.delete(id);
      const records = get().records.filter((r) => r.id !== id);
      writeRecords(records);
      persistCurrentEnabled();
      set({ plugins: viewPlugins(), records });

      // 先记墓碑再 await：后端删除尚未返回时若有 refresh 在跑，合并逻辑会过滤掉
      // 这条记录，避免把刚卸载的插件「复活」。墓碑保留到同 id 重新安装为止
      // （commitInstall 会清除），这样任何晚到的旧列表也无法把它带回来。
      addTombstone(id);
      try {
        await pluginDelete(id);
      } catch {
        // 后端命令未实现 / 离线：保留墓碑，下次 refresh 仍会过滤。
      }
    },

    installJson: async (text) => {
      if (text.length > MAX_PLUGIN_BYTES) {
        return { ok: false, errors: [`插件文件超过 ${MAX_PLUGIN_BYTES} 字符上限`] };
      }
      const parsed = parsePluginJson(text);
      if (!parsed.ok) return { ok: false, errors: parsed.errors };
      return commitInstall(parsed.value);
    },

    installUrl: async (url) => {
      let text: string;
      try {
        text = await fetchPluginJson(url);
      } catch (e) {
        return { ok: false, errors: [errorMessage(e)] };
      }
      return get().installJson(text);
    },
  };
});
