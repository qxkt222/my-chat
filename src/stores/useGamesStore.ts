// stores/useGamesStore.ts — 小游戏状态（契约 docs/games-contract.md §7）
//
// - 内置列表由 GamesPanel 注入（setBuiltin），本 store 不 import @/games/builtin
//   （避免把 34 款游戏拉进面板 chunk 之外 / 单测）。
// - localStorage 三表读写全部走 @/games/storage 的容错函数；窗口模式走 sled
//   settings 的 `games_window_mode`（字面量键，与 audit 设置键读写配对规则对齐）。
// - 用户游戏目录扫描 / zip 导入走 @/games/user-games（真实 IPC fs）。
// - load() 幂等（loaded 为真直接返回）；失败自吞，不崩面板。

import { create } from "zustand";
import { dbGetSetting, dbSaveSetting } from "@/lib/ipc/db";
import { deleteItem, getAppDir } from "@/lib/ipc/fs";
import {
  GAMES_KEYBINDS_KEY,
  GAMES_SAVES_KEY,
  GAMES_SCORES_KEY,
  clearSave as clearSavePersist,
  computeScore,
  readKeybinds,
  readSave,
  readSaves,
  readScores,
  removeGamePersistent,
  resetKeybind as resetKeybindPersist,
  writeKeybind as writeKeybindPersist,
  writeSave as writeSavePersist,
  writeScores,
  type GameScoreRecord,
} from "@/games/storage";
import { normalizeKeys } from "@/games/keymap";
import {
  gamesDirOf,
  importGameZip,
  scanUserGames as scanUserGamesFromDisk,
} from "@/games/user-games";
import type { GameEntry, UserGameEntry } from "@/games/types";

const GAME_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export type GameWindowMode = "inline" | "window";

export interface GamesDataState {
  builtin: GameEntry[];
  userGames: UserGameEntry[];
  userErrors: string[];
  scores: Record<string, GameScoreRecord>;
  saves: Record<string, unknown>;
  keybinds: Record<string, Record<string, string[]>>;
  windowMode: GameWindowMode;
  loaded: boolean;
  scanning: boolean;
}

