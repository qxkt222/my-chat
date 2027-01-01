/** Shared state + helpers for the convert phase. */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { FatalMigrationError } from '../paths'
import { writeFileAtomic } from '../atomic'
import type { MigratePaths } from '../paths'
import type { Staging, SledLine } from '../staging'
import { openMigrateStore } from '../store'
import type { MigrateStore } from '../store'
import { Ledger, Progress, ReportBuilder } from '../runtime'
import { canonicalJson, cloneJson, recordKey, sha256Hex } from '../util'
import type { LegacyArchive } from './legacy-archive'

export interface GalleryAsset {
  id: string
  source: 'draw'
  legacyId: string
  sourceRef: Record<string, unknown>
  relPath: string | null
  createdAt: string
}

export interface DerivedState {
  /** Old model name → migrated routeId (mychat_models.models[id]). */
  modelRoutes: Map<string, string>
  modelRecords: Map<string, any>
  personas: any[]
  activePersonaId: string | null
  enabledLorebookIds: string[]
  globalLorebook: any | null
  windowMode: string | null
  galleryAssets: GalleryAsset[]
  /** Route ids handed out (for legacy name collisions). */
  routeNames: Map<string, string>
  /** localStorage projection outcomes (key → projected into a typed target). */
  lsOutcome: Map<string, boolean>
  /** Session jobs collected by the chat/tavern/sim converters; written in the sessions pass. */
  sessionJobs: any[]
  /** Moved settings entries whose D2 check needs the tavern/games domains (run after those converters). */
  pendingMovedSettings: Array<{ name: string; value: string }>
  rawLsTotal: number
  rawLsSkipped: number
  /** Number of records newly written in this run (0 ⇒ a pure idempotent re-run). */
  wroteAny: number
}

export interface MigrateEnv {
  paths: MigratePaths
  staging: Staging
  store: MigrateStore
  report: ReportBuilder
  ledger: Ledger
  progress: Progress
  runId: string
  force: boolean
  startedAt: string
  nowMs: number
  state: DerivedState
}

export function emptyDerivedState(): DerivedState {
  return {
    modelRoutes: new Map(),
    modelRecords: new Map(),
    personas: [],
    activePersonaId: null,
    enabledLorebookIds: [],
    globalLorebook: null,
    windowMode: null,
    galleryAssets: [],
    routeNames: new Map(),
    lsOutcome: new Map(),
    sessionJobs: [],
    pendingMovedSettings: [],
    rawLsTotal: 0,
    rawLsSkipped: 0,
    wroteAny: 0,
  }
}

export async function createEnv(input: {
  paths: MigratePaths
  staging: Staging
  runId: string
  force: boolean
  progressPhase: 'convert' | 'verify'
}): Promise<MigrateEnv> {
  const store = await openMigrateStore(input.paths)
  return {
    paths: input.paths,
    staging: input.staging,
    store,
    report: new ReportBuilder(),
    ledger: new Ledger(input.paths.ledgerDir),
    progress: new Progress(input.paths.progressFile, input.progressPhase),
    runId: input.runId,
    force: input.force,
    startedAt: new Date().toISOString(),
    nowMs: Date.now(),
    state: emptyDerivedState(),
  }
}

export function parseJsonSafe(text: unknown): { ok: true; value: any } | { ok: false } {
  if (typeof text !== 'string') return { ok: false }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

export function isObjectJson(text: unknown): { ok: true; value: Record<string, any> } | { ok: false } {
  const parsed = parseJsonSafe(text)
  if (!parsed.ok) return { ok: false }
  const value = parsed.value
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false }
  return { ok: true, value }
}

/** Source lines of one sled tree (empty when the tree was absent). */
export function treeLines(env: MigrateEnv, tree: string): SledLine[] {
  return env.staging.trees.get(tree) ?? []
}

/**
 * Put one typed record idempotently: an identical stored record counts as skipped (no write, no
 * ledger line); a new/changed record is written and appended to ledger/domains.jsonl.
 * Returns 'written' | 'skipped'.
 */
