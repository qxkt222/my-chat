/**
 * @mychat/kernel-games — dependency-free core for the `games` namespace (00-FREEZE §5.1 #13, §5.2 #5).
 *
 * The storage domain `mychat_games` (single layout) holds three tables migrated from the legacy
 * localStorage keys (02 §3.4/§4.13):
 *   scores    key = k(gameId) -> { best, plays, updatedAt }
 *   saves     key = k(gameId) -> { state }            (legacy value was arbitrary JSON)
 *   keybinds  key = k(gameId) -> { binds: Record<action, string[]> }
 *   global    { schemaVersion: 1, windowMode: string | null }
 *
 * This module owns every rule (record shape, key escaping, score arithmetic, legacy-map projection)
 * and works against a minimal KV-table interface so it can be unit tested without the DSH runtime.
 * `index.ts` only wraps it as a TypertRemoteService.
 */

export const PACKAGE = '@mychat/kernel-games'
export const GAMES_SCORES_KEY = 'games_scores_v1'
export const GAMES_SAVES_KEY = 'games_saves_v1'
export const GAMES_KEYBINDS_KEY = 'games_keybinds_v1'

/** Storage-domain key escaping (02 §4, identical to kernel-migrate util.k): `[A-Za-z0-9-]` verbatim, else `_<4 hex>`. */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') {
      out += ch
    } else {
      out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

/** Inverse of {@link k}: decode `_XXXX` escapes back to UTF-16 code units. Non-escaped input round-trips unchanged. */
export function unk(key: string): string {
  let out = ''
  for (let i = 0; i < key.length; i += 1) {
    if (key[i] === '_' && i + 4 < key.length && /^[0-9A-Fa-f]{4}$/.test(key.slice(i + 1, i + 5))) {
      out += String.fromCharCode(parseInt(key.slice(i + 1, i + 5), 16))
      i += 4
    } else {
      out += key[i]
    }
  }
  return out
}

export interface GameScoreRecord {
  best: number
  plays: number
  updatedAt: number
}

export interface KvTableLike<T = any> {
  get(key: string): T | undefined
  put(key: string, value: T): Promise<void> | void
  delete(key: string): Promise<boolean> | boolean
  entries(): Iterable<[string, T]>
}

export interface GlobalLike<T = any> {
  get(): T
  set(value: T): Promise<void> | void
}

export interface GamesGlobal {
  schemaVersion: 1
  windowMode: string | null
}

export interface GamesTables {
  scores: KvTableLike<GameScoreRecord>
  saves: KvTableLike<{ state: unknown }>
  keybinds: KvTableLike<{ binds: Record<string, string[]> }>
  global: GlobalLike<GamesGlobal>
}

/** Error with a stable `code` (mapped onto the gateway error envelope). */
export function gamesError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.name = 'GamesError'
  error.code = code
  return error
}

const MAX_ID_LENGTH = 200

