/** Converters: draw_history, games, plugins (v2 user plugins / legacy v1 / kv), prefs. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { MigrateEnv } from './env'
import { clone, isObjectJson, parseJsonSafe, putTyped, setGlobalIdempotent, treeLines } from './env'
import { effectiveManifest } from './manifest'
import {
  kvKeyOf,
  normalizeSourceGameKeybinds,
  normalizeSourceGameScore,
  reconstructDraw,
  reconstructLegacyV1Record,
  reconstructPluginManifest,
  reconstructPrefValue,
} from '../inverse/domains'
import {
  asString,
  canonicalEqual,
  canonicalJson,
  decodeEscapedComponent,
  isPlainObject,
  k,
  toPosix,
} from '../util'

// ── draw_history ────────────────────────────────────────────────────────────

/** old-root relative posix path → copiedTo destination ("files/…") when the manifest copied it. */
export function copiedMap(env: MigrateEnv): Map<string, string> {
  const map = new Map<string, string>()
  for (const entry of effectiveManifest(env).entries) {
    if (typeof entry.copiedTo === 'string' && entry.copiedTo !== '') map.set(toPosix(entry.path), toPosix(entry.copiedTo))
  }
  return map
}

function oldRelativePosix(env: MigrateEnv, absPath: string): string | null {
  const root = env.paths.oldRoot
  const norm = (p: string) => toPosix(p).replace(/\/+$/g, '')
  const a = norm(absPath)
  const r = norm(root)
  const cmp = process.platform === 'win32' ? (s: string) => s.toLowerCase() : (s: string) => s
  if (!cmp(a).startsWith(cmp(r) + '/')) return null
  return a.slice(r.length + 1)
}

