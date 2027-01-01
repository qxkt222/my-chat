/** Atomic file publish + stale temp-file sweep: a hard kill (SIGKILL) between creating a sibling temp file and renaming it skips the catch cleanup, so leftover temp files are swept before resume writes. Patterns are narrow (own CLI + vendored storage/session/attachment temp names only). */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import type { MigratePaths } from './paths'

export type TmpNameMatcher = (name: string) => boolean
export const OWN_TMP_MARKER = '.mychat-migrate-'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const OWN_TMP_RE = /\.mychat-migrate-\d+-[0-9a-f]{4,16}\.tmp$/
const UUID_HIDDEN_TMP_RE = new RegExp(`^\\.${UUID}\\.tmp$`) // storage-json per-record + LegacyArchive
const SESSION_MIGRATION_TMP_RE = /^session\.migration\.[0-9a-f]{16}\.jsonl(\.zstd)?\.tmp$/ // jsonl staging
const SESSION_LOG_TMP_RE = /\.jsonl(\.zstd)?\.[0-9a-f]{12}\.tmp$/ // jsonl materialize
const ATTACHMENT_OBJ_TMP_RE = new RegExp(`^.+\\.${UUID}\\.tmp$`) // attachment cache publish
const ATTACHMENT_STAGED_RE = new RegExp(`^${UUID}$`) // staged object in <attachments>/tmp
const MIGRATION_LEGACY_TMP_RE = /^(progress\.json|report\.json|verify-node\.json|gallery-assets\.json)\.\d+(\.[0-9a-z]{1,16})?\.tmp$/

export const isOwnTmpName: TmpNameMatcher = name => OWN_TMP_RE.test(name)
export const isDomainRecordTmpName: TmpNameMatcher = name => UUID_HIDDEN_TMP_RE.test(name)
const isMigrationTmpName: TmpNameMatcher = name => OWN_TMP_RE.test(name) || MIGRATION_LEGACY_TMP_RE.test(name)
const isSessionTmpName: TmpNameMatcher = name => SESSION_MIGRATION_TMP_RE.test(name) || SESSION_LOG_TMP_RE.test(name)
const isAttachmentTmpName: TmpNameMatcher = name => ATTACHMENT_OBJ_TMP_RE.test(name)

function sweepDir(dir: string, match: TmpNameMatcher, recursive: boolean, removed: string[]): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (recursive) sweepDir(abs, match, true, removed)
      continue
    }
    if (!entry.isFile() || !match(entry.name)) continue // regular files only; never symlinks/dirs
    try {
      rmSync(abs, { force: true })
      removed.push(abs)
    } catch {
      /* locked or already gone */
    }
  }
}

/** Remove stale temp files directly inside `dir` (and below when `recursive`). Returns removed paths. */
export function sweepStaleTmpInDir(dir: string, match: TmpNameMatcher, recursive = true): string[] {
  const removed: string[] = []
  sweepDir(dir, match, recursive, removed)
  return removed
}

/** Sweep leftovers of an interrupted own run from the `<v6>` subtrees this CLI writes exclusively. */
export function sweepStaleTmpFiles(paths: MigratePaths): string[] {
  const removed: string[] = []
  sweepDir(paths.dataRoot, isDomainRecordTmpName, true, removed) // mychat_legacy archive + storage-json domains
  sweepDir(paths.sessionsRoot, isSessionTmpName, true, removed)
  sweepDir(paths.attachmentsRoot, isAttachmentTmpName, true, removed)
  sweepDir(path.join(paths.attachmentsRoot, 'tmp'), name => ATTACHMENT_STAGED_RE.test(name), false, removed)
  sweepDir(paths.filesRoot, isOwnTmpName, true, removed) // file library rewrites/copies
  sweepDir(paths.skillsRoot, isOwnTmpName, true, removed) // SKILL.md projection
  sweepDir(paths.migRoot, isMigrationTmpName, false, removed) // progress/report/verify bookkeeping
  sweepDir(paths.derivedDir, isMigrationTmpName, false, removed) // derived/gallery-assets.json
  return removed
}

const sweptOwnTmpDirs = new Set<string>()

function sweepOwnTmpOnceForDir(dir: string): void {
  const resolved = path.resolve(dir)
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  if (sweptOwnTmpDirs.has(key)) return
  sweptOwnTmpDirs.add(key)
  sweepDir(dir, isOwnTmpName, false, [])
}

/** Atomic publish: uniquely named sibling temp file → rename over `file`. Creates parent dirs. */
export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true })
  sweepOwnTmpOnceForDir(dir)
  const tmp = `${file}${OWN_TMP_MARKER}${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, data, { flag: 'wx' })
    renameSync(tmp, file)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* ignore */
    }
    throw error
  }
}
