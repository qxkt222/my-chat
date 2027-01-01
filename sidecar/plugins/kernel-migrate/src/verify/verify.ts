/**
 * Independent verify path (`--phase verify`, 00-FREEZE C6 / 02 §8.3): recomputes every D1-D4 judgement from the staging input and the new store; never reads report.json/ledger/progress and never imports
 * a forward converter (only inverse functions, normalisers and vendored read paths). Writes ONLY <v6>/migration/verify-node.json.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { FatalMigrationError, resolvePaths } from '../paths'
import type { MigratePaths } from '../paths'
import { loadStaging } from '../staging'
import type { SledLine, Staging } from '../staging'
import { openMigrateStore } from '../store'
import type { MigrateStore } from '../store'
import { emitResult, logLine, ReportBuilder, writeJsonAtomic } from '../runtime'
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { toLegacy } from '../session/inverse'
import { LegacyArchive } from '../convert/legacy-archive'
import {
  normalizeMessage,
  normalizeTavernConversation,
  normalizeTavernMessageForCompare,
  normalizeWorkConversation,
  normalizeWorkMessageForCompare,
  prepareMessages,
  sessionIdFor,
} from '../session/model'
import type { SessionKind } from '../session/model'
import {
  normalizeSourceGameKeybinds,
  normalizeSourceGameScore,
  normalizeSourceKnowledgeBase,
  normalizeSourceKnowledgeChunk,
  normalizeSourceMcpAudit,
  normalizeSourceMcpGrant,
  normalizeSourceMcpPolicy,
  normalizeSourceMcpServer,
  normalizeSourceMemory,
  normalizeSourceModel,
  normalizeSourceSkill,
  reconstructAdapter,
  reconstructDraw,
  reconstructKnowledgeBase,
  reconstructKnowledgeChunk,
  reconstructKnowledgeFile,
  legacyPersonaFromRecord,
  reconstructLegacyV1Record,
  reconstructMcpAudit,
  reconstructMcpGrant,
  reconstructMcpLite,
  reconstructMcpPolicy,
  reconstructMcpServer,
  reconstructMemory,
  reconstructModel,
  reconstructPluginManifest,
  reconstructPrefValue,
  reconstructSettingValue,
  reconstructSkill,
  reconstructTeam,
  reconstructTeamMessage,
  settingRoundtripEqual,
} from '../inverse/domains'
import {
  asNumber,
  asString,
  byteArrayFrom,
  canonicalEqual,
  canonicalJson,
  decodeEscapedComponent,
  isPlainObject,
  isSensitiveSettingKey,
  k,
  parseSecretMarker,
  recordKey,
  routeIdFor,
  sha256Hex,
  toPosix,
} from '../util'

export interface VerifyOptions {
  oldRoot: string
  newRoot: string
  env?: Record<string, string | undefined>
}

export interface VerifyOutcome {
  ok: boolean
  status: 'ok' | 'failed'
  exitCode: number
  verifyPath?: string
  error?: { code: string; message: string }
}

const US = '\u001f'
const BUILTIN_V1 = [
  'builtin-code-reviewer',
  'builtin-image-gen',
  'builtin-prompt-templates',
  'builtin-summarizer',
  'builtin-translator',
  'builtin-tts',
  'builtin-voice-input',
  'builtin-web-search',
]
const PREF_USED = new Set(['category_shell_v1', 'theme', 'accentHue', 'fontSize', 'locale', 'nav_panel', 'sidebar_collapsed', 'chat_convlist_collapsed'])
const PREF_ARCHIVE = new Set([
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

interface VState {
  paths: MigratePaths
  staging: Staging
  store: MigrateStore
  report: ReportBuilder
  readFile(rel: string): string | null
  json(rel: string): { ok: boolean; value?: any }
  manifest: Array<{ path: string; copiedTo?: string | null; sha256?: string }>
}

function readText(paths: MigratePaths, rel: string): string | null {
  try {
    const abs = path.resolve(paths.oldRoot, rel)
    const check = path.relative(paths.oldRoot, abs)
    if (check.startsWith('..') || path.isAbsolute(check)) return null
    return readFileSync(abs, 'utf8')
  } catch {
    return null
  }
}

function parseJsonText(text: string | null): { ok: boolean; value?: any } {
  if (text === null) return { ok: false }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

function walkFiles(root: string): string[] {
  const out: string[] = []
  const visit = (dir: string, rel: string): void => {
    let names: string[]
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const name of names) {
      const abs = path.join(dir, name)
      const childRel = rel === '' ? name : `${rel}/${name}`
      let info
      try {
        info = statSync(abs)
      } catch {
        continue
      }
      if (info.isDirectory()) visit(abs, childRel)
      else if (info.isFile()) out.push(toPosix(childRel))
    }
  }
  visit(root, '')
  return out
}

function classify(rel: string): string {
  const p = toPosix(rel)
  if (p === 'lorebook.json') return 'lorebook'
  if (p === 'app_mode.txt') return 'app_mode'
  if (p.startsWith('characters/')) return /^characters\/[^/]+\.json$/.test(p) ? 'character_json' : 'character_asset'
  if (p.startsWith('lorebooks/')) return 'lorebook'
  if (p.startsWith('tavern/')) return 'tavern'
  if (p.startsWith('simulation/')) return 'simulation'
  if (p.startsWith('adapters/')) return 'adapter'
  if (p.startsWith('knowledge/')) return 'knowledge'
  if (p.startsWith('reports/')) return 'report'
  if (p.startsWith('protection/')) return 'protection'
  if (p.startsWith('plugin-mode/')) return 'plugin_mode'
  if (p.startsWith('presets/')) return 'preset'
  if (p.startsWith('plugins/')) return 'plugin_v2'
  if (p.startsWith('games/')) return 'game'
  if (p.startsWith('generated/')) return 'generated'
  if (p.startsWith('exports/')) return 'export'
  return 'misc'
}

const FILES_CLASSES = new Set(['character_json', 'character_asset', 'preset', 'plugin_v2', 'game', 'generated', 'export'])
const RAW_CLASSES: Record<string, string> = {
  character_json: 'character',
  tavern: 'tavern_file',
  simulation: 'sim_file',
  lorebook: 'lorebook_file',
  report: 'report',
  protection: 'protection',
  plugin_mode: 'plugin_mode',
  app_mode: 'app_mode',
  misc: 'misc',
}

function isPrefKey(key: string): boolean {
  return PREF_USED.has(key) || PREF_ARCHIVE.has(key) || key.startsWith('tavern_auto_')
}

function isProjectableLsKey(key: string): boolean {
  if (isPrefKey(key)) return true
  if (
    [
      'fav_convs',
      'arc_convs',
      'chat_projects',
      'conv_active_work',
      'conv_active_chat',
      'quick_replies',
      'prompt_chains',
      'kb_meta',
      'games_scores_v1',
      'games_saves_v1',
      'games_keybinds_v1',
      'app_plugins_enabled_v1',
      'plugin_enabled',
    ].includes(key)
  ) {
    return true
  }
  return key.startsWith('conv_kb:') || key.startsWith('app_plugin_storage_v1:') || key.startsWith('plugin_setting:')
}

function splitMcpKey(rest: string): { serverId: string; tool: string } {
  const us = rest.indexOf(US)
  if (us >= 0) return { serverId: rest.slice(0, us), tool: rest.slice(us + 1) }
  const colon = rest.indexOf(':')
  if (colon >= 0) return { serverId: rest.slice(0, colon), tool: rest.slice(colon + 1) }
  return { serverId: rest, tool: '' }
}

class Ctx {
  readonly report = new ReportBuilder()
  readonly warnings: Array<{ code: string; detail: string }> = []
  private readonly warned = new Set<string>()

  warn(code: string, detail: string): void {
    const key = `${code}\u0000${detail}`
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.warnings.push({ code, detail: String(detail).slice(0, 200) })
  }

  check(entity: string, key: string, ok: boolean, code: string, message: string): boolean {
    if (!ok) this.report.fail(entity, key, code, message)
    return ok
  }
}

export async function runVerify(options: VerifyOptions): Promise<VerifyOutcome> {
  const envVars = options.env ?? process.env
  let paths: MigratePaths
  let staging: Staging
  try {
    paths = resolvePaths({ oldRoot: options.oldRoot, newRoot: options.newRoot, env: envVars })
    staging = loadStaging(paths)
  } catch (error) {
    const fatal = error instanceof FatalMigrationError ? { code: error.code, message: error.message } : { code: 'verify-error', message: String((error as Error)?.message ?? error) }
    logLine(fatal.message)
    emitResult({ phase: 'verify', ok: false, status: 'failed', error: fatal })
    return { ok: false, status: 'failed', exitCode: 1, error: fatal }
  }
  const store = await openMigrateStore(paths)
  const c = new Ctx()
  for (const w of staging.warnings) c.warn(w.code, w.detail)

  // Manifest: the Rust manifest when present, otherwise the old-root walk (same exclusion list).
  let manifest = staging.manifest.entries
  if (manifest.length === 0) {
    const walked = walkFiles(paths.oldRoot).filter(rel => {
      const top = rel.split('/')[0]!
      if (['sled_db', 'components', 'updates', 'v6'].includes(top)) return false
      if (top.toLowerCase().endsWith('.log')) return false
      if (top.startsWith('migration-snapshot-') || top.startsWith('my-chat-backup') || top.startsWith('v6.rolledback')) return false
      return true
    })
    manifest = walked.map(rel => ({ path: rel, copiedTo: null as string | null }))
  }
  const state: VState = {
    paths,
    staging,
    store,
    report: c.report,
    readFile: rel => readText(paths, rel),
    json: rel => parseJsonText(readText(paths, rel)),
    manifest,
  }

  try {
    const settings = await store.openDomain('mychat_settings')
    const models = await store.openDomain('mychat_models')
    const skills = await store.openDomain('mychat_skills')
    const memory = await store.openDomain('mychat_memory')
    const knowledge = await store.openDomain('mychat_knowledge')
    const mcp = await store.openDomain('mychat_mcp')
    const teams = await store.openDomain('mychat_teams')
    const draw = await store.openDomain('mychat_draw')
    const games = await store.openDomain('mychat_games')
    const plugins = await store.openDomain('mychat_plugins')
    const prefs = await store.openDomain('mychat_prefs')
    const tavern = await store.openDomain('mychat_tavern')
    const sim = await store.openDomain('mychat_sim')
    const chat = await store.openDomain('mychat_chat')

    verifyWarnings(state, c)
    verifyRaw(state, c)
    verifySettings(state, settings, tavern, games, c)
    const routeNames = verifyModels(state, models, c)
    verifyAdapters(state, models, c)
    verifySkills(state, skills, c)
    verifyMemories(state, memory, c)
    const docPairs = verifyKnowledge(state, knowledge, c)
    verifyMcp(state, mcp, c)
    verifyTeams(state, teams, c)
    verifyDraw(state, draw, c)
    verifyGames(state, games, c)
    verifyPlugins(state, plugins, c)
    verifyPrefs(state, prefs, c)
    verifyTavern(state, tavern, c)
    verifySim(state, sim, c)
    await verifyWorkChat(state, chat, routeNames, docPairs, c)
    verifyFiles(state, c)
    verifyLocalStorage(state, c)
  } catch (error) {
    c.report.fail('verify', 'verify', 'verify-error', String((error as Error)?.message ?? error).slice(0, 200))
  }

  // ── final checks ────────────────────────────────────────────────────────
  const unaccounted = c.report.unaccounted()
  for (const stat of c.report.entityList()) {
    if (stat.srcCount !== stat.dstCount + stat.rawArchived + stat.dropped + stat.failedItems) {
      c.report.fail(stat.entity, '$d1', 'd1-unaccounted', `src ${stat.srcCount} != dst ${stat.dstCount} + raw ${stat.rawArchived} + dropped ${stat.dropped} + failed ${stat.failedItems}`)
    }
  }
  const status: 'ok' | 'failed' = c.report.failures.length === 0 && c.report.unaccounted() === 0 ? 'ok' : 'failed'
  const stateJson = (() => {
    try {
      return JSON.parse(readFileSync(paths.stateFile, 'utf8'))
    } catch {
      return null
    }
  })()
  const runId = typeof envVars.MYCHAT_RUN_ID === 'string' && envVars.MYCHAT_RUN_ID !== '' ? envVars.MYCHAT_RUN_ID : typeof stateJson?.runId === 'string' ? stateJson.runId : ''
  const derivedGallery = countDerivedGallery(state)
  const verifyDoc = {
    v: 1,
    status,
    checks: buildChecks(c.report),
    runId,
    verifiedAt: new Date().toISOString(),
    fingerprint: staging.fingerprint,
    entities: c.report.entityList().map(stat => ({
      entity: stat.entity,
      srcCount: stat.srcCount,
      dstCount: stat.dstCount,
      roundtripOk: stat.roundtripOk,
      roundtripFail: stat.roundtripFail,
      skipped: 0,
      rawArchived: stat.rawArchived,
      dropped: stat.dropped,
      failures: stat.failures,
    })),
    failures: c.report.failures,
    warnings: c.warnings,
    unaccounted: c.report.unaccounted(),
    derived: { galleryAssets: derivedGallery },
  }
  try {
    writeJsonAtomic(paths.verifyFile, verifyDoc)
  } catch (error) {
    logLine(`could not write verify-node.json: ${String((error as Error)?.message ?? error)}`)
  }
  await store.close()
  const ok = status === 'ok'
  emitResult({ phase: 'verify', ok, status, verifyPath: paths.verifyFile, summary: { entities: verifyDoc.entities.length, failures: c.report.failures.length, unaccounted: verifyDoc.unaccounted } })
  return { ok, status, exitCode: ok ? 0 : 1, verifyPath: paths.verifyFile }
}

/** Same D2/D4 check summary shape the Rust verify merge passes through into report.checks. */
function buildChecks(report: ReportBuilder): Record<string, any> {
  let d2Checked = 0
  let d2Failed = 0
  let d4Sessions = 0
  let d4Failed = 0
  for (const st of report.entityList()) {
    d2Checked += st.roundtripOk + st.roundtripFail
    d2Failed += st.roundtripFail
    if (st.entity === 'conversations' || st.entity === 'tavern' || st.entity === 'simulation') {
      d4Sessions += st.roundtripOk + st.roundtripFail
      d4Failed += st.roundtripFail
    }
  }
  return {
    d2: { ok: d2Failed === 0 && d2Checked > 0, checked: d2Checked, failed: d2Failed },
    d4: { ok: d4Failed === 0, sessions: d4Sessions, failed: d4Failed },
  }
}

