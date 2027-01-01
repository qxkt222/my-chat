// panels/characters/data.ts — 角色卡面板数据层（0.6.0 W7-B）
//
// 真相源与契约（docs/kernel-namespaces.md §characters）：
//   · 角色卡 JSON：`<v6>/files/characters/<id>.json` —— 读写/排序/收藏经内核 `characters` ns
//     （characters/list / save / remove / setFavorite / reorder；sidecar 直接操作同一目录 + mychat_characters 索引域）；
//   · 头像字节：`<v6>/files/characters/avatars/<id>.png` —— 经 host.fs（host:fs:appdata/characters）读写/删除；
//   · 导出：`<v6>/files/exports/<name>.json|.png`（v6\files\exports，迁移落位一致）；
//   · PNG 角色卡（尾部魔数 / tEXt `chara`）解析与 V2 JSON 导出：`@/lib/character-card` 纯函数；
//   · Persona：内核 `chat` ns 的 `tavern.*Persona` + `tavern.getGlobal/patchGlobal`（activePersonaId）。
// 本模块不依赖 React；组件经 props 拿 client。

import type { HostFsApi } from "@/host/types";
import type { JsonObject, KernelClient } from "@/kernel/types";
import type { CharacterBook, CharacterCard, Persona } from "@/types";
import { base64ToBytes, base64FromBytes } from "@/lib/character-card";

/** `host:fs:appdata/characters` 所需的最小宿主面（`PanelHostApi["fs"]` 结构兼容）。 */
export type CharactersFs = Pick<
  HostFsApi,
  "readText" | "readBytes" | "writeText" | "writeBytes" | "list" | "remove" | "mkdir" | "filesRoot"
>;

export interface CharactersDeps {
  kernel: Pick<KernelClient, "rpc">;
  host: { fs: CharactersFs };
}

export const CHARACTER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const CHARACTERS_DIR = "characters";
export const AVATARS_DIR = "avatars";
export const EXPORTS_DIR = "exports";

