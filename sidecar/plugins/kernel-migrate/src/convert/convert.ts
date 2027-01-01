/**
 * Convert phase orchestration (02 §7.3 order): raw archive → domains (meta last) → files → sessions → moved-settings check → meta. Writes ledger/*.jsonl, progress.json, report.json; never touches state.json or the old root.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { FatalMigrationError, resolvePaths } from '../paths'
import type { MigratePaths } from '../paths'
import { loadStaging } from '../staging'
import type { Staging } from '../staging'
import { createEnv, putTyped, setGlobalIdempotent } from './env'
import type { MigrateEnv } from './env'
import { sweepStaleTmpFiles } from '../atomic'
import { emitResult, logLine, ReportBuilder, writeJsonAtomic } from '../runtime'
import { convertRawArchive } from './raw'
import { convertAdapters, convertModels, convertSettings } from './settings-models'
import { convertMemories, convertSkills } from './skills-memory'
import { convertKnowledge } from './knowledge'
import { convertMcp, convertTeams } from './mcp-teams'
import { convertDraw, convertGames, convertPlugins, convertPrefs } from './misc-domains'
import { convertTavern, convertSim } from './rp'
import { convertChat } from './chat'
import { convertFiles } from './files'
import { writeAllSessions } from './sessions-pass'
import { legacyPersonaFromRecord, reconstructSettingValue, settingRoundtripEqual } from '../inverse/domains'
import { k, nowIso } from '../util'

export interface ConvertOptions {
  oldRoot: string
  newRoot: string
  force?: boolean
  env?: Record<string, string | undefined>
}

export interface ConvertOutcome {
  ok: boolean
  status: 'complete' | 'partial' | 'failed'
  exitCode: number
  reportPath?: string
  error?: { code: string; message: string }
  summary?: Record<string, unknown>
}

export function computeFingerprint(staging: Staging): string {
  return staging.fingerprint
}

function readSledSchema(env: MigrateEnv): number | null {
  for (const line of env.staging.trees.get('db_meta') ?? []) {
    if (line.key === 'meta:version' || line.key.endsWith(':version')) {
      const n = Number(line.value.trim())
      if (Number.isFinite(n) && Number.isInteger(n)) return n
    }
  }
  try {
    const text = readFileSync(path.join(env.paths.oldRoot, 'schema_version.txt'), 'utf8').trim()
    const n = Number(text)
    if (Number.isFinite(n) && Number.isInteger(n)) return n
  } catch {
    /* absent */
  }
  return null
}

function readAppMode(env: MigrateEnv): string | null {
  try {
    const text = readFileSync(path.join(env.paths.oldRoot, 'app_mode.txt'), 'utf8').trim().toLowerCase()
    if (text === 'normal' || text === 'plugin') return text
    if (text !== '') return text.slice(0, 32)
  } catch {
    /* absent */
  }
  return null
}

/** Scan CLI-written artefacts for old ciphertext prefixes and redaction markers (should be zero). */
function countLeaks(paths: MigratePaths): number {
  let hits = 0
  const scan = (file: string): void => {
    try {
      const text = readFileSync(file, 'utf8')
      const matches = text.match(/ENC:|enc:v1:|@@secret:/g)
      if (matches !== null) hits += matches.length
    } catch {
      /* missing file */
    }
  }
  try {
    for (const name of readdirSync(paths.ledgerDir)) scan(path.join(paths.ledgerDir, name))
  } catch {
    /* no ledger */
  }
  scan(paths.progressFile)
  return hits
}

/** Post-conversion D2 for moved settings (their reconstructed value lives in the tavern/games domains). */
async function checkMovedSettings(env: MigrateEnv): Promise<void> {
  const pending = env.state.pendingMovedSettings
  if (pending.length === 0) return
  const stat = env.report.stat('settings')
  const settingsDomain = await env.store.openDomain('mychat_settings')
  const tavernDomain = await env.store.openDomain('mychat_tavern')
  const gamesDomain = await env.store.openDomain('mychat_games')
  try {
    const ctx = {
      personas: [...tavernDomain.table('personas').entries()].map(([, rec]: any) => legacyPersonaFromRecord(rec)),
      activePersonaId: tavernDomain.global.get().activePersonaId ?? null,
      enabledLorebookIds: tavernDomain.global.get().enabledLorebookIds ?? [],
      windowMode: gamesDomain.global.get().windowMode ?? null,
    }
    for (const item of pending) {
      const stored = settingsDomain.table('settings').get(k(item.name))
      const reconstructed = reconstructSettingValue(item.name, stored, ctx)
      if (settingRoundtripEqual(item.name, item.value, reconstructed)) stat.roundtripOk += 1
      else {
        stat.roundtripFail += 1
        env.report.fail('settings', item.name, 'd2-roundtrip', 'reconstructed moved setting differs from source')
      }
    }
  } finally {
    await env.store.closeDomain(settingsDomain)
    await env.store.closeDomain(tavernDomain)
    await env.store.closeDomain(gamesDomain)
  }
}