export function assertGameId(gameId: unknown): string {
  if (typeof gameId !== 'string' || gameId.length === 0) throw gamesError('games/invalid-game-id', 'gameId must be a non-empty string')
  if (gameId.length > MAX_ID_LENGTH) throw gamesError('games/invalid-game-id', `gameId must be at most ${MAX_ID_LENGTH} characters`)
  return gameId
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validate/normalize a stored score record; returns null for junk (old readers dropped these too). */
export function normalizeScoreRecord(value: unknown): GameScoreRecord | null {
  if (!isPlainObject(value)) return null
  const { best, plays, updatedAt } = value
  if (!isFiniteNumber(best) || !isFiniteNumber(plays) || !isFiniteNumber(updatedAt)) return null
  return { best, plays, updatedAt }
}

/** Pure score arithmetic ported verbatim from v0.5.0 `src/games/storage.ts#computeScore`. */
export function computeScore(
  prev: GameScoreRecord | undefined,
  score: number,
  now: number
): { record: GameScoreRecord; isNewBest: boolean } {
  const safeScore = isFiniteNumber(score) ? score : 0
  const prevBest = prev && isFiniteNumber(prev.best) ? prev.best : 0
  const prevPlays = prev && isFiniteNumber(prev.plays) ? prev.plays : 0
  const updatedAt = isFiniteNumber(now) ? now : Date.now()
  const best = Math.max(prevBest, safeScore)
  return { record: { best, plays: prevPlays + 1, updatedAt }, isNewBest: safeScore > prevBest }
}

/** Normalize a keybind map: `Record<action, string[]>` (non-string entries dropped; junk → null). */
export function normalizeBinds(binds: unknown): Record<string, string[]> | null {
  if (!isPlainObject(binds)) return null
  const out: Record<string, string[]> = {}
  for (const [action, keys] of Object.entries(binds)) {
    if (!Array.isArray(keys)) return null
    out[action] = keys.filter((key): key is string => typeof key === 'string')
  }
  return out
}

/** JSON-round-trip a save payload (undefined → null, matching the migration's `state: value ?? null`). */
export function normalizeSaveState(state: unknown): unknown {
  if (state === undefined) return null
  return JSON.parse(JSON.stringify(state === undefined ? null : state))
}

export interface GamesCore {
  listScores(): Promise<Array<{ gameId: string } & GameScoreRecord>>
  getScore(gameId: string): Promise<({ gameId: string } & GameScoreRecord) | null>
  recordScore(gameId: string, score: number, now?: number): Promise<{ record: GameScoreRecord; isNewBest: boolean }>
  listSaves(): Promise<Array<{ gameId: string; state: unknown }>>
  getSave(gameId: string): Promise<{ gameId: string; state: unknown } | null>
  putSave(gameId: string, state: unknown): Promise<{ gameId: string; state: unknown }>
  deleteSave(gameId: string): Promise<{ deleted: boolean }>
  listKeybinds(): Promise<Array<{ gameId: string; binds: Record<string, string[]> }>>
  getKeybinds(gameId: string): Promise<{ gameId: string; binds: Record<string, string[]> } | null>
  putKeybinds(gameId: string, binds: Record<string, string[]>): Promise<{ gameId: string; binds: Record<string, string[]> }>
  deleteKeybinds(gameId: string): Promise<{ deleted: boolean }>
  removeGame(gameId: string): Promise<{ gameId: string; removed: { score: boolean; save: boolean; keybinds: boolean } }>
  getGlobal(): Promise<GamesGlobal>
  getWindowMode(): Promise<string | null>
  setWindowMode(windowMode: string | null): Promise<GamesGlobal>
  /** Legacy-compat layer: the three v0.5 localStorage maps rebuilt from the domain (same shapes as `src/games/storage.ts`). */
  getLegacyMaps(): Promise<{ games_scores_v1: Record<string, GameScoreRecord>; games_saves_v1: Record<string, unknown>; games_keybinds_v1: Record<string, Record<string, string[]>> }>
}

export function createGamesCore(tables: GamesTables): GamesCore {
  const { scores, saves, keybinds, global } = tables

  const readGlobal = (): GamesGlobal => {
    const current = global.get()
    if (!isPlainObject(current)) return { schemaVersion: 1, windowMode: null }
    return { schemaVersion: 1, windowMode: typeof current.windowMode === 'string' ? current.windowMode : null }
  }

  return {
    async listScores() {
      const out: Array<{ gameId: string } & GameScoreRecord> = []
      for (const [key, raw] of scores.entries()) {
        const record = normalizeScoreRecord(raw)
        if (record !== null) out.push({ gameId: unk(key), ...record })
      }
      out.sort((a, b) => (a.gameId < b.gameId ? -1 : a.gameId > b.gameId ? 1 : 0))
      return out
    },

    async getScore(gameId) {
      const id = assertGameId(gameId)
      const record = normalizeScoreRecord(scores.get(k(id)))
      return record === null ? null : { gameId: id, ...record }
    },

    async recordScore(gameId, score, now = Date.now()) {
      const id = assertGameId(gameId)
      const prev = normalizeScoreRecord(scores.get(k(id))) ?? undefined
      const result = computeScore(prev, typeof score === 'number' ? score : 0, now)
      await scores.put(k(id), result.record)
      return result
    },

    async listSaves() {
      const out: Array<{ gameId: string; state: unknown }> = []
      for (const [key, raw] of saves.entries()) {
        if (!isPlainObject(raw)) continue
        out.push({ gameId: unk(key), state: raw.state === undefined ? null : raw.state })
      }
      out.sort((a, b) => (a.gameId < b.gameId ? -1 : a.gameId > b.gameId ? 1 : 0))
      return out
    },

    async getSave(gameId) {
      const id = assertGameId(gameId)
      const raw = saves.get(k(id))
      if (!isPlainObject(raw)) return null
      return { gameId: id, state: raw.state === undefined ? null : raw.state }
    },

    async putSave(gameId, state) {
      const id = assertGameId(gameId)
      const normalized = normalizeSaveState(state)
      await saves.put(k(id), { state: normalized })
      return { gameId: id, state: normalized }
    },

    async deleteSave(gameId) {
      const id = assertGameId(gameId)
      const deleted = await saves.delete(k(id))
      return { deleted: deleted === true }
    },

    async listKeybinds() {
      const out: Array<{ gameId: string; binds: Record<string, string[]> }> = []
      for (const [key, raw] of keybinds.entries()) {
        if (!isPlainObject(raw)) continue
        const binds = normalizeBinds(raw.binds)
        if (binds !== null) out.push({ gameId: unk(key), binds })
      }
      out.sort((a, b) => (a.gameId < b.gameId ? -1 : a.gameId > b.gameId ? 1 : 0))
      return out
    },

    async getKeybinds(gameId) {
      const id = assertGameId(gameId)
      const raw = keybinds.get(k(id))
      if (!isPlainObject(raw)) return null
      const binds = normalizeBinds(raw.binds)
      return binds === null ? null : { gameId: id, binds }
    },

    async putKeybinds(gameId, binds) {
      const id = assertGameId(gameId)
      const normalized = normalizeBinds(binds)
      if (normalized === null) throw gamesError('games/invalid-keybinds', 'binds must be an object mapping action → string[]')
      await keybinds.put(k(id), { binds: normalized })
      return { gameId: id, binds: normalized }
    },

    async deleteKeybinds(gameId) {
      const id = assertGameId(gameId)
      const deleted = await keybinds.delete(k(id))
      return { deleted: deleted === true }
    },

    async removeGame(gameId) {
      const id = assertGameId(gameId)
      const key = k(id)
      const removedScore = await scores.delete(key)
      const removedSave = await saves.delete(key)
      const removedBinds = await keybinds.delete(key)
      return { gameId: id, removed: { score: removedScore === true, save: removedSave === true, keybinds: removedBinds === true } }
    },

    async getGlobal() {
      return readGlobal()
    },

    async getWindowMode() {
      return readGlobal().windowMode
    },

    async setWindowMode(windowMode) {
      if (windowMode !== null && (typeof windowMode !== 'string' || windowMode.length > 64)) {
        throw gamesError('games/invalid-window-mode', 'windowMode must be a string (≤64 chars) or null')
      }
      const next: GamesGlobal = { schemaVersion: 1, windowMode: windowMode === null ? null : windowMode }
      await global.set(next)
      return next
    },

    async getLegacyMaps() {
      const scoresMap: Record<string, GameScoreRecord> = {}
      for (const [key, raw] of scores.entries()) {
        const record = normalizeScoreRecord(raw)
        if (record !== null) scoresMap[unk(key)] = record
      }
      const savesMap: Record<string, unknown> = {}
      for (const [key, raw] of saves.entries()) {
        if (isPlainObject(raw)) savesMap[unk(key)] = raw.state === undefined ? null : raw.state
      }
      const bindsMap: Record<string, Record<string, string[]>> = {}
      for (const [key, raw] of keybinds.entries()) {
        if (!isPlainObject(raw)) continue
        const binds = normalizeBinds(raw.binds)
        if (binds !== null) bindsMap[unk(key)] = binds
      }
      return { games_scores_v1: scoresMap, games_saves_v1: savesMap, games_keybinds_v1: bindsMap }
    },
  }
}