export interface CharactersClient {
  /** `<v6>/files`（宿主文件库根）。 */
  filesRoot(): Promise<string>;
  list(): Promise<CharacterCard[]>;
  save(card: CharacterCard): Promise<CharacterCard>;
  remove(id: string): Promise<boolean>;
  setFavorite(id: string, favorite: boolean): Promise<void>;
  reorder(ids: string[]): Promise<void>;
  /** 写头像字节到 `<filesRoot>/characters/avatars/<id>.png`，返回落盘路径。 */
  writeAvatar(id: string, bytes: Uint8Array): Promise<string>;
  /** 删除头像文件（不存在时静默）。 */
  removeAvatar(id: string): Promise<void>;
  /** 读卡头像为 data URL（`host.fs.readBytes` → base64）；无头像/读失败返回 null。 */
  readAvatarDataUrl(card: Pick<CharacterCard, "avatarPath">): Promise<string | null>;
  /** 写导出文件到 `<filesRoot>/exports/<fileName>`，返回落盘路径。 */
  writeExport(fileName: string, data: Uint8Array): Promise<string>;
  listPersonas(): Promise<Persona[]>;
  putPersona(persona: Persona): Promise<Persona>;
  deletePersona(id: string): Promise<void>;
  getActivePersonaId(): Promise<string>;
  setActivePersonaId(id: string): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function trimTrailing(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

function joinPath(base: string, ...parts: string[]): string {
  return [trimTrailing(base), ...parts].join("/");
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${base64FromBytes(bytes)}`;
}

function mimeOfPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return "image/png";
}

/** 把内核/磁盘来的任意对象规整为 CharacterCard（保留未列出的扩展字段；坏字段丢弃不回显）。 */
export function coerceCharacterCard(raw: unknown): CharacterCard | null {
  if (!isRecord(raw)) return null;
  const id = raw["id"];
  if (typeof id !== "string" || !CHARACTER_ID_PATTERN.test(id)) return null;
  const bookRaw = raw["character_book"];
  let characterBook: CharacterBook | undefined;
  if (isRecord(bookRaw) && Array.isArray(bookRaw["entries"])) {
    characterBook = {
      ...(typeof bookRaw["name"] === "string" ? { name: bookRaw["name"] } : {}),
      ...(typeof bookRaw["description"] === "string"
        ? { description: bookRaw["description"] }
        : {}),
      ...(typeof bookRaw["scan_depth"] === "number" ? { scan_depth: bookRaw["scan_depth"] } : {}),
      ...(typeof bookRaw["token_budget"] === "number"
        ? { token_budget: bookRaw["token_budget"] }
        : {}),
      entries: bookRaw["entries"].filter(isRecord) as unknown as CharacterBook["entries"],
    };
  }
  const depthRaw = raw["depth_prompt"];
  const depthPrompt =
    isRecord(depthRaw) && typeof depthRaw["prompt"] === "string"
      ? {
          depth: typeof depthRaw["depth"] === "number" ? depthRaw["depth"] : 4,
          prompt: depthRaw["prompt"],
        }
      : undefined;
  const card: CharacterCard = {
    ...(raw as Partial<CharacterCard>),
    id,
    specVersion: str(raw["specVersion"]),
    name: str(raw["name"]),
    description: str(raw["description"]),
    personality: str(raw["personality"]),
    scenario: str(raw["scenario"]),
    first_mes: str(raw["first_mes"]),
    mes_example: str(raw["mes_example"]),
    creator_notes: str(raw["creator_notes"]),
    system_prompt: str(raw["system_prompt"]),
    post_history_instructions: str(raw["post_history_instructions"]),
    alternate_greetings: strArray(raw["alternate_greetings"]),
    tags: strArray(raw["tags"]),
    creator: str(raw["creator"]),
    character_version: str(raw["character_version"]),
    avatarPath: str(raw["avatarPath"]),
    created_at: str(raw["created_at"]),
    updated_at: str(raw["updated_at"]),
  };
  if (characterBook !== undefined) card.character_book = characterBook;
  if (depthPrompt !== undefined) card.depth_prompt = depthPrompt;
  if (raw["favorite"] === true) card.favorite = true;
  if (Array.isArray(raw["lorebookIds"])) card.lorebookIds = strArray(raw["lorebookIds"]);
  if (typeof raw["presetId"] === "string" && raw["presetId"] !== "")
    card.presetId = raw["presetId"];
  return card;
}

export function coercePersona(raw: unknown): Persona | null {
  if (!isRecord(raw)) return null;
  const id = raw["id"];
  if (typeof id !== "string" || id === "") return null;
  const persona: Persona = {
    id,
    name: str(raw["name"]),
    description: str(raw["description"]),
    avatarPath: str(raw["avatarPath"]),
    created_at: str(raw["created_at"]),
  };
  if (Array.isArray(raw["lorebookIds"])) persona.lorebookIds = strArray(raw["lorebookIds"]);
  if (typeof raw["lorebookId"] === "string" && raw["lorebookId"] !== "") {
    persona.lorebookId = raw["lorebookId"];
  }
  return persona;
}

/** 新建空白角色卡（id 为 uuid：满足 `[A-Za-z0-9_-]{1,128}`）。 */
export function emptyCharacterCard(): CharacterCard {
  return {
    id: crypto.randomUUID(),
    specVersion: "",
    name: "",
    description: "",
    personality: "",
    scenario: "",
    first_mes: "",
    mes_example: "",
    creator_notes: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    tags: [],
    creator: "",
    character_version: "",
    avatarPath: "",
    created_at: "",
    updated_at: "",
  };
}

/** 导出文件名安全化：只替换文件名非法字符，保留中文名。 */
export function safeExportName(name: string, fallback = "card"): string {
  const safe = name.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "");
  return safe === "" ? fallback : safe;
}

/** base64 → bytes 的容错解码（PNG 卡导入路径：host.fs.readBytes 已是字节，这里用于 base64 字符串来源）。 */
export function decodeBase64(base64: string): Uint8Array {
  return base64ToBytes(base64.replace(/\s+/g, ""));
}

export function createCharactersClient(deps: CharactersDeps): CharactersClient {
  const { kernel, host } = deps;
  let rootCache: string | null = null;

  const rpc = <T>(ns: string, method: string, args: JsonObject = {}): Promise<T> =>
    kernel.rpc<T>(ns, method, args);

  const filesRoot = async (): Promise<string> => {
    if (rootCache === null) rootCache = trimTrailing(await host.fs.filesRoot());
    return rootCache;
  };

  const charactersDir = async (): Promise<string> => joinPath(await filesRoot(), CHARACTERS_DIR);
  const avatarsDir = async (): Promise<string> => joinPath(await charactersDir(), AVATARS_DIR);
  const avatarPathOf = async (id: string): Promise<string> =>
    joinPath(await avatarsDir(), `${id}.png`);

  const ensureDir = async (dir: string): Promise<void> => {
    try {
      await host.fs.mkdir(dir);
    } catch {
      // 目录可能已存在；后续写入失败会在调用方暴露
    }
  };

  return {
    filesRoot,

    async list() {
      const raw = await rpc<unknown>("characters", "list");
      if (!Array.isArray(raw)) return [];
      const cards: CharacterCard[] = [];
      for (const item of raw) {
        const card = coerceCharacterCard(item);
        if (card !== null) cards.push(card);
      }
      return cards;
    },

    async save(card) {
      const raw = await rpc<unknown>("characters", "save", {
        card: card as unknown as JsonObject,
      });
      const saved = coerceCharacterCard(raw);
      return saved ?? card;
    },

    async remove(id) {
      const raw = await rpc<unknown>("characters", "remove", { id });
      return isRecord(raw) && raw["deleted"] === true;
    },

    async setFavorite(id, favorite) {
      await rpc("characters", "setFavorite", { id, favorite });
    },

    async reorder(ids) {
      await rpc("characters", "reorder", { ids });
    },

    async writeAvatar(id, bytes) {
      const dir = await avatarsDir();
      await ensureDir(dir);
      const path = await avatarPathOf(id);
      await host.fs.writeBytes(path, bytes);
      return path;
    },

    async removeAvatar(id) {
      try {
        await host.fs.remove(await avatarPathOf(id));
      } catch {
        // 头像不存在/删除失败不阻断角色卡删除
      }
    },

    async readAvatarDataUrl(card) {
      const path = card.avatarPath;
      if (path === "") return null;
      try {
        const bytes = await host.fs.readBytes(path);
        if (bytes.length === 0) return null;
        return bytesToDataUrl(bytes, mimeOfPath(path));
      } catch {
        return null;
      }
    },

    async writeExport(fileName, data) {
      const dir = joinPath(await filesRoot(), EXPORTS_DIR);
      await ensureDir(dir);
      const path = joinPath(dir, fileName);
      await host.fs.writeBytes(path, data);
      return path;
    },

    async listPersonas() {
      const raw = await rpc<unknown>("chat", "tavern.listPersonas");
      if (!Array.isArray(raw)) return [];
      const out: Persona[] = [];
      for (const item of raw) {
        const persona = coercePersona(item);
        if (persona !== null) out.push(persona);
      }
      return out;
    },

    async putPersona(persona) {
      const raw = await rpc<unknown>("chat", "tavern.putPersona", {
        record: persona as unknown as JsonObject,
      });
      return coercePersona(raw) ?? persona;
    },

    async deletePersona(id) {
      await rpc("chat", "tavern.deletePersona", { id });
    },

    async getActivePersonaId() {
      const raw = await rpc<unknown>("chat", "tavern.getGlobal");
      if (isRecord(raw) && typeof raw["activePersonaId"] === "string")
        return raw["activePersonaId"];
      return "";
    },

    async setActivePersonaId(id) {
      await rpc("chat", "tavern.patchGlobal", {
        patch: { activePersonaId: id === "" ? null : id },
      });
    },
  };
}