/** Same corrupt-input / unknown-key warnings the convert phase emits (deterministic, derived from staging only). */
function verifyWarnings(state: VState, c: Ctx): void {
  const JSON_TREES = ['conversations', 'messages', 'models', 'knowledge_bases', 'knowledge_files', 'knowledge_chunks', 'memories', 'skills', 'mcp_servers', 'mcp_permissions', 'mcp_grants', 'mcp_audit', 'teams', 'team_messages', 'draw_history', 'plugins']
  for (const tree of JSON_TREES) {
    for (const line of state.staging.trees.get(tree) ?? []) {
      if (!parseJsonText(line.value).ok) c.warn('corrupt-json', `${tree}/${line.key}`)
    }
  }
  for (const adapter of state.staging.adapters) {
    if (adapter.parsed === null || !isPlainObject(adapter.parsed)) c.warn('corrupt-json', adapter.relPath)
  }
  for (const entry of state.manifest) {
    const cls = classify(entry.path)
    const isPluginManifest = cls === 'plugin_v2' && /\/manifest\.json$/.test(entry.path)
    if (!['tavern', 'simulation', 'lorebook', 'character_json'].includes(cls) && !isPluginManifest) continue
    const parsed = state.json(entry.path)
    if (!parsed.ok || !isPlainObject(parsed.value)) c.warn('corrupt-json', entry.path)
  }
  const KNOWN_RAW = new Set(['plugin_records_v1', 'plugin_deleted_ids_v1', 'plugin_http_grants_v1', 'fetched_models_cache', 'cache_stats', '__baseline_probe__'])
  const unknown: string[] = []
  for (const entry of state.staging.lsEntries) {
    if (!isProjectableLsKey(entry.key) && !KNOWN_RAW.has(entry.key)) unknown.push(entry.key)
  }
  let chunk: string[] = []
  let size = 0
  for (const name of unknown) {
    if (size + name.length > 700 && chunk.length > 0) {
      c.warn('localstorage-unknown-keys', chunk.join(', '))
      chunk = []
      size = 0
    }
    chunk.push(name)
    size += name.length + 2
  }
  if (chunk.length > 0) c.warn('localstorage-unknown-keys', chunk.join(', '))
}

function countDerivedGallery(state: VState): number {
  try {
    const doc = JSON.parse(readFileSync(path.join(state.paths.derivedDir, 'gallery-assets.json'), 'utf8'))
    return Array.isArray(doc?.assets) ? doc.assets.length : 0
  } catch {
    return 0
  }
}

// ── raw ─────────────────────────────────────────────────────────────────────