export interface GamesState extends GamesDataState {
  setBuiltin: (entries: GameEntry[]) => void;
  load: () => Promise<void>;
  scanUserGames: () => Promise<void>;
  recordScore: (gameId: string, score: number) => boolean;
  saveState: (gameId: string, state: unknown) => void;
  loadState: (gameId: string) => unknown | null;
  clearSave: (gameId: string) => void;
  setKeybind: (gameId: string, action: string, keys: string[]) => void;
  resetKeybinds: (gameId: string) => void;
  setWindowMode: (mode: GameWindowMode) => Promise<void>;
  importGame: (sourcePath: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  removeUserGame: (id: string) => Promise<{ ok: boolean; error?: string }>;
  __resetForTests: () => void;
}

function initialData(): GamesDataState {
  return {
    builtin: [],
    userGames: [],
    userErrors: [],
    scores: {},
    saves: {},
    keybinds: {},
    windowMode: "inline",
    loaded: false,
    scanning: false,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function clearLocalStorageKeys(): void {
  for (const key of [GAMES_SCORES_KEY, GAMES_SAVES_KEY, GAMES_KEYBINDS_KEY]) {
    try {
      if (typeof localStorage !== "undefined") localStorage.removeItem(key);
    } catch {
      // 存储不可用：忽略
    }
  }
}

export const useGamesStore = create<GamesState>((set, get) => ({
  ...initialData(),

  setBuiltin: (entries) => {
    set({ builtin: entries });
  },

  load: async () => {
    if (get().loaded) return;
    try {
      const scores = readScores();
      const saves = readSaves();
      const keybinds = readKeybinds();
      let windowMode: GameWindowMode = "inline";
      try {
        const raw = await dbGetSetting("games_window_mode");
        if (raw === "window") windowMode = "window";
      } catch {
        // 读取失败回退默认 inline
      }
      set({ scores, saves, keybinds, windowMode });
      await get().scanUserGames();
      set({ loaded: true });
    } catch {
      set({ loaded: true });
    }
  },

  scanUserGames: async () => {
    set({ scanning: true });
    try {
      const builtinIds = get().builtin.map((g) => g.meta.id);
      const result = await scanUserGamesFromDisk({ builtinIds });
      set({ userGames: result.games, userErrors: result.errors });
    } catch (err) {
      set({ userErrors: [errorMessage(err)] });
    } finally {
      set({ scanning: false });
    }
  },

  recordScore: (gameId, score) => {
    if (!gameId) return false;
    const prev = get().scores[gameId];
    const { record, isNewBest } = computeScore(prev, score, Date.now());
    const next = { ...get().scores, [gameId]: record };
    writeScores(next);
    set({ scores: next });
    return isNewBest;
  },

  saveState: (gameId, state) => {
    if (!gameId) return;
    if (!writeSavePersist(gameId, state)) return;
    set({ saves: { ...get().saves, [gameId]: state } });
  },

  loadState: (gameId) => {
    if (!gameId) return null;
    const saves = get().saves;
    if (Object.prototype.hasOwnProperty.call(saves, gameId)) {
      return saves[gameId] ?? null;
    }
    return readSave(gameId);
  },

  clearSave: (gameId) => {
    if (!gameId) return;
    clearSavePersist(gameId);
    const next = { ...get().saves };
    delete next[gameId];
    set({ saves: next });
  },

  setKeybind: (gameId, action, keys) => {
    if (!gameId || !action) return;
    const all = get().keybinds;
    const actions = { ...(all[gameId] ?? {}) };
    const normalized = normalizeKeys(keys);
    if (normalized.length === 0) {
      delete actions[action];
    } else {
      actions[action] = normalized;
    }
    const next = { ...all };
    if (Object.keys(actions).length === 0) {
      delete next[gameId];
    } else {
      next[gameId] = actions;
    }
    writeKeybindPersist(gameId, action, keys);
    set({ keybinds: next });
  },

  resetKeybinds: (gameId) => {
    if (!gameId) return;
    resetKeybindPersist(gameId);
    const next = { ...get().keybinds };
    delete next[gameId];
    set({ keybinds: next });
  },

  setWindowMode: async (mode) => {
    await dbSaveSetting("games_window_mode", mode);
    set({ windowMode: mode });
  },

  importGame: async (sourcePath) => {
    try {
      const builtinIds = get().builtin.map((g) => g.meta.id);
      const result = await importGameZip(sourcePath, { builtinIds });
      if (!result.ok) return { ok: false, error: result.error };
      await get().scanUserGames();
      return { ok: true, id: result.id };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },

  removeUserGame: async (id) => {
    if (!GAME_ID_RE.test(id)) return { ok: false, error: "无效的游戏 id" };
    try {
      const entry = get().userGames.find((g) => g.meta.id === id);
      let dir: string;
      if (entry) {
        dir = entry.dir;
      } else {
        const appDir = await getAppDir();
        dir = `${gamesDirOf(appDir)}/${id}`;
      }
      await deleteItem(dir);
      removeGamePersistent(id);
      const nextScores = { ...get().scores };
      delete nextScores[id];
      const nextSaves = { ...get().saves };
      delete nextSaves[id];
      const nextKeybinds = { ...get().keybinds };
      delete nextKeybinds[id];
      set({ scores: nextScores, saves: nextSaves, keybinds: nextKeybinds });
      await get().scanUserGames();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  },

  __resetForTests: () => {
    clearLocalStorageKeys();
    set(initialData());
  },
}));

/** 测试辅助：清 localStorage 三键并还原 state（含 builtin 清空）。 */
export function __resetGamesStoreForTests(): void {
  useGamesStore.getState().__resetForTests();
}