async function writeMeta(env: MigrateEnv, status: string, source: { sledSchema: number | null; appMode: string | null }): Promise<void> {
  const meta = await env.store.openDomain('mychat_meta')
  try {
    const counts: Record<string, { src: number; dst: number }> = {}
    for (const stat of env.report.entityList()) counts[stat.entity] = { src: stat.srcCount, dst: stat.dstCount }
    // Idempotent re-runs must not rewrite the unit: reuse the timestamps of an equivalent previous run.
    const existing = meta.global.get()
    const hasPrevious = existing !== null && typeof existing === 'object' && typeof (existing as any).createdAt === 'string' && (existing as any).createdAt !== '1970-01-01T00:00:00.000Z'
    const prev = hasPrevious ? (existing as any) : null
    const sameCounts = prev !== null && JSON.stringify(prev.counts ?? {}) === JSON.stringify(counts)
    const createdAt = prev !== null ? prev.createdAt : env.startedAt
    let completedAt: string | undefined
    if (status === 'complete') {
      completedAt = prev !== null && typeof prev.completedAt === 'string' && prev.completedAt !== '' && sameCounts ? prev.completedAt : nowIso()
    }
    const global: Record<string, unknown> = {
      schemaVersion: 1,
      createdAt,
      source: { app: 'my-chat', version: '0.5.0', sledSchema: source.sledSchema, appMode: source.appMode },
      migrationRunId: env.runId,
      ...(completedAt !== undefined ? { completedAt } : {}),
      counts,
      retiredModules: ['rag', 'rust-mcp', 'rust-team', 'rust-memory', 'rust-draw', 'rust-translate', 'rust-search'],
    }
    await setGlobalIdempotent(env, meta, 'mychat_meta', global)
  } finally {
    await env.store.closeDomain(meta)
  }
}