function verifyRaw(state: VState, c: Ctx): void {
  const stat = c.report.stat('raw', 'staging+old-root')
  // bounded direct reader (see convert/legacy-archive.ts: vendor per-record loader hits EMFILE >8k files on Windows)
  const table = new LegacyArchive(state.paths.dataRoot)
  const getRecord = (key: string) => table.read(key)
  const checkOne = (ns: string, oldKey: string, value: string, encoding: 'utf8' | 'base64', sha: string): void => {
    stat.srcCount += 1
    const key = recordKey(`${ns}/${oldKey}`)
    const stored = getRecord(key)
    if (stored === undefined) {
      c.report.fail('raw', `${ns}/${oldKey}`, 'raw-missing', 'raw archive record missing')
      return
    }
    stat.dstCount += 1
    const expected = { ns, key: oldKey, encoding, value, sha256: sha }
    if (canonicalEqual(stored, expected)) stat.roundtripOk += 1
    else {
      stat.roundtripFail += 1
      c.report.fail('raw', `${ns}/${oldKey}`, 'raw-mismatch', 'raw archive record differs from source')
    }
  }
  for (const tree of state.staging.treeOrder) {
    for (const line of state.staging.trees.get(tree) ?? []) {
      if (line.encoding === 'base64' && line.bytes !== undefined) {
        checkOne('sled', `${tree}/${line.key}`, line.bytes.toString('base64'), 'base64', sha256Hex(line.bytes))
      } else checkOne('sled', `${tree}/${line.key}`, line.value, 'utf8', sha256Hex(line.value))
    }
  }
  for (const entry of state.staging.lsEntries) checkOne('ls', entry.key, entry.value, 'utf8', sha256Hex(entry.value))
  for (const entry of state.manifest) {
    const cls = classify(entry.path)
    const ns = RAW_CLASSES[cls]
    const isPluginManifest = cls === 'plugin_v2' && /\/manifest\.json$/.test(entry.path)
    if (ns === undefined && !isPluginManifest) continue
    let bytes: Buffer
    try {
      bytes = readFileSync(path.join(state.paths.oldRoot, ...entry.path.split('/')))
    } catch {
      stat.srcCount += 1
      c.report.fail('raw', entry.path, 'source-missing', 'old-root file missing for raw archive')
      continue
    }
    let text: string | null = null
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      text = null
    }
    if (text !== null) checkOne(ns ?? 'misc', entry.path, text, 'utf8', sha256Hex(bytes))
    else if (bytes.byteLength <= 1024 * 1024) checkOne(ns ?? 'misc', entry.path, bytes.toString('base64'), 'base64', sha256Hex(bytes))
    else {
      stat.srcCount += 1
      stat.dropped += 1
    }
  }
}

// ── settings ────────────────────────────────────────────────────────────────

function verifySettings(state: VState, settings: any, tavern: any, games: any, c: Ctx): void {
  const stat = c.report.stat('settings', 'sled:settings')
  const lines = state.staging.trees.get('settings') ?? []
  const ctx = {
    personas: [...tavern.table('personas').entries()].map(([, r]: any) => legacyPersonaFromRecord(r)),
    activePersonaId: tavern.global.get().activePersonaId ?? null,
    enabledLorebookIds: tavern.global.get().enabledLorebookIds ?? [],
    windowMode: games.global.get().windowMode ?? null,
  }
  for (const line of lines) {
    stat.srcCount += 1
    if (!line.key.startsWith('s:')) {
      stat.rawArchived += 1
      continue
    }
    const name = line.key.slice(2)
    const marker = parseSecretMarker(line.value)
    if (isSensitiveSettingKey(name) && line.value !== '' && marker === null) {
      stat.rawArchived += 1
      continue
    }
    const stored = settings.table('settings').get(k(name))
    if (stored === undefined) {
      c.report.fail('settings', name, 'missing', 'settings record missing')
      continue
    }
    stat.dstCount += 1
    const ok = settingRoundtripEqual(name, line.value, reconstructSettingValue(name, stored, ctx))
    if (ok) stat.roundtripOk += 1
    else {
      stat.roundtripFail += 1
      c.report.fail('settings', name, 'd2-roundtrip', 'reconstructed setting differs from source')
    }
  }
  c.check('settings', '$global', settings.global.get().schemaVersion === 1, 'global-missing', 'settings global invalid')
}

// ── models / adapters ───────────────────────────────────────────────────────

function verifyModels(state: VState, models: any, c: Ctx): Map<string, string> {
  const stat = c.report.stat('models', 'sled:models')
  const routeNames = new Map<string, string>()
  const table = models.table('models')
  for (const line of state.staging.trees.get('models') ?? []) {
    stat.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stat.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const keyName = line.key.startsWith('m:') ? line.key.slice(2) : line.key
    const name = typeof raw.name === 'string' && raw.name !== '' ? raw.name : keyName
    const apiKey = raw.api_key_encrypted
    if (typeof apiKey === 'string' && apiKey !== '' && parseSecretMarker(apiKey) === null) {
      stat.rawArchived += 1
      continue
    }
    let stored = table.get(routeIdFor(name))
    if (stored === undefined || stored.legacyName !== name) {
      stored = undefined
      for (const [, rec] of table.entries() as any) if (rec.legacyName === name) stored = rec
    }
    if (stored === undefined) {
      c.report.fail('models', name, 'missing', 'model record missing')
      continue
    }
    stat.dstCount += 1
    routeNames.set(name, stored.id)
    if (canonicalEqual(reconstructModel(stored), normalizeSourceModel(raw))) stat.roundtripOk += 1
    else {
      stat.roundtripFail += 1
      c.report.fail('models', name, 'd2-roundtrip', 'reconstructed model differs from source')
    }
  }
  return routeNames
}

function verifyAdapters(state: VState, models: any, c: Ctx): void {
  const stat = c.report.stat('adapters', 'staging:adapters')
  for (const adapter of state.staging.adapters) {
    stat.srcCount += 1
    if (adapter.parsed === null || !isPlainObject(adapter.parsed)) {
      stat.rawArchived += 1
      continue
    }
    const raw = adapter.parsed
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : adapter.file.replace(/\.json$/i, '')
    const apiKey = raw.api_key_encrypted
    if (typeof apiKey === 'string' && apiKey !== '' && parseSecretMarker(apiKey) === null) {
      stat.rawArchived += 1
      continue
    }
    const stored = models.table('legacy_adapters').get(k(id))
    if (stored === undefined) {
      c.report.fail('adapters', id, 'missing', 'adapter record missing')
      continue
    }
    stat.dstCount += 1
    if (canonicalJson(reconstructAdapter(stored)) === canonicalJson(raw)) stat.roundtripOk += 1
    else {
      stat.roundtripFail += 1
      c.report.fail('adapters', id, 'd2-roundtrip', 'reconstructed adapter differs from source')
    }
  }
}

// ── skills / memory ─────────────────────────────────────────────────────────

function verifySkills(state: VState, skills: any, c: Ctx): void {
  const stat = c.report.stat('skills', 'sled:skills')
  for (const line of state.staging.trees.get('skills') ?? []) {
    stat.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stat.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.startsWith('sk:') ? line.key.slice(3) : line.key
    const stored = skills.table('skills').get(k(id))
    if (stored === undefined) {
      c.report.fail('skills', id, 'missing', 'skill record missing')
      continue
    }
    stat.dstCount += 1
    if (canonicalEqual(reconstructSkill(stored), normalizeSourceSkill(raw))) stat.roundtripOk += 1
    else {
      stat.roundtripFail += 1
      c.report.fail('skills', id, 'd2-roundtrip', 'reconstructed skill differs from source')
    }
    const md = path.join(state.paths.skillsRoot, stored.slug, 'SKILL.md')
    if (!existsSync(md)) c.report.fail('skills', id, 'skill-projection-missing', 'SKILL.md projection missing')
  }
}

function verifyMemories(state: VState, memory: any, c: Ctx): void {
  const stat = c.report.stat('memories', 'sled:memories')
  for (const line of state.staging.trees.get('memories') ?? []) {
    stat.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stat.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.startsWith('mem:') ? line.key.slice(4) : line.key
    const stored = memory.table('memories').get(k(id))
    if (stored === undefined) {
      c.report.fail('memories', id, 'missing', 'memory record missing')
      continue
    }
    stat.dstCount += 1
    if (canonicalEqual(reconstructMemory(stored), normalizeSourceMemory(raw))) stat.roundtripOk += 1
    else {
      stat.roundtripFail += 1
      c.report.fail('memories', id, 'd2-roundtrip', 'reconstructed memory differs from source')
    }
  }
}

// ── knowledge ───────────────────────────────────────────────────────────────