export async function putTyped(
  env: MigrateEnv,
  domain: any,
  domainName: string,
  tableName: string,
  key: string,
  record: any,
): Promise<'written' | 'skipped'> {
  const table = domain.table(tableName)
  const existing = table.get(key)
  if (existing !== undefined && canonicalJson(existing) === canonicalJson(record)) return 'skipped'
  await table.put(key, record)
  env.state.wroteAny += 1
  env.ledger.append('domains', { domain: domainName, table: tableName, key, sha256: sha256Hex(canonicalJson(record)) })
  return 'written'
}

export async function setGlobalIdempotent(env: MigrateEnv, domain: any, domainName: string, value: any): Promise<'written' | 'skipped'> {
  const existing = domain.global.get()
  if (existing !== undefined && canonicalJson(existing) === canonicalJson(value)) return 'skipped'
  await domain.global.set(value)
  env.state.wroteAny += 1
  env.ledger.append('domains', { domain: domainName, table: '$global', key: 'global', sha256: sha256Hex(canonicalJson(value)) })
  return 'written'
}

export interface RawRecordInput {
  ns: string
  oldKey: string
  value: string
  encoding?: 'utf8' | 'json' | 'base64'
  sha256?: string
}

/** Insert one raw archive record (mychat_legacy.records via LegacyArchive). No stats bookkeeping here. */
export async function putRawRecord(env: MigrateEnv, archive: LegacyArchive, input: RawRecordInput): Promise<'written' | 'skipped'> {
  const key = recordKey(`${input.ns}/${input.oldKey}`)
  const encoding = input.encoding ?? 'utf8'
  const sha = input.sha256 ?? (encoding === 'base64' ? sha256Hex(Buffer.from(input.value, 'base64')) : sha256Hex(input.value))
  const record = { ns: input.ns, key: input.oldKey, encoding, value: input.value, sha256: sha }
  if (archive.writeIfChanged(key, record) === 'skipped') return 'skipped'
  env.state.wroteAny += 1
  env.ledger.append('domains', { domain: 'mychat_legacy', table: 'records', key, sha256: sha256Hex(canonicalJson(record)) })
  return 'written'
}

/** Atomic file write (tmp sibling + rename, stale-tmp sweeping). Creates parent directories. */
export { writeFileAtomic } from '../atomic'

/** Write a file only when its content differs; returns 'written' | 'skipped'. */
export function writeFileIfChanged(file: string, data: string | Uint8Array): 'written' | 'skipped' {
  if (existsSync(file)) {
    try {
      const existing = readFileSync(file)
      const next = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
      if (existing.equals(next)) return 'skipped'
    } catch {
      /* rewrite */
    }
  }
  writeFileAtomic(file, data)
  return 'written'
}

export function sha256OfFile(file: string): string | null {
  try {
    return sha256Hex(readFileSync(file))
  } catch {
    return null
  }
}

/** Old-root relative path → absolute path (guarding against traversal out of the old root). */
export function oldFile(env: MigrateEnv, relPosix: string): string {
  const abs = path.resolve(env.paths.oldRoot, relPosix)
  const rel = path.relative(env.paths.oldRoot, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new FatalMigrationError('args', `path escapes the old root: ${relPosix}`)
  }
  return abs
}

export function clone<T>(value: T): T {
  return cloneJson(value)
}

/** Read a JSON file from the old root (tolerant): null when missing or invalid. */
export function readOldJson(env: MigrateEnv, relPosix: string): { exists: boolean; bytes: Buffer | null; text: string | null; parsed: any | null; ok: boolean } {
  const abs = oldFile(env, relPosix)
  if (!existsSync(abs)) return { exists: false, bytes: null, text: null, parsed: null, ok: false }
  try {
    const bytes = readFileSync(abs)
    const text = bytes.toString('utf8')
    try {
      return { exists: true, bytes, text, parsed: JSON.parse(text), ok: true }
    } catch {
      return { exists: true, bytes, text, parsed: null, ok: false }
    }
  } catch {
    return { exists: false, bytes: null, text: null, parsed: null, ok: false }
  }
}
