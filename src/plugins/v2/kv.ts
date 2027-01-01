// plugins/v2/kv.ts — v2 插件 KV 一次性「域 → localStorage 补种」（00-FREEZE R16）。
//
// 背景：
//   · v2 运行时以 localStorage 同名键为准（`app_plugin_storage_v1:<id>:<key>` / `plugin_setting:<id>:<key>`，
//     保持旧同步 API）；迁移把旧 localStorage 的这两类键快照进域 `mychat_plugins.kv`
//     （记录形 `{pluginId, key, ns:'storage'|'settings', value}`，key = k(pluginId)__k(key)）。
//   · R16：启动时新壳对已启用 v2 插件做一次性「域→localStorage 补种」——**localStorage 缺键才写入**。
//   · 现状约束（见报告「需要主代理决策」）：kernel-plugins 的 Remote 面没有暴露 `mychat_plugins.kv`
//     快照的读方法（plugins/kvGet|kvList 读的是 v3 的 `mychat_plugin_storage` 域）。因此本模块把补种
//     算法做成纯函数 + 快照来源可注入：默认来源为空（升级路径下旧同源 localStorage 键仍在，R20 不删旧键）；
//     一旦内核提供快照读取入口（或迁移报告携带快照），把 records 传进来即可生效，无需改调用方。

import type { StorageLike } from "./types";
import { v2SettingsKey, v2StorageKey } from "./permissions";

export type V2KvNamespace = "storage" | "settings";

/** 域快照记录（kernel-migrate plugins_kv 写入 `mychat_plugins.kv` 的行形状）。 */
export interface V2KvSnapshotRecord {
  pluginId: string;
  key: string;
  ns: V2KvNamespace;
  value: string;
}

export interface SeedResult {
  /** 实际补种（此前 localStorage 缺键）的 localStorage 键名。 */
  seeded: string[];
  /** 已存在而未覆盖的键数。 */
  skipped: number;
  /** 形状非法被忽略的记录数。 */
  invalid: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 归一化域快照记录（未知/非法行丢弃并计数）。 */
export function normalizeKvSnapshot(records: readonly unknown[]): {
  records: V2KvSnapshotRecord[];
  invalid: number;
} {
  const out: V2KvSnapshotRecord[] = [];
  let invalid = 0;
  for (const raw of records) {
    if (!isRecord(raw)) {
      invalid += 1;
      continue;
    }
    const pluginId = raw["pluginId"];
    const key = raw["key"];
    const ns = raw["ns"];
    const value = raw["value"];
    if (
      typeof pluginId !== "string" ||
      pluginId === "" ||
      typeof key !== "string" ||
      key === "" ||
      (ns !== "storage" && ns !== "settings") ||
      typeof value !== "string"
    ) {
      invalid += 1;
      continue;
    }
    out.push({ pluginId, key, ns, value });
  }
  return { records: out, invalid };
}

export function v2KvLocalStorageKey(
  record: Pick<V2KvSnapshotRecord, "pluginId" | "key" | "ns">
): string {
  return record.ns === "storage"
    ? v2StorageKey(record.pluginId, record.key)
    : v2SettingsKey(record.pluginId, record.key);
}

export interface SeedOptions {
  storage: StorageLike;
  /** 只补种这些插件（如「已启用」的 v2 插件 id）；省略 = 全部。 */
  pluginIds?: Iterable<string>;
}

/**
 * localStorage 缺键才写入（绝不覆盖用户现有值）；返回补种/跳过/非法计数。
 */
export function seedV2KvFromSnapshot(
  snapshot: readonly unknown[],
  options: SeedOptions
): SeedResult {
  const { records, invalid } = normalizeKvSnapshot(snapshot);
  const only = options.pluginIds === undefined ? null : new Set(options.pluginIds);
  const seeded: string[] = [];
  let skipped = 0;
  for (const record of records) {
    if (only !== null && !only.has(record.pluginId)) continue;
    const lsKey = v2KvLocalStorageKey(record);
    if (options.storage.getItem(lsKey) !== null) {
      skipped += 1;
      continue;
    }
    try {
      options.storage.setItem(lsKey, record.value);
      seeded.push(lsKey);
    } catch {
      // 配额满 / 隐私模式：跳过（不阻断启动）
    }
  }
  return { seeded, skipped, invalid };
}

/** 快照来源（可注入）：返回 `mychat_plugins.kv` 的原始记录；默认空（内核暂无 Remote 读入口）。 */
export type KvSnapshotProvider = () => Promise<readonly unknown[]>;

export const EMPTY_KV_SNAPSHOT_PROVIDER: KvSnapshotProvider = () => Promise.resolve([]);