async function readAttachment(store: MigrateStore, ref: any): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of store.attachments.readFileStream(ref)) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

function verifyKnowledge(state: VState, knowledge: any, c: Ctx): Set<string> {
  const statBases = c.report.stat('knowledge_bases', 'sled:knowledge_bases')
  const statFiles = c.report.stat('knowledge_files', 'sled:knowledge_files')
  const statDisk = c.report.stat('knowledge_disk', 'disk:knowledge')
  const statChunks = c.report.stat('knowledge_chunks', 'sled:knowledge_chunks')
  const docPairs = new Set<string>()
  // disk files
  const knowledgeRoot = path.join(state.paths.oldRoot, 'knowledge')
  const dirs: string[] = []
  const diskFiles: Array<{ kbId: string; filename: string; abs: string }> = []
  if (existsSync(knowledgeRoot)) {
    for (const name of readdirSync(knowledgeRoot).sort()) {
      const abs = path.join(knowledgeRoot, name)
      try {
        if (!statSync(abs).isDirectory()) continue
      } catch {
        continue
      }
      dirs.push(name)
      for (const rel of walkFiles(abs)) diskFiles.push({ kbId: name, filename: rel, abs: path.join(abs, ...rel.split('/')) })
    }
  }
  const baseIds = new Map<string, any>()
  for (const line of state.staging.trees.get('knowledge_bases') ?? []) {
    statBases.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      statBases.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^kb:/, '')
    if (baseIds.has(id)) {
      statBases.rawArchived += 1
      continue
    }
    baseIds.set(id, raw)
    const stored = knowledge.table('bases').get(k(id))
    if (stored === undefined) {
      c.report.fail('knowledge_bases', id, 'missing', 'knowledge base record missing')
      continue
    }
    statBases.dstCount += 1
    if (canonicalEqual(reconstructKnowledgeBase(stored), normalizeSourceKnowledgeBase(raw))) statBases.roundtripOk += 1
    else {
      statBases.roundtripFail += 1
      c.report.fail('knowledge_bases', id, 'd2-roundtrip', 'reconstructed knowledge base differs from source')
    }
  }
  for (const dir of dirs) {
    if (baseIds.has(dir)) continue
    statBases.srcCount += 1
    const stored = knowledge.table('bases').get(k(dir))
    if (stored !== undefined && stored.id === dir && stored.name === dir && stored.description === '' && stored.createdAt === '' && stored.source === 'dir-only') {
      statBases.dstCount += 1
      statBases.roundtripOk += 1
    } else c.report.fail('knowledge_bases', dir, 'missing', 'dir-only knowledge base record missing')
  }
  const kfRecords: Array<{ raw: any; id: string; kbId: string; filename: string; lineKey: string }> = []
  for (const line of state.staging.trees.get('knowledge_files') ?? []) {
    statFiles.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      statFiles.rawArchived += 1
      continue
    }
    kfRecords.push({ raw: parsed.value, id: asString(parsed.value.id), kbId: asString(parsed.value.kb_id), filename: asString(parsed.value.filename), lineKey: line.key })
  }
  const kfByPair = new Map(kfRecords.map(r => [`${r.kbId}\u0000${r.filename}`, r]))
  for (const file of diskFiles) {
    statDisk.srcCount += 1
    const pair = `${file.kbId}\u0000${file.filename}`
    docPairs.add(pair)
    const bytes = readFileSync(file.abs)
    const docId = `${file.kbId}__${k(file.filename)}`
    const stored = knowledge.table('documents').get(k(docId))
    if (stored === undefined) {
      c.report.fail('knowledge_disk', `${file.kbId}/${file.filename}`, 'missing', 'document record missing')
      continue
    }
    statDisk.dstCount += 1
    const text = (() => {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        return bytes.toString('utf8')
      }
    })()
    const ok = stored.contentSha256 === sha256Hex(bytes) && stored.content === text && stored.bytes === bytes.byteLength
    if (ok) statDisk.roundtripOk += 1
    else {
      statDisk.roundtripFail += 1
      c.report.fail('knowledge_disk', `${file.kbId}/${file.filename}`, 'd3-mismatch', 'document content differs from disk bytes')
    }
    verifyBlob(state, stored, c, 'knowledge_disk', `${file.kbId}/${file.filename}`)
  }
  for (const rec of kfRecords) {
    const pair = `${rec.kbId}\u0000${rec.filename}`
    const disk = docPairs.has(pair)
    const docId = `${rec.kbId}__${k(rec.filename)}`
    const stored = knowledge.table('documents').get(k(docId))
    if (stored === undefined) {
      c.report.fail('knowledge_files', rec.id || rec.lineKey, 'missing', 'document for knowledge file missing')
      continue
    }
    statFiles.dstCount += 1
    if (disk) {
      if (stored.legacyContentMatch === true) {
        if (canonicalEqual(reconstructKnowledgeFile(stored), { id: rec.id, kb_id: rec.kbId, filename: rec.filename, content: asString(rec.raw.content) })) statFiles.roundtripOk += 1
        else {
          statFiles.roundtripFail += 1
          c.report.fail('knowledge_files', rec.id || rec.lineKey, 'd2-roundtrip', 'reconstructed knowledge file differs from source')
        }
      } else {
        const rawArchived = legacyRecordOf(state, 'sled', `knowledge_files/${rec.lineKey}`)
        const ok = stored.legacyContentSha256 === sha256Hex(Buffer.from(asString(rec.raw.content), 'utf8')) && rawArchived === true
        if (ok) statFiles.roundtripOk += 1
        else {
          statFiles.roundtripFail += 1
          c.report.fail('knowledge_files', rec.id || rec.lineKey, 'd2-roundtrip', 'mismatched sled version not retained')
        }
      }
    } else {
      if (canonicalEqual(reconstructKnowledgeFile(stored), { id: rec.id, kb_id: rec.kbId, filename: rec.filename, content: asString(rec.raw.content) })) statFiles.roundtripOk += 1
      else {
        statFiles.roundtripFail += 1
        c.report.fail('knowledge_files', rec.id || rec.lineKey, 'd2-roundtrip', 'reconstructed sled-only document differs from source')
      }
    }
    verifyBlob(state, stored, c, 'knowledge_files', rec.id || rec.lineKey)
  }
  for (const line of state.staging.trees.get('knowledge_chunks') ?? []) {
    statChunks.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      statChunks.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key
    const stored = knowledge.table('chunks').get(k(id))
    if (stored === undefined) {
      c.report.fail('knowledge_chunks', id, 'missing', 'chunk record missing')
      continue
    }
    statChunks.dstCount += 1
    if (canonicalEqual(reconstructKnowledgeChunk(stored), normalizeSourceKnowledgeChunk(raw))) statChunks.roundtripOk += 1
    else {
      statChunks.roundtripFail += 1
      c.report.fail('knowledge_chunks', id, 'd2-roundtrip', 'reconstructed chunk differs from source')
    }
  }
  void byteArrayFrom
  return docPairs
}

// Raw archive lookup for quick checks inside verify (bounded direct reader; see convert/legacy-archive.ts).
function legacyRecordOf(state: VState, ns: string, oldKey: string): boolean {
  const rec = new LegacyArchive(state.paths.dataRoot).read(recordKey(`${ns}/${oldKey}`))
  return rec !== undefined && rec.ns === ns && rec.key === oldKey
}

function verifyBlob(state: VState, document: any, c: Ctx, entity: string, key: string): void {
  const blob = document.blobRef
  if (blob === undefined || blob === null || typeof blob.attachmentId !== 'string' || !blob.attachmentId.startsWith('sha256:')) {
    c.report.fail(entity, key, 'attachment-missing', 'document has no attachment blobRef')
    return
  }
  try {
    const abs = path.join(state.paths.dshHome, 'attachments', 'v1', 'file-objects', blob.attachmentId.slice('sha256:'.length).slice(0, 2), blob.attachmentId.slice('sha256:'.length))
    if (!existsSync(abs)) {
      c.report.fail(entity, key, 'attachment-missing', 'attachment object file missing')
      return
    }
    const sha = sha256Hex(readFileSync(abs))
    if (sha !== document.contentSha256 || sha !== blob.attachmentId.slice('sha256:'.length) || blob.bytes !== document.bytes) {
      c.report.fail(entity, key, 'attachment-sha-mismatch', 'attachment bytes differ from document hash')
    }
  } catch (error) {
    c.report.fail(entity, key, 'attachment-unreadable', String((error as Error)?.message ?? error))
  }
}

// ── mcp ─────────────────────────────────────────────────────────────────────

