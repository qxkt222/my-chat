// games/store.ts — 小游戏状态存储（0.6.0 适配：分数/存档/键位经内核 `games` ns；用户游戏经 host.fs）
//
// 取代旧 `@/stores/useGamesStore`（localStorage + sled settings + @/lib/ipc/fs）。语义对齐内核契约
// docs/kernel-namespaces.md §games（W5-E `@mychat/kernel-games`）：
//   · 分数   games/listScores → games/recordScore { gameId, score }
//   · 存档   games/listSaves  → games/putSave / games/deleteSave
//   · 键位   games/listKeybinds → games/putKeybinds / games/deleteKeybinds
//   · 窗口模式 games/getGlobal / games/setWindowMode
//   · 移除游戏数据 games/removeGame
//   · 用户游戏目录 = `<filesRoot>/games`（host:fs:appdata/games；v6\files\games），zip 经 lib/zip。
//
// 降级（04-waves W7 验收：杀掉 sidecar → games 仍可玩）：内核不可用（transport / kernel/* 错误）时
// 进入 degraded 模式——分数/存档/键位只在内存保留，面板照常可玩；单次业务校验错误不降级。
// 本模块不依赖 React；面板用 useSyncExternalStore(store.subscribe, store.getState) 订阅。

import type { HostFsApi } from "@/host/types";
import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import { normalizeKeys } from "@/games/keymap";
import { computeScore, type GameScoreRecord } from "@/games/storage";
import {
  exportGameArchive,
  gamesDirOf,
  importGameZip,
  loadUserGameModule,
  scanUserGames as scanUserGamesOnDisk,
  type GameFs,
} from "@/games/user-games";
import type { UserGameEntry } from "@/games/types";
import type { GameShellServices } from "@/games/ui/services";

export type GameWindowMode = "inline" | "window";

export interface GamesSnapshot {
  scores: Record<string, GameScoreRecord>;
  saves: Record<string, unknown>;
  keybinds: Record<string, Record<string, string[]>>;
  userGames: UserGameEntry[];
  userErrors: string[];
  windowMode: GameWindowMode;
  loaded: boolean;
  scanning: boolean;
  /** 内核不可用：分数/存档/键位仅在内存中保留（降级模式）。 */
  degraded: boolean;
  /** 最近一次内核调用失败的说明（null = 无）。 */
  lastError: string | null;
  /** 用户游戏目录（`<filesRoot>/games`；宿主不可用时为空串）。 */
  gamesDir: string;
}

export interface GamesStoreDeps {
  kernel: Pick<KernelClient, "rpc">;
  host: {
    fs: Pick<
      HostFsApi,
      | "list"
      | "readText"
      | "readBytes"
      | "writeText"
      | "writeBytes"
      | "mkdir"
      | "remove"
      | "filesRoot"
    >;
  };
  /** 时钟（测试注入固定时间）。 */
  now?: () => number;
}

export interface ImportGameResult {
  ok: boolean;
  id?: string;
  error?: string;
}

export interface RemoveGameResult {
  ok: boolean;
  error?: string;
}

export interface ExportGameResult {
  ok: boolean;
  path?: string;
  error?: string;
}

export interface GamesStore {
  getState(): GamesSnapshot;
  subscribe(listener: () => void): () => void;
  /** 首次加载：拉内核三表 + 窗口模式，随后扫描用户游戏。幂等。 */
  load(builtinIds?: readonly string[]): Promise<void>;
  /** 强制重拉（降级恢复后的「重试」）：清掉缓存后重新 load。 */
  reload(builtinIds?: readonly string[]): Promise<void>;
  scanUserGames(builtinIds?: readonly string[]): Promise<void>;
  recordScore(gameId: string, score: number): boolean;
  saveState(gameId: string, state: unknown): void;
  loadState(gameId: string): unknown | null;
  clearSave(gameId: string): void;
  setKeybind(gameId: string, action: string, keys: string[]): void;
  resetKeybinds(gameId: string): void;
  setWindowMode(mode: GameWindowMode): Promise<boolean>;
  importGame(sourcePath: string, builtinIds?: readonly string[]): Promise<ImportGameResult>;
  exportGame(id: string): Promise<ExportGameResult>;
  removeUserGame(id: string): Promise<RemoveGameResult>;
  /** 等待所有在途内核写入落定（测试/卸载用；永不 reject）。 */
  flush(): Promise<void>;
}