export async function runConvert(options: ConvertOptions): Promise<ConvertOutcome> {
  const envVars = options.env ?? process.env
  let paths: MigratePaths
  let staging: Staging
  try {
    paths = resolvePaths({ oldRoot: options.oldRoot, newRoot: options.newRoot, env: envVars })
    staging = loadStaging(paths)
  } catch (error) {
    if (error instanceof FatalMigrationError) {
      logLine(error.message)
      emitResult({ phase: 'convert', ok: false, status: 'failed', error: { code: error.code, message: error.message } })
      return { ok: false, status: 'failed', exitCode: 1, error: { code: error.code, message: error.message } }
    }
    throw error
  }
  const force = options.force === true || envVars.MYCHAT_MIGRATE_FORCE === '1'
  const fingerprint = computeFingerprint(staging)

  // Fingerprint protection: refuse to auto re-run over a different staging input unless --force
  // (or the Rust state already re-baselined its own inputFingerprint for a forced re-run).
  const rustFingerprint = typeof staging.state?.inputFingerprint === 'string' && staging.state.inputFingerprint !== '' ? staging.state.inputFingerprint : null
  if (!force && existsSync(paths.reportFile)) {
    try {
      const previous = JSON.parse(readFileSync(paths.reportFile, 'utf8'))
      const previousRust = typeof previous?.rustFingerprint === 'string' ? previous.rustFingerprint : null
      const rustRebaselined = rustFingerprint !== null && previousRust !== null && rustFingerprint !== previousRust
      if (typeof previous?.fingerprint === 'string' && previous.fingerprint !== '' && previous.fingerprint !== fingerprint && !rustRebaselined) {
        const error = { code: 'fingerprint-mismatch', message: 'staging input changed since the last run; re-run with --force after a rollback' }
        logLine('fingerprint mismatch against previous report.json; refusing to run without --force')
        emitResult({ phase: 'convert', ok: false, status: 'failed', error })
        return { ok: false, status: 'failed', exitCode: 1, error }
      }
    } catch {
      /* unreadable previous report: proceed */
    }
  }

  mkdirSync(paths.migRoot, { recursive: true })
  // Sweep temp siblings a hard-killed earlier convert could not clean up (its catch never ran),
  // before this run reads/skips existing records; only this tool's own narrow tmp names (../atomic).
  try {
    const removedTmp = sweepStaleTmpFiles(paths)
    if (removedTmp.length > 0) logLine(`removed ${removedTmp.length} stale temp file(s) left by an interrupted run`)
  } catch {
    /* best-effort cleanup: never block the migration */
  }
  const runId =
    (typeof envVars.MYCHAT_RUN_ID === 'string' && envVars.MYCHAT_RUN_ID !== '' ? envVars.MYCHAT_RUN_ID : undefined) ??
    (typeof staging.state?.runId === 'string' && staging.state.runId !== '' ? staging.state.runId : undefined) ??
    randomUUID()

  const env = await createEnv({ paths, staging, runId, force, progressPhase: 'convert' })
  for (const warning of staging.warnings) env.report.warn(warning.code, warning.detail)
  let fatal: { code: string; message: string } | undefined
  try {
    await convertRawArchive(env)
    await convertSettings(env)
    await convertModels(env)
    await convertAdapters(env)
    await convertSkills(env)
    await convertMemories(env)
    await convertKnowledge(env)
    await convertMcp(env)
    await convertTeams(env)
    await convertDraw(env)
    await convertGames(env)
    await convertPlugins(env)
    await convertTavern(env)
    await convertSim(env)
    await convertChat(env)
    await convertPrefs(env) // also accounts the localStorage layer
    await convertFiles(env)
    await writeAllSessions(env)
    await checkMovedSettings(env)
  } catch (error) {
    if (error instanceof FatalMigrationError) fatal = { code: error.code, message: error.message }
    else fatal = { code: 'convert-error', message: String((error as Error)?.message ?? error).slice(0, 200) }
    logLine(`convert failed: ${fatal.code}: ${fatal.message}`)
  }

  if (env.state.wroteAny === 0) {
    // Pure idempotent re-run: nothing was written anywhere, so every accounted source item was skipped.
    for (const st of env.report.entityList()) st.skipped = Math.max(0, st.srcCount - st.failedItems)
  }
  const unaccounted = env.report.unaccounted()
  const status: 'complete' | 'partial' | 'failed' = fatal !== undefined ? 'failed' : env.report.failures.length === 0 && unaccounted === 0 ? 'complete' : 'partial'
  const source = { sledSchema: readSledSchema(env), appMode: readAppMode(env) }

  try {
    await writeMeta(env, status, source)
    // derived gallery projection sidecar for kernel-gallery (R15); the domain itself is owned by W6-E
    writeJsonAtomic(path.join(paths.derivedDir, 'gallery-assets.json'), { v: 1, assets: env.state.galleryAssets })
  } catch (error) {
    logLine(`finalize step failed: ${String((error as Error)?.message ?? error)}`)
    if (fatal === undefined) fatal = { code: 'finalize-failed', message: 'finalize step failed' }
  }
  await env.store.close()

  const secretLocked = staging.secretEntries.filter(e => e.status === 'locked').map(e => ({ ref: e.ref, src: e.src ?? e.k ?? '' }))
  const finalStatus = fatal !== undefined ? 'failed' : status
  // NOTE: no `checks` key in the CLI report — the Rust verify merge owns report.checks.{d1..d6}.
  const report = env.report.buildReport({
    runId,
    startedAt: env.startedAt,
    finishedAt: nowIso(),
    status: finalStatus,
    fingerprint,
    rustFingerprint,
    source: { appVersion: '0.5.0', sledSchema: source.sledSchema, appMode: source.appMode },
    ...(fatal !== undefined ? { error: fatal } : {}),
    secrets: { entries: staging.secretCounts.ok, locked: secretLocked, plaintextLeaks: countLeaks(paths) },
  })
  try {
    writeJsonAtomic(paths.reportFile, report)
  } catch (error) {
    logLine(`could not write report.json: ${String((error as Error)?.message ?? error)}`)
  }
  const ok = finalStatus !== 'failed'
  const summary = {
    status: finalStatus,
    entities: env.report.entityList().length,
    failures: env.report.failures.length,
    warnings: env.report.warnings.length,
    unaccounted,
    secrets: { entries: staging.secretCounts.ok, locked: secretLocked.length },
    derived: { galleryAssets: env.state.galleryAssets.length },
  }
  emitResult({ phase: 'convert', ok, status: finalStatus, reportPath: paths.reportFile, summary, ...(fatal !== undefined ? { error: fatal } : {}) })
  return { ok, status: finalStatus, exitCode: ok ? 0 : 1, reportPath: paths.reportFile, error: fatal, summary }
}

/** D2/D4 summary derived from the round-trip counters (same shape as verify-node.json checks). */
export function buildChecks(report: ReportBuilder): Record<string, any> {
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

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
}

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

void putTyped