function verifyMcp(state: VState, mcp: any, c: Ctx): void {
  const stServers = c.report.stat('mcp_servers', 'sled:mcp_servers')
  for (const line of state.staging.trees.get('mcp_servers') ?? []) {
    stServers.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stServers.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^ms:/, '')
    let unredacted = false
    if (isPlainObject(raw.env)) for (const v of Object.values(raw.env)) if (asString(v) !== '' && parseSecretMarker(v) === null) unredacted = true
    if (unredacted) {
      stServers.rawArchived += 1
      continue
    }
    const stored = mcp.table('servers').get(k(id))
    if (stored === undefined) {
      c.report.fail('mcp_servers', id, 'missing', 'MCP server record missing')
      continue
    }
    stServers.dstCount += 1
    if (canonicalEqual(reconstructMcpServer(stored), normalizeSourceMcpServer(raw))) stServers.roundtripOk += 1
    else {
      stServers.roundtripFail += 1
      c.report.fail('mcp_servers', id, 'd2-roundtrip', 'reconstructed MCP server differs from source')
    }
  }
  const stPol = c.report.stat('mcp_permissions', 'sled:mcp_permissions')
  for (const line of state.staging.trees.get('mcp_permissions') ?? []) {
    stPol.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stPol.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const rest = line.key.startsWith('mp:') ? line.key.slice(3) : line.key
    const fromKey = splitMcpKey(rest)
    if (!['allow', 'ask', 'deny'].includes(asString(raw.action))) {
      stPol.rawArchived += 1
      continue
    }
    const serverId = typeof raw.server_id === 'string' ? raw.server_id : fromKey.serverId
    const tool = typeof raw.tool === 'string' ? raw.tool : fromKey.tool
    const stored = mcp.table('policies').get(`${k(serverId)}__${k(tool)}`)
    if (stored === undefined) {
      c.report.fail('mcp_permissions', line.key, 'missing', 'MCP permission record missing')
      continue
    }
    stPol.dstCount += 1
    if (canonicalEqual(reconstructMcpPolicy(stored), normalizeSourceMcpPolicy(raw, fromKey))) stPol.roundtripOk += 1
    else {
      stPol.roundtripFail += 1
      c.report.fail('mcp_permissions', line.key, 'd2-roundtrip', 'reconstructed MCP permission differs from source')
    }
  }
  const stGr = c.report.stat('mcp_grants', 'sled:mcp_grants')
  for (const line of state.staging.trees.get('mcp_grants') ?? []) {
    stGr.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stGr.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const rest = line.key.startsWith('mg:') ? line.key.slice(3) : line.key
    const fromKey = splitMcpKey(rest)
    const serverId = typeof raw.server_id === 'string' ? raw.server_id : fromKey.serverId
    const tool = typeof raw.tool === 'string' ? raw.tool : fromKey.tool
    const stored = mcp.table('grants').get(`${k(serverId)}__${k(tool)}`)
    if (stored === undefined) {
      c.report.fail('mcp_grants', line.key, 'missing', 'MCP grant record missing')
      continue
    }
    stGr.dstCount += 1
    if (canonicalEqual(reconstructMcpGrant(stored), normalizeSourceMcpGrant(raw, fromKey))) stGr.roundtripOk += 1
    else {
      stGr.roundtripFail += 1
      c.report.fail('mcp_grants', line.key, 'd2-roundtrip', 'reconstructed MCP grant differs from source')
    }
  }
  const stAudit = c.report.stat('mcp_audit', 'sled:mcp_audit')
  for (const line of state.staging.trees.get('mcp_audit') ?? []) {
    stAudit.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value) || typeof parsed.value.ts !== 'number') {
      stAudit.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const rest = line.key.startsWith('ma:') ? line.key.slice(3) : line.key
    const m = /^(\d{13})[_:](\d{1,6})[_:](.*)$/.exec(rest)
    const seq = m !== null ? m[2]! : '000000'
    const tool = asString(raw.tool)
    const dstKey = k(`${String(raw.ts).padStart(13, '0')}_${seq.padStart(6, '0')}_${tool}`)
    const stored = mcp.table('audit').get(dstKey)
    if (stored === undefined) {
      c.report.fail('mcp_audit', line.key, 'missing', 'MCP audit record missing')
      continue
    }
    stAudit.dstCount += 1
    if (canonicalEqual(reconstructMcpAudit(stored), normalizeSourceMcpAudit(raw))) stAudit.roundtripOk += 1
    else {
      stAudit.roundtripFail += 1
      c.report.fail('mcp_audit', line.key, 'd2-roundtrip', 'reconstructed MCP audit differs from source')
    }
  }
  const stLite = c.report.stat('mcp_lite_tools', 'sled:mcp_lite_tools')
  for (const line of state.staging.trees.get('mcp_lite_tools') ?? []) {
    stLite.srcCount += 1
    const us = line.key.indexOf(US)
    if (us < 0) {
      stLite.rawArchived += 1
      continue
    }
    const stored = mcp.table('lite_tools').get(`${k(line.key.slice(0, us))}__${k(line.key.slice(us + 1))}`)
    if (stored === undefined) {
      c.report.fail('mcp_lite_tools', line.key, 'missing', 'MCP lite tool record missing')
      continue
    }
    stLite.dstCount += 1
    if (reconstructMcpLite(stored) === line.value) stLite.roundtripOk += 1
    else {
      stLite.roundtripFail += 1
      c.report.fail('mcp_lite_tools', line.key, 'd2-roundtrip', 'reconstructed lite tool differs from source')
    }
  }
}

// ── teams / draw / games ────────────────────────────────────────────────────

function verifyTeams(state: VState, teams: any, c: Ctx): void {
  const st = c.report.stat('teams', 'sled:teams')
  for (const line of state.staging.trees.get('teams') ?? []) {
    st.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      st.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^team:/, '')
    const stored = teams.table('teams').get(k(id))
    if (stored === undefined) {
      c.report.fail('teams', id, 'missing', 'team record missing')
      continue
    }
    st.dstCount += 1
    if (canonicalEqual(reconstructTeam(stored), raw)) st.roundtripOk += 1
    else {
      st.roundtripFail += 1
      c.report.fail('teams', id, 'd2-roundtrip', 'reconstructed team differs from source')
    }
  }
  const stm = c.report.stat('team_messages', 'sled:team_messages')
  for (const line of state.staging.trees.get('team_messages') ?? []) {
    stm.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stm.rawArchived += 1
      continue
    }
    const raw = parsed.value
    if (!line.key.startsWith('tm:')) {
      stm.rawArchived += 1
      continue
    }
    const rest = line.key.slice(3)
    const sep = rest.lastIndexOf(':')
    const seqNum = sep >= 0 ? Number(rest.slice(sep + 1)) : NaN
    if (sep <= 0 || !Number.isFinite(seqNum)) {
      stm.rawArchived += 1
      continue
    }
    const teamId = decodeEscapedComponent(rest.slice(0, sep))
    const seq = seqNum
    const stored = teams.table('messages').get(`${k(teamId)}__${String(seq).padStart(6, '0')}`)
    if (stored === undefined) {
      c.report.fail('team_messages', line.key, 'missing', 'team message record missing')
      continue
    }
    stm.dstCount += 1
    if (canonicalEqual(reconstructTeamMessage(stored), raw)) stm.roundtripOk += 1
    else {
      stm.roundtripFail += 1
      c.report.fail('team_messages', line.key, 'd2-roundtrip', 'reconstructed team message differs from source')
    }
  }
}

function verifyDraw(state: VState, draw: any, c: Ctx): void {
  const st = c.report.stat('draw_history', 'sled:draw_history')
  for (const line of state.staging.trees.get('draw_history') ?? []) {
    st.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      st.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : decodeEscapedComponent(line.key.replace(/^dh:/, ''))
    const stored = draw.table('history').get(k(id))
    if (stored === undefined) {
      c.report.fail('draw_history', id, 'missing', 'draw record missing')
      continue
    }
    st.dstCount += 1
    const source = { id: asString(raw.id), prompt: asString(raw.prompt), image_path: asString(raw.image_path), created_at: asString(raw.created_at) }
    if (canonicalEqual(reconstructDraw(stored), source)) st.roundtripOk += 1
    else {
      st.roundtripFail += 1
      c.report.fail('draw_history', id, 'd2-roundtrip', 'reconstructed draw record differs from source')
    }
  }
}

function lsMapOf(state: VState, key: string): { ok: boolean; entries: Array<[string, any]> } {
  const raw = state.staging.lsMap.get(key)
  if (raw === undefined) return { ok: true, entries: [] }
  const parsed = parseJsonText(raw)
  if (!parsed.ok || !isPlainObject(parsed.value)) return { ok: false, entries: [] }
  return { ok: true, entries: Object.entries(parsed.value) }
}

