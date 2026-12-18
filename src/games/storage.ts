// games/storage.ts — 最高分 / 存档 / 键位覆盖的 localStorage 读写（契约 §3）
//
// 全部 try/catch + localStorage 缺失守护：隐私模式、配额满、测试无 DOM 时
// 一律降级（读返回空，写静默忽略），绝不让面板崩。
//
// 键名（冻结，勿改）：
//   games_scores_v1   : Record<gameId, { best, plays, updatedAt }>
//   games_saves_v1    : Record<gameId, unknown>
//   games_keybinds_v1 : Record<gameId, Record<action, string[]>>

import { normalizeKeys } from "./keymap";

export const GAMES_SCORES_KEY = "games_scores_v1";
export const GAMES_SAVES_KEY = "games_saves_v1";
export const GAMES_KEYBINDS_KEY = "games_keybinds_v1";

export interface GameScoreRecord {
  best: number;
  plays: number;
  updatedAt: number;
}

export type ScoresMap = Record<string, GameScoreRecord>;
export type SavesMap = Record<string, unknown>;
export type KeybindsMap = Record<string, Record<string, string[]>>;

function storage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function writeJson(key: string, value: unknown): void {
  try {
    storage()?.setItem(key, JSON.stringify(value));
  } catch {
    // 私密模式 / 配额满：内存状态仍然生效
  }
}

// ── 分数 ─────────────────────────────────────────────────

/** 读取全部最高分记录；坏 JSON / 非对象 / 字段非有限数的条目一律丢弃。 */
export function readScores(): ScoresMap {
  try {
    const parsed = parseJson(storage()?.getItem(GAMES_SCORES_KEY) ?? null);
    if (!isPlainObject(parsed)) return {};
    const out: ScoresMap = {};
    for (const [gameId, value] of Object.entries(parsed)) {
      if (!gameId || !isPlainObject(value)) continue;
      const { best, plays, updatedAt } = value;
      if (!isFiniteNumber(best) || !isFiniteNumber(plays) || !isFiniteNumber(updatedAt)) continue;
      out[gameId] = { best, plays, updatedAt };
    }
    return out;
  } catch {
    return {};
  }
}

export function writeScores(scores: ScoresMap): void {
  writeJson(GAMES_SCORES_KEY, scores);
}

/**
 * 纯函数：根据旧纪录与本局分数算出新纪录。
 * - best = max(prev.best, score)；分数非有限数按 0
 * - plays = prev.plays + 1；updatedAt = now
 * - isNewBest：本局分数严格大于旧 best（首局正分即新纪录；0 分不算）
 */
export function computeScore(
  prev: GameScoreRecord | undefined,
  score: number,
  now: number
): { record: GameScoreRecord; isNewBest: boolean } {
  const safeScore = isFiniteNumber(score) ? score : 0;
  const prevBest = prev && isFiniteNumber(prev.best) ? prev.best : 0;
  const prevPlays = prev && isFiniteNumber(prev.plays) ? prev.plays : 0;
  const updatedAt = isFiniteNumber(now) ? now : Date.now();
  const best = Math.max(prevBest, safeScore);
  return {
    record: { best, plays: prevPlays + 1, updatedAt },
    isNewBest: safeScore > prevBest,
  };
}

/** 读取 → 计算 → 写回 localStorage；返回新纪录与是否新纪录。 */
export function recordScorePersist(
  gameId: string,
  score: number,
  now: number = Date.now()
): { record: GameScoreRecord; isNewBest: boolean } {
  const scores = readScores();
  const result = computeScore(scores[gameId], score, now);
  scores[gameId] = result.record;
  writeScores(scores);
  return result;
}