const GAME_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const WINDOW_MODES: readonly GameWindowMode[] = ["inline", "window"];

function initialSnapshot(): GamesSnapshot {
  return {
    scores: {},
    saves: {},
    keybinds: {},
    userGames: [],
    userErrors: [],
    windowMode: "inline",
    loaded: false,
    scanning: false,
    degraded: false,
    lastError: null,
    gamesDir: "",
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 内核是否「不可用」（而非单次业务校验失败）：
 * 传输层/网关错误码 `kernel/*`、权限拒绝 `permission/*`、或非 RPC 形状的错误（fetch 抛错等）。
 */
export function isKernelUnavailableError(err: unknown): boolean {
  if (!isRecord(err)) return true;
  const code = err["code"];
  if (typeof code !== "string" || code === "") return true;
  return code.startsWith("kernel/") || code.startsWith("permission/");
}

function parseScores(raw: unknown): Record<string, GameScoreRecord> {
  const out: Record<string, GameScoreRecord> = {};
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const gameId = item["gameId"];
    const best = item["best"];
    const plays = item["plays"];
    const updatedAt = item["updatedAt"];
    if (typeof gameId !== "string" || gameId === "") continue;
    if (typeof best !== "number" || !Number.isFinite(best)) continue;
    if (typeof plays !== "number" || !Number.isFinite(plays)) continue;
    if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) continue;
    out[gameId] = { best, plays, updatedAt };
  }
  return out;
}

function parseSaves(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const gameId = item["gameId"];
    if (typeof gameId !== "string" || gameId === "") continue;
    out[gameId] = item["state"] ?? null;
  }
  return out;
}

function parseKeybinds(raw: unknown): Record<string, Record<string, string[]>> {
  const out: Record<string, Record<string, string[]>> = {};
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const gameId = item["gameId"];
    const binds = item["binds"];
    if (typeof gameId !== "string" || gameId === "" || !isRecord(binds)) continue;
    const clean: Record<string, string[]> = {};
    for (const [action, keys] of Object.entries(binds)) {
      if (Array.isArray(keys))
        clean[action] = keys.filter((k): k is string => typeof k === "string");
    }
    out[gameId] = clean;
  }
  return out;
}

function parseWindowMode(global: unknown): GameWindowMode {
  if (isRecord(global)) {
    const mode = global["windowMode"];
    if (mode === "window") return "window";
  }
  return "inline";
}