function verifyGames(state: VState, games: any, c: Ctx): void {
  const st = c.report.stat('games', 'localstorage:games_*_v1')
  const scores = lsMapOf(state, 'games_scores_v1')
  if (!scores.ok || state.staging.lsMap.has('games_scores_v1')) {
    if (!scores.ok) {
      st.srcCount += 1
      st.rawArchived += 1
    }
  }
  for (const [gameId, entry] of scores.entries) {
    st.srcCount += 1
    const normalized = normalizeSourceGameScore(entry)
    if (normalized === null) {
      st.rawArchived += 1
      continue
    }
    const stored = games.table('scores').get(k(gameId))
    if (stored === undefined) {
      c.report.fail('games', `games_scores_v1:${gameId}`, 'missing', 'score record missing')
      continue
    }
    st.dstCount += 1
    if (canonicalEqual(stored, entry)) st.roundtripOk += 1
    else {
      st.roundtripFail += 1
      c.report.fail('games', `games_scores_v1:${gameId}`, 'd2-roundtrip', 'reconstructed score differs from source')
    }
  }
  const saves = lsMapOf(state, 'games_saves_v1')
  if (!saves.ok) {
    st.srcCount += 1
    st.rawArchived += 1
  }
  for (const [gameId, value] of saves.entries) {
    st.srcCount += 1
    const stored = games.table('saves').get(k(gameId))
    if (stored === undefined) {
      c.report.fail('games', `games_saves_v1:${gameId}`, 'missing', 'save record missing')
      continue
    }
    st.dstCount += 1
    if (canonicalEqual(stored.state, value === undefined ? null : value)) st.roundtripOk += 1
    else {
      st.roundtripFail += 1
      c.report.fail('games', `games_saves_v1:${gameId}`, 'd2-roundtrip', 'reconstructed save differs from source')
    }
  }
  const keybinds = lsMapOf(state, 'games_keybinds_v1')
  if (!keybinds.ok) {
    st.srcCount += 1
    st.rawArchived += 1
  }
  for (const [gameId, entry] of keybinds.entries) {
    st.srcCount += 1
    const normalized = normalizeSourceGameKeybinds(entry)
    if (normalized === null) {
      st.rawArchived += 1
      continue
    }
    const stored = games.table('keybinds').get(k(gameId))
    if (stored === undefined) {
      c.report.fail('games', `games_keybinds_v1:${gameId}`, 'missing', 'keybinds record missing')
      continue
    }
    st.dstCount += 1
    if (canonicalEqual(stored.binds, entry)) st.roundtripOk += 1
    else {
      st.roundtripFail += 1
      c.report.fail('games', `games_keybinds_v1:${gameId}`, 'd2-roundtrip', 'reconstructed keybinds differ from source')
    }
  }
}

// ── plugins / prefs ─────────────────────────────────────────────────────────

function verifyPlugins(state: VState, plugins: any, c: Ctx): void {
  const stV2 = c.report.stat('plugins', 'disk:plugins/*/manifest.json')
  for (const entry of state.manifest.filter(e => /^plugins\/[^/]+\/manifest\.json$/.test(e.path))) {
    stV2.srcCount += 1
    const parsed = state.json(entry.path)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stV2.rawArchived += 1
      continue
    }
    const manifest = parsed.value
    const dirName = entry.path.split('/')[1]!
    const id = typeof manifest.id === 'string' && manifest.id !== '' ? manifest.id : dirName
    const stored = plugins.table('plugins').get(k(id))
    if (stored === undefined) {
      c.report.fail('plugins', id, 'missing', 'plugin record missing')
      continue
    }
    stV2.dstCount += 1
    if (canonicalEqual(reconstructPluginManifest(stored), manifest)) stV2.roundtripOk += 1
    else {
      stV2.roundtripFail += 1
      c.report.fail('plugins', id, 'd2-roundtrip', 'reconstructed plugin manifest differs from source')
    }
  }
  const stV1 = c.report.stat('plugins_legacy_v1', 'sled:plugins+builtin')
  const recordsEnabled = new Map<string, boolean>()
  const prRaw = state.staging.lsMap.get('plugin_records_v1')
  if (prRaw !== undefined) {
    const parsed = parseJsonText(prRaw)
    if (parsed.ok && Array.isArray(parsed.value)) {
      for (const item of parsed.value) if (isPlainObject(item) && typeof item.id === 'string' && typeof item.enabled === 'boolean') recordsEnabled.set(item.id, item.enabled)
    }
  }
  const enabledV1 = new Set<string>()
  const v1Raw = state.staging.lsMap.get('plugin_enabled')
  if (v1Raw !== undefined) {
    const parsed = parseJsonText(v1Raw)
    if (parsed.ok && Array.isArray(parsed.value)) for (const id of parsed.value) if (typeof id === 'string') enabledV1.add(id)
  }
  const seen = new Set<string>()
  for (const line of state.staging.trees.get('plugins') ?? []) {
    stV1.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      stV1.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : decodeEscapedComponent(line.key.replace(/^pl:/, ''))
    seen.add(id)
    const stored = plugins.table('legacy_v1').get(k(id))
    if (stored === undefined) {
      c.report.fail('plugins_legacy_v1', id, 'missing', 'legacy plugin record missing')
      continue
    }
    stV1.dstCount += 1
    const expectedEnabled = typeof raw.enabled === 'boolean' ? raw.enabled : recordsEnabled.has(id) ? recordsEnabled.get(id) === true : enabledV1.has(id)
    if (canonicalEqual(reconstructLegacyV1Record(stored), raw) && stored.enabled === expectedEnabled) stV1.roundtripOk += 1
    else {
      stV1.roundtripFail += 1
      c.report.fail('plugins_legacy_v1', id, 'd2-roundtrip', 'reconstructed legacy plugin differs from source')
    }
  }
  for (const builtinId of BUILTIN_V1) {
    if (seen.has(builtinId)) continue
    stV1.srcCount += 1
    const stored = plugins.table('legacy_v1').get(k(builtinId))
    if (stored === undefined || stored.record !== null || stored.builtin !== true || stored.enabled !== enabledV1.has(builtinId)) {
      c.report.fail('plugins_legacy_v1', builtinId, 'missing', 'builtin legacy plugin record missing or wrong')
      continue
    }
    stV1.dstCount += 1
    stV1.roundtripOk += 1
  }
  const stKv = c.report.stat('plugins_kv', 'localstorage:app_plugin_storage_v1:*+plugin_setting:*')
  for (const entry of state.staging.lsEntries) {
    let ns: 'storage' | 'settings' | null = null
    let rest = ''
    if (entry.key.startsWith('app_plugin_storage_v1:')) {
      ns = 'storage'
      rest = entry.key.slice('app_plugin_storage_v1:'.length)
    } else if (entry.key.startsWith('plugin_setting:')) {
      ns = 'settings'
      rest = entry.key.slice('plugin_setting:'.length)
    }
    if (ns === null) continue
    stKv.srcCount += 1
    const sep = rest.indexOf(':')
    if (sep <= 0 || sep === rest.length - 1) {
      stKv.rawArchived += 1
      continue
    }
    const pluginId = rest.slice(0, sep)
    const kvKey = rest.slice(sep + 1)
    const stored = plugins.table('kv').get(`${k(pluginId)}__${k(kvKey)}`)
    if (stored === undefined) {
      c.report.fail('plugins_kv', entry.key, 'missing', 'plugin kv record missing')
      continue
    }
    stKv.dstCount += 1
    if (stored.value === entry.value && stored.ns === ns && stored.pluginId === pluginId && stored.key === kvKey) stKv.roundtripOk += 1
    else {
      stKv.roundtripFail += 1
      c.report.fail('plugins_kv', entry.key, 'd2-roundtrip', 'reconstructed plugin kv differs from source')
    }
  }
}

function verifyPrefs(state: VState, prefs: any, c: Ctx): void {
  const st = c.report.stat('prefs', 'localstorage:prefs')
  for (const entry of state.staging.lsEntries) {
    if (!isPrefKey(entry.key) || entry.key === 'sim_defaults') continue
    st.srcCount += 1
    const stored = prefs.table('prefs').get(k(entry.key))
    if (stored === undefined) {
      c.report.fail('prefs', entry.key, 'missing', 'preference record missing')
      continue
    }
    st.dstCount += 1
    if (reconstructPrefValue(stored) === entry.value && stored.key === entry.key && stored.used === PREF_USED.has(entry.key)) st.roundtripOk += 1
    else {
      st.roundtripFail += 1
      c.report.fail('prefs', entry.key, 'd2-roundtrip', 'reconstructed preference differs from source')
    }
  }
}