export async function convertDraw(env: MigrateEnv): Promise<void> {
  const lines = treeLines(env, 'draw_history')
  const stat = env.report.stat('draw_history', 'sled:draw_history')
  const domain = await env.store.openDomain('mychat_draw')
  try {
    const copied = copiedMap(env)
    const total = lines.length
    let done = 0
    for (const line of lines) {
      stat.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        stat.rawArchived += 1
        env.report.warn('corrupt-json', 'draw_history/' + line.key)
        done += 1
        env.progress.tick('draw_history', done, total, line.key)
        continue
      }
      const raw = parsed.value
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : decodeEscapedComponent(line.key.replace(/^dh:/, ''))
      const legacyImagePath = asString(raw.image_path)
      let imageFile: string | null = null
      if (legacyImagePath !== '') {
        const rel = oldRelativePosix(env, legacyImagePath)
        const dest = rel !== null ? copied.get(rel) : undefined
        if (typeof dest === 'string' && dest.startsWith('files/')) imageFile = dest.slice('files/'.length)
      }
      const record = { id, prompt: asString(raw.prompt), imageFile, legacyImagePath, createdAt: asString(raw.created_at) }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_draw', 'history', key, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        const stored = domain.table('history').get(key)
        const source = { id: asString(raw.id), prompt: asString(raw.prompt), image_path: asString(raw.image_path), created_at: asString(raw.created_at) }
        if (canonicalEqual(reconstructDraw(stored), source)) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('draw_history', id, 'd2-roundtrip', 'reconstructed draw record differs from source')
        }
      } catch (error) {
        env.report.fail('draw_history', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      // R15 derived projection for the gallery domain (written as a sidecar file for kernel-gallery, W6-E).
      env.state.galleryAssets.push({
        id: `draw-${id}`,
        source: 'draw',
        legacyId: id,
        sourceRef: clone(raw),
        relPath: imageFile,
        createdAt: asString(raw.created_at),
      })
      done += 1
      env.progress.tick('draw_history', done, total, id)
    }
    env.report.derived.galleryAssets = env.state.galleryAssets.length
    await setGlobalIdempotent(env, domain, 'mychat_draw', { schemaVersion: 1 })
    env.progress.tick('draw_history', done, total, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}

// ── games ───────────────────────────────────────────────────────────────────

export async function convertGames(env: MigrateEnv): Promise<void> {
  const stat = env.report.stat('games', 'localstorage:games_*_v1')
  const domain = await env.store.openDomain('mychat_games')
  try {
    const parseMap = (lsKey: string): { entries: Array<[string, any]>; bad: boolean } => {
      const raw = env.staging.lsMap.get(lsKey)
      if (raw === undefined) return { entries: [], bad: false }
      const parsed = parseJsonSafe(raw)
      if (!parsed.ok || !isPlainObject(parsed.value)) {
        env.state.lsOutcome.set(lsKey, false)
        env.report.warn('games-invalid-json', lsKey)
        return { entries: [], bad: true }
      }
      env.state.lsOutcome.set(lsKey, true)
      return { entries: Object.entries(parsed.value), bad: false }
    }
    let done = 0
    let total = 0
    for (const key of ['games_scores_v1', 'games_saves_v1', 'games_keybinds_v1']) total += parseMap(key).entries.length

    // scores: { [gameId]: { best, plays, updatedAt } }
    const scores = parseMap('games_scores_v1')
    if (scores.bad) {
      stat.srcCount += 1
      stat.rawArchived += 1
    }
    for (const [gameId, entry] of scores.entries) {
      stat.srcCount += 1
      const normalized = normalizeSourceGameScore(entry)
      if (normalized === null) {
        stat.rawArchived += 1
        env.report.warn('games-invalid-entry', `games_scores_v1:${gameId}`.slice(0, 80))
        done += 1
        env.progress.tick('games', done, total, gameId)
        continue
      }
      const key = k(gameId)
      try {
        const result = await putTyped(env, domain, 'mychat_games', 'scores', key, normalized)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        const stored = domain.table('scores').get(key)
        if (canonicalEqual(stored, clone(entry))) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('games', `games_scores_v1:${gameId}`, 'd2-roundtrip', 'reconstructed score differs from source')
        }
      } catch (error) {
        env.report.fail('games', `games_scores_v1:${gameId}`, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('games', done, total, gameId)
    }

    // saves: { [gameId]: unknown }
    const saves = parseMap('games_saves_v1')
    if (saves.bad) {
      stat.srcCount += 1
      stat.rawArchived += 1
    }
    for (const [gameId, value] of saves.entries) {
      stat.srcCount += 1
      const key = k(gameId)
      try {
        const record = { state: value === undefined ? null : clone(value) }
        const result = await putTyped(env, domain, 'mychat_games', 'saves', key, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        const stored = domain.table('saves').get(key)
        if (canonicalEqual(stored?.state, value === undefined ? null : value)) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('games', `games_saves_v1:${gameId}`, 'd2-roundtrip', 'reconstructed save differs from source')
        }
      } catch (error) {
        env.report.fail('games', `games_saves_v1:${gameId}`, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('games', done, total, gameId)
    }

    // keybinds: { [gameId]: { action: string[] } }
    const keybinds = parseMap('games_keybinds_v1')
    if (keybinds.bad) {
      stat.srcCount += 1
      stat.rawArchived += 1
    }
    for (const [gameId, entry] of keybinds.entries) {
      stat.srcCount += 1
      const normalized = normalizeSourceGameKeybinds(entry)
      if (normalized === null) {
        stat.rawArchived += 1
        env.report.warn('games-invalid-entry', `games_keybinds_v1:${gameId}`.slice(0, 80))
        done += 1
        env.progress.tick('games', done, total, gameId)
        continue
      }
      const key = k(gameId)
      try {
        const result = await putTyped(env, domain, 'mychat_games', 'keybinds', key, { binds: normalized })
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        const stored = domain.table('keybinds').get(key)
        if (canonicalEqual(stored?.binds, clone(entry))) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('games', `games_keybinds_v1:${gameId}`, 'd2-roundtrip', 'reconstructed keybinds differ from source')
        }
      } catch (error) {
        env.report.fail('games', `games_keybinds_v1:${gameId}`, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('games', done, total, gameId)
    }
    await setGlobalIdempotent(env, domain, 'mychat_games', { schemaVersion: 1, windowMode: env.state.windowMode })
    env.progress.tick('games', done, total, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}

// ── plugins ─────────────────────────────────────────────────────────────────

export const BUILTIN_LEGACY_PLUGIN_IDS = [
  'builtin-code-reviewer',
  'builtin-image-gen',
  'builtin-prompt-templates',
  'builtin-summarizer',
  'builtin-translator',
  'builtin-tts',
  'builtin-voice-input',
  'builtin-web-search',
] as const

export function isPluginKvLsKey(key: string): boolean {
  return key.startsWith('app_plugin_storage_v1:') || key.startsWith('plugin_setting:')
}

export function splitPluginKvLsKey(key: string): { ns: 'storage' | 'settings'; pluginId: string; kvKey: string } | null {
  if (key.startsWith('app_plugin_storage_v1:')) {
    const rest = key.slice('app_plugin_storage_v1:'.length)
    const sep = rest.indexOf(':')
    if (sep <= 0 || sep === rest.length - 1) return null
    return { ns: 'storage', pluginId: rest.slice(0, sep), kvKey: rest.slice(sep + 1) }
  }
  if (key.startsWith('plugin_setting:')) {
    const rest = key.slice('plugin_setting:'.length)
    const sep = rest.indexOf(':')
    if (sep <= 0 || sep === rest.length - 1) return null
    return { ns: 'settings', pluginId: rest.slice(0, sep), kvKey: rest.slice(sep + 1) }
  }
  return null
}

export async function convertPlugins(env: MigrateEnv): Promise<void> {
  const domain = await env.store.openDomain('mychat_plugins')
  try {
    // enabled tables from localStorage
    const enabledV2 = new Map<string, boolean>()
    const v2Raw = env.staging.lsMap.get('app_plugins_enabled_v1')
    if (v2Raw !== undefined) {
      const parsed = parseJsonSafe(v2Raw)
      if (parsed.ok && isPlainObject(parsed.value)) {
        let ok = true
        for (const [id, value] of Object.entries(parsed.value)) {
          if (typeof value === 'boolean') enabledV2.set(id, value)
          else ok = false
        }
        env.state.lsOutcome.set('app_plugins_enabled_v1', ok)
      } else {
        env.report.warn('plugins-enabled-bad-json', 'app_plugins_enabled_v1')
        env.state.lsOutcome.set('app_plugins_enabled_v1', false)
      }
    }
    // legacy declarative plugins: a sled record without its own boolean `enabled` falls back to the
    // localStorage plugin_records_v1 mirror, then to the plugin_enabled id list.
    const v1RecordsEnabled = new Map<string, boolean>()
    const v1RecordsRaw = env.staging.lsMap.get('plugin_records_v1')
    if (v1RecordsRaw !== undefined) {
      const parsed = parseJsonSafe(v1RecordsRaw)
      if (parsed.ok && Array.isArray(parsed.value)) {
        for (const item of parsed.value) if (isPlainObject(item) && typeof item.id === 'string' && typeof item.enabled === 'boolean') v1RecordsEnabled.set(item.id, item.enabled)
      }
    }
    const enabledV1 = new Set<string>()
    const v1Raw = env.staging.lsMap.get('plugin_enabled')
    if (v1Raw !== undefined) {
      const parsed = parseJsonSafe(v1Raw)
      if (parsed.ok && Array.isArray(parsed.value) && parsed.value.every((v: unknown) => typeof v === 'string')) {
        for (const id of parsed.value) enabledV1.add(id as string)
        env.state.lsOutcome.set('plugin_enabled', true)
      } else {
        env.report.warn('plugins-enabled-bad-json', 'plugin_enabled')
        env.state.lsOutcome.set('plugin_enabled', false)
      }
    }

    // ── v2 user plugins (old root plugins/<id>/manifest.json) ──────────────
    const statV2 = env.report.stat('plugins', 'disk:plugins/*/manifest.json')
    const manifestEntries = effectiveManifest(env).entries.filter(e => /^plugins\/[^/]+\/manifest\.json$/.test(e.path))
    for (const entry of manifestEntries) {
      statV2.srcCount += 1
      const dirName = entry.path.split('/')[1]!
      const rawText = safeReadText(env, entry.path)
      const parsed = rawText === null ? { ok: false as const } : parseJsonSafe(rawText)
      if (rawText === null || !parsed.ok || !isPlainObject(parsed.value)) {
        statV2.rawArchived += 1
        env.report.warn('corrupt-json', entry.path)
        continue
      }
      const manifest = parsed.value
      const id = typeof manifest.id === 'string' && manifest.id !== '' ? manifest.id : dirName
      const record = {
        id,
        source: 'user-v2' as const,
        enabled: enabledV2.get(id) === true || enabledV2.get(dirName) === true,
        manifest: clone(manifest),
        entry: asString(manifest.entry, 'index.js'),
        dir: `plugins/${dirName}`,
        permissions: Array.isArray(manifest.permissions) ? manifest.permissions.filter((p: unknown) => typeof p === 'string') : [],
        legacy: {},
      }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_plugins', 'plugins', key, record)
        statV2.dstCount += 1
        if (result === 'skipped') statV2.skipped += 1
        const stored = domain.table('plugins').get(key)
        if (canonicalEqual(reconstructPluginManifest(stored), manifest)) statV2.roundtripOk += 1
        else {
          statV2.roundtripFail += 1
          env.report.fail('plugins', id, 'd2-roundtrip', 'reconstructed plugin manifest differs from source')
        }
      } catch (error) {
        env.report.fail('plugins', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      env.progress.tick('plugins', statV2.srcCount, manifestEntries.length, id)
    }
    env.progress.tick('plugins', statV2.srcCount, manifestEntries.length, undefined, true)

    // ── legacy declarative plugins v1 (sled `plugins` + builtin 8) ─────────
    const statV1 = env.report.stat('plugins_legacy_v1', 'sled:plugins+builtin')
    const legacyLines = treeLines(env, 'plugins')
    const seenV1 = new Set<string>()
    let done = 0
    for (const line of legacyLines) {
      statV1.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statV1.rawArchived += 1
        env.report.warn('corrupt-json', 'plugins/' + line.key)
        done += 1
        continue
      }
      const raw = parsed.value
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : decodeEscapedComponent(line.key.replace(/^pl:/, ''))
      seenV1.add(id)
      const builtin = (BUILTIN_LEGACY_PLUGIN_IDS as readonly string[]).includes(id)
      const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : v1RecordsEnabled.has(id) ? v1RecordsEnabled.get(id) === true : enabledV1.has(id)
      const record = { id, enabled, record: clone(raw), builtin }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_plugins', 'legacy_v1', key, record)
        statV1.dstCount += 1
        if (result === 'skipped') statV1.skipped += 1
        const stored = domain.table('legacy_v1').get(key)
        if (canonicalEqual(reconstructLegacyV1Record(stored), raw)) statV1.roundtripOk += 1
        else {
          statV1.roundtripFail += 1
          env.report.fail('plugins_legacy_v1', id, 'd2-roundtrip', 'reconstructed legacy plugin record differs from source')
        }
      } catch (error) {
        env.report.fail('plugins_legacy_v1', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('plugins_legacy_v1', done, legacyLines.length, id)
    }
    for (const builtinId of BUILTIN_LEGACY_PLUGIN_IDS) {
      if (seenV1.has(builtinId)) continue
      statV1.srcCount += 1
      const record = { id: builtinId, enabled: enabledV1.has(builtinId), record: null, builtin: true }
      const key = k(builtinId)
      try {
        const result = await putTyped(env, domain, 'mychat_plugins', 'legacy_v1', key, record)
        statV1.dstCount += 1
        if (result === 'skipped') statV1.skipped += 1
        const stored = domain.table('legacy_v1').get(key)
        if (stored.record === null && stored.builtin === true && stored.id === builtinId && stored.enabled === record.enabled) statV1.roundtripOk += 1
        else {
          statV1.roundtripFail += 1
          env.report.fail('plugins_legacy_v1', builtinId, 'd2-roundtrip', 'builtin legacy plugin record mismatch')
        }
      } catch (error) {
        env.report.fail('plugins_legacy_v1', builtinId, 'write-failed', String((error as Error)?.message ?? error))
      }
    }
    env.progress.tick('plugins_legacy_v1', done, legacyLines.length, undefined, true)

    // ── plugin kv (app_plugin_storage_v1:<id>:<key> / plugin_setting:<id>:<key>) ──
    const statKv = env.report.stat('plugins_kv', 'localstorage:app_plugin_storage_v1:*+plugin_setting:*')
    const kvKeys = env.staging.lsEntries.filter(e => isPluginKvLsKey(e.key))
    for (const entry of kvKeys) {
      statKv.srcCount += 1
      const split = splitPluginKvLsKey(entry.key)
      if (split === null) {
        statKv.rawArchived += 1
        env.report.warn('plugin-kv-bad-key', entry.key.slice(0, 80))
        env.state.lsOutcome.set(entry.key, false)
        continue
      }
      const record = { pluginId: split.pluginId, key: split.kvKey, ns: split.ns, value: entry.value }
      const dstKey = `${k(split.pluginId)}__${k(split.kvKey)}`
      try {
        const result = await putTyped(env, domain, 'mychat_plugins', 'kv', dstKey, record)
        statKv.dstCount += 1
        if (result === 'skipped') statKv.skipped += 1
        env.state.lsOutcome.set(entry.key, true)
        const stored = domain.table('kv').get(dstKey)
        if (kvKeyOf(stored) === entry.key && reconstructPrefValue(stored) === entry.value) statKv.roundtripOk += 1
        else {
          statKv.roundtripFail += 1
          env.report.fail('plugins_kv', entry.key, 'd2-roundtrip', 'reconstructed plugin kv differs from source')
        }
      } catch (error) {
        env.report.fail('plugins_kv', entry.key, 'write-failed', String((error as Error)?.message ?? error))
      }
    }
    env.progress.tick('plugins_kv', statKv.srcCount, kvKeys.length, undefined, true)
    await setGlobalIdempotent(env, domain, 'mychat_plugins', { schemaVersion: 1 })
    void canonicalJson
  } finally {
    await env.store.closeDomain(domain)
  }
}

function safeReadText(env: MigrateEnv, rel: string): string | null {
  try {
    const abs = path.resolve(env.paths.oldRoot, rel)
    const relCheck = path.relative(env.paths.oldRoot, abs)
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return null
    return readFileSync(abs, 'utf8')
  } catch {
    return null
  }
}

// ── prefs (+ localStorage global accounting) ────────────────────────────────

export const PREF_USED_KEYS: ReadonlySet<string> = new Set([
  'category_shell_v1',
  'theme',
  'accentHue',
  'fontSize',
  'locale',
  'nav_panel',
  'sidebar_collapsed',
  'chat_convlist_collapsed',
])

const PREF_ARCHIVE_KEYS: ReadonlySet<string> = new Set([
  'voice.modelTier',
  'my-chat.backupDir',
  'search_history_v1',
  'bg_tasks',
  'work_sub_mode',
  'work_auto_summarize',
  'work_temp_mode',
  'tavern_translate_target',
  'sim_auto_summarize',
  'sim_defaults',
])

function isPrefKey(key: string): boolean {
  return PREF_USED_KEYS.has(key) || PREF_ARCHIVE_KEYS.has(key) || key.startsWith('tavern_auto_')
}

export async function convertPrefs(env: MigrateEnv): Promise<void> {
  const stat = env.report.stat('prefs', 'localstorage:prefs')
  const domain = await env.store.openDomain('mychat_prefs')
  try {
    // sim_defaults is projected into mychat_sim.global.defaults (see convertSim), not into prefs.
    const prefEntries = env.staging.lsEntries.filter(e => isPrefKey(e.key) && e.key !== 'sim_defaults')
    let done = 0
    for (const entry of prefEntries) {
      stat.srcCount += 1
      const record = { key: entry.key, value: entry.value, used: PREF_USED_KEYS.has(entry.key) }
      const key = k(entry.key)
      try {
        const result = await putTyped(env, domain, 'mychat_prefs', 'prefs', key, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        env.state.lsOutcome.set(entry.key, true)
        const stored = domain.table('prefs').get(key)
        if (reconstructPrefValue(stored) === entry.value && stored.key === entry.key && stored.used === record.used) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('prefs', entry.key, 'd2-roundtrip', 'reconstructed preference differs from source')
        }
      } catch (error) {
        env.report.fail('prefs', entry.key, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('prefs', done, prefEntries.length, entry.key)
    }
    await setGlobalIdempotent(env, domain, 'mychat_prefs', { schemaVersion: 1 })
    env.progress.tick('prefs', done, prefEntries.length, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
  accountLocalStorage(env)
}

const LS_DERIVED_CACHE_KEYS: ReadonlySet<string> = new Set(['fetched_models_cache', 'cache_stats', '__baseline_probe__'])
const LS_RAW_ONLY_KEYS: ReadonlySet<string> = new Set(['plugin_records_v1', 'plugin_deleted_ids_v1', 'plugin_http_grants_v1'])

/** D1 accounting for the localStorage layer: every dumped key is either projected or raw-only. */
export function accountLocalStorage(env: MigrateEnv): void {
  const stat = env.report.stat('localstorage', 'localstorage')
  const unknownKeys: string[] = []
  for (const entry of env.staging.lsEntries) {
    stat.srcCount += 1
    const outcome = env.state.lsOutcome.get(entry.key)
    if (outcome === true) {
      stat.dstCount += 1
      stat.roundtripOk += 1
    } else {
      stat.rawArchived += 1
      stat.roundtripOk += 1
      if (outcome === undefined) {
        if (LS_DERIVED_CACHE_KEYS.has(entry.key)) env.report.warn('ls-derived-cache', entry.key)
        else if (LS_RAW_ONLY_KEYS.has(entry.key)) env.report.warn('ls-raw-only', entry.key)
        else {
          env.report.warn('ls-unknown-key', entry.key.slice(0, 80))
          unknownKeys.push(entry.key)
        }
      } else {
        env.report.warn('ls-projection-degraded', entry.key.slice(0, 80))
      }
    }
  }
  if (unknownKeys.length > 0) {
    // 02 §3.5: unknown localStorage keys stay raw and are listed by name in the report warnings.
    let chunk: string[] = []
    let size = 0
    for (const name of unknownKeys) {
      if (size + name.length > 700 && chunk.length > 0) {
        env.report.warn('localstorage-unknown-keys', chunk.join(', '))
        chunk = []
        size = 0
      }
      chunk.push(name)
      size += name.length + 2
    }
    if (chunk.length > 0) env.report.warn('localstorage-unknown-keys', chunk.join(', '))
  }
  if (env.state.rawLsTotal === env.staging.lsEntries.length && env.state.rawLsSkipped === env.state.rawLsTotal) {
    stat.skipped = stat.srcCount
  }
  env.progress.tick('localstorage', stat.srcCount, stat.srcCount, undefined, true)
}
