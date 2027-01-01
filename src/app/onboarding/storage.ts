// app/onboarding/storage.ts — 旧 WebView2 localStorage 全量条目快照（供 host.migration.registerLs → v6_register_ls）。
// 契约：migration-contract §5.1 `v6_register_ls(entries)` 接受 `[{key, value}]`（value 必须是字符串）。
// 仅读取、不删除旧键（R20）；不写入任何值；不触碰用户数据文件。
// 放在 app/onboarding（而非面板）里：设置面板的「数据与迁移」页经注入使用，面板代码自身不直接访问 localStorage。

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
}

export interface LegacyStorageEntry {
  key: string;
  value: string;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 读取全部 localStorage 键值（按 key 排序；读不到的键跳过；无存储环境返回 []）。 */
export function collectLocalStorageEntries(
  storage: StorageLike | null = defaultStorage()
): LegacyStorageEntry[] {
  if (storage === null) return [];
  const out: LegacyStorageEntry[] = [];
  let length = 0;
  try {
    length = storage.length;
  } catch {
    return [];
  }
  for (let i = 0; i < length; i += 1) {
    let key: string | null = null;
    try {
      key = storage.key(i);
    } catch {
      key = null;
    }
    if (key === null) continue;
    let value: string | null = null;
    try {
      value = storage.getItem(key);
    } catch {
      value = null;
    }
    if (value === null) continue;
    out.push({ key, value });
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}