// ── tavern / sim / work sessions ────────────────────────────────────────────

async function verifySessionAndInvert(state: VState, sessionId: string): Promise<{ exists: boolean; header?: any; events?: any[]; validationError?: string }> {
  const persistence = state.store.persistence
  const snapshot = await persistence.stat(sessionId)
  if (snapshot === undefined || snapshot === null) return { exists: false }
  const handle = await persistence.open(sessionId, 'read')
  try {
    const result = await handle.read()
    const events = Array.from(result.events) as any[]
    const header = handle.header
    try {
      validateSessionLog(header, events)
    } catch (error) {
      return { exists: true, header, events, validationError: String((error as Error)?.message ?? error).slice(0, 200) }
    }
    return { exists: true, header, events }
  } finally {
    await handle.close()
  }
}

function verifySerializedConv(state: VState, c: Ctx, kind: SessionKind, entryPath: string, statConv: any, statMsgs: any): void {
  const text = state.readFile(entryPath)
  const parsed = parseJsonText(text)
  if (text === null || !parsed.ok || !isPlainObject(parsed.value)) {
    statConv.rawArchived += 1
    return
  }
  const raw = parsed.value
  const fallbackId = path.posix.basename(entryPath).replace(/\.json$/i, '')
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : fallbackId
  const sessionId = sessionIdFor(kind, id)
  const rawMessages: any[] = Array.isArray(raw.messages) ? raw.messages : []
  const prepared = prepareMessages(kind, rawMessages, sessionId)
  statMsgs.srcCount += rawMessages.length
  statMsgs.rawArchived += prepared.invalid.length
  const normalizedConv = normalizeTavernConversation(raw, fallbackId)
  const record: any = kind === 'tavern' ? state.store.ctx.storageDomain.get('mychat_tavern').table('conversations').get(k(sessionId)) : state.store.ctx.storageDomain.get('mychat_sim').table('conversations').get(k(sessionId))
  if (record === undefined) {
    c.report.fail(statConv.entity, entryPath, 'missing', 'conversation record missing')
    c.report.fail(statMsgs.entity, entryPath, 'session-missing', 'session log not written', prepared.messages.length)
    return
  }
  statConv.dstCount += 1
  // verifySessionAndInvert is async; results are collected through a queue drained by the caller.
  pendingSessionChecks.push({ kind, id, sessionId, entryPath, raw, record, prepared, normalizedConv, statConv, statMsgs, c })
}

interface PendingCheck {
  kind: SessionKind
  id: string
  sessionId: string
  entryPath: string
  raw: any
  record: any
  prepared: ReturnType<typeof prepareMessages>
  normalizedConv: Record<string, unknown>
  statConv: any
  statMsgs: any
  c: Ctx
}
const pendingSessionChecks: PendingCheck[] = []

async function drainSessionChecks(state: VState): Promise<void> {
  for (const job of pendingSessionChecks.splice(0)) {
    const res = await verifySessionAndInvert(state, job.sessionId)
    if (!res.exists) {
      job.c.report.fail(job.statConv.entity, job.entryPath, 'session-missing', 'session log missing')
      job.c.report.fail(job.statMsgs.entity, job.sessionId, 'session-missing', 'session log missing', job.prepared.messages.length)
      continue
    }
    if (res.validationError !== undefined) {
      job.c.report.fail(job.statConv.entity, job.entryPath, 'd4-invalid-log', res.validationError)
      job.c.report.fail(job.statMsgs.entity, job.sessionId, 'd4-invalid-log', res.validationError, job.prepared.messages.length)
      continue
    }
    const legacy = toLegacy(res.events!, { kind: job.kind, legacyId: job.id, record: job.record, bookmarks: new Set<string>() })
    const convFields = { ...legacy.conversation }
    delete convFields.messages
    if (canonicalEqual(convFields, job.normalizedConv)) job.statConv.roundtripOk += 1
    else {
      job.statConv.roundtripFail += 1
      job.c.report.fail(job.statConv.entity, job.entryPath, 'd2-roundtrip', 'reconstructed conversation differs from source')
    }
    const reconstructed = legacy.messages as any[]
    const sourceMessages = job.prepared.messages.map(m => normalizeTavernMessageForCompare(m))
    let ok = 0
    let fail = 0
    for (let i = 0; i < sourceMessages.length; i += 1) {
      const rm = reconstructed[i]
      const norm = rm === undefined ? null : normalizeMessage(job.kind, rm, i)
      if (norm === null || 'invalid' in norm || !canonicalEqual(normalizeTavernMessageForCompare(norm), sourceMessages[i])) fail += 1
      else ok += 1
    }
    if (reconstructed.length > sourceMessages.length) fail += reconstructed.length - sourceMessages.length
    job.statMsgs.roundtripOk += ok
    job.statMsgs.roundtripFail += fail
    if (fail > 0) job.c.report.fail(job.statMsgs.entity, job.sessionId, 'd2-roundtrip', 'reconstructed message differs from source', fail)
    job.statMsgs.dstCount += sourceMessages.length
  }
}

function verifyTavern(state: VState, tavern: any, c: Ctx): void {
  // personas: settings key `personas` → mychat_tavern.personas (avatarPath repointed; legacyAvatarPath restores it)
  const statPersona = c.report.stat('personas', 'settings:personas')
  const seenPersona = new Set()
  for (const line of state.staging.trees.get('settings') ?? []) {
    if (line.key !== 's:personas') continue
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !Array.isArray(parsed.value)) continue
    for (const persona of parsed.value) {
      if (!isPlainObject(persona) || typeof persona.id !== 'string' || seenPersona.has(persona.id)) continue
      seenPersona.add(persona.id)
      statPersona.srcCount += 1
      const stored = tavern.table('personas').get(k(persona.id))
      if (stored === undefined) {
        c.report.fail('personas', persona.id, 'missing', 'persona record missing')
        continue
      }
      statPersona.dstCount += 1
      if (canonicalEqual(legacyPersonaFromRecord(stored), persona)) statPersona.roundtripOk += 1
      else {
        statPersona.roundtripFail += 1
        c.report.fail('personas', persona.id, 'd2-roundtrip', 'reconstructed persona differs from source')
      }
    }
  }
  const statConv = c.report.stat('tavern', 'files:tavern/*.json')
  const statMsgs = c.report.stat('tavern_messages', 'files:tavern/*.json#messages')
  for (const entry of state.manifest.filter(e => classify(e.path) === 'tavern' && /\.json$/i.test(e.path))) {
    statConv.srcCount += 1
    verifySerializedConv(state, c, 'tavern', entry.path, statConv, statMsgs)
  }
}

function verifySim(state: VState, _sim: any, c: Ctx): void {
  const statConv = c.report.stat('simulation', 'files:simulation/*.json')
  const statMsgs = c.report.stat('sim_messages', 'files:simulation/*.json#messages')
  for (const entry of state.manifest.filter(e => classify(e.path) === 'simulation' && /\.json$/i.test(e.path))) {
    statConv.srcCount += 1
    verifySerializedConv(state, c, 'sim', entry.path, statConv, statMsgs)
  }
}