/** 清掉某游戏的全部持久化数据（删除用户游戏时调用）。 */
export function removeGamePersistent(gameId: string): void {
  const scores = readScores();
  if (gameId in scores) {
    delete scores[gameId];
    writeScores(scores);
  }
  const saves = readSaves();
  if (gameId in saves) {
    delete saves[gameId];
    writeJson(GAMES_SAVES_KEY, saves);
  }
  const keybinds = readKeybinds();
  if (gameId in keybinds) {
    delete keybinds[gameId];
    writeJson(GAMES_KEYBINDS_KEY, keybinds);
  }
}

// ── 存档 ─────────────────────────────────────────────────

/** 读取全部存档；坏 JSON / 非对象 → {}。 */
export function readSaves(): SavesMap {
  try {
    const parsed = parseJson(storage()?.getItem(GAMES_SAVES_KEY) ?? null);
    if (!isPlainObject(parsed)) return {};
    return { ...parsed };
  } catch {
    return {};
  }
}

export function readSave(gameId: string): unknown | null {
  const saves = readSaves();
  if (!Object.prototype.hasOwnProperty.call(saves, gameId)) return null;
  return saves[gameId] ?? null;
}

/**
 * 写存档：`JSON.stringify(state)` 抛错（循环引用等）或返回 `undefined`
 * （函数/undefined/symbol）时忽略，不写盘。
 * @returns 是否实际写入
 */
export function writeSave(gameId: string, state: unknown): boolean {
  if (!gameId) return false;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(state);
  } catch {
    return false;
  }
  if (serialized === undefined) return false;
  const saves = readSaves();
  saves[gameId] = state;
  try {
    storage()?.setItem(GAMES_SAVES_KEY, JSON.stringify(saves));
  } catch {
    return false;
  }
  return true;
}

export function clearSave(gameId: string): void {
  if (!gameId) return;
  const saves = readSaves();
  if (gameId in saves) {
    delete saves[gameId];
    writeJson(GAMES_SAVES_KEY, saves);
  }
}

// ── 键位覆盖 ─────────────────────────────────────────────

/** 读取全部键位覆盖；坏 JSON / 非对象 / 非法动作条目丢弃，键数组经归一化。 */
export function readKeybinds(): KeybindsMap {
  try {
    const parsed = parseJson(storage()?.getItem(GAMES_KEYBINDS_KEY) ?? null);
    if (!isPlainObject(parsed)) return {};
    const out: KeybindsMap = {};
    for (const [gameId, value] of Object.entries(parsed)) {
      if (!gameId || !isPlainObject(value)) continue;
      const actions: Record<string, string[]> = {};
      for (const [action, keys] of Object.entries(value)) {
        if (!action || !Array.isArray(keys)) continue;
        if (!keys.every((k): k is string => typeof k === "string")) continue;
        const normalized = normalizeKeys(keys);
        if (normalized.length > 0) actions[action] = normalized;
      }
      if (Object.keys(actions).length > 0) out[gameId] = actions;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 写入某游戏某动作的键位覆盖（整体替代默认键位）。
 * keys 归一化后为空数组 → 视为删除该动作的覆盖。
 */
export function writeKeybind(gameId: string, action: string, keys: readonly string[]): void {
  if (!gameId || !action) return;
  const all = readKeybinds();
  const actions = { ...(all[gameId] ?? {}) };
  const normalized = normalizeKeys(keys);
  if (normalized.length === 0) {
    delete actions[action];
  } else {
    actions[action] = normalized;
  }
  if (Object.keys(actions).length === 0) {
    delete all[gameId];
  } else {
    all[gameId] = actions;
  }
  writeJson(GAMES_KEYBINDS_KEY, all);
}

/** 删除某游戏的全部键位覆盖（恢复默认）。 */
export function resetKeybind(gameId: string): void {
  if (!gameId) return;
  const all = readKeybinds();
  if (gameId in all) {
    delete all[gameId];
    writeJson(GAMES_KEYBINDS_KEY, all);
  }
}

/** 清空全部键位覆盖。 */
export function resetAllKeybinds(): void {
  writeJson(GAMES_KEYBINDS_KEY, {});
}