/** 创建小游戏状态存储（每个面板实例一份；测试各自 createGamesStore）。 */
export function createGamesStore(deps: GamesStoreDeps): GamesStore {
  const { kernel, host } = deps;
  const now = deps.now ?? (() => Date.now());
  let state: GamesSnapshot = initialSnapshot();
  const listeners = new Set<() => void>();
  const inflight = new Set<Promise<unknown>>();
  let filesRootCache: string | null = null;
  let loadPromise: Promise<void> | null = null;
  let builtinIdsCache: readonly string[] = [];

  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const setState = (patch: Partial<GamesSnapshot>): void => {
    state = { ...state, ...patch };
    emit();
  };

  const fail = (err: unknown): void => {
    const message = errorMessage(err);
    if (isKernelUnavailableError(err)) {
      setState({ degraded: true, lastError: message });
    } else {
      setState({ lastError: message });
    }
  };

  /** 记录在途内核写入：失败只降级/记错，不抛。 */
  const track = (task: Promise<unknown>): void => {
    const wrapped = task.catch((err: unknown) => {
      fail(err);
    });
    inflight.add(wrapped);
    void wrapped.finally(() => {
      inflight.delete(wrapped);
    });
  };

  const rpc = <T>(method: string, args: JsonObject = {}): Promise<T> =>
    kernel.rpc<T>("games", method, args);

  const fs = (): GameFs => host.fs;

  const resolveFilesRoot = async (): Promise<string> => {
    if (filesRootCache !== null) return filesRootCache;
    try {
      const root = await host.fs.filesRoot();
      filesRootCache = root;
      return root;
    } catch (err) {
      setState({ userErrors: [errorMessage(err)] });
      return "";
    }
  };

  const resolveGamesDir = async (): Promise<string> => {
    if (state.gamesDir !== "") return state.gamesDir;
    const root = await resolveFilesRoot();
    if (root === "") return "";
    const dir = gamesDirOf(root);
    setState({ gamesDir: dir });
    return dir;
  };

  const scan = async (builtinIds: readonly string[]): Promise<void> => {
    setState({ scanning: true });
    try {
      const dir = await resolveGamesDir();
      if (dir === "") {
        setState({ userGames: [], scanning: false });
        return;
      }
      const result = await scanUserGamesOnDisk(fs(), dir, { builtinIds });
      setState({ userGames: result.games, userErrors: result.errors, scanning: false });
    } catch (err) {
      setState({ userErrors: [errorMessage(err)], scanning: false });
    }
  };

  const store: GamesStore = {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    load(builtinIds = []) {
      builtinIdsCache = builtinIds;
      if (loadPromise !== null) return loadPromise;
      loadPromise = (async () => {
        let degraded = false;
        let lastError: string | null = null;
        const capture = (err: unknown): void => {
          const message = errorMessage(err);
          if (isKernelUnavailableError(err)) degraded = true;
          lastError = message;
        };
        const [scoresRes, savesRes, keybindsRes, globalRes] = await Promise.all([
          rpc<unknown>("listScores").catch((err: unknown) => {
            capture(err);
            return null;
          }),
          rpc<unknown>("listSaves").catch((err: unknown) => {
            capture(err);
            return null;
          }),
          rpc<unknown>("listKeybinds").catch((err: unknown) => {
            capture(err);
            return null;
          }),
          rpc<unknown>("getGlobal").catch((err: unknown) => {
            capture(err);
            return null;
          }),
        ]);
        setState({
          scores: parseScores(scoresRes),
          saves: parseSaves(savesRes),
          keybinds: parseKeybinds(keybindsRes),
          windowMode: parseWindowMode(globalRes),
          degraded,
          lastError,
          loaded: true,
        });
        await scan(builtinIds);
      })();
      return loadPromise;
    },

    reload(builtinIds = []) {
      loadPromise = null;
      builtinIdsCache = builtinIds;
      return store.load(builtinIds);
    },

    scanUserGames(builtinIds = []) {
      builtinIdsCache = builtinIds;
      return scan(builtinIds);
    },

    recordScore(gameId, score) {
      if (!gameId) return false;
      const prev = state.scores[gameId];
      const { record, isNewBest } = computeScore(prev, score, now());
      setState({ scores: { ...state.scores, [gameId]: record } });
      track(
        rpc<{ record?: unknown }>("recordScore", { gameId, score }).then((res) => {
          const server = isRecord(res) && isRecord(res["record"]) ? res["record"] : null;
          if (server === null) return;
          const cur = state.scores[gameId];
          const best = server["best"];
          const plays = server["plays"];
          const updatedAt = server["updatedAt"];
          if (
            typeof best !== "number" ||
            typeof plays !== "number" ||
            typeof updatedAt !== "number" ||
            cur === undefined
          ) {
            return;
          }
          setState({ scores: { ...state.scores, [gameId]: { best, plays, updatedAt } } });
        })
      );
      return isNewBest;
    },

    saveState(gameId, nextState) {
      if (!gameId) return;
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(nextState);
      } catch {
        return; // 不可序列化：与旧行为一致，静默忽略
      }
      if (serialized === undefined) serialized = "null";
      const normalized: unknown = JSON.parse(serialized);
      setState({ saves: { ...state.saves, [gameId]: normalized } });
      track(rpc("putSave", { gameId, state: normalized as JsonValue }));
    },

    loadState(gameId) {
      if (!gameId) return null;
      if (Object.prototype.hasOwnProperty.call(state.saves, gameId)) {
        return state.saves[gameId] ?? null;
      }
      return null;
    },

    clearSave(gameId) {
      if (!gameId) return;
      if (Object.prototype.hasOwnProperty.call(state.saves, gameId)) {
        const next = { ...state.saves };
        delete next[gameId];
        setState({ saves: next });
      }
      track(rpc("deleteSave", { gameId }));
    },

    setKeybind(gameId, action, keys) {
      if (!gameId || !action) return;
      const all = state.keybinds;
      const actions = { ...(all[gameId] ?? {}) };
      const normalized = normalizeKeys(keys);
      if (normalized.length === 0) delete actions[action];
      else actions[action] = normalized;
      const next = { ...all };
      if (Object.keys(actions).length === 0) delete next[gameId];
      else next[gameId] = actions;
      setState({ keybinds: next });
      if (Object.keys(actions).length === 0) track(rpc("deleteKeybinds", { gameId }));
      else track(rpc("putKeybinds", { gameId, binds: actions }));
    },

    resetKeybinds(gameId) {
      if (!gameId) return;
      if (Object.prototype.hasOwnProperty.call(state.keybinds, gameId)) {
        const next = { ...state.keybinds };
        delete next[gameId];
        setState({ keybinds: next });
      }
      track(rpc("deleteKeybinds", { gameId }));
    },

    async setWindowMode(mode) {
      if (!WINDOW_MODES.includes(mode)) return false;
      try {
        await rpc("setWindowMode", { windowMode: mode });
        setState({ windowMode: mode });
        return true;
      } catch (err) {
        fail(err);
        // 内核不可用时仍在本次会话内生效（降级），返回 false 供调用方提示。
        setState({ windowMode: mode });
        return false;
      }
    },

    async importGame(sourcePath, builtinIds = []) {
      try {
        const dir = await resolveGamesDir();
        if (dir === "") return { ok: false, error: errorMessage("宿主文件库不可用") };
        const result = await importGameZip(fs(), sourcePath, { builtinIds, gamesDir: dir });
        if (!result.ok) return { ok: false, error: result.error };
        await scan(builtinIds);
        return { ok: true, id: result.id };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },

    async exportGame(id) {
      try {
        const root = await resolveFilesRoot();
        if (root === "") return { ok: false, error: errorMessage("宿主文件库不可用") };
        const result = await exportGameArchive(fs(), root, id);
        if (!result.ok) return { ok: false, error: result.error };
        return { ok: true, path: result.path };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },

    async removeUserGame(id) {
      if (!GAME_ID_RE.test(id)) return { ok: false, error: "无效的游戏 id" };
      try {
        const dir = await resolveGamesDir();
        if (dir === "") return { ok: false, error: errorMessage("宿主文件库不可用") };
        await fs().remove(`${dir}/${id}`);
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
      try {
        await rpc("removeGame", { gameId: id });
      } catch (err) {
        fail(err);
      }
      const nextScores = { ...state.scores };
      delete nextScores[id];
      const nextSaves = { ...state.saves };
      delete nextSaves[id];
      const nextKeybinds = { ...state.keybinds };
      delete nextKeybinds[id];
      setState({ scores: nextScores, saves: nextSaves, keybinds: nextKeybinds });
      await scan(builtinIdsCache);
      return { ok: true };
    },

    async flush() {
      while (inflight.size > 0) {
        await Promise.all([...inflight]);
      }
    },
  };
  return store;
}

/**
 * 把 GamesStore 适配成 GameShell / KeymapEditor 需要的注入面（分数/存档/键位/提示/文案）。
 * `getKeybinds` 返回 state 中稳定的对象引用（未变化时引用不变），可供 useSyncExternalStore 使用。
 */
export function createShellServices(
  store: GamesStore,
  opts: {
    t: GameShellServices["t"];
    toast: (kind: "success" | "error" | "info" | "warning", message: string) => void;
    fs: GameFs;
  }
): GameShellServices {
  return {
    subscribe: (listener) => store.subscribe(listener),
    getBest: (gameId) => store.getState().scores[gameId]?.best ?? 0,
    getKeybinds: (gameId) => store.getState().keybinds[gameId],
    recordScore: (gameId, score) => store.recordScore(gameId, score),
    saveState: (gameId, nextState) => {
      store.saveState(gameId, nextState);
    },
    loadState: (gameId) => store.loadState(gameId),
    clearSave: (gameId) => {
      store.clearSave(gameId);
    },
    setKeybind: (gameId, action, keys) => {
      store.setKeybind(gameId, action, keys);
    },
    resetKeybinds: (gameId) => {
      store.resetKeybinds(gameId);
    },
    loadUserModule: (entryPath) => loadUserGameModule(opts.fs, entryPath),
    toast: opts.toast,
    t: opts.t,
  };
}