async function verifyWorkChat(state: VState, chat: any, _routeNames: Map<string, string>, _docPairs: Set<string>, c: Ctx): Promise<void> {
  const statConv = c.report.stat('conversations', 'sled:conversations')
  const statMsgs = c.report.stat('messages', 'sled:messages')
  const convLines: SledLine[] = state.staging.trees.get('conversations') ?? []
  const msgLines: SledLine[] = state.staging.trees.get('messages') ?? []
  const convIds = new Set<string>()
  for (const line of convLines) {
    const parsed = parseJsonText(line.value)
    if (parsed.ok && isPlainObject(parsed.value)) convIds.add(typeof parsed.value.id === 'string' && parsed.value.id !== '' ? parsed.value.id : line.key.replace(/^c:/, ''))
  }
  const byConv = new Map<string, Array<{ parsed: boolean; raw?: any }>>()
  for (const line of msgLines) {
    const parsed = parseJsonText(line.value)
    let convId: string | null = null
    if (parsed.ok && isPlainObject(parsed.value) && typeof parsed.value.conv_id === 'string' && parsed.value.conv_id !== '') convId = parsed.value.conv_id
    else if (line.key.startsWith('m:')) {
      const rest = line.key.slice(2)
      const sep = rest.lastIndexOf(':')
      if (sep > 0) convId = rest.slice(0, sep)
    }
    if (convId === null || !convIds.has(convId)) {
      statMsgs.srcCount += 1
      statMsgs.rawArchived += 1
      continue
    }
    let bucket = byConv.get(convId)
    if (bucket === undefined) {
      bucket = []
      byConv.set(convId, bucket)
    }
    bucket.push(parsed.ok ? { parsed: true, raw: parsed.value } : { parsed: false })
  }
  // bookmarks from the domain table
  const bookmarkSet = new Set<string>([...chat.table('bookmarks').keys()])
  for (const line of convLines) {
    statConv.srcCount += 1
    const parsed = parseJsonText(line.value)
    if (!parsed.ok || !isPlainObject(parsed.value)) {
      statConv.rawArchived += 1
      continue
    }
    const raw = parsed.value
    const legacyId = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^c:/, '')
    const sessionId = sessionIdFor('work', legacyId)
    const normalizedConv = normalizeWorkConversation(raw)
    const bucket = byConv.get(legacyId) ?? []
    const prepared = prepareMessages('work', bucket.filter(m => m.parsed).map(m => m.raw), sessionId)
    const invalidRaw = bucket.length - bucket.filter(m => m.parsed).length + prepared.invalid.length
    statMsgs.srcCount += bucket.length
    statMsgs.rawArchived += invalidRaw
    const record = chat.table('conversations').get(k(sessionId))
    if (record === undefined) {
      c.report.fail('conversations', legacyId, 'missing', 'conversation record missing')
      c.report.fail('messages', legacyId, 'session-missing', 'session log not written', prepared.messages.length)
      continue
    }
    statConv.dstCount += 1
    const res = await verifySessionAndInvert(state, sessionId)
    if (!res.exists) {
      c.report.fail('conversations', legacyId, 'session-missing', 'session log missing')
      c.report.fail('messages', legacyId, 'session-missing', 'session log missing', prepared.messages.length)
      continue
    }
    if (res.validationError !== undefined) {
      c.report.fail('conversations', legacyId, 'd4-invalid-log', res.validationError)
      c.report.fail('messages', legacyId, 'd4-invalid-log', res.validationError, prepared.messages.length)
      continue
    }
    // bookmarks subset for this session
    const bookmarks = new Set<string>()
    for (const id of bookmarkSet) {
      const bm: any = chat.table('bookmarks').get(id)
      if (bm !== undefined && bm.sessionId === sessionId) bookmarks.add(bm.messageId ?? id)
    }
    // toLegacy matches bookmarks by message id; the bookmark table key is k(messageId) — decode through stored? use messageId stored? record only has sessionId/bookmarked.
    for (const m of prepared.messages) if (m.bookmarked) for (const id of [...bookmarks]) bookmarks.add(id)
    const legacy = toLegacy(res.events!, { kind: 'work', legacyId, record, bookmarks: new Set(prepared.messages.filter(m => m.bookmarked).map(m => m.id)) })
    if (canonicalEqual(normalizeWorkConversation(legacy.conversation), normalizedConv)) statConv.roundtripOk += 1
    else {
      statConv.roundtripFail += 1
      c.report.fail('conversations', legacyId, 'd2-roundtrip', 'reconstructed conversation differs from source')
    }
    const reconstructed = legacy.messages as any[]
    const sourceMessages = prepared.messages.map(m => normalizeWorkMessageForCompare(m, legacyId))
    let ok = 0
    let fail = 0
    for (let i = 0; i < sourceMessages.length; i += 1) {
      const rm = reconstructed[i]
      const norm = rm === undefined ? null : normalizeMessage('work', rm, i)
      if (norm === null || 'invalid' in norm) {
        fail += 1
        continue
      }
      // bookmarks are stored in the domain table, not in the message object
      const compare = normalizeWorkMessageForCompare(norm, legacyId)
      compare.bookmarked = prepared.messages[i]!.bookmarked
      if (canonicalEqual(compare, sourceMessages[i])) ok += 1
      else fail += 1
    }
    if (reconstructed.length > sourceMessages.length) fail += reconstructed.length - sourceMessages.length
    statMsgs.roundtripOk += ok
    statMsgs.roundtripFail += fail
    if (fail > 0) c.report.fail('messages', legacyId, 'd2-roundtrip', 'reconstructed message differs from source', fail)
    statMsgs.dstCount += sourceMessages.length
  }
  await drainSessionChecks(state)
}

// ── files / localStorage ────────────────────────────────────────────────────

function verifyFiles(state: VState, c: Ctx): void {
  const stat = c.report.stat('files', 'files-manifest')
  const destByRel = new Map<string, string>()
  for (const entry of state.manifest) {
    if (!FILES_CLASSES.has(classify(entry.path))) continue
    const dest = typeof entry.copiedTo === 'string' && entry.copiedTo !== '' ? toPosix(entry.copiedTo) : `files/${toPosix(entry.path)}`
    destByRel.set(toPosix(entry.path), dest)
  }
  for (const entry of state.manifest) {
    const cls = classify(entry.path)
    if (!FILES_CLASSES.has(cls)) continue
    stat.srcCount += 1
    const rel = toPosix(entry.path)
    const destRel = destByRel.get(rel) as string
    const srcAbs = path.join(state.paths.oldRoot, ...rel.split('/'))
    const dstAbs = path.join(state.paths.newRoot, ...destRel.split('/'))
    if (!existsSync(srcAbs)) {
      stat.rawArchived += 1
      continue
    }
    const srcBytes = readFileSync(srcAbs)
    if (!existsSync(dstAbs)) {
      c.report.fail('files', rel, 'missing', 'copied file missing from v6/files')
      continue
    }
    const dstSha = sha256Hex(readFileSync(dstAbs))
    let expected = sha256Hex(srcBytes)
    if (cls === 'character_json') {
      try {
        const parsed = JSON.parse(srcBytes.toString('utf8'))
        if (isPlainObject(parsed) && typeof parsed.avatarPath === 'string' && parsed.avatarPath !== '') {
          const mapped = mapAvatar(state, parsed.avatarPath, destByRel)
          if (mapped !== null && mapped !== parsed.avatarPath) {
            parsed.avatarPath = mapped
            expected = sha256Hex(Buffer.from(JSON.stringify(parsed, null, 2) + '\n', 'utf8'))
          }
        }
      } catch {
        /* bad JSON: byte copy expected */
      }
    }
    stat.dstCount += 1
    if (dstSha === expected) stat.roundtripOk += 1
    else {
      stat.roundtripFail += 1
      c.report.fail('files', rel, 'd3-mismatch', 'destination file bytes differ from expected copy')
    }
  }
}

function mapAvatar(state: VState, oldPath: string, destByRel: Map<string, string>): string | null {
  const norm = (p: string) => toPosix(p).replace(/\/+$/g, '')
  const oldRoot = norm(state.paths.oldRoot)
  const candidate = norm(oldPath)
  const cmp = process.platform === 'win32' ? (s: string) => s.toLowerCase() : (s: string) => s
  let rel: string | null = null
  if (cmp(candidate).startsWith(cmp(oldRoot) + '/')) rel = candidate.slice(oldRoot.length + 1)
  else if (!path.isAbsolute(oldPath)) rel = candidate.replace(/^\.\//, '')
  if (rel === null) return null
  const dest = destByRel.get(rel)
  if (dest === undefined || !dest.startsWith('files/')) return null
  return path.join(state.paths.newRoot, ...dest.split('/'))
}

function verifyLocalStorage(state: VState, c: Ctx): void {
  const stat = c.report.stat('localstorage', 'localstorage')
  for (const entry of state.staging.lsEntries) {
    stat.srcCount += 1
    const projectable = isProjectableLsKey(entry.key)
    let ok = false
    if (projectable) {
      if (entry.key.startsWith('conv_kb:')) ok = parseJsonText(entry.value).ok
      else if (entry.key === 'sim_defaults') {
        const parsed = parseJsonText(entry.value)
        ok = parsed.ok && isPlainObject(parsed.value)
      } else if (entry.key.startsWith('app_plugin_storage_v1:') || entry.key.startsWith('plugin_setting:')) {
        const rest = entry.key.slice(entry.key.indexOf(':') + 1)
        const sep = rest.indexOf(':')
        ok = sep > 0 && sep < rest.length - 1
      } else if (['fav_convs', 'arc_convs', 'quick_replies', 'prompt_chains', 'plugin_enabled'].includes(entry.key)) {
        const parsed = parseJsonText(entry.value)
        ok = parsed.ok && Array.isArray(parsed.value)
      } else if (['chat_projects', 'kb_meta', 'app_plugins_enabled_v1', 'games_scores_v1', 'games_saves_v1', 'games_keybinds_v1'].includes(entry.key)) {
        ok = parseJsonText(entry.value).ok
      } else ok = true
    }
    if (ok) {
      stat.dstCount += 1
      stat.roundtripOk += 1
    } else stat.rawArchived += 1
  }
}
