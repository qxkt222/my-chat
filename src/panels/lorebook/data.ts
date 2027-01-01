// panels/lorebook/data.ts — 世界书面板数据层（0.6.0 W7-B）
//
// 真相源与契约（docs/kernel-namespaces.md §chat；migration-contract §mychat_tavern）：
//   · 独立世界书 `mychat_tavern.lorebooks`：记录形如 `{ id, ...CharacterBook }`，经内核 `chat` ns 读写
//     （chat/tavern.listLorebooks / putLorebook {record} / deleteLorebook {id}）；
//   · 主世界书 + 启用列表在 `mychat_tavern` global：`{ activePersonaId, enabledLorebookIds, globalLorebook }`，
//     经 chat/tavern.getGlobal 与 chat/tavern.patchGlobal { patch } 读写；
//   · 酒馆世界书 / 角色卡内嵌世界书的解析沿用 `@/lib/lorebook-import`（parseLorebook）与
//     `@/lib/character-card`（parseCharacterJson 提取 character_book）纯函数；
//   · 导出写 `<filesRoot>/exports/lorebooks/<name>.json`（经 host.fs，host:fs:appdata/…）。

import type { JsonObject, KernelClient } from "@/kernel/types";
import type { CharacterBook, LoreEntry } from "@/types";
import { parseCharacterJson } from "@/lib/character-card";
import { parseLorebook } from "@/lib/lorebook-import";

export type LorebookRecord = CharacterBook & { id: string };

export interface LorebookGlobal {
  globalLorebook: CharacterBook;
  enabledLorebookIds: string[];
}

