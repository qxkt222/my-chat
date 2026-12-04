// stores/useCharacterStore/types.ts — 角色 store 的状态类型（从 useCharacterStore.ts 拆出）
import type { StoreApi } from "zustand";
import type {
  CharacterCard,
  CharacterBook,
  Persona,
  PromptPreset,
  PresetRosterIndex,
} from "@/types";

export interface CharacterState {
  characters: CharacterCard[];
  personas: Persona[];
  activePersonaId: string;
  /** 全局世界书(独立于角色内嵌书) */
  globalLorebook: CharacterBook;
  presets: PromptPreset[];
  loaded: boolean;

  load: () => Promise<void>;
  saveCharacter: (card: CharacterCard) => Promise<void>;
  /** input.id 可选——传了就用(头像先落盘时保证路径与卡 id 一致) */
  createCharacter: (
    input: Omit<CharacterCard, "created_at" | "updated_at">
  ) => Promise<CharacterCard>;
  removeCharacter: (id: string) => Promise<void>;
  toggleFavorite: (id: string) => Promise<void>;

  saveAvatar: (id: string, base64: string) => Promise<string>;
  importCharacter: (json: string, avatarBase64?: string | null) => Promise<CharacterCard | null>;
  exportCharacterJson: (id: string) => Promise<string | null>;
  exportCharacterPng: (id: string) => Promise<string | null>;

  savePersona: (p: Persona) => Promise<void>;
  createPersona: (name: string, description: string) => Promise<Persona>;
  removePersona: (id: string) => Promise<void>;
  setActivePersona: (id: string) => Promise<void>;
  getActivePersona: () => Persona | undefined;

  saveGlobalLorebook: (book: CharacterBook) => Promise<void>;
  /** 多本全局世界书(按 id;支持"我的角色"绑定独立世界书) */
  lorebooks: Record<string, CharacterBook>;
  /** 已启用的独立世界书 id 列表(可多本同时生效,与主/角色内嵌/Persana 合并注入) */
  enabledLorebookIds: string[];
  saveLorebook: (id: string, book: CharacterBook) => Promise<void>;
  removeLorebook: (id: string) => Promise<void>;
  /** 切换某本独立世界书的启用状态(多本可同时启用) */
  toggleLorebookEnabled: (id: string) => Promise<void>;
  /** 从酒馆 JSON 导入世界书(独立或角色卡内嵌),返回导入后的 book */
  importLorebook: (rawJson: string) => Promise<CharacterBook | null>;
  /** 从酒馆 JSON 导入预设,返回导入数量 */
  importPresets: (rawJson: string) => Promise<number>;

  savePreset: (p: PromptPreset) => Promise<void>;
  removePreset: (id: string) => Promise<void>;
  getPreset: (id: string) => PromptPreset | undefined;

  // ── 全局条目名册（2026-09-25）──────────────────────────────
  // 开关与顺序都是**全局**的，与角色无关；角色只管自己的提示词与世界书。
  /** 名册索引（包顺序 + 包内顺序），落盘 presets/roster-index.json */
  rosterIndex: PresetRosterIndex | null;
  loadRosterIndex: () => Promise<void>;
  /** 切换某条条目是否参与拼装（全局） */
  togglePresetEnabled: (id: string) => Promise<void>;
  /** 把某条在它所属包内上移/下移一位；到端点时不做任何事 */
  movePresetInGroup: (id: string, dir: -1 | 1) => Promise<void>;
}

export type CharacterSet = StoreApi<CharacterState>["setState"];
export type CharacterGet = StoreApi<CharacterState>["getState"];
