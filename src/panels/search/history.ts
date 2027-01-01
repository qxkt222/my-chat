// panels/search/history.ts — 搜索历史持久化（经 host.fs 写入 `v6/files/search/history.json`；不经 localStorage）。
// 历史是非关键数据：读写失败一律吞掉（面板保留内存态），不阻断搜索。

import type { PanelHostApi } from "@/host/types";
import {
  historyDirPath,
  historyFilePath,
  parseSearchHistory,
  type SearchHistoryEntry,
} from "./model";

export async function loadSearchHistory(host: PanelHostApi): Promise<SearchHistoryEntry[]> {
  try {
    const root = await host.fs.filesRoot();
    const file = historyFilePath(root);
    const stat = await host.fs.stat(file);
    if (!stat.exists || !stat.isFile) return [];
    const text = await host.fs.readText(file);
    return parseSearchHistory(text);
  } catch {
    return [];
  }
}

export async function saveSearchHistory(
  host: PanelHostApi,
  list: readonly SearchHistoryEntry[]
): Promise<void> {
  try {
    const root = await host.fs.filesRoot();
    try {
      await host.fs.mkdir(historyDirPath(root));
    } catch {
      /* 目录可能已存在（host_fs mkdir 对已存在目录的报错可忽略） */
    }
    await host.fs.writeText(historyFilePath(root), JSON.stringify(list));
  } catch {
    /* 磁盘不可写：仅保留内存历史 */
  }
}