export interface LorebookFs {
  filesRoot(): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

export interface LorebookDeps {
  kernel: Pick<KernelClient, "rpc">;
  host: { fs: LorebookFs };
}

export const MAIN_BOOK_ID = "__main__";

export interface LorebooksClient {
  list(): Promise<LorebookRecord[]>;
  put(record: LorebookRecord): Promise<LorebookRecord>;
  remove(id: string): Promise<void>;
  getGlobal(): Promise<LorebookGlobal>;
  putGlobalLorebook(book: CharacterBook): Promise<void>;
  setEnabledLorebookIds(ids: string[]): Promise<void>;
  /** 导出世界书到 `<filesRoot>/exports/lorebooks/<safeName>.json`，返回路径。 */
  exportBook(name: string, book: CharacterBook): Promise<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimTrailing(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

function safeFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "");
  return safe === "" ? "lorebook" : safe;
}

/** 规整一条世界书条目：坏字段丢弃，未识别的扩展字段原样保留。 */
export function coerceLoreEntry(raw: unknown): LoreEntry | null {
  if (!isRecord(raw)) return null;
  const keys = Array.isArray(raw["keys"])
    ? raw["keys"].filter((k): k is string => typeof k === "string")
    : typeof raw["key"] === "string" && raw["key"] !== ""
      ? [raw["key"]]
      : [];
  const content = typeof raw["content"] === "string" ? raw["content"] : "";
  return {
    ...(raw as Partial<LoreEntry>),
    keys,
    content,
  };
}

/** 规整一本世界书（entries 只保留对象条目）。 */
export function coerceCharacterBook(raw: unknown): CharacterBook {
  if (!isRecord(raw)) return { entries: [] };
  const entriesRaw = Array.isArray(raw["entries"]) ? raw["entries"] : [];
  const entries: LoreEntry[] = [];
  for (const item of entriesRaw) {
    const entry = coerceLoreEntry(item);
    if (entry !== null) entries.push(entry);
  }
  const book: CharacterBook = { entries };
  if (typeof raw["name"] === "string") book.name = raw["name"];
  if (typeof raw["description"] === "string") book.description = raw["description"];
  if (typeof raw["scan_depth"] === "number") book.scan_depth = raw["scan_depth"];
  if (typeof raw["token_budget"] === "number") book.token_budget = raw["token_budget"];
  return book;
}

/** 规整独立世界书记录（必须带非空 id）。 */
export function coerceLorebookRecord(raw: unknown): LorebookRecord | null {
  if (!isRecord(raw)) return null;
  const id = raw["id"];
  if (typeof id !== "string" || id === "") return null;
  return { ...coerceCharacterBook(raw), id };
}

/** 新建一本空世界书。 */
export function emptyLorebook(name: string): CharacterBook {
  return { name, description: "", entries: [] };
}

/** 酒馆世界书导出形态（去掉内部 id；酒馆/旧版导入器可直接再导入）。 */
export function toExportLorebook(book: CharacterBook): Record<string, unknown> {
  const out: Record<string, unknown> = { entries: book.entries };
  if (book.name !== undefined) out["name"] = book.name;
  if (book.description !== undefined) out["description"] = book.description;
  if (book.scan_depth !== undefined) out["scan_depth"] = book.scan_depth;
  if (book.token_budget !== undefined) out["token_budget"] = book.token_budget;
  return out;
}

export type ParsedImport =
  { ok: true; book: CharacterBook; fromCard: boolean } | { ok: false; error: string };

/** 解析导入文本：酒馆世界书 JSON / 角色卡内嵌世界书 / 角色卡 JSON（提取 character_book）。 */
export function parseLorebookImport(text: string): ParsedImport {
  const direct = parseLorebook(text);
  if (direct !== null) return { ok: true, book: direct, fromCard: false };
  const card = parseCharacterJson(text);
  if (
    card !== null &&
    card.character_book !== undefined &&
    card.character_book.entries.length > 0
  ) {
    const book = coerceCharacterBook({
      ...card.character_book,
      name: card.character_book.name ?? card.name,
    });
    if (book.entries.length > 0) return { ok: true, book, fromCard: true };
  }
  return { ok: false, error: "无法解析为世界书或含内嵌世界书的角色卡" };
}

export function createLorebooksClient(deps: LorebookDeps): LorebooksClient {
  const { kernel, host } = deps;

  const rpc = <T>(method: string, args: JsonObject = {}): Promise<T> =>
    kernel.rpc<T>("chat", method, args);

  return {
    async list() {
      const raw = await rpc<unknown>("tavern.listLorebooks");
      if (!Array.isArray(raw)) return [];
      const out: LorebookRecord[] = [];
      for (const item of raw) {
        const record = coerceLorebookRecord(item);
        if (record !== null) out.push(record);
      }
      return out;
    },

    async put(record) {
      const raw = await rpc<unknown>("tavern.putLorebook", {
        record: record as unknown as JsonObject,
      });
      return coerceLorebookRecord(raw) ?? record;
    },

    async remove(id) {
      await rpc("tavern.deleteLorebook", { id });
    },

    async getGlobal() {
      const raw = await rpc<unknown>("tavern.getGlobal");
      if (!isRecord(raw)) return { globalLorebook: { entries: [] }, enabledLorebookIds: [] };
      const globalLorebook = coerceCharacterBook(raw["globalLorebook"]);
      const enabledRaw = raw["enabledLorebookIds"];
      const enabledLorebookIds = Array.isArray(enabledRaw)
        ? enabledRaw.filter((v): v is string => typeof v === "string")
        : [];
      return { globalLorebook, enabledLorebookIds };
    },

    async putGlobalLorebook(book) {
      await rpc("tavern.patchGlobal", { patch: { globalLorebook: book as unknown as JsonObject } });
    },

    async setEnabledLorebookIds(ids) {
      await rpc("tavern.patchGlobal", { patch: { enabledLorebookIds: [...ids] } });
    },

    async exportBook(name, book) {
      const root = trimTrailing(await host.fs.filesRoot());
      const dir = `${root}/exports/lorebooks`;
      try {
        await host.fs.mkdir(dir);
      } catch {
        // 目录可能已存在；写入失败会在下面暴露
      }
      const path = `${dir}/${safeFileName(name)}.json`;
      await host.fs.writeText(path, JSON.stringify(toExportLorebook(book), null, 2));
      return path;
    },
  };
}
