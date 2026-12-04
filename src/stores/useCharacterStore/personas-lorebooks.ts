// stores/useCharacterStore/personas-lorebooks.ts — Persona 与世界书动作（从 useCharacterStore.ts 拆出）
import type { CharacterBook, Persona } from "@/types";
import { dbSaveSetting, deleteItem, getAppDir, writeFile } from "@/lib/tauri";
import { parseLorebook } from "@/lib/lorebook-import";
import type { CharacterGet, CharacterSet, CharacterState } from "./types";
import { nowISO, uuid } from "./utils";

export function createPersonaLorebookActions(
  set: CharacterSet,
  get: CharacterGet
): Pick<
  CharacterState,
  | "savePersona"
  | "createPersona"
  | "removePersona"
  | "setActivePersona"
  | "getActivePersona"
  | "saveGlobalLorebook"
  | "saveLorebook"
  | "toggleLorebookEnabled"
  | "removeLorebook"
  | "importLorebook"
> {
  return {
    savePersona: async (p) => {
      const list = get().personas.map((x) => (x.id === p.id ? p : x));
      set({ personas: list });
      await dbSaveSetting("personas", JSON.stringify(list));
    },

    createPersona: async (name, description) => {
      const p: Persona = { id: uuid(), name, description, avatarPath: "", created_at: nowISO() };
      const list = [...get().personas, p];
      set({ personas: list });
      await dbSaveSetting("personas", JSON.stringify(list));
      return p;
    },

    removePersona: async (id) => {
      const list = get().personas.filter((p) => p.id !== id);
      set({
        personas: list,
        activePersonaId: get().activePersonaId === id ? "" : get().activePersonaId,
      });
      await dbSaveSetting("personas", JSON.stringify(list));
      const appDir = await getAppDir();
      try {
        await deleteItem(`${appDir}/characters/avatars/persona-${id}.png`);
      } catch {
        /* ignore */
      }
    },

    setActivePersona: async (id) => {
      set({ activePersonaId: id });
      await dbSaveSetting("active_persona_id", id);
    },

    getActivePersona: () => {
      return get().personas.find((p) => p.id === get().activePersonaId);
    },

    saveGlobalLorebook: async (book) => {
      const appDir = await getAppDir();
      await writeFile(`${appDir}/lorebook.json`, JSON.stringify(book, null, 2));
      set({ globalLorebook: book });
    },

    saveLorebook: async (id, book) => {
      const appDir = await getAppDir();
      await writeFile(`${appDir}/lorebooks/${id}.json`, JSON.stringify(book, null, 2));
      set((s) => ({ lorebooks: { ...s.lorebooks, [id]: book } }));
    },

    toggleLorebookEnabled: async (id) => {
      const on = get().enabledLorebookIds.includes(id);
      const enabledLorebookIds = on
        ? get().enabledLorebookIds.filter((x) => x !== id)
        : [...get().enabledLorebookIds, id];
      set({ enabledLorebookIds });
      await dbSaveSetting("enabled_lorebooks", JSON.stringify(enabledLorebookIds));
    },

    removeLorebook: async (id) => {
      const appDir = await getAppDir();
      try {
        await deleteItem(`${appDir}/lorebooks/${id}.json`);
      } catch {
        /* ignore */
      }
      set((s) => {
        const lorebooks = { ...s.lorebooks };
        delete lorebooks[id];
        // 从全局启用列表移除
        const enabledLorebookIds = s.enabledLorebookIds.filter((x) => x !== id);
        // 解除 Persona 绑定(数组)
        const personas = s.personas.map((p) => ({
          ...p,
          lorebookIds: (p.lorebookIds || []).filter((x) => x !== id),
        }));
        if (personas.some((p, i) => p.lorebookIds !== s.personas[i]?.lorebookIds)) {
          void dbSaveSetting("personas", JSON.stringify(personas));
        }
        void dbSaveSetting("enabled_lorebooks", JSON.stringify(enabledLorebookIds));
        return { lorebooks, enabledLorebookIds, personas };
      });
    },

    importLorebook: async (rawJson) => {
      const book: CharacterBook | null = parseLorebook(rawJson);
      if (!book) return null;
      const id = uuid();
      await get().saveLorebook(id, book);
      return book;
    },
  };
}
