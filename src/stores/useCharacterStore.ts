// stores/useCharacterStore.ts — 角色 store 入口
//
// 拆分说明（只搬家，不改行为）：
//   useCharacterStore/constants.ts          名册索引文件名 + 内置提示词预设
//   useCharacterStore/load.ts               启动加载（角色/预设/名册/Persona/世界书）
//   useCharacterStore/characters.ts         角色卡 CRUD 与导入导出
//   useCharacterStore/personas-lorebooks.ts Persona 与世界书动作
//   useCharacterStore/presets.ts            预设 CRUD 与名册顺序
//   本文件只保留 create() 组装与初始状态；公开名称（useCharacterStore / ROSTER_INDEX_FILE /
//   BUILTIN_PRESETS）不变。
import { create } from "zustand";
import { BUILTIN_PRESETS } from "./useCharacterStore/constants";
import { createCharacterCardActions } from "./useCharacterStore/characters";
import { createCharacterLoadActions } from "./useCharacterStore/load";
import { createPersonaLorebookActions } from "./useCharacterStore/personas-lorebooks";
import { createCharacterPresetActions } from "./useCharacterStore/presets";
import type { CharacterState } from "./useCharacterStore/types";

// 公开常量（名称与拆分前完全一致）
export { BUILTIN_PRESETS, ROSTER_INDEX_FILE } from "./useCharacterStore/constants";

export const useCharacterStore = create<CharacterState>((set, get) => ({
  characters: [],
  personas: [],
  activePersonaId: "",
  globalLorebook: { entries: [] },
  lorebooks: {},
  enabledLorebookIds: [],
  presets: [...BUILTIN_PRESETS],
  rosterIndex: null,
  loaded: false,

  ...createCharacterLoadActions(set),
  ...createCharacterCardActions(set, get),
  ...createPersonaLorebookActions(set, get),
  ...createCharacterPresetActions(set, get),
}));
