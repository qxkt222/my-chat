// stores/useCharacterStore/characters.ts — 角色卡动作（从 useCharacterStore.ts 拆出）
import type { CharacterCard } from "@/types";
import { deleteItem, getAppDir, readFileBytes, writeFile, writeFileBytes } from "@/lib/tauri";
import { buildExportPng, parseCharacterJson, toExportJson } from "@/lib/character-card";
import type { CharacterGet, CharacterSet, CharacterState } from "./types";
import { nowISO, uuid } from "./utils";

export function createCharacterCardActions(
  set: CharacterSet,
  get: CharacterGet
): Pick<
  CharacterState,
  | "saveCharacter"
  | "createCharacter"
  | "removeCharacter"
  | "toggleFavorite"
  | "saveAvatar"
  | "importCharacter"
  | "exportCharacterJson"
  | "exportCharacterPng"
> {
  return {
    saveCharacter: async (card) => {
      const appDir = await getAppDir();
      await writeFile(`${appDir}/characters/${card.id}.json`, JSON.stringify(card, null, 2));
      set((s) => ({
        characters: s.characters.map((c) => (c.id === card.id ? card : c)),
      }));
    },

    createCharacter: async (input) => {
      const card: CharacterCard = {
        ...input,
        id: input.id ?? uuid(),
        created_at: nowISO(),
        updated_at: nowISO(),
      };
      const appDir = await getAppDir();
      await writeFile(`${appDir}/characters/${card.id}.json`, JSON.stringify(card, null, 2));
      set((s) => ({ characters: [...s.characters, card] }));
      return card;
    },

    removeCharacter: async (id) => {
      const appDir = await getAppDir();
      try {
        await deleteItem(`${appDir}/characters/${id}.json`);
      } catch {
        /* ignore */
      }
      try {
        await deleteItem(`${appDir}/characters/avatars/${id}.png`);
      } catch {
        /* ignore */
      }
      set((s) => ({ characters: s.characters.filter((c) => c.id !== id) }));
    },

    toggleFavorite: async (id) => {
      const card = get().characters.find((c) => c.id === id);
      if (!card) return;
      await get().saveCharacter({ ...card, favorite: !card.favorite });
    },

    saveAvatar: async (id, base64) => {
      const appDir = await getAppDir();
      const path = `${appDir}/characters/avatars/${id}.png`;
      await writeFileBytes(path, base64);
      return path;
    },

    importCharacter: async (json, avatarBase64) => {
      const data = parseCharacterJson(json);
      if (!data) return null;
      const card: CharacterCard = {
        ...data,
        id: uuid(),
        created_at: nowISO(),
        updated_at: nowISO(),
        avatarPath: "",
      };
      if (avatarBase64) {
        card.avatarPath = await get().saveAvatar(card.id, avatarBase64);
      }
      const appDir = await getAppDir();
      await writeFile(`${appDir}/characters/${card.id}.json`, JSON.stringify(card, null, 2));
      set((s) => ({ characters: [...s.characters, card] }));
      return card;
    },

    exportCharacterJson: async (id) => {
      const card = get().characters.find((c) => c.id === id);
      if (!card) return null;
      return toExportJson(card);
    },

    exportCharacterPng: async (id) => {
      const card = get().characters.find((c) => c.id === id);
      if (!card || !card.avatarPath) return null;
      const avatarBase64 = await readFileBytes(card.avatarPath);
      return buildExportPng(avatarBase64, toExportJson(card));
    },
  };
}
